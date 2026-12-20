"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Globe2,
  IndianRupee,
  Package,
  Percent,
  Plane,
  Printer,
  RefreshCw,
  Scale,
  Search,
  TrendingUp,
  Truck,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatCurrency, formatDate } from "@/lib/format";
import { reportsService } from "@/lib/reports-service";
import {
  FinancialMonthDetailData,
  formatIndianFyLabel,
  formatServiceThroughDisplayName,
  formatYearMonthMeta,
  getIndianFyStartYear,
  isValidYearMonth,
} from "@/lib/financial-reports";
import {
  formatKgs,
  ShipmentStatusBadge,
} from "@/components/reports/CustomerShared";
import {
  ChartTooltipCard,
  ChartTooltipPosition,
  computeBarTooltipPosition,
} from "@/components/reports/ChartTooltip";
import { exportFinancialMonthExcel } from "@/lib/excel-export";
import { printMonthEndSummaryPdf } from "@/components/reports/ReportPrintViews";
import { formatYoyDiffSummary, YoyGrowthBadge } from "../yoy-badge";

interface MonthDetailClientProps {
  month: string;
}

type ShipmentSortField = "booked_date" | "weight" | "revenue" | "cost" | "profit";

export function MonthDetailClient({ month }: MonthDetailClientProps) {
  const router = useRouter();
  const validFormat = isValidYearMonth(month);

  const [data, setData] = useState<FinancialMonthDetailData | null>(null);
  const [loading, setLoading] = useState(validFormat);
  const [chartMetric, setChartMetric] = useState<"profit" | "kgs">("profit");
  const dailyChartWrapperRef = useRef<HTMLDivElement | null>(null);
  const [hoveredDaily, setHoveredDaily] = useState<{
    pt: FinancialMonthDetailData["dailySeries"][number];
    position: ChartTooltipPosition;
  } | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedVendor, setSelectedVendor] = useState<string | null>(null);
  const [sortField, setSortField] = useState<ShipmentSortField>("booked_date");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const shipmentsLedgerRef = useRef<HTMLDivElement | null>(null);

  const loadMonthDetail = useCallback(async () => {
    if (!validFormat) return;
    setLoading(true);
    try {
      const res = await reportsService.getFinancialMonthDetail(month);
      setData(res);
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Failed to load month details."
      );
    } finally {
      setLoading(false);
    }
  }, [month, validFormat]);

  useEffect(() => {
    setSelectedVendor(null);
    loadMonthDetail();
  }, [loadMonthDetail]);

  const handleSelectVendor = (vendorLabel: string) => {
    const normalized = formatServiceThroughDisplayName(vendorLabel);
    if (selectedVendor === normalized) {
      setSelectedVendor(null);
      return;
    }
    setSelectedVendor(normalized);
    requestAnimationFrame(() => {
      shipmentsLedgerRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
  };

  const filteredShipments = useMemo(() => {
    const list = data?.shipments || [];
    const q = searchQuery.trim().toLowerCase();

    const vendorFiltered = selectedVendor
      ? list.filter(
          (s) => formatServiceThroughDisplayName(s.service_through) === selectedVendor
        )
      : list;

    const filtered = q
      ? vendorFiltered.filter((s) => {
          const vendorDisplay = s.service_through
            ? formatServiceThroughDisplayName(s.service_through).toLowerCase()
            : "";
          return (
            s.tracking_id.toLowerCase().includes(q) ||
            (s.official_tracking_id &&
              s.official_tracking_id.toLowerCase().includes(q)) ||
            s.sender_name.toLowerCase().includes(q) ||
            s.receiver_name.toLowerCase().includes(q) ||
            s.receiver_city.toLowerCase().includes(q) ||
            s.country.toLowerCase().includes(q) ||
            s.service.toLowerCase().includes(q) ||
            (s.service_through && s.service_through.toLowerCase().includes(q)) ||
            vendorDisplay.includes(q) ||
            s.current_status.toLowerCase().includes(q)
          );
        })
      : vendorFiltered;

    const dir = sortOrder === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      switch (sortField) {
        case "weight":
          return (a.weight - b.weight) * dir;
        case "revenue":
          return (a.revenue - b.revenue) * dir;
        case "cost":
          return (a.cost - b.cost) * dir;
        case "profit":
          return (a.profit - b.profit) * dir;
        case "booked_date":
        default:
          return (
            (new Date(a.booked_date).getTime() -
              new Date(b.booked_date).getTime()) *
            dir
          );
      }
    });
  }, [data, searchQuery, selectedVendor, sortField, sortOrder]);

  const toggleSort = (field: ShipmentSortField) => {
    if (sortField === field) {
      setSortOrder((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortField(field);
      setSortOrder("desc");
    }
  };

  if (!validFormat) {
    return (
      <div className="bg-white rounded-3xl p-10 border border-gray-100 shadow-sm text-center max-w-lg mx-auto space-y-4">
        <AlertCircle className="w-10 h-10 text-red-500 mx-auto" />
        <h2 className="text-xl font-bold text-gray-900">Invalid Month Format</h2>
        <p className="text-sm text-gray-500">
          Expected a valid <code className="font-mono">YYYY-MM</code> month in the URL (for example,{" "}
          <code className="font-mono">2026-12</code>).
        </p>
        <Link href="/admin/dashboard/reports/financials">
          <Button className="bg-orange-500 hover:bg-orange-600 text-white rounded-xl mt-2">
            Back to Financials
          </Button>
        </Link>
      </div>
    );
  }

  const meta = formatYearMonthMeta(month);

  if (loading && !data) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-9 w-56 bg-gray-200 rounded-xl" />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[...Array(7)].map((_, i) => (
            <div
              key={i}
              className="bg-white rounded-3xl p-5 border border-gray-100 h-24"
            />
          ))}
        </div>
        <div className="bg-white rounded-3xl p-6 border border-gray-100 h-56" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white rounded-3xl p-6 border border-gray-100 h-64" />
          <div className="bg-white rounded-3xl p-6 border border-gray-100 h-64" />
        </div>
      </div>
    );
  }

  const metrics = data?.metrics ?? {
    shipments: 0,
    totalKgs: 0,
    revenue: 0,
    cost: 0,
    profit: 0,
    marginPct: 0,
    profitPerKg: null,
    pendingProfitCount: 0,
  };
  const yoy = data?.yoy ?? {
    hasPriorYear: false,
    priorYearLabel: null,
    prevYearShipments: null,
    shipmentsDiff: null,
    shipmentsGrowthPct: null,
    prevYearKgs: null,
    kgsDiff: null,
    kgsGrowthPct: null,
    prevYearRevenue: null,
    revenueDiff: null,
    revenueGrowthPct: null,
    prevYearProfit: null,
    profitDiff: null,
    profitGrowthPct: null,
  };

  const dailySeries = data?.dailySeries || [];
  const maxDailyValue = Math.max(
    1,
    ...dailySeries.map((d) =>
      chartMetric === "profit" ? Math.abs(d.profit) : d.totalKgs
    )
  );

  const kpiCards = [
    {
      label: "Shipments",
      value: String(metrics.shipments),
      icon: Package,
      color: "text-blue-600 bg-blue-50",
    },
    {
      label: "Total KGS",
      value: formatKgs(metrics.totalKgs),
      icon: Scale,
      color: "text-orange-600 bg-orange-50",
    },
    {
      label: "Revenue",
      value: formatCurrency(metrics.revenue),
      icon: IndianRupee,
      color: "text-indigo-600 bg-indigo-50",
    },
    {
      label: "Cost",
      value: formatCurrency(metrics.cost),
      icon: IndianRupee,
      color: "text-slate-600 bg-slate-100",
    },
    {
      label: "Profit",
      value: formatCurrency(metrics.profit),
      icon: TrendingUp,
      color:
        metrics.profit < 0
          ? "text-red-600 bg-red-50"
          : "text-emerald-600 bg-emerald-50",
    },
    {
      label: "Margin %",
      value: `${metrics.marginPct}%`,
      icon: Percent,
      color: "text-teal-600 bg-teal-50",
    },
    {
      label: "Profit per kg",
      value:
        metrics.profitPerKg !== null
          ? `${formatCurrency(metrics.profitPerKg)}/kg`
          : "—",
      icon: Scale,
      color: "text-purple-600 bg-purple-50",
    },
  ];

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Top Navigation & Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <Link
            href="/admin/dashboard/reports/financials"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-500 hover:text-orange-600 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Month Cards
          </Link>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold text-gray-900">
              {data?.label || meta.label}
            </h1>
            <span className="text-xs font-mono px-2.5 py-1 rounded-full bg-white border border-gray-200 text-gray-600">
              {month} (IST)
            </span>
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-orange-50 border border-orange-200 text-orange-700">
              {formatIndianFyLabel(getIndianFyStartYear(meta.year, meta.monthNumber))}
            </span>
          </div>
        </div>

        {/* Prev / Next Month & Refresh */}
        <div className="flex flex-wrap items-center gap-2">
          {data?.prevMonth ? (
            <Link href={`/admin/dashboard/reports/financials/${data.prevMonth}`}>
              <Button variant="outline" size="sm" className="bg-white rounded-xl">
                <ChevronLeft className="w-4 h-4 mr-1" />
                {formatYearMonthMeta(data.prevMonth).shortLabel}
              </Button>
            </Link>
          ) : null}

          {data?.nextMonth ? (
            <Link href={`/admin/dashboard/reports/financials/${data.nextMonth}`}>
              <Button variant="outline" size="sm" className="bg-white rounded-xl">
                {formatYearMonthMeta(data.nextMonth).shortLabel}
                <ChevronRight className="w-4 h-4 ml-1" />
              </Button>
            </Link>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled
              className="bg-white rounded-xl opacity-45"
            >
              Next Month
              <ChevronRight className="w-4 h-4 ml-1" />
            </Button>
          )}

          {data && (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  exportFinancialMonthExcel(data);
                  toast.success(`Exported ${data.label} to Excel.`);
                }}
                className="bg-white rounded-xl"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 mr-1.5 text-emerald-600" />
                Export Excel
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => printMonthEndSummaryPdf(data)}
                className="bg-white rounded-xl"
              >
                <Printer className="w-3.5 h-3.5 mr-1.5 text-orange-500" />
                Month-End PDF
              </Button>
            </>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={loadMonthDetail}
            disabled={loading}
            className="bg-white rounded-xl"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </Button>
        </div>
      </div>

      {/* Pending Profit Warning */}
      {metrics.pendingProfitCount > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-xs sm:text-sm text-amber-900">
          <div className="flex items-center gap-2 font-medium">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              <strong>{metrics.pendingProfitCount}</strong> cancelled/returned{" "}
              {metrics.pendingProfitCount === 1 ? "shipment" : "shipments"} in{" "}
              {data?.shortLabel || meta.shortLabel} awaiting profit confirmation.
            </span>
          </div>
          <Link
            href="/admin/dashboard/shipments"
            className="font-semibold text-amber-800 hover:text-amber-950 underline underline-offset-2 shrink-0"
          >
            Review shipments →
          </Link>
        </div>
      )}

      {/* 7 KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
        {kpiCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <p className="text-xs font-medium text-gray-500 truncate">
                  {card.label}
                </p>
                <p className="text-xl font-bold text-gray-900 mt-1 tabular-nums">
                  {card.value}
                </p>
              </div>
              <div
                className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${card.color}`}
              >
                <Icon className="w-5 h-5" />
              </div>
            </div>
          );
        })}
      </div>

      {/* YoY Comparison Block */}
      <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-gray-900">
              Year-over-Year Comparison
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Comparing {data?.label || meta.label} against{" "}
              {yoy.priorYearLabel || `same month in ${meta.year - 1}`}
            </p>
          </div>
          {!yoy.hasPriorYear && (
            <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-600 border border-gray-200">
              No data for last year
            </span>
          )}
        </div>

        {!yoy.hasPriorYear ? (
          <div className="rounded-2xl bg-gray-50 border border-gray-100 p-4 text-sm text-gray-500">
            No data for last year ({meta.year - 1}-{String(meta.monthNumber).padStart(2, "0")}). YoY percentage deltas will appear automatically once prior-year baseline data exists.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-2xl bg-gray-50/70 border border-gray-100 p-4 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-gray-500">
                  Shipments YoY
                </span>
                <YoyGrowthBadge
                  hasPriorYear={yoy.hasPriorYear}
                  growthPct={yoy.shipmentsGrowthPct}
                  priorLabel={yoy.priorYearLabel}
                />
              </div>
              <p className="text-xs text-gray-600">
                {formatYoyDiffSummary(yoy, "shipments", (v) => String(v))}
              </p>
            </div>

            <div className="rounded-2xl bg-gray-50/70 border border-gray-100 p-4 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-gray-500">KGS YoY</span>
                <YoyGrowthBadge
                  hasPriorYear={yoy.hasPriorYear}
                  growthPct={yoy.kgsGrowthPct}
                  priorLabel={yoy.priorYearLabel}
                />
              </div>
              <p className="text-xs text-gray-600">
                {formatYoyDiffSummary(yoy, "kgs", (v) => formatKgs(v))}
              </p>
            </div>

            <div className="rounded-2xl bg-gray-50/70 border border-gray-100 p-4 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-gray-500">
                  Revenue YoY
                </span>
                <YoyGrowthBadge
                  hasPriorYear={yoy.hasPriorYear}
                  growthPct={yoy.revenueGrowthPct}
                  priorLabel={yoy.priorYearLabel}
                />
              </div>
              <p className="text-xs text-gray-600">
                {formatYoyDiffSummary(yoy, "revenue", (v) => formatCurrency(v))}
              </p>
            </div>

            <div className="rounded-2xl bg-gray-50/70 border border-gray-100 p-4 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-gray-500">
                  Profit YoY
                </span>
                <YoyGrowthBadge
                  hasPriorYear={yoy.hasPriorYear}
                  growthPct={yoy.profitGrowthPct}
                  priorLabel={yoy.priorYearLabel}
                />
              </div>
              <p className="text-xs text-gray-600">
                {formatYoyDiffSummary(yoy, "profit", (v) => formatCurrency(v))}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Daily Profit / KGS Chart */}
      <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-gray-900">
              Daily {chartMetric === "profit" ? "Profit" : "Weight (KGS)"} Breakdown
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Booked dates across {data?.label || meta.label} (IST)
            </p>
          </div>
          <div className="inline-flex rounded-xl bg-gray-100 p-1">
            <button
              type="button"
              onClick={() => setChartMetric("profit")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                chartMetric === "profit"
                  ? "bg-orange-500 text-white shadow-xs"
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              Profit (₹)
            </button>
            <button
              type="button"
              onClick={() => setChartMetric("kgs")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                chartMetric === "kgs"
                  ? "bg-orange-500 text-white shadow-xs"
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              Weight (KGS)
            </button>
          </div>
        </div>

        <div
          ref={dailyChartWrapperRef}
          onMouseLeave={() => setHoveredDaily(null)}
          className="relative pt-2"
        >
          <div
            onScroll={() => setHoveredDaily(null)}
            className="overflow-x-auto pb-1"
          >
            <div className="min-w-[620px]">
              <div className="h-48 flex items-end gap-1.5 border-b border-gray-100 pb-1">
                {dailySeries.map((pt) => {
                  const rawVal = chartMetric === "profit" ? pt.profit : pt.totalKgs;
                  const hasActivity = pt.shipments > 0;
                  const pct = hasActivity
                    ? Math.max(8, Math.round((Math.abs(rawVal) / maxDailyValue) * 100))
                    : 0;
                  const isNeg = chartMetric === "profit" && rawVal < 0;
                  const isHovered = hoveredDaily?.pt.date === pt.date;

                  const handleActivate = (el: HTMLElement) => {
                    const position = computeBarTooltipPosition(
                      dailyChartWrapperRef.current,
                      el,
                      pct,
                      hasActivity
                    );
                    if (position) {
                      setHoveredDaily({ pt, position });
                    }
                  };

                  return (
                    <div
                      key={pt.date}
                      tabIndex={hasActivity ? 0 : -1}
                      onMouseEnter={(e) => handleActivate(e.currentTarget)}
                      onFocus={(e) => handleActivate(e.currentTarget)}
                      onBlur={() => setHoveredDaily(null)}
                      className={`relative flex-1 h-full flex flex-col items-center justify-end rounded-t-lg transition-colors outline-none ${
                        hasActivity ? "cursor-pointer" : "cursor-default"
                      } ${isHovered ? "bg-orange-50/75" : ""}`}
                    >
                      {hasActivity ? (
                        <div
                          className={`w-full rounded-t-md transition-all ${
                            isNeg
                              ? isHovered
                                ? "bg-red-500 ring-2 ring-red-200"
                                : "bg-red-400"
                              : chartMetric === "profit"
                                ? isHovered
                                  ? "bg-emerald-600 ring-2 ring-emerald-200"
                                  : "bg-emerald-500"
                                : isHovered
                                  ? "bg-orange-500 ring-2 ring-orange-200"
                                  : "bg-orange-400"
                          }`}
                          style={{ height: `${pct}%` }}
                        />
                      ) : (
                        <div
                          className={`w-full h-1 rounded-t transition-colors ${
                            isHovered ? "bg-orange-300" : "bg-gray-100"
                          }`}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="flex items-center gap-1.5 pt-2">
                {dailySeries.map((pt) => {
                  const isHovered = hoveredDaily?.pt.date === pt.date;
                  return (
                    <div
                      key={`${pt.date}-lbl`}
                      className={`flex-1 text-center text-[10px] tabular-nums transition-colors ${
                        isHovered
                          ? "font-bold text-orange-600"
                          : pt.shipments > 0
                            ? "font-bold text-gray-700"
                            : "text-gray-400"
                      }`}
                    >
                      {pt.day}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {hoveredDaily && (
            <ChartTooltipCard
              position={hoveredDaily.position}
              title={formatDate(hoveredDaily.pt.date)}
              badgeText={`${hoveredDaily.pt.shipments} ${
                hoveredDaily.pt.shipments === 1 ? "shipment" : "shipments"
              }`}
              primaryLabel={chartMetric === "profit" ? "Profit" : "Weight"}
              primaryValue={
                chartMetric === "profit"
                  ? formatCurrency(hoveredDaily.pt.profit)
                  : formatKgs(hoveredDaily.pt.totalKgs)
              }
              primaryTone={
                chartMetric === "profit"
                  ? hoveredDaily.pt.profit < 0
                    ? "red"
                    : "emerald"
                  : "orange"
              }
              secondaryLabel={chartMetric === "kgs" ? "Profit" : undefined}
              secondaryValue={
                chartMetric === "kgs"
                  ? formatCurrency(hoveredDaily.pt.profit)
                  : undefined
              }
              secondaryTone={
                hoveredDaily.pt.profit < 0 ? "red" : "emerald"
              }
              metaLine={
                chartMetric === "profit"
                  ? `Rev: ${formatCurrency(hoveredDaily.pt.revenue)} · ${formatKgs(
                      hoveredDaily.pt.totalKgs
                    )}`
                  : `Rev: ${formatCurrency(hoveredDaily.pt.revenue)}`
              }
            />
          )}
        </div>
      </div>

      {/* Breakdowns Grid (Carrier & Shipment Type) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* By Carrier / Service */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-gray-900">
              By Carrier / Service
            </h2>
            <span className="text-xs text-gray-500">
              {data?.byCarrier.length || 0} services
            </span>
          </div>

          {!data?.byCarrier.length ? (
            <p className="text-sm text-gray-400 py-4">No carrier data for this month.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-gray-100 text-[11px] font-bold uppercase tracking-wider text-gray-400">
                    <th className="py-2 pr-3">Service</th>
                    <th className="py-2 px-2 text-right">Shipments</th>
                    <th className="py-2 px-2 text-right">KGS</th>
                    <th className="py-2 px-2 text-right">Revenue</th>
                    <th className="py-2 px-2 text-right">Profit</th>
                    <th className="py-2 pl-2 text-right">Margin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {data.byCarrier.map((row) => (
                    <tr key={row.service}>
                      <td className="py-2.5 pr-3 font-bold text-gray-900">
                        {row.service}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums text-gray-700">
                        {row.shipments}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums text-gray-700">
                        {formatKgs(row.totalKgs)}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums text-gray-900 font-medium">
                        {formatCurrency(row.revenue)}
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right tabular-nums font-semibold ${
                          row.profit < 0 ? "text-red-600" : "text-emerald-600"
                        }`}
                      >
                        {formatCurrency(row.profit)}
                      </td>
                      <td className="py-2.5 pl-2 text-right tabular-nums text-gray-600">
                        {row.marginPct}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Domestic vs International */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
          <h2 className="text-base font-bold text-gray-900">
            Domestic vs International
          </h2>

          {!data?.byShipmentType.length ? (
            <p className="text-sm text-gray-400 py-4">No shipments recorded this month.</p>
          ) : (
            <div className="space-y-4">
              {data.byShipmentType.map((row) => {
                const isIntl = row.shipmentType.toLowerCase() === "international";
                const Icon = isIntl ? Plane : Truck;
                return (
                  <div
                    key={row.shipmentType}
                    className="rounded-2xl border border-gray-100 bg-gray-50/60 p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <div
                          className={`w-8 h-8 rounded-xl flex items-center justify-center ${
                            isIntl
                              ? "bg-orange-100 text-orange-600"
                              : "bg-blue-100 text-blue-600"
                          }`}
                        >
                          <Icon className="w-4 h-4" />
                        </div>
                        <div>
                          <p className="text-sm font-bold text-gray-900">
                            {row.shipmentType}
                          </p>
                          <p className="text-[11px] text-gray-500">
                            {row.shipments} shipments ({row.shipmentSharePct}%) ·{" "}
                            {formatKgs(row.totalKgs)}
                          </p>
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-bold text-emerald-700 tabular-nums">
                          {formatCurrency(row.profit)}
                        </p>
                        <p className="text-[11px] text-gray-500 tabular-nums">
                          Rev: {formatCurrency(row.revenue)} ({row.revenueSharePct}%)
                        </p>
                      </div>
                    </div>
                    <div className="h-2 rounded-full bg-white border border-gray-100 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          isIntl ? "bg-orange-500" : "bg-blue-500"
                        }`}
                        style={{
                          width: `${Math.max(4, Math.min(100, row.revenueSharePct))}%`,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* By Service Through (Vendor) Breakdown */}
      <div className="bg-white rounded-3xl p-5 sm:p-6 border border-gray-100 shadow-xs space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-gray-900">
              By Service Through
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Vendor-wise shipment volume, cost, profit, and yield · Click a vendor to filter shipments
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {selectedVendor && (
              <button
                type="button"
                onClick={() => setSelectedVendor(null)}
                className="text-xs font-semibold text-orange-600 hover:text-orange-700 underline underline-offset-2 cursor-pointer whitespace-nowrap"
              >
                Clear filter
              </button>
            )}
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-orange-50 text-orange-700 border border-orange-200/70 whitespace-nowrap shrink-0">
              {data?.byServiceThrough?.length || 0}{" "}
              {data?.byServiceThrough?.length === 1 ? "vendor" : "vendors"}
            </span>
          </div>
        </div>

        {!data?.byServiceThrough?.length ? (
          <p className="text-sm text-gray-400 py-4">
            No service through vendor data for this month.
          </p>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-gray-100 text-[11px] font-bold uppercase tracking-wider text-gray-400">
                    <th className="py-2.5 pr-3">Vendor</th>
                    <th className="py-2.5 px-2 text-right">Shipments</th>
                    <th className="py-2.5 px-2 text-right">KGS</th>
                    <th className="py-2.5 px-2 text-right">Revenue</th>
                    <th className="py-2.5 px-2 text-right">Cost</th>
                    <th className="py-2.5 px-2 text-right">Profit</th>
                    <th className="py-2.5 px-2 text-right">Margin</th>
                    <th className="py-2.5 pl-2 text-right">Profit/kg</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {data.byServiceThrough.map((row) => {
                    const displayVendor = formatServiceThroughDisplayName(row.vendor);
                    const isSelected = selectedVendor === displayVendor;
                    return (
                      <tr
                        key={row.vendor}
                        role="button"
                        tabIndex={0}
                        aria-pressed={isSelected}
                        onClick={() => handleSelectVendor(displayVendor)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            handleSelectVendor(displayVendor);
                          }
                        }}
                        className={`cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500/70 ${
                          isSelected
                            ? "bg-orange-50/90"
                            : "hover:bg-orange-50/45"
                        }`}
                      >
                        <td className="py-2.5 pr-3 font-bold text-gray-900">
                          <span
                            className={`inline-flex items-center gap-1.5 ${
                              displayVendor === "Unspecified"
                                ? "text-gray-500 italic font-semibold"
                                : isSelected
                                ? "text-orange-700"
                                : "hover:text-orange-600"
                            }`}
                          >
                            {displayVendor}
                            {isSelected && (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-orange-500 text-white">
                                Active
                              </span>
                            )}
                          </span>
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-gray-700">
                          {row.shipments}
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-gray-700">
                          {formatKgs(row.totalKgs)}
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-gray-900 font-medium">
                          {formatCurrency(row.revenue)}
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-gray-600">
                          {formatCurrency(row.cost)}
                        </td>
                        <td
                          className={`py-2.5 px-2 text-right tabular-nums font-semibold ${
                            row.profit < 0 ? "text-red-600" : "text-emerald-600"
                          }`}
                        >
                          {formatCurrency(row.profit)}
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-gray-600">
                          {row.marginPct}%
                        </td>
                        <td className="py-2.5 pl-2 text-right tabular-nums text-orange-700 font-medium">
                          {row.profitPerKg !== null
                            ? `${formatCurrency(row.profitPerKg)}/kg`
                            : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Cards */}
            <div className="md:hidden space-y-3">
              {data.byServiceThrough.map((row) => {
                const displayVendor = formatServiceThroughDisplayName(row.vendor);
                const isSelected = selectedVendor === displayVendor;
                return (
                  <button
                    key={row.vendor}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => handleSelectVendor(displayVendor)}
                    className={`w-full text-left rounded-2xl border p-3.5 space-y-2.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500/70 ${
                      isSelected
                        ? "border-orange-400 bg-orange-50/75 ring-1 ring-orange-400/50"
                        : "border-orange-100/80 bg-orange-50/20 hover:bg-orange-50/45"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div
                          className={`text-sm font-bold break-words flex flex-wrap items-center gap-1.5 ${
                            displayVendor === "Unspecified"
                              ? "text-gray-500 italic"
                              : isSelected
                              ? "text-orange-700"
                              : "text-gray-900"
                          }`}
                        >
                          <span>{displayVendor}</span>
                          {isSelected && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-orange-500 text-white">
                              Active
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-gray-500 mt-0.5 tabular-nums">
                          {row.shipments}{" "}
                          {row.shipments === 1 ? "shipment" : "shipments"} ·{" "}
                          {formatKgs(row.totalKgs)}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div
                          className={`text-sm font-bold tabular-nums ${
                            row.profit < 0 ? "text-red-600" : "text-emerald-600"
                          }`}
                        >
                          {formatCurrency(row.profit)}
                        </div>
                        <div className="text-[11px] font-medium text-gray-500 tabular-nums">
                          {row.marginPct}% margin
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-2 border-t border-orange-100/70 text-xs">
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                          Revenue
                        </div>
                        <div className="font-semibold text-gray-900 tabular-nums mt-0.5">
                          {formatCurrency(row.revenue)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                          Cost
                        </div>
                        <div className="font-medium text-gray-700 tabular-nums mt-0.5">
                          {formatCurrency(row.cost)}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                          Profit/kg
                        </div>
                        <div className="font-semibold text-orange-700 tabular-nums mt-0.5">
                          {row.profitPerKg !== null
                            ? `${formatCurrency(row.profitPerKg)}/kg`
                            : "—"}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Top Customers & Top Destinations Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Top 5 Customers by Profit */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <Users className="w-5 h-5 text-orange-500" />
              Top 5 Customers by Profit
            </h2>
          </div>

          {!data?.topCustomers.length ? (
            <p className="text-sm text-gray-400 py-4">
              No customer profit records for this month.
            </p>
          ) : (
            <div className="divide-y divide-gray-100">
              {data.topCustomers.map((c, idx) => (
                <div
                  key={`${c.customerId || c.mobile || c.name}-${idx}`}
                  className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-6 h-6 rounded-full bg-orange-50 text-orange-600 text-xs font-bold flex items-center justify-center shrink-0">
                      {idx + 1}
                    </span>
                    <div className="min-w-0">
                      {c.customerId ? (
                        <Link
                          href={`/admin/dashboard/reports/customers/${c.customerId}`}
                          className="text-sm font-semibold text-gray-900 hover:text-orange-600 truncate block"
                        >
                          {c.name}
                        </Link>
                      ) : (
                        <p className="text-sm font-semibold text-gray-900 truncate">
                          {c.name}
                        </p>
                      )}
                      <p className="text-xs text-gray-500 truncate">
                        {c.mobile} · {c.shipments}{" "}
                        {c.shipments === 1 ? "shipment" : "shipments"} ·{" "}
                        {formatKgs(c.totalKgs)}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p
                      className={`text-sm font-bold tabular-nums ${
                        c.profit < 0 ? "text-red-600" : "text-emerald-600"
                      }`}
                    >
                      {formatCurrency(c.profit)}
                    </p>
                    <p className="text-[11px] text-gray-500 tabular-nums">
                      Rev: {formatCurrency(c.revenue)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Top Destinations */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <Globe2 className="w-5 h-5 text-orange-500" />
              Top Destinations
            </h2>
            <span className="text-xs text-gray-500">
              {data?.byCountry.length || 0} countries
            </span>
          </div>

          {!data?.byCountry.length ? (
            <p className="text-sm text-gray-400 py-4">
              No destination data for this month.
            </p>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2">
                {data.byCountry.map((country) => (
                  <div
                    key={country.country}
                    className="px-3 py-1.5 rounded-xl bg-orange-50/70 border border-orange-200/80 text-xs"
                  >
                    <span className="font-bold text-gray-900">{country.country}</span>{" "}
                    <span className="text-orange-700 font-semibold">
                      ({country.shipments})
                    </span>{" "}
                    <span className="text-gray-500">· {formatKgs(country.totalKgs)}</span>
                  </div>
                ))}
              </div>

              {data.topDestinations.length > 0 && (
                <div className="divide-y divide-gray-100 max-h-48 overflow-y-auto pr-1">
                  {data.topDestinations.slice(0, 8).map((dest, idx) => (
                    <div
                      key={`${dest.city}-${dest.country}-${idx}`}
                      className="py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-gray-900">{dest.city}</span>
                        <span className="text-gray-400 ml-1.5">({dest.country})</span>
                      </div>
                      <div className="text-right shrink-0 tabular-nums text-gray-600">
                        <strong className="text-gray-900">{dest.shipments}</strong> ·{" "}
                        {formatKgs(dest.totalKgs)} ·{" "}
                        <span className="font-semibold text-emerald-700">
                          {formatCurrency(dest.profit)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Month Shipments Table (Searchable & Sortable) */}
      <div
        ref={shipmentsLedgerRef}
        className="bg-white rounded-3xl border border-gray-100 shadow-sm overflow-hidden scroll-mt-6"
      >
        <div className="px-6 py-5 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-gray-900">
              {data?.shortLabel || meta.shortLabel} Shipments
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Showing {filteredShipments.length} of {data?.shipments.length || 0} shipments · Click any row to open shipment details
            </p>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search tracking, sender, destination..."
              className="w-full h-10 pl-9 pr-8 rounded-xl border border-gray-200 text-sm text-gray-900 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {selectedVendor && (
          <div className="px-6 py-2.5 bg-orange-50/70 border-b border-orange-100 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs">
              <span className="text-gray-600 font-medium">Filtered by:</span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-orange-200 text-orange-800 font-semibold shadow-2xs">
                Service Through: {selectedVendor}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSelectedVendor(null)}
              className="inline-flex items-center gap-1 text-xs font-semibold text-orange-700 hover:text-orange-800 px-2.5 py-1 rounded-lg hover:bg-orange-100/70 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              Clear
            </button>
          </div>
        )}

        <div className="max-h-[580px] overflow-auto">
          <table className="w-full text-left border-collapse min-w-[1000px]">
            <thead className="sticky top-0 z-10 bg-gray-50/95 backdrop-blur-xs border-b border-gray-100">
              <tr className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
                <th className="py-3.5 px-5">
                  <button
                    type="button"
                    onClick={() => toggleSort("booked_date")}
                    className="inline-flex items-center gap-1 hover:text-orange-600 cursor-pointer"
                  >
                    Date
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3.5 px-4">Tracking ID</th>
                <th className="py-3.5 px-4">Sender → Destination</th>
                <th className="py-3.5 px-4">Carrier</th>
                <th className="py-3.5 px-4 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort("weight")}
                    className="inline-flex items-center gap-1 hover:text-orange-600 cursor-pointer ml-auto"
                  >
                    KGS
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3.5 px-4 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort("revenue")}
                    className="inline-flex items-center gap-1 hover:text-orange-600 cursor-pointer ml-auto"
                  >
                    Revenue
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3.5 px-4 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort("cost")}
                    className="inline-flex items-center gap-1 hover:text-orange-600 cursor-pointer ml-auto"
                  >
                    Cost
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3.5 px-4 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort("profit")}
                    className="inline-flex items-center gap-1 hover:text-orange-600 cursor-pointer ml-auto"
                  >
                    Profit
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3.5 px-5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-sm">
              {filteredShipments.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 px-6 text-center text-gray-400">
                    No shipments match your criteria in {data?.shortLabel || meta.shortLabel}.
                  </td>
                </tr>
              ) : (
                filteredShipments.map((s) => (
                  <tr
                    key={s.id}
                    onClick={() => router.push(`/admin/dashboard/shipments/${s.id}`)}
                    className="hover:bg-orange-50/45 transition-colors cursor-pointer group"
                  >
                    <td className="py-3.5 px-5 text-xs text-gray-600 whitespace-nowrap">
                      {formatDate(s.booked_date)}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <div className="font-mono font-semibold text-gray-900 group-hover:text-orange-600 transition-colors">
                        {s.tracking_id}
                      </div>
                      {s.official_tracking_id && (
                        <div className="text-[11px] font-mono text-gray-400">
                          {s.official_tracking_id}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs">
                      <div className="font-semibold text-gray-900">
                        {s.sender_name}
                      </div>
                      <div className="text-gray-500">
                        {s.receiver_city !== "—" ? s.receiver_city : s.destination} ·{" "}
                        <span className="font-medium text-gray-700">{s.country}</span>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span className="text-xs font-semibold uppercase text-gray-800">
                        {s.service}
                      </span>
                      <span className="block text-[11px] text-gray-400">
                        {s.shipment_type}
                        {s.service_through
                          ? ` · via ${formatServiceThroughDisplayName(s.service_through)}`
                          : ""}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right text-gray-700 tabular-nums whitespace-nowrap">
                      {formatKgs(s.weight)}
                    </td>
                    <td className="py-3.5 px-4 text-right font-medium text-gray-900 tabular-nums whitespace-nowrap">
                      {formatCurrency(s.revenue)}
                    </td>
                    <td className="py-3.5 px-4 text-right text-gray-600 tabular-nums whitespace-nowrap">
                      {formatCurrency(s.cost)}
                    </td>
                    <td
                      className={`py-3.5 px-4 text-right font-semibold tabular-nums whitespace-nowrap ${
                        s.profit < 0 ? "text-red-600" : "text-emerald-600"
                      }`}
                    >
                      {formatCurrency(s.profit)}
                      {s.profit_decision === "pending" && (
                        <span className="block text-[10px] font-medium text-amber-600">
                          Pending review
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-5">
                      <ShipmentStatusBadge status={s.current_status} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
