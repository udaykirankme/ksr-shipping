import { Router } from 'express';
import { Prisma, Shipment } from '@prisma/client';
import { prisma } from '@/lib/db';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { getDashboardStats } from '@/lib/dashboard-stats';
import { getShipmentsList } from '@/lib/shipments-query';
import { parseBusinessDateTime, parseCalendarDate, toBusinessDateInput, toBusinessTimeInput } from '@/lib/datetime';
import { stripPhoneSeparators, validateMobileNumber } from '@/lib/phone';
import { pushService } from '../push-service';
import { revalidatePath } from 'next/cache';
import { isDelhiveryService } from '@/lib/courier/aggregation';
import { isCancelledOrReturnedStatus } from '@/lib/courier/normalization';
import { DYNAMIC_EDD_KEYS, extractFirstValidCalendarDate } from '@/lib/courier/date-extraction';
import {
  detectTrackingMoreCarrier,
  getTrackingMode,
  getTrackingMoreCode,
  normalizeServiceSlug,
} from '@/lib/courier/registry';
import {
  registerAndSyncTrackingMore,
  syncShipmentWithTrackingMore,
} from '@/server/services/trackingmore-sync';
import {
  TRACKING_ALERT_SETTING_KEYS,
  evaluateTrackingAlert,
  parseTrackingAlertThresholds,
} from '@/lib/courier/tracking-alerts';

function safeRevalidateShipments() {
  try {
    revalidatePath('/admin/dashboard/shipments');
    revalidatePath('/admin/dashboard');
    revalidatePath('/track');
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

    if (!trackingNumber) {
      return res.status(400).json({ success: false, message: 'Tracking number is required' });
    }

    const detected = await detectTrackingMoreCarrier(trackingNumber);
    const dbServices = await prisma.service.findMany({
      where: { is_enabled: true },
      select: { name: true, slug: true },
    });

    const dbByNormalized = new Map<string, { name: string; slug: string }>();
    for (const svc of dbServices) {
      dbByNormalized.set(normalizeServiceSlug(svc.slug), svc);
      dbByNormalized.set(normalizeServiceSlug(svc.name), svc);
    }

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
    const alerts = candidateShipments
      .map((s) => evaluateTrackingAlert(s, thresholds, nowMs))
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => b.ageMs - a.ageMs);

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

    if (status) {
      if (status === 'Non-delivered') {
        where.current_status = { not: 'Delivered' };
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

      delete data.medium;
      delete data.type;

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

    let shipment;
    let attempts = 0;
    const maxAttempts = 3;

    while (attempts < maxAttempts) {
      try {
        const tracking_id = await generateTrackingId();
        
        const createShipmentOp = prisma.shipment.create({
          data: {
            ...data,
            tracking_id,
            history: {
              create: {
                status: 'Shipment Created',
                location: data.origin || null,
                occurred_at: data.booked_date,
                updated_by: (req as any).user.id,
                note: source_quote_id ? `Created from Quote ${source_quote_id}` : 'Shipment created'
              }
            }
          }
        });

        if (source_quote_id) {
          const updateQuoteOp = prisma.quotationRequest.update({
            where: { id: source_quote_id },
            data: {
              status: 'Closed',
              history: {
                create: {
                  status: 'Closed',
                  occurred_at: new Date(),
                  updated_by: (req as any).user.id,
                  note: `Closed due to Shipment Creation`
                }
              }
            }
          });

          const [createdShipment, _updatedQuote] = await prisma.$transaction([createShipmentOp, updateQuoteOp]);
          shipment = createdShipment;
        } else {
          shipment = await createShipmentOp;
        }

        if (medium && shipment?.id) {
          await prisma.$executeRawUnsafe(
            'UPDATE "shipments" SET "medium" = $1 WHERE "id" = $2::uuid',
            medium,
            shipment.id
          );
          (shipment as any).medium = medium;
        }
        
        break; // Success
      } catch (e: any) {
        if (e.code === 'P2002' && e.meta?.target?.includes('tracking_id')) {
          attempts++;
          if (attempts >= maxAttempts) throw new Error('Failed to generate unique tracking ID after 3 attempts');
        } else {
          throw e;
        }
      }
    }

    // Process pending webhooks if any
    if (shipment && shipment.official_tracking_id) {
      try {
        const pendingEvents = await prisma.pendingWebhookEvent.findMany({
          where: { official_tracking_id: shipment.official_tracking_id },
          orderBy: { created_at: 'asc' }
        });

        if (pendingEvents.length > 0) {
          const { processWebhookEventCore } = await import('./webhooks');
          for (const pending of pendingEvents) {
            try {
              const payload = pending.payload as any;
              
              let eventStatus, eventLocation, eventTimeStr, eventCustomerUpdate, estimatedDeliveryStr;
              
              if (pending.provider === 'delhiveryb2c') {
                const statusObj = payload.Shipment?.Status || {};
                eventStatus = statusObj.Status;
                eventLocation = statusObj.StatusLocation;
                eventTimeStr = statusObj.StatusDateTime || payload.Shipment?.PickUpDate;
                eventCustomerUpdate = statusObj.Instructions;
                estimatedDeliveryStr = payload.Shipment?.ExpectedDeliveryDate;
              } else if (pending.provider === 'delhiveryb2b') {
                eventStatus = payload.status;
                eventLocation = payload.location;
                eventTimeStr = payload.timestamp ? (typeof payload.timestamp === 'number' ? new Date(payload.timestamp).toISOString() : payload.timestamp) : null;
                eventCustomerUpdate = payload.shipment_remark;
                const dynamicDate = extractFirstValidCalendarDate(payload, DYNAMIC_EDD_KEYS);
                estimatedDeliveryStr = dynamicDate ? dynamicDate.toISOString() : undefined;
              }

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
                
                // Only delete if successful or considered a duplicate (HTTP 2xx)
                if (result.status >= 200 && result.status < 300) {
                  await prisma.pendingWebhookEvent.delete({ where: { id: pending.id } });
                }
              }
            } catch (e) {
              console.error(`[Pending Webhook] Failed to process pending event ${pending.id}:`, e);
              // Do NOT delete pending event on failure.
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
      getTrackingMode(shipment.service) === 'trackingmore'
    ) {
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
    }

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

    const effectiveStatus = (updateData.current_status || current.current_status || '') as string;
    const paid = Number(updateData.paid_amount ?? current.paid_amount) || 0;
    const received = Number(updateData.received_amount ?? current.received_amount) || 0;
    const misc = Number(updateData.miscellaneous_charges ?? (current as any).miscellaneous_charges) || 0;
    if (updateData.miscellaneous_charges !== undefined || (current as any).miscellaneous_charges !== undefined) {
      updateData.miscellaneous_charges = misc;
    }

    const normalProfit = Math.round((received - paid - misc) * 100) / 100;
    if (isCancelledOrReturnedStatus(effectiveStatus)) {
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

    const medium = updateData.medium;
    delete updateData.medium;

    const shipment = await prisma.shipment.update({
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

    if (medium !== undefined) {
      await prisma.$executeRawUnsafe(
        'UPDATE "shipments" SET "medium" = $1 WHERE "id" = $2::uuid',
        medium,
        req.params.id
      );
      (shipment as any).medium = medium;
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

    if (
      trackingIdentifierChanged &&
      shipment.official_tracking_id &&
      getTrackingMode(shipment.service) === 'trackingmore'
    ) {
      const syncResult = await registerAndSyncTrackingMore(shipment.id);
      if (syncResult) {
        const refreshed = await prisma.shipment.findUnique({
          where: { id: shipment.id },
          include: { history: { orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }] } },
        });
        if (refreshed) {
          return res.json({ success: true, data: refreshed });
        }
      }
    }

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
    const [unreadCount, unreadQuotes, unreadContacts] = await Promise.all([
      prisma.notification.count({ where: { read_at: null } }),
      prisma.quotationRequest.count({ where: { opened_at: null } }),
      prisma.contactSubmission.count({ where: { opened_at: null } })
    ]);
    res.json({ success: true, data: { unreadCount, unreadQuotes, unreadContacts } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Database error' });
  }
});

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

export default router;
