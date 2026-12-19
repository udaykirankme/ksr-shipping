import Link from "next/link";
import { AlertCircle, Package, Scale, TrendingUp } from "lucide-react";
import { CircularKpi } from "@/components/dashboard/circular-kpi";
import { ShipmentOverview } from "@/components/dashboard/shipment-overview";
import { RecentShipments } from "@/components/dashboard/recent-shipments";
import { QuickActions } from "@/components/dashboard/quick-actions";
import { getDashboardStats } from "@/lib/dashboard-stats";

export const metadata = {
  title: "Dashboard | KSR Shipping Services Admin",
};

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  let stats;
  try {
    stats = await getDashboardStats();
  } catch {
    stats = {
      createdShipments: 0,
      deliveredShipments: 0,
      cancelledReturnedCount: 0,
      monthlyRevenue: 0,
      monthlyProfit: 0,
      monthlyWeight: 0,
      pendingProfitConfirmations: 0,
      recentShipments: [],
      statusCounts: {},
      stageCounts: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 },
      monthStartDate: "",
      monthEndDate: "",
      monthLabel: "",
    };
  }

  const formatRupee = (val: number) => {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(val);
  };

  const formatWeight = (val: number) => {
    const formatted = new Intl.NumberFormat('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(val);
    return `${formatted} kg`;
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-3 gap-6">
        <CircularKpi 
          title="Profit This Month" 
          value={formatRupee(stats.monthlyProfit || 0)} 
          subtitle="Total profit booked"
          icon={TrendingUp} 
          progress={100}
          colorClass="text-emerald-500"
        />
        <CircularKpi 
          title="Shipments Created" 
          value={stats.createdShipments?.toString() || "0"} 
          subtitle="New shipments this month"
          icon={Package} 
          progress={100}
          colorClass="text-blue-500"
          href="/admin/dashboard/shipments"
          actionText="View Shipments"
        />
        <CircularKpi 
          title="Weight This Month" 
          value={formatWeight(stats.monthlyWeight || 0)} 
          subtitle="Total weight shipped this month"
          icon={Scale} 
          progress={100}
          colorClass="text-orange-500"
        />
      </div>

      <div className="w-full">
        <ShipmentOverview
          stageCounts={stats.stageCounts}
          statusCounts={stats.statusCounts}
          cancelledReturnedCount={stats.cancelledReturnedCount}
          monthStartDate={stats.monthStartDate}
          monthEndDate={stats.monthEndDate}
          monthLabel={stats.monthLabel}
        />
      </div>

      {stats.pendingProfitConfirmations > 0 && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs sm:text-sm text-amber-900">
          <div className="flex items-center gap-2 font-medium">
            <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" />
            <span>
              {stats.pendingProfitConfirmations} cancelled/returned{' '}
              {stats.pendingProfitConfirmations === 1 ? 'shipment' : 'shipments'} awaiting profit confirmation
            </span>
          </div>
          <Link
            href="/admin/dashboard/shipments"
            className="shrink-0 font-semibold text-amber-800 hover:text-amber-950 underline underline-offset-2"
          >
            Review shipments
          </Link>
        </div>
      )}

      <QuickActions />

      <RecentShipments initialData={stats.recentShipments} />
    </div>
  );
}
