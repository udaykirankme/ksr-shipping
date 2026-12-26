import { prisma } from '@/lib/db';
import type { Prisma } from '@prisma/client';
import { isCancelledOrReturnedStatus } from '@/lib/courier/normalization';
import { resolveTrackingMilestoneStage } from '@/lib/courier/stage-resolver';
import { parseBusinessDateTime } from '@/lib/datetime';

export const RETURNED_CANCELLED_FILTER_VALUE = 'Returned/Cancelled';

export function isReturnedCancelledFilter(status?: string | null): boolean {
  if (!status) return false;
  const s = status.trim().toLowerCase();
  return s === 'returned/cancelled' || s === 'cancelled/returned';
}

export const CANCELLED_RETURNED_STATUS_OR: Prisma.ShipmentWhereInput[] = [
  { current_status: { contains: 'cancel', mode: 'insensitive' } },
  { current_status: { contains: 'canceled', mode: 'insensitive' } },
  { current_status: { contains: 'return', mode: 'insensitive' } },
  { current_status: { startsWith: 'rto', mode: 'insensitive' } },
];

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseIstFilterBoundary(value: string, edge: 'start' | 'end'): Date | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    if (DATE_ONLY_PATTERN.test(trimmed)) {
      if (edge === 'start') {
        const start = parseBusinessDateTime(`${trimmed}T00:00:00`);
        return Number.isNaN(start.getTime()) ? null : start;
      }
      const endSec = parseBusinessDateTime(`${trimmed}T23:59:59`);
      return Number.isNaN(endSec.getTime()) ? null : new Date(endSec.getTime() + 999);
    }
    const parsed = parseBusinessDateTime(trimmed);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  } catch {
    return null;
  }
}

export const SHIPMENT_LIST_SELECT = {
  id: true,
  tracking_id: true,
  official_tracking_id: true,
  sender_name: true,
  sender_city: true,
  receiver_name: true,
  receiver_city: true,
  service: true,
  courier: true,
  current_status: true,
  booked_date: true,
  profit: true,
  profit_decision: true,
  is_active: true,
  created_at: true,
} satisfies Prisma.ShipmentSelect;

export type ShipmentListFilters = {
  search?: string;
  status?: string;
  stage?: number | string;
  courier?: string;
  startDate?: string;
  endDate?: string;
  isActive?: boolean;
  olderThan31Days?: boolean;
  page?: number;
  limit?: number;
};

function resolveRequestedStage(filters: ShipmentListFilters): number | undefined {
  const rawStage =
    filters.stage !== undefined && filters.stage !== ''
      ? typeof filters.stage === 'string'
        ? parseInt(filters.stage, 10)
        : filters.stage
      : filters.status?.startsWith('stage:')
        ? parseInt(filters.status.replace('stage:', ''), 10)
        : undefined;

  if (rawStage !== undefined && !isNaN(rawStage) && rawStage >= 0 && rawStage <= 4) {
    return rawStage;
  }
  return undefined;
}

function buildBaseShipmentListWhere(filters: ShipmentListFilters): Prisma.ShipmentWhereInput {
  const where: Prisma.ShipmentWhereInput = {
    is_active: filters.isActive ?? true,
  };

  if (filters.courier) {
    where.courier = filters.courier;
  }

  if (filters.startDate || filters.endDate) {
    const startBound = filters.startDate ? parseIstFilterBoundary(filters.startDate, 'start') : null;
    const endBound = filters.endDate ? parseIstFilterBoundary(filters.endDate, 'end') : null;
    if (startBound || endBound) {
      where.booked_date = {
        ...(startBound ? { gte: startBound } : {}),
        ...(endBound ? { lte: endBound } : {}),
      };
    }
  } else if (filters.olderThan31Days) {
    const thirtyOneDaysAgo = new Date();
    thirtyOneDaysAgo.setDate(thirtyOneDaysAgo.getDate() - 31);
    where.booked_date = {
      lt: thirtyOneDaysAgo,
    };
  }

  if (filters.search?.trim()) {
    const search = filters.search.trim();
    where.OR = [
      { tracking_id: { contains: search, mode: 'insensitive' } },
      { official_tracking_id: { contains: search, mode: 'insensitive' } },
      { sender_name: { contains: search, mode: 'insensitive' } },
      { receiver_name: { contains: search, mode: 'insensitive' } },
      { sender_phone: { contains: search, mode: 'insensitive' } },
      { receiver_phone: { contains: search, mode: 'insensitive' } },
      { service: { contains: search, mode: 'insensitive' } },
    ];
  }

  return where;
}

export async function getShipmentsList(filters: ShipmentListFilters = {}) {
  const page = filters.page ?? 1;
  const limit = filters.limit ?? 10;
  const skip = (page - 1) * limit;
  const where = buildBaseShipmentListWhere(filters);
  const requestedStage = resolveRequestedStage(filters);
  const isNonDelivered = requestedStage === undefined && filters.status === 'Non-delivered';

  // Stage and Non-delivered filters evaluate the exact same milestone stage logic
  // used on the public tracking page (/track), rather than a static current_status map.
  if (requestedStage !== undefined || isNonDelivered) {
    const candidates = await prisma.shipment.findMany({
      where,
      select: {
        ...SHIPMENT_LIST_SELECT,
        customer_update: true,
        service_through: true,
        shipment_type: true,
        history: {
          orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }],
          select: {
            status: true,
            note: true,
            location: true,
            occurred_at: true,
            updated_by: true,
          },
        },
      },
      orderBy: [{ booked_date: 'desc' }, { created_at: 'desc' }],
    });

    const matched = candidates.filter((shipment) => {
      if (isCancelledOrReturnedStatus(shipment.current_status)) {
        return false;
      }
      const stage = resolveTrackingMilestoneStage(shipment);
      return requestedStage !== undefined ? stage === requestedStage : stage < 4;
    });

    const total = matched.length;
    const paged = matched.slice(skip, skip + limit).map((item) => {
      const {
        customer_update: _omitCustomerUpdate,
        service_through: _omitServiceThrough,
        shipment_type: _omitShipmentType,
        history: _omitHistory,
        ...listItem
      } = item;
      return listItem;
    });

    return {
      shipments: JSON.parse(JSON.stringify(paged)),
      total,
      page,
      limit,
    };
  }

  if (isReturnedCancelledFilter(filters.status)) {
    const existingAnd = Array.isArray(where.AND)
      ? where.AND
      : where.AND
        ? [where.AND]
        : [];
    where.AND = [...existingAnd, { OR: CANCELLED_RETURNED_STATUS_OR }];
  } else if (filters.status) {
    where.current_status = filters.status;
  }

  const [shipments, total] = await Promise.all([
    prisma.shipment.findMany({
      where,
      select: SHIPMENT_LIST_SELECT,
      orderBy: [{ booked_date: 'desc' }, { created_at: 'desc' }],
      skip,
      take: limit,
    }),
    prisma.shipment.count({ where }),
  ]);

  return {
    shipments: JSON.parse(JSON.stringify(shipments)),
    total,
    page,
    limit,
  };
}
