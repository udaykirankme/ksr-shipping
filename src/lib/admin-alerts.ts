export type AdminAlertCategory =
  | "automation_no_update"
  | "pending_profit"
  | "zero_negative_profit"
  | "inactive_customer"
  | "profit_period";

export type AdminAlertSeverity = "danger" | "warning" | "info";

export type AdminAlertResponseAction =
  | "acknowledged"
  | "resolved"
  | "dismissed"
  | "synced";

export interface AdminAlertItem {
  alertKey: string;
  category: AdminAlertCategory;
  severity: AdminAlertSeverity;
  title: string;
  subtitle: string;
  badgeLabel: string;
  detailLine: string;
  timestampLabel: string | null;
  targetUrl: string;
  actionLabel: string;
  isResponded: boolean;
  respondedAt: string | null;
  responseAction: string | null;
  responseNote: string | null;
  shipmentId?: string;
  trackingId?: string;
  officialTrackingId?: string;
  carrier?: string;
  customerId?: string;
  canSync?: boolean;
  ageHours?: number;
  profit?: number;
}

export interface AdminAlertCardGroup {
  category: AdminAlertCategory;
  title: string;
  description: string;
  emptyMessage: string;
  totalCount: number;
  unreadCount: number;
  respondedCount: number;
  items: AdminAlertItem[];
}

export interface AdminAlertsOverview {
  generatedAt: string;
  thresholds: {
    noUpdateHours: number;
    inactiveMonths: number;
  };
  summary: {
    totalAlerts: number;
    unreadAlerts: number;
    respondedAlerts: number;
    unreadAutomationCount: number;
  };
  cards: {
    automationNoUpdate: AdminAlertCardGroup;
    pendingProfit: AdminAlertCardGroup;
    zeroNegativeProfit: AdminAlertCardGroup;
    inactiveCustomers: AdminAlertCardGroup;
    profitPeriod: AdminAlertCardGroup;
  };
  popupAlerts: AdminAlertItem[];
}
