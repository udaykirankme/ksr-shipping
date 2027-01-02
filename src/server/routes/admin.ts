import { Router } from 'express';
import { Prisma, Shipment } from '@prisma/client';
import { prisma } from '@/lib/db';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { getDashboardStats } from '@/lib/dashboard-stats';
import { getShipmentsList } from '@/lib/shipments-query';
import { parseBusinessDateTime, parseCalendarDate, toBusinessDateInput, toBusinessTimeInput, getBusinessMonthRange } from '@/lib/datetime';
import { stripPhoneSeparators, validateMobileNumber } from '@/lib/phone';
import {
  CUSTOMER_TAG_THRESHOLDS,
  deriveCustomerTag,
  extractCountryFromReceiverCity,
  normalizeCustomerMobile,
} from '@/lib/customer-identity';
import {
  buildCarriersAndDestinationsReport,
  buildDataQualityDiagnostics,
  buildFinancialMonthDetail,
  buildFinancialsOverview,
  buildReportsOverviewDashboard,
  isValidYearMonth,
  resolveReportFinancialContribution,
} from '@/lib/financial-reports';
import {
  getUnreadAdminAlertsCount,
  loadAdminAlertsOverview,
  saveAdminAlertResponse,
} from '@/lib/admin-alerts-server';
import { pushService } from '../push-service';
import { revalidatePath } from 'next/cache';
import { isDelhiveryService } from '@/lib/courier/aggregation';
import { isCancelledOrReturnedStatus } from '@/lib/courier/normalization';
import { DYNAMIC_EDD_KEYS, extractFirstValidCalendarDate } from '@/lib/courier/date-extraction';
import {
  SHADOWFAX_DIRECT_SLUGS,
  detectTrackingMoreCarrier,
  getTrackingMode,
  getTrackingMoreCode,
  isShadowfaxTrackingNumber,
  normalizeServiceSlug,
} from '@/lib/courier/registry';
import {
  registerAndSyncTrackingMore,
  syncShipmentWithTrackingMore,
} from '@/server/services/trackingmore-sync';
import { syncTracking } from '@/lib/courier/sync';
import { bulkTrackShadowfax } from '@/lib/courier/providers/shadowfax';
import { TrackingResponse } from '@/lib/courier/types';
import { registerBackgroundTask } from '@/lib/background-tasks';
import {
  TRACKING_ALERT_SETTING_KEYS,
  evaluateTrackingAlert,
  parseTrackingAlertThresholds,
} from '@/lib/courier/tracking-alerts';
import {
  MAX_BULK_SHIPMENT_ROWS,
  validateAndNormalizeBulkRow,
  BulkUploadCreatedItem,
  BulkUploadErrorItem,
} from '@/lib/bulk-shipments';
import {
  MAX_BULK_EDIT_TRACKING_ROWS,
  BulkEditTrackingUpdatedItem,
  BulkEditTrackingErrorItem,
} from '@/lib/bulk-tracking-edit';

function safeRevalidateShipments(shipmentId?: string) {
  try {
    revalidatePath('/admin/dashboard/shipments');
    revalidatePath('/admin/dashboard');
    revalidatePath('/admin/dashboard/reports');
    revalidatePath('/admin/dashboard/alerts');
    revalidatePath('/track');
    if (shipmentId) {
      revalidatePath(`/admin/dashboard/shipments/${shipmentId}`);
    }
  } catch {
    // Silently ignore if invoked outside Next.js request context
  }
}

type ProfitDecision = 'zero' | 'keep';

class ProfitConfirmationRequiredError extends Error {
  constructor(message = 'Profit confirmation is required when marking a shipment Returned or Cancelled.') {
    super(message);
    this.name = 'ProfitConfirmationRequiredError';
  }
}

function parseExplicitProfitDecision(raw: unknown): {
  valid: boolean;
  decision?: ProfitDecision;
} {
  if (raw === undefined || raw === null || raw === '') {
    return { valid: true, decision: undefined };
  }
  if (raw === 'zero' || raw === 'keep') {
    return { valid: true, decision: raw };
  }
  return { valid: false };
}

function resolveManualStatusProfitUpdate(
  shipment: {
    received_amount?: number | null;
    paid_amount?: number | null;
    miscellaneous_charges?: number | null;
    profit_decision?: string | null;
  },
  resultingStatus: string,
  explicitDecision?: ProfitDecision
): { profit: number; profit_decision: string | null } {
  const received = Number(shipment.received_amount) || 0;
  const paid = Number(shipment.paid_amount) || 0;
  const misc = Number(shipment.miscellaneous_charges) || 0;
  const normalProfit = Math.round((received - paid - misc) * 100) / 100;

  if (!isCancelledOrReturnedStatus(resultingStatus)) {
    return {
      profit: normalProfit,
      profit_decision: null,
    };
  }

  const existingDecision = shipment.profit_decision;
  const isAlreadyDecided = existingDecision === 'zero' || existingDecision === 'keep';
  const resolvedDecision: ProfitDecision | undefined =
    explicitDecision ?? (isAlreadyDecided ? existingDecision : undefined);

  if (!resolvedDecision) {
    throw new ProfitConfirmationRequiredError();
  }

  return {
    profit: resolvedDecision === 'zero' ? 0 : normalProfit,
    profit_decision: resolvedDecision,
  };
}


const router = Router();

// Validate all route parameters named 'id' to ensure they are valid UUIDs
// This prevents Prisma from crashing with HTTP 500 when given invalid formats like 'undefined' or 'abc'
router.param('id', (_req, res, next, id) => {
  const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
  if (!uuidRegex.test(id)) {
    return res.status(400).json({ success: false, message: 'Invalid ID format' });
  }
  next();
});

const JWT_SECRET = process.env.JWT_SECRET || 'secret';

// Auth middleware
router.use((req, res, next) => {
  const token = req.cookies.auth_token;
  if (!token) {
    return res.status(401).json({ success: false, message: 'Unauthorized'  });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET) as any;
    (req as any).user = decoded;
    next();
  } catch (err: any) {
    return res.status(401).json({ success: false, message: 'Unauthorized'  });
  }
});

// Helper for date filtering
function getDateRangeFilter(dateFilter?: string, customStart?: string, customEnd?: string) {
  if (!dateFilter || dateFilter === 'all-time') return undefined;
  
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  
  if (dateFilter === 'today') {
    return { gte: startOfDay };
  } else if (dateFilter === 'yesterday') {
    const startOfYesterday = new Date(startOfDay);
    startOfYesterday.setDate(startOfYesterday.getDate() - 1);
    return { gte: startOfYesterday, lt: startOfDay };
  } else if (dateFilter === 'this-week') {
    const startOfWeek = new Date(startOfDay);
    startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay());
    return { gte: startOfWeek };
  } else if (dateFilter === 'last-week') {
    const startOfLastWeek = new Date(startOfDay);
    startOfLastWeek.setDate(startOfLastWeek.getDate() - startOfLastWeek.getDay() - 7);
    const endOfLastWeek = new Date(startOfDay);
    endOfLastWeek.setDate(endOfLastWeek.getDate() - endOfLastWeek.getDay());
    return { gte: startOfLastWeek, lt: endOfLastWeek };
  } else if (dateFilter === 'this-month') {
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    return { gte: startOfMonth };
  } else if (dateFilter === 'last-month') {
    const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const endOfLastMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    return { gte: startOfLastMonth, lt: endOfLastMonth };
  } else if (dateFilter === 'custom' && customStart && customEnd) {
    return { gte: new Date(customStart), lte: new Date(customEnd) };
  }
  
  return undefined;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function nonEmptyTrimmed(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function upsertAndLinkCustomerForShipment(input: {
  sender_name?: unknown;
  sender_phone?: unknown;
  sender_city?: unknown;
  sender_email?: unknown;
  sender_address?: unknown;
  sender_pincode?: unknown;
}): Promise<string | null> {
  const mobile = normalizeCustomerMobile(
    typeof input.sender_phone === 'string' ? input.sender_phone : null
  );
  if (!mobile) return null;

  const name = nonEmptyTrimmed(input.sender_name);
  const city = nonEmptyTrimmed(input.sender_city);
  const email = nonEmptyTrimmed(input.sender_email);
  const address = nonEmptyTrimmed(input.sender_address);
  const pincode = nonEmptyTrimmed(input.sender_pincode);

  const updateFields: Prisma.CustomerUpdateInput = {};
  if (name) updateFields.name = name.slice(0, 100);
  if (city) updateFields.city = city.slice(0, 100);
  if (email) updateFields.email = email.slice(0, 150);
  if (address) updateFields.address = address.slice(0, 255);
  if (pincode) updateFields.pincode = pincode.slice(0, 20);

  const existing = await prisma.customer.findUnique({ where: { mobile } });
  if (existing) {
    if (Object.keys(updateFields).length > 0) {
      await prisma.customer.update({
        where: { id: existing.id },
        data: updateFields,
      });
    }
    return existing.id;
  }

  try {
    const created = await prisma.customer.create({
      data: {
        mobile,
        name: (name || 'Customer').slice(0, 100),
        city: city ? city.slice(0, 100) : null,
        email: email ? email.slice(0, 150) : null,
        address: address ? address.slice(0, 255) : null,
        pincode: pincode ? pincode.slice(0, 20) : null,
      },
    });
    return created.id;
  } catch (err: any) {
    if (err?.code === 'P2002') {
      const raced = await prisma.customer.findUnique({ where: { mobile } });
      if (raced) {
        if (Object.keys(updateFields).length > 0) {
          await prisma.customer.update({
            where: { id: raced.id },
            data: updateFields,
          });
        }
        return raced.id;
      }
    }
    throw err;
  }
}

function resolveCustomerDateRangeFilter(params: {
  month?: string;
  startDate?: string;
  endDate?: string;
  dateFilter?: string;
  customStart?: string;
  customEnd?: string;
}): { gte?: Date; lt?: Date; lte?: Date } | undefined {
  if (params.month && /^\d{4}-\d{2}$/.test(params.month)) {
    const [y, m] = params.month.split('-').map(Number);
    if (y >= 2000 && m >= 1 && m <= 12) {
      return getBusinessMonthRange(m, y);
    }
  }
  if (params.startDate || params.endDate) {
    const range: { gte?: Date; lte?: Date } = {};
    if (params.startDate) {
      range.gte = parseBusinessDateTime(`${params.startDate}T00:00:00`);
    }
    if (params.endDate) {
      range.lte = parseBusinessDateTime(`${params.endDate}T23:59:59`);
    }
    return range;
  }
  return getDateRangeFilter(params.dateFilter, params.customStart, params.customEnd);
}

// --- Centralized Deletion Services ---
async function deleteShipments(ids: string[]) {
  if (!ids || ids.length === 0) return { count: 0 };
  return await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    // Delete histories
    await tx.shipmentStatusHistory.deleteMany({
      where: { shipment_id: { in: ids } }
    });
    // Delete shipments
    return await tx.shipment.deleteMany({
      where: { id: { in: ids } }
    });
  });
}

async function deleteQuotes(ids: string[]) {
  if (!ids || ids.length === 0) return { count: 0 };
  return await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.quoteStatusHistory.deleteMany({
      where: { quote_request_id: { in: ids } }
    });
    return await tx.quotationRequest.deleteMany({
      where: { id: { in: ids } }
    });
  });
}

async function deleteContactMessages(ids: string[]) {
  if (!ids || ids.length === 0) return { count: 0 };
  return await prisma.contactSubmission.deleteMany({
    where: { id: { in: ids } }
  });
}

async function deleteNotifications(ids: string[]) {
  if (!ids || ids.length === 0) return { count: 0 };
  return await prisma.notification.deleteMany({
    where: { id: { in: ids } }
  });
}

router.get('/dashboard-stats', async (req, res) => {
  try {
    const { month, year } = req.query;
    const stats = await getDashboardStats(
      month ? Number(month) : undefined,
      year ? Number(year) : undefined,
    );
    res.json({ success: true, data: stats });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});


router.patch('/shipments/:id/customer-update', async (req, res) => {
  try {
    const { customer_update, version } = req.body;
    
    if (version === undefined) {
      return res.status(400).json({ success: false, message: 'Version is required for optimistic concurrency control'  });
    }

    const current = await prisma.shipment.findUnique({ where: { id: req.params.id } });
    if (!current) return res.status(404).json({ success: false, message: 'Not found'  });
    
    if (current.current_status === 'Delivered') {
      return res.status(403).json({ success: false, message: 'Cannot edit a delivered shipment (Read Only)'  });
    }

    if (current.version !== version) {
      return res.status(409).json({ success: false, message: 'Conflict: This record has been updated by another user. Please refresh.'  });
    }

    const updated = await prisma.shipment.update({
      where: { id: req.params.id, version },
      data: { 
        customer_update,
        version: { increment: 1 }
      },
      include: { history: { orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }] } }
    });

    res.json({ success: true, data: updated });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error' });
  }
});

router.patch('/shipments/:id/financials', async (req, res) => {
  try {
    const { received_amount, paid_amount, miscellaneous_charges, version } = req.body;

    if (version === undefined) {
      return res.status(400).json({ success: false, message: 'Version is required for optimistic concurrency control' });
    }

    const current = await prisma.shipment.findUnique({ where: { id: req.params.id } });
    if (!current) return res.status(404).json({ success: false, message: 'Not found' });

    if (current.version !== version) {
      return res.status(409).json({ success: false, message: 'Conflict: This record has been updated by another user. Please refresh.' });
    }

    const parseAmount = (val: any, fallback: number) => {
      if (val === undefined || val === null || val === '') return fallback;
      const num = Number(String(val).replace(/,/g, ''));
      return isNaN(num) ? fallback : Math.round(num * 100) / 100;
    };

    const received = parseAmount(received_amount, Number(current.received_amount) || 0);
    const paid = parseAmount(paid_amount, Number(current.paid_amount) || 0);
    const misc = parseAmount(miscellaneous_charges, Number((current as any).miscellaneous_charges) || 0);

    const normalProfit = Math.round((received - paid - misc) * 100) / 100;
    const profit = current.profit_decision === 'zero' ? 0 : normalProfit;

    const updated = await prisma.shipment.update({
      where: { id: req.params.id, version },
      data: {
        received_amount: received,
        paid_amount: paid,
        miscellaneous_charges: misc,
        profit,
        version: { increment: 1 }
      },
      include: {
        history: {
          orderBy: [
            { occurred_at: 'desc' },
            { created_at: 'desc' }
          ]
        }
      }
    });

    safeRevalidateShipments();
    res.json({ success: true, data: updated });
  } catch (err: any) {
    if (err.code === 'P2025') {
      return res.status(409).json({ success: false, message: 'Conflict: This record has been updated by another user. Please refresh.' });
    }
    console.error('[Financials Update Error]', err);
    res.status(500).json({ success: false, message: 'Failed to update financials' });
  }
});

router.patch('/shipments/:id/profit-decision', async (req, res) => {
  try {
    const parsed = parseExplicitProfitDecision(req.body?.profit_decision);
    if (!parsed.valid || !parsed.decision) {
      return res.status(400).json({ success: false, message: 'profit_decision must be "zero" or "keep".' });
    }

    const current = await prisma.shipment.findUnique({ where: { id: req.params.id } });
    if (!current) {
      return res.status(404).json({ success: false, message: 'Not found' });
    }

    if (req.body?.version !== undefined && current.version !== req.body.version) {
      return res.status(409).json({ success: false, message: 'Conflict: This record has been updated by another user. Please refresh.' });
    }

    if (!isCancelledOrReturnedStatus(current.current_status)) {
      return res.status(400).json({ success: false, message: 'Profit confirmation only applies to Cancelled or Returned shipments.' });
    }

    const received = Number(current.received_amount) || 0;
    const paid = Number(current.paid_amount) || 0;
    const misc = Number(current.miscellaneous_charges) || 0;
    const normalProfit = Math.round((received - paid - misc) * 100) / 100;
    const nextProfit = parsed.decision === 'zero' ? 0 : normalProfit;

    const updated = await prisma.shipment.update({
      where: {
        id: req.params.id,
        ...(req.body?.version !== undefined ? { version: req.body.version } : {}),
      },
      data: {
        profit: nextProfit,
        profit_decision: parsed.decision,
        version: { increment: 1 },
      },
      include: {
        history: {
          orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }],
        },
      },
    });

    safeRevalidateShipments();
    res.json({ success: true, data: updated });
  } catch (err: any) {
    if (err.code === 'P2025') {
      return res.status(409).json({ success: false, message: 'Conflict: This record has been updated by another user. Please refresh.' });
    }
    console.error('[Profit Decision Update Error]', err);
    res.status(500).json({ success: false, message: 'Failed to save profit decision' });
  }
});

router.post('/tracking/detect-carrier', async (req, res) => {
  try {
    const rawNumber = req.body?.trackingNumber ?? req.body?.tracking_number;
    const trackingNumber = typeof rawNumber === 'string' ? rawNumber.trim() : '';
    const rawService = req.body?.service;
    const selectedService = typeof rawService === 'string' ? rawService.trim() : '';

    if (!trackingNumber) {
      return res.status(400).json({ success: false, message: 'Tracking number is required' });
    }

    const dbServices = await prisma.service.findMany({
      where: { is_enabled: true },
      select: { name: true, slug: true },
    });

    const dbByNormalized = new Map<string, { name: string; slug: string }>();
    for (const svc of dbServices) {
      dbByNormalized.set(normalizeServiceSlug(svc.slug), svc);
      dbByNormalized.set(normalizeServiceSlug(svc.name), svc);
    }

    // Credit-protection guard: NEVER send Shadowfax AWBs or Shadowfax service selections to TrackingMore
    const isShadowfaxDirect =
      getTrackingMode(selectedService) === 'shadowfax_direct' ||
      isShadowfaxTrackingNumber(trackingNumber);

    if (isShadowfaxDirect) {
      if (isShadowfaxTrackingNumber(trackingNumber)) {
        let shadowfaxDbMatch: { name: string; slug: string } | undefined;
        for (const slug of SHADOWFAX_DIRECT_SLUGS) {
          const found = dbByNormalized.get(slug);
          if (found) {
            shadowfaxDbMatch = found;
            break;
          }
        }
        return res.json({
          success: true,
          data: {
            trackingNumber,
            matches: [
              {
                courier_code: 'shadowfax',
                courier_name: 'Shadowfax',
                service_slug: shadowfaxDbMatch?.slug || 'shadowfax',
                service_name: shadowfaxDbMatch?.name || 'SHADOWFAX',
              },
            ],
          },
        });
      }

      return res.json({
        success: true,
        data: {
          trackingNumber,
          matches: [],
        },
      });
    }

    const detected = await detectTrackingMoreCarrier(trackingNumber);

    const matches = detected.map((item) => {
      const dbMatch = dbByNormalized.get(normalizeServiceSlug(item.service_slug));
      return {
        courier_code: item.courier_code,
        courier_name: item.courier_name,
        service_slug: dbMatch?.slug || item.service_slug,
        service_name: dbMatch?.name || item.display_name,
      };
    });

    return res.json({
      success: true,
      data: {
        trackingNumber,
        matches,
      },
    });
  } catch (err: any) {
    console.error('[Admin Detect Carrier Error]:', err?.message || err);
    return res.status(500).json({ success: false, message: 'Failed to detect carrier' });
  }
});

router.get('/tracking/alerts', async (_req, res) => {
  try {
    const settingRows = await prisma.systemSetting.findMany({
      where: {
        key: {
          in: [
            TRACKING_ALERT_SETTING_KEYS.domesticNoDataDays,
            TRACKING_ALERT_SETTING_KEYS.internationalNoDataDays,
            TRACKING_ALERT_SETTING_KEYS.stalledTransitDays,
          ],
        },
      },
      select: { key: true, value: true },
    });

    const settingsMap = settingRows.reduce<Record<string, string>>((acc, row) => {
      acc[row.key] = row.value;
      return acc;
    }, {});

    const thresholds = parseTrackingAlertThresholds(settingsMap);

    const candidateShipments = await prisma.shipment.findMany({
      where: {
        is_active: true,
        current_status: { not: 'Delivered' },
        official_tracking_id: { not: null },
        service: { not: null },
      },
      select: {
        id: true,
        tracking_id: true,
        official_tracking_id: true,
        service: true,
        shipment_type: true,
        current_status: true,
        sender_name: true,
        receiver_name: true,
        sender_city: true,
        receiver_city: true,
        destination: true,
        receiver_pincode: true,
        created_at: true,
        history: {
          orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }],
          select: {
            status: true,
            occurred_at: true,
            updated_by: true,
          },
        },
      },
    });

    const nowMs = Date.now();
    const evaluatedAlerts = candidateShipments
      .map((s) => evaluateTrackingAlert(s, thresholds, nowMs))
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => b.ageMs - a.ageMs);

    const candidateAutoKeys = evaluatedAlerts.map((item) => {
      const shipmentRow = candidateShipments.find((s) => s.id === item.shipment.id);
      const token = item.latestCheckpointAt
        ? String(new Date(item.latestCheckpointAt).getTime())
        : `init_${shipmentRow ? new Date(shipmentRow.created_at).getTime() : 0}`;
      return `auto__${item.shipment.id}__${token}`;
    });

    const respondedRows =
      candidateAutoKeys.length > 0
        ? await prisma.adminAlertResponse.findMany({
            where: { alert_key: { in: candidateAutoKeys } },
            select: { alert_key: true },
          })
        : [];
    const respondedSet = new Set(respondedRows.map((r) => r.alert_key));

    const alerts = evaluatedAlerts.map((item, idx) => ({
      ...item,
      isResponded: respondedSet.has(candidateAutoKeys[idx]),
    }));

    return res.json({
      success: true,
      data: {
        thresholds,
        alerts,
      },
    });
  } catch (err: any) {
    console.error('[Admin Tracking Alerts Error]:', err?.message || err);
    return res.status(500).json({ success: false, message: 'Failed to evaluate tracking alerts' });
  }
});

router.post('/shipments/:id/sync', async (req, res) => {
  try {
    const existing = await prisma.shipment.findUnique({
      where: { id: req.params.id },
      select: { service: true },
    });

    const result =
      existing && getTrackingMode(existing.service) === 'trackingmore'
        ? await syncShipmentWithTrackingMore(req.params.id, { createIfMissing: true })
        : await (await import('@/lib/courier/sync')).syncTracking(req.params.id);

    safeRevalidateShipments();
    res.json({ success: true, data: result });
  } catch (err: any) {
    console.error(`Admin Sync Error for ${req.params.id}:`, err);
    res.status(500).json({ success: false, message: err.message || 'Courier synchronization failed' });
  }
});


router.get('/shipments/export', async (req, res) => {
  try {
    const { search, status, courier, startDate, endDate, isActive } = req.query;
    const where: Record<string, unknown> = {};
    if (isActive !== undefined) {
      where.is_active = isActive === 'true';
    } else {
      where.is_active = true;
    }

    if (typeof status === 'string' && status) {
      const statusLower = status.trim().toLowerCase();
      if (statusLower === 'non-delivered') {
        where.AND = [
          { current_status: { not: 'Delivered' } },
          {
            NOT: {
              OR: [
                { current_status: { contains: 'cancel', mode: 'insensitive' } },
                { current_status: { contains: 'canceled', mode: 'insensitive' } },
                { current_status: { contains: 'return', mode: 'insensitive' } },
                { current_status: { startsWith: 'rto', mode: 'insensitive' } },
              ],
            },
          },
        ];
      } else if (statusLower === 'returned/cancelled' || statusLower === 'cancelled/returned') {
        where.AND = [
          {
            OR: [
              { current_status: { contains: 'cancel', mode: 'insensitive' } },
              { current_status: { contains: 'canceled', mode: 'insensitive' } },
              { current_status: { contains: 'return', mode: 'insensitive' } },
              { current_status: { startsWith: 'rto', mode: 'insensitive' } },
            ],
          },
        ];
      } else {
        where.current_status = status;
      }
    }
    if (courier) where.courier = courier;
    
    if (startDate && endDate) {
      where.booked_date = { gte: new Date(startDate as string), lte: new Date(endDate as string) };
    }
    
    if (search) {
      where.OR = [
        { tracking_id: { contains: search as string, mode: 'insensitive' } },
        { official_tracking_id: { contains: search as string, mode: 'insensitive' } },
        { sender_name: { contains: search as string, mode: 'insensitive' } },
        { receiver_name: { contains: search as string, mode: 'insensitive' } },
        { sender_phone: { contains: search as string, mode: 'insensitive' } },
        { receiver_phone: { contains: search as string, mode: 'insensitive' } },
      ];
    }

    const shipments = await prisma.shipment.findMany({
      where,
      orderBy: [
        { booked_date: 'desc' },
        { created_at: 'desc' }
      ]
    });

    const fields = [
      'Tracking Number', 'Sender Name', 'Sender Mobile', 'Origin', 
      'Receiver Name', 'Receiver Mobile', 'Destination', 'Shipment Type', 
      'Courier Service', 'Service Through', 'Medium', 'Current Status', 'Weight', 
      'Book Date', 'Book Time', 'Estimated Delivery', 'Profit', 
      'Paid Amount', 'Received Amount', 'Misc Charges', 'Active/Inactive'
    ];

    const csv = [
      fields.join(','),
      ...shipments.map((s: Shipment) => {
        const row = [
          s.tracking_id,
          s.sender_name,
          s.sender_phone,
          s.sender_city || s.origin,
          s.receiver_name,
          s.receiver_phone,
          s.receiver_city || s.destination,
          s.shipment_type,
          s.service,
          s.service_through,
          (s as any).medium || '',
          s.current_status,
          s.weight,
          s.booked_date ? toBusinessDateInput(s.booked_date) : '',
          s.booked_date ? toBusinessTimeInput(s.booked_date) : '',
          s.estimated_delivery ? (s.estimated_delivery instanceof Date && !isNaN(s.estimated_delivery.getTime()) ? s.estimated_delivery.toISOString().split('T')[0] : String(s.estimated_delivery).split('T')[0]) : '',
          s.profit,
          s.paid_amount,
          s.received_amount,
          (s as any).miscellaneous_charges ?? 0,
          s.is_active ? 'Active' : 'Inactive'
        ];
        return row.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',');
      })
    ].join('\n');

    res.header('Content-Type', 'text/csv');
    res.attachment('shipments_export.csv');
    return res.send(csv);
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error' });
  }
});

router.get('/shipments', async (req, res) => {
  try {
    const { search, status, stage, courier, startDate, endDate, isActive, olderThan31Days, page = '1', limit = '10' } = req.query;

    const data = await getShipmentsList({
      search: search as string | undefined,
      status: status as string | undefined,
      stage: stage !== undefined && stage !== '' ? (stage as string) : undefined,
      courier: courier as string | undefined,
      startDate: startDate as string | undefined,
      endDate: endDate as string | undefined,
      isActive: isActive !== undefined ? isActive === 'true' : true,
      olderThan31Days: olderThan31Days === 'true',
      page: Number(page),
      limit: Number(limit),
    });

    res.json({ success: true, data });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});


router.get('/shipments/:id', async (req, res) => {
  try {
    const shipment = await prisma.shipment.findUnique({
      where: { id: req.params.id },
      include: { history: { orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }] } }
    });
    if (!shipment) return res.status(404).json({ success: false, message: 'Not found'  });
    safeRevalidateShipments();

    // If customer_update was previously auto-defaulted from a courier event note or status,
    // clear it so it's not pre-populated in the admin form
    if (shipment.customer_update && shipment.history?.length > 0) {
      const isDelhivery = isDelhiveryService(shipment.service, shipment.service_through, shipment.courier);
      if (isDelhivery) {
        const raw = shipment.customer_update.trim().toLowerCase();
        const matchesCourierHistory = shipment.history.some(h => {
          const hNote = (h.note || '').replace(/\[(?:ID|PKG|WBN|AWB):[^\]]+\]/gi, '').trim().toLowerCase();
          const hStatus = (h.status || '').trim().toLowerCase();
          return (hNote && hNote === raw) || (hStatus && hStatus === raw);
        });
        if (matchesCourierHistory) {
          shipment.customer_update = null;
        }
      }
    }

    res.json({ success: true, data: shipment });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});



const generateTrackingId = async () => {
  const randomNum = crypto.randomInt(1000000000, 10000000000);
  return `KSR${randomNum}`;
};

async function persistShipmentWithSideEffects(params: {
  shipmentData: Record<string, any>;
  medium?: string | null;
  sourceQuoteId?: string | null;
  adminUserId?: string | null;
  reservedTrackingIds?: Set<string>;
  skipRevalidate?: boolean;
  swallowTrackingMoreErrors?: boolean;
  cachedCustomerIds?: Map<string, string>;
  pendingWebhookAwbs?: Set<string>;
  deferShadowfaxSync?: boolean;
}): Promise<{
  shipment: any;
  trackingWarning?: string;
}> {
  const {
    shipmentData,
    medium,
    sourceQuoteId,
    adminUserId = null,
    reservedTrackingIds,
    skipRevalidate = false,
    swallowTrackingMoreErrors = false,
    cachedCustomerIds,
    pendingWebhookAwbs,
    deferShadowfaxSync = false,
  } = params;

  const data = { ...shipmentData };
  delete data.customer_id;
  delete data.customer;

  const normalizedBatchMobile = cachedCustomerIds
    ? normalizeCustomerMobile(typeof data.sender_phone === 'string' ? data.sender_phone : null)
    : null;
  const cachedCustomerId = normalizedBatchMobile ? cachedCustomerIds?.get(normalizedBatchMobile) : undefined;

  if (cachedCustomerId) {
    data.customer_id = cachedCustomerId;
  } else {
    const linkedCustomerId = await upsertAndLinkCustomerForShipment({
      sender_name: data.sender_name,
      sender_phone: data.sender_phone,
      sender_city: data.sender_city,
      sender_email: data.sender_email,
      sender_address: data.sender_address,
      sender_pincode: data.sender_pincode,
    });
    if (linkedCustomerId) {
      data.customer_id = linkedCustomerId;
      if (normalizedBatchMobile && cachedCustomerIds) {
        cachedCustomerIds.set(normalizedBatchMobile, linkedCustomerId);
      }
    }
  }

  let shipment: any;
  let attempts = 0;
  const maxAttempts = 3;

  while (attempts < maxAttempts) {
    try {
      let tracking_id = await generateTrackingId();
      if (reservedTrackingIds) {
        let localDraws = 0;
        while (reservedTrackingIds.has(tracking_id) && localDraws < 10) {
          tracking_id = await generateTrackingId();
          localDraws++;
        }
        reservedTrackingIds.add(tracking_id);
      }

      const createShipmentOp = prisma.shipment.create({
        data: {
          ...data,
          ...(medium ? { medium } : {}),
          tracking_id,
          history: {
            create: {
              status: 'Shipment Created',
              location: data.origin || null,
              occurred_at: data.booked_date,
              updated_by: adminUserId,
              note: sourceQuoteId ? `Created from Quote ${sourceQuoteId}` : 'Shipment created',
            },
          },
        } as any,
      });

      if (sourceQuoteId) {
        const updateQuoteOp = prisma.quotationRequest.update({
          where: { id: sourceQuoteId },
          data: {
            status: 'Closed',
            history: {
              create: {
                status: 'Closed',
                occurred_at: new Date(),
                updated_by: adminUserId,
                note: `Closed due to Shipment Creation`,
              },
            },
          },
        });

        const [createdShipment] = await prisma.$transaction([createShipmentOp, updateQuoteOp]);
        shipment = createdShipment;
      } else {
        shipment = await createShipmentOp;
      }

      if (medium && shipment && !shipment.medium) {
        shipment.medium = medium;
      }

      break;
    } catch (e: any) {
      if (e.code === 'P2002' && e.meta?.target?.includes('tracking_id')) {
        attempts++;
        if (attempts >= maxAttempts) {
          throw new Error('Failed to generate unique tracking ID after 3 attempts');
        }
      } else {
        throw e;
      }
    }
  }

  // Replay pending webhooks if any arrived before shipment creation
  const normalizedOfficialKey = (shipment?.official_tracking_id || '').trim().toUpperCase();
  const shouldCheckPendingWebhooks =
    Boolean(shipment && shipment.official_tracking_id) &&
    (!pendingWebhookAwbs || pendingWebhookAwbs.has(normalizedOfficialKey));

  if (shouldCheckPendingWebhooks && shipment && shipment.official_tracking_id) {
    try {
      const pendingEvents = await prisma.pendingWebhookEvent.findMany({
        where: { official_tracking_id: shipment.official_tracking_id },
        orderBy: { created_at: 'asc' },
      });

      if (pendingEvents.length > 0) {
        const { extractWebhookFieldsFromPending, processWebhookEventCore } = await import('./webhooks');
        for (const pending of pendingEvents) {
          try {
            const payload = pending.payload as any;
            const {
              eventStatus,
              eventLocation,
              eventTimeStr,
              eventCustomerUpdate,
              estimatedDeliveryStr,
            } = extractWebhookFieldsFromPending(pending.provider, payload);

            if (eventStatus) {
              const result = await processWebhookEventCore(
                shipment.official_tracking_id,
                pending.provider,
                eventStatus,
                eventLocation,
                eventTimeStr,
                eventCustomerUpdate,
                estimatedDeliveryStr,
                payload
              );

              if (result.status >= 200 && result.status < 300) {
                await prisma.pendingWebhookEvent.delete({ where: { id: pending.id } });
              }
            }
          } catch (e) {
            console.error(`[Pending Webhook] Failed to process pending event ${pending.id}:`, e);
          }
        }
      }
    } catch (err) {
      console.error('[Pending Webhook] Error fetching/processing pending events:', err);
    }
  }

  let trackingWarning: string | undefined;
  if (
    shipment &&
    shipment.official_tracking_id &&
    getTrackingMode(shipment.service) === 'shadowfax_direct' &&
    !deferShadowfaxSync
  ) {
    if (process.env.SHADOWFAX_API_TOKEN?.trim()) {
      try {
        const sfxResult = await syncTracking(shipment.id);
        if (sfxResult && sfxResult.new_events > 0) {
          const refreshed = await prisma.shipment.findUnique({
            where: { id: shipment.id },
            include: { history: { orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }] } },
          });
          if (refreshed) {
            shipment = refreshed;
          }
        }
      } catch (sfxErr: any) {
        const msg = sfxErr?.message || 'Shadowfax initial tracking sync failed.';
        trackingWarning = msg;
        console.warn(`[Admin Shadowfax Sync] Non-blocking sync error for ${shipment.tracking_id}:`, msg);
      }
    }
  } else if (
    // Credit protection: only register with TrackingMore when mode === 'trackingmore'
    shipment &&
    shipment.official_tracking_id &&
    getTrackingMode(shipment.service) === 'trackingmore'
  ) {
    try {
      const syncResult = await registerAndSyncTrackingMore(shipment.id);
      if (syncResult && (!syncResult.success || (syncResult.skipped && syncResult.reason))) {
        trackingWarning = syncResult.reason || 'TrackingMore registration did not complete immediately.';
        console.warn(`[Admin Create Shipment] TrackingMore warning for ${shipment.tracking_id}: ${trackingWarning}`);
      }
      if (syncResult && syncResult.new_events > 0) {
        const refreshed = await prisma.shipment.findUnique({
          where: { id: shipment.id },
          include: { history: { orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }] } },
        });
        if (refreshed) {
          shipment = refreshed;
        }
      }
    } catch (tmErr: any) {
      if (!swallowTrackingMoreErrors) {
        throw tmErr;
      }
      trackingWarning = tmErr?.message || 'TrackingMore registration failed.';
      console.warn(`[Admin Bulk Shipment] TrackingMore exception for ${shipment.tracking_id}:`, trackingWarning);
    }
  }

  if (!skipRevalidate) {
    safeRevalidateShipments(shipment?.id);
  }

  return { shipment, trackingWarning };
}

router.post('/shipments/bulk', async (req, res) => {
  try {
    const rawRows = req.body?.rows;
    if (!Array.isArray(rawRows) || rawRows.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'rows must be a non-empty array of shipments',
      });
    }

    if (rawRows.length > MAX_BULK_SHIPMENT_ROWS) {
      return res.status(400).json({
        success: false,
        message: `Maximum ${MAX_BULK_SHIPMENT_ROWS} rows allowed per bulk upload`,
      });
    }

    const candidateOfficialIds = Array.from(
      new Set(
        rawRows.flatMap((row: any) => {
          const rawId =
            row && typeof row.official_tracking_id === 'string'
              ? row.official_tracking_id.trim()
              : row?.official_tracking_id !== undefined && row?.official_tracking_id !== null
                ? String(row.official_tracking_id).trim()
                : '';
          return rawId ? [rawId, rawId.toUpperCase(), rawId.toLowerCase()] : [];
        })
      )
    );

    const [enabledServices, existingOfficialRows, candidatePendingRows] = await Promise.all([
      prisma.service.findMany({
        where: { is_enabled: true },
        select: { slug: true, name: true },
      }),
      candidateOfficialIds.length > 0
        ? prisma.shipment.findMany({
            where: { official_tracking_id: { in: candidateOfficialIds } },
            select: { official_tracking_id: true },
          })
        : Promise.resolve([] as Array<{ official_tracking_id: string | null }>),
      candidateOfficialIds.length > 0
        ? prisma.pendingWebhookEvent.findMany({
            where: { official_tracking_id: { in: candidateOfficialIds } },
            select: { official_tracking_id: true },
          })
        : Promise.resolve([] as Array<{ official_tracking_id: string }>),
    ]);
    const pendingWebhookAwbs = new Set<string>(
      candidatePendingRows
        .map((r) => (r.official_tracking_id || '').trim().toUpperCase())
        .filter(Boolean)
    );

    const existingOfficialIds = new Set<string>(
      existingOfficialRows
        .map((r) => (r.official_tracking_id || '').trim().toUpperCase())
        .filter(Boolean)
    );
    const seenOfficialIds = new Set<string>();
    const cachedCustomerIds = new Map<string, string>();
    const shadowfaxSyncQueue: Array<{ createdIdx: number; shipmentId: string; officialAwb: string }> = [];

    const created: BulkUploadCreatedItem[] = [];
    const errors: BulkUploadErrorItem[] = [];
    const reservedTrackingIds = new Set<string>();
    const adminUserId = (req as any).user?.id || null;
    const bulkStartedAt = Date.now();

    interface ValidatedBulkJob {
      rowIndex: number;
      norm: NonNullable<ReturnType<typeof validateAndNormalizeBulkRow>['normalized']>;
      mode: ReturnType<typeof getTrackingMode>;
    }
    const validatedJobs: ValidatedBulkJob[] = [];

    for (let idx = 0; idx < rawRows.length; idx++) {
      const rawRow = rawRows[idx] && typeof rawRows[idx] === 'object' ? rawRows[idx] : {};
      const rowIndex =
        typeof rawRow.rowIndex === 'number' && Number.isFinite(rawRow.rowIndex)
          ? rawRow.rowIndex
          : idx + 1;
      const officialIdForReport =
        rawRow.official_tracking_id !== undefined && rawRow.official_tracking_id !== null
          ? String(rawRow.official_tracking_id).trim()
          : '';

      const validation = validateAndNormalizeBulkRow(rawRow, {
        enabledServices,
        existingOfficialIds,
        seenOfficialIds,
      });

      if (!validation.valid || !validation.normalized) {
        errors.push({
          rowIndex,
          official_tracking_id: officialIdForReport,
          error: validation.errors.join('; ') || 'Invalid row data',
        });
        continue;
      }

      validatedJobs.push({
        rowIndex,
        norm: validation.normalized,
        mode: getTrackingMode(validation.normalized.service),
      });
    }

    // Pre-resolve unique customer mobiles once so concurrent inserts share customer_id without contention
    for (const job of validatedJobs) {
      const mobile = normalizeCustomerMobile(job.norm.sender_phone);
      if (!mobile || cachedCustomerIds.has(mobile)) continue;
      const linkedId = await upsertAndLinkCustomerForShipment({
        sender_name: job.norm.sender_name,
        sender_phone: job.norm.sender_phone,
        sender_city: job.norm.sender_city,
        sender_email: job.norm.sender_email,
        sender_address: job.norm.sender_address,
        sender_pincode: job.norm.sender_pincode,
      });
      if (linkedId) {
        cachedCustomerIds.set(mobile, linkedId);
      }
    }

    const createJobShipment = async (job: ValidatedBulkJob) => {
      const { rowIndex, norm, mode } = job;
      const isInitialCancelledOrReturned = isCancelledOrReturnedStatus('Shipment Created');
      try {
        const { shipment, trackingWarning } = await persistShipmentWithSideEffects({
          shipmentData: {
            official_tracking_id: norm.official_tracking_id,
            booked_date: norm.booked_date,
            estimated_delivery: norm.estimated_delivery,
            shipment_type: norm.shipment_type,
            service: norm.service,
            service_through: norm.service_through,
            sender_name: norm.sender_name,
            sender_phone: norm.sender_phone,
            sender_city: norm.sender_city,
            sender_email: norm.sender_email,
            sender_address: norm.sender_address,
            sender_state: norm.sender_state,
            sender_pincode: norm.sender_pincode,
            sender_country: norm.sender_country,
            receiver_name: norm.receiver_name,
            receiver_phone: norm.receiver_phone,
            receiver_city: norm.receiver_city,
            receiver_pincode: norm.receiver_pincode,
            receiver_email: norm.receiver_email,
            receiver_address: norm.receiver_address,
            receiver_state: norm.receiver_state,
            receiver_country: norm.receiver_country,
            origin: norm.origin,
            destination: norm.destination,
            weight: norm.weight,
            num_packages: norm.num_packages,
            paid_amount: norm.paid_amount,
            received_amount: norm.received_amount,
            miscellaneous_charges: norm.miscellaneous_charges,
            profit: isInitialCancelledOrReturned ? 0 : norm.profit,
            profit_decision: isInitialCancelledOrReturned ? 'zero' : null,
            description: norm.description,
            internal_notes: norm.internal_notes,
            tracking_type: 'manual',
            current_status: 'Shipment Created',
          },
          medium: norm.medium,
          adminUserId,
          reservedTrackingIds,
          skipRevalidate: true,
          swallowTrackingMoreErrors: true,
          cachedCustomerIds,
          pendingWebhookAwbs,
          deferShadowfaxSync: true,
        });

        const createdIdx =
          created.push({
            rowIndex,
            tracking_id: shipment.tracking_id,
            official_tracking_id: shipment.official_tracking_id,
            service: shipment.service,
            ...(trackingWarning ? { tracking_warning: trackingWarning } : {}),
          }) - 1;

        if (mode === 'shadowfax_direct' && shipment.official_tracking_id) {
          shadowfaxSyncQueue.push({
            createdIdx,
            shipmentId: shipment.id,
            officialAwb: String(shipment.official_tracking_id).trim(),
          });
        }
      } catch (rowErr: any) {
        const msg =
          rowErr?.code === 'P2002' &&
          Array.isArray(rowErr?.meta?.target) &&
          rowErr.meta.target.includes('official_tracking_id')
            ? 'Official tracking number must be unique'
            : rowErr?.message || 'Failed to create shipment';
        errors.push({
          rowIndex,
          official_tracking_id: norm.official_tracking_id,
          error: msg,
        });
      }
    };

    const fastJobs = validatedJobs.filter((j) => j.mode !== 'trackingmore');
    const trackingMoreJobs = validatedJobs.filter((j) => j.mode === 'trackingmore');

    const runPerRowFallback = async () => {
      if (fastJobs.length > 0) {
        const insertConcurrency = 6;
        let cursor = 0;
        const workers = Array.from(
          { length: Math.min(insertConcurrency, fastJobs.length) },
          async () => {
            while (true) {
              const idx = cursor++;
              if (idx >= fastJobs.length) return;
              const job = fastJobs[idx];
              if (Date.now() - bulkStartedAt >= 38_000) {
                errors.push({
                  rowIndex: job.rowIndex,
                  official_tracking_id: job.norm.official_tracking_id,
                  error: 'Batch time budget reached; please re-upload remaining rows',
                });
                continue;
              }
              await createJobShipment(job);
            }
          }
        );
        await Promise.all(workers);
      }

      for (let i = 0; i < trackingMoreJobs.length; i++) {
        const job = trackingMoreJobs[i];
        if (Date.now() - bulkStartedAt >= 38_000) {
          errors.push({
            rowIndex: job.rowIndex,
            official_tracking_id: job.norm.official_tracking_id,
            error: 'Batch time budget reached; please re-upload remaining rows',
          });
          continue;
        }
        if (i > 0) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        await createJobShipment(job);
      }
    };

    if (validatedJobs.length > 0) {
      let batchInserted = false;
      try {
        // Generate unique IDs and KSR tracking numbers upfront, checking DB for collisions in 1 query
        const trackingIds: string[] = [];
        for (let i = 0; i < validatedJobs.length; i++) {
          let tid = await generateTrackingId();
          let draws = 0;
          while (reservedTrackingIds.has(tid) && draws < 10) {
            tid = await generateTrackingId();
            draws++;
          }
          reservedTrackingIds.add(tid);
          trackingIds.push(tid);
        }

        const existingTids = await prisma.shipment.findMany({
          where: { tracking_id: { in: trackingIds } },
          select: { tracking_id: true },
        });
        if (existingTids.length > 0) {
          const collidingSet = new Set(existingTids.map((r) => r.tracking_id));
          for (let i = 0; i < trackingIds.length; i++) {
            if (collidingSet.has(trackingIds[i])) {
              let nextTid = await generateTrackingId();
              let draws = 0;
              while ((reservedTrackingIds.has(nextTid) || collidingSet.has(nextTid)) && draws < 10) {
                nextTid = await generateTrackingId();
                draws++;
              }
              reservedTrackingIds.add(nextTid);
              trackingIds[i] = nextTid;
            }
          }
        }

        const isInitialCancelledOrReturned = isCancelledOrReturnedStatus('Shipment Created');
        const shipmentCreateInputs: Prisma.ShipmentCreateManyInput[] = [];
        const historyCreateInputs: Prisma.ShipmentStatusHistoryCreateManyInput[] = [];
        const preparedJobs: Array<{
          job: ValidatedBulkJob;
          shipmentId: string;
          trackingId: string;
        }> = [];

        for (let i = 0; i < validatedJobs.length; i++) {
          const job = validatedJobs[i];
          const norm = job.norm;
          const shipmentId = crypto.randomUUID();
          const trackingId = trackingIds[i];
          const mobile = normalizeCustomerMobile(norm.sender_phone);
          const customerId = mobile ? cachedCustomerIds.get(mobile) ?? null : null;

          shipmentCreateInputs.push({
            id: shipmentId,
            tracking_id: trackingId,
            official_tracking_id: norm.official_tracking_id,
            booked_date: norm.booked_date,
            estimated_delivery: norm.estimated_delivery,
            shipment_type: norm.shipment_type,
            service: norm.service,
            service_through: norm.service_through,
            medium: norm.medium,
            sender_name: norm.sender_name,
            sender_phone: norm.sender_phone,
            sender_city: norm.sender_city,
            sender_email: norm.sender_email,
            sender_address: norm.sender_address,
            sender_state: norm.sender_state,
            sender_pincode: norm.sender_pincode,
            sender_country: norm.sender_country,
            receiver_name: norm.receiver_name,
            receiver_phone: norm.receiver_phone,
            receiver_city: norm.receiver_city,
            receiver_pincode: norm.receiver_pincode,
            receiver_email: norm.receiver_email,
            receiver_address: norm.receiver_address,
            receiver_state: norm.receiver_state,
            receiver_country: norm.receiver_country,
            origin: norm.origin,
            destination: norm.destination,
            weight: norm.weight,
            num_packages: norm.num_packages,
            paid_amount: norm.paid_amount,
            received_amount: norm.received_amount,
            miscellaneous_charges: norm.miscellaneous_charges,
            profit: isInitialCancelledOrReturned ? 0 : norm.profit,
            profit_decision: isInitialCancelledOrReturned ? 'zero' : null,
            description: norm.description,
            internal_notes: norm.internal_notes,
            tracking_type: 'manual',
            current_status: 'Shipment Created',
            customer_id: customerId,
          });

          historyCreateInputs.push({
            shipment_id: shipmentId,
            status: 'Shipment Created',
            location: norm.origin || null,
            occurred_at: norm.booked_date,
            updated_by: adminUserId,
            note: 'Shipment created',
          });

          preparedJobs.push({ job, shipmentId, trackingId });
        }

        // Single atomic SQL bulk insert for shipments + initial status history (2 queries total)
        await prisma.$transaction([
          prisma.shipment.createMany({ data: shipmentCreateInputs }),
          prisma.shipmentStatusHistory.createMany({ data: historyCreateInputs }),
        ]);

        batchInserted = true;

        // Post-insert replay for any matching pre-queued PendingWebhookEvent rows
        for (let i = 0; i < preparedJobs.length; i++) {
          const { job, shipmentId, trackingId } = preparedJobs[i];
          const officialUpper = job.norm.official_tracking_id.trim().toUpperCase();
          let trackingWarning: string | undefined;

          if (pendingWebhookAwbs.has(officialUpper)) {
            try {
              const pendingEvents = await prisma.pendingWebhookEvent.findMany({
                where: { official_tracking_id: { equals: job.norm.official_tracking_id, mode: 'insensitive' } },
                orderBy: { created_at: 'asc' },
              });
              if (pendingEvents.length > 0) {
                const { extractWebhookFieldsFromPending, processWebhookEventCore } = await import('./webhooks');
                for (const pending of pendingEvents) {
                  try {
                    const payload = pending.payload as any;
                    const {
                      eventStatus,
                      eventLocation,
                      eventTimeStr,
                      eventCustomerUpdate,
                      estimatedDeliveryStr,
                    } = extractWebhookFieldsFromPending(pending.provider, payload);
                    if (eventStatus) {
                      const replayRes = await processWebhookEventCore(
                        job.norm.official_tracking_id,
                        pending.provider,
                        eventStatus,
                        eventLocation,
                        eventTimeStr,
                        eventCustomerUpdate,
                        estimatedDeliveryStr,
                        payload
                      );
                      if (replayRes.status >= 200 && replayRes.status < 300) {
                        await prisma.pendingWebhookEvent.delete({ where: { id: pending.id } });
                      }
                    }
                  } catch (e) {
                    console.error(`[Bulk Upload] Pending webhook replay failed for ${pending.id}:`, e);
                  }
                }
              }
            } catch (pendingErr) {
              console.warn(`[Bulk Upload] Pending webhook lookup failed for ${job.norm.official_tracking_id}:`, pendingErr);
            }
          }

          // Strict credit protection: only trackingmore mode calls registerAndSyncTrackingMore
          if (job.mode === 'trackingmore') {
            try {
              if (i > 0) {
                await new Promise((resolve) => setTimeout(resolve, 100));
              }
              const syncResult = await registerAndSyncTrackingMore(shipmentId);
              if (syncResult && (!syncResult.success || (syncResult.skipped && syncResult.reason))) {
                trackingWarning =
                  syncResult.reason || 'TrackingMore registration did not complete immediately.';
              }
            } catch (tmErr: any) {
              trackingWarning = tmErr?.message || 'TrackingMore registration failed.';
              console.warn(`[Admin Bulk Shipment] TrackingMore warning for ${trackingId}:`, trackingWarning);
            }
          }

          const createdIdx =
            created.push({
              rowIndex: job.rowIndex,
              tracking_id: trackingId,
              official_tracking_id: job.norm.official_tracking_id,
              service: job.norm.service,
              ...(trackingWarning ? { tracking_warning: trackingWarning } : {}),
            }) - 1;

          if (job.mode === 'shadowfax_direct') {
            shadowfaxSyncQueue.push({
              createdIdx,
              shipmentId,
              officialAwb: job.norm.official_tracking_id.trim(),
            });
          }
        }
      } catch (bulkCreateErr: any) {
        console.warn(
          '[Bulk Upload] Batch createMany fell back to per-row insert:',
          bulkCreateErr?.message || bulkCreateErr
        );
      }

      if (!batchInserted) {
        await runPerRowFallback();
      }
    }

    created.sort((a, b) => a.rowIndex - b.rowIndex);
    errors.sort((a, b) => a.rowIndex - b.rowIndex);

    // Batch-sync newly created shadowfax_direct shipments via bulk_track API (zero TrackingMore calls).
    // Offload to Next.js after() when x-internal-request-id is available so HTTP response returns immediately.
    if (shadowfaxSyncQueue.length > 0 && Boolean((process.env.SHADOWFAX_API_TOKEN || '').trim())) {
      const syncJobsCopy = shadowfaxSyncQueue.map((j) => ({
        shipmentId: j.shipmentId,
        officialAwb: j.officialAwb,
      }));
      const runShadowfaxPostSync = async (maxDurationMs: number) => {
        const syncStart = Date.now();
        let shadowfaxBulkMap = new Map<string, TrackingResponse>();
        try {
          const sfxAwbs = syncJobsCopy.map((j) => j.officialAwb).filter(Boolean);
          const chunkCount = Math.max(1, Math.ceil(sfxAwbs.length / 50));
          const perChunkTimeoutMs = Math.min(
            8_000,
            Math.max(2_000, Math.floor((maxDurationMs - 2_000) / chunkCount))
          );
          shadowfaxBulkMap = await bulkTrackShadowfax(sfxAwbs, { timeoutMs: perChunkTimeoutMs });
        } catch (bulkErr: any) {
          console.warn(
            '[Bulk Upload] Shadowfax bulk pre-fetch warning:',
            bulkErr?.message || bulkErr
          );
        }

        if (shadowfaxBulkMap.size > 0) {
          const syncConcurrency = 4;
          let cursor = 0;
          const workers = Array.from(
            { length: Math.min(syncConcurrency, syncJobsCopy.length) },
            async () => {
              while (true) {
                if (Date.now() - syncStart >= maxDurationMs) return;
                const idx = cursor++;
                if (idx >= syncJobsCopy.length) return;
                const job = syncJobsCopy[idx];
                const prefetched = shadowfaxBulkMap.get(job.officialAwb.trim().toUpperCase());
                if (!prefetched) continue;
                try {
                  await syncTracking(job.shipmentId, { prefetchedTrackingData: prefetched });
                } catch (syncErr: any) {
                  console.warn(
                    `[Bulk Upload] Shadowfax sync deferred for ${job.officialAwb}:`,
                    syncErr?.message || syncErr
                  );
                }
              }
            }
          );
          await Promise.all(workers);
        }
      };

      const requestId = req.headers['x-internal-request-id'] as string | undefined;
      if (requestId) {
        registerBackgroundTask(requestId, async () => {
          await runShadowfaxPostSync(25_000);
          safeRevalidateShipments();
        });
      } else {
        const remainingBeforeBulkMs = 42_000 - (Date.now() - bulkStartedAt);
        if (remainingBeforeBulkMs > 4_000) {
          await runShadowfaxPostSync(remainingBeforeBulkMs);
        }
      }
    }

    if (created.length > 0) {
      safeRevalidateShipments();
    }

    return res.json({
      success: true,
      data: {
        total: rawRows.length,
        createdCount: created.length,
        failedCount: errors.length,
        created,
        errors,
      },
    });
  } catch (err: any) {
    console.error('[Bulk Upload Error]:', err);
    return res.status(500).json({
      success: false,
      message: err?.message || 'Bulk upload failed',
    });
  }
});

router.post('/shipments/bulk-update-tracking', async (req, res) => {
  try {
    const rawRows = req.body?.rows;
    if (!Array.isArray(rawRows) || rawRows.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'rows must be a non-empty array of tracking updates',
      });
    }

    if (rawRows.length > MAX_BULK_EDIT_TRACKING_ROWS) {
      return res.status(400).json({
        success: false,
        message: `Maximum ${MAX_BULK_EDIT_TRACKING_ROWS} rows allowed per bulk tracking update`,
      });
    }

    const dryRun = Boolean(req.body?.dryRun);
    const autoSync =
      req.body?.autoSync !== undefined ? Boolean(req.body.autoSync) : !dryRun;

    const normalizedInputs = rawRows.map((raw: any, idx: number) => {
      const obj = raw && typeof raw === 'object' ? raw : {};
      const rowIndex =
        typeof obj.rowIndex === 'number' && Number.isFinite(obj.rowIndex)
          ? obj.rowIndex
          : idx + 1;
      const trackingId =
        obj.tracking_id !== undefined && obj.tracking_id !== null
          ? String(obj.tracking_id).trim().toUpperCase()
          : '';
      const id =
        obj.id !== undefined && obj.id !== null ? String(obj.id).trim() : '';
      const newOfficialId =
        obj.new_official_tracking_id !== undefined && obj.new_official_tracking_id !== null
          ? String(obj.new_official_tracking_id).trim()
          : '';
      return { rowIndex, trackingId, id, newOfficialId };
    });

    const trackingIdCandidates = Array.from(
      new Set(
        normalizedInputs.flatMap((r) =>
          r.trackingId ? [r.trackingId, r.trackingId.toLowerCase()] : []
        )
      )
    );
    const uuidCandidates = Array.from(
      new Set(normalizedInputs.map((r) => r.id).filter((id) => UUID_REGEX.test(id)))
    );

    const shipmentOrFilters: Prisma.ShipmentWhereInput[] = [];
    if (trackingIdCandidates.length > 0) {
      shipmentOrFilters.push({ tracking_id: { in: trackingIdCandidates } });
    }
    if (uuidCandidates.length > 0) {
      shipmentOrFilters.push({ id: { in: uuidCandidates } });
    }

    const targetShipments =
      shipmentOrFilters.length > 0
        ? await prisma.shipment.findMany({
            where: { OR: shipmentOrFilters },
            select: {
              id: true,
              tracking_id: true,
              official_tracking_id: true,
              booked_date: true,
              service: true,
              current_status: true,
              profit_decision: true,
              paid_amount: true,
              received_amount: true,
              miscellaneous_charges: true,
              version: true,
            },
          })
        : [];

    const byTrackingIdUpper = new Map<string, (typeof targetShipments)[number]>();
    const byId = new Map<string, (typeof targetShipments)[number]>();
    for (const s of targetShipments) {
      if (s.tracking_id) {
        byTrackingIdUpper.set(s.tracking_id.trim().toUpperCase(), s);
      }
      byId.set(s.id, s);
    }

    const candidateNewOfficialIds = Array.from(
      new Set(
        normalizedInputs.flatMap((r) =>
          r.newOfficialId
            ? [r.newOfficialId, r.newOfficialId.toUpperCase(), r.newOfficialId.toLowerCase()]
            : []
        )
      )
    );

    const existingOfficialOwners =
      candidateNewOfficialIds.length > 0
        ? await prisma.shipment.findMany({
            where: { official_tracking_id: { in: candidateNewOfficialIds } },
            select: {
              id: true,
              tracking_id: true,
              official_tracking_id: true,
            },
          })
        : [];

    const ownerByOfficialLower = new Map<
      string,
      { id: string; tracking_id: string; official_tracking_id: string | null }
    >();
    for (const owner of existingOfficialOwners) {
      const key = (owner.official_tracking_id || '').trim().toLowerCase();
      if (key) {
        ownerByOfficialLower.set(key, owner);
      }
    }

    const updated: BulkEditTrackingUpdatedItem[] = [];
    const errors: BulkEditTrackingErrorItem[] = [];
    const seenNewOfficialLower = new Map<string, number>();
    const seenTargetIds = new Set<string>();

    interface ValidatedUpdateRow {
      rowIndex: number;
      shipment: (typeof targetShipments)[number];
      oldOfficialId: string | null;
      newOfficialId: string;
    }
    const rowsToUpdate: ValidatedUpdateRow[] = [];
    let unchangedCount = 0;

    for (const row of normalizedInputs) {
      if (!row.trackingId && !row.id) {
        errors.push({
          rowIndex: row.rowIndex,
          tracking_id: row.trackingId || undefined,
          id: row.id || undefined,
          new_official_tracking_id: row.newOfficialId || undefined,
          error: 'Either tracking_id (KSR...) or id is required',
        });
        continue;
      }

      let target = row.trackingId ? byTrackingIdUpper.get(row.trackingId) : undefined;
      if (!target && row.id) {
        target = byId.get(row.id);
      }

      if (!target) {
        errors.push({
          rowIndex: row.rowIndex,
          tracking_id: row.trackingId || undefined,
          id: row.id || undefined,
          new_official_tracking_id: row.newOfficialId || undefined,
          error: `Shipment not found for ${row.trackingId || row.id}`,
        });
        continue;
      }

      if (seenTargetIds.has(target.id)) {
        errors.push({
          rowIndex: row.rowIndex,
          tracking_id: target.tracking_id,
          id: target.id,
          old_official_tracking_id: target.official_tracking_id,
          new_official_tracking_id: row.newOfficialId || undefined,
          error: `Duplicate row for shipment ${target.tracking_id} in this batch`,
        });
        continue;
      }
      seenTargetIds.add(target.id);

      if (!row.newOfficialId) {
        errors.push({
          rowIndex: row.rowIndex,
          tracking_id: target.tracking_id,
          id: target.id,
          old_official_tracking_id: target.official_tracking_id,
          error: 'New official tracking ID cannot be empty',
        });
        continue;
      }

      if (row.newOfficialId.length > 100) {
        errors.push({
          rowIndex: row.rowIndex,
          tracking_id: target.tracking_id,
          id: target.id,
          old_official_tracking_id: target.official_tracking_id,
          new_official_tracking_id: row.newOfficialId,
          error: 'New official tracking ID exceeds 100 characters',
        });
        continue;
      }

      const currentOfficial = (target.official_tracking_id || '').trim();
      const newLower = row.newOfficialId.toLowerCase();

      const priorRowIndex = seenNewOfficialLower.get(newLower);
      if (priorRowIndex !== undefined) {
        errors.push({
          rowIndex: row.rowIndex,
          tracking_id: target.tracking_id,
          id: target.id,
          old_official_tracking_id: target.official_tracking_id,
          new_official_tracking_id: row.newOfficialId,
          error: `Duplicate new official tracking ID within batch (already used on row ${priorRowIndex})`,
        });
        continue;
      }
      seenNewOfficialLower.set(newLower, row.rowIndex);

      if (currentOfficial === row.newOfficialId) {
        unchangedCount++;
        updated.push({
          rowIndex: row.rowIndex,
          id: target.id,
          tracking_id: target.tracking_id,
          service: target.service,
          old_official_tracking_id: target.official_tracking_id,
          new_official_tracking_id: row.newOfficialId,
          status: 'unchanged',
        });
        continue;
      }

      const existingOwner = ownerByOfficialLower.get(newLower);
      if (existingOwner && existingOwner.id !== target.id) {
        errors.push({
          rowIndex: row.rowIndex,
          tracking_id: target.tracking_id,
          id: target.id,
          old_official_tracking_id: target.official_tracking_id,
          new_official_tracking_id: row.newOfficialId,
          error: `Official tracking ID is already assigned to shipment ${existingOwner.tracking_id}`,
        });
        continue;
      }

      rowsToUpdate.push({
        rowIndex: row.rowIndex,
        shipment: target,
        oldOfficialId: target.official_tracking_id,
        newOfficialId: row.newOfficialId,
      });
    }

    if (dryRun) {
      for (const item of rowsToUpdate) {
        updated.push({
          rowIndex: item.rowIndex,
          id: item.shipment.id,
          tracking_id: item.shipment.tracking_id,
          service: item.shipment.service,
          old_official_tracking_id: item.oldOfficialId,
          new_official_tracking_id: item.newOfficialId,
          status: 'would_update',
        });
      }

      updated.sort((a, b) => a.rowIndex - b.rowIndex);
      errors.sort((a, b) => a.rowIndex - b.rowIndex);

      return res.json({
        success: true,
        data: {
          dryRun: true,
          total: rawRows.length,
          updatedCount: 0,
          skippedCount: errors.length,
          unchangedCount,
          syncedCount: 0,
          syncFailedCount: 0,
          updated,
          errors,
        },
      });
    }

    const adminUserId = (req as any).user?.id || null;
    let updatedCount = 0;
    let syncedCount = 0;
    let syncFailedCount = 0;
    const syncQueue: Array<{ resultIdx: number; shipmentId: string }> = [];

    for (const item of rowsToUpdate) {
      try {
        const wasZeroedByCancel =
          item.shipment.profit_decision === 'zero' ||
          isCancelledOrReturnedStatus(item.shipment.current_status);
        const restoredNormalProfit =
          wasZeroedByCancel && item.shipment.profit_decision === 'zero'
            ? Math.round(
                ((Number(item.shipment.received_amount) || 0) -
                  (Number(item.shipment.paid_amount) || 0) -
                  (Number((item.shipment as any).miscellaneous_charges) || 0)) *
                  100
              ) / 100
            : undefined;

        const updatedRow = await prisma.$transaction(async (tx) => {
          // Wipe ALL existing ShipmentStatusHistory rows whenever official_tracking_id changes
          await tx.shipmentStatusHistory.deleteMany({
            where: {
              shipment_id: item.shipment.id,
            },
          });

          await tx.shipmentStatusHistory.create({
            data: {
              shipment_id: item.shipment.id,
              status: 'Shipment Created',
              occurred_at: item.shipment.booked_date || new Date(),
              updated_by: adminUserId,
              note: `Official tracking updated (${item.oldOfficialId || 'none'} -> ${item.newOfficialId})`,
            },
          });

          return tx.shipment.update({
            where: { id: item.shipment.id },
            data: {
              official_tracking_id: item.newOfficialId,
              current_status: 'Shipment Created',
              profit_decision: null,
              delivered_at: null,
              version: { increment: 1 },
              ...(restoredNormalProfit !== undefined ? { profit: restoredNormalProfit } : {}),
            },
            select: {
              id: true,
              tracking_id: true,
              official_tracking_id: true,
              service: true,
            },
          });
        });

        // Replay any queued PendingWebhookEvent rows matching the new official_tracking_id
        try {
          const pendingEvents = await prisma.pendingWebhookEvent.findMany({
            where: {
              official_tracking_id: { equals: item.newOfficialId, mode: 'insensitive' },
            },
            orderBy: { created_at: 'asc' },
          });

          if (pendingEvents.length > 0) {
            const { extractWebhookFieldsFromPending, processWebhookEventCore } = await import('./webhooks');
            for (const pending of pendingEvents) {
              try {
                const payload = pending.payload as any;
                const {
                  eventStatus,
                  eventLocation,
                  eventTimeStr,
                  eventCustomerUpdate,
                  estimatedDeliveryStr,
                } = extractWebhookFieldsFromPending(pending.provider, payload);

                if (eventStatus) {
                  const replayRes = await processWebhookEventCore(
                    item.newOfficialId,
                    pending.provider,
                    eventStatus,
                    eventLocation,
                    eventTimeStr,
                    eventCustomerUpdate,
                    estimatedDeliveryStr,
                    payload
                  );

                  if (replayRes.status >= 200 && replayRes.status < 300) {
                    await prisma.pendingWebhookEvent.delete({ where: { id: pending.id } });
                  }
                }
              } catch (pendingErr) {
                console.warn(
                  `[Bulk Update Tracking] Pending webhook replay error for ${updatedRow.tracking_id}:`,
                  pendingErr
                );
              }
            }
          }
        } catch (pendingFetchErr) {
          console.warn(
            `[Bulk Update Tracking] Failed pending webhook lookup for ${item.newOfficialId}:`,
            pendingFetchErr
          );
        }

        const mode = getTrackingMode(updatedRow.service);
        const isDirectSyncEligible =
          autoSync && (mode === 'shadowfax_direct' || mode === 'delhivery_direct');

        const resultEntry: BulkEditTrackingUpdatedItem = {
          rowIndex: item.rowIndex,
          id: updatedRow.id,
          tracking_id: updatedRow.tracking_id,
          service: updatedRow.service,
          old_official_tracking_id: item.oldOfficialId,
          new_official_tracking_id: item.newOfficialId,
          status: 'updated',
          sync_status: isDirectSyncEligible ? undefined : 'skipped',
          sync_message: !autoSync
            ? 'Auto-sync disabled'
            : mode === 'trackingmore'
              ? 'Excluded (TrackingMore credit protection)'
              : !isDirectSyncEligible
                ? 'Manual tracking mode'
                : undefined,
        };

        const resultIdx = updated.push(resultEntry) - 1;
        updatedCount++;

        if (isDirectSyncEligible) {
          syncQueue.push({ resultIdx, shipmentId: updatedRow.id });
        }
      } catch (err: any) {
        const isUniqueErr =
          err?.code === 'P2002' &&
          Array.isArray(err?.meta?.target) &&
          err.meta.target.includes('official_tracking_id');
        errors.push({
          rowIndex: item.rowIndex,
          tracking_id: item.shipment.tracking_id,
          id: item.shipment.id,
          old_official_tracking_id: item.oldOfficialId,
          new_official_tracking_id: item.newOfficialId,
          error: isUniqueErr
            ? 'Official tracking number must be unique (collision during update)'
            : err?.message || 'Failed to update official tracking ID',
        });
      }
    }

    // Bounded concurrent direct-carrier sync (strictly shadowfax_direct / delhivery_direct only)
    if (syncQueue.length > 0) {
      const hasShadowfaxToken = Boolean((process.env.SHADOWFAX_API_TOKEN || '').trim());
      let shadowfaxBulkMap = new Map<string, TrackingResponse>();

      if (hasShadowfaxToken) {
        const sfxAwbs = syncQueue
          .map((job) => updated[job.resultIdx])
          .filter((entry) => getTrackingMode(entry.service) === 'shadowfax_direct')
          .map((entry) => entry.new_official_tracking_id.trim())
          .filter(Boolean);

        if (sfxAwbs.length > 0) {
          try {
            shadowfaxBulkMap = await bulkTrackShadowfax(sfxAwbs);
          } catch (bulkErr: any) {
            console.warn(
              '[Bulk Update Tracking] Shadowfax bulk pre-fetch failed, falling back to single track:',
              bulkErr?.message || bulkErr
            );
          }
        }
      }

      const syncConcurrency = 4;
      let cursor = 0;

      const workers = Array.from(
        { length: Math.min(syncConcurrency, syncQueue.length) },
        async () => {
          while (true) {
            const idx = cursor++;
            if (idx >= syncQueue.length) return;
            const job = syncQueue[idx];
            const entry = updated[job.resultIdx];
            const mode = getTrackingMode(entry.service);

            if (mode === 'shadowfax_direct' && !hasShadowfaxToken) {
              entry.sync_status = 'skipped';
              entry.sync_message = 'SHADOWFAX_API_TOKEN not configured';
              continue;
            }

            try {
              const prefetched =
                mode === 'shadowfax_direct'
                  ? shadowfaxBulkMap.get(entry.new_official_tracking_id.trim().toUpperCase())
                  : undefined;
              const syncRes = await syncTracking(
                job.shipmentId,
                prefetched ? { prefetchedTrackingData: prefetched } : undefined
              );
              entry.sync_status = 'synced';
              entry.new_events = syncRes.new_events;
              entry.sync_message =
                syncRes.new_events > 0
                  ? `Synced (${syncRes.new_events} new events)`
                  : `Synced (${syncRes.current_status})`;
              syncedCount++;
            } catch (syncErr: any) {
              entry.sync_status = 'failed';
              entry.sync_message = syncErr?.message || 'Carrier sync failed';
              syncFailedCount++;
              console.warn(
                `[Bulk Update Tracking] Non-blocking sync failure for ${entry.tracking_id}:`,
                entry.sync_message
              );
            }
          }
        }
      );

      await Promise.all(workers);
    }

    if (updatedCount > 0) {
      safeRevalidateShipments();
      for (const entry of updated) {
        if (entry.status === 'updated') {
          safeRevalidateShipments(entry.id);
        }
      }
    }

    updated.sort((a, b) => a.rowIndex - b.rowIndex);
    errors.sort((a, b) => a.rowIndex - b.rowIndex);

    return res.json({
      success: true,
      data: {
        dryRun: false,
        total: rawRows.length,
        updatedCount,
        skippedCount: errors.length,
        unchangedCount,
        syncedCount,
        syncFailedCount,
        updated,
        errors,
      },
    });
  } catch (err: any) {
    console.error('[Bulk Update Tracking Error]:', err);
    return res.status(500).json({
      success: false,
      message: err?.message || 'Bulk tracking update failed',
    });
  }
});

router.post('/shipments', async (req, res) => {
  try {
    const { source_quote_id, entry_type, ...data } = req.body;
    const isPacking = entry_type === 'packing' || data.type === 'packing' || data.shipment_type === 'Packing';

    // Handle Packing Service Entry
    if (isPacking) {
      if (!data.booked_date) {
        return res.status(400).json({ success: false, message: 'Booked Date is required' });
      }
      if (data.received_amount === undefined || data.received_amount === null || data.received_amount === '' || Number(data.received_amount) <= 0) {
        return res.status(400).json({ success: false, message: 'Valid Received Amount is required' });
      }

      if (data.booked_time) {
        data.booked_date = parseBusinessDateTime(`${data.booked_date}T${data.booked_time}:00`);
        delete data.booked_time;
      } else {
        data.booked_date = parseBusinessDateTime(data.booked_date);
      }

      data.tracking_type = 'packing';
      data.shipment_type = 'Packing';
      data.service = 'Packing';
      data.service_through = 'In-House';
      data.current_status = 'Delivered';
      data.description = data.description || 'Packing Service';
      data.paid_amount = 0;
      data.received_amount = Number(data.received_amount) || 0;
      data.profit = data.received_amount;
      data.official_tracking_id = null;
      data.weight = 0;
      data.num_packages = 1;

      // Handle customer name / contact number
      if (data.customer_name && !data.sender_name) {
        data.sender_name = data.customer_name;
      }
      if (data.contact_number && !data.sender_phone) {
        data.sender_phone = data.contact_number;
      }
      if (data.sender_phone) {
        data.sender_phone = stripPhoneSeparators(String(data.sender_phone));
        const packingPhoneErr = validateMobileNumber(data.sender_phone, 'Contact Number', 'Packing', false);
        if (packingPhoneErr) {
          return res.status(400).json({ success: false, message: packingPhoneErr });
        }
      }
      delete data.customer_name;
      delete data.contact_number;
      delete data.customer_id;
      delete data.customer;

      delete data.medium;
      delete data.type;

      if (data.sender_phone) {
        const linkedCustomerId = await upsertAndLinkCustomerForShipment({
          sender_name: data.sender_name,
          sender_phone: data.sender_phone,
          sender_city: data.sender_city,
          sender_email: data.sender_email,
          sender_address: data.sender_address,
          sender_pincode: data.sender_pincode,
        });
        if (linkedCustomerId) {
          data.customer_id = linkedCustomerId;
        }
      }

      let shipment;
      let attempts = 0;
      const maxAttempts = 3;

      while (attempts < maxAttempts) {
        try {
          const tracking_id = await generateTrackingId();
          shipment = await prisma.shipment.create({
            data: {
              ...data,
              tracking_id,
              history: {
                create: {
                  status: 'Delivered',
                  location: 'KSR Office',
                  occurred_at: data.booked_date,
                  updated_by: (req as any).user?.id || null,
                  note: data.sender_name ? `Packing Service for ${data.sender_name}` : 'Packing Service charges recorded'
                }
              }
            }
          });
          break;
        } catch (e: any) {
          if (e.code === 'P2002' && e.meta?.target?.includes('tracking_id')) {
            attempts++;
            if (attempts >= maxAttempts) throw new Error('Failed to generate unique tracking ID after 3 attempts');
          } else {
            throw e;
          }
        }
      }

      return res.json({ success: true, data: shipment });
    }

    data.tracking_type = 'manual';
    data.current_status = 'Shipment Created';
    
    const requiredFields = [
      'official_tracking_id', 'booked_date', 'estimated_delivery', 
      'service', 'service_through', 'medium', 'sender_name', 'sender_phone', 
      'sender_city', 'receiver_name', 'receiver_phone', 'receiver_city', 
      'weight', 'num_packages', 'shipment_type'
    ];

    for (const field of requiredFields) {
      if (data[field] === undefined || data[field] === null || data[field] === '') {
        return res.status(400).json({ success: false, message: `Field ${field} is required` });
      }
    }

    if (
      getTrackingMoreCode(data.service) === 'dpd' &&
      (!data.receiver_pincode || !String(data.receiver_pincode).trim())
    ) {
      return res.status(400).json({
        success: false,
        message: 'Receiver pincode is required for DPD shipments',
      });
    }
    if (typeof data.receiver_pincode === 'string') {
      data.receiver_pincode = data.receiver_pincode.trim() || null;
    }

    if (data.medium && !['Surface', 'Air'].includes(data.medium)) {
      return res.status(400).json({ success: false, message: 'Medium must be either Surface or Air' });
    }

    data.sender_phone = stripPhoneSeparators(String(data.sender_phone));
    data.receiver_phone = stripPhoneSeparators(String(data.receiver_phone));
    const createSenderPhoneErr = validateMobileNumber(data.sender_phone, 'Sender Phone', data.shipment_type, true);
    if (createSenderPhoneErr) {
      return res.status(400).json({ success: false, message: createSenderPhoneErr });
    }
    const createReceiverPhoneErr = validateMobileNumber(data.receiver_phone, 'Receiver Phone', data.shipment_type, true);
    if (createReceiverPhoneErr) {
      return res.status(400).json({ success: false, message: createReceiverPhoneErr });
    }
    
    if (data.paid_amount === undefined || data.paid_amount === null || data.paid_amount === '') {
      return res.status(400).json({ success: false, message: `Field paid_amount is required` });
    }
    if (data.received_amount === undefined || data.received_amount === null || data.received_amount === '') {
      return res.status(400).json({ success: false, message: `Field received_amount is required` });
    }

    if (data.estimated_delivery) {
      const parsedEdd = parseCalendarDate(data.estimated_delivery);
      data.estimated_delivery = parsedEdd || new Date(data.estimated_delivery);
    }
    if (data.booked_date) {
      if (data.booked_time) {
        data.booked_date = parseBusinessDateTime(`${data.booked_date}T${data.booked_time}:00`);
        delete data.booked_time;
      } else {
        data.booked_date = parseBusinessDateTime(data.booked_date);
      }
    } else {
      data.booked_date = new Date();
      delete data.booked_time;
    }
    
    data.paid_amount = Number(data.paid_amount) || 0;
    data.received_amount = Number(data.received_amount) || 0;
    data.miscellaneous_charges = Number(data.miscellaneous_charges) || 0;
    const isInitialCancelledOrReturned = isCancelledOrReturnedStatus(data.current_status || 'Shipment Created');
    const normalInitialProfit = data.received_amount - data.paid_amount - data.miscellaneous_charges;
    data.profit_decision = isInitialCancelledOrReturned ? 'zero' : null;
    data.profit = isInitialCancelledOrReturned ? 0 : normalInitialProfit;

    if (source_quote_id) {
      const quote = await prisma.quotationRequest.findUnique({ where: { id: source_quote_id } });
      if (!quote) return res.status(404).json({ success: false, message: 'Source quote not found'  });
      if (['Closed', 'Rejected'].includes(quote.status)) {
        return res.status(400).json({ error: `Cannot process quote because it is already ${quote.status}` });
      }
    }

    const medium = data.medium;
    delete data.medium;

    const { shipment, trackingWarning } = await persistShipmentWithSideEffects({
      shipmentData: data,
      medium,
      sourceQuoteId: source_quote_id,
      adminUserId: (req as any).user?.id || null,
    });

    res.json({
      success: true,
      data: shipment,
      ...(trackingWarning ? { tracking_warning: trackingWarning } : {}),
    });
  } catch (error: any) {
    console.error(error);
    if (error.code === 'P2002' && Array.isArray(error.meta?.target) && error.meta.target.includes('official_tracking_id')) {
       return res.status(400).json({ success: false, message: 'Official tracking number must be unique'  });
    }
    res.status(500).json({ success: false, message: error.message || 'Internal error' });
  }
});

const STATUS_WORKFLOW = [
  'Shipment Created',
  'Picked Up',
  'Dispatched',
  'In Transit',
  'Out For Delivery',
  'Delivered'
];

router.put('/shipments/:id', async (req, res) => {
  try {
    const { version, ...updateData } = req.body;
    
    if (version === undefined) {
      return res.status(400).json({ success: false, message: 'Version is required for optimistic concurrency control'  });
    }

    const current = await prisma.shipment.findUnique({ where: { id: req.params.id } });
    if (!current) return res.status(404).json({ success: false, message: 'Not found'  });
    
    const requiredFields = [
      'official_tracking_id', 'estimated_delivery', 
      'service', 'service_through', 'sender_name', 'sender_phone', 
      'sender_city', 'receiver_name', 'receiver_phone', 'receiver_city', 
      'weight', 'num_packages', 'shipment_type'
    ];

    for (const field of requiredFields) {
      if (updateData[field] === undefined || updateData[field] === null || updateData[field] === '') {
        return res.status(400).json({ success: false, message: `Field ${field} is required` });
      }
    }

    const effectiveService = updateData.service || current.service;
    const effectiveReceiverPincode =
      updateData.receiver_pincode !== undefined ? updateData.receiver_pincode : current.receiver_pincode;
    if (
      getTrackingMoreCode(effectiveService) === 'dpd' &&
      (!effectiveReceiverPincode || !String(effectiveReceiverPincode).trim())
    ) {
      return res.status(400).json({
        success: false,
        message: 'Receiver pincode is required for DPD shipments',
      });
    }
    if (typeof updateData.receiver_pincode === 'string') {
      updateData.receiver_pincode = updateData.receiver_pincode.trim() || null;
    }
    
    if (updateData.medium && !['Surface', 'Air'].includes(updateData.medium)) {
      return res.status(400).json({ success: false, message: 'Medium must be either Surface or Air' });
    }

    const effectiveShipmentType = (updateData.shipment_type || current.shipment_type || 'Domestic') as string;
    updateData.sender_phone = stripPhoneSeparators(String(updateData.sender_phone));
    updateData.receiver_phone = stripPhoneSeparators(String(updateData.receiver_phone));
    const updateSenderPhoneErr = validateMobileNumber(updateData.sender_phone, 'Sender Phone', effectiveShipmentType, true);
    if (updateSenderPhoneErr) {
      return res.status(400).json({ success: false, message: updateSenderPhoneErr });
    }
    const updateReceiverPhoneErr = validateMobileNumber(updateData.receiver_phone, 'Receiver Phone', effectiveShipmentType, true);
    if (updateReceiverPhoneErr) {
      return res.status(400).json({ success: false, message: updateReceiverPhoneErr });
    }
    
    if (updateData.paid_amount === undefined || updateData.paid_amount === null || updateData.paid_amount === '') {
      return res.status(400).json({ success: false, message: `Field paid_amount is required` });
    }
    if (updateData.received_amount === undefined || updateData.received_amount === null || updateData.received_amount === '') {
      return res.status(400).json({ success: false, message: `Field received_amount is required` });
    }
    
    if (current.version !== version) {
      return res.status(409).json({ success: false, message: 'Conflict: This record has been updated by another user. Please refresh.'  });
    }

    const parsedDecision = parseExplicitProfitDecision(updateData.profit_decision);
    if (!parsedDecision.valid) {
      return res.status(400).json({ success: false, message: 'profit_decision must be "zero" or "keep".' });
    }

    const prevOfficialTrimmed = (current.official_tracking_id || '').trim();
    const nextOfficialTrimmed = String(updateData.official_tracking_id || '').trim();
    const officialIdChanged =
      Boolean(nextOfficialTrimmed) &&
      nextOfficialTrimmed.toUpperCase() !== prevOfficialTrimmed.toUpperCase();

    const effectiveStatus = officialIdChanged
      ? 'Shipment Created'
      : ((updateData.current_status || current.current_status || '') as string);
    const paid = Number(updateData.paid_amount ?? current.paid_amount) || 0;
    const received = Number(updateData.received_amount ?? current.received_amount) || 0;
    const misc = Number(updateData.miscellaneous_charges ?? (current as any).miscellaneous_charges) || 0;
    if (updateData.miscellaneous_charges !== undefined || (current as any).miscellaneous_charges !== undefined) {
      updateData.miscellaneous_charges = misc;
    }

    const normalProfit = Math.round((received - paid - misc) * 100) / 100;
    if (officialIdChanged) {
      updateData.current_status = 'Shipment Created';
      updateData.profit = normalProfit;
      updateData.profit_decision = null;
      updateData.delivered_at = null;
    } else if (isCancelledOrReturnedStatus(effectiveStatus)) {
      const statusChangedIntoCancelledOrReturned =
        Boolean(updateData.current_status) && isCancelledOrReturnedStatus(updateData.current_status as string);
      if (statusChangedIntoCancelledOrReturned) {
        const { profit, profit_decision } = resolveManualStatusProfitUpdate(
          {
            received_amount: received,
            paid_amount: paid,
            miscellaneous_charges: misc,
            profit_decision: current.profit_decision,
          },
          effectiveStatus,
          parsedDecision.decision
        );
        updateData.profit = profit;
        updateData.profit_decision = profit_decision;
      } else {
        const resolvedDecision = parsedDecision.decision ?? current.profit_decision;
        if (parsedDecision.decision) {
          updateData.profit_decision = parsedDecision.decision;
        }
        updateData.profit = resolvedDecision === 'zero' ? 0 : normalProfit;
      }
    } else {
      updateData.profit = normalProfit;
      updateData.profit_decision = null;
    }

    if (updateData.estimated_delivery) {
      const parsedEdd = parseCalendarDate(updateData.estimated_delivery as string);
      updateData.estimated_delivery = parsedEdd || new Date(updateData.estimated_delivery as string);
    }
    
    if (updateData.booked_date) {
      updateData.booked_date = new Date(updateData.booked_date as string);
      const firstHistory = await prisma.shipmentStatusHistory.findFirst({
        where: { shipment_id: req.params.id, status: 'Shipment Created' },
        orderBy: { occurred_at: 'asc' }
      });
      if (firstHistory) {
        await prisma.shipmentStatusHistory.update({
          where: { id: firstHistory.id },
          data: { occurred_at: updateData.booked_date }
        });
      }
    }
    delete updateData.booked_time;
    delete updateData.id;
    delete updateData.created_at;
    delete updateData.updated_at;
    delete updateData.history;
    delete updateData.user_id;
    delete updateData.customer_id;
    delete updateData.customer;

    const medium = updateData.medium;
    delete updateData.medium;

    const linkedCustomerId = await upsertAndLinkCustomerForShipment({
      sender_name: updateData.sender_name,
      sender_phone: updateData.sender_phone,
      sender_city: updateData.sender_city,
      sender_email: updateData.sender_email,
      sender_address: updateData.sender_address,
      sender_pincode: updateData.sender_pincode,
    });
    if (linkedCustomerId) {
      updateData.customer_id = linkedCustomerId;
    }

    const shipment = await prisma.$transaction(async (tx) => {
      if (officialIdChanged) {
        // Wipe ALL existing ShipmentStatusHistory rows when official_tracking_id changes
        await tx.shipmentStatusHistory.deleteMany({
          where: { shipment_id: req.params.id },
        });

        await tx.shipmentStatusHistory.create({
          data: {
            shipment_id: req.params.id,
            status: 'Shipment Created',
            occurred_at: current.booked_date || new Date(),
            updated_by: (req as any).user?.id || null,
            note: `Official tracking updated (${prevOfficialTrimmed || 'none'} -> ${nextOfficialTrimmed})`,
          },
        });
      }

      return tx.shipment.update({
        where: { id: req.params.id, version },
        data: {
          ...updateData,
          version: { increment: 1 }
        },
        include: {
          history: {
            orderBy: [
              { occurred_at: 'desc' },
              { created_at: 'desc' }
            ]
          }
        }
      });
    });

    if (medium !== undefined) {
      await prisma.$executeRawUnsafe(
        'UPDATE "shipments" SET "medium" = $1 WHERE "id" = $2::uuid',
        medium,
        req.params.id
      );
      (shipment as any).medium = medium;
    }

    let replayedPending = 0;

    if (officialIdChanged && shipment.official_tracking_id) {
      try {
        const pendingEvents = await prisma.pendingWebhookEvent.findMany({
          where: {
            official_tracking_id: { equals: shipment.official_tracking_id, mode: 'insensitive' },
          },
          orderBy: { created_at: 'asc' },
        });

        if (pendingEvents.length > 0) {
          const { extractWebhookFieldsFromPending, processWebhookEventCore } = await import('./webhooks');
          for (const pending of pendingEvents) {
            try {
              const payload = pending.payload as any;
              const {
                eventStatus,
                eventLocation,
                eventTimeStr,
                eventCustomerUpdate,
                estimatedDeliveryStr,
              } = extractWebhookFieldsFromPending(pending.provider, payload);

              if (eventStatus) {
                const replayRes = await processWebhookEventCore(
                  shipment.official_tracking_id,
                  pending.provider,
                  eventStatus,
                  eventLocation,
                  eventTimeStr,
                  eventCustomerUpdate,
                  estimatedDeliveryStr,
                  payload
                );

                if (replayRes.status >= 200 && replayRes.status < 300) {
                  await prisma.pendingWebhookEvent.delete({ where: { id: pending.id } });
                  replayedPending++;
                }
              }
            } catch (pendingErr) {
              console.warn(`[Admin PUT Shipment] Pending webhook replay failed for ${shipment.tracking_id}:`, pendingErr);
            }
          }
        }
      } catch (pendingLookupErr) {
        console.warn(`[Admin PUT Shipment] Failed pending webhook lookup for ${shipment.official_tracking_id}:`, pendingLookupErr);
      }
    }

    const prevTrackingId = (current.official_tracking_id || '').trim().toUpperCase();
    const nextTrackingId = (shipment.official_tracking_id || '').trim().toUpperCase();
    const prevCourierCode = getTrackingMoreCode(current.service) || normalizeServiceSlug(current.service);
    const nextCourierCode = getTrackingMoreCode(shipment.service) || normalizeServiceSlug(shipment.service);

    const trackingIdentifierChanged =
      nextTrackingId !== prevTrackingId ||
      nextCourierCode !== prevCourierCode ||
      (getTrackingMoreCode(shipment.service) === 'dpd' &&
        (shipment.receiver_pincode || '').trim() !== (current.receiver_pincode || '').trim());

    const editMode = getTrackingMode(shipment.service);
    if (
      trackingIdentifierChanged &&
      shipment.official_tracking_id &&
      editMode === 'trackingmore'
    ) {
      const syncResult = await registerAndSyncTrackingMore(shipment.id);
      if (syncResult) {
        const refreshed = await prisma.shipment.findUnique({
          where: { id: shipment.id },
          include: { history: { orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }] } },
        });
        if (refreshed) {
          safeRevalidateShipments(shipment.id);
          return res.json({ success: true, data: refreshed });
        }
      }
    } else if (
      nextTrackingId !== prevTrackingId &&
      shipment.official_tracking_id &&
      (editMode === 'shadowfax_direct' || editMode === 'delhivery_direct')
    ) {
      if (editMode !== 'shadowfax_direct' || Boolean((process.env.SHADOWFAX_API_TOKEN || '').trim())) {
        try {
          await syncTracking(shipment.id);
          const refreshed = await prisma.shipment.findUnique({
            where: { id: shipment.id },
            include: { history: { orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }] } },
          });
          if (refreshed) {
            safeRevalidateShipments(shipment.id);
            return res.json({ success: true, data: refreshed });
          }
        } catch (directSyncErr: any) {
          console.warn(
            `[Admin PUT Shipment] Non-blocking direct sync warning for ${shipment.tracking_id}:`,
            directSyncErr?.message || directSyncErr
          );
        }
      }
    }

    if (replayedPending > 0) {
      const refreshed = await prisma.shipment.findUnique({
        where: { id: shipment.id },
        include: { history: { orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }] } },
      });
      if (refreshed) {
        safeRevalidateShipments(shipment.id);
        return res.json({ success: true, data: refreshed });
      }
    }

    safeRevalidateShipments(shipment.id);
    res.json({ success: true, data: shipment });
  } catch (error: any) {
    if (error instanceof ProfitConfirmationRequiredError) {
      return res.status(409).json({
        success: false,
        code: 'PROFIT_CONFIRMATION_REQUIRED',
        message: error.message,
      });
    }
    if (error.code === 'P2025') return res.status(409).json({ success: false, message: 'Conflict: This record has been updated by another user. Please refresh.'  });
    if (error.code === 'P2002' && error.meta?.target?.includes('official_tracking_id')) {
       return res.status(400).json({ success: false, message: 'Official tracking number must be unique'  });
    }
    console.error(error);
    res.status(500).json({ success: false, message: 'Internal error'  });
  }
});

router.patch('/shipments/:id/status', async (req, res) => {
  try {
    const { status, location, occurred_at, note, version } = req.body;
    const parsedDecision = parseExplicitProfitDecision(req.body?.profit_decision);
    if (!parsedDecision.valid) {
      return res.status(400).json({ success: false, message: 'profit_decision must be "zero" or "keep".' });
    }
    
    if (version === undefined) {
      return res.status(400).json({ success: false, message: 'Version is required'  });
    }

    const current = await prisma.shipment.findUnique({ where: { id: req.params.id } });
    if (!current) return res.status(404).json({ success: false, message: 'Not found'  });
    
    if (current.current_status === 'Delivered') {
      return res.status(403).json({ success: false, message: 'Shipment is already delivered'  });
    }
    
    if (current.version !== version) {
      return res.status(409).json({ success: false, message: 'Conflict: This record has been updated. Please refresh.'  });
    }

    const occurredAt = occurred_at ? parseBusinessDateTime(occurred_at) : new Date();

    const { shipment, history } = await prisma.$transaction(async (tx) => {
      const createdHistory = await tx.shipmentStatusHistory.create({
        data: {
          shipment_id: req.params.id,
          status,
          location,
          occurred_at: occurredAt,
          note: note?.trim() || null,
          updated_by: (req as any).user?.id || null
        }
      });

      const latestHistory = await tx.shipmentStatusHistory.findFirst({
        where: { shipment_id: req.params.id },
        orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }]
      });

      const newStatus = latestHistory?.status || 'Shipment Created';
      const newLocation = latestHistory?.location ?? null;
      const isDelivered = newStatus === 'Delivered';
      const { profit: computedProfit, profit_decision: nextProfitDecision } =
        resolveManualStatusProfitUpdate(current, newStatus, parsedDecision.decision);

      const updatedShipment = await tx.shipment.update({
        where: { id: req.params.id, version },
        data: {
          current_status: newStatus,
          current_location: newLocation,
          delivered_at: isDelivered ? latestHistory?.occurred_at : null,
          profit: computedProfit,
          profit_decision: nextProfitDecision,
          version: { increment: 1 }
        }
      });

      return { shipment: updatedShipment, history: createdHistory };
    });

    safeRevalidateShipments();
    res.json({ success: true, data: { shipment, history } });
  } catch (error: any) {
    if (error instanceof ProfitConfirmationRequiredError) {
      return res.status(409).json({
        success: false,
        code: 'PROFIT_CONFIRMATION_REQUIRED',
        message: error.message,
      });
    }
    if (error.code === 'P2025') return res.status(409).json({ success: false, message: 'Conflict: This record has been updated. Please refresh.'  });
    console.error(error);
    res.status(500).json({ success: false, message: 'Internal error'  });
  }
});

router.patch('/shipments/:id/status/:historyId', async (req, res) => {
  try {
    const { status, location, occurred_at, note } = req.body;
    const parsedDecision = parseExplicitProfitDecision(req.body?.profit_decision);
    if (!parsedDecision.valid) {
      return res.status(400).json({ success: false, message: 'profit_decision must be "zero" or "keep".' });
    }
    
    if (!status?.trim()) {
      return res.status(400).json({ success: false, message: 'Status is required' });
    }

    const current = await prisma.shipment.findUnique({ where: { id: req.params.id } });
    if (!current) return res.status(404).json({ success: false, message: 'Shipment not found' });

    const targetHistory = await prisma.shipmentStatusHistory.findFirst({
      where: { id: req.params.historyId, shipment_id: req.params.id }
    });
    if (!targetHistory) return res.status(404).json({ success: false, message: 'Status history record not found' });

    const occurredAt = occurred_at ? parseBusinessDateTime(occurred_at) : targetHistory.occurred_at;

    const updatedShipment = await prisma.$transaction(async (tx) => {
      await tx.shipmentStatusHistory.update({
        where: { id: req.params.historyId },
        data: {
          status: status.trim(),
          location: location?.trim() || null,
          occurred_at: occurredAt,
          note: note !== undefined ? (note?.trim() || null) : targetHistory.note,
          updated_by: (req as any).user?.id || null
        }
      });

      // Find new latest history entry
      const latestHistory = await tx.shipmentStatusHistory.findFirst({
        where: { shipment_id: req.params.id },
        orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }]
      });

      const newStatus = latestHistory?.status || 'Shipment Created';
      const newLocation = latestHistory?.location || null;
      const isDelivered = newStatus === 'Delivered';
      const { profit: computedProfit, profit_decision: nextProfitDecision } =
        resolveManualStatusProfitUpdate(current, newStatus, parsedDecision.decision);

      return tx.shipment.update({
        where: { id: req.params.id },
        data: {
          current_status: newStatus,
          current_location: newLocation,
          delivered_at: isDelivered ? latestHistory?.occurred_at : null,
          profit: computedProfit,
          profit_decision: nextProfitDecision,
          version: { increment: 1 }
        },
        include: {
          history: {
            orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }]
          }
        }
      });
    });

    safeRevalidateShipments();
    res.json({ success: true, data: updatedShipment });
  } catch (error: any) {
    if (error instanceof ProfitConfirmationRequiredError) {
      return res.status(409).json({
        success: false,
        code: 'PROFIT_CONFIRMATION_REQUIRED',
        message: error.message,
      });
    }
    console.error('Error editing status:', error);
    res.status(500).json({ success: false, message: error.message || 'Internal error' });
  }
});

router.post('/shipments/:id/status/undo', async (req, res) => {
  try {
    const parsedDecision = parseExplicitProfitDecision(req.body?.profit_decision);
    if (!parsedDecision.valid) {
      return res.status(400).json({ success: false, message: 'profit_decision must be "zero" or "keep".' });
    }

    const current = await prisma.shipment.findUnique({
      where: { id: req.params.id },
      include: {
        history: {
          orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }]
        }
      }
    });
    if (!current) return res.status(404).json({ success: false, message: 'Shipment not found' });

    if (!current.history || current.history.length <= 1) {
      return res.status(400).json({ success: false, message: 'Cannot undo the initial shipment creation status.' });
    }

    const latestHistory = current.history[0];

    const updatedShipment = await prisma.$transaction(async (tx) => {
      await tx.shipmentStatusHistory.delete({
        where: { id: latestHistory.id }
      });

      const newLatest = await tx.shipmentStatusHistory.findFirst({
        where: { shipment_id: req.params.id },
        orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }]
      });

      const newStatus = newLatest?.status || 'Shipment Created';
      const newLocation = newLatest?.location || null;
      const isDelivered = newStatus === 'Delivered';
      const { profit: computedProfit, profit_decision: nextProfitDecision } =
        resolveManualStatusProfitUpdate(current, newStatus, parsedDecision.decision);

      return tx.shipment.update({
        where: { id: req.params.id },
        data: {
          current_status: newStatus,
          current_location: newLocation,
          delivered_at: isDelivered ? newLatest?.occurred_at : null,
          profit: computedProfit,
          profit_decision: nextProfitDecision,
          version: { increment: 1 }
        },
        include: {
          history: {
            orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }]
          }
        }
      });
    });

    safeRevalidateShipments();
    res.json({ success: true, data: updatedShipment });
  } catch (error: any) {
    if (error instanceof ProfitConfirmationRequiredError) {
      return res.status(409).json({
        success: false,
        code: 'PROFIT_CONFIRMATION_REQUIRED',
        message: error.message,
      });
    }
    console.error('Error undoing status:', error);
    res.status(500).json({ success: false, message: error.message || 'Internal error' });
  }
});

router.delete('/shipments/:id/status/:historyId', async (req, res) => {
  try {
    const parsedDecision = parseExplicitProfitDecision(
      req.body?.profit_decision ?? req.query?.profit_decision
    );
    if (!parsedDecision.valid) {
      return res.status(400).json({ success: false, message: 'profit_decision must be "zero" or "keep".' });
    }

    const current = await prisma.shipment.findUnique({
      where: { id: req.params.id },
      include: {
        history: {
          orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }]
        }
      }
    });
    if (!current) return res.status(404).json({ success: false, message: 'Shipment not found' });

    if (!current.history || current.history.length <= 1) {
      return res.status(400).json({ success: false, message: 'Cannot delete the initial shipment creation status.' });
    }

    const target = current.history.find(h => h.id === req.params.historyId);
    if (!target) return res.status(404).json({ success: false, message: 'Status record not found' });

    const updatedShipment = await prisma.$transaction(async (tx) => {
      await tx.shipmentStatusHistory.delete({
        where: { id: req.params.historyId }
      });

      const newLatest = await tx.shipmentStatusHistory.findFirst({
        where: { shipment_id: req.params.id },
        orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }]
      });

      const newStatus = newLatest?.status || 'Shipment Created';
      const newLocation = newLatest?.location || null;
      const isDelivered = newStatus === 'Delivered';
      const { profit: computedProfit, profit_decision: nextProfitDecision } =
        resolveManualStatusProfitUpdate(current, newStatus, parsedDecision.decision);

      return tx.shipment.update({
        where: { id: req.params.id },
        data: {
          current_status: newStatus,
          current_location: newLocation,
          delivered_at: isDelivered ? newLatest?.occurred_at : null,
          profit: computedProfit,
          profit_decision: nextProfitDecision,
          version: { increment: 1 }
        },
        include: {
          history: {
            orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }]
          }
        }
      });
    });

    safeRevalidateShipments();
    res.json({ success: true, data: updatedShipment });
  } catch (error: any) {
    if (error instanceof ProfitConfirmationRequiredError) {
      return res.status(409).json({
        success: false,
        code: 'PROFIT_CONFIRMATION_REQUIRED',
        message: error.message,
      });
    }
    console.error('Error deleting status history:', error);
    res.status(500).json({ success: false, message: error.message || 'Internal error' });
  }
});

router.patch('/shipments/:id/archive', async (req, res) => {
  try {
    const { is_active } = req.body;
    
    const current = await prisma.shipment.findUnique({ where: { id: req.params.id } });
    if (!current) return res.status(404).json({ success: false, message: 'Not found'  });
    
    if (current.current_status !== 'Delivered') {
      return res.status(400).json({ success: false, message: 'Only delivered shipments can be archived'  });
    }
    
    if (!current.delivered_at) {
      return res.status(400).json({ success: false, message: 'Delivery date is missing'  });
    }

    const daysSinceDelivery = (Date.now() - current.delivered_at.getTime()) / (1000 * 60 * 60 * 24);
    if (daysSinceDelivery < 60) {
      return res.status(400).json({ success: false, message: 'Shipment must be delivered for at least 60 days to be archived'  });
    }

    const shipment = await prisma.shipment.update({
      where: { id: req.params.id },
      data: { is_active }
    });

    safeRevalidateShipments(req.params.id);
    res.json({ success: true, data: shipment });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Internal error'  });
  }
});

router.delete('/shipments/:id', async (req, res) => {
  try {
    const shipment = await prisma.shipment.findUnique({ where: { id: req.params.id } });
    if (!shipment) return res.status(404).json({ success: false, message: 'Resource not found' });
    
    await deleteShipments([req.params.id]);
    safeRevalidateShipments(req.params.id);
    res.json({ success: true, data: { success: true } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

router.post('/shipments/delete-bulk', async (req, res) => {
  try {
    const { ids } = req.body;
    if (!ids || !Array.isArray(ids)) return res.status(400).json({ success: false, message: 'Invalid ids provided' });

    await deleteShipments(ids);
    safeRevalidateShipments();
    res.json({ success: true, data: { success: true } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

const generateQuoteId = async () => {
  const randomNum = crypto.randomInt(1000000000, 10000000000);
  return `KSRQ${randomNum}`;
};

router.get('/quotations', async (req, res) => {
  try {
    const { search, status, isStarred, dateFilter, startDate, endDate, page = '1', limit = '10' } = req.query;
    const skip = (Number(page) - 1) * Number(limit);

    const where: Record<string, unknown> = {};
    
    if (status === 'Needs Attention') {
      where.OR = [
        { is_starred: true },
        { status: { notIn: ['Closed'] } }
      ];
    } else if (status === 'To Be Responded') {
      where.status = 'New';
    } else if (status === 'Responded') {
      where.status = { notIn: ['New'] };
    } else if (status && status !== 'All') {
      where.status = status;
    }

    if (isStarred === 'true' && status !== 'Needs Attention') {
      where.is_starred = true;
    }

    const dateRange = getDateRangeFilter(dateFilter as string, startDate as string, endDate as string);
    if (dateRange) {
      where.created_at = dateRange;
    }

    if (search) {
      const searchOR = [
        { quote_id: { contains: search as string, mode: 'insensitive' } },
        { name: { contains: search as string, mode: 'insensitive' } },
        { phone: { contains: search as string, mode: 'insensitive' } },
        { email: { contains: search as string, mode: 'insensitive' } },
        { pickup_location: { contains: search as string, mode: 'insensitive' } },
        { drop_location: { contains: search as string, mode: 'insensitive' } },
      ];
      if (where.OR) {
        where.AND = [
          { OR: where.OR },
          { OR: searchOR }
        ];
        delete where.OR;
      } else {
        where.OR = searchOR;
      }
    }

    const [items, total] = await Promise.all([
      prisma.quotationRequest.findMany({
        where,
        select: {
          id: true,
          quote_id: true,
          name: true,
          phone: true,
          email: true,
          pickup_location: true,
          drop_location: true,
          package_type: true,
          approx_weight: true,
          urgency: true,
          status: true,
          is_starred: true,
          opened_at: true,
          created_at: true,
        },
        orderBy: { created_at: 'desc' },
        skip,
        take: Number(limit)
      }),
      prisma.quotationRequest.count({ where })
    ]);
    
    res.json({ success: true, data: { quotations: items, total, page: Number(page), limit: Number(limit) } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});


router.get('/quotations/:id', async (req, res) => {
  try {
    let quote = await prisma.quotationRequest.findUnique({
      where: { id: req.params.id },
      include: {
        history: { orderBy: { occurred_at: 'desc' } }
      }
    });
    
    if (!quote) return res.status(404).json({ success: false, message: 'Resource not found' });
    
    if (!quote.opened_at) {
      quote = await prisma.quotationRequest.update({
        where: { id: req.params.id },
        data: { opened_at: new Date() },
        include: {
          history: { orderBy: { occurred_at: 'desc' } }
        }
      });
    }

    res.json({ success: true, data: quote });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});


router.post('/quotations', async (req, res) => {
  try {
    const data = { ...req.body };
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    
    const duplicateWarnings = [];
    if (data.phone) {
      const recentPhone = await prisma.quotationRequest.findFirst({
        where: { phone: data.phone, created_at: { gte: thirtyDaysAgo } }
      });
      if (recentPhone) duplicateWarnings.push('A quote with this phone number was created in the last 30 days.');
    }
    if (data.email) {
      const recentEmail = await prisma.quotationRequest.findFirst({
        where: { email: data.email, created_at: { gte: thirtyDaysAgo } }
      });
      if (recentEmail) duplicateWarnings.push('A quote with this email was created in the last 30 days.');
    }

    let quote;
    let attempts = 0;
    const maxAttempts = 3;

    while (attempts < maxAttempts) {
      try {
        const quote_id = await generateQuoteId();
        quote = await prisma.quotationRequest.create({
          data: {
            ...data,
            quote_id,
            status: 'New',
            history: {
              create: {
                status: 'New',
                occurred_at: new Date(),
                updated_by: (req as any).user ? (req as any).user.id : null,
                note: 'Quote Request Created'
              }
            }
          }
        });
        break;
      } catch (e: any) {
        if (e.code === 'P2002' && e.meta?.target?.includes('quote_id')) {
          attempts++;
          if (attempts >= maxAttempts) throw new Error('Failed to generate unique quote ID');
        } else {
          throw e;
        }
      }
    }

    res.json({ success: true, data: { quote, warnings: duplicateWarnings } });
  } catch (error: any) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Internal error'  });
  }
});

router.patch('/quotations/read-all', async (_req, res) => {
  try {
    await prisma.quotationRequest.updateMany({
      where: { opened_at: null },
      data: { opened_at: new Date() }
    });
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error' });
  }
});

router.put('/quotations/:id', async (req, res) => {
  try {
    const { version, internal_notes, status, ...forbidden } = req.body;
    
    if (version === undefined) {
      return res.status(400).json({ success: false, message: 'Version is required'  });
    }

    if (Object.keys(forbidden).length > 0) {
      return res.status(400).json({ success: false, message: 'Bad Request: Only internal_notes and status can be modified.' });
    }

    const current = await prisma.quotationRequest.findUnique({ where: { id: req.params.id } });
    if (!current) return res.status(404).json({ success: false, message: 'Not found'  });
    
    if (['Closed', 'Rejected'].includes(current.status)) {
      return res.status(403).json({ error: `Cannot edit a ${current.status} quote (Read Only)` });
    }

    if (current.version !== version) {
      return res.status(409).json({ success: false, message: 'Conflict: This record has been updated by another user. Please refresh.'  });
    }

    const updateData: Record<string, unknown> = {};
    if (internal_notes !== undefined) updateData.internal_notes = internal_notes;
    if (status !== undefined) updateData.status = status;

    const quote = await prisma.quotationRequest.update({
      where: { id: req.params.id, version },
      data: {
        ...updateData,
        version: { increment: 1 }
      }
    });

    res.json({ success: true, data: quote });
  } catch (error: any) {
    if (error.code === 'P2025') return res.status(409).json({ success: false, message: 'Conflict: This record has been updated by another user. Please refresh.'  });
    console.error(error);
    res.status(500).json({ success: false, message: 'Internal error'  });
  }
});

const QUOTE_WORKFLOW = ['New', 'Contacted', 'Quoted', 'Rejected', 'Closed'];

router.patch('/quotations/:id/status', async (req, res) => {
  try {
    const { status, note, version } = req.body;
    
    if (version === undefined) {
      return res.status(400).json({ success: false, message: 'Version is required'  });
    }

    if (!QUOTE_WORKFLOW.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status'  });
    }

    const current = await prisma.quotationRequest.findUnique({ where: { id: req.params.id } });
    if (!current) return res.status(404).json({ success: false, message: 'Not found'  });
    
    if (['Closed', 'Rejected'].includes(current.status)) {
      return res.status(403).json({ error: `Quote is already ${current.status}` });
    }
    
    if (current.version !== version) {
      return res.status(409).json({ success: false, message: 'Conflict: This record has been updated. Please refresh.'  });
    }

    const currentIndex = QUOTE_WORKFLOW.indexOf(current.status);
    const newIndex = QUOTE_WORKFLOW.indexOf(status);

    if (newIndex < currentIndex) {
      return res.status(400).json({ error: `Cannot move status backwards from ${current.status} to ${status}` });
    }
    if (!['Rejected', 'Closed'].includes(status) && newIndex !== currentIndex + 1) {
      return res.status(400).json({ error: `Must move to next sequential status. Next is ${QUOTE_WORKFLOW[currentIndex + 1]}` });
    }

    const updateData: Record<string, unknown> = {
      status,
      version: { increment: 1 }
    };
    
    const [quote, history] = await prisma.$transaction([
      prisma.quotationRequest.update({
        where: { id: req.params.id, version },
        data: updateData
      }),
      prisma.quoteStatusHistory.create({
        data: {
          quote_request_id: req.params.id,
          status: status === 'Contacted' ? 'Marked as Responded' : status,
          occurred_at: new Date(),
          note: note || (status === 'Contacted' ? 'Marked as responded' : undefined),
          updated_by: (req as any).user.id
        }
      })
    ]);

    res.json({ success: true, data: { quote, history } });
  } catch (error: any) {
    if (error.code === 'P2025') return res.status(409).json({ success: false, message: 'Conflict: This record has been updated. Please refresh.'  });
    console.error(error);
    res.status(500).json({ success: false, message: 'Internal error'  });
  }
});

router.post('/quotations/:id/activity', async (req, res) => {
  try {
    const { action, note } = req.body;
    if (!action || typeof action !== 'string') {
      return res.status(400).json({ success: false, message: 'Action is required' });
    }

    const current = await prisma.quotationRequest.findUnique({ where: { id: req.params.id } });
    if (!current) return res.status(404).json({ success: false, message: 'Not found' });

    const statusText = action.slice(0, 30);
    const shouldMarkResponded = current.status === 'New';

    const [quote, history] = await prisma.$transaction([
      prisma.quotationRequest.update({
        where: { id: req.params.id },
        data: {
          ...(shouldMarkResponded ? { status: 'Contacted' } : {}),
          version: { increment: 1 }
        }
      }),
      prisma.quoteStatusHistory.create({
        data: {
          quote_request_id: req.params.id,
          status: statusText,
          occurred_at: new Date(),
          note: note || null,
          updated_by: (req as any).user?.id || null
        }
      })
    ]);

    res.json({ success: true, data: { quote, history } });
  } catch (error) {
    console.error('[QuotationActivityError]', error);
    res.status(500).json({ success: false, message: 'Failed to record activity' });
  }
});

router.patch('/quotations/:id/star', async (req, res) => {
  try {
    const { is_starred } = req.body;
    const item = await prisma.quotationRequest.update({
      where: { id: req.params.id },
      data: { is_starred }
    });
    res.json({ success: true, data: item });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});


router.post('/quotations/delete-bulk', async (req, res) => {
  try {
    const { ids } = req.body;
    if (!ids || !Array.isArray(ids)) return res.status(400).json({ success: false, message: 'Invalid ids provided' });

    await deleteQuotes(ids);
    res.json({ success: true, data: { success: true } });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Internal error' });
  }
});

router.post('/quotations/respond-bulk', async (req, res) => {
  try {
    const { ids } = req.body;
    if (!ids || !Array.isArray(ids)) return res.status(400).json({ success: false, message: 'Invalid ids provided' });

    const quotes = await prisma.quotationRequest.findMany({
      where: { id: { in: ids }, status: 'New' }
    });

    if (quotes.length > 0) {
      await prisma.$transaction([
        prisma.quotationRequest.updateMany({
          where: { id: { in: quotes.map(q => q.id) } },
          data: { status: 'Contacted', version: { increment: 1 } }
        }),
        prisma.quoteStatusHistory.createMany({
          data: quotes.map(q => ({
            quote_request_id: q.id,
            status: 'Marked as Responded',
            occurred_at: new Date(),
            updated_by: (req as any).user.id,
            note: 'Marked as responded'
          }))
        })
      ]);
    }
    res.json({ success: true, data: { success: true } });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Internal error' });
  }
});

router.delete('/quotations/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const quote = await prisma.quotationRequest.findUnique({ where: { id } });
    if (!quote) return res.status(404).json({ success: false, message: 'Resource not found' });
    
    await deleteQuotes([id]);
    res.json({ success: true, data: { success: true } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

router.get('/contact-messages', async (req, res) => {
  try {
    const { search, status, isStarred, dateFilter, startDate, endDate, page = '1', limit = '10' } = req.query;
    const skip = (Number(page) - 1) * Number(limit);
    
    const where: Record<string, unknown> = {};

    if (status === 'Needs Attention') {
      where.OR = [
        { is_starred: true },
        { responded: false }
      ];
    } else if (status) {
      if (status === 'To Be Responded') where.responded = false;
      if (status === 'Responded') where.responded = true;
    }
    
    if (isStarred === 'true' && status !== 'Needs Attention') {
      where.is_starred = true;
    }

    const dateRange = getDateRangeFilter(dateFilter as string, startDate as string, endDate as string);
    if (dateRange) {
      where.created_at = dateRange;
    }
    
    if (search) {
      const searchOR = [
        { contact_id: { contains: String(search), mode: 'insensitive' } },
        { name: { contains: String(search), mode: 'insensitive' } },
        { email: { contains: String(search), mode: 'insensitive' } },
        { phone: { contains: String(search), mode: 'insensitive' } },
        { subject: { contains: String(search), mode: 'insensitive' } }
      ];
      if (where.OR) {
        where.AND = [
          { OR: where.OR },
          { OR: searchOR }
        ];
        delete where.OR;
      } else {
        where.OR = searchOR;
      }
    }

    const [items, total] = await Promise.all([
      prisma.contactSubmission.findMany({
        where,
        select: {
          id: true,
          contact_id: true,
          name: true,
          email: true,
          phone: true,
          subject: true,
          responded: true,
          is_starred: true,
          opened_at: true,
          created_at: true,
        },
        orderBy: { created_at: 'desc' },
        skip,
        take: Number(limit)
      }),
      prisma.contactSubmission.count({ where })
    ]);

    res.json({ success: true, data: {
      items,
      total,
      page: Number(page),
      totalPages: Math.ceil(total / Number(limit))
    } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});


router.get('/contact-messages/:id', async (req, res) => {
  try {
    let item = await prisma.contactSubmission.findUnique({
      where: { id: req.params.id }
    });
    
    if (!item) return res.status(404).json({ success: false, message: 'Resource not found' });
    
    if (!item.opened_at) {
      item = await prisma.contactSubmission.update({
        where: { id: req.params.id },
        data: { opened_at: new Date() }
      });
    }

    let history: any[] = [];
    try {
      history = await prisma.$queryRawUnsafe<any[]>(
        `SELECT id, status, occurred_at, note, updated_by FROM "contact_status_history" WHERE "contact_submission_id" = $1::uuid ORDER BY "occurred_at" DESC`,
        req.params.id
      );

      if (history.length === 0) {
        // Seed initial history
        await prisma.$executeRawUnsafe(
          `INSERT INTO "contact_status_history" ("contact_submission_id", "status", "occurred_at", "note") VALUES ($1::uuid, $2, $3, $4)`,
          req.params.id,
          'New',
          item.created_at,
          'Contact Message Received'
        );

        if (item.responded && item.responded_at) {
          await prisma.$executeRawUnsafe(
            `INSERT INTO "contact_status_history" ("contact_submission_id", "status", "occurred_at", "note") VALUES ($1::uuid, $2, $3, $4)`,
            req.params.id,
            'Marked as Responded',
            item.responded_at,
            'Marked as responded'
          );
        }

        history = await prisma.$queryRawUnsafe<any[]>(
          `SELECT id, status, occurred_at, note, updated_by FROM "contact_status_history" WHERE "contact_submission_id" = $1::uuid ORDER BY "occurred_at" DESC`,
          req.params.id
        );
      }
    } catch (hErr) {
      console.error('Error fetching contact history:', hErr);
    }

    res.json({ success: true, data: { ...item, history } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

router.patch('/contact-messages/:id/star', async (req, res) => {
  try {
    const { is_starred } = req.body;
    const item = await prisma.contactSubmission.update({
      where: { id: req.params.id },
      data: { is_starred }
    });
    res.json({ success: true, data: { item } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error' });
  }
});

router.patch('/contact-messages/read-all', async (_req, res) => {
  try {
    await prisma.contactSubmission.updateMany({
      where: { opened_at: null },
      data: { opened_at: new Date() }
    });
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error' });
  }
});

router.patch('/contact-messages/:id/respond', async (req, res) => {
  try {
    const { responded, note } = req.body;
    const now = new Date();
    const item = await prisma.contactSubmission.update({
      where: { id: req.params.id },
      data: { 
        responded,
        responded_at: responded ? now : null
      }
    });

    if (responded) {
      try {
        const userId = (req as any).user?.id;
        let validUserId: string | null = null;
        if (userId) {
          const userExists = await prisma.adminUser.findUnique({ where: { id: userId }, select: { id: true } });
          if (userExists) validUserId = userExists.id;
        }

        await prisma.$executeRawUnsafe(
          `INSERT INTO "contact_status_history" ("contact_submission_id", "status", "occurred_at", "note", "updated_by") VALUES ($1::uuid, $2, $3, $4, $5::uuid)`,
          req.params.id,
          'Marked as Responded',
          now,
          note || 'Marked as responded',
          validUserId
        );
      } catch (hErr) {
        console.error('Error recording responded history:', hErr);
      }
    }

    let history: any[] = [];
    try {
      history = await prisma.$queryRawUnsafe<any[]>(
        `SELECT id, status, occurred_at, note, updated_by FROM "contact_status_history" WHERE "contact_submission_id" = $1::uuid ORDER BY "occurred_at" DESC`,
        req.params.id
      );
    } catch (hErr) {
      console.error('Error fetching history:', hErr);
    }

    res.json({ success: true, data: { ...item, history } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});


router.post('/contact-messages/:id/activity', async (req, res) => {
  try {
    const { action, note } = req.body;
    if (!action || typeof action !== 'string') {
      return res.status(400).json({ success: false, message: 'Action is required' });
    }

    const current = await prisma.contactSubmission.findUnique({ where: { id: req.params.id } });
    if (!current) return res.status(404).json({ success: false, message: 'Not found' });

    const statusText = action.slice(0, 30);
    const shouldMarkResponded = !current.responded && (action === 'Marked as Responded' || action === 'Replied on WhatsApp');

    const item = await prisma.contactSubmission.update({
      where: { id: req.params.id },
      data: {
        ...(shouldMarkResponded ? { responded: true, responded_at: new Date() } : {})
      }
    });

    try {
      const userId = (req as any).user?.id;
      let validUserId: string | null = null;
      if (userId) {
        const userExists = await prisma.adminUser.findUnique({ where: { id: userId }, select: { id: true } });
        if (userExists) validUserId = userExists.id;
      }

      await prisma.$executeRawUnsafe(
        `INSERT INTO "contact_status_history" ("contact_submission_id", "status", "occurred_at", "note", "updated_by") VALUES ($1::uuid, $2, $3, $4, $5::uuid)`,
        req.params.id,
        statusText,
        new Date(),
        note || null,
        validUserId
      );
    } catch (hErr) {
      console.error('Error inserting contact history:', hErr);
    }

    let history: any[] = [];
    try {
      history = await prisma.$queryRawUnsafe<any[]>(
        `SELECT id, status, occurred_at, note, updated_by FROM "contact_status_history" WHERE "contact_submission_id" = $1::uuid ORDER BY "occurred_at" DESC`,
        req.params.id
      );
    } catch (hErr) {
      console.error('Error fetching history:', hErr);
    }

    res.json({ success: true, data: { ...item, history } });
  } catch (error) {
    console.error('[ContactActivityError]', error);
    res.status(500).json({ success: false, message: 'Failed to record activity' });
  }
});

router.post('/contact-messages/delete-bulk', async (req, res) => {
  try {
    const { ids } = req.body;
    if (!ids || !Array.isArray(ids)) return res.status(400).json({ success: false, message: 'Invalid ids provided' });

    await deleteContactMessages(ids);
    res.json({ success: true, data: { success: true } });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Internal error' });
  }
});

router.post('/contact-messages/respond-bulk', async (req, res) => {
  try {
    const { ids, responded } = req.body;
    if (!ids || !Array.isArray(ids)) return res.status(400).json({ success: false, message: 'Invalid ids provided' });

    await prisma.contactSubmission.updateMany({
      where: { id: { in: ids } },
      data: { 
        responded,
        responded_at: responded ? new Date() : null
      }
    });

    if (responded && ids.length > 0) {
      try {
        const userId = (req as any).user?.id;
        let validUserId: string | null = null;
        if (userId) {
          const userExists = await prisma.adminUser.findUnique({ where: { id: userId }, select: { id: true } });
          if (userExists) validUserId = userExists.id;
        }

        const now = new Date();
        for (const cid of ids) {
          await prisma.$executeRawUnsafe(
            `INSERT INTO "contact_status_history" ("contact_submission_id", "status", "occurred_at", "note", "updated_by") VALUES ($1::uuid, $2, $3, $4, $5::uuid)`,
            cid,
            'Marked as Responded',
            now,
            'Marked as responded (bulk)',
            validUserId
          );
        }
      } catch (hErr) {
        console.error('Error logging bulk respond history:', hErr);
      }
    }

    res.json({ success: true, data: { success: true } });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Internal error' });
  }
});

router.delete('/contact-messages/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const msg = await prisma.contactSubmission.findUnique({ where: { id } });
    if (!msg) return res.status(404).json({ success: false, message: 'Resource not found' });
    
    await deleteContactMessages([id]);
    res.json({ success: true, data: { success: true } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

router.get('/notifications/unread-count', async (_req, res) => {
  try {
    const [unreadCount, unreadQuotes, unreadContacts, unreadAlerts] = await Promise.all([
      prisma.notification.count({ where: { read_at: null } }),
      prisma.quotationRequest.count({ where: { opened_at: null } }),
      prisma.contactSubmission.count({ where: { opened_at: null } }),
      getUnreadAdminAlertsCount().catch(() => 0),
    ]);
    res.json({ success: true, data: { unreadCount, unreadQuotes, unreadContacts, unreadAlerts } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error' });
  }
});

router.get('/alerts', async (_req, res) => {
  try {
    const data = await loadAdminAlertsOverview();
    return res.json({ success: true, data });
  } catch (err: any) {
    console.error('Admin alerts fetch error:', err);
    return res.status(500).json({
      success: false,
      message: err?.message ? `Failed to load alerts: ${err.message}` : 'Failed to load alerts',
    });
  }
});

const ALLOWED_ALERT_ACTIONS = new Set(['acknowledged', 'resolved', 'dismissed', 'synced']);

async function handleRespondToAlert(req: any, res: any) {
  try {
    const rawParam = typeof req.params?.alertKey === 'string' ? req.params.alertKey : '';
    const bodyKey = typeof req.body?.alertKey === 'string' ? req.body.alertKey : '';
    let alertKey = rawParam;
    try {
      alertKey = decodeURIComponent(rawParam).trim();
    } catch {
      alertKey = rawParam.trim();
    }
    if (!alertKey && bodyKey) {
      alertKey = bodyKey.trim();
    }

    if (!alertKey || alertKey.length > 255) {
      return res.status(400).json({ success: false, message: 'Invalid alert key' });
    }

    const alertType =
      typeof req.body?.alertType === 'string' && req.body.alertType.trim()
        ? req.body.alertType.trim().slice(0, 60)
        : 'automation_no_update';

    const rawAction =
      typeof req.body?.action === 'string' && req.body.action.trim()
        ? req.body.action.trim().toLowerCase().slice(0, 40)
        : 'acknowledged';
    const action = ALLOWED_ALERT_ACTIONS.has(rawAction) ? rawAction : 'acknowledged';

    const note =
      typeof req.body?.note === 'string' && req.body.note.trim()
        ? req.body.note.trim()
        : null;

    const user = req.user;
    const candidateId =
      typeof user?.id === 'string'
        ? user.id
        : typeof user?.userId === 'string'
          ? user.userId
          : null;
    const uuidRe = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
    const respondedBy = candidateId && uuidRe.test(candidateId) ? candidateId : null;

    const response = await saveAdminAlertResponse({
      alertKey,
      alertType,
      action,
      note,
      respondedBy,
    });

    try {
      revalidatePath('/admin/dashboard/alerts');
    } catch {
      // Ignore outside Next.js request lifecycle
    }

    const unreadAlerts = await getUnreadAdminAlertsCount().catch(() => 0);

    return res.json({
      success: true,
      data: {
        response: {
          alert_key: response.alert_key,
          alert_type: response.alert_type,
          action: response.action,
          note: response.note,
          responded_at: new Date(response.responded_at).toISOString(),
        },
        unreadAlerts,
      },
    });
  } catch (err: any) {
    console.error('Admin alert respond error:', err);
    return res.status(500).json({
      success: false,
      message: err?.message ? `Failed to save alert response: ${err.message}` : 'Failed to save alert response',
    });
  }
}

router.post('/alerts/respond', handleRespondToAlert);
router.post('/alerts/:alertKey/respond', handleRespondToAlert);

router.get('/notifications', async (req, res) => {
  try {
    const { search, status, type, dateFilter, startDate, endDate, page = '1', limit = '20' } = req.query;
    const skip = (Number(page) - 1) * Number(limit);

    const where: Record<string, unknown> = {};

    if (status === 'Needs Attention') {
      where.OR = [
        { is_starred: true },
        { read_at: null }
      ];
    } else if (status) {
      if (status === 'Unread') where.read_at = null;
      if (status === 'Read') where.read_at = { not: null };
      if (status === 'Starred') where.is_starred = true;
    }

    if (type && type !== 'All') {
      where.type = type;
    }

    const dateRange = getDateRangeFilter(dateFilter as string, startDate as string, endDate as string);
    if (dateRange) {
      where.created_at = dateRange;
    }

    if (search) {
      const searchOR = [
        { title: { contains: String(search), mode: 'insensitive' } },
        { message: { contains: String(search), mode: 'insensitive' } }
      ];
      if (where.OR) {
        where.AND = [
          { OR: where.OR },
          { OR: searchOR }
        ];
        delete where.OR;
      } else {
        where.OR = searchOR;
      }
    }

    const [items, total, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip,
        take: Number(limit)
      }),
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { read_at: null } }) // Global unread count for bell
    ]);

    res.json({ success: true, data: {
      items,
      total,
      page: Number(page),
      totalPages: Math.ceil(total / Number(limit)) || 1,
      unreadCount
    } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});


router.get('/notifications/:id', async (req, res) => {
  try {
    const notification = await prisma.notification.findUnique({
      where: { id: req.params.id }
    });
    if (!notification) {
      return res.status(404).json({ success: false, message: 'Notification not found'  });
    }
    res.json({ success: true, data: notification });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});


router.delete('/notifications/cleanup', async (_req, res) => {
  try {
    const ninetyDaysAgo = new Date();
    ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);
    
    const result = await prisma.notification.deleteMany({
      where: { created_at: { lt: ninetyDaysAgo } }
    });
    res.json({ success: true, count: result.count });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});


router.post('/notifications/delete-bulk', async (req, res) => {
  try {
    const { ids } = req.body;
    if (!ids || !Array.isArray(ids)) {
      return res.status(400).json({ success: false, message: 'Invalid ids provided' });
    }
    await deleteNotifications(ids);
    res.json({ success: true, data: { success: true } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

router.delete('/notifications/read-all', async (_req, res) => {
  try {
    await prisma.notification.deleteMany({
      where: { read_at: { not: null } }
    });
    res.json({ success: true, data: { success: true } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
});
router.delete('/notifications/:id', async (req, res) => {
  try {
    await deleteNotifications([req.params.id]);
    res.json({ success: true, data: { success: true } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

router.patch('/notifications/read-bulk', async (req, res) => {
  try {
    const { ids } = req.body;
    if (!ids || !Array.isArray(ids)) {
      return res.status(400).json({ success: false, message: 'Invalid ids provided'  });
    }
    await prisma.notification.updateMany({
      where: { id: { in: ids }, read_at: null },
      data: { read_at: new Date() }
    });
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});


router.patch('/notifications/read-all', async (_req, res) => {
  try {
    await prisma.notification.updateMany({
      where: { read_at: null },
      data: { read_at: new Date() }
    });
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});


router.patch('/notifications/:id/read', async (req, res) => {
  try {
    const notification = await prisma.notification.update({
      where: { id: req.params.id },
      data: { read_at: new Date() }
    });
    res.json({ success: true, data: notification });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});


router.patch('/notifications/:id/star', async (req, res) => {
  try {
    const { is_starred } = req.body;
    const notification = await prisma.notification.update({
      where: { id: req.params.id },
      data: { is_starred }
    });
    res.json({ success: true, data: notification });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});



// --- Reports & Analytics ---

router.get('/reports/analytics', async (req, res) => {
  try {
    const { dateFilter, startDate, endDate } = req.query;
    
    // We will use standard DateRange for createdAt / booked_date queries
    const shipmentDateWhere = getDateRangeFilter(dateFilter as string, startDate as string, endDate as string);
    const standardDateWhere = getDateRangeFilter(dateFilter as string, startDate as string, endDate as string);
    
    const shipmentWhere = shipmentDateWhere ? { booked_date: shipmentDateWhere } : {};
    const standardWhere = standardDateWhere ? { created_at: standardDateWhere } : {};

    // Unified Parallel Analytics Queries (Shipment, Quote, Contact, Notification)
    const [
      totalShipments,
      shipmentsWithProfit,
      shipmentStatusGroup,
      shipmentCourierGroup,
      shipmentServiceGroup,
      shipmentTypeGroup,
      pendingProfitConfirmations,
      totalQuotes,
      totalContacts,
      contactsByStatus,
      contactsTimeSeriesRaw,
      totalNotifications,
      notificationsByType,
      unreadNotifications,
    ] = await Promise.all([
      // 1. Shipment Analytics
      prisma.shipment.count({ where: shipmentWhere }),
      prisma.shipment.findMany({ 
        where: { ...shipmentWhere, is_active: true },
        select: { profit: true, received_amount: true, booked_date: true, current_status: true } 
      }),
      prisma.shipment.groupBy({ by: ['current_status'], _count: { _all: true }, where: shipmentWhere }),
      prisma.shipment.groupBy({ by: ['courier'], _count: { _all: true }, where: shipmentWhere }),
      prisma.shipment.groupBy({ by: ['service'], _count: { _all: true }, where: shipmentWhere }),
      prisma.shipment.groupBy({ by: ['tracking_type'], _count: { _all: true }, where: shipmentWhere }),
      prisma.shipment.count({ where: { ...shipmentWhere, is_active: true, profit_decision: 'pending' } }),
      // 2. Quote Analytics
      prisma.quotationRequest.count({ where: standardWhere }),
      // 3. Contact Analytics
      prisma.contactSubmission.count({ where: standardWhere }),
      prisma.contactSubmission.groupBy({ by: ['responded'], _count: { _all: true }, where: standardWhere }),
      prisma.contactSubmission.findMany({ where: standardWhere, select: { created_at: true } }),
      // 4. Notification Analytics
      prisma.notification.count({ where: standardWhere }),
      prisma.notification.groupBy({ by: ['type'], _count: { _all: true }, where: standardWhere }),
      prisma.notification.count({ where: { ...standardWhere, read_at: null } }),
    ]);

    const totalRevenue = shipmentsWithProfit.reduce((acc: number, s: { received_amount: number | null; profit: number | null; current_status?: string | null; }) => acc + (s.received_amount || 0), 0);
    const totalProfit = shipmentsWithProfit.reduce((acc: number, s: { received_amount: number | null; profit: number | null; current_status?: string | null; }) => {
      return acc + (s.profit || 0);
    }, 0);
    
    // Revenue & Profit Time Series
    const revenueByDate: Record<string, { revenue: number, profit: number }> = {};
    shipmentsWithProfit.forEach((s: { booked_date?: Date | null; received_amount?: number | null; profit?: number | null; current_status?: string | null; }) => {
      const dateStr = s.booked_date ? s.booked_date.toISOString().split('T')[0] : 'Unknown';
      if (!revenueByDate[dateStr]) revenueByDate[dateStr] = { revenue: 0, profit: 0 };
      revenueByDate[dateStr].revenue += (s.received_amount || 0);
      revenueByDate[dateStr].profit += (s.profit || 0);
    });
    
    const revenueTimeSeries = Object.entries(revenueByDate).map(([date, data]) => ({
      date,
      ...data
    })).sort((a, b) => a.date.localeCompare(b.date));

    const contactStatusCounts = {
      responded: contactsByStatus.find((c: { responded: boolean; _count: { _all: number; } }) => c.responded)?._count._all || 0,
      pending: contactsByStatus.find((c: { responded: boolean; _count: { _all: number; } }) => !c.responded)?._count._all || 0
    };

    const contactsByDate: Record<string, number> = {};
    contactsTimeSeriesRaw.forEach((c: { created_at: Date; }) => {
      const dateStr = c.created_at.toISOString().split('T')[0];
      contactsByDate[dateStr] = (contactsByDate[dateStr] || 0) + 1;
    });

    const contactsTimeSeries = Object.entries(contactsByDate).map(([date, total]) => ({ date, total })).sort((a, b) => a.date.localeCompare(b.date));

    res.json({ success: true, data: {
      shipments: {
        total: totalShipments,
        revenue: totalRevenue,
        profit: totalProfit,
        pendingProfitConfirmations,
        statusDistribution: shipmentStatusGroup.map((g: { current_status: string; _count: { _all: number; } }) => ({ name: g.current_status, value: g._count._all })),
        courierDistribution: shipmentCourierGroup.map((g: { courier: string | null; _count: { _all: number; } }) => ({ name: g.courier || 'Unknown', value: g._count._all })),
        serviceDistribution: shipmentServiceGroup.map((g: { service: string | null; _count: { _all: number; } }) => ({ name: g.service || 'Unknown', value: g._count._all })),
        typeDistribution: shipmentTypeGroup.map((g: { tracking_type: string; _count: { _all: number; } }) => ({ name: g.tracking_type, value: g._count._all })),
        revenueTimeSeries
      },
      quotes: {
        total: totalQuotes
      },
      contacts: {
        total: totalContacts,
        statusCounts: contactStatusCounts,
        timeSeries: contactsTimeSeries
      },
      notifications: {
        total: totalNotifications,
        unread: unreadNotifications,
        read: totalNotifications - unreadNotifications,
        typeDistribution: notificationsByType.map((g: { type: string; _count: { _all: number; } }) => ({ name: g.type, value: g._count._all }))
      }
    } });

  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error'  });
  }
});

async function fetchActiveFinancialShipments() {
  return prisma.shipment.findMany({
    where: { is_active: true },
    select: {
      id: true,
      tracking_id: true,
      official_tracking_id: true,
      booked_date: true,
      created_at: true,
      shipment_type: true,
      service: true,
      service_through: true,
      sender_name: true,
      sender_phone: true,
      sender_city: true,
      origin: true,
      customer_id: true,
      receiver_name: true,
      receiver_phone: true,
      receiver_city: true,
      destination: true,
      weight: true,
      received_amount: true,
      paid_amount: true,
      miscellaneous_charges: true,
      profit: true,
      profit_decision: true,
      current_status: true,
    },
    orderBy: [{ booked_date: 'desc' }, { created_at: 'desc' }],
  });
}

router.get('/reports/financials', async (req, res) => {
  try {
    const yearParam = typeof req.query.year === 'string' ? req.query.year.trim() : 'all';
    const rows = await fetchActiveFinancialShipments();
    const data = buildFinancialsOverview(rows, yearParam);
    return res.json({ success: true, data });
  } catch (err) {
    console.error('Financials list error:', err);
    return res.status(500).json({ success: false, message: 'Database error' });
  }
});

router.get('/reports/financials/:month', async (req, res) => {
  try {
    const monthParam = (req.params.month || '').trim();
    if (!isValidYearMonth(monthParam)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid month parameter. Expected YYYY-MM.',
      });
    }

    const rows = await fetchActiveFinancialShipments();
    const data = buildFinancialMonthDetail(rows, monthParam);
    return res.json({ success: true, data });
  } catch (err) {
    console.error('Financial month detail error:', err);
    return res.status(500).json({ success: false, message: 'Database error' });
  }
});

router.get('/reports/overview', async (req, res) => {
  try {
    const dateFilter = typeof req.query.dateFilter === 'string' ? req.query.dateFilter.trim() : 'this-month';
    const rows = await fetchActiveFinancialShipments();
    const data = buildReportsOverviewDashboard(rows, dateFilter);
    return res.json({ success: true, data });
  } catch (err) {
    console.error('Reports overview error:', err);
    return res.status(500).json({ success: false, message: 'Database error' });
  }
});

router.get('/reports/carriers', async (req, res) => {
  try {
    const dateFilter = typeof req.query.dateFilter === 'string' ? req.query.dateFilter.trim() : 'all-time';
    const year = typeof req.query.year === 'string' ? req.query.year.trim() : 'all';
    const startDate = typeof req.query.startDate === 'string' ? req.query.startDate.trim() : undefined;
    const endDate = typeof req.query.endDate === 'string' ? req.query.endDate.trim() : undefined;

    const rows = await fetchActiveFinancialShipments();
    const data = buildCarriersAndDestinationsReport(rows, {
      dateFilter,
      year,
      startDate,
      endDate,
    });
    return res.json({ success: true, data });
  } catch (err) {
    console.error('Carriers report error:', err);
    return res.status(500).json({ success: false, message: 'Database error' });
  }
});

router.get('/reports/data-quality', async (_req, res) => {
  try {
    const [rows, customers] = await Promise.all([
      fetchActiveFinancialShipments(),
      prisma.customer.findMany({
        select: {
          id: true,
          name: true,
          mobile: true,
          city: true,
          email: true,
        },
        orderBy: [{ name: 'asc' }],
      }),
    ]);

    const data = buildDataQualityDiagnostics(rows, customers);
    return res.json({ success: true, data });
  } catch (err) {
    console.error('Data quality diagnostics error:', err);
    return res.status(500).json({ success: false, message: 'Database error' });
  }
});

// --- Settings Endpoints ---

router.get('/settings', async (_req, res) => {
  try {
    const settings = await prisma.systemSetting.findMany();
    
    // Mask secret values before sending to the client
    const maskedSettings = (settings as { key: string; value: string; is_secret: boolean; }[]).reduce((acc: Record<string, string>, setting) => {
      acc[setting.key] = setting.is_secret && setting.value ? '********' : setting.value;
      return acc;
    }, {} as Record<string, string>);

    res.json({ success: true, data: maskedSettings });
  } catch (error) {
    console.error('Error fetching settings:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch settings'  });
  }
});

router.patch('/settings', async (req, res) => {
  try {
    const updates = req.body; // expected format: { key: value, ... }
    
    if (!updates || typeof updates !== 'object') {
      return res.status(400).json({ success: false, message: 'Invalid payload'  });
    }

    const keys = Object.keys(updates);
    
    // Fetch current settings to know which are secrets
    const existingSettings = await prisma.systemSetting.findMany({
      where: { key: { in: keys } }
    }) as { key: string; value: string; is_secret: boolean; }[];
    const existingSettingsMap = new Map(existingSettings.map(s => [s.key, s]));

    const transactionOperations = [];

    for (const [key, value] of Object.entries(updates)) {
      const existing = existingSettingsMap.get(key);
      const isSecretKey = key.toLowerCase().includes('secret') || key.toLowerCase().includes('password') || key.toLowerCase().includes('api_key');
      const isSecret = existing?.is_secret || isSecretKey;

      // If it's a secret and the client sent the masked string, skip it.
      if (isSecret && value === '********') {
        continue;
      }

      transactionOperations.push(
        prisma.systemSetting.upsert({
          where: { key },
          update: { 
            value: String(value),
            is_secret: isSecret 
          },
          create: { 
            key, 
            value: String(value),
            is_secret: isSecret 
          }
        })
      );
    }

    if (transactionOperations.length > 0) {
      await prisma.$transaction(transactionOperations);
    }

    res.json({ success: true, message: 'Settings updated successfully' });
  } catch (error) {
    console.error('Error updating settings:', error);
    res.status(500).json({ success: false, message: 'Failed to update settings'  });
  }
});


// --- Services Endpoints ---

router.get('/services', async (_req, res) => {
  try {
    const services = await prisma.service.findMany({
      orderBy: { display_order: 'asc' }
    });
    res.json({ success: true, data: services });
  } catch (error) {
    console.error('Error fetching services:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch services'  });
  }
});

router.post('/services', async (req, res) => {
  try {
    const { name, description, display_order, is_enabled } = req.body;
    let { slug } = req.body;
    
    if (!name || name.trim() === '') {
      return res.status(400).json({ success: false, message: 'Service name is required'  });
    }
    
    if (!slug) {
      slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');
    }
    
    const existingName = await prisma.service.findFirst({ where: { name } });
    if (existingName) return res.status(400).json({ success: false, message: 'Service with this name already exists'  });
    
    const existingSlug = await prisma.service.findFirst({ where: { slug } });
    if (existingSlug) return res.status(400).json({ success: false, message: 'Service with this slug already exists'  });

    const service = await prisma.service.create({
      data: { name, slug, description, display_order, is_enabled }
    });
    res.json({ success: true, data: service });
  } catch (error) {
    console.error('Error creating service:', error);
    res.status(500).json({ success: false, message: 'Failed to create service'  });
  }
});

router.patch('/services/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, display_order, is_enabled } = req.body;
    let { slug } = req.body;
    
    if (name && name.trim() === '') {
      return res.status(400).json({ success: false, message: 'Service name is required'  });
    }
    
    if (name && !slug) {
      slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');
    }
    
    if (name) {
      const existingName = await prisma.service.findFirst({ where: { name, id: { not: id } } });
      if (existingName) return res.status(400).json({ success: false, message: 'Service with this name already exists'  });
    }
    
    if (slug) {
      const existingSlug = await prisma.service.findFirst({ where: { slug, id: { not: id } } });
      if (existingSlug) return res.status(400).json({ success: false, message: 'Service with this slug already exists'  });
    }

    const dataToUpdate: Record<string, unknown> = { description, display_order, is_enabled };
    if (name) dataToUpdate.name = name;
    if (slug) dataToUpdate.slug = slug;

    const service = await prisma.service.update({
      where: { id },
      data: dataToUpdate
    });
    res.json({ success: true, data: service });
  } catch (error) {
    console.error('Error updating service:', error);
    res.status(500).json({ success: false, message: 'Failed to update service'  });
  }
});

router.delete('/services/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const service = await prisma.service.findUnique({ where: { id } });
    if (!service) return res.status(404).json({ success: false, message: 'Service not found'  });

    // Check if referenced in active shipments
    const shipmentsUsing = await prisma.shipment.count({
      where: {
        OR: [
          { service: service.name },
          { service: service.slug }
        ],
        current_status: {
          notIn: ['Delivered', 'Cancelled', 'Returned', 'Failed', 'Closed']
        }
      }
    });

    if (shipmentsUsing > 0) {
      return res.status(400).json({ success: false, message: 'This item is currently being used by active shipments and cannot be deleted.' 
       });
    }

    await prisma.service.delete({
      where: { id }
    });
    res.json({ success: true, message: 'Service permanently deleted' });
  } catch (error) {
    console.error('Error deleting service:', error);
    res.status(500).json({ success: false, message: 'Failed to delete service'  });
  }
});


router.post('/services/reorder', async (req, res) => {
  try {
    const { items } = req.body; // Array of { id, display_order }
    const transaction = items.map((item: { id: string; display_order: number; }) => 
      prisma.service.update({
        where: { id: item.id },
        data: { display_order: item.display_order }
      })
    );
    await prisma.$transaction(transaction);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to reorder services'  });
  }
});

router.post('/service-through/reorder', async (req, res) => {
  try {
    const { items } = req.body; // Array of { id, display_order }
    const transaction = items.map((item: { id: string; display_order: number; }) => 
      prisma.serviceThrough.update({
        where: { id: item.id },
        data: { display_order: item.display_order }
      })
    );
    await prisma.$transaction(transaction);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to reorder service-through'  });
  }
});

// --- Service Through Endpoints ---

router.get('/service-through', async (_req, res) => {
  try {
    const items = await prisma.serviceThrough.findMany({
      orderBy: { display_order: 'asc' }
    });
    res.json({ success: true, data: items });
  } catch (error) {
    console.error('Error fetching service-through:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch service-through'  });
  }
});

router.post('/service-through', async (req, res) => {
  try {
    const { name, display_order, is_enabled } = req.body;
    let { slug } = req.body;
    
    if (!name || name.trim() === '') {
      return res.status(400).json({ success: false, message: 'Service Through name is required'  });
    }
    
    if (!slug) {
      slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');
    }
    
    const existingName = await prisma.serviceThrough.findFirst({ where: { name } });
    if (existingName) return res.status(400).json({ success: false, message: 'Item with this name already exists'  });
    
    const existingSlug = await prisma.serviceThrough.findFirst({ where: { slug } });
    if (existingSlug) return res.status(400).json({ success: false, message: 'Item with this slug already exists'  });

    const item = await prisma.serviceThrough.create({
      data: { name, slug, display_order, is_enabled }
    });
    res.json({ success: true, data: item });
  } catch (error) {
    console.error('Error creating service-through:', error);
    res.status(500).json({ success: false, message: 'Failed to create service-through'  });
  }
});

router.patch('/service-through/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, display_order, is_enabled } = req.body;
    let { slug } = req.body;
    
    if (name && name.trim() === '') {
      return res.status(400).json({ success: false, message: 'Service Through name is required'  });
    }
    
    if (name && !slug) {
      slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');
    }
    
    if (name) {
      const existingName = await prisma.serviceThrough.findFirst({ where: { name, id: { not: id } } });
      if (existingName) return res.status(400).json({ success: false, message: 'Item with this name already exists'  });
    }
    
    if (slug) {
      const existingSlug = await prisma.serviceThrough.findFirst({ where: { slug, id: { not: id } } });
      if (existingSlug) return res.status(400).json({ success: false, message: 'Item with this slug already exists'  });
    }

    const dataToUpdate: Record<string, unknown> = { display_order, is_enabled };
    if (name) dataToUpdate.name = name;
    if (slug) dataToUpdate.slug = slug;

    const item = await prisma.serviceThrough.update({
      where: { id },
      data: dataToUpdate
    });
    res.json({ success: true, data: item });
  } catch (error) {
    console.error('Error updating service-through:', error);
    res.status(500).json({ success: false, message: 'Failed to update service-through'  });
  }
});

router.delete('/service-through/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const item = await prisma.serviceThrough.findUnique({ where: { id } });
    if (!item) return res.status(404).json({ success: false, message: 'Item not found'  });

    const shipmentsUsing = await prisma.shipment.count({
      where: {
        OR: [
          { service_through: item.name },
          { service_through: item.slug }
        ],
        current_status: {
          notIn: ['Delivered', 'Cancelled', 'Returned', 'Failed', 'Closed']
        }
      }
    });

    if (shipmentsUsing > 0) {
      return res.status(400).json({ success: false, message: 'This item is currently being used by active shipments and cannot be deleted.' 
       });
    }

    await prisma.serviceThrough.delete({
      where: { id }
    });
    res.json({ success: true, message: 'Item permanently deleted' });
  } catch (error) {
    console.error('Error deleting service-through:', error);
    res.status(500).json({ success: false, message: 'Failed to delete service-through'  });
  }
});

// --- Admin Account Endpoints ---

router.get('/account/me', async (req, res) => {
  try {
    const user = await prisma.adminUser.findUnique({
      where: { id: (req as any).user.id },
      select: {
        id: true,
        username: true,
        full_name: true,
        email: true,
        mobile_number: true,
        role: true
      }
    });
    if (!user) return res.status(404).json({ success: false, message: 'User not found'  });
    res.json({ success: true, data: user });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch account'  });
  }
});

router.patch('/account/me', async (req, res) => {
  try {
    const { full_name, username, email, mobile_number } = req.body;
    
    if (username) {
      const existingUser = await prisma.adminUser.findFirst({ where: { username, id: { not: (req as any).user.id } } });
      if (existingUser) return res.status(400).json({ success: false, message: 'Username already taken'  });
    }

    if (email) {
      const existingEmail = await prisma.adminUser.findFirst({ where: { email, id: { not: (req as any).user.id } } });
      if (existingEmail) return res.status(400).json({ success: false, message: 'Email already taken'  });
    }

    const updatedUser = await prisma.adminUser.update({
      where: { id: (req as any).user.id },
      data: { full_name, username, email, mobile_number },
      select: {
        id: true,
        username: true,
        full_name: true,
        email: true,
        mobile_number: true,
        role: true
      }
    });
    res.json({ success: true, data: updatedUser });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to update account'  });
  }
});

router.post('/account/password-update', async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const bcrypt = require('bcryptjs');
    
    const user = await prisma.adminUser.findUnique({ where: { id: (req as any).user.id } });
    if (!user) return res.status(404).json({ success: false, message: 'User not found'  });

    const isValid = await bcrypt.compare(currentPassword, user.password_hash);
    if (!isValid) return res.status(400).json({ success: false, message: 'Invalid current password'  });

    const hash = await bcrypt.hash(newPassword, 10);
    await prisma.adminUser.update({
      where: { id: user.id },
      data: { password_hash: hash }
    });
    res.json({ success: true, data: { message: 'Password updated successfully' } });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to update password'  });
  }
});

router.post('/account/username-update', async (req, res) => {
  try {
    const { currentUsername, newUsername, confirmUsername } = req.body;
    const userId = (req as any).user.id;

    if (!currentUsername || !newUsername || !confirmUsername) {
      return res.status(400).json({ success: false, message: 'All fields are required'  });
    }

    if (newUsername !== confirmUsername) {
      return res.status(400).json({ success: false, message: 'New usernames do not match'  });
    }

    if (newUsername.length < 4 || newUsername.length > 30) {
      return res.status(400).json({ success: false, message: 'Username must be between 4 and 30 characters'  });
    }

    if (!/^[a-zA-Z0-9_\.]+$/.test(newUsername)) {
      return res.status(400).json({ success: false, message: 'Username can only contain letters, numbers, underscores, and dots'  });
    }

    const user = await prisma.adminUser.findUnique({ where: { id: userId } });
    if (!user) return res.status(404).json({ success: false, message: 'User not found'  });

    if (user.username !== currentUsername) {
      return res.status(400).json({ success: false, message: 'Incorrect current username'  });
    }

    const existing = await prisma.adminUser.findFirst({ where: { username: newUsername, id: { not: userId } } });
    if (existing) {
      return res.status(400).json({ success: false, message: 'Username already exists'  });
    }

    await prisma.adminUser.update({
      where: { id: userId },
      data: { username: newUsername }
    });

    res.json({ success: true, message: 'Username updated successfully' });
  } catch (error) {
    console.error('Error updating username:', error);
    res.status(500).json({ success: false, message: 'Failed to update username'  });
  }
});


// --- Push Notifications ---

router.get('/push/vapid-public-key', (req, res) => {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || 'BNAqPXzCPoBqtz9vsXbnZq5zdFcF_9ddDGmUx5KHQCzgO2ru0p2VMw7LgS3oS8UxHVEon0PJIvws1lYiWHNIrg4';
  if (!publicKey) {
    return res.status(500).json({ success: false, message: 'VAPID public key not configured on server' });
  }
  res.json({ success: true, publicKey });
});

router.post('/push/subscribe', async (req, res) => {
  try {
    const { endpoint, keys } = req.body;
    const userId = (req as any).user?.userId;

    if (!endpoint || !keys?.p256dh || !keys?.auth) {
      return res.status(400).json({ success: false, message: 'Invalid subscription' });
    }

    const existing = await prisma.pushSubscription.findUnique({
      where: { endpoint }
    });

    if (!existing) {
      await prisma.pushSubscription.create({
        data: {
          endpoint,
          p256dh: keys.p256dh,
          auth: keys.auth,
          admin_id: userId
        }
      });
    } else if (existing.admin_id !== userId) {
      await prisma.pushSubscription.update({
        where: { endpoint },
        data: { admin_id: userId }
      });
    }

    res.json({ success: true, message: 'Subscribed' });
  } catch (error) {
    console.error('Push subscribe error:', error);
    res.status(500).json({ success: false, message: 'Failed to subscribe' });
  }
});

router.post('/push/test', async (req, res) => {
  try {
    const userId = (req as any).user?.id || (req as any).user?.userId;
    if (!userId) return res.status(401).json({ success: false, message: 'Unauthorized' });

    console.log(`[WebPush] Test notification requested by admin ${userId}`);
    
    // We await it here so the admin gets an immediate confirmation of delivery success/failure
    await pushService.broadcastToAdmins({
      title: '🔔 Test Notification',
      message: 'Push notifications are working correctly on Vercel.',
      url: '/admin/dashboard',
      submissionId: 'test-' + Date.now(),
      type: 'test'
    });

    res.json({ success: true, message: 'Test notification triggered' });
  } catch (error) {
    console.error('Test push error:', error);
    res.status(500).json({ success: false, message: 'Failed to send test notification' });
  }
});

router.post('/push/unsubscribe', async (req, res) => {
  try {
    const { endpoint } = req.body;
    if (!endpoint) {
      return res.status(400).json({ success: false, message: 'Endpoint required' });
    }

    await prisma.pushSubscription.deleteMany({
      where: { endpoint }
    });

    res.json({ success: true, message: 'Unsubscribed' });
  } catch (error) {
    console.error('Push unsubscribe error:', error);
    res.status(500).json({ success: false, message: 'Failed to unsubscribe' });
  }
});

// --- Customer CRUD & Analytics Routes ---

router.get('/customers', async (req, res) => {
  try {
    const searchRaw = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const mobileParam = typeof req.query.mobile === 'string' ? req.query.mobile.trim() : '';
    const isSuggestions = req.query.suggestions === 'true';
    const includeRecipients = req.query.includeRecipients === 'true' || isSuggestions;
    const includePastReceivers =
      isSuggestions && req.query.includeReceivers !== 'false' && Boolean(searchRaw) && !mobileParam;
    const exactNormalizedMobile = mobileParam ? normalizeCustomerMobile(mobileParam) : '';

    if (isSuggestions && !searchRaw && !mobileParam) {
      return res.json({
        success: true,
        data: [],
        total: 0,
      });
    }
    const tagParam = typeof req.query.tag === 'string' ? req.query.tag.trim() : '';
    const countryParam = typeof req.query.country === 'string' ? req.query.country.trim() : '';
    const carrierParam =
      typeof req.query.carrier === 'string'
        ? req.query.carrier.trim()
        : typeof req.query.service === 'string'
          ? req.query.service.trim()
          : '';
    const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy.trim() : 'last_shipment_date';
    const sortOrder = typeof req.query.sortOrder === 'string' && req.query.sortOrder.toLowerCase() === 'asc' ? 'asc' : 'desc';

    const dateRange = resolveCustomerDateRangeFilter({
      month: typeof req.query.month === 'string' ? req.query.month : undefined,
      startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
      endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
      dateFilter: typeof req.query.dateFilter === 'string' ? req.query.dateFilter : undefined,
      customStart: typeof req.query.customStart === 'string' ? req.query.customStart : undefined,
      customEnd: typeof req.query.customEnd === 'string' ? req.query.customEnd : undefined,
    });

    const normalizeCountryFilter =
      countryParam && countryParam.toLowerCase() !== 'all' ? countryParam.toLowerCase() : '';
    const normalizeCarrierFilter =
      carrierParam && carrierParam.toLowerCase() !== 'all' ? carrierParam.toLowerCase() : '';
    const normalizeTagFilter =
      tagParam && tagParam.toLowerCase() !== 'all' ? tagParam.toLowerCase() : '';

    const hasShipmentFilter = Boolean(dateRange || normalizeCountryFilter || normalizeCarrierFilter);

    const [customers, activeShipments] = await Promise.all([
      prisma.customer.findMany({
        orderBy: [{ updated_at: 'desc' }, { created_at: 'desc' }],
      }),
      prisma.shipment.findMany({
        where: {
          is_active: true,
          ...(!includePastReceivers ? { customer_id: { not: null } } : {}),
        },
        select: {
          id: true,
          customer_id: true,
          booked_date: true,
          created_at: true,
          weight: true,
          received_amount: true,
          profit: true,
          profit_decision: true,
          current_status: true,
          service: true,
          shipment_type: true,
          receiver_city: true,
          destination: true,
          ...(includeRecipients || includePastReceivers
            ? {
                receiver_name: true,
                receiver_phone: true,
                receiver_email: true,
                receiver_address: true,
                receiver_pincode: true,
              }
            : {}),
        },
        orderBy: [{ booked_date: 'desc' }, { created_at: 'desc' }],
      }),
    ]);

    const shipmentsByCustomer = new Map<string, typeof activeShipments>();
    const availableCountriesSet = new Set<string>();
    const availableCarriersSet = new Set<string>();

    for (const s of activeShipments) {
      if (!s.customer_id) continue;
      const country = extractCountryFromReceiverCity(s.receiver_city, s.shipment_type, s.destination);
      if (country) availableCountriesSet.add(country);
      if (s.service) availableCarriersSet.add(s.service);

      const list = shipmentsByCustomer.get(s.customer_id);
      if (list) {
        list.push(s);
      } else {
        shipmentsByCustomer.set(s.customer_id, [s]);
      }
    }

    const searchLower = searchRaw.toLowerCase();
    const searchMobile = searchRaw ? normalizeCustomerMobile(searchRaw) : '';
    const now = new Date();

    const tagCounts = {
      New: 0,
      Repeat: 0,
      Loyal: 0,
      Inactive: 0,
    };

    const enriched = [];

    for (const customer of customers) {
      const lifetimeShipments = shipmentsByCustomer.get(customer.id) || [];
      const lifetimeLastDate = lifetimeShipments[0]?.booked_date ?? null;
      const tag = deriveCustomerTag(lifetimeShipments.length, lifetimeLastDate, now);

      const filteredShipments = hasShipmentFilter
        ? lifetimeShipments.filter((s) => {
            if (dateRange) {
              const bd = s.booked_date;
              if (dateRange.gte && bd < dateRange.gte) return false;
              if (dateRange.lt && bd >= dateRange.lt) return false;
              if (dateRange.lte && bd > dateRange.lte) return false;
            }
            if (normalizeCountryFilter) {
              const country = extractCountryFromReceiverCity(
                s.receiver_city,
                s.shipment_type,
                s.destination
              ).toLowerCase();
              if (country !== normalizeCountryFilter) return false;
            }
            if (normalizeCarrierFilter) {
              const svc = (s.service || '').toLowerCase();
              if (svc !== normalizeCarrierFilter && !svc.includes(normalizeCarrierFilter)) {
                return false;
              }
            }
            return true;
          })
        : lifetimeShipments;

      if (hasShipmentFilter && filteredShipments.length === 0) {
        continue;
      }

      if (mobileParam) {
        if (!exactNormalizedMobile || customer.mobile !== exactNormalizedMobile) {
          continue;
        }
      }

      if (searchRaw) {
        const matchesText =
          customer.name.toLowerCase().includes(searchLower) ||
          customer.mobile.toLowerCase().includes(searchLower) ||
          (customer.city && customer.city.toLowerCase().includes(searchLower)) ||
          (customer.email && customer.email.toLowerCase().includes(searchLower));
        const matchesMobile = Boolean(searchMobile && customer.mobile.includes(searchMobile));
        if (!matchesText && !matchesMobile) {
          continue;
        }
      }

      tagCounts[tag]++;

      if (normalizeTagFilter && tag.toLowerCase() !== normalizeTagFilter) {
        continue;
      }

      let totalKgs = 0;
      let totalRevenue = 0;
      let totalProfit = 0;
      const countryCounts = new Map<string, number>();
      const carrierCounts = new Map<string, number>();

      for (const s of filteredShipments) {
        const contrib = resolveReportFinancialContribution(s);
        totalKgs += contrib.weight;
        totalRevenue += contrib.revenue;
        totalProfit += contrib.profit;

        const c = extractCountryFromReceiverCity(s.receiver_city, s.shipment_type, s.destination);
        countryCounts.set(c, (countryCounts.get(c) || 0) + 1);
        if (s.service) {
          carrierCounts.set(s.service, (carrierCounts.get(s.service) || 0) + 1);
        }
      }

      const lastShipmentDate = filteredShipments[0]?.booked_date ?? null;
      const firstShipmentDate =
        filteredShipments.length > 0
          ? filteredShipments[filteredShipments.length - 1].booked_date
          : null;

      const countries = Array.from(countryCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([country, count]) => ({ country, count }));

      const carriers = Array.from(carrierCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([carrier, count]) => ({ carrier, count }));

      let recipients: Array<{
        receiver_name: string;
        receiver_phone: string;
        receiver_email: string;
        receiver_address: string;
        receiver_city: string;
        receiver_pincode: string;
        country: string;
        shipment_count: number;
        last_shipment_date: Date;
      }> | undefined;

      if (includeRecipients) {
        const recMap = new Map<
          string,
          {
            receiver_name: string;
            receiver_phone: string;
            receiver_email: string;
            receiver_address: string;
            receiver_city: string;
            receiver_pincode: string;
            country: string;
            shipment_count: number;
            last_shipment_date: Date;
          }
        >();

        for (const s of lifetimeShipments) {
          const recName = ((s as any).receiver_name || '').trim();
          const recPhone = ((s as any).receiver_phone || '').trim();
          const recCity = (s.receiver_city || '').trim();
          if (!recName && !recPhone && !recCity) continue;

          const normRecPhone = normalizeCustomerMobile(recPhone) || recPhone;
          const recKey = `${recName.toLowerCase()}|${normRecPhone}`;
          const country = extractCountryFromReceiverCity(s.receiver_city, s.shipment_type, s.destination);
          const recEmail = ((s as any).receiver_email || '').trim();
          const recAddress = ((s as any).receiver_address || '').trim();
          const recPincode = ((s as any).receiver_pincode || '').trim();

          const existingRec = recMap.get(recKey);
          if (existingRec) {
            existingRec.shipment_count++;
            if (!existingRec.receiver_email && recEmail) existingRec.receiver_email = recEmail;
            if (!existingRec.receiver_address && recAddress) existingRec.receiver_address = recAddress;
            if (!existingRec.receiver_pincode && recPincode) existingRec.receiver_pincode = recPincode;
            if (!existingRec.receiver_city && recCity) existingRec.receiver_city = recCity;
            if (s.booked_date > existingRec.last_shipment_date) {
              existingRec.last_shipment_date = s.booked_date;
            }
          } else {
            recMap.set(recKey, {
              receiver_name: recName,
              receiver_phone: recPhone,
              receiver_email: recEmail,
              receiver_address: recAddress,
              receiver_city: recCity,
              receiver_pincode: recPincode,
              country,
              shipment_count: 1,
              last_shipment_date: s.booked_date,
            });
          }
        }

        recipients = Array.from(recMap.values()).sort(
          (a, b) =>
            b.shipment_count - a.shipment_count ||
            new Date(b.last_shipment_date).getTime() - new Date(a.last_shipment_date).getTime()
        );
      }

      enriched.push({
        id: customer.id,
        name: customer.name,
        mobile: customer.mobile,
        city: customer.city,
        email: customer.email,
        address: customer.address,
        pincode: customer.pincode,
        notes: customer.notes,
        created_at: customer.created_at,
        updated_at: customer.updated_at,
        tag,
        shipment_count: filteredShipments.length,
        lifetime_shipment_count: lifetimeShipments.length,
        total_kgs: Math.round(totalKgs * 100) / 100,
        total_revenue: Math.round(totalRevenue * 100) / 100,
        total_profit: Math.round(totalProfit * 100) / 100,
        first_shipment_date: firstShipmentDate,
        last_shipment_date: lastShipmentDate,
        countries,
        carriers,
        ...(includeRecipients ? { recipients } : {}),
      });
    }

    if (includePastReceivers && !normalizeTagFilter && !hasShipmentFilter) {
      const existingCustomerKeys = new Set<string>();
      for (const c of customers) {
        const normCustPhone = normalizeCustomerMobile(c.mobile) || c.mobile;
        existingCustomerKeys.add(`${c.name.trim().toLowerCase()}|${normCustPhone}`);
      }

      const pastRecMap = new Map<
        string,
        {
          recKey: string;
          receiver_name: string;
          receiver_phone: string;
          receiver_email: string;
          receiver_address: string;
          receiver_city: string;
          receiver_pincode: string;
          country: string;
          shipment_count: number;
          last_shipment_date: Date;
        }
      >();

      for (const s of activeShipments) {
        if (s.shipment_type === 'Packing') continue;
        const recName = ((s as any).receiver_name || '').trim();
        const recPhone = ((s as any).receiver_phone || '').trim();
        const recCity = (s.receiver_city || '').trim();
        const recEmail = ((s as any).receiver_email || '').trim();
        const recAddress = ((s as any).receiver_address || '').trim();
        const recPincode = ((s as any).receiver_pincode || '').trim();
        if (!recName && !recPhone) continue;

        const normRecPhone = normalizeCustomerMobile(recPhone) || recPhone;
        const recKey = `${recName.toLowerCase()}|${normRecPhone}`;
        if (existingCustomerKeys.has(recKey)) continue;

        const country = extractCountryFromReceiverCity(s.receiver_city, s.shipment_type, s.destination);
        const existingRec = pastRecMap.get(recKey);
        if (existingRec) {
          existingRec.shipment_count += 1;
          if (!existingRec.receiver_email && recEmail) existingRec.receiver_email = recEmail;
          if (!existingRec.receiver_address && recAddress) existingRec.receiver_address = recAddress;
          if (!existingRec.receiver_pincode && recPincode) existingRec.receiver_pincode = recPincode;
          if (!existingRec.receiver_city && recCity) existingRec.receiver_city = recCity;
          if (s.booked_date > existingRec.last_shipment_date) {
            existingRec.last_shipment_date = s.booked_date;
          }
        } else {
          pastRecMap.set(recKey, {
            recKey,
            receiver_name: recName,
            receiver_phone: recPhone,
            receiver_email: recEmail,
            receiver_address: recAddress,
            receiver_city: recCity,
            receiver_pincode: recPincode,
            country,
            shipment_count: 1,
            last_shipment_date: s.booked_date,
          });
        }
      }

      for (const rec of pastRecMap.values()) {
        const normRecPhone = normalizeCustomerMobile(rec.receiver_phone) || rec.receiver_phone;
        const matchesText =
          rec.receiver_name.toLowerCase().includes(searchLower) ||
          rec.receiver_phone.toLowerCase().includes(searchLower) ||
          (rec.receiver_city && rec.receiver_city.toLowerCase().includes(searchLower)) ||
          (rec.receiver_email && rec.receiver_email.toLowerCase().includes(searchLower));
        const matchesMobile = Boolean(searchMobile && normRecPhone.includes(searchMobile));
        if (!matchesText && !matchesMobile) continue;

        enriched.push({
          id: `rec:${rec.recKey}`,
          name: rec.receiver_name || rec.receiver_phone,
          mobile: rec.receiver_phone,
          city: rec.receiver_city || null,
          email: rec.receiver_email || null,
          address: rec.receiver_address || null,
          pincode: rec.receiver_pincode || null,
          notes: null,
          created_at: rec.last_shipment_date,
          updated_at: rec.last_shipment_date,
          tag: 'Receiver' as const,
          shipment_count: rec.shipment_count,
          lifetime_shipment_count: rec.shipment_count,
          total_kgs: 0,
          total_revenue: 0,
          total_profit: 0,
          first_shipment_date: rec.last_shipment_date,
          last_shipment_date: rec.last_shipment_date,
          countries: rec.country ? [{ country: rec.country, count: rec.shipment_count }] : [],
          carriers: [],
          ...(includeRecipients ? { recipients: [] } : {}),
        });
      }
    }

    const dir = sortOrder === 'asc' ? 1 : -1;
    enriched.sort((a, b) => {
      if (isSuggestions && searchRaw) {
        const aNamePrefix = a.name.toLowerCase().startsWith(searchLower);
        const bNamePrefix = b.name.toLowerCase().startsWith(searchLower);
        if (aNamePrefix !== bNamePrefix) return aNamePrefix ? -1 : 1;

        const aPhone = normalizeCustomerMobile(a.mobile) || a.mobile;
        const bPhone = normalizeCustomerMobile(b.mobile) || b.mobile;
        const phonePrefixNeedle = searchMobile || searchLower;
        const aPhonePrefix = Boolean(phonePrefixNeedle && aPhone.startsWith(phonePrefixNeedle));
        const bPhonePrefix = Boolean(phonePrefixNeedle && bPhone.startsWith(phonePrefixNeedle));
        if (aPhonePrefix !== bPhonePrefix) return aPhonePrefix ? -1 : 1;

        const aIsSaved = !String(a.id).startsWith('rec:');
        const bIsSaved = !String(b.id).startsWith('rec:');
        if (aIsSaved !== bIsSaved) return aIsSaved ? -1 : 1;
      }

      switch (sortBy) {
        case 'name':
          return a.name.localeCompare(b.name) * dir;
        case 'shipment_count':
          return (a.shipment_count - b.shipment_count) * dir;
        case 'total_kgs':
        case 'weight':
          return (a.total_kgs - b.total_kgs) * dir;
        case 'total_revenue':
        case 'revenue':
          return (a.total_revenue - b.total_revenue) * dir;
        case 'total_profit':
        case 'profit':
          return (a.total_profit - b.total_profit) * dir;
        case 'created_at':
          return (new Date(a.created_at).getTime() - new Date(b.created_at).getTime()) * dir;
        case 'last_shipment_date':
        default: {
          const aTime = a.last_shipment_date ? new Date(a.last_shipment_date).getTime() : null;
          const bTime = b.last_shipment_date ? new Date(b.last_shipment_date).getTime() : null;
          if (aTime === null && bTime === null) return a.name.localeCompare(b.name);
          if (aTime === null) return 1;
          if (bTime === null) return -1;
          return (aTime - bTime) * dir;
        }
      }
    });

    const total = enriched.length;
    const summaryTotals = enriched.reduce(
      (acc, c) => {
        acc.totalShipments += c.shipment_count;
        acc.totalKgs += c.total_kgs;
        acc.totalRevenue += c.total_revenue;
        acc.totalProfit += c.total_profit;
        return acc;
      },
      { totalShipments: 0, totalKgs: 0, totalRevenue: 0, totalProfit: 0 }
    );

    const pageParam = req.query.page !== undefined ? Math.max(1, Number(req.query.page) || 1) : null;
    const limitParam = req.query.limit !== undefined ? Math.max(1, Math.min(200, Number(req.query.limit) || 50)) : null;

    const effectivePage = pageParam ?? 1;
    const data = limitParam
      ? enriched.slice((effectivePage - 1) * limitParam, effectivePage * limitParam)
      : enriched;

    return res.json({
      success: true,
      data,
      total,
      ...(limitParam ? { page: effectivePage, limit: limitParam } : {}),
      summary: {
        totalCustomers: total,
        tagCounts,
        totalShipments: summaryTotals.totalShipments,
        totalKgs: Math.round(summaryTotals.totalKgs * 100) / 100,
        totalRevenue: Math.round(summaryTotals.totalRevenue * 100) / 100,
        totalProfit: Math.round(summaryTotals.totalProfit * 100) / 100,
      },
      filterOptions: {
        countries: Array.from(availableCountriesSet).sort(),
        carriers: Array.from(availableCarriersSet).sort(),
      },
      thresholds: CUSTOMER_TAG_THRESHOLDS,
    });
  } catch (error: any) {
    console.error('List customers error:', error);
    return res.status(500).json({ success: false, message: error.message || 'Database error' });
  }
});

router.get('/recipients/suggestions', async (req, res) => {
  try {
    const searchRaw = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const limitParam = Math.max(1, Math.min(25, Number(req.query.limit) || 8));

    if (!searchRaw) {
      return res.json({ success: true, data: [] });
    }

    const [shipments, customers] = await Promise.all([
      prisma.shipment.findMany({
        where: {
          is_active: true,
          shipment_type: { not: 'Packing' },
        },
        select: {
          customer_id: true,
          receiver_name: true,
          receiver_phone: true,
          receiver_email: true,
          receiver_address: true,
          receiver_city: true,
          receiver_pincode: true,
          shipment_type: true,
          destination: true,
          booked_date: true,
        },
        orderBy: [{ booked_date: 'desc' }, { created_at: 'desc' }],
      }),
      prisma.customer.findMany({
        orderBy: [{ updated_at: 'desc' }, { created_at: 'desc' }],
      }),
    ]);

    const customerShipmentCount = new Map<string, number>();
    const customerLastDate = new Map<string, Date>();
    for (const s of shipments) {
      if (!s.customer_id) continue;
      customerShipmentCount.set(s.customer_id, (customerShipmentCount.get(s.customer_id) || 0) + 1);
      const prevDate = customerLastDate.get(s.customer_id);
      if (!prevDate || s.booked_date > prevDate) {
        customerLastDate.set(s.customer_id, s.booked_date);
      }
    }

    const recMap = new Map<
      string,
      {
        receiver_name: string;
        receiver_phone: string;
        receiver_email: string;
        receiver_address: string;
        receiver_city: string;
        receiver_pincode: string;
        country: string;
        shipment_count: number;
        last_shipment_date: Date;
      }
    >();

    for (const s of shipments) {
      const recName = (s.receiver_name || '').trim();
      const recPhone = (s.receiver_phone || '').trim();
      const recCity = (s.receiver_city || '').trim();
      if (!recName && !recPhone) continue;

      const normRecPhone = normalizeCustomerMobile(recPhone) || recPhone;
      const recKey = `${recName.toLowerCase()}|${normRecPhone}`;
      const country = extractCountryFromReceiverCity(s.receiver_city, s.shipment_type, s.destination);
      const recEmail = (s.receiver_email || '').trim();
      const recAddress = (s.receiver_address || '').trim();
      const recPincode = (s.receiver_pincode || '').trim();

      const existing = recMap.get(recKey);
      if (existing) {
        existing.shipment_count += 1;
        if (!existing.receiver_email && recEmail) existing.receiver_email = recEmail;
        if (!existing.receiver_address && recAddress) existing.receiver_address = recAddress;
        if (!existing.receiver_pincode && recPincode) existing.receiver_pincode = recPincode;
        if (!existing.receiver_city && recCity) existing.receiver_city = recCity;
        if (s.booked_date > existing.last_shipment_date) {
          existing.last_shipment_date = s.booked_date;
        }
      } else {
        recMap.set(recKey, {
          receiver_name: recName,
          receiver_phone: recPhone,
          receiver_email: recEmail,
          receiver_address: recAddress,
          receiver_city: recCity,
          receiver_pincode: recPincode,
          country,
          shipment_count: 1,
          last_shipment_date: s.booked_date,
        });
      }
    }

    for (const c of customers) {
      const custName = c.name.trim();
      const custPhone = c.mobile.trim();
      if (!custName && !custPhone) continue;

      const normCustPhone = normalizeCustomerMobile(custPhone) || custPhone;
      const custKey = `${custName.toLowerCase()}|${normCustPhone}`;
      const existing = recMap.get(custKey);
      const count = customerShipmentCount.get(c.id) || 0;
      const lastDate = customerLastDate.get(c.id) || c.updated_at || c.created_at;

      if (existing) {
        if (!existing.receiver_email && c.email) existing.receiver_email = c.email.trim();
        if (!existing.receiver_address && c.address) existing.receiver_address = c.address.trim();
        if (!existing.receiver_pincode && c.pincode) existing.receiver_pincode = c.pincode.trim();
        if (!existing.receiver_city && c.city) existing.receiver_city = c.city.trim();
      } else {
        recMap.set(custKey, {
          receiver_name: custName,
          receiver_phone: custPhone,
          receiver_email: (c.email || '').trim(),
          receiver_address: (c.address || '').trim(),
          receiver_city: (c.city || '').trim(),
          receiver_pincode: (c.pincode || '').trim(),
          country: '',
          shipment_count: count,
          last_shipment_date: lastDate,
        });
      }
    }

    const searchLower = searchRaw.toLowerCase();
    const searchMobile = searchRaw ? normalizeCustomerMobile(searchRaw) : '';

    const matched = Array.from(recMap.values())
      .filter((r) => {
        const textMatch =
          r.receiver_name.toLowerCase().includes(searchLower) ||
          r.receiver_phone.toLowerCase().includes(searchLower) ||
          r.receiver_city.toLowerCase().includes(searchLower) ||
          r.receiver_email.toLowerCase().includes(searchLower);
        const normPhone = normalizeCustomerMobile(r.receiver_phone) || r.receiver_phone;
        const phoneMatch = Boolean(searchMobile && normPhone.includes(searchMobile));
        return textMatch || phoneMatch;
      })
      .sort((a, b) => {
        const aNamePrefix = a.receiver_name.toLowerCase().startsWith(searchLower);
        const bNamePrefix = b.receiver_name.toLowerCase().startsWith(searchLower);
        if (aNamePrefix !== bNamePrefix) return aNamePrefix ? -1 : 1;

        const aPhone = normalizeCustomerMobile(a.receiver_phone) || a.receiver_phone;
        const bPhone = normalizeCustomerMobile(b.receiver_phone) || b.receiver_phone;
        const phonePrefixNeedle = searchMobile || searchLower;
        const aPhonePrefix = Boolean(phonePrefixNeedle && aPhone.startsWith(phonePrefixNeedle));
        const bPhonePrefix = Boolean(phonePrefixNeedle && bPhone.startsWith(phonePrefixNeedle));
        if (aPhonePrefix !== bPhonePrefix) return aPhonePrefix ? -1 : 1;

        return (
          b.shipment_count - a.shipment_count ||
          b.last_shipment_date.getTime() - a.last_shipment_date.getTime()
        );
      })
      .slice(0, limitParam);

    return res.json({ success: true, data: matched });
  } catch (error: any) {
    console.error('Recipient suggestions error:', error);
    return res.status(500).json({ success: false, message: error.message || 'Database error' });
  }
});

router.get('/customers/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) {
      return res.status(400).json({ success: false, message: 'Invalid customer ID' });
    }

    const customer = await prisma.customer.findUnique({ where: { id } });
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    const shipments = await prisma.shipment.findMany({
      where: {
        customer_id: id,
        is_active: true,
      },
      orderBy: [{ booked_date: 'desc' }, { created_at: 'desc' }],
    });

    let totalKgs = 0;
    let totalRevenue = 0;
    let totalPaid = 0;
    let totalMisc = 0;
    let totalProfit = 0;

    const destinationMap = new Map<
      string,
      {
        country: string;
        shipment_count: number;
        total_kgs: number;
        total_revenue: number;
        total_profit: number;
        last_shipment_date: Date;
      }
    >();

    const recipientMap = new Map<
      string,
      {
        receiver_name: string;
        receiver_phone: string;
        receiver_email: string;
        receiver_address: string;
        receiver_city: string;
        receiver_pincode: string;
        country: string;
        shipment_count: number;
        total_kgs: number;
        total_revenue: number;
        last_shipment_date: Date;
      }
    >();

    const carrierMap = new Map<
      string,
      {
        service: string;
        shipment_count: number;
        total_kgs: number;
        total_revenue: number;
        total_profit: number;
      }
    >();

    const enrichedShipments = shipments.map((s) => {
      const contrib = resolveReportFinancialContribution(s);
      const weight = contrib.weight;
      const revenue = contrib.revenue;
      const paid = contrib.isZeroedCancelReturn ? 0 : Number(s.paid_amount) || 0;
      const misc = contrib.isZeroedCancelReturn ? 0 : Number((s as any).miscellaneous_charges) || 0;
      const profit = contrib.profit;
      const country = extractCountryFromReceiverCity(s.receiver_city, s.shipment_type, s.destination);

      totalKgs += weight;
      totalRevenue += revenue;
      totalPaid += paid;
      totalMisc += misc;
      totalProfit += profit;

      const destEntry = destinationMap.get(country);
      if (destEntry) {
        destEntry.shipment_count++;
        destEntry.total_kgs += weight;
        destEntry.total_revenue += revenue;
        destEntry.total_profit += profit;
        if (s.booked_date > destEntry.last_shipment_date) {
          destEntry.last_shipment_date = s.booked_date;
        }
      } else {
        destinationMap.set(country, {
          country,
          shipment_count: 1,
          total_kgs: weight,
          total_revenue: revenue,
          total_profit: profit,
          last_shipment_date: s.booked_date,
        });
      }

      const normRecPhone = normalizeCustomerMobile(s.receiver_phone) || (s.receiver_phone || '').trim();
      const recKey = `${(s.receiver_name || '').trim().toLowerCase()}|${normRecPhone}`;
      const recEntry = recipientMap.get(recKey);
      if (recEntry) {
        recEntry.shipment_count++;
        recEntry.total_kgs += weight;
        recEntry.total_revenue += revenue;
        if (!recEntry.receiver_email && s.receiver_email) recEntry.receiver_email = s.receiver_email;
        if (!recEntry.receiver_address && s.receiver_address) recEntry.receiver_address = s.receiver_address;
        if (!recEntry.receiver_pincode && s.receiver_pincode) recEntry.receiver_pincode = s.receiver_pincode;
        if (!recEntry.receiver_city && s.receiver_city) recEntry.receiver_city = s.receiver_city;
        if (s.booked_date > recEntry.last_shipment_date) {
          recEntry.last_shipment_date = s.booked_date;
        }
      } else {
        recipientMap.set(recKey, {
          receiver_name: s.receiver_name || '',
          receiver_phone: s.receiver_phone || '',
          receiver_email: s.receiver_email || '',
          receiver_address: s.receiver_address || '',
          receiver_city: s.receiver_city || '',
          receiver_pincode: s.receiver_pincode || '',
          country,
          shipment_count: 1,
          total_kgs: weight,
          total_revenue: revenue,
          last_shipment_date: s.booked_date,
        });
      }

      const serviceKey = s.service || 'Unknown';
      const carrierEntry = carrierMap.get(serviceKey);
      if (carrierEntry) {
        carrierEntry.shipment_count++;
        carrierEntry.total_kgs += weight;
        carrierEntry.total_revenue += revenue;
        carrierEntry.total_profit += profit;
      } else {
        carrierMap.set(serviceKey, {
          service: serviceKey,
          shipment_count: 1,
          total_kgs: weight,
          total_revenue: revenue,
          total_profit: profit,
        });
      }

      return {
        ...s,
        country,
      };
    });

    const lastShipmentDate = shipments[0]?.booked_date ?? null;
    const firstShipmentDate = shipments.length > 0 ? shipments[shipments.length - 1].booked_date : null;
    const tag = deriveCustomerTag(shipments.length, lastShipmentDate);

    const round2 = (n: number) => Math.round(n * 100) / 100;

    return res.json({
      success: true,
      data: {
        customer,
        tag,
        stats: {
          shipment_count: shipments.length,
          total_kgs: round2(totalKgs),
          total_revenue: round2(totalRevenue),
          total_paid: round2(totalPaid),
          total_misc: round2(totalMisc),
          total_profit: round2(totalProfit),
          avg_order_value: shipments.length > 0 ? round2(totalRevenue / shipments.length) : 0,
          first_shipment_date: firstShipmentDate,
          last_shipment_date: lastShipmentDate,
        },
        destinations: Array.from(destinationMap.values())
          .map((d) => ({
            ...d,
            total_kgs: round2(d.total_kgs),
            total_revenue: round2(d.total_revenue),
            total_profit: round2(d.total_profit),
          }))
          .sort((a, b) => b.shipment_count - a.shipment_count),
        recipients: Array.from(recipientMap.values())
          .map((r) => ({
            ...r,
            total_kgs: round2(r.total_kgs),
            total_revenue: round2(r.total_revenue),
          }))
          .sort((a, b) => b.shipment_count - a.shipment_count),
        carriers: Array.from(carrierMap.values())
          .map((c) => ({
            ...c,
            total_kgs: round2(c.total_kgs),
            total_revenue: round2(c.total_revenue),
            total_profit: round2(c.total_profit),
          }))
          .sort((a, b) => b.shipment_count - a.shipment_count),
        shipments: enrichedShipments,
      },
    });
  } catch (error: any) {
    console.error('Get customer profile error:', error);
    return res.status(500).json({ success: false, message: error.message || 'Database error' });
  }
});

router.patch('/customers/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) {
      return res.status(400).json({ success: false, message: 'Invalid customer ID' });
    }

    const existing = await prisma.customer.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    const { name, mobile, city, email, address, pincode, notes } = req.body || {};
    const updateData: Prisma.CustomerUpdateInput = {};

    if (name !== undefined) {
      const cleanedName = nonEmptyTrimmed(name);
      if (!cleanedName) {
        return res.status(400).json({ success: false, message: 'Customer name cannot be empty' });
      }
      updateData.name = cleanedName.slice(0, 100);
    }

    if (mobile !== undefined) {
      const normalized = normalizeCustomerMobile(typeof mobile === 'string' ? mobile : String(mobile ?? ''));
      if (!normalized) {
        return res.status(400).json({ success: false, message: 'Valid mobile number is required' });
      }
      if (normalized !== existing.mobile) {
        const conflict = await prisma.customer.findUnique({ where: { mobile: normalized } });
        if (conflict && conflict.id !== id) {
          return res.status(409).json({
            success: false,
            message: 'Another customer already exists with this mobile number',
          });
        }
      }
      updateData.mobile = normalized;
    }

    if (city !== undefined) {
      const cleanedCity = nonEmptyTrimmed(city);
      updateData.city = cleanedCity ? cleanedCity.slice(0, 100) : null;
    }
    if (email !== undefined) {
      const cleanedEmail = nonEmptyTrimmed(email);
      updateData.email = cleanedEmail ? cleanedEmail.slice(0, 150) : null;
    }
    if (address !== undefined) {
      const cleanedAddress = nonEmptyTrimmed(address);
      updateData.address = cleanedAddress ? cleanedAddress.slice(0, 255) : null;
    }
    if (pincode !== undefined) {
      const cleanedPincode = nonEmptyTrimmed(pincode);
      updateData.pincode = cleanedPincode ? cleanedPincode.slice(0, 20) : null;
    }
    if (notes !== undefined) {
      const cleanedNotes = nonEmptyTrimmed(notes);
      updateData.notes = cleanedNotes;
    }

    const updated = await prisma.customer.update({
      where: { id },
      data: updateData,
    });

    return res.json({ success: true, data: updated });
  } catch (error: any) {
    console.error('Update customer error:', error);
    return res.status(500).json({ success: false, message: error.message || 'Database error' });
  }
});

router.delete('/customers/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) {
      return res.status(400).json({ success: false, message: 'Invalid customer ID' });
    }

    const existing = await prisma.customer.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    const result = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const unlinked = await tx.shipment.updateMany({
        where: { customer_id: id },
        data: { customer_id: null },
      });
      await tx.customer.delete({ where: { id } });
      return { unlinkedShipmentsCount: unlinked.count };
    });

    return res.json({
      success: true,
      message: 'Customer deleted successfully; historical shipments preserved and unlinked.',
      data: { unlinkedShipmentsCount: result.unlinkedShipmentsCount },
      unlinkedShipmentsCount: result.unlinkedShipmentsCount,
    });
  } catch (error: any) {
    console.error('Delete customer error:', error);
    return res.status(500).json({ success: false, message: error.message || 'Database error' });
  }
});

router.post('/customers/merge', async (req, res) => {
  try {
    const { primaryCustomerId, secondaryCustomerId } = req.body || {};
    if (
      typeof primaryCustomerId !== 'string' ||
      typeof secondaryCustomerId !== 'string' ||
      !UUID_REGEX.test(primaryCustomerId) ||
      !UUID_REGEX.test(secondaryCustomerId)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Valid primaryCustomerId and secondaryCustomerId UUIDs are required.',
      });
    }

    if (primaryCustomerId === secondaryCustomerId) {
      return res.status(400).json({
        success: false,
        message: 'Cannot merge a customer into themselves.',
      });
    }

    const [primary, secondary] = await Promise.all([
      prisma.customer.findUnique({ where: { id: primaryCustomerId } }),
      prisma.customer.findUnique({ where: { id: secondaryCustomerId } }),
    ]);

    if (!primary || !secondary) {
      return res.status(404).json({
        success: false,
        message: 'One or both customer records were not found.',
      });
    }

    const mergedNotes =
      primary.notes && secondary.notes && primary.notes.trim() !== secondary.notes.trim()
        ? `${primary.notes.trim()}\n[Merged from ${secondary.name} (${secondary.mobile})]: ${secondary.notes.trim()}`
        : primary.notes || secondary.notes || null;

    const result = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const reassigned = await tx.shipment.updateMany({
        where: { customer_id: secondaryCustomerId },
        data: { customer_id: primaryCustomerId },
      });

      const updatedPrimary = await tx.customer.update({
        where: { id: primaryCustomerId },
        data: {
          city: primary.city || secondary.city,
          email: primary.email || secondary.email,
          address: primary.address || secondary.address,
          pincode: primary.pincode || secondary.pincode,
          notes: mergedNotes,
        },
      });

      await tx.customer.delete({ where: { id: secondaryCustomerId } });

      return {
        customer: updatedPrimary,
        reassignedShipmentsCount: reassigned.count,
      };
    });

    const mergeMessage = `Merged "${secondary.name}" into "${primary.name}" and reassigned ${result.reassignedShipmentsCount} shipment(s).`;
    return res.json({
      success: true,
      message: mergeMessage,
      data: {
        ...result,
        message: mergeMessage,
      },
    });
  } catch (error: any) {
    console.error('Merge customers error:', error);
    return res.status(500).json({ success: false, message: error.message || 'Database error' });
  }
});

export default router;
