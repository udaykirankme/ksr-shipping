import { prisma } from "@/lib/db";
import { CUSTOMER_TAG_THRESHOLDS } from "@/lib/customer-identity";
import { formatBusinessDate, formatBusinessDateTime } from "@/lib/datetime";
import { isCancelledOrReturnedStatus } from "@/lib/courier/normalization";
import { getTrackingMode } from "@/lib/courier/registry";
import {
  DEFAULT_TRACKING_ALERT_THRESHOLDS,
  TRACKING_ALERT_SETTING_KEYS,
  evaluateTrackingAlert,
  formatAlertAgeText,
  parseTrackingAlertThresholds,
} from "@/lib/courier/tracking-alerts";
import {
  FinancialShipmentRow,
  buildDataQualityDiagnostics,
  buildReportsOverviewDashboard,
  round2,
} from "@/lib/financial-reports";
import { formatCurrency } from "@/lib/format";
import {
  AdminAlertCardGroup,
  AdminAlertCategory,
  AdminAlertItem,
  AdminAlertsOverview,
} from "@/lib/admin-alerts";

function sanitizeKeyPart(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function formatInr(val: number): string {
  return formatCurrency(Math.round(val));
}

function isCarrierHistoryCheckpoint(entry: {
  status?: string | null;
  updated_by?: string | null;
}): boolean {
  const status = (entry.status || "").trim().toLowerCase();
  return status !== "" && status !== "shipment created";
}

function makeCardGroup(
  category: AdminAlertCategory,
  title: string,
  description: string,
  emptyMessage: string,
  items: AdminAlertItem[]
): AdminAlertCardGroup {
  const respondedCount = items.filter((i) => i.isResponded).length;
  const totalCount = items.length;
  const unreadCount = totalCount - respondedCount;
  return {
    category,
    title,
    description,
    emptyMessage,
    totalCount,
    unreadCount,
    respondedCount,
    items,
  };
}

interface SavedAlertResponseRow {
  alert_key: string;
  alert_type: string;
  action: string;
  note: string | null;
  responded_at: Date;
}

async function fetchSavedAlertResponses(): Promise<SavedAlertResponseRow[]> {
  const delegate = (prisma as unknown as {
    adminAlertResponse?: { findMany: () => Promise<SavedAlertResponseRow[]> };
  }).adminAlertResponse;

  if (delegate && typeof delegate.findMany === "function") {
    try {
      return await delegate.findMany();
    } catch (err) {
      console.error("[AdminAlerts] Prisma adminAlertResponse.findMany failed, falling back to SQL:", err);
    }
  }

  try {
    return await prisma.$queryRaw<SavedAlertResponseRow[]>`
      SELECT alert_key, alert_type, action, note, responded_at
      FROM "admin_alert_responses"
    `;
  } catch (err) {
    console.error("[AdminAlerts] SQL read from admin_alert_responses failed:", err);
    return [];
  }
}

export async function saveAdminAlertResponse(params: {
  alertKey: string;
  alertType: string;
  action: string;
  note: string | null;
  respondedBy: string | null;
}): Promise<SavedAlertResponseRow> {
  const { alertKey, alertType, action, note, respondedBy } = params;
  const now = new Date();
  const delegate = (prisma as unknown as {
    adminAlertResponse?: {
      upsert: (args: Record<string, unknown>) => Promise<SavedAlertResponseRow>;
    };
  }).adminAlertResponse;

  if (delegate && typeof delegate.upsert === "function") {
    return delegate.upsert({
      where: { alert_key: alertKey },
      create: {
        alert_key: alertKey,
        alert_type: alertType,
        action,
        note,
        responded_by: respondedBy,
        responded_at: now,
      },
      update: {
        alert_type: alertType,
        action,
        note,
        responded_by: respondedBy,
        responded_at: now,
      },
    });
  }

  const rows = await prisma.$queryRaw<SavedAlertResponseRow[]>`
    INSERT INTO "admin_alert_responses" ("alert_key", "alert_type", "action", "note", "responded_by", "responded_at")
    VALUES (${alertKey}, ${alertType}, ${action}, ${note}, ${respondedBy}::uuid, ${now})
    ON CONFLICT ("alert_key") DO UPDATE SET
      "alert_type" = EXCLUDED."alert_type",
      "action" = EXCLUDED."action",
      "note" = EXCLUDED."note",
      "responded_by" = EXCLUDED."responded_by",
      "responded_at" = EXCLUDED."responded_at"
    RETURNING alert_key, alert_type, action, note, responded_at
  `;

  if (!rows[0]) {
    throw new Error("Failed to persist alert response");
  }
  return rows[0];
}

export async function loadAdminAlertsOverview(): Promise<AdminAlertsOverview> {
  const nowMs = Date.now();
  const [
    settingRows,
    activeTrackingCandidates,
    financialShipments,
    customers,
    savedResponses,
  ] = await Promise.all([
    prisma.systemSetting.findMany({
      where: {
        key: {
          in: [
            TRACKING_ALERT_SETTING_KEYS.domesticNoDataDays,
            TRACKING_ALERT_SETTING_KEYS.internationalNoDataDays,
            TRACKING_ALERT_SETTING_KEYS.stalledTransitDays,
          ],
        },
      },
    }),
    prisma.shipment.findMany({
      where: {
        is_active: true,
        current_status: { not: "Delivered" },
        official_tracking_id: { not: null },
        service: { not: null },
      },
      select: {
        id: true,
        tracking_id: true,
        official_tracking_id: true,
        service: true,
        shipment_type: true,
        current_status: true,
        sender_name: true,
        receiver_name: true,
        sender_city: true,
        receiver_city: true,
        destination: true,
        receiver_pincode: true,
        created_at: true,
        updated_at: true,
        history: {
          orderBy: [{ occurred_at: "desc" }, { created_at: "desc" }],
          select: {
            status: true,
            occurred_at: true,
            updated_by: true,
          },
        },
      },
    }),
    prisma.shipment.findMany({
      where: { is_active: true },
      select: {
        id: true,
        tracking_id: true,
        official_tracking_id: true,
        booked_date: true,
        created_at: true,
        shipment_type: true,
        service: true,
        sender_name: true,
        sender_phone: true,
        sender_city: true,
        origin: true,
        customer_id: true,
        receiver_name: true,
        receiver_phone: true,
        receiver_city: true,
        destination: true,
        weight: true,
        received_amount: true,
        paid_amount: true,
        miscellaneous_charges: true,
        profit: true,
        profit_decision: true,
        current_status: true,
      },
      orderBy: [{ booked_date: "desc" }, { created_at: "desc" }],
    }),
    prisma.customer.findMany({
      select: {
        id: true,
        name: true,
        mobile: true,
        city: true,
        email: true,
      },
      orderBy: [{ name: "asc" }],
    }),
    fetchSavedAlertResponses(),
  ]);

  const settingsMap = settingRows.reduce<Record<string, string>>((acc, row) => {
    acc[row.key] = row.value;
    return acc;
  }, {});
  const thresholds = parseTrackingAlertThresholds(settingsMap);
  const responseMap = new Map(savedResponses.map((r) => [r.alert_key, r]));

  const annotateResponse = (
    item: Omit<
      AdminAlertItem,
      "isResponded" | "respondedAt" | "responseAction" | "responseNote"
    >
  ): AdminAlertItem => {
    const resp = responseMap.get(item.alertKey);
    return {
      ...item,
      isResponded: Boolean(resp),
      respondedAt: resp ? formatBusinessDateTime(resp.responded_at) : null,
      responseAction: resp?.action ?? null,
      responseNote: resp?.note ?? null,
    };
  };

  // 1. Shipment Automation / No-Update Alerts (> 24h)
  const automationRaw: Array<
    Omit<
      AdminAlertItem,
      "isResponded" | "respondedAt" | "responseAction" | "responseNote"
    > & { sortAgeMs: number }
  > = [];

  for (const s of activeTrackingCandidates) {
    const mode = getTrackingMode(s.service);
    if (mode !== "trackingmore" && mode !== "delhivery_direct" && mode !== "shadowfax_direct") continue;
    const officialId = (s.official_tracking_id || "").trim();
    if (!officialId) continue;
    const statusLower = (s.current_status || "").trim().toLowerCase();
    const hasDeliveredEvent = (s.history || []).some(
      (h) => (h.status || "").trim().toLowerCase() === "delivered"
    );
    if (
      statusLower === "delivered" ||
      hasDeliveredEvent ||
      isCancelledOrReturnedStatus(s.current_status)
    ) {
      continue;
    }

    if (mode === "trackingmore") {
      const evaluated = evaluateTrackingAlert(s, thresholds, nowMs);
      if (!evaluated) continue;

      const latestIso = evaluated.latestCheckpointAt;
      const stateToken = latestIso
        ? String(new Date(latestIso).getTime())
        : `init_${new Date(s.created_at).getTime()}`;
      const lastTimestampSource = latestIso || s.created_at;
      const istLabel = formatBusinessDateTime(lastTimestampSource);
      const destinationText =
        s.destination || s.receiver_city || s.shipment_type || "Destination";

      automationRaw.push({
        alertKey: `auto__${s.id}__${stateToken}`,
        category: "automation_no_update",
        severity: evaluated.alertType === "no_data" ? "danger" : "warning",
        title: `${s.tracking_id} · ${(s.service || "Carrier").toUpperCase()}`,
        subtitle: `${evaluated.badgeLabel} (${evaluated.ageText})`,
        badgeLabel: evaluated.badgeLabel,
        detailLine: `Official: ${officialId} · ${s.sender_name || "Sender"} → ${
          s.receiver_name || "Receiver"
        } (${destinationText}) · Status: ${s.current_status}`,
        timestampLabel: `${latestIso ? "Last update" : "Created"}: ${istLabel} IST`,
        targetUrl: `/admin/dashboard/shipments/${s.id}`,
        actionLabel: "Open Shipment",
        shipmentId: s.id,
        trackingId: s.tracking_id,
        officialTrackingId: officialId,
        carrier: (s.service || "").toUpperCase(),
        canSync: true,
        ageHours: Math.round(evaluated.ageMs / (1000 * 60 * 60)),
        sortAgeMs: evaluated.ageMs,
      });
      continue;
    }

    // Direct carrier mode (Delhivery / Shadowfax): surface >24h no-update stalls cleanly without altering sync logic
    const checkpoints = (s.history || [])
      .filter(isCarrierHistoryCheckpoint)
      .map((h) => ({ ...h, occurredMs: new Date(h.occurred_at).getTime() }))
      .filter((h) => !Number.isNaN(h.occurredMs) && h.occurredMs > 0)
      .sort((a, b) => b.occurredMs - a.occurredMs);

    const latestMs =
      checkpoints.length > 0 ? checkpoints[0].occurredMs : new Date(s.created_at).getTime();
    if (Number.isNaN(latestMs) || latestMs <= 0) continue;

    const ageMs = nowMs - latestMs;
    const minHoursMs = Math.max(24, thresholds.stalledTransitDays * 24) * 60 * 60 * 1000;
    if (ageMs < minHoursMs) continue;

    const alertType = checkpoints.length === 0 ? "no_data" : "stalled";
    const badgeLabel =
      alertType === "no_data" ? "No Tracking Data" : "Stalled > 24h";
    const ageText = formatAlertAgeText(alertType, ageMs);
    const stateToken =
      checkpoints.length > 0
        ? String(checkpoints[0].occurredMs)
        : `init_${new Date(s.created_at).getTime()}`;
    const istLabel = formatBusinessDateTime(new Date(latestMs));
    const destinationText =
      s.destination || s.receiver_city || s.shipment_type || "Destination";

    const defaultCarrierLabel = mode === "shadowfax_direct" ? "Shadowfax" : "Delhivery";

    automationRaw.push({
      alertKey: `auto__${s.id}__${stateToken}`,
      category: "automation_no_update",
      severity: alertType === "no_data" ? "danger" : "warning",
      title: `${s.tracking_id} · ${(s.service || defaultCarrierLabel).toUpperCase()}`,
      subtitle: `${badgeLabel} (${ageText})`,
      badgeLabel,
      detailLine: `AWB: ${officialId} · ${s.sender_name || "Sender"} → ${
        s.receiver_name || "Receiver"
      } (${destinationText}) · Status: ${s.current_status}`,
      timestampLabel: `${
        checkpoints.length > 0 ? "Last update" : "Created"
      }: ${istLabel} IST`,
      targetUrl: `/admin/dashboard/shipments/${s.id}`,
      actionLabel: "Open Shipment",
      shipmentId: s.id,
      trackingId: s.tracking_id,
      officialTrackingId: officialId,
      carrier: (s.service || defaultCarrierLabel).toUpperCase(),
      canSync: true,
      ageHours: Math.round(ageMs / (1000 * 60 * 60)),
      sortAgeMs: ageMs,
    });
  }

  automationRaw.sort((a, b) => b.sortAgeMs - a.sortAgeMs);
  const automationItems = automationRaw.map(({ sortAgeMs: _omit, ...rest }) =>
    annotateResponse(rest)
  );

  // Reuse Data Quality & Reports Overview diagnostics cleanly
  const rowsForReports = financialShipments as FinancialShipmentRow[];
  const quality = buildDataQualityDiagnostics(rowsForReports, customers);
  const overview = buildReportsOverviewDashboard(rowsForReports, "this-month");

  // 2. Pending Profit Decisions
  const pendingProfitItems = quality.pendingProfitShipments.map((s) =>
    annotateResponse({
      alertKey: `pending__${s.id}__${sanitizeKeyPart(s.current_status)}`,
      category: "pending_profit",
      severity: "warning",
      title: `${s.tracking_id} · ${s.current_status}`,
      subtitle: "Cancelled / returned shipment awaiting profit confirmation",
      badgeLabel: "Pending Decision",
      detailLine: `${s.sender_name} · ${s.service} · Revenue ${formatInr(
        s.revenue
      )} · Current profit ${formatInr(s.profit)}`,
      timestampLabel: `Booked: ${formatBusinessDate(s.booked_date)} (IST)`,
      targetUrl: `/admin/dashboard/shipments/${s.id}`,
      actionLabel: "Review Profit",
      shipmentId: s.id,
      trackingId: s.tracking_id,
      profit: s.profit,
    })
  );

  // 3. Zero or Negative Profit Shipments
  const zeroNegativeItems = quality.zeroOrNegativeProfitShipments.map((s) =>
    annotateResponse({
      alertKey: `zeroprofit__${s.id}__${Math.round(round2(s.profit) * 100)}`,
      category: "zero_negative_profit",
      severity: s.profit < 0 ? "danger" : "warning",
      title: `${s.tracking_id} · ${s.profit < 0 ? "Loss" : "Zero Profit"} (${formatInr(
        s.profit
      )})`,
      subtitle: `${s.sender_name} · ${s.service}`,
      badgeLabel: s.profit < 0 ? "Negative Profit" : "₹0 Profit",
      detailLine: `Revenue: ${formatInr(s.revenue)} · Status: ${s.current_status}`,
      timestampLabel: `Booked: ${formatBusinessDate(s.booked_date)} (IST)`,
      targetUrl: `/admin/dashboard/shipments/${s.id}`,
      actionLabel: "Inspect Financials",
      shipmentId: s.id,
      trackingId: s.tracking_id,
      profit: s.profit,
    })
  );

  // 4. Inactive Customers (6+ Months)
  const inactiveCustomerItems = quality.inactiveCustomers.map((c) =>
    annotateResponse({
      alertKey: `inactive__${c.id}__${c.lastShipmentDate.slice(0, 10)}`,
      category: "inactive_customer",
      severity: "info",
      title: c.name,
      subtitle: `${c.shipments} lifetime ${
        c.shipments === 1 ? "order" : "orders"
      } · ${formatInr(c.totalRevenue)} revenue`,
      badgeLabel: `${CUSTOMER_TAG_THRESHOLDS.INACTIVE_MONTHS}m+ Inactive`,
      detailLine: `Mobile: ${c.mobile}${c.city ? ` · ${c.city}` : ""}`,
      timestampLabel: `Last shipment: ${formatBusinessDate(c.lastShipmentDate)} (IST)`,
      targetUrl: `/admin/dashboard/reports/customers/${c.id}`,
      actionLabel: "View Customer",
      customerId: c.id,
    })
  );

  // 5. Profit / Period Alerts
  const profitPeriodItems: AdminAlertItem[] = [];
  const { thisMonth, lastMonth, sameMonthLastYear, vsLastMonth, vsLastYear } =
    overview.periodComparison;

  if (thisMonth.metrics.shipments > 0 && thisMonth.metrics.profit <= 0) {
    profitPeriodItems.push(
      annotateResponse({
        alertKey: `period__neg__${thisMonth.month}__${Math.round(thisMonth.metrics.profit)}`,
        category: "profit_period",
        severity: "danger",
        title: `${thisMonth.windowLabel}: Non-positive Period Profit`,
        subtitle: `Net profit is ${formatInr(thisMonth.metrics.profit)} across ${
          thisMonth.metrics.shipments
        } shipments`,
        badgeLabel: "Period Loss",
        detailLine: `Revenue: ${formatInr(thisMonth.metrics.revenue)} · Cost: ${formatInr(
          thisMonth.metrics.cost
        )}`,
        timestampLabel: `${thisMonth.windowLabel} (IST)`,
        targetUrl: `/admin/dashboard/reports/financials/${thisMonth.month}`,
        actionLabel: "Open Month Detail",
      })
    );
  }

  if (
    vsLastYear.hasPriorYear &&
    vsLastYear.profitGrowthPct !== null &&
    vsLastYear.profitGrowthPct < 0
  ) {
    profitPeriodItems.push(
      annotateResponse({
        alertKey: `period__yoy__${thisMonth.month}__${thisMonth.endDay}__${Math.round(
          vsLastYear.profitGrowthPct
        )}`,
        category: "profit_period",
        severity: "danger",
        title: `YoY Profit Drop: ${thisMonth.windowLabel}`,
        subtitle: `Down ${Math.abs(
          vsLastYear.profitGrowthPct
        )}% vs ${sameMonthLastYear.windowLabel}`,
        badgeLabel: `YoY ${vsLastYear.profitGrowthPct}%`,
        detailLine: `${thisMonth.windowLabel}: ${formatInr(
          thisMonth.metrics.profit
        )} vs ${sameMonthLastYear.windowLabel}: ${formatInr(
          sameMonthLastYear.metrics.profit
        )}`,
        timestampLabel: `${thisMonth.windowLabel} vs ${sameMonthLastYear.windowLabel} (IST)`,
        targetUrl: `/admin/dashboard/reports/financials/${thisMonth.month}`,
        actionLabel: "View YoY Report",
      })
    );
  }

  if (
    thisMonth.metrics.shipments > 0 &&
    lastMonth.metrics.shipments > 0 &&
    vsLastMonth.profitGrowthPct !== null &&
    vsLastMonth.profitGrowthPct <= -15
  ) {
    profitPeriodItems.push(
      annotateResponse({
        alertKey: `period__mom__${thisMonth.month}__${thisMonth.endDay}__${Math.round(
          vsLastMonth.profitGrowthPct
        )}`,
        category: "profit_period",
        severity: "warning",
        title: `MoM Profit Decline: ${thisMonth.windowLabel}`,
        subtitle: `Down ${Math.abs(
          vsLastMonth.profitGrowthPct
        )}% compared to ${lastMonth.windowLabel}`,
        badgeLabel: `MoM ${vsLastMonth.profitGrowthPct}%`,
        detailLine: `${thisMonth.windowLabel}: ${formatInr(
          thisMonth.metrics.profit
        )} vs ${lastMonth.windowLabel}: ${formatInr(lastMonth.metrics.profit)}`,
        timestampLabel: `${thisMonth.windowLabel} vs ${lastMonth.windowLabel} (IST)`,
        targetUrl: `/admin/dashboard/reports/financials/${thisMonth.month}`,
        actionLabel: "Open Month Detail",
      })
    );
  }

  const cards = {
    automationNoUpdate: makeCardGroup(
      "automation_no_update",
      "Shipment Automation / No-Update Alerts",
      "Active automated tracking shipments with no carrier scan or tracking update for more than 24 hours (IST).",
      "All active automated shipments have recent tracking updates within the last 24 hours.",
      automationItems
    ),
    pendingProfit: makeCardGroup(
      "pending_profit",
      "Pending Profit Decisions",
      "Cancelled or returned shipments waiting for an explicit keep-profit or zero-profit decision.",
      "No shipments are waiting for a profit confirmation decision.",
      pendingProfitItems
    ),
    zeroNegativeProfit: makeCardGroup(
      "zero_negative_profit",
      "Zero or Negative Profit Shipments",
      "Active shipments with profit less than or equal to ₹0 requiring cost/revenue verification.",
      "Every active shipment has strictly positive profit.",
      zeroNegativeItems
    ),
    inactiveCustomers: makeCardGroup(
      "inactive_customer",
      `Inactive Customers (${CUSTOMER_TAG_THRESHOLDS.INACTIVE_MONTHS}+ Months)`,
      `Saved customers whose most recent shipment was booked ${CUSTOMER_TAG_THRESHOLDS.INACTIVE_MONTHS} or more months ago.`,
      `All tracked customers have shipped within the last ${CUSTOMER_TAG_THRESHOLDS.INACTIVE_MONTHS} months.`,
      inactiveCustomerItems
    ),
    profitPeriod: makeCardGroup(
      "profit_period",
      "Profit / Period Alerts",
      "Year-over-Year and Month-over-Month profit drops or period losses in IST.",
      "No YoY/MoM profit drops or period losses flagged for the current period.",
      profitPeriodItems
    ),
  };

  const allCards = Object.values(cards);
  const totalAlerts = allCards.reduce((sum, c) => sum + c.totalCount, 0);
  const unreadAlerts = allCards.reduce((sum, c) => sum + c.unreadCount, 0);
  const respondedAlerts = allCards.reduce((sum, c) => sum + c.respondedCount, 0);

  const unreadAutomation = cards.automationNoUpdate.items.filter((i) => !i.isResponded);
  const otherUnread = [
    ...cards.pendingProfit.items,
    ...cards.zeroNegativeProfit.items,
    ...cards.profitPeriod.items,
  ].filter((i) => !i.isResponded && i.severity !== "info");

  const popupAlerts = [...unreadAutomation, ...otherUnread];

  return {
    generatedAt: formatBusinessDateTime(new Date(nowMs)),
    thresholds: {
      noUpdateHours: Math.max(
        24,
        DEFAULT_TRACKING_ALERT_THRESHOLDS.stalledTransitDays * 24,
        thresholds.stalledTransitDays * 24
      ),
      inactiveMonths: CUSTOMER_TAG_THRESHOLDS.INACTIVE_MONTHS,
    },
    summary: {
      totalAlerts,
      unreadAlerts,
      respondedAlerts,
      unreadAutomationCount: unreadAutomation.length,
    },
    cards,
    popupAlerts,
  };
}

export async function getUnreadAdminAlertsCount(): Promise<number> {
  const overview = await loadAdminAlertsOverview();
  return overview.summary.unreadAlerts;
}
