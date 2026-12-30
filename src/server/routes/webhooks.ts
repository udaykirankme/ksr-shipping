import crypto from 'crypto';
import { isCancelledOrReturnedStatus, isCancelledStatus, normalizeDelhiveryStatus, normalizeShadowfaxStatus } from '@/lib/courier/normalization';
import { SHADOWFAX_DIRECT_SLUGS, getTrackingMode, getTrackingMoreCode } from '@/lib/courier/registry';
import { buildShadowfaxEventNote } from '@/lib/courier/providers/shadowfax';
import { normalizeTrackingMorePayload } from '@/lib/courier/trackingmore-normalizer';
import { applyTrackingMoreUpdate } from '@/server/services/trackingmore-sync';
import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '@/lib/db';
import { parseBusinessDateTime, parseCalendarDate } from '@/lib/datetime';
import { isDuplicateEvent, sanitizeCustomerHistoryNote, extractPackageIdentifier } from '@/lib/courier/identity';
import { reconcileShipmentStatusFromHistory } from '@/lib/courier/status-reconciler';
import { registerBackgroundTask } from '@/lib/background-tasks';
import { runWithShipmentLock } from '@/lib/concurrency';
import { DYNAMIC_EDD_KEYS, STATIC_SLA_KEYS, extractFirstValidCalendarDate, isStaticSlaEcho } from '@/lib/courier/date-extraction';

export { runWithShipmentLock };

const router = Router();

// --- Configuration ---
// These are read dynamically per request so they don't crash the server if missing at startup.
// They must be configured in the production environment.
const getB2CConfig = () => ({
  headerName: process.env.DELHIVERY_B2C_WEBHOOK_HEADER_NAME || '',
  secret: process.env.DELHIVERY_B2C_WEBHOOK_SECRET || ''
});

const getB2BConfig = () => ({
  headerName: process.env.DELHIVERY_B2B_WEBHOOK_HEADER_NAME || '',
  secret: process.env.DELHIVERY_B2B_WEBHOOK_SECRET || ''
});

const getShadowfaxWebhookConfig = () => ({
  headerName: (process.env.SHADOWFAX_WEBHOOK_HEADER_NAME || 'Authorization').trim(),
  secret: process.env.SHADOWFAX_WEBHOOK_SECRET || ''
});

// --- Authentication Middleware ---
const verifyWebhookAuth = (type: 'b2c' | 'b2b' | 'shadowfax') => {
  return (req: Request, res: Response, next: NextFunction) => {
    const config =
      type === 'b2c'
        ? getB2CConfig()
        : type === 'b2b'
          ? getB2BConfig()
          : getShadowfaxWebhookConfig();

    if (!config.headerName || !config.secret) {
      console.error(`[Webhook ${type}] Auth configuration missing on server.`);
      return res.status(500).json({ success: false, message: 'Server configuration error' });
    }

    // The incoming header might be lowercased by Express/Node
    const rawHeader = req.headers[config.headerName.toLowerCase()];
    const providedSecret = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;

    if (!providedSecret) {
      console.warn(`[Webhook ${type}] Unauthorized attempt. Missing header: ${config.headerName}`);
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const stripAuthScheme = (value: string) =>
      value.trim().replace(/^["']|["']$/g, '').trim().replace(/^(?:Bearer|Token)\s+/i, '').trim();

    const cleanProvided = providedSecret.trim().replace(/^["']|["']$/g, '').trim();
    const cleanSecret = config.secret.trim().replace(/^["']|["']$/g, '').trim();
    const bareProvided = stripAuthScheme(cleanProvided);
    const bareSecret = stripAuthScheme(cleanSecret);

    const isMatch =
      cleanProvided === cleanSecret ||
      (Boolean(bareSecret) && bareProvided === bareSecret);

    if (!isMatch) {
      console.warn(`[Webhook ${type}] Unauthorized attempt. Invalid or missing header: ${config.headerName}`);
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    next();
  };
};

// --- Helper Functions ---

const normalizeService = (serviceName: string | null | undefined): string => {
  if (!serviceName) return '';
  return serviceName.toLowerCase().replace(/[\s\-_]+/g, '');
};



export function extractShadowfaxWebhookFields(payload: any): {
  awb: string;
  eventStatus: string;
  eventLocation?: string;
  eventTimeStr?: string;
  eventCustomerUpdate?: string;
} {
  const rawAwb = payload?.awb_number ?? payload?.awb;
  const awb =
    rawAwb !== undefined && rawAwb !== null
      ? String(rawAwb).trim()
      : '';
  const rawEvent = payload?.event ?? payload?.status_id;
  const eventStatusId =
    rawEvent !== undefined && rawEvent !== null ? String(rawEvent).trim() : '';
  const statusDisplay =
    payload?.status !== undefined && payload?.status !== null ? String(payload.status).trim() : '';
  const eventStatus = eventStatusId || statusDisplay;

  const eventLocation =
    typeof payload?.current_location === 'string'
      ? payload.current_location.trim() || undefined
      : undefined;

  let eventTimeStr: string | undefined;
  const rawTs = payload?.event_timestamp;
  if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
    const ms = rawTs < 1e12 ? rawTs * 1000 : rawTs;
    eventTimeStr = new Date(ms).toISOString();
  } else if (rawTs !== undefined && rawTs !== null) {
    const trimmedTs = String(rawTs).trim();
    if (/^\d{10,13}(?:\.\d+)?$/.test(trimmedTs)) {
      const numTs = Number(trimmedTs);
      const ms = numTs < 1e12 ? numTs * 1000 : numTs;
      eventTimeStr = new Date(ms).toISOString();
    } else if (trimmedTs) {
      eventTimeStr = trimmedTs;
    }
  }

  const rawComments =
    typeof payload?.comments === 'string' ? payload.comments.trim() : '';
  const eventCustomerUpdate =
    buildShadowfaxEventNote(eventStatusId, statusDisplay, rawComments) || undefined;

  return {
    awb,
    eventStatus,
    eventLocation,
    eventTimeStr,
    eventCustomerUpdate,
  };
}

export function extractWebhookFieldsFromPending(provider: string, payload: any): {
  eventStatus?: string;
  eventLocation?: string;
  eventTimeStr?: string;
  eventCustomerUpdate?: string;
  estimatedDeliveryStr?: string;
} {
  if (!payload || typeof payload !== 'object') return {};

  if (provider === 'delhiveryb2c') {
    const statusObj = payload.Shipment?.Status || {};
    return {
      eventStatus: statusObj.Status,
      eventLocation: statusObj.StatusLocation,
      eventTimeStr: statusObj.StatusDateTime || payload.Shipment?.PickUpDate,
      eventCustomerUpdate: statusObj.Instructions,
      estimatedDeliveryStr: payload.Shipment?.ExpectedDeliveryDate,
    };
  }

  if (provider === 'delhiveryb2b') {
    const dynamicDate = extractFirstValidCalendarDate(payload, DYNAMIC_EDD_KEYS);
    return {
      eventStatus: payload.status,
      eventLocation: payload.location,
      eventTimeStr: payload.timestamp
        ? typeof payload.timestamp === 'number'
          ? new Date(payload.timestamp).toISOString()
          : payload.timestamp
        : undefined,
      eventCustomerUpdate: payload.shipment_remark,
      estimatedDeliveryStr: dynamicDate ? dynamicDate.toISOString() : undefined,
    };
  }

  if (provider === 'shadowfax') {
    const extracted = extractShadowfaxWebhookFields(payload);
    return {
      eventStatus: extracted.eventStatus,
      eventLocation: extracted.eventLocation,
      eventTimeStr: extracted.eventTimeStr,
      eventCustomerUpdate: extracted.eventCustomerUpdate,
      estimatedDeliveryStr: undefined,
    };
  }

  return {};
}

// Centralized core logic to update the shipment and prevent duplicates
export const processWebhookEventCore = async (
  officialTrackingId: string,
  expectedServiceNormalized: string,
  eventStatus: string,
  eventLocation: string | undefined,
  eventTimeStr: string | undefined,
  eventCustomerUpdate: string | undefined,
  estimatedDeliveryStr: string | undefined,
  payload: any
): Promise<{ status: number, message: string }> => {
  return runWithShipmentLock(officialTrackingId, async () => {
  try {
    // 0. Normalize the status strictly using the shared provider normalizer
    const eventStatusType = payload?.status_type || payload?.StatusType || undefined;
    const normalizedStatus =
      expectedServiceNormalized === 'shadowfax'
        ? normalizeShadowfaxStatus(eventStatus, payload?.status)
        : normalizeDelhiveryStatus(eventStatus, eventCustomerUpdate, eventStatusType);

    if (!officialTrackingId) {
      console.warn('[Webhook] Received payload without a valid tracking identifier.');
      return { status: 400, message: 'Missing tracking identifier' };
    }

    // Prepare timestamp for DB filtering
    const nowMs = Date.now();

    let parsedTimeStr = eventTimeStr ? String(eventTimeStr).trim() : undefined;

    if (parsedTimeStr && !/[zZ]|[+-]\d{2}(?::?\d{2})?$/.test(parsedTimeStr)) {
      parsedTimeStr = parsedTimeStr.replace(' ', 'T') + '+05:30';
    }

    let occurredAt = parsedTimeStr ? new Date(parsedTimeStr) : new Date();
    if (isNaN(occurredAt.getTime()) && eventTimeStr) {
      const fallbackParsed = parseBusinessDateTime(String(eventTimeStr).trim());
      if (fallbackParsed) {
        occurredAt = fallbackParsed;
      }
    }
    const twentyFourHoursMs = 24 * 60 * 60 * 1000;

    if (
      isNaN(occurredAt.getTime()) ||
      occurredAt.getFullYear() <= 1970 ||
      occurredAt.getTime() > nowMs + twentyFourHoursMs
    ) {
       console.warn(`[Webhook] Invalid or far-future timestamp received for ${officialTrackingId}: ${occurredAt.toISOString()}. Falling back to current time.`);
       occurredAt = new Date();
    }

    const timeLowerBound = new Date(occurredAt.getTime() - 5000);
    const timeUpperBound = new Date(occurredAt.getTime() + 5000);

    // 1. Load the shipment using the official tracking ID (AWB / LR)
    const cleanTrackingId = officialTrackingId.trim();
    const shipmentSelect = {
      id: true,
      service: true,
      current_status: true,
      customer_update: true,
      received_amount: true,
      paid_amount: true,
      miscellaneous_charges: true,
      estimated_delivery: true,
      num_packages: true,
    } as const;

    let shipment = await prisma.shipment.findUnique({
      where: { official_tracking_id: cleanTrackingId },
      select: shipmentSelect,
    });

    if (!shipment) {
      shipment = await prisma.shipment.findFirst({
        where: { official_tracking_id: { equals: cleanTrackingId, mode: 'insensitive' } },
        select: shipmentSelect,
      });
    }

    if (!shipment) {
      console.info(`[Webhook] Received event for unknown shipment: ${officialTrackingId}. Leaving in PendingWebhookEvent.`);
      return { status: 404, message: 'Event ignored (Unknown shipment)' };
    }

    // 2. Verify the provider matches
    const shipmentServiceNormalized = normalizeService(shipment.service);
    const providerMatches =
      expectedServiceNormalized === 'shadowfax'
        ? SHADOWFAX_DIRECT_SLUGS.has(shipmentServiceNormalized)
        : shipmentServiceNormalized === expectedServiceNormalized;
    if (!providerMatches) {
      console.warn(`[Webhook] Provider mismatch for ${officialTrackingId}. Expected ${expectedServiceNormalized}, found ${shipmentServiceNormalized}.`);
      return { status: 200, message: 'Event ignored (Provider mismatch)' };
    }

    // 3. Execute database reads, dedup checks, milestone evaluations, and updates
    // inside an atomic transaction holding a PostgreSQL row-level lock (SELECT ... FOR UPDATE)
    const result = await prisma.$transaction(async (tx) => {
      // Acquire exclusive row-level lock on the target shipment across all serverless instances
      await tx.$queryRaw`SELECT id FROM "shipments" WHERE id = ${shipment.id}::uuid FOR UPDATE`;

      // Re-read fresh shipment under the row lock to guarantee up-to-date state
      const freshShipment = await tx.shipment.findUnique({
        where: { id: shipment.id },
        select: {
          id: true,
          service: true,
          current_status: true,
          customer_update: true,
          received_amount: true,
          paid_amount: true,
          miscellaneous_charges: true,
          profit_decision: true,
          delivered_at: true,
          estimated_delivery: true,
          num_packages: true,
        }
      });

      if (!freshShipment) {
        return { status: 404, message: 'Shipment disappeared during processing', needsMultiBoxReconciliation: false };
      }

      // Deduplication Logic under the lock - Targeted Query
      const potentialDuplicates = await tx.shipmentStatusHistory.findMany({
        where: {
          shipment_id: freshShipment.id,
          occurred_at: { gte: timeLowerBound, lte: timeUpperBound }
        }
      });

      const finalNote = eventCustomerUpdate?.trim() || eventStatus?.trim() || 'Status updated';
      const packageId = extractPackageIdentifier(eventCustomerUpdate) || (payload?.wbn ? String(payload.wbn).trim() : (payload?.package_id ? String(payload.package_id).trim() : undefined));

      const incomingEventForDedup = {
        status: normalizedStatus,
        location: eventLocation || null,
        occurred_at: occurredAt,
        note: finalNote,
        raw_status: eventStatus,
        package_id: packageId,
      };

      const duplicateCheck = potentialDuplicates.find(existing =>
        isDuplicateEvent(existing, incomingEventForDedup)
      );

      if (duplicateCheck) {
        return { status: 200, message: 'Event already recorded', needsMultiBoxReconciliation: false };
      }

      // Load history inside row lock for chronological check & milestone reconciliation
      const existingHistory = await tx.shipmentStatusHistory.findMany({
        where: { shipment_id: freshShipment.id },
        select: {
          status: true,
          note: true,
          location: true,
          occurred_at: true,
          created_at: true,
          updated_by: true,
        },
        orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }],
      });

      const latestExistingOccurredAt = existingHistory[0]?.occurred_at ?? null;
      const isNewerOrEqual =
        !latestExistingOccurredAt || occurredAt.getTime() >= latestExistingOccurredAt.getTime();

      const nowAtInsert = new Date();

      // Update the Database
      const updateData: any = {
        history: {
          create: {
            status: normalizedStatus,
            location: eventLocation || null,
            note: finalNote,
            occurred_at: occurredAt,
          }
        }
      };

      const reconciliation = reconcileShipmentStatusFromHistory({
        currentStatus: freshShipment.current_status,
        customerUpdate: freshShipment.customer_update,
        deliveredAt: freshShipment.delivered_at,
        history: [
          ...existingHistory,
          {
            status: normalizedStatus,
            note: finalNote,
            location: eventLocation || null,
            occurred_at: occurredAt,
            created_at: nowAtInsert,
            updated_by: null,
          },
        ],
      });

      if (reconciliation.shouldUpdate) {
        updateData.current_status = reconciliation.nextStatus;
        updateData.version = { increment: 1 };
        if (reconciliation.nextDeliveredAt) {
          updateData.delivered_at = reconciliation.nextDeliveredAt;
        } else if (reconciliation.shouldClearDeliveredAt) {
          updateData.delivered_at = null;
        }
        if (reconciliation.nextProfitDecision !== undefined) {
          updateData.profit_decision = reconciliation.nextProfitDecision;
          if (
            reconciliation.nextProfitDecision === null &&
            freshShipment.profit_decision === 'zero'
          ) {
            updateData.profit =
              Math.round(
                ((Number(freshShipment.received_amount) || 0) -
                  (Number(freshShipment.paid_amount) || 0) -
                  (Number((freshShipment as any).miscellaneous_charges) || 0)) *
                  100
              ) / 100;
          }
        }
      } else {
        const effectiveStatus = freshShipment.current_status;
        if (isCancelledOrReturnedStatus(effectiveStatus)) {
          const hasGenuineCancelOrReturn =
            !isCancelledStatus(effectiveStatus) ||
            isCancelledStatus(normalizedStatus) ||
            existingHistory.some((h) => isCancelledStatus(h.status));
          if (hasGenuineCancelOrReturn && !freshShipment.profit_decision) {
            updateData.profit_decision = 'pending';
          }
        } else if (freshShipment.profit_decision) {
          updateData.profit_decision = null;
          if (freshShipment.profit_decision === 'zero') {
            updateData.profit =
              Math.round(
                ((Number(freshShipment.received_amount) || 0) -
                  (Number(freshShipment.paid_amount) || 0) -
                  (Number((freshShipment as any).miscellaneous_charges) || 0)) *
                  100
              ) / 100;
          }
        }
      }

      if (isNewerOrEqual) {
        if (eventLocation) {
          updateData.current_location = eventLocation;
        }
      }

      // Safely update estimated_delivery using standardized extraction utility
      const incomingDynamicEdd = extractFirstValidCalendarDate(payload, DYNAMIC_EDD_KEYS) || 
                                 (estimatedDeliveryStr ? parseCalendarDate(estimatedDeliveryStr) : null);
      const incomingStaticSla = extractFirstValidCalendarDate(payload, STATIC_SLA_KEYS);
      const isEcho = isStaticSlaEcho(incomingDynamicEdd, payload);

      let needsRecon = false;

      if (incomingDynamicEdd && !isEcho) {
        if (!freshShipment.estimated_delivery) {
          // Initial dynamic EDD assignment
          updateData.estimated_delivery = incomingDynamicEdd;
        } else if (incomingDynamicEdd.getTime() >= freshShipment.estimated_delivery.getTime()) {
          // Same or later date: always accepted (delays affect the entire shipment)
          updateData.estimated_delivery = incomingDynamicEdd;
        } else {
          // Earlier dynamic date:
          const totalPackages = (freshShipment as any).num_packages || 1;
          if (totalPackages === 1) {
            // Single-package shipment: legitimate earlier revision accepted directly
            updateData.estimated_delivery = incomingDynamicEdd;
          } else {
            // Multi-package shipment: an individual package scan cannot speak for other packages.
            // Trigger multi-waybill reconciliation after saving this event.
            needsRecon = true;
          }
        }
      } else if (!freshShipment.estimated_delivery && incomingStaticSla) {
        // Static promised SLA is ONLY allowed as an initial baseline if shipment currently has no EDD
        updateData.estimated_delivery = incomingStaticSla;
      }

      await tx.shipment.update({
        where: { id: freshShipment.id },
        data: updateData
      });

      return { status: 200, message: 'Event recorded', needsMultiBoxReconciliation: needsRecon };
    }, {
      maxWait: 10000,
      timeout: 10000,
    });

    // If a multi-package shipment received an earlier dynamic date on one box, reconcile against
    // the full live courier API across all waybills without deadlocking (re-using the current lock)
    // IMPORTANT: This executes AFTER the transaction above has committed and released the row lock!
    if (result.needsMultiBoxReconciliation) {
      try {
        const { syncTrackingCore } = await import('@/lib/courier/sync');
        await syncTrackingCore(shipment.id, { skipLock: true });
      } catch (reconErr: any) {
        console.warn(`[Webhook Multi-Box Reconciliation] Failed to reconcile for ${officialTrackingId}:`, reconErr.message);
      }
    }

    // 5. Respond quickly with 200 OK (<=500ms requirement)
    return { status: result.status, message: result.message };

  } catch (error: any) {
    console.error(`[Webhook Error] Failed to process event for ${officialTrackingId}:`, error.message);
    throw error;
  }
  });
};

export const processWebhookEvent = async (
  officialTrackingId: string,
  expectedServiceNormalized: string,
  eventStatus: string,
  eventLocation: string | undefined,
  eventTimeStr: string | undefined,
  eventCustomerUpdate: string | undefined,
  estimatedDeliveryStr: string | undefined,
  payload: any,
  req: Request,
  res: Response
) => {
  const start = performance.now();
  try {
    // 1. Insert into PendingWebhookEvent FIRST immediately before responding
    const pendingEvent = await prisma.pendingWebhookEvent.create({
      data: {
        official_tracking_id: officialTrackingId,
        provider: expectedServiceNormalized,
        payload: payload || {}
      }
    });

    // 2. Schedule background worker to process persisted event after fast-ack response
    const executeWorker = async () => {
      try {
        const result = await processWebhookEventCore(
          officialTrackingId,
          expectedServiceNormalized,
          eventStatus,
          eventLocation,
          eventTimeStr,
          eventCustomerUpdate,
          estimatedDeliveryStr,
          payload
        );

        // Delete from PendingWebhookEvent ONLY on success or deduplicated success (HTTP 2xx).
        // If unknown shipment (404) or processing fails, keep the pending event for retry.
        if (result.status >= 200 && result.status < 300) {
          await prisma.pendingWebhookEvent.delete({ where: { id: pendingEvent.id } });
        }
      } catch (err) {
        console.error(`[Webhook Worker] Failed processing pending event ${pendingEvent.id}:`, err);
      }
    };

    const requestId = req.headers['x-internal-request-id'] as string;
    if (requestId) {
      registerBackgroundTask(requestId, executeWorker);
    } else {
      // Standalone, direct Express execution, or test environment fallback
      setImmediate(executeWorker);
    }

    const duration = performance.now() - start;
    console.log(`[Webhook Ingestion] Accepted ${officialTrackingId} via ${expectedServiceNormalized} in ${duration.toFixed(2)}ms (Pending ID: ${pendingEvent.id})`);

    // 3. Respond quickly with 200 OK after persistence
    return res.status(200).json({ success: true, message: 'Event accepted' });
  } catch (error: any) {
    console.error('[Webhook Ingestion Error]', error.message);
    // Return 500 for genuine DB errors so Delhivery retries
    return res.status(500).json({ success: false, message: 'Internal Server Error' });
  }
};


// ============================================================================
// B2C Webhook Route
// ============================================================================
router.post(['/delhivery/b2c', '/delhivery/b2c/'], verifyWebhookAuth('b2c'), async (req: Request, res: Response) => {
  try {
    let payload = req.body;

    // Handle stringified body if not parsed by express.json()
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch (err) {
        console.warn('[Webhook B2C] Failed to parse JSON string payload:', err);
      }
    }

    // Handle array-wrapped payload if sent as an array
    if (Array.isArray(payload)) {
      payload = payload[0];
    } else if (payload && Array.isArray(payload.Shipments)) {
      payload = { Shipment: payload.Shipments[0] };
    }

    // Delhivery B2C payload format:
    // {
    //   Shipment: {
    //     AWB: string | number,
    //     Status: {
    //       Status: string,
    //       StatusDateTime: string,
    //       StatusType: string,
    //       StatusLocation: string,
    //       Instructions: string
    //     },
    //     NSLCode: string,
    //     PickUpDate?: string,
    //     ExpectedDeliveryDate?: string
    //   }
    // }
    if (!payload || !payload.Shipment) {
      console.warn('[Webhook B2C] Malformed payload received: Missing Shipment root object.');
      return res.status(400).json({ success: false, message: 'Malformed payload: Missing Shipment' });
    }

    const rawAwb = payload.Shipment.AWB;
    const awb = (rawAwb !== undefined && rawAwb !== null) ? String(rawAwb).trim() : '';
    if (!awb) {
      console.warn('[Webhook B2C] Missing or empty Shipment.AWB in payload.');
      return res.status(400).json({ success: false, message: 'Missing Shipment.AWB' });
    }

    const statusObj = (payload.Shipment.Status && typeof payload.Shipment.Status === 'object')
      ? payload.Shipment.Status
      : {};

    const eventStatus = (
      typeof payload.Shipment.Status === 'string'
        ? payload.Shipment.Status
        : (statusObj.Status || payload.Shipment.StatusType || '')
    ).trim();

    if (!eventStatus) {
      console.warn(`[Webhook B2C] Missing Status in payload for AWB ${awb}.`);
      return res.status(400).json({ success: false, message: 'Missing Shipment.Status.Status' });
    }

    const eventLocation = (statusObj.StatusLocation || payload.Shipment.StatusLocation || '').trim() || undefined;
    const eventTimeStr = statusObj.StatusDateTime || payload.Shipment.StatusDateTime || payload.Shipment.PickUpDate || undefined;
    const eventCustomerUpdate = (statusObj.Instructions || payload.Shipment.Instructions || '').trim() || undefined;
    const estimatedDeliveryStr = payload.Shipment.ExpectedDeliveryDate || undefined;

    await processWebhookEvent(
      awb,
      'delhiveryb2c',
      eventStatus,
      eventLocation,
      eventTimeStr,
      eventCustomerUpdate,
      estimatedDeliveryStr,
      payload,
      req,
      res
    );
  } catch (error) {
    console.error('[Webhook B2C] Unhandled error:', error);
    res.status(500).json({ success: false, message: 'Internal Server Error' });
  }
});

// ============================================================================
// B2B Webhook Route
// ============================================================================
router.post('/delhivery/b2b', verifyWebhookAuth('b2b'), async (req: Request, res: Response) => {
  try {
    const payload = req.body;

    // Delhivery B2B payload format: { lrnum, status, timestamp, location, ... }
    if (!payload) {
       console.warn('[Webhook B2B] Empty payload received.');
       return res.status(400).json({ success: false, message: 'Malformed payload' });
    }

    const lrnum = payload.lrnum;
    const eventStatus = payload.status;
    const eventLocation = payload.location;
    // B2B provides a unix timestamp or formatted string, handle safely
    const eventTimeStr = payload.timestamp ? (typeof payload.timestamp === 'number' ? new Date(payload.timestamp).toISOString() : payload.timestamp) : null;
    const b2bPkgId = payload.wbn ? String(payload.wbn).trim() : (payload.package_id ? String(payload.package_id).trim() : undefined);
    const rawRemark = payload.shipment_remark || '';
    const eventCustomerUpdate = b2bPkgId ? `[PKG:${b2bPkgId}] ${rawRemark}`.trim() : rawRemark;

    if (!eventStatus) {
       console.warn(`[Webhook B2B] Missing Status in payload for LR ${lrnum}.`);
       return res.status(400).json({ success: false, message: 'Missing Status' });
    }

    // Only genuine dynamic EDD fields should be passed as estimatedDeliveryStr.
    // Static SLA promised_delivery_date is kept inside payload for initial-only fallback.
    const dynamicEddDate = extractFirstValidCalendarDate(payload, DYNAMIC_EDD_KEYS);
    const estimatedDeliveryStr = dynamicEddDate ? dynamicEddDate.toISOString() : undefined;

    await processWebhookEvent(lrnum, 'delhiveryb2b', eventStatus, eventLocation, eventTimeStr, eventCustomerUpdate, estimatedDeliveryStr, payload, req, res);
  } catch (error) {
    console.error('[Webhook B2B] Unhandled error:', error);
    res.status(500).json({ success: false, message: 'Internal Server Error' });
  }
});

// ============================================================================
// Shadowfax Direct Webhook Route
// ============================================================================
router.post(['/shadowfax', '/shadowfax/'], verifyWebhookAuth('shadowfax'), async (req: Request, res: Response) => {
  try {
    let payload = req.body;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch (err) {
        console.warn('[Webhook Shadowfax] Failed to parse JSON string payload:', err);
      }
    }

    if (Array.isArray(payload)) {
      payload = payload[0];
    }

    if (!payload || typeof payload !== 'object') {
      console.warn('[Webhook Shadowfax] Empty or malformed payload received.');
      return res.status(400).json({ success: false, message: 'Malformed payload' });
    }

    const { awb, eventStatus, eventLocation, eventTimeStr, eventCustomerUpdate } =
      extractShadowfaxWebhookFields(payload);

    if (!awb) {
      console.warn('[Webhook Shadowfax] Missing awb_number in payload.');
      return res.status(400).json({ success: false, message: 'Missing awb_number' });
    }

    if (!eventStatus) {
      console.warn(`[Webhook Shadowfax] Missing event/status in payload for AWB ${awb}.`);
      return res.status(400).json({ success: false, message: 'Missing event/status' });
    }

    await processWebhookEvent(
      awb,
      'shadowfax',
      eventStatus,
      eventLocation,
      eventTimeStr,
      eventCustomerUpdate,
      undefined,
      payload,
      req,
      res
    );
  } catch (error) {
    console.error('[Webhook Shadowfax] Unhandled error:', error);
    res.status(500).json({ success: false, message: 'Internal Server Error' });
  }
});

// ============================================================================
// TrackingMore Webhook Route
// ============================================================================
function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyTrackingMoreWebhookSignature(
  req: Request & { rawBody?: Buffer },
  payload: any,
  secret: string
): boolean {
  const getHeader = (name: string): string => {
    const raw = req.headers[name.toLowerCase()];
    return (Array.isArray(raw) ? raw[0] : raw || '').trim();
  };

  const version = getHeader('version');
  const timestamp = getHeader('timestamp');
  const signature = getHeader('signature');

  if (version !== '5' || !timestamp || !signature) {
    return false;
  }

  const rawBody = req.rawBody
    ? req.rawBody.toString('utf8')
    : typeof req.body === 'string'
      ? req.body
      : JSON.stringify(payload || {});

  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex')
    .toLowerCase();

  return safeTimingEqual(signature.toLowerCase(), expectedHex);
}

router.post(['/trackingmore', '/trackingmore/'], async (req: Request & { rawBody?: Buffer }, res: Response) => {
  try {
    let payload = req.body;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch {
        return res.status(200).json({ success: true, message: 'Ignored: invalid JSON payload' });
      }
    }

    const webhookSecret = (process.env.TRACKINGMORE_WEBHOOK_SECRET || '').trim();
    if (webhookSecret) {
      if (!verifyTrackingMoreWebhookSignature(req, payload, webhookSecret)) {
        console.warn('[Webhook TrackingMore V5] Unauthorized attempt: invalid or missing V5 signature.');
        return res.status(401).json({ success: false, message: 'Unauthorized' });
      }
    }

    const packages: any[] = Array.isArray(payload?.data)
      ? payload.data
      : payload?.data && typeof payload.data === 'object'
        ? [payload.data]
        : payload && typeof payload === 'object' && payload.tracking_number
          ? [payload]
          : [];

    if (packages.length === 0) {
      return res.status(200).json({ success: true, message: 'Event ignored (No package data)' });
    }

    let processedCount = 0;

    for (const item of packages) {
      const trackingNumber = String(item?.tracking_number || '').trim();
      if (!trackingNumber) continue;

      const shipment = await prisma.shipment.findUnique({
        where: { official_tracking_id: trackingNumber },
        select: {
          id: true,
          service: true,
          shipment_type: true,
          receiver_city: true,
          receiver_state: true,
          receiver_country: true,
          destination: true,
        },
      });

      if (!shipment) {
        continue;
      }

      const mode = getTrackingMode(shipment.service);
      if (mode === 'delhivery_direct') {
        console.warn(`[Webhook TrackingMore V5] Ignored event for delhivery_direct shipment ${trackingNumber}.`);
        continue;
      }
      if (mode !== 'trackingmore') {
        continue;
      }

      const courierCode = getTrackingMoreCode(shipment.service);
      const normalized = normalizeTrackingMorePayload(
        item,
        trackingNumber,
        courierCode,
        shipment.shipment_type,
        {
          receiverCity: shipment.receiver_city,
          receiverState: shipment.receiver_state,
          receiverCountry: shipment.receiver_country,
          destination: shipment.destination,
        },
      );
      await applyTrackingMoreUpdate(shipment.id, normalized);
      processedCount++;
    }

    return res.status(200).json({
      success: true,
      message: processedCount > 0 ? 'Event processed' : 'Event ignored',
    });
  } catch (error: any) {
    console.error('[Webhook TrackingMore V5] Error:', error?.message || error);
    return res.status(200).json({ success: true, message: 'Event acknowledged' });
  }
});

export default router;
