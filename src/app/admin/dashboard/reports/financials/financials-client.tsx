"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  IndianRupee,
  Package,
  RefreshCw,
  Scale,
  TrendingUp,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PremiumSelect } from "@/components/ui/PremiumSelect";
import { formatCurrency } from "@/lib/format";
import { reportsService } from "@/lib/reports-service";
import {
  FinancialsListData,
  formatIndianFyLabel,
} from "@/lib/financial-reports";
import { formatKgs } from "@/components/reports/CustomerShared";
import { YoyGrowthBadge } from "./yoy-badge";

export function FinancialsClient() {
  const [selectedYear, setSelectedYear] = useState<string>("all");
  const [data, setData] = useState<FinancialsListData | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await reportsService.getFinancialsOverview(selectedYear);
      setData(res);
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Failed to load monthly financials."
      );
    } finally {
      setLoading(false);
    }
  }, [selectedYear]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const yearOptions = useMemo(() => {
    const years = data?.availableYears || [];
    return [
      { value: "all", label: "All Financial Years" },
      ...years.map((y) => ({
        value: String(y),
        label: formatIndianFyLabel(y),
      })),
    ];
  }, [data]);

  const ytd = data?.ytd;
  const activeFyLabel = ytd?.fyLabel || (ytd ? formatIndianFyLabel(ytd.year) : "");
  const totals = data?.totals;
  const months = data?.months || [];
  const pendingBannerCount =
    selectedYear === "all"
      ? totals?.pendingProfitCount ?? 0
      : ytd?.pendingProfitCount ?? 0;

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header & Year Filter */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <IndianRupee className="w-6 h-6 text-orange-500" />
            Financials
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Monthly amount received, shipping costs, net profit, margins, and year-over-year growth
          </p>
        </div>

        <div className="flex items-center gap-2.5 w-full sm:w-auto">
          <div className="w-44">
            <PremiumSelect
              compact
              value={selectedYear}
              onChange={setSelectedYear}
              options={yearOptions}
            />
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={loadData}
            disabled={loading}
            className="bg-white rounded-xl h-10 px-4 shrink-0"
          >
            <RefreshCw className={`w-4 h-4 mr-2 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Year-to-Date Totals Strip */}
      <div className="bg-white rounded-3xl p-5 sm:p-6 border border-orange-100/80 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-orange-50 text-orange-700 border border-orange-200">
              <Calendar className="w-3.5 h-3.5" />
              {activeFyLabel ? `${activeFyLabel} Totals` : "Financial Year Totals"}
            </span>
            {ytd?.throughLabel && (
              <span className="text-xs text-gray-500">{ytd.throughLabel} (IST)</span>
            )}
          </div>
          {ytd && (
            <span className="text-xs text-gray-500">
              Overall Margin:{" "}
              <strong className="text-gray-900">{ytd.marginPct}%</strong>
              {ytd.profitPerKg !== null && (
                <>
                  {" · "}Avg Profit per kg:{" "}
                  <strong className="text-gray-900">
                    {formatCurrency(ytd.profitPerKg)}/kg
                  </strong>
                </>
              )}
            </span>
          )}
        </div>

        {loading && !data ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[...Array(4)].map((_, i) => (
              <div
                key={i}
                className="h-24 rounded-2xl bg-gray-50 border border-gray-100 animate-pulse"
              />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-2xl bg-gray-50/70 border border-gray-100 p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-gray-600">
                <span>Shipments ({activeFyLabel})</span>
                <Package className="w-4 h-4 text-blue-500" />
              </div>
              <p className="text-2xl font-bold text-gray-900 tabular-nums">
                {ytd?.shipments ?? 0}
              </p>
              <YoyGrowthBadge
                hasPriorYear={Boolean(ytd?.yoy?.hasPriorYear)}
                growthPct={ytd?.yoy?.shipmentsGrowthPct}
                priorLabel={ytd?.yoy?.priorYearLabel}
              />
            </div>

            <div className="rounded-2xl bg-gray-50/70 border border-gray-100 p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-gray-600">
                <span>Total Weight Sent ({activeFyLabel})</span>
                <Scale className="w-4 h-4 text-orange-500" />
              </div>
              <p className="text-2xl font-bold text-gray-900 tabular-nums">
                {formatKgs(ytd?.totalKgs ?? 0)}
              </p>
              <YoyGrowthBadge
                hasPriorYear={Boolean(ytd?.yoy?.hasPriorYear)}
                growthPct={ytd?.yoy?.kgsGrowthPct}
                priorLabel={ytd?.yoy?.priorYearLabel}
              />
            </div>

            <div className="rounded-2xl bg-gray-50/70 border border-gray-100 p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-gray-600">
                <span>Amount Received ({activeFyLabel})</span>
                <IndianRupee className="w-4 h-4 text-indigo-500" />
              </div>
              <p className="text-2xl font-bold text-gray-900 tabular-nums">
                {formatCurrency(ytd?.revenue ?? 0)}
              </p>
              <YoyGrowthBadge
                hasPriorYear={Boolean(ytd?.yoy?.hasPriorYear)}
                growthPct={ytd?.yoy?.revenueGrowthPct}
                priorLabel={ytd?.yoy?.priorYearLabel}
              />
            </div>

            <div className="rounded-2xl bg-emerald-50/40 border border-emerald-100 p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-emerald-800">
                <span>Net Profit Earned ({activeFyLabel})</span>
                <TrendingUp className="w-4 h-4 text-emerald-600" />
              </div>
              <p
                className={`text-2xl font-bold tabular-nums ${
                  (ytd?.profit ?? 0) < 0 ? "text-red-600" : "text-emerald-700"
                }`}
              >
                {formatCurrency(ytd?.profit ?? 0)}
              </p>
              <YoyGrowthBadge
                hasPriorYear={Boolean(ytd?.yoy?.hasPriorYear)}
                growthPct={ytd?.yoy?.profitGrowthPct}
                priorLabel={ytd?.yoy?.priorYearLabel}
              />
            </div>
          </div>
        )}
      </div>

      {/* Pending Profit-Decision Warning Banner */}
      {pendingBannerCount > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3.5 text-xs sm:text-sm text-amber-900">
          <div className="flex items-center gap-2.5 font-medium">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              <strong>{pendingBannerCount}</strong> cancelled/returned{" "}
              {pendingBannerCount === 1 ? "shipment is" : "shipments are"} awaiting profit
              confirmation. Stored profit values remain included until reviewed.
            </span>
          </div>
          <Link
            href="/admin/dashboard/shipments"
            className="shrink-0 font-semibold text-amber-800 hover:text-amber-950 underline underline-offset-2"
          >
            Review shipments →
          </Link>
        </div>
      )}

      {/* Month Cards Grid (Newest Month First) */}
      {loading && !data ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {[...Array(6)].map((_, i) => (
            <div
              key={i}
              className="bg-white rounded-3xl p-6 border border-gray-100 h-56 animate-pulse"
            />
          ))}
        </div>
      ) : months.length === 0 ? (
        <div className="bg-white rounded-3xl p-12 border border-gray-100 text-center space-y-2">
          <p className="text-base font-bold text-gray-900">
            No shipments found for{" "}
            {selectedYear === "all"
              ? "any financial year"
              : formatIndianFyLabel(Number(selectedYear))}
          </p>
          <p className="text-xs text-gray-500">
            Try switching the year filter to view recorded monthly financials.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {months.map((m) => {
            const isNeg = m.profit < 0;
            return (
              <Link
                key={m.month}
                href={`/admin/dashboard/reports/financials/${m.month}`}
                className="group bg-white rounded-3xl p-6 border border-gray-100 shadow-xs hover:shadow-md hover:border-orange-300 transition-all flex flex-col justify-between gap-5"
              >
                {/* Top Card Header */}
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-bold text-gray-900 group-hover:text-orange-600 transition-colors">
                      {m.label}
                    </h2>
                    <p className="text-xs text-gray-500 mt-0.5">
                      {m.shipments} {m.shipments === 1 ? "shipment" : "shipments"}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    <YoyGrowthBadge
                      hasPriorYear={m.yoy.hasPriorYear}
                      growthPct={m.yoy.profitGrowthPct}
                      priorLabel={m.yoy.priorYearLabel}
                    />
                    {m.pendingProfitCount > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                        <AlertCircle className="w-3 h-3" />
                        {m.pendingProfitCount} pending review
                      </span>
                    )}
                  </div>
                </div>

                {/* Primary Financials */}
                <div className="grid grid-cols-2 gap-4 py-3 border-y border-gray-100">
                  <div>
                    <p className="text-[11px] font-semibold text-gray-500">
                      Net Profit
                    </p>
                    <p
                      className={`text-2xl font-bold mt-1 tabular-nums ${
                        isNeg ? "text-red-600" : "text-emerald-600"
                      }`}
                    >
                      {formatCurrency(m.profit)}
                    </p>
                    <p className="text-xs text-gray-500 mt-0.5">
                      Profit Margin:{" "}
                      <span className="font-semibold text-gray-800">
                        {m.marginPct}%
                      </span>
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[11px] font-semibold text-gray-500">
                      Weight
                    </p>
                    <p className="text-2xl font-bold text-gray-900 mt-1 tabular-nums">
                      {formatKgs(m.totalKgs)}
                    </p>
                    <p className="text-xs text-gray-500 mt-0.5">
                      Avg: {formatKgs(m.shipments > 0 ? m.totalKgs / m.shipments : 0)}/order
                    </p>
                  </div>
                </div>

                {/* Bottom Metrics & Drilldown Cue */}
                <div className="flex items-center justify-between text-xs text-gray-600">
                  <span>
                    Avg Profit/kg:{" "}
                    <strong className="text-gray-900">
                      {m.profitPerKg !== null
                        ? `${formatCurrency(m.profitPerKg)}/kg`
                        : "—"}
                    </strong>
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold text-orange-600 group-hover:translate-x-0.5 transition-transform">
                    View Breakdown
                    <ArrowRight className="w-3.5 h-3.5" />
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
