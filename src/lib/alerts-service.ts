import { apiFetch, API_HOST } from "./api-client";
import { notificationService } from "./notification-service";
import type {
  AdminAlertCategory,
  AdminAlertResponseAction,
  AdminAlertsOverview,
} from "./admin-alerts";

const API_BASE = `${API_HOST}/api/admin`;

export const alertsService = {
  async getAlertsOverview(): Promise<AdminAlertsOverview> {
    return (await apiFetch(`${API_BASE}/alerts`, {
      credentials: "include",
    })) as AdminAlertsOverview;
  },

  async respondToAlert(
    alertKey: string,
    payload: {
      alertType: AdminAlertCategory;
      action?: AdminAlertResponseAction;
      note?: string;
    }
  ): Promise<{
    unreadAlerts: number;
    response: {
      alert_key: string;
      alert_type: string;
      action: string;
      note: string | null;
      responded_at: string;
    };
  }> {
    const encodedKey = encodeURIComponent(alertKey);
    const result = (await apiFetch(`${API_BASE}/alerts/${encodedKey}/respond`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        ...payload,
        alertKey,
      }),
    })) as {
      unreadAlerts: number;
      response: {
        alert_key: string;
        alert_type: string;
        action: string;
        note: string | null;
        responded_at: string;
      };
    };

    notificationService.invalidateCache();

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("ksr-alerts-updated", {
          detail: {
            ...result,
            alertKey,
            action: payload.action || "acknowledged",
          },
        })
      );
    }

    return result;
  },
};
