"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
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
import { AdminAlertItem, AdminAlertsOverview } from "@/lib/admin-alerts";
import { alertsService } from "@/lib/alerts-service";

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

export function AdminAlertsPopup() {
  const pathname = usePathname();
  const [overview, setOverview] = useState<AdminAlertsOverview | null>(null);
  const [dismissedKeys, setDismissedKeys] = useState<Set<string>>(new Set());
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const loadAlerts = useCallback(async () => {
    try {
      const data = await alertsService.getAlertsOverview();
      setOverview(data);
      setDismissedKeys(new Set(Object.keys(readDismissedPopupMap())));
    } catch {
      // Fail quietly so background alerts polling never blocks the shell
    }
  }, []);

  useEffect(() => {
    setDismissedKeys(new Set(Object.keys(readDismissedPopupMap())));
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

    const handleAlertsUpdated = () => {
      loadAlerts();
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("ksr-alerts-updated", handleAlertsUpdated);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("ksr-alerts-updated", handleAlertsUpdated);
    };
  }, [loadAlerts]);

  const visibleAlerts = useMemo<AdminAlertItem[]>(() => {
    if (!overview?.popupAlerts) return [];
    return overview.popupAlerts.filter(
      (item) => !item.isResponded && !dismissedKeys.has(item.alertKey)
    );
  }, [overview, dismissedKeys]);

  // Suppress floating popup while actively working inside /admin/dashboard/alerts
  if (pathname?.startsWith("/admin/dashboard/alerts")) {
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

  const handleDismissKeys = (keys: string[]) => {
    persistDismissedPopupKeys(keys);
    setDismissedKeys((prev) => {
      const next = new Set(prev);
      for (const k of keys) next.add(k);
      return next;
    });
  };

  const handleAcknowledge = async (item: AdminAlertItem) => {
    if (busyKey) return;
    setBusyKey(item.alertKey);
    try {
      await alertsService.respondToAlert(item.alertKey, {
        alertType: item.category,
        action: "acknowledged",
      });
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
          onClick={() => handleDismissKeys(visibleAlerts.map((v) => v.alertKey))}
          className="p-1.5 rounded-xl text-gray-400 hover:text-gray-700 hover:bg-white transition-colors cursor-pointer shrink-0"
          title="Dismiss pop-up for current alerts"
          aria-label="Dismiss pop-up for current alerts"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Top items */}
      <div className="divide-y divide-gray-100 max-h-64 overflow-y-auto px-4">
        {displayItems.map((item) => (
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
                onClick={() => handleDismissKeys([item.alertKey])}
                className="text-[11px] font-medium text-gray-500 hover:text-gray-800 px-2 py-1 rounded-lg hover:bg-gray-100 transition-colors cursor-pointer"
              >
                Dismiss
              </button>
              <button
                type="button"
                disabled={busyKey === item.alertKey}
                onClick={() => handleAcknowledge(item)}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-2.5 py-1 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                <Check className="w-3 h-3" />
                {busyKey === item.alertKey ? "Saving..." : "Acknowledge"}
              </button>
            </div>
          </div>
        ))}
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
