"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  ArrowLeftRight,
  CheckCircle2,
  GitMerge,
  ShieldAlert,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-modal";
import { formatCurrency } from "@/lib/format";
import { reportsService } from "@/lib/reports-service";
import {
  DataQualityDiagnosticsData,
  DuplicateCustomerPair,
} from "@/lib/financial-reports";

interface DataQualityPanelProps {
  data: DataQualityDiagnosticsData | null;
  loading: boolean;
  onMerged: () => void;
}

export function DataQualityPanel({
  data,
  loading,
  onMerged,
}: DataQualityPanelProps) {
  const confirm = useConfirm();
  const [swappedPairs, setSwappedPairs] = useState<Record<string, boolean>>({});
  const [mergingKey, setMergingKey] = useState<string | null>(null);

  if (loading && !data) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="bg-white rounded-3xl p-6 border border-gray-100 h-32" />
        <div className="bg-white rounded-3xl p-6 border border-gray-100 h-56" />
      </div>
    );
  }

  if (!data) return null;

  const {
    thresholds,
    summary,
    duplicateCustomers,
    mobileNameVariants,
  } = data;

  const handleToggleSwap = (pairKey: string) => {
    setSwappedPairs((prev) => ({ ...prev, [pairKey]: !prev[pairKey] }));
  };

  const handleMerge = async (pair: DuplicateCustomerPair) => {
    const isSwapped = Boolean(swappedPairs[pair.pairKey]);
    const keep = isSwapped ? pair.secondary : pair.primary;
    const remove = isSwapped ? pair.primary : pair.secondary;

    const ok = await confirm({
      title: "Merge Customer Profiles?",
      message: `Keep "${keep.name}" (${keep.mobile}) and merge "${remove.name}" (${remove.mobile}) into it?\n\nAll ${remove.shipments} shipment(s) on "${remove.name}" will be reassigned to "${keep.name}", missing contact fields & notes will be preserved, and "${remove.name}" will be deleted.`,
      confirmText: "Confirm Merge",
      cancelText: "Cancel",
    });

    if (!ok) return;

    setMergingKey(pair.pairKey);
    try {
      const res = await reportsService.mergeCustomers(keep.id, remove.id);
      toast.success(res.message || "Customers merged successfully.");
      onMerged();
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Failed to merge customers."
      );
    } finally {
      setMergingKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Section Header & Health Strip */}
      <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2">
              <ShieldAlert className="w-5 h-5 text-orange-500" />
              Insights &amp; Data Quality Diagnostics
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Automated checks for duplicate customers, missing shipment fields, profit/kg outliers, zero/negative profit, and {thresholds.inactiveMonths}+ month inactive customers
            </p>
          </div>
          <span className="text-xs font-medium text-gray-500 bg-gray-100 px-3 py-1 rounded-full">
            Median profit/kg: <strong>{formatCurrency(thresholds.medianProfitPerKg)}/kg</strong>
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="rounded-2xl border border-gray-100 bg-gray-50/70 p-3.5">
            <p className="text-[11px] font-semibold text-gray-500">Duplicates</p>
            <p className="text-xl font-bold text-gray-900 mt-1">{summary.duplicatePairs}</p>
            <p className="text-[11px] text-gray-400">
              +{summary.nameVariantsCount} name variants
            </p>
          </div>
          <div className="rounded-2xl border border-gray-100 bg-gray-50/70 p-3.5">
            <p className="text-[11px] font-semibold text-gray-500">Missing Fields</p>
            <p className="text-xl font-bold text-gray-900 mt-1">
              {summary.missingDataShipments}
            </p>
            <p className="text-[11px] text-gray-400">Weight/mobile/dest</p>
          </div>
          <div className="rounded-2xl border border-gray-100 bg-gray-50/70 p-3.5">
            <p className="text-[11px] font-semibold text-gray-500">Profit/kg Outliers</p>
            <p className="text-xl font-bold text-gray-900 mt-1">
              {summary.outlierProfitPerKg}
            </p>
            <p className="text-[11px] text-gray-400">
              &lt;₹{thresholds.lowProfitPerKg} or &gt;₹{thresholds.highProfitPerKg}
            </p>
          </div>
          <div className="rounded-2xl border border-gray-100 bg-gray-50/70 p-3.5">
            <p className="text-[11px] font-semibold text-gray-500">≤ ₹0 Profit</p>
            <p className="text-xl font-bold text-gray-900 mt-1">
              {summary.zeroOrNegativeProfitCount}
            </p>
            <p className="text-[11px] text-gray-400">Zero or loss orders</p>
          </div>
          <div className="rounded-2xl border border-gray-100 bg-gray-50/70 p-3.5">
            <p className="text-[11px] font-semibold text-gray-500">Pending Decision</p>
            <p className="text-xl font-bold text-gray-900 mt-1">
              {summary.pendingProfitDecisionCount}
            </p>
            <p className="text-[11px] text-gray-400">Cancelled / RTO</p>
          </div>
          <div className="rounded-2xl border border-gray-100 bg-gray-50/70 p-3.5">
            <p className="text-[11px] font-semibold text-gray-500">
              Inactive ({thresholds.inactiveMonths}m+)
            </p>
            <p className="text-xl font-bold text-gray-900 mt-1">
              {summary.inactiveCustomersCount}
            </p>
            <p className="text-[11px] text-gray-400">Retention follow-up</p>
          </div>
        </div>
      </div>

      {/* 1. Potential Duplicate Customers & Merge Tool */}
      <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <Users className="w-5 h-5 text-orange-500" />
              Potential Duplicate Customers
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Same normalized mobile or closely matching customer names across profiles, with safe transactional merge
            </p>
          </div>
          {duplicateCustomers.length === 0 && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
              <CheckCircle2 className="w-3.5 h-3.5" />
              No duplicate customer profiles detected
            </span>
          )}
        </div>

        {duplicateCustomers.length > 0 && (
          <div className="space-y-3">
            {duplicateCustomers.map((pair) => {
              const isSwapped = Boolean(swappedPairs[pair.pairKey]);
              const keep = isSwapped ? pair.secondary : pair.primary;
              const mergeAway = isSwapped ? pair.primary : pair.secondary;

              return (
                <div
                  key={pair.pairKey}
                  className="rounded-2xl border border-amber-200/80 bg-amber-50/40 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                          pair.confidence === "High"
                            ? "bg-red-50 text-red-700 border-red-200"
                            : "bg-amber-50 text-amber-800 border-amber-200"
                        }`}
                      >
                        {pair.confidence} Confidence
                      </span>
                      <span className="text-xs font-medium text-gray-700">
                        {pair.reason}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleToggleSwap(pair.pairKey)}
                        className="rounded-xl bg-white text-xs h-8"
                      >
                        <ArrowLeftRight className="w-3.5 h-3.5 mr-1.5 text-gray-500" />
                        Swap Keep Target
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={mergingKey === pair.pairKey}
                        onClick={() => handleMerge(pair)}
                        className="rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs h-8"
                      >
                        <GitMerge className="w-3.5 h-3.5 mr-1.5" />
                        {mergingKey === pair.pairKey ? "Merging..." : "Merge Into Primary"}
                      </Button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div className="rounded-xl bg-white border border-emerald-200 p-3">
                      <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded mb-1.5">
                        Keep (Primary)
                      </span>
                      <Link
                        href={`/admin/dashboard/reports/customers/${keep.id}`}
                        className="font-bold text-sm text-gray-900 hover:text-orange-600 block"
                      >
                        {keep.name}
                      </Link>
                      <p className="text-gray-600 font-mono mt-0.5">{keep.mobile}</p>
                      <p className="text-gray-500 mt-1">
                        {keep.shipments} shipments · {formatCurrency(keep.revenue)}
                        {keep.city ? ` · ${keep.city}` : ""}
                      </p>
                    </div>

                    <div className="rounded-xl bg-white border border-gray-200 p-3">
                      <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-amber-700 bg-amber-50 px-2 py-0.5 rounded mb-1.5">
                        Merge &amp; Remove
                      </span>
                      <Link
                        href={`/admin/dashboard/reports/customers/${mergeAway.id}`}
                        className="font-bold text-sm text-gray-900 hover:text-orange-600 block"
                      >
                        {mergeAway.name}
                      </Link>
                      <p className="text-gray-600 font-mono mt-0.5">{mergeAway.mobile}</p>
                      <p className="text-gray-500 mt-1">
                        {mergeAway.shipments} shipments · {formatCurrency(mergeAway.revenue)}
                        {mergeAway.city ? ` · ${mergeAway.city}` : ""}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {mobileNameVariants.length > 0 && (
          <div className="pt-2 border-t border-gray-100 space-y-2">
            <p className="text-xs font-bold text-gray-700">
              Same Mobile With Differing Sender Spellings Across Shipments ({mobileNameVariants.length})
            </p>
            <div className="flex flex-wrap gap-2">
              {mobileNameVariants.map((v) => (
                <Link
                  key={v.customerId}
                  href={`/admin/dashboard/reports/customers/${v.customerId}`}
                  className="px-3 py-1.5 rounded-xl bg-gray-50 border border-gray-200 hover:border-orange-300 text-xs text-gray-700"
                >
                  <strong className="text-gray-900">{v.customerName}</strong>{" "}
                  <span className="font-mono text-gray-500">({v.mobile})</span>:{" "}
                  <span className="text-orange-700">{v.variantNames.join(" / ")}</span>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
