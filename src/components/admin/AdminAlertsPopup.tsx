"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  Check,
  Clock,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { AdminAlertItem, AdminAlertResponseAction, AdminAlertsOverview } from "@/lib/admin-alerts";
import { alertsService } from "@/lib/alerts-service";
import { getSnoozedShipmentIds, snoozeTrackingAlertKey } from "@/lib/courier/tracking-alerts";

const DISMISSED_POPUPS_KEY = "ksr_dismissed_alert_popups_v1";
const POPUP_DISMISS_TTL_MS = 24 * 60 * 60 * 1000;

function readDismissedPopupMap(nowMs: number = Date.now()): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(DISMISSED_POPUPS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const active: Record<string, number> = {};
    let changed = false;
    for (const [k, exp] of Object.entries(parsed)) {
      if (typeof exp === "number" && Number.isFinite(exp) && exp > nowMs) {
        active[k] = exp;
      } else {
        changed = true;
      }
    }
    if (changed) {
      if (Object.keys(active).length > 0) {
        window.localStorage.setItem(DISMISSED_POPUPS_KEY, JSON.stringify(active));
      } else {
        window.localStorage.removeItem(DISMISSED_POPUPS_KEY);
      }
    }
    return active;
  } catch {
    return {};
  }
}

function persistDismissedPopupKeys(keys: string[]): void {
  if (typeof window === "undefined" || keys.length === 0) return;
  try {
    const nowMs = Date.now();
    const map = readDismissedPopupMap(nowMs);
    for (const k of keys) {
      map[k] = nowMs + POPUP_DISMISS_TTL_MS;
    }
    window.localStorage.setItem(DISMISSED_POPUPS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function removeDismissedPopupKeys(keys: string[]): void {
  if (typeof window === "undefined" || keys.length === 0) return;
  try {
    const map = readDismissedPopupMap();
    for (const k of keys) {
      delete map[k];
    }
    if (Object.keys(map).length > 0) {
      window.localStorage.setItem(DISMISSED_POPUPS_KEY, JSON.stringify(map));
    } else {
      window.localStorage.removeItem(DISMISSED_POPUPS_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function AdminAlertsPopup() {
  const pathname = usePathname();
  const [overview, setOverview] = useState<AdminAlertsOverview | null>(null);
  const [dismissedKeys, setDismissedKeys] = useState<Set<string>>(new Set());
  const [respondedKeys, setRespondedKeys] = useState<Set<string>>(new Set());
  const [snoozedShipments, setSnoozedShipments] = useState<Set<string>>(() => new Set());
  const [trackingModalOpen, setTrackingModalOpen] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const fetchSeqRef = useRef(0);

  const loadAlerts = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    try {
      const data = await alertsService.getAlertsOverview();
      if (seq !== fetchSeqRef.current) return;
      setOverview(data);
      setDismissedKeys(new Set(Object.keys(readDismissedPopupMap())));
      setSnoozedShipments(getSnoozedShipmentIds());
      setRespondedKeys(new Set());
    } catch {
      // Fail quietly so background alerts polling never blocks the shell
    }
  }, []);

  useEffect(() => {
    setDismissedKeys(new Set(Object.keys(readDismissedPopupMap())));
    setSnoozedShipments(getSnoozedShipmentIds());
    loadAlerts();

    const intervalId = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        loadAlerts();
      }
    }, 60000);

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        loadAlerts();
      }
    };

    const handleAlertsUpdated = (event: Event) => {
      const customEvent = event as CustomEvent<{ alertKey?: string }>;
      const updatedKey = customEvent.detail?.alertKey;
      if (updatedKey) {
        setRespondedKeys((prev) => {
          const next = new Set(prev);
          next.add(updatedKey);
          return next;
        });
      }
      setSnoozedShipments(getSnoozedShipmentIds());
      loadAlerts();
    };

    const handleTrackingSnoozed = () => {
      setSnoozedShipments(getSnoozedShipmentIds());
    };

    const handleTrackingModalState = (event: Event) => {
      const customEvent = event as CustomEvent<{ open?: boolean }>;
      setTrackingModalOpen(Boolean(customEvent.detail?.open));
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("ksr-alerts-updated", handleAlertsUpdated);
    window.addEventListener("ksr-tracking-alerts-snoozed", handleTrackingSnoozed);
    window.addEventListener("ksr-tracking-modal-state", handleTrackingModalState);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("ksr-alerts-updated", handleAlertsUpdated);
      window.removeEventListener("ksr-tracking-alerts-snoozed", handleTrackingSnoozed);
      window.removeEventListener("ksr-tracking-modal-state", handleTrackingModalState);
    };
  }, [loadAlerts]);

  const isShipmentsRoute = Boolean(pathname?.startsWith("/admin/dashboard/shipments"));

  const visibleAlerts = useMemo<AdminAlertItem[]>(() => {
    if (!overview?.popupAlerts) return [];
    return overview.popupAlerts.filter((item) => {
      if (item.isResponded || dismissedKeys.has(item.alertKey) || respondedKeys.has(item.alertKey)) {
        return false;
      }
      if (item.category === "automation_no_update") {
        // TrackingAlertModal handles tracking attention alerts on Shipments routes directly
        if (isShipmentsRoute) return false;
        if (item.shipmentId && snoozedShipments.has(item.shipmentId)) return false;
      }
      return true;
    });
  }, [overview, dismissedKeys, respondedKeys, snoozedShipments, isShipmentsRoute]);

  // Suppress floating popup while actively working inside /admin/dashboard/alerts or when TrackingAlertModal is open
  if (pathname?.startsWith("/admin/dashboard/alerts") || trackingModalOpen) {
    return null;
  }

  if (visibleAlerts.length === 0) {
    return null;
  }

  const automationAlerts = visibleAlerts.filter(
    (a) => a.category === "automation_no_update"
  );
  const displayItems = visibleAlerts.slice(0, 3);
  const remainingCount = visibleAlerts.length - displayItems.length;

  const markOptimisticHandled = (keys: string[]) => {
    persistDismissedPopupKeys(keys);
    setDismissedKeys((prev) => {
      const next = new Set(prev);
      for (const k of keys) next.add(k);
      return next;
    });
    setRespondedKeys((prev) => {
      const next = new Set(prev);
      for (const k of keys) next.add(k);
      return next;
    });
  };

  const rollbackOptimisticHandled = (keys: string[]) => {
    removeDismissedPopupKeys(keys);
    setDismissedKeys((prev) => {
      const next = new Set(prev);
      for (const k of keys) next.delete(k);
      return next;
    });
    setRespondedKeys((prev) => {
      const next = new Set(prev);
      for (const k of keys) next.delete(k);
      return next;
    });
  };

  const handleRespondAction = async (
    item: AdminAlertItem,
    action: Extract<AdminAlertResponseAction, "acknowledged" | "dismissed">
  ) => {
    if (busyKey) return;
    setBusyKey(item.alertKey);
    markOptimisticHandled([item.alertKey]);

    try {
      await alertsService.respondToAlert(item.alertKey, {
        alertType: item.category,
        action,
      });
      if (item.category === "automation_no_update" && item.shipmentId) {
        snoozeTrackingAlertKey(`shipment:${item.shipmentId}`, undefined, item.shipmentId);
      }
      toast.success(action === "dismissed" ? "Alert dismissed." : "Alert acknowledged.");
    } catch (err: unknown) {
      rollbackOptimisticHandled([item.alertKey]);
      toast.error(
        err instanceof Error
          ? err.message
          : `Failed to ${action === "dismissed" ? "dismiss" : "acknowledge"} alert.`
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDismissAllVisible = async () => {
    if (busyKey || visibleAlerts.length === 0) return;
    const targets = [...visibleAlerts];
    const targetKeys = targets.map((t) => t.alertKey);
    setBusyKey(targetKeys[0]);
    markOptimisticHandled(targetKeys);

    try {
      const results = await Promise.allSettled(
        targets.map((item) =>
          alertsService.respondToAlert(item.alertKey, {
            alertType: item.category,
            action: "dismissed",
          })
        )
      );
      const failedKeys: string[] = [];
      results.forEach((res, idx) => {
        if (res.status === "rejected") {
          failedKeys.push(targets[idx].alertKey);
        }
      });
      if (failedKeys.length > 0) {
        rollbackOptimisticHandled(failedKeys);
        toast.error(`Failed to dismiss ${failedKeys.length} alert(s).`);
      } else {
        for (const t of targets) {
          if (t.category === "automation_no_update" && t.shipmentId) {
            snoozeTrackingAlertKey(`shipment:${t.shipmentId}`, undefined, t.shipmentId);
          }
        }
        toast.success("Alerts dismissed.");
      }
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <aside
      aria-label="Admin alert notification"
      className="fixed bottom-4 right-4 z-[90] w-[calc(100vw-2rem)] max-w-md rounded-3xl bg-white/95 backdrop-blur-md border border-orange-200 shadow-[0_18px_42px_-12px_rgba(249,115,22,0.28),0_8px_20px_rgba(15,23,42,0.12)] overflow-hidden animate-in slide-in-from-bottom-4 fade-in duration-200"
    >
      {/* Header */}
      <div className="px-4 py-3.5 bg-gradient-to-r from-orange-50 via-amber-50/70 to-white border-b border-orange-100 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-orange-500 text-white flex items-center justify-center shrink-0 shadow-xs">
            {automationAlerts.length > 0 ? (
              <AlertTriangle className="w-4 h-4" />
            ) : (
              <BellRing className="w-4 h-4" />
            )}
          </div>
          <div className="min-w-0">
            <p className="text-xs font-bold text-gray-900 truncate">
              {automationAlerts.length > 0
                ? `Shipment Automation Alerts (${automationAlerts.length})`
                : `New Unread Alerts (${visibleAlerts.length})`}
            </p>
            <p className="text-[11px] text-gray-600 truncate">
              {automationAlerts.length > 0
                ? "Active shipments without carrier updates (>24h)"
                : "Actionable operational alerts need attention"}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleDismissAllVisible}
          disabled={Boolean(busyKey)}
          className="p-1.5 rounded-xl text-gray-400 hover:text-gray-700 hover:bg-white transition-colors cursor-pointer shrink-0 disabled:opacity-50"
          title="Dismiss pop-up for current alerts"
          aria-label="Dismiss pop-up for current alerts"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Top items */}
      <div className="divide-y divide-gray-100 max-h-64 overflow-y-auto px-4">
        {displayItems.map((item) => {
          const isBusy = busyKey === item.alertKey;
          return (
            <div key={item.alertKey} className="py-3 space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-gray-900 truncate">
                    {item.title}
                  </p>
                  <p className="text-[11px] text-gray-600 mt-0.5 line-clamp-2">
                    {item.subtitle}
                  </p>
                  {item.timestampLabel && (
                    <p className="text-[10px] text-gray-400 flex items-center gap-1 mt-0.5">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span className="truncate">{item.timestampLabel}</span>
                    </p>
                  )}
                </div>
                <span
                  className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                    item.severity === "danger"
                      ? "bg-red-50 text-red-700 border-red-200"
                      : item.severity === "warning"
                        ? "bg-amber-50 text-amber-800 border-amber-200"
                        : "bg-blue-50 text-blue-700 border-blue-200"
                  }`}
                >
                  {item.badgeLabel}
                </span>
              </div>

              <div className="flex items-center justify-end gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={Boolean(busyKey)}
                  onClick={() => handleRespondAction(item, "dismissed")}
                  className="text-[11px] font-medium text-gray-500 hover:text-gray-800 px-2 py-1 rounded-lg hover:bg-gray-100 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isBusy ? "Saving..." : "Dismiss"}
                </button>
                <button
                  type="button"
                  disabled={Boolean(busyKey)}
                  onClick={() => handleRespondAction(item, "acknowledged")}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-2.5 py-1 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Check className="w-3 h-3" />
                  {isBusy ? "Saving..." : "Acknowledge"}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer */}
      <div className="px-4 py-3 bg-gray-50/80 border-t border-gray-100 flex items-center justify-between gap-2">
        <span className="text-[11px] text-gray-500">
          {remainingCount > 0
            ? `+${remainingCount} more unread alert${remainingCount === 1 ? "" : "s"}`
            : "Persists responses across sessions"}
        </span>
        <Link
          href="/admin/dashboard/alerts"
          className="inline-flex items-center gap-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold px-3.5 py-1.5 shadow-xs transition-colors"
        >
          Open Alerts
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>
    </aside>
  );
}
