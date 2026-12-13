"use client";

import React, { useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Globe2,
  Info,
  Scale,
  TrendingUp,
  Users,
} from "lucide-react";
import { formatCurrency } from "@/lib/format";
import { ReportsOverviewData } from "@/lib/financial-reports";
import { formatKgs } from "@/components/reports/CustomerShared";
import {
  ChartTooltipCard,
  ChartTooltipPosition,
  computeBarTooltipPosition,
} from "@/components/reports/ChartTooltip";

function DeltaBadge({
  growthPct,
  hasBaseline,
  baselineLabel,
  emptyText = "No data",
}: {
  growthPct: number | null | undefined;
  hasBaseline: boolean;
  baselineLabel?: string;
  emptyText?: string;
}) {
  if (!hasBaseline) {
    return (
      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-gray-100 text-gray-500 border border-gray-200 whitespace-nowrap">
        {emptyText}
      </span>
    );
  }
  if (growthPct === null || growthPct === undefined) {
    return (
      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-gray-100 text-gray-600 border border-gray-200 whitespace-nowrap">
        {baselineLabel ? `vs ${baselineLabel}: N/A` : "N/A"}
      </span>
    );
  }
  const positive = growthPct >= 0;
  return (
    <span
      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap ${
        positive
          ? "bg-emerald-50 text-emerald-700 border-emerald-200"
          : "bg-red-50 text-red-700 border-red-200"
      }`}
    >
      <span>{positive ? "▲" : "▼"}</span>
      <span>
        {positive ? "+" : ""}
        {growthPct}%
      </span>
    </span>
  );
}

export function PeriodComparisonCard({
  comparison,
}: {
  comparison: ReportsOverviewData["periodComparison"];
}) {
  const { thisMonth, lastMonth, sameMonthLastYear, vsLastMonth, vsLastYear } =
    comparison;

  const rows = [
    {
      label: "Shipments",
      curr: String(thisMonth.metrics.shipments),
      prevM: String(lastMonth.metrics.shipments),
      prevY: sameMonthLastYear.hasData
        ? String(sameMonthLastYear.metrics.shipments)
        : "No data for last year",
      momPct: vsLastMonth.shipmentsGrowthPct,
      hasLastMonth: lastMonth.metrics.shipments > 0,
      yoyPct: vsLastYear.shipmentsGrowthPct,
    },
    {
      label: "Total KGS",
      curr: formatKgs(thisMonth.metrics.totalKgs),
      prevM: formatKgs(lastMonth.metrics.totalKgs),
      prevY: sameMonthLastYear.hasData
        ? formatKgs(sameMonthLastYear.metrics.totalKgs)
        : "No data for last year",
      momPct: vsLastMonth.kgsGrowthPct,
      hasLastMonth: lastMonth.metrics.shipments > 0,
      yoyPct: vsLastYear.kgsGrowthPct,
    },
    {
      label: "Revenue",
      curr: formatCurrency(thisMonth.metrics.revenue),
      prevM: formatCurrency(lastMonth.metrics.revenue),
      prevY: sameMonthLastYear.hasData
        ? formatCurrency(sameMonthLastYear.metrics.revenue)
        : "No data for last year",
      momPct: vsLastMonth.revenueGrowthPct,
      hasLastMonth: lastMonth.metrics.shipments > 0,
      yoyPct: vsLastYear.revenueGrowthPct,
    },
    {
      label: "Net Profit",
      curr: formatCurrency(thisMonth.metrics.profit),
      prevM: formatCurrency(lastMonth.metrics.profit),
      prevY: sameMonthLastYear.hasData
        ? formatCurrency(sameMonthLastYear.metrics.profit)
        : "No data for last year",
      momPct: vsLastMonth.profitGrowthPct,
      hasLastMonth: lastMonth.metrics.shipments > 0,
      yoyPct: vsLastYear.profitGrowthPct,
      emphasize: true,
    },
  ];

  return (
    <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
            <Calendar className="w-5 h-5 text-orange-500" />
            IST Period Comparisons
          </h2>
          <p className="text-xs text-gray-500 mt-0.5">
            {thisMonth.windowLabel} vs. {lastMonth.windowLabel} vs.{" "}
            {sameMonthLastYear.windowLabel} (Asia/Kolkata)
          </p>
        </div>
        <Link
          href={`/admin/dashboard/reports/financials/${thisMonth.month}`}
          className="text-xs font-semibold text-orange-600 hover:text-orange-700 inline-flex items-center gap-1"
        >
          {thisMonth.shortLabel} Financials
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-sm min-w-[680px]">
          <thead>
            <tr className="border-b border-gray-100 text-[11px] font-bold uppercase tracking-wider text-gray-400">
              <th className="py-2.5 pr-4">Metric</th>
              <th className="py-2.5 px-3 text-right">
                <span className="block">This Month</span>
                <span className="block text-[10px] font-medium normal-case tracking-normal text-gray-500">
                  {thisMonth.windowLabel}
                </span>
              </th>
              <th className="py-2.5 px-3 text-right">
                <span className="block">Last Month</span>
                <span className="block text-[10px] font-medium normal-case tracking-normal text-gray-500">
                  {lastMonth.windowLabel}
                </span>
              </th>
              <th className="py-2.5 px-3 text-right">vs Last Month</th>
              <th className="py-2.5 px-3 text-right">
                <span className="block">Last Year</span>
                <span className="block text-[10px] font-medium normal-case tracking-normal text-gray-500">
                  {sameMonthLastYear.windowLabel}
                </span>
              </th>
              <th className="py-2.5 pl-3 text-right">vs Last Year</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((r) => (
              <tr key={r.label}>
                <td className="py-3 pr-4 font-semibold text-gray-800">
                  {r.label}
                </td>
                <td
                  className={`py-3 px-3 text-right font-bold tabular-nums ${
                    r.emphasize ? "text-emerald-700" : "text-gray-900"
                  }`}
                >
                  {r.curr}
                </td>
                <td className="py-3 px-3 text-right text-gray-600 tabular-nums">
                  {r.prevM}
                </td>
                <td className="py-3 px-3 text-right">
                  <DeltaBadge
                    hasBaseline={r.hasLastMonth}
                    growthPct={r.momPct}
                    emptyText="No prior month"
                  />
                </td>
                <td className="py-3 px-3 text-right text-xs text-gray-500 tabular-nums">
                  {r.prevY}
                </td>
                <td className="py-3 pl-3 text-right">
                  <DeltaBadge
                    hasBaseline={sameMonthLastYear.hasData && vsLastYear.hasPriorYear}
                    growthPct={r.yoyPct}
                    emptyText="No data for last year"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function TwelveMonthTrendSection({
  trend12Months,
}: {
  trend12Months: ReportsOverviewData["trend12Months"];
}) {
  const profitChartWrapperRef = useRef<HTMLDivElement | null>(null);
  const kgsChartWrapperRef = useRef<HTMLDivElement | null>(null);
  const [hoveredProfit, setHoveredProfit] = useState<{
    pt: ReportsOverviewData["trend12Months"][number];
    position: ChartTooltipPosition;
  } | null>(null);
  const [hoveredKgs, setHoveredKgs] = useState<{
    pt: ReportsOverviewData["trend12Months"][number];
    position: ChartTooltipPosition;
  } | null>(null);

  const maxProfit = Math.max(
    1,
    ...trend12Months.map((p) => Math.abs(p.profit))
  );
  const maxKgs = Math.max(1, ...trend12Months.map((p) => p.totalKgs));

  const total12MProfit = trend12Months.reduce((sum, p) => sum + p.profit, 0);
  const total12MKgs = trend12Months.reduce((sum, p) => sum + p.totalKgs, 0);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* 12-Month Profit Trend */}
      <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <TrendingUp className="w-5 h-5 text-emerald-600" />
              12-Month Profit Trend (IST)
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Rolling 12 calendar months based on booked_date
            </p>
          </div>
          <span className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-full tabular-nums">
            {formatCurrency(total12MProfit)}
          </span>
        </div>

        <div
          ref={profitChartWrapperRef}
          onMouseLeave={() => setHoveredProfit(null)}
          className="relative"
        >
          <div className="h-48 flex items-end gap-1.5 sm:gap-2 border-b border-gray-100 pb-1 pt-2">
            {trend12Months.map((pt) => {
              const hasActivity = pt.shipments > 0;
              const pct = hasActivity
                ? Math.max(8, Math.round((Math.abs(pt.profit) / maxProfit) * 100))
                : 0;
              const isNeg = pt.profit < 0;
              const isHovered = hoveredProfit?.pt.month === pt.month;

              const handleActivate = (el: HTMLElement) => {
                const position = computeBarTooltipPosition(
                  profitChartWrapperRef.current,
                  el,
                  pct,
                  hasActivity
                );
                if (position) {
                  setHoveredProfit({ pt, position });
                }
              };

              return (
                <Link
                  key={pt.month}
                  href={`/admin/dashboard/reports/financials/${pt.month}`}
                  onMouseEnter={(e) => handleActivate(e.currentTarget)}
                  onFocus={(e) => handleActivate(e.currentTarget)}
                  onBlur={() => setHoveredProfit(null)}
                  className={`relative flex-1 h-full flex flex-col items-center justify-end rounded-t-lg transition-colors outline-none ${
                    isHovered ? "bg-emerald-50/60" : ""
                  }`}
                >
                  {hasActivity ? (
                    <div
                      className={`w-full rounded-t-lg transition-all ${
                        isNeg
                          ? isHovered
                            ? "bg-red-500 ring-2 ring-red-200"
                            : "bg-red-400"
                          : isHovered
                            ? "bg-emerald-600 ring-2 ring-emerald-200"
                            : "bg-emerald-500"
                      }`}
                      style={{ height: `${pct}%` }}
                    />
                  ) : (
                    <div
                      className={`w-full h-1 rounded-t transition-colors ${
                        isHovered ? "bg-emerald-300" : "bg-gray-100"
                      }`}
                    />
                  )}
                </Link>
              );
            })}
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 pt-2">
            {trend12Months.map((pt) => {
              const isHovered = hoveredProfit?.pt.month === pt.month;
              return (
                <div
                  key={`${pt.month}-p-lbl`}
                  className={`flex-1 text-center text-[10px] truncate transition-colors ${
                    isHovered
                      ? "font-bold text-emerald-600"
                      : pt.shipments > 0
                        ? "font-semibold text-gray-700"
                        : "text-gray-400"
                  }`}
                >
                  {pt.shortLabel.split(" ")[0]}
                </div>
              );
            })}
          </div>

          {hoveredProfit && (
            <ChartTooltipCard
              position={hoveredProfit.position}
              title={hoveredProfit.pt.label}
              badgeText={`${hoveredProfit.pt.shipments} ${
                hoveredProfit.pt.shipments === 1 ? "shipment" : "shipments"
              }`}
              primaryLabel="Profit"
              primaryValue={formatCurrency(hoveredProfit.pt.profit)}
              primaryTone={hoveredProfit.pt.profit < 0 ? "red" : "emerald"}
              secondaryLabel="Weight"
              secondaryValue={formatKgs(hoveredProfit.pt.totalKgs)}
              secondaryTone="gray"
              metaLine={`Rev: ${formatCurrency(
                hoveredProfit.pt.revenue
              )} · Cost: ${formatCurrency(hoveredProfit.pt.cost)}`}
            />
          )}
        </div>
      </div>

      {/* 12-Month KGS Trend */}
      <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <Scale className="w-5 h-5 text-orange-500" />
              12-Month Weight (KGS) Trend
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Total parcel weight shipped per IST month
            </p>
          </div>
          <span className="text-xs font-bold text-orange-700 bg-orange-50 border border-orange-200 px-3 py-1 rounded-full tabular-nums">
            {formatKgs(total12MKgs)}
          </span>
        </div>

        <div
          ref={kgsChartWrapperRef}
          onMouseLeave={() => setHoveredKgs(null)}
          className="relative"
        >
          <div className="h-48 flex items-end gap-1.5 sm:gap-2 border-b border-gray-100 pb-1 pt-2">
            {trend12Months.map((pt) => {
              const hasActivity = pt.shipments > 0 && pt.totalKgs > 0;
              const pct = hasActivity
                ? Math.max(8, Math.round((pt.totalKgs / maxKgs) * 100))
                : 0;
              const isHovered = hoveredKgs?.pt.month === pt.month;

              const handleActivate = (el: HTMLElement) => {
                const position = computeBarTooltipPosition(
                  kgsChartWrapperRef.current,
                  el,
                  pct,
                  hasActivity
                );
                if (position) {
                  setHoveredKgs({ pt, position });
                }
              };

              return (
                <Link
                  key={`${pt.month}-kgs`}
                  href={`/admin/dashboard/reports/financials/${pt.month}`}
                  onMouseEnter={(e) => handleActivate(e.currentTarget)}
                  onFocus={(e) => handleActivate(e.currentTarget)}
                  onBlur={() => setHoveredKgs(null)}
                  className={`relative flex-1 h-full flex flex-col items-center justify-end rounded-t-lg transition-colors outline-none ${
                    isHovered ? "bg-orange-50/70" : ""
                  }`}
                >
                  {hasActivity ? (
                    <div
                      className={`w-full rounded-t-lg transition-all ${
                        isHovered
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
                </Link>
              );
            })}
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 pt-2">
            {trend12Months.map((pt) => {
              const isHovered = hoveredKgs?.pt.month === pt.month;
              return (
                <div
                  key={`${pt.month}-k-lbl`}
                  className={`flex-1 text-center text-[10px] truncate transition-colors ${
                    isHovered
                      ? "font-bold text-orange-600"
                      : pt.shipments > 0
                        ? "font-semibold text-gray-700"
                        : "text-gray-400"
                  }`}
                >
                  {pt.shortLabel.split(" ")[0]}
                </div>
              );
            })}
          </div>

          {hoveredKgs && (
            <ChartTooltipCard
              position={hoveredKgs.position}
              title={hoveredKgs.pt.label}
              badgeText={`${hoveredKgs.pt.shipments} ${
                hoveredKgs.pt.shipments === 1 ? "shipment" : "shipments"
              }`}
              primaryLabel="Weight"
              primaryValue={formatKgs(hoveredKgs.pt.totalKgs)}
              primaryTone="orange"
              secondaryLabel="Profit"
              secondaryValue={formatCurrency(hoveredKgs.pt.profit)}
              secondaryTone={hoveredKgs.pt.profit < 0 ? "red" : "emerald"}
              metaLine={`Revenue: ${formatCurrency(hoveredKgs.pt.revenue)}`}
            />
          )}
        </div>
      </div>
    </div>
  );
}

export function TopListsAndSplitSection({
  data,
}: {
  data: ReportsOverviewData;
}) {
  const { topCustomers, topCountries, topCities, customerSplit } = data;
  const totalSplitCustomers = Math.max(1, customerSplit.totalActiveCustomers);
  const newPct =
    customerSplit.totalActiveCustomers > 0
      ? Math.round((customerSplit.newCustomers / totalSplitCustomers) * 100)
      : 0;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {/* Top 5 Customers */}
      <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
            <Users className="w-5 h-5 text-orange-500" />
            Top 5 Customers
          </h3>
          <Link
            href="/admin/dashboard/reports/customers"
            className="text-xs font-semibold text-orange-600 hover:text-orange-700"
          >
            All →
          </Link>
        </div>

        {topCustomers.length === 0 ? (
          <p className="text-sm text-gray-400 py-6">
            No customer activity in selected period.
          </p>
        ) : (
          <div className="divide-y divide-gray-100">
            {topCustomers.map((c, idx) => (
              <div
                key={`${c.customerId || c.mobile || c.name}-${idx}`}
                className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2.5 min-w-0">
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
                    <p className="text-[11px] text-gray-500 truncate">
                      {c.shipments} {c.shipments === 1 ? "shipment" : "shipments"} ·{" "}
                      {formatKgs(c.totalKgs)}
                    </p>
                  </div>
                </div>
                <span
                  className={`text-xs font-bold tabular-nums shrink-0 ${
                    c.profit < 0 ? "text-red-600" : "text-emerald-600"
                  }`}
                >
                  {formatCurrency(c.profit)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Top 5 Destinations */}
      <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
            <Globe2 className="w-5 h-5 text-orange-500" />
            Top 5 Destinations
          </h3>
          <Link
            href="/admin/dashboard/reports/carriers"
            className="text-xs font-semibold text-orange-600 hover:text-orange-700"
          >
            All →
          </Link>
        </div>

        {topCountries.length === 0 ? (
          <p className="text-sm text-gray-400 py-6">
            No destination activity in selected period.
          </p>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {topCountries.map((country) => (
                <span
                  key={country.country}
                  className="px-2.5 py-1 rounded-xl bg-orange-50/80 border border-orange-200/80 text-xs font-semibold text-gray-800"
                >
                  {country.country}{" "}
                  <span className="text-orange-600">({country.shipments})</span>
                </span>
              ))}
            </div>
            <div className="divide-y divide-gray-100 pt-1">
              {topCities.map((city, idx) => (
                <div
                  key={`${city.city}-${city.country}-${idx}`}
                  className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 truncate">
                    <span className="font-semibold text-gray-900">{city.city}</span>
                    <span className="text-gray-400 ml-1">({city.country})</span>
                  </div>
                  <span className="text-gray-600 tabular-nums shrink-0">
                    <strong className="text-gray-900">{city.shipments}</strong> ·{" "}
                    {formatKgs(city.totalKgs)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* New vs Repeat Customer Split */}
      <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs flex flex-col justify-between space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-gray-900">
            New vs. Repeat Customers
          </h3>
          <span className="text-xs font-bold text-orange-700 bg-orange-50 border border-orange-200 px-2.5 py-0.5 rounded-full">
            {customerSplit.repeatCustomerPct}% repeat
          </span>
        </div>

        {customerSplit.totalActiveCustomers === 0 ? (
          <p className="text-sm text-gray-400 py-6">
            No customer shipments in selected period.
          </p>
        ) : (
          <div className="space-y-4">
            <div className="h-3 rounded-full bg-orange-100 overflow-hidden flex">
              <div
                className="bg-blue-500 h-full transition-all"
                style={{ width: `${newPct}%` }}
                title={`New: ${customerSplit.newCustomers}`}
              />
              <div
                className="bg-emerald-500 h-full transition-all"
                style={{ width: `${Math.max(0, 100 - newPct)}%` }}
                title={`Repeat: ${customerSplit.repeatCustomers}`}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-2xl bg-blue-50/60 border border-blue-100 p-3.5 space-y-1">
                <p className="text-[11px] font-bold uppercase tracking-wider text-blue-700">
                  New Customers
                </p>
                <p className="text-2xl font-bold text-gray-900 tabular-nums">
                  {customerSplit.newCustomers}
                </p>
                <p className="text-[11px] text-gray-600">
                  {customerSplit.newShipments} shipments ·{" "}
                  {formatCurrency(customerSplit.newRevenue)}
                </p>
              </div>

              <div className="rounded-2xl bg-emerald-50/60 border border-emerald-100 p-3.5 space-y-1">
                <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                  Repeat (2+ Orders)
                </p>
                <p className="text-2xl font-bold text-gray-900 tabular-nums">
                  {customerSplit.repeatCustomers}
                </p>
                <p className="text-[11px] text-gray-600">
                  {customerSplit.repeatShipments} shipments ·{" "}
                  {formatCurrency(customerSplit.repeatRevenue)}
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function QuickAlertsPanel({
  alerts,
}: {
  alerts: ReportsOverviewData["alerts"];
}) {
  if (!alerts || alerts.length === 0) return null;

  return (
    <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
      <div>
        <h3 className="text-base font-bold text-gray-900">Quick Alerts</h3>
        <p className="text-xs text-gray-500 mt-0.5">
          Rule-based operational and customer retention checks
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {alerts.map((alert) => {
          const styleMap = {
            danger: {
              wrap: "bg-red-50/80 border-red-200 text-red-900",
              icon: AlertCircle,
              iconClass: "text-red-600",
            },
            warning: {
              wrap: "bg-amber-50/85 border-amber-200 text-amber-900",
              icon: AlertTriangle,
              iconClass: "text-amber-600",
            },
            info: {
              wrap: "bg-blue-50/75 border-blue-200 text-blue-900",
              icon: Info,
              iconClass: "text-blue-600",
            },
            success: {
              wrap: "bg-emerald-50/70 border-emerald-200 text-emerald-900",
              icon: CheckCircle2,
              iconClass: "text-emerald-600",
            },
          }[alert.severity];

          const Icon = styleMap.icon;
          const targetHref = alert.linkHref.startsWith("/admin/dashboard/alerts")
            ? alert.linkHref
            : "/admin/dashboard/alerts";

          return (
            <Link
              key={alert.id}
              href={targetHref}
              className={`rounded-2xl border p-4 flex items-start justify-between gap-3 transition-all hover:shadow-xs ${styleMap.wrap}`}
            >
              <div className="flex items-start gap-3 min-w-0">
                <Icon className={`w-5 h-5 shrink-0 mt-0.5 ${styleMap.iconClass}`} />
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-bold">{alert.title}</p>
                  <p className="text-xs opacity-90 leading-relaxed">
                    {alert.message}
                  </p>
                </div>
              </div>
              <span className="shrink-0 text-xs font-semibold underline underline-offset-2 whitespace-nowrap">
                {alert.linkLabel} →
              </span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
