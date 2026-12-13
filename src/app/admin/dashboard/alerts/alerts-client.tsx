"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  BellRing,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  MessageSquarePlus,
  RefreshCw,
  ShieldAlert,
  TrendingDown,
  Truck,
  UserX,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  AdminAlertCardGroup,
  AdminAlertCategory,
  AdminAlertItem,
  AdminAlertResponseAction,
  AdminAlertsOverview,
} from "@/lib/admin-alerts";
import { alertsService } from "@/lib/alerts-service";
import { shipmentService } from "@/lib/shipment-service";

type AlertStatusFilter = "all" | "unread" | "responded";

interface CategoryVisualConfig {
  icon: React.ComponentType<{ className?: string }>;
  iconClasses: string;
  accentPillClasses: string;
}

const CATEGORY_VISUALS: Record<AdminAlertCategory, CategoryVisualConfig> = {
  automation_no_update: {
    icon: Truck,
    iconClasses: "bg-orange-50 text-orange-600 border-orange-200",
    accentPillClasses: "bg-orange-50 text-orange-700 border-orange-200",
  },
  pending_profit: {
    icon: AlertCircle,
    iconClasses: "bg-amber-50 text-amber-600 border-amber-200",
    accentPillClasses: "bg-amber-50 text-amber-800 border-amber-200",
  },
  zero_negative_profit: {
    icon: TrendingDown,
    iconClasses: "bg-red-50 text-red-600 border-red-200",
    accentPillClasses: "bg-red-50 text-red-700 border-red-200",
  },
  inactive_customer: {
    icon: UserX,
    iconClasses: "bg-slate-100 text-slate-700 border-slate-200",
    accentPillClasses: "bg-slate-100 text-slate-700 border-slate-200",
  },
  profit_period: {
    icon: BarChart3,
    iconClasses: "bg-indigo-50 text-indigo-600 border-indigo-200",
    accentPillClasses: "bg-indigo-50 text-indigo-700 border-indigo-200",
  },
};

const SEVERITY_BADGE_CLASSES: Record<AdminAlertItem["severity"], string> = {
  danger: "bg-red-50 text-red-700 border-red-200",
  warning: "bg-amber-50 text-amber-800 border-amber-200",
  info: "bg-blue-50 text-blue-700 border-blue-200",
};

interface AlertCardProps {
  group: AdminAlertCardGroup;
  filter: AlertStatusFilter;
  isHighlighted: boolean;
  busyKey: string | null;
  syncingShipmentId: string | null;
  openNoteKey: string | null;
  noteDraft: string;
  onToggleNote: (alertKey: string, initialNote?: string | null) => void;
  onChangeNoteDraft: (val: string) => void;
  onRespond: (
    item: AdminAlertItem,
    action: AdminAlertResponseAction,
    note?: string
  ) => Promise<void>;
  onSyncShipment: (item: AdminAlertItem) => Promise<void>;
}

function AlertCategoryCard({
  group,
  filter,
  isHighlighted,
  busyKey,
  syncingShipmentId,
  openNoteKey,
  noteDraft,
  onToggleNote,
  onChangeNoteDraft,
  onRespond,
  onSyncShipment,
}: AlertCardProps) {
  const visual = CATEGORY_VISUALS[group.category];
  const Icon = visual.icon;

  const filteredItems = group.items.filter((item) => {
    if (filter === "unread") return !item.isResponded;
    if (filter === "responded") return item.isResponded;
    return true;
  });

  return (
    <section
      id={group.category}
      className={`bg-white rounded-3xl p-5 sm:p-6 border shadow-xs space-y-4 scroll-mt-6 transition-all ${
        isHighlighted
          ? "border-orange-400 ring-2 ring-orange-200 shadow-md"
          : "border-gray-100"
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-gray-100">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`w-10 h-10 rounded-2xl border flex items-center justify-center shrink-0 ${visual.iconClasses}`}
          >
            <Icon className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-gray-900">{group.title}</h2>
            <p className="text-xs text-gray-500 mt-0.5">{group.description}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span
            className={`px-2.5 py-1 rounded-full text-xs font-semibold border tabular-nums ${
              group.unreadCount > 0
                ? visual.accentPillClasses
                : "bg-emerald-50 text-emerald-700 border-emerald-200"
            }`}
          >
            {group.unreadCount} unread
          </span>
          <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-gray-50 text-gray-600 border border-gray-200 tabular-nums">
            {group.totalCount} total
          </span>
        </div>
      </div>

      {filteredItems.length === 0 ? (
        <div className="flex items-center gap-2.5 rounded-2xl bg-emerald-50/60 border border-emerald-100 px-4 py-3 text-xs sm:text-sm text-emerald-800">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>
            {group.items.length === 0
              ? group.emptyMessage
              : filter === "unread"
                ? "All alerts in this category have been responded to."
                : "No responded alerts in this category yet."}
          </span>
        </div>
      ) : (
        <div className="divide-y divide-gray-100">
          {filteredItems.map((item) => {
            const isBusy = busyKey === item.alertKey;
            const isSyncing = Boolean(
              item.shipmentId && syncingShipmentId === item.shipmentId
            );
            const showNoteBox = openNoteKey === item.alertKey;

            return (
              <div
                key={item.alertKey}
                className={`py-3.5 first:pt-1 last:pb-1 transition-colors rounded-xl ${
                  item.isResponded ? "opacity-80" : ""
                }`}
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={item.targetUrl}
                        className="text-sm font-bold text-gray-900 hover:text-orange-600 transition-colors break-words"
                      >
                        {item.title}
                      </Link>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                          SEVERITY_BADGE_CLASSES[item.severity]
                        }`}
                      >
                        {item.badgeLabel}
                      </span>
                      {item.isResponded ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          <Check className="w-3 h-3" />
                          {item.responseAction
                            ? item.responseAction.charAt(0).toUpperCase() +
                              item.responseAction.slice(1)
                            : "Responded"}
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-orange-500 text-white">
                          Unread
                        </span>
                      )}
                    </div>

                    <p className="text-xs font-medium text-gray-700">
                      {item.subtitle}
                    </p>
                    <p className="text-xs text-gray-500 break-words">
                      {item.detailLine}
                    </p>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-[11px] text-gray-500">
                      {item.timestampLabel && (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3 text-gray-400" />
                          {item.timestampLabel}
                        </span>
                      )}
                      {item.respondedAt && (
                        <span className="inline-flex items-center gap-1 text-emerald-700">
                          <CheckCircle2 className="w-3 h-3" />
                          Responded: {item.respondedAt} IST
                        </span>
                      )}
                      {item.responseNote && (
                        <span className="text-gray-600 italic">
                          Note: &ldquo;{item.responseNote}&rdquo;
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {item.canSync && item.shipmentId && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isSyncing || isBusy}
                        onClick={() => onSyncShipment(item)}
                        className="rounded-xl bg-white text-xs h-8 px-3"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 mr-1.5 text-orange-500 ${
                            isSyncing ? "animate-spin" : ""
                          }`}
                        />
                        {isSyncing ? "Syncing..." : "Sync Now"}
                      </Button>
                    )}

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onToggleNote(item.alertKey, item.responseNote)}
                      className="rounded-xl bg-white text-xs h-8 px-2.5 text-gray-600"
                      title="Add or update response note"
                    >
                      <MessageSquarePlus className="w-3.5 h-3.5 mr-1" />
                      Note
                    </Button>

                    {!item.isResponded && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => onRespond(item, "acknowledged")}
                        className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-8 px-3"
                      >
                        <Check className="w-3.5 h-3.5 mr-1" />
                        {isBusy ? "Saving..." : "Acknowledge"}
                      </Button>
                    )}

                    {item.isResponded && item.responseAction !== "resolved" && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => onRespond(item, "resolved")}
                        className="rounded-xl bg-white text-xs h-8 px-3 text-emerald-700 border-emerald-200 hover:bg-emerald-50"
                      >
                        Mark Resolved
                      </Button>
                    )}

                    <Link
                      href={item.targetUrl}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white hover:border-orange-300 hover:text-orange-600 text-gray-700 text-xs font-semibold h-8 px-3 transition-colors"
                    >
                      {item.actionLabel}
                      <ExternalLink className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                </div>

                {showNoteBox && (
                  <div className="mt-3 flex flex-col sm:flex-row items-stretch sm:items-center gap-2 bg-orange-50/50 border border-orange-100 rounded-2xl p-3">
                    <input
                      type="text"
                      value={noteDraft}
                      onChange={(e) => onChangeNoteDraft(e.target.value)}
                      placeholder="Add optional response or follow-up note..."
                      className="flex-1 rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-900 focus:border-orange-500 focus:outline-none"
                    />
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => onRespond(item, "acknowledged", noteDraft)}
                        className="rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs h-8 px-3"
                      >
                        Save Response
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => onToggleNote(item.alertKey)}
                        className="rounded-xl bg-white text-xs h-8 px-3"
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function AlertsClient({
  initialData,
}: {
  initialData: AdminAlertsOverview | null;
}) {
  const [data, setData] = useState<AdminAlertsOverview | null>(initialData);
  const [loading, setLoading] = useState(!initialData);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<AlertStatusFilter>("all");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [syncingShipmentId, setSyncingShipmentId] = useState<string | null>(null);
  const [openNoteKey, setOpenNoteKey] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [focusedCard, setFocusedCard] = useState<AdminAlertCategory | null>(null);

  const loadOverview = useCallback(async (showSpinner = true) => {
    if (showSpinner) setLoading(true);
    try {
      const fresh = await alertsService.getAlertsOverview();
      setData(fresh);
      setLoadError(null);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Failed to load alerts overview.";
      setLoadError(msg);
      toast.error(msg);
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview(!initialData);
  }, [loadOverview, initialData]);

  useEffect(() => {
    if (!data || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const candidate = (params.get("card") || window.location.hash.replace(/^#/, "")).trim();
    const validCategories: AdminAlertCategory[] = [
      "automation_no_update",
      "pending_profit",
      "zero_negative_profit",
      "inactive_customer",
      "profit_period",
    ];
    if (!validCategories.includes(candidate as AdminAlertCategory)) return;

    const targetCategory = candidate as AdminAlertCategory;
    setFocusedCard(targetCategory);

    const scrollTimer = window.setTimeout(() => {
      document.getElementById(targetCategory)?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }, 80);

    const clearHighlightTimer = window.setTimeout(() => {
      setFocusedCard((prev) => (prev === targetCategory ? null : prev));
    }, 3500);

    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearHighlightTimer);
    };
  }, [data]);

  const handleToggleNote = (alertKey: string, initialNote?: string | null) => {
    if (openNoteKey === alertKey) {
      setOpenNoteKey(null);
      setNoteDraft("");
      return;
    }
    setOpenNoteKey(alertKey);
    setNoteDraft(initialNote || "");
  };

  const handleRespond = async (
    item: AdminAlertItem,
    action: AdminAlertResponseAction,
    note?: string
  ) => {
    setBusyKey(item.alertKey);
    try {
      await alertsService.respondToAlert(item.alertKey, {
        alertType: item.category,
        action,
        note,
      });
      toast.success("Alert response saved.");
      setOpenNoteKey(null);
      setNoteDraft("");
      await loadOverview(false);
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Failed to save alert response."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleSyncShipment = async (item: AdminAlertItem) => {
    if (!item.shipmentId) return;
    setSyncingShipmentId(item.shipmentId);
    try {
      await shipmentService.syncTracking(item.shipmentId);
      await alertsService.respondToAlert(item.alertKey, {
        alertType: item.category,
        action: "synced",
        note: "Manual carrier sync triggered from Alerts page",
      });
      toast.success(`Synced tracking for ${item.trackingId || item.title}.`);
      await loadOverview(false);
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Carrier tracking sync failed."
      );
    } finally {
      setSyncingShipmentId(null);
    }
  };

  const cardGroups: AdminAlertCardGroup[] = data
    ? [
        data.cards.automationNoUpdate,
        data.cards.pendingProfit,
        data.cards.zeroNegativeProfit,
        data.cards.inactiveCustomers,
        data.cards.profitPeriod,
      ]
    : [];

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
            <ShieldAlert className="w-6 h-6 text-orange-500" />
            Alerts Center
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Monitor shipment automation stalls (&gt;{data?.thresholds.noUpdateHours ?? 24}h), pending profit decisions, zero/loss shipments, inactive customers, and profit period shifts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex rounded-xl bg-white border border-gray-200 p-1">
            {(
              [
                { id: "all", label: "All" },
                { id: "unread", label: "Unread" },
                { id: "responded", label: "Responded" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  filter === tab.id
                    ? "bg-orange-500 text-white shadow-xs"
                    : "text-gray-600 hover:text-gray-900"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => loadOverview(true)}
            disabled={loading}
            className="bg-white rounded-xl h-9"
          >
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Summary Strip */}
      {data && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-gray-500">Unread Alerts</p>
              <p className="text-2xl font-bold text-orange-600 mt-1 tabular-nums">
                {data.summary.unreadAlerts}
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5">Awaiting response</p>
            </div>
            <div className="w-10 h-10 rounded-2xl bg-orange-50 text-orange-600 flex items-center justify-center shrink-0">
              <BellRing className="w-5 h-5" />
            </div>
          </div>

          <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-gray-500">Automation Stalls</p>
              <p className="text-2xl font-bold text-gray-900 mt-1 tabular-nums">
                {data.summary.unreadAutomationCount}
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5">&gt;24h without update</p>
            </div>
            <div className="w-10 h-10 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
          </div>

          <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-gray-500">Total Flagged</p>
              <p className="text-2xl font-bold text-gray-900 mt-1 tabular-nums">
                {data.summary.totalAlerts}
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5">Across all 5 cards</p>
            </div>
            <div className="w-10 h-10 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
          </div>

          <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-gray-500">Responded</p>
              <p className="text-2xl font-bold text-emerald-600 mt-1 tabular-nums">
                {data.summary.respondedAlerts}
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5">
                Checked {data.generatedAt} IST
              </p>
            </div>
            <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          </div>
        </div>
      )}

      {/* Inline Error Banner */}
      {loadError && (
        <div className="rounded-2xl border border-red-200 bg-red-50/90 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-red-800">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{loadError}</span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => loadOverview(true)}
            className="bg-white border-red-200 text-red-700 hover:bg-red-100 rounded-xl h-8 text-xs"
          >
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
            Retry
          </Button>
        </div>
      )}

      {/* 5 Alert Cards */}
      {loading && !data ? (
        <div className="space-y-4 animate-pulse">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="bg-white rounded-3xl p-6 border border-gray-100 h-36" />
          ))}
        </div>
      ) : (
        <div className="space-y-6">
          {cardGroups.map((group) => (
            <AlertCategoryCard
              key={group.category}
              group={group}
              filter={filter}
              isHighlighted={focusedCard === group.category}
              busyKey={busyKey}
              syncingShipmentId={syncingShipmentId}
              openNoteKey={openNoteKey}
              noteDraft={noteDraft}
              onToggleNote={handleToggleNote}
              onChangeNoteDraft={setNoteDraft}
              onRespond={handleRespond}
              onSyncShipment={handleSyncShipment}
            />
          ))}
        </div>
      )}
    </div>
  );
}
