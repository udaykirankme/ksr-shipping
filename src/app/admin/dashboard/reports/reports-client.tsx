"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { AlertCircle, BarChart3, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { reportsService, ReportFilters } from "@/lib/reports-service";
import { DateFilter } from "@/components/dashboard/date-filter";
import { KpiCards } from "@/components/reports/kpi-cards";
import {
  PeriodComparisonCard,
  QuickAlertsPanel,
  TopListsAndSplitSection,
  TwelveMonthTrendSection,
} from "@/components/reports/OverviewInsights";
import { ReportsOverviewData } from "@/lib/financial-reports";

export function ReportsClient() {
  const [data, setData] = useState<any>(null);
  const [overview, setOverview] = useState<ReportsOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  
  const [dateFilter, setDateFilter] = useState("this-month");
  
  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const filters: ReportFilters = { dateFilter };
      const [analyticsData, overviewData] = await Promise.all([
        reportsService.getAnalytics(filters),
        reportsService.getReportsOverview(dateFilter).catch(() => null),
      ]);

      if (analyticsData && overviewData) {
        const merged = {
          ...analyticsData,
          shipments: {
            ...(analyticsData as any).shipments,
            total: overviewData.periodMetrics.shipments,
            revenue: overviewData.periodMetrics.revenue,
            profit: overviewData.periodMetrics.profit,
            pendingProfitConfirmations: Math.max(
              (analyticsData as any).shipments?.pendingProfitConfirmations ?? 0,
              overviewData.periodMetrics.pendingProfitCount
            ),
          },
        };
        setData(merged);
      } else {
        setData(analyticsData);
      }
      setOverview(overviewData);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, [dateFilter]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <BarChart3 className="w-6 h-6 text-orange-500" />
            Reports & Analytics
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Analyze business performance, shipment trends, and conversion rates
          </p>
        </div>
        <div className="flex items-center gap-3 w-full sm:w-auto">
          <DateFilter value={dateFilter} onChange={setDateFilter} />
          <Button variant="outline" onClick={fetchData} disabled={loading} className="shrink-0 bg-white">
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {/* KPI Cards */}
      <KpiCards data={data} loading={loading} />

      {(data?.shipments?.pendingProfitConfirmations ?? 0) > 0 && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs sm:text-sm text-amber-900">
          <div className="flex items-center gap-2 font-medium">
            <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" />
            <span>
              {data.shipments.pendingProfitConfirmations} cancelled/returned{' '}
              {data.shipments.pendingProfitConfirmations === 1 ? 'shipment' : 'shipments'} awaiting profit confirmation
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

      {/* Extended IST Overview Sections */}
      {loading && !overview ? (
        <div className="space-y-6 animate-pulse">
          <div className="bg-white rounded-3xl p-6 border border-gray-100 h-56" />
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white rounded-3xl p-6 border border-gray-100 h-60" />
            <div className="bg-white rounded-3xl p-6 border border-gray-100 h-60" />
          </div>
        </div>
      ) : overview ? (
        <div className="space-y-6">
          <PeriodComparisonCard comparison={overview.periodComparison} />
          <TwelveMonthTrendSection trend12Months={overview.trend12Months} />
          <TopListsAndSplitSection data={overview} />
          <QuickAlertsPanel alerts={overview.alerts} />
        </div>
      ) : null}
    </div>
  );
}
