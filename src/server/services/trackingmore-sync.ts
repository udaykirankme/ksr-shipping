import { prisma } from '@/lib/db';
import { runWithShipmentLock } from '@/lib/concurrency';
import { getStatusRank } from '@/lib/courier/types';
import { isCancelledOrReturnedStatus } from '@/lib/courier/normalization';
import { normalizeNoteForComparison } from '@/lib/courier/identity';
import { translateCarrierCheckpointText } from '@/lib/courier/checkpoint-translation';
import { parseCalendarDate } from '@/lib/datetime';
import { getTrackingMode, getTrackingMoreCode } from '@/lib/courier/registry';
import {
  createTracking,
  lookupTracking,
  retrackPackages,
  TrackingMoreCreateResult,
  TrackingMoreV5Package,
} from './trackingmore';
import {
  normalizeTrackingMorePayload,
  NormalizedTrackingMorePayload,
  stripGluedTrackingMoreFragments,
} from '@/lib/courier/trackingmore-normalizer';

export interface TrackingMoreSyncResult {
  success: boolean;
  skipped?: boolean;
  reason?: string;
  shipment_id?: string;
  new_events: number;
  current_status?: string;
  estimated_delivery?: Date | null;
  last_sync_at: Date;
  last_scan_at: Date | null;
}

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const MAX_TZ_SHIFT_REPAIR_MS = 14 * 60 * 60 * 1000; // Covers all real UTC offset differences (-12h to +14h)

function isTimezoneShiftDiff(aMs: number, bMs: number): boolean {
  const diffMs = Math.abs(aMs - bMs);
  return diffMs > 0 && diffMs <= MAX_TZ_SHIFT_REPAIR_MS && diffMs % FIFTEEN_MINUTES_MS === 0;
}

function isSameLocationAndNote(
  existing: { location: string | null; note: string | null },
  incoming: { location: string; note: string }
): boolean {
  const existingLoc = (existing.location || '').trim().toLowerCase();
  const incomingLoc = (incoming.location || '').trim().toLowerCase();
  if (existingLoc !== incomingLoc) {
    return false;
  }
  const existingNote = normalizeNoteForComparison(
    translateCarrierCheckpointText(stripGluedTrackingMoreFragments(existing.note || ''))
  );
  const incomingNote = normalizeNoteForComparison(
    translateCarrierCheckpointText(stripGluedTrackingMoreFragments(incoming.note || ''))
  );
  return (!existingNote && !incomingNote) || existingNote === incomingNote;
}

function isSameTrackingMoreCheckpoint(
  existing: { location: string | null; occurred_at: Date; note: string | null },
  incoming: { location: string; occurred_at: Date; note: string }
): boolean {
  if (existing.occurred_at.getTime() !== incoming.occurred_at.getTime()) {
    return false;
  }
  return isSameLocationAndNote(existing, incoming);
}

function buildCreateOptions(courierCode: string, receiverPincode?: string | null) {
  const postal = (receiverPincode || '').trim();
  if (courierCode === 'dpd' && postal) {
    return { destinationPostalCode: postal };
  }
  return undefined;
}

const IMPORT_COOLDOWN_MS = 60_000;
const REIMPORT_MIN_AGE_MS = 5 * 60 * 1000;

const inFlightImports = new Map<string, Promise<TrackingMoreCreateResult>>();
const recentImportTimestamps = new Map<string, number>();

function buildImportKey(courierCode: string, trackingNumber: string): string {
  return `${courierCode.trim().toLowerCase()}:${trackingNumber.trim().toUpperCase()}`;
}

function pruneExpiredImportCooldowns(nowMs: number): void {
  if (recentImportTimestamps.size <= 500) return;
  for (const [k, ts] of recentImportTimestamps) {
    if (nowMs - ts >= IMPORT_COOLDOWN_MS) {
      recentImportTimestamps.delete(k);
    }
  }
}

async function withTrackingMoreImportLock<T>(
  courierCode: string,
  trackingNumber: string,
  fn: () => Promise<T>
): Promise<T> {
  const cleanCode = courierCode.trim().toLowerCase();
  const lockNamespace = `tm:${cleanCode}`;
  const lockKey = trackingNumber.trim().toUpperCase();

  return prisma.$transaction(
    async (tx) => {
      // pg_advisory_xact_lock returns void; $executeRaw avoids Prisma column deserialization errors.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockNamespace}), hashtext(${lockKey}))`;
      return fn();
    },
    { maxWait: 10000, timeout: 25000 }
  );
}

async function createTrackingWithCooldown(
  trackingNumber: string,
  courierCode: string,
  receiverPincode?: string | null
): Promise<TrackingMoreCreateResult> {
  const key = buildImportKey(courierCode, trackingNumber);

  const existingInFlight = inFlightImports.get(key);
  if (existingInFlight) {
    return existingInFlight;
  }

  const importPromise = (async (): Promise<TrackingMoreCreateResult> => {
    try {
      return await withTrackingMoreImportLock(courierCode, trackingNumber, async () => {
        const lookup = await lookupTracking(trackingNumber, courierCode);
        if (lookup.status === 'found') {
          return {
            ok: true,
            duplicate: true,
            tracking: lookup.tracking,
          };
        }
        if (lookup.status === 'error') {
          return {
            ok: false,
            tracking: null,
            error: lookup.error || 'TrackingMore lookup unavailable',
          };
        }

        const nowMs = Date.now();
        const lastImportedAt = recentImportTimestamps.get(key);
        if (lastImportedAt !== undefined && nowMs - lastImportedAt < IMPORT_COOLDOWN_MS) {
          return {
            ok: true,
            skipped: true,
            duplicate: true,
            tracking: null,
          };
        }

        const result = await createTracking(
          trackingNumber,
          courierCode,
          buildCreateOptions(courierCode, receiverPincode)
        );
        if (result.ok && !result.skipped) {
          const finishedAt = Date.now();
          recentImportTimestamps.set(key, finishedAt);
          pruneExpiredImportCooldowns(finishedAt);
        }
        return result;
      });
    } finally {
      inFlightImports.delete(key);
    }
  })();

  inFlightImports.set(key, importPromise);
  return importPromise;
}

/**
 * Persists a normalized TrackingMore V5 payload into Shipment + ShipmentStatusHistory
 * inside a row-locked PostgreSQL transaction.
 */
export async function applyTrackingMoreUpdate(
  shipmentId: string,
  normalized: NormalizedTrackingMorePayload
): Promise<TrackingMoreSyncResult> {
  const now = new Date();

  return runWithShipmentLock(shipmentId, async () => {
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "shipments" WHERE id = ${shipmentId}::uuid FOR UPDATE`;

      const freshShipment = await tx.shipment.findUnique({
        where: { id: shipmentId },
        include: {
          history: {
            orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }],
          },
        },
      });

      if (!freshShipment) {
        throw new Error(`Shipment ${shipmentId} not found during TrackingMore sync.`);
      }

      // Strict safety guard: never mutate Delhivery direct or manual shipments via TrackingMore
      if (getTrackingMode(freshShipment.service) !== 'trackingmore') {
        return {
          success: true,
          skipped: true,
          reason: `Service '${freshShipment.service}' is not in trackingmore mode`,
          shipment_id: freshShipment.tracking_id,
          new_events: 0,
          current_status: freshShipment.current_status,
          estimated_delivery: freshShipment.estimated_delivery,
          last_sync_at: freshShipment.updated_at,
          last_scan_at: freshShipment.history[0]?.occurred_at ?? null,
        };
      }

      const currentHistory = [...freshShipment.history];
      const matchedExistingIds = new Set<string>();
      const unmatchedCheckpoints: typeof normalized.checkpoints = [];
      let newEventsInserted = 0;
      let repairedEvents = 0;

      // Pass 1: match exact timestamp + location + note checkpoints first so shifted rows never collide
      for (const cp of normalized.checkpoints) {
        const exactMatch = currentHistory.find(
          (existing) => !matchedExistingIds.has(existing.id) && isSameTrackingMoreCheckpoint(existing, cp)
        );
        if (exactMatch) {
          matchedExistingIds.add(exactMatch.id);
          if (!exactMatch.updated_by && (exactMatch.status !== cp.status || exactMatch.note !== cp.note)) {
            await tx.shipmentStatusHistory.update({
              where: { id: exactMatch.id },
              data: {
                status: cp.status,
                note: cp.note,
              },
            });
            exactMatch.status = cp.status;
            exactMatch.note = cp.note;
            repairedEvents++;
          }
        } else {
          unmatchedCheckpoints.push(cp);
        }
      }

      // Pass 2: repair previously mis-offset timestamps (exact 15-min multiple within +/-14h) or create new rows
      for (const cp of unmatchedCheckpoints) {
        const shiftedMatch = currentHistory.find((existing) => {
          if (matchedExistingIds.has(existing.id) || existing.updated_by) return false;
          if (!isTimezoneShiftDiff(existing.occurred_at.getTime(), cp.occurred_at.getTime())) return false;
          return isSameLocationAndNote(existing, cp);
        });
        if (shiftedMatch) {
          matchedExistingIds.add(shiftedMatch.id);
          await tx.shipmentStatusHistory.update({
            where: { id: shiftedMatch.id },
            data: {
              occurred_at: cp.occurred_at,
              status: cp.status,
              note: cp.note,
            },
          });
          shiftedMatch.occurred_at = cp.occurred_at;
          shiftedMatch.status = cp.status;
          shiftedMatch.note = cp.note;
          repairedEvents++;
          continue;
        }

        const created = await tx.shipmentStatusHistory.create({
          data: {
            shipment_id: freshShipment.id,
            status: cp.status,
            location: cp.location || null,
            note: cp.note,
            occurred_at: cp.occurred_at,
            created_at: new Date(now.getTime() + newEventsInserted),
          },
        });
        matchedExistingIds.add(created.id);
        currentHistory.push(created);
        newEventsInserted++;
      }

      // Re-sort combined history chronologically descending (newest first)
      currentHistory.sort((a, b) => {
        const diff = b.occurred_at.getTime() - a.occurred_at.getTime();
        if (diff !== 0) return diff;
        return b.created_at.getTime() - a.created_at.getTime();
      });

      const chronologicallyLatest = currentHistory[0] ?? null;

      // Resolve highest milestone achieved across all history
      let highestAchievedEvent = chronologicallyLatest;
      for (const evt of currentHistory) {
        if (!highestAchievedEvent) {
          highestAchievedEvent = evt;
          continue;
        }
        const currentRank = getStatusRank(highestAchievedEvent.status, highestAchievedEvent.note);
        const evtRank = getStatusRank(evt.status, evt.note);
        if (evtRank > currentRank) {
          highestAchievedEvent = evt;
        } else if (
          evtRank === currentRank &&
          (evt.occurred_at.getTime() > highestAchievedEvent.occurred_at.getTime() ||
            (evt.occurred_at.getTime() === highestAchievedEvent.occurred_at.getTime() &&
              evt.created_at.getTime() > highestAchievedEvent.created_at.getTime())) &&
          (evtRank < 100 || evt.status === highestAchievedEvent.status)
        ) {
          highestAchievedEvent = evt;
        }
      }

      const updateData: Record<string, unknown> = {
        updated_at: now,
      };
      let hasMeaningfulChange = newEventsInserted > 0 || repairedEvents > 0;

      const existingRank = getStatusRank(freshShipment.current_status, freshShipment.customer_update);
      const historyRank = highestAchievedEvent
        ? getStatusRank(highestAchievedEvent.status, highestAchievedEvent.note)
        : 0;
      const latestRank = chronologicallyLatest
        ? getStatusRank(chronologicallyLatest.status, chronologicallyLatest.note)
        : 0;
      const overallRank = getStatusRank(normalized.current_status);

      let candidateStatus = highestAchievedEvent?.status || freshShipment.current_status;
      let candidateRank = historyRank;
      if (overallRank > candidateRank) {
        candidateStatus = String(normalized.current_status);
        candidateRank = overallRank;
      }

      const isExistingDelivered = freshShipment.current_status.trim().toLowerCase() === 'delivered';
      const hasDeliveredInHistory = historyRank >= 100 && !isCancelledOrReturnedStatus(highestAchievedEvent?.status);

      // When not Delivered, a newer active transit/OFD checkpoint (e.g. Out For Delivery -> In Transit
      // or Delivery Exception -> In Transit) reflects the shipment's actual operational state.
      const allowLatestOperationalTransition =
        !isExistingDelivered &&
        !hasDeliveredInHistory &&
        chronologicallyLatest !== null &&
        latestRank >= 60 &&
        latestRank < 100 &&
        (!isCancelledOrReturnedStatus(freshShipment.current_status) ||
          isCancelledOrReturnedStatus(chronologicallyLatest.status)) &&
        chronologicallyLatest.status !== freshShipment.current_status;

      if (allowLatestOperationalTransition && chronologicallyLatest) {
        candidateStatus = chronologicallyLatest.status;
        candidateRank = latestRank;
      }

      const allowTerminalOverride =
        !isExistingDelivered ||
        candidateStatus === 'Delivered' ||
        isCancelledOrReturnedStatus(candidateStatus);
      const hasManualProgressAtOrAboveExisting = currentHistory.some(
        (evt) => Boolean(evt.updated_by) && getStatusRank(evt.status, evt.note) >= existingRank
      );
      const shouldReconcileDowngradedStatus =
        repairedEvents > 0 &&
        !isExistingDelivered &&
        !hasManualProgressAtOrAboveExisting &&
        currentHistory.length > 0 &&
        candidateRank < existingRank &&
        candidateStatus !== freshShipment.current_status;

      if (
        allowTerminalOverride &&
        (candidateRank > existingRank ||
          (candidateRank === existingRank &&
            candidateStatus !== freshShipment.current_status &&
            candidateRank < 100) ||
          allowLatestOperationalTransition ||
          shouldReconcileDowngradedStatus)
      ) {
        updateData.current_status = candidateStatus;
        hasMeaningfulChange = true;

        if (candidateStatus === 'Delivered' && !freshShipment.delivered_at) {
          updateData.delivered_at =
            normalized.delivery_date ||
            highestAchievedEvent?.occurred_at ||
            normalized.last_scan_at ||
            now;
        }

        if (isCancelledOrReturnedStatus(candidateStatus)) {
          if (!isCancelledOrReturnedStatus(freshShipment.current_status) || !freshShipment.profit_decision) {
            updateData.profit_decision = 'pending';
          }
        } else if (isCancelledOrReturnedStatus(freshShipment.current_status)) {
          updateData.profit_decision = null;
        }
      } else if (isCancelledOrReturnedStatus(freshShipment.current_status) && !freshShipment.profit_decision) {
        updateData.profit_decision = 'pending';
        hasMeaningfulChange = true;
      }

      if (
        freshShipment.delivered_at &&
        repairedEvents > 0 &&
        normalized.delivery_date &&
        isTimezoneShiftDiff(freshShipment.delivered_at.getTime(), normalized.delivery_date.getTime())
      ) {
        updateData.delivered_at = normalized.delivery_date;
        hasMeaningfulChange = true;
      }

      const nextLocation = chronologicallyLatest?.location || normalized.current_location;
      if (nextLocation && nextLocation !== freshShipment.current_location) {
        updateData.current_location = nextLocation;
        hasMeaningfulChange = true;
      }

      if (normalized.estimated_delivery) {
        const parsedEdd = parseCalendarDate(normalized.estimated_delivery);
        const existingEdd = freshShipment.estimated_delivery
          ? parseCalendarDate(freshShipment.estimated_delivery)
          : null;
        if (parsedEdd && (!existingEdd || parsedEdd.getTime() !== existingEdd.getTime())) {
          updateData.estimated_delivery = parsedEdd;
          hasMeaningfulChange = true;
        }
      }

      if (hasMeaningfulChange) {
        updateData.version = { increment: 1 };
      }

      await tx.shipment.update({
        where: { id: freshShipment.id },
        data: updateData,
      });

      const lastScanAt = chronologicallyLatest?.occurred_at ?? normalized.last_scan_at ?? null;

      return {
        success: true,
        shipment_id: freshShipment.tracking_id,
        new_events: newEventsInserted,
        current_status: (updateData.current_status as string) || freshShipment.current_status,
        estimated_delivery:
          (updateData.estimated_delivery as Date | undefined) || freshShipment.estimated_delivery,
        last_sync_at: now,
        last_scan_at: lastScanAt,
      };
    }, {
      maxWait: 10000,
      timeout: 10000,
    });
  });
}

/**
 * Fetches latest V5 tracking data from TrackingMore for a shipment and applies it.
 * Cleanly no-ops if TRACKINGMORE_API_KEY is unset or package is still pending/querying.
 */
export async function syncShipmentWithTrackingMore(
  shipmentId: string,
  options?: { createIfMissing?: boolean }
): Promise<TrackingMoreSyncResult> {
  const now = new Date();
  const shipment = await prisma.shipment.findUnique({
    where: { id: shipmentId },
    select: {
      id: true,
      tracking_id: true,
      official_tracking_id: true,
      service: true,
      shipment_type: true,
      receiver_city: true,
      receiver_state: true,
      receiver_country: true,
      destination: true,
      receiver_pincode: true,
      current_status: true,
      estimated_delivery: true,
      created_at: true,
      updated_at: true,
      history: {
        orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }],
        take: 1,
        select: { occurred_at: true },
      },
    },
  });

  if (!shipment) {
    throw new Error(`Shipment with ID ${shipmentId} not found.`);
  }

  if (getTrackingMode(shipment.service) !== 'trackingmore') {
    return {
      success: true,
      skipped: true,
      reason: 'Not a TrackingMore-backed service',
      shipment_id: shipment.tracking_id,
      new_events: 0,
      current_status: shipment.current_status,
      estimated_delivery: shipment.estimated_delivery,
      last_sync_at: shipment.updated_at,
      last_scan_at: shipment.history[0]?.occurred_at ?? null,
    };
  }

  const officialTrackingId = (shipment.official_tracking_id || '').trim();
  const courierCode = getTrackingMoreCode(shipment.service);
  if (!officialTrackingId || !courierCode) {
    return {
      success: true,
      skipped: true,
      reason: 'Missing official_tracking_id or courier_code',
      shipment_id: shipment.tracking_id,
      new_events: 0,
      current_status: shipment.current_status,
      estimated_delivery: shipment.estimated_delivery,
      last_sync_at: shipment.updated_at,
      last_scan_at: shipment.history[0]?.occurred_at ?? null,
    };
  }

  if (!(process.env.TRACKINGMORE_API_KEY || '').trim()) {
    return {
      success: true,
      skipped: true,
      reason: 'TRACKINGMORE_API_KEY not configured',
      shipment_id: shipment.tracking_id,
      new_events: 0,
      current_status: shipment.current_status,
      estimated_delivery: shipment.estimated_delivery,
      last_sync_at: shipment.updated_at,
      last_scan_at: shipment.history[0]?.occurred_at ?? null,
    };
  }

  const lookup = await lookupTracking(officialTrackingId, courierCode);
  let trackingItem: TrackingMoreV5Package | null = lookup.tracking;
  let skippedImportReason: string | undefined;

  const shipmentAgeMs = now.getTime() - shipment.created_at.getTime();
  if (lookup.status === 'not_found') {
    if (options?.createIfMissing && shipmentAgeMs > REIMPORT_MIN_AGE_MS) {
      const createRes = await createTrackingWithCooldown(
        officialTrackingId,
        courierCode,
        shipment.receiver_pincode
      );
      if (!createRes.ok && !createRes.skipped) {
        const errMsg = createRes.error || 'TrackingMore import failed';
        console.warn(`[TrackingMore V5] createTracking failed during sync for ${shipment.tracking_id}: ${errMsg}`);
        return {
          success: false,
          reason: errMsg,
          shipment_id: shipment.tracking_id,
          new_events: 0,
          current_status: shipment.current_status,
          estimated_delivery: shipment.estimated_delivery,
          last_sync_at: shipment.updated_at,
          last_scan_at: shipment.history[0]?.occurred_at ?? null,
        };
      }
      if (createRes.skipped) {
        skippedImportReason = 'Import skipped by recent cooldown; awaiting TrackingMore indexing';
      }
      trackingItem = createRes.tracking;
    } else {
      skippedImportReason =
        'Not found in TrackingMore yet; awaiting initial indexing window (retry after 5 minutes)';
    }
  }

  if (lookup.status === 'error' && !trackingItem) {
    return {
      success: true,
      skipped: true,
      reason: lookup.error || 'TrackingMore lookup unavailable',
      shipment_id: shipment.tracking_id,
      new_events: 0,
      current_status: shipment.current_status,
      estimated_delivery: shipment.estimated_delivery,
      last_sync_at: shipment.updated_at,
      last_scan_at: shipment.history[0]?.occurred_at ?? null,
    };
  }

  if (!trackingItem) {
    return {
      success: true,
      ...(skippedImportReason ? { skipped: true, reason: skippedImportReason } : {}),
      shipment_id: shipment.tracking_id,
      new_events: 0,
      current_status: shipment.current_status,
      estimated_delivery: shipment.estimated_delivery,
      last_sync_at: shipment.updated_at,
      last_scan_at: shipment.history[0]?.occurred_at ?? null,
    };
  }

  // Trigger V5 retrack cleanly when package is flagged prolonged_no_info or prolonged_info_gap
  const subStatus = (trackingItem.sub_status || '').trim().toLowerCase();
  if (
    trackingItem.id &&
    (subStatus === 'prolonged_no_info' || subStatus === 'prolonged_info_gap')
  ) {
    await retrackPackages([trackingItem.id]);
  }

  const normalized = normalizeTrackingMorePayload(
    trackingItem,
    officialTrackingId,
    courierCode,
    shipment.shipment_type,
    {
      receiverCity: shipment.receiver_city,
      receiverState: shipment.receiver_state,
      receiverCountry: shipment.receiver_country,
      destination: shipment.destination,
    },
  );
  return applyTrackingMoreUpdate(shipment.id, normalized);
}

/**
 * Registers a shipment once with TrackingMore V5 (POST /v5/packages/import) and applies any
 * package metadata returned directly. Does NOT fall back to re-importing if search returns
 * 1220404 right after creation — TrackingMore will deliver scans via webhook once indexed.
 */
export async function registerAndSyncTrackingMore(shipmentId: string): Promise<TrackingMoreSyncResult | null> {
  try {
    if (!(process.env.TRACKINGMORE_API_KEY || '').trim()) {
      return null;
    }

    const shipment = await prisma.shipment.findUnique({
      where: { id: shipmentId },
      select: {
        id: true,
        tracking_id: true,
        official_tracking_id: true,
        service: true,
        shipment_type: true,
        receiver_city: true,
        receiver_state: true,
        receiver_country: true,
        destination: true,
        receiver_pincode: true,
        current_status: true,
        estimated_delivery: true,
        updated_at: true,
        history: {
          orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }],
          take: 1,
          select: { occurred_at: true },
        },
      },
    });

    if (!shipment || getTrackingMode(shipment.service) !== 'trackingmore') {
      return null;
    }

    const officialTrackingId = (shipment.official_tracking_id || '').trim();
    const courierCode = getTrackingMoreCode(shipment.service);
    if (!officialTrackingId || !courierCode) {
      return null;
    }

    const createRes = await createTrackingWithCooldown(
      officialTrackingId,
      courierCode,
      shipment.receiver_pincode
    );

    if (!createRes.ok && !createRes.skipped) {
      const errMsg = createRes.error || 'TrackingMore import failed';
      console.warn(`[TrackingMore V5] registerAndSyncTrackingMore import failed for ${shipment.tracking_id}: ${errMsg}`);
      return {
        success: false,
        reason: errMsg,
        shipment_id: shipment.tracking_id,
        new_events: 0,
        current_status: shipment.current_status,
        estimated_delivery: shipment.estimated_delivery,
        last_sync_at: shipment.updated_at,
        last_scan_at: shipment.history[0]?.occurred_at ?? null,
      };
    }

    const trackingItem = createRes.tracking;

    if (!trackingItem) {
      return {
        success: true,
        skipped: createRes.skipped,
        ...(createRes.skipped ? { reason: 'Import skipped by recent cooldown' } : {}),
        shipment_id: shipment.tracking_id,
        new_events: 0,
        current_status: shipment.current_status,
        estimated_delivery: shipment.estimated_delivery,
        last_sync_at: shipment.updated_at,
        last_scan_at: shipment.history[0]?.occurred_at ?? null,
      };
    }

    const normalized = normalizeTrackingMorePayload(
      trackingItem,
      officialTrackingId,
      courierCode,
      shipment.shipment_type,
      {
        receiverCity: shipment.receiver_city,
        receiverState: shipment.receiver_state,
        receiverCountry: shipment.receiver_country,
        destination: shipment.destination,
      },
    );
    return await applyTrackingMoreUpdate(shipment.id, normalized);
  } catch (err: any) {
    console.warn(`[TrackingMore V5] registerAndSyncTrackingMore failed for ${shipmentId}: ${err?.message || 'Unknown error'}`);
    return null;
  }
}
