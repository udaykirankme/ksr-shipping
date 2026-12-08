"use client";

import React from "react";

export interface ChartTooltipPosition {
  left: number;
  top: number;
  placement: "above" | "right" | "left";
}

export function computeBarTooltipPosition(
  wrapperEl: HTMLElement | null,
  columnEl: HTMLElement | null,
  barHeightPct: number,
  hasActivity: boolean
): ChartTooltipPosition | null {
  if (!wrapperEl || !columnEl) return null;
  const wRect = wrapperEl.getBoundingClientRect();
  const cRect = columnEl.getBoundingClientRect();
  if (wRect.width <= 0 || cRect.height <= 0) return null;

  const barCenterX = cRect.left - wRect.left + cRect.width / 2;
  const clampedPct = hasActivity ? Math.max(0, Math.min(100, barHeightPct)) : 0;
  const barHeightPx = hasActivity ? (clampedPct / 100) * cRect.height : 4;
  const barTopY = cRect.bottom - wRect.top - barHeightPx;

  const tooltipHalfWidth = 104;
  const tooltipHeightEstimate = 96;

  if (barTopY >= tooltipHeightEstimate) {
    const minCenter = Math.min(tooltipHalfWidth + 6, wRect.width / 2);
    const maxCenter = Math.max(minCenter, wRect.width - tooltipHalfWidth - 6);
    const clampedX = Math.min(Math.max(minCenter, barCenterX), maxCenter);
    return {
      left: clampedX,
      top: Math.max(4, barTopY - 10),
      placement: "above",
    };
  }

  const placeRight = barCenterX < wRect.width * 0.62;
  const halfBarWidth = cRect.width / 2;
  const gap = 10;

  if (placeRight) {
    return {
      left: Math.min(
        barCenterX + halfBarWidth + gap,
        Math.max(8, wRect.width - tooltipHalfWidth * 2 - 8)
      ),
      top: Math.max(6, barTopY + 4),
      placement: "right",
    };
  }

  return {
    left: Math.max(
      Math.min(tooltipHalfWidth * 2 + 8, wRect.width - 8),
      barCenterX - halfBarWidth - gap
    ),
    top: Math.max(6, barTopY + 4),
    placement: "left",
  };
}

export interface ChartTooltipCardProps {
  position: ChartTooltipPosition | null;
  title: string;
  badgeText?: string;
  primaryLabel: string;
  primaryValue: string;
  primaryTone?: "emerald" | "red" | "orange";
  secondaryLabel?: string;
  secondaryValue?: string;
  secondaryTone?: "emerald" | "red" | "gray";
  metaLine?: string;
}

const PRIMARY_TONE_CLASSES: Record<
  NonNullable<ChartTooltipCardProps["primaryTone"]>,
  string
> = {
  emerald: "text-emerald-600",
  red: "text-red-600",
  orange: "text-orange-600",
};

const SECONDARY_TONE_CLASSES: Record<
  NonNullable<ChartTooltipCardProps["secondaryTone"]>,
  string
> = {
  emerald: "text-emerald-600",
  red: "text-red-600",
  gray: "text-gray-700",
};

export function ChartTooltipCard({
  position,
  title,
  badgeText,
  primaryLabel,
  primaryValue,
  primaryTone = "emerald",
  secondaryLabel,
  secondaryValue,
  secondaryTone = "gray",
  metaLine,
}: ChartTooltipCardProps) {
  if (!position) return null;

  const transformClass =
    position.placement === "above"
      ? "-translate-x-1/2 -translate-y-full"
      : position.placement === "left"
        ? "-translate-x-full"
        : "";

  return (
    <div
      role="tooltip"
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
      className={`pointer-events-none absolute z-30 w-max min-w-[184px] max-w-[232px] rounded-2xl bg-white/95 backdrop-blur-xs text-gray-900 px-3.5 py-2.5 border border-orange-200 shadow-[0_12px_28px_-6px_rgba(249,115,22,0.18),0_4px_12px_rgba(15,23,42,0.08)] text-left transition-all duration-150 ${transformClass}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-orange-600">
          {title}
        </span>
        {badgeText && (
          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-orange-50 text-orange-700 border border-orange-100 tabular-nums shrink-0">
            {badgeText}
          </span>
        )}
      </div>

      <div
        className={`text-sm font-bold tabular-nums mt-1 ${PRIMARY_TONE_CLASSES[primaryTone]}`}
      >
        {primaryLabel}: {primaryValue}
      </div>

      {secondaryLabel && secondaryValue && (
        <div
          className={`text-xs font-semibold tabular-nums mt-0.5 ${SECONDARY_TONE_CLASSES[secondaryTone]}`}
        >
          {secondaryLabel}: {secondaryValue}
        </div>
      )}

      {metaLine && (
        <div className="text-[11px] text-gray-500 tabular-nums mt-1 pt-1 border-t border-gray-100">
          {metaLine}
        </div>
      )}
    </div>
  );
}
