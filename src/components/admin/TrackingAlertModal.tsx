"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  RefreshCw,
  Edit3,
  Clock,
  BellOff,
  RotateCcw,
  X,
  ArrowRight,
  MapPin,
} from "lucide-react";
import { TrackingAlertItem } from "@/lib/courier/tracking-alerts";

export interface RetrySyncResult {
  new_events?: number;
  current_status?: string;
  skipped?: boolean;
  reason?: string;
}

interface TrackingAlertModalProps {
  open: boolean;
  alerts: TrackingAlertItem[];
  hasSnoozedAlerts?: boolean;
  externalNoUpdatesIds?: string[];
  onClose: () => void;
  onRetrySync: (shipmentId: string) => Promise<RetrySyncResult | void>;
  onChangeCarrier: (alert: TrackingAlertItem) => void;
  onUpdateManually: (alert: TrackingAlertItem) => void;
  onSnooze: (snoozeKey: string) => void;
  onResetSnoozed?: () => void;
}

export function TrackingAlertModal({
  open,
  alerts,
  hasSnoozedAlerts = false,
  externalNoUpdatesIds,
  onClose,
  onRetrySync,
  onChangeCarrier,
  onUpdateManually,
  onSnooze,
  onResetSnoozed,
}: TrackingAlertModalProps) {
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncMessages, setSyncMessages] = useState<
    Record<
      string,
      {
        type: "success" | "no_updates" | "error";
        text: string;
        detail?: string;
      }
    >
  >({});

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("ksr-tracking-modal-state", { detail: { open } })
      );
    }
    return () => {
      if (typeof window !== "undefined" && open) {
        window.dispatchEvent(
          new CustomEvent("ksr-tracking-modal-state", { detail: { open: false } })
        );
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      setSyncMessages({});
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleRetry = async (alert: TrackingAlertItem) => {
    if (syncingId) return;
    const id = alert.shipment.id;
    setSyncingId(id);
    setSyncMessages((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    try {
      const res = await onRetrySync(id);
      if (res && typeof res === "object") {
        const count = Number(res.new_events ?? 0);
        if (res.skipped && res.reason) {
          setSyncMessages((prev) => ({
            ...prev,
            [id]: {
              type: "no_updates",
              text: `No new updates (${res.reason}).`,
              detail: "Do you want to Update Manually or Snooze 24h below?",
            },
          }));
        } else if (count === 0) {
          setSyncMessages((prev) => ({
            ...prev,
            [id]: {
              type: "no_updates",
              text: "No new updates found from the carrier API.",
              detail: "Do you want to Update Manually or Snooze 24h below?",
            },
          }));
        } else {
          setSyncMessages((prev) => ({
            ...prev,
            [id]: {
              type: "success",
              text: `Synced ${count} new ${count === 1 ? "update" : "updates"} (${res.current_status || "Updated"}).`,
            },
          }));
        }
      } else {
        setSyncMessages((prev) => ({
          ...prev,
          [id]: {
            type: "success",
            text: "Sync completed.",
          },
        }));
      }
    } catch (err: any) {
      setSyncMessages((prev) => ({
        ...prev,
        [id]: {
          type: "error",
          text: err?.message || "Failed to sync tracking.",
        },
      }));
    } finally {
      setSyncingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[150] flex items-center justify-center p-4 sm:p-6 animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tracking-alert-modal-title"
    >
      <div
        className="absolute inset-0 bg-black/45 backdrop-blur-xs"
        onClick={onClose}
      />

      <div className="relative bg-white rounded-3xl shadow-2xl border border-amber-200/80 max-w-2xl w-full max-h-[88vh] flex flex-col z-10 overflow-hidden animate-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="px-6 py-5 bg-gradient-to-r from-amber-50 via-orange-50/70 to-white border-b border-amber-100 flex items-start justify-between gap-4 shrink-0">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0 border border-amber-200/80">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h2 id="tracking-alert-modal-title" className="text-lg font-bold text-gray-900">
                Tracking Attention Needed
              </h2>
              <p className="text-xs sm:text-sm text-gray-600 mt-0.5">
                {alerts.length === 1
                  ? "1 active shipment has missing or stalled carrier scan data."
                  : `${alerts.length} active shipments have missing or stalled carrier scan data.`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-gray-400 hover:text-gray-700 hover:bg-white/80 transition-colors cursor-pointer"
            aria-label="Close tracking alert popup"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Alert Items List */}
        <div className="p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
          {alerts.length === 0 ? (
            <div className="py-8 text-center text-sm text-gray-500">
              No active tracking alerts right now.
            </div>
          ) : (
            alerts.map((alert) => {
              const isRowSyncing = syncingId === alert.shipment.id;
              const rowFeedback = syncMessages[alert.shipment.id];
              const highlightChoices =
                rowFeedback?.type === "no_updates" ||
                Boolean(externalNoUpdatesIds?.includes(alert.shipment.id));
              const isNoData = alert.alertType === "no_data";
              const destination =
                alert.shipment.receiver_city || alert.shipment.destination || "Destination N/A";
              const customerSummary =
                alert.shipment.receiver_name || alert.shipment.sender_name || "Customer";

              return (
                <div
                  key={alert.snoozeKey}
                  className="rounded-2xl border border-gray-200/90 bg-gray-50/50 p-4 sm:p-5 space-y-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/admin/dashboard/shipments/${alert.shipment.id}`}
                          onClick={onClose}
                          className="font-mono font-bold text-sm sm:text-base text-orange-600 hover:text-orange-700 hover:underline inline-flex items-center gap-1"
                        >
                          {alert.shipment.tracking_id}
                          <ArrowRight className="w-3.5 h-3.5" />
                        </Link>
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                            isNoData
                              ? "bg-red-50 text-red-700 border-red-200"
                              : "bg-amber-50 text-amber-800 border-amber-200"
                          }`}
                        >
                          {alert.badgeLabel}
                        </span>
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-white text-gray-700 border border-gray-200">
                          {alert.shipment.current_status}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600">
                        <span className="font-medium text-gray-800">{customerSummary}</span>
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="w-3 h-3 text-gray-400" />
                          {destination}
                        </span>
                        <span className="uppercase text-[11px] font-semibold text-gray-500">
                          {alert.shipment.service}
                        </span>
                      </div>
                    </div>

                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 bg-amber-100/70 px-2.5 py-1 rounded-lg border border-amber-200/70 shrink-0">
                      <Clock className="w-3.5 h-3.5" />
                      <span>{alert.ageText}</span>
                    </div>
                  </div>

                  {/* Per-Shipment Inline Sync Feedback */}
                  {rowFeedback && (
                    <div
                      className={`px-3.5 py-2.5 rounded-xl text-xs font-medium border ${
                        rowFeedback.type === "success"
                          ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                          : rowFeedback.type === "no_updates"
                          ? "bg-amber-50 text-amber-900 border-amber-200"
                          : "bg-red-50 text-red-700 border-red-200"
                      }`}
                    >
                      <p className="font-semibold">{rowFeedback.text}</p>
                      {rowFeedback.detail && (
                        <p className="text-[11px] opacity-90 mt-0.5">{rowFeedback.detail}</p>
                      )}
                    </div>
                  )}

                  {/* 4 Actions */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleRetry(alert)}
                      disabled={Boolean(syncingId)}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer ${
                        highlightChoices
                          ? "bg-orange-50 text-orange-700 border border-orange-200 hover:bg-orange-100"
                          : "bg-orange-500 text-white hover:bg-orange-600"
                      }`}
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isRowSyncing ? "animate-spin" : ""}`} />
                      <span>{isRowSyncing ? "Syncing..." : "Retry Sync"}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onChangeCarrier(alert)}
                      disabled={Boolean(syncingId)}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white text-gray-800 border border-gray-200 hover:bg-gray-50 transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5 text-gray-600" />
                      <span>Change Carrier / AWB</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onUpdateManually(alert)}
                      disabled={Boolean(syncingId)}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer ${
                        highlightChoices
                          ? "bg-orange-500 text-white hover:bg-orange-600 ring-2 ring-orange-400/80 ring-offset-2 shadow-md shadow-orange-500/25"
                          : "bg-gray-900 text-white hover:bg-gray-800"
                      }`}
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>Update Manually</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onSnooze(alert.snoozeKey)}
                      disabled={Boolean(syncingId)}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer ${
                        highlightChoices
                          ? "bg-amber-100 text-amber-950 border border-amber-400 hover:bg-amber-200 ring-2 ring-amber-300/80 ring-offset-2 shadow-sm"
                          : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                      }`}
                    >
                      <BellOff className="w-3.5 h-3.5" />
                      <span>Snooze 24h</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 bg-gray-50/80 border-t border-gray-100 flex flex-wrap items-center justify-between gap-3 shrink-0">
          {hasSnoozedAlerts && onResetSnoozed ? (
            <button
              type="button"
              onClick={onResetSnoozed}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-600 hover:text-orange-600 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Dismissed Alerts</span>
            </button>
          ) : (
            <span className="text-xs text-gray-400">
              Snoozed alerts stay hidden for 24 hours unless you reset them.
            </span>
          )}

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white border border-gray-200 text-gray-700 hover:bg-gray-100 transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
