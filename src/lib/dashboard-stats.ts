import { prisma } from '@/lib/db';
import { getBusinessMonthRange, toBusinessDateInput } from '@/lib/datetime';
import { resolveTrackingMilestoneStage } from '@/lib/courier/stage-resolver';
import { isCancelledOrReturnedStatus } from '@/lib/courier/normalization';

export type DashboardStats = {
  createdShipments: number;
  deliveredShipments: number;
  cancelledReturnedCount: number;
  monthlyRevenue: number;
  monthlyProfit: number;
  monthlyWeight: number;
  pendingProfitConfirmations: number;
  recentShipments: unknown[];
  statusCounts: Record<string, number>;
  stageCounts: Record<number, number>;
  monthStartDate: string;
  monthEndDate: string;
  monthLabel: string;
};

const ACTIVE_SHIPMENT_WHERE = { is_active: true };

export async function getDashboardStats(month?: number, year?: number): Promise<DashboardStats> {
  const { gte: monthStart, lt: monthEnd } = getBusinessMonthRange(month, year);
  const monthStartDate = toBusinessDateInput(monthStart);
  const monthEndDate = toBusinessDateInput(new Date(monthEnd.getTime() - 1000));
  const monthLabel = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    month: 'long',
    year: 'numeric',
  }).format(monthStart);

  const monthWhere = {
    ...ACTIVE_SHIPMENT_WHERE,
    booked_date: { gte: monthStart, lt: monthEnd },
  };

  const [
    createdShipments,
    deliveredShipments,
    financials,
    monthShipmentsForProfit,
    pendingProfitConfirmations,
    statusGroups,
    activeShipmentsForStages,
    recentShipments,
  ] = await Promise.all([
    prisma.shipment.count({ where: monthWhere }),
    prisma.shipment.count({
      where: { ...monthWhere, current_status: 'Delivered' },
    }),
    prisma.shipment.aggregate({
      where: monthWhere,
      _sum: { received_amount: true, weight: true },
    }),
    prisma.shipment.findMany({
      where: monthWhere,
      select: { profit: true },
    }),
    prisma.shipment.count({
      where: { ...ACTIVE_SHIPMENT_WHERE, profit_decision: 'pending' },
    }),
    prisma.shipment.groupBy({
      by: ['current_status'],
      where: monthWhere,
      _count: { _all: true },
    }),
    prisma.shipment.findMany({
      where: monthWhere,
      select: {
        id: true,
        current_status: true,
        customer_update: true,
        service: true,
        service_through: true,
        courier: true,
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
    }),
    prisma.shipment.findMany({
      where: ACTIVE_SHIPMENT_WHERE,
      orderBy: { created_at: 'desc' },
      take: 5,
      select: {
        id: true,
        tracking_id: true,
        sender_name: true,
        receiver_name: true,
        receiver_city: true,
        destination: true,
        booked_date: true,
        current_status: true,
      },
    }),
  ]);

  const statusCounts = statusGroups.reduce<Record<string, number>>((acc, curr) => {
    acc[curr.current_status] = curr._count._all;
    return acc;
  }, {});

  let cancelledReturnedCount = 0;
  const stageCounts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const s of activeShipmentsForStages) {
    if (isCancelledOrReturnedStatus(s.current_status)) {
      cancelledReturnedCount += 1;
      continue;
    }
    const stage = resolveTrackingMilestoneStage(s);
    if (stage >= 0 && stage <= 4) {
      stageCounts[stage] = (stageCounts[stage] || 0) + 1;
    }
  }

  const rawWeight = financials._sum.weight ?? 0;
  const monthlyWeight = Math.round(rawWeight * 100) / 100;

  const monthlyProfit = monthShipmentsForProfit.reduce((sum, s) => {
    return sum + (s.profit ?? 0);
  }, 0);

  return {
    createdShipments,
    deliveredShipments,
    cancelledReturnedCount,
    monthlyRevenue: financials._sum.received_amount ?? 0,
    monthlyProfit,
    monthlyWeight,
    pendingProfitConfirmations,
    recentShipments: JSON.parse(JSON.stringify(recentShipments)),
    statusCounts,
    stageCounts,
    monthStartDate,
    monthEndDate,
    monthLabel,
  };
}
