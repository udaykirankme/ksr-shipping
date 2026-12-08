"use client";

import React from "react";
import { cn } from "@/lib/utils";
import { FinancialYoyComparison } from "@/lib/financial-reports";

export function YoyGrowthBadge({
  growthPct,
  hasPriorYear,
  priorLabel,
  className,
}: {
  growthPct: number | null | undefined;
  hasPriorYear: boolean;
  priorLabel?: string | null;
  className?: string;
}) {
  if (!hasPriorYear) {
    return (
      <span
        className={cn(
          "inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-gray-100 text-gray-500 border border-gray-200 whitespace-nowrap",
          className
        )}
      >
        No data for last year
      </span>
    );
  }

  if (growthPct === null || growthPct === undefined) {
    return (
      <span
        className={cn(
          "inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-gray-100 text-gray-600 border border-gray-200 whitespace-nowrap",
          className
        )}
      >
        vs {priorLabel || "last year"}: N/A
      </span>
    );
  }

  const isPositive = growthPct >= 0;
  const arrow = isPositive ? "▲" : "▼";
  const sign = isPositive ? "+" : "";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap",
        isPositive
          ? "bg-emerald-50 text-emerald-700 border-emerald-200"
          : "bg-red-50 text-red-700 border-red-200",
        className
      )}
    >
      <span>{arrow}</span>
      <span>
        {sign}
        {growthPct}% YoY
      </span>
    </span>
  );
}

export function formatYoyDiffSummary(
  yoy: FinancialYoyComparison,
  metric: "profit" | "shipments" | "kgs" | "revenue",
  formatter: (val: number) => string
): string {
  if (!yoy.hasPriorYear) return "No data for last year";
  const diff =
    metric === "profit"
      ? yoy.profitDiff
      : metric === "shipments"
        ? yoy.shipmentsDiff
        : metric === "kgs"
          ? yoy.kgsDiff
          : yoy.revenueDiff;
  const prev =
    metric === "profit"
      ? yoy.prevYearProfit
      : metric === "shipments"
        ? yoy.prevYearShipments
        : metric === "kgs"
          ? yoy.prevYearKgs
          : yoy.prevYearRevenue;
  if (diff === null || prev === null) return "No data for last year";
  const prefix = diff > 0 ? "+" : "";
  return `${prefix}${formatter(diff)} (prev: ${formatter(prev)})`;
}
