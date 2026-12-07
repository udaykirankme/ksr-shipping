"use client";

import { useEffect } from "react";
import { AlertTriangle, Check, Edit3, IndianRupee, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/format";

interface ProfitDecisionModalProps {
  open: boolean;
  trackingId?: string | null;
  statusLabel: string;
  currentProfit: number;
  busy?: boolean;
  errorMessage?: string | null;
  subtitle?: string;
  onChooseZero: () => Promise<void> | void;
  onChooseKeep: () => Promise<void> | void;
  onEditStatus: () => void;
  onCancel: () => void;
}

export function ProfitDecisionModal({
  open,
  trackingId,
  statusLabel,
  currentProfit,
  busy = false,
  errorMessage = null,
  subtitle,
  onChooseZero,
  onChooseKeep,
  onEditStatus,
  onCancel,
}: ProfitDecisionModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[210] flex items-center justify-center p-4 sm:p-6 animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profit-decision-modal-title"
    >
      <div
        className="absolute inset-0 bg-black/45 backdrop-blur-xs"
        onClick={() => {
          if (!busy) onCancel();
        }}
      />

      <div className="relative bg-white rounded-3xl shadow-2xl border border-amber-200/90 max-w-md w-full p-6 sm:p-7 z-10 animate-in zoom-in-95 duration-200">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          aria-label="Close profit confirmation dialog"
          className="absolute right-4 top-4 p-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors disabled:opacity-50"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex items-start gap-3.5 mb-4">
          <div className="h-11 w-11 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="min-w-0 pr-6">
            <h3
              id="profit-decision-modal-title"
              className="text-lg font-bold text-gray-900 leading-snug"
            >
              Confirm Profit for {statusLabel} Shipment
            </h3>
            {trackingId && (
              <p className="text-xs font-mono font-semibold text-orange-600 mt-0.5">
                {trackingId}
              </p>
            )}
          </div>
        </div>

        <p className="text-sm text-gray-600 leading-relaxed mb-4">
          {subtitle ||
            `This shipment's status is ${statusLabel}. Choose whether to set its profit to ₹0 or keep the current profit amount.`}
        </p>

        <div className="rounded-2xl border border-gray-200 bg-gray-50 px-4 py-3 mb-5 flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wide text-gray-500 flex items-center gap-1.5">
            <IndianRupee className="w-3.5 h-3.5 text-gray-400" />
            Current Profit
          </span>
          <span className="text-lg font-bold text-gray-900">
            {formatCurrency(currentProfit)}
          </span>
        </div>

        {errorMessage && (
          <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
            {errorMessage}
          </div>
        )}

        <div className="space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Button
              type="button"
              disabled={busy}
              onClick={onChooseZero}
              className="w-full bg-red-600 hover:bg-red-700 text-white rounded-xl h-11 font-semibold shadow-xs cursor-pointer"
            >
              Set profit to ₹0
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={onChooseKeep}
              className="w-full bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl h-11 font-semibold shadow-xs cursor-pointer flex items-center justify-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              <span>Keep profit</span>
            </Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onEditStatus}
              className="w-full rounded-xl h-10 border-orange-200 bg-orange-50/70 text-orange-800 hover:bg-orange-100 font-semibold cursor-pointer flex items-center justify-center gap-1.5"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Edit Status</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onCancel}
              className="w-full rounded-xl h-10 font-semibold cursor-pointer"
            >
              Cancel
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
