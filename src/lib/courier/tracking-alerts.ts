import { getTrackingMode } from './registry';
import { isCancelledOrReturnedStatus } from './normalization';

export interface TrackingAlertThresholds {
  domesticNoDataDays: number;
  internationalNoDataDays: number;
  stalledTransitDays: number;
}

export const DEFAULT_TRACKING_ALERT_THRESHOLDS: TrackingAlertThresholds = {
  domesticNoDataDays: 1,
  internationalNoDataDays: 1,
  stalledTransitDays: 1,
};

export const TRACKING_ALERT_SETTING_KEYS = {
  domesticNoDataDays: 'tracking_alert_domestic_no_data_days',
  internationalNoDataDays: 'tracking_alert_international_no_data_days',
  stalledTransitDays: 'tracking_alert_stalled_transit_days',
} as const;

export const SNOOZED_ALERTS_STORAGE_KEY = 'ksr_snoozed_tracking_alerts_v1';
export const SNOOZE_DURATION_MS = 24 * 60 * 60 * 1000;

export interface AlertHistoryEntry {
  status?: string | null;
  occurred_at: string | Date;
  updated_by?: string | null;
}

export interface AlertCandidateShipment {
  id: string;
  tracking_id: string;
  official_tracking_id?: string | null;
  service?: string | null;
  shipment_type?: string | null;
  current_status?: string | null;
  sender_name?: string | null;
  receiver_name?: string | null;
  sender_city?: string | null;
  receiver_city?: string | null;
  destination?: string | null;
  receiver_pincode?: string | null;
  created_at: string | Date;
  history?: AlertHistoryEntry[] | null;
}

export type TrackingAlertType = 'no_data' | 'stalled';

export interface TrackingAlertItem {
  shipment: {
    id: string;
    tracking_id: string;
    official_tracking_id: string;
    service: string;
    shipment_type: string;
    current_status: string;
    sender_name: string | null;
    receiver_name: string | null;
    sender_city: string | null;
    receiver_city: string | null;
    destination: string | null;
    receiver_pincode: string | null;
  };
  alertType: TrackingAlertType;
  badgeLabel: 'No Tracking Data' | 'Stalled In Transit';
  ageText: string;
  ageMs: number;
  thresholdDays: number;
  latestCheckpointAt: string | null;
  snoozeKey: string;
  isResponded?: boolean;
}

function parsePositiveIntDays(raw: unknown, fallback: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 1) return fallback;
  return Math.max(1, Math.floor(num));
}

export function parseTrackingAlertThresholds(
  settings?: Record<string, string | undefined | null> | null
): TrackingAlertThresholds {
  if (!settings) return { ...DEFAULT_TRACKING_ALERT_THRESHOLDS };
  return {
    domesticNoDataDays: parsePositiveIntDays(
      settings[TRACKING_ALERT_SETTING_KEYS.domesticNoDataDays],
      DEFAULT_TRACKING_ALERT_THRESHOLDS.domesticNoDataDays
    ),
    internationalNoDataDays: parsePositiveIntDays(
      settings[TRACKING_ALERT_SETTING_KEYS.internationalNoDataDays],
      DEFAULT_TRACKING_ALERT_THRESHOLDS.internationalNoDataDays
    ),
    stalledTransitDays: parsePositiveIntDays(
      settings[TRACKING_ALERT_SETTING_KEYS.stalledTransitDays],
      DEFAULT_TRACKING_ALERT_THRESHOLDS.stalledTransitDays
    ),
  };
}

export function formatAlertAgeText(alertType: TrackingAlertType, ageMs: number): string {
  const totalHours = Math.max(1, ageMs / (1000 * 60 * 60));
  if (alertType === 'no_data') {
    if (totalHours < 36) {
      const hrs = Math.round(totalHours);
      return `No scan data for ${hrs} ${hrs === 1 ? 'hour' : 'hours'}`;
    }
    const days = Number((totalHours / 24).toFixed(1));
    return `No scan data for ${days} ${days === 1 ? 'day' : 'days'}`;
  }

  if (totalHours < 30) {
    const hrs = Math.round(totalHours);
    return `No update for ${hrs} ${hrs === 1 ? 'hour' : 'hours'}`;
  }
  const days = Number((totalHours / 24).toFixed(1));
  return `No update for ${days} ${days === 1 ? 'day' : 'days'}`;
}

function isCarrierCheckpoint(entry: AlertHistoryEntry): boolean {
  const status = (entry.status || '').trim().toLowerCase();
  if (entry.updated_by) {
    return status !== '' && status !== 'shipment created';
  }
  return status !== '' && status !== 'shipment created';
}

export function evaluateTrackingAlert(
  shipment: AlertCandidateShipment,
  thresholds: TrackingAlertThresholds,
  nowMs: number = Date.now()
): TrackingAlertItem | null {
  if (getTrackingMode(shipment.service) !== 'trackingmore') {
    return null;
  }

  const officialId = (shipment.official_tracking_id || '').trim();
  if (!officialId) {
    return null;
  }

  const statusLower = (shipment.current_status || '').trim().toLowerCase();
  if (statusLower === 'delivered' || isCancelledOrReturnedStatus(shipment.current_status)) {
    return null;
  }

  const history = Array.isArray(shipment.history) ? shipment.history : [];
  const hasDeliveredCheckpoint = history.some(
    (h) => (h.status || '').trim().toLowerCase() === 'delivered'
  );
  if (hasDeliveredCheckpoint) {
    return null;
  }
  const carrierCheckpoints = history
    .filter(isCarrierCheckpoint)
    .map((h) => ({
      ...h,
      occurredMs: new Date(h.occurred_at).getTime(),
    }))
    .filter((h) => !Number.isNaN(h.occurredMs) && h.occurredMs > 0)
    .sort((a, b) => b.occurredMs - a.occurredMs);

  const shipmentSummary = {
    id: shipment.id,
    tracking_id: shipment.tracking_id,
    official_tracking_id: officialId,
    service: shipment.service || '',
    shipment_type: shipment.shipment_type || 'Domestic',
    current_status: shipment.current_status || 'Shipment Created',
    sender_name: shipment.sender_name ?? null,
    receiver_name: shipment.receiver_name ?? null,
    sender_city: shipment.sender_city ?? null,
    receiver_city: shipment.receiver_city ?? null,
    destination: shipment.destination ?? null,
    receiver_pincode: shipment.receiver_pincode ?? null,
  };

  if (carrierCheckpoints.length === 0) {
    const createdMs = new Date(shipment.created_at).getTime();
    if (Number.isNaN(createdMs) || createdMs <= 0) return null;

    const isInternational = (shipment.shipment_type || '').trim().toLowerCase() === 'international';
    const thresholdDays = isInternational
      ? thresholds.internationalNoDataDays
      : thresholds.domesticNoDataDays;
    const ageMs = nowMs - createdMs;
    if (ageMs < thresholdDays * 24 * 60 * 60 * 1000) {
      return null;
    }

    return {
      shipment: shipmentSummary,
      alertType: 'no_data',
      badgeLabel: 'No Tracking Data',
      ageText: formatAlertAgeText('no_data', ageMs),
      ageMs,
      thresholdDays,
      latestCheckpointAt: null,
      snoozeKey: `${shipment.id}::no_data::initial`,
    };
  }

  const latestCheckpoint = carrierCheckpoints[0];
  const ageMs = nowMs - latestCheckpoint.occurredMs;
  const thresholdDays = thresholds.stalledTransitDays;
  if (ageMs < thresholdDays * 24 * 60 * 60 * 1000) {
    return null;
  }

  const latestIso = new Date(latestCheckpoint.occurredMs).toISOString();
  return {
    shipment: shipmentSummary,
    alertType: 'stalled',
    badgeLabel: 'Stalled In Transit',
    ageText: formatAlertAgeText('stalled', ageMs),
    ageMs,
    thresholdDays,
    latestCheckpointAt: latestIso,
    snoozeKey: `${shipment.id}::${latestIso}`,
  };
}

function readActiveSnoozeMap(nowMs: number = Date.now()): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(SNOOZED_ALERTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const active: Record<string, number> = {};
      let pruned = false;
      for (const [key, expiresAt] of Object.entries(parsed)) {
        if (typeof expiresAt === 'number' && Number.isFinite(expiresAt) && expiresAt > nowMs) {
          active[key] = expiresAt;
        } else {
          pruned = true;
        }
      }
      if (pruned) {
        if (Object.keys(active).length > 0) {
          window.localStorage.setItem(SNOOZED_ALERTS_STORAGE_KEY, JSON.stringify(active));
        } else {
          window.localStorage.removeItem(SNOOZED_ALERTS_STORAGE_KEY);
        }
      }
      return active;
    }

    // Legacy entries had no expiry timestamp; clear them so snoozes strictly expire after 24 hours.
    window.localStorage.removeItem(SNOOZED_ALERTS_STORAGE_KEY);
    return {};
  } catch {
    return {};
  }
}

function extractShipmentIdFromSnoozeEntry(key: string): string | null {
  const sep = key.indexOf('::');
  if (sep > 0) return key.slice(0, sep);
  if (key.startsWith('shipment:')) return key.slice('shipment:'.length);
  return null;
}

export function getSnoozedAlertKeys(nowMs: number = Date.now()): Set<string> {
  return new Set(Object.keys(readActiveSnoozeMap(nowMs)));
}

export function getSnoozedShipmentIds(nowMs: number = Date.now()): Set<string> {
  const ids = new Set<string>();
  for (const key of Object.keys(readActiveSnoozeMap(nowMs))) {
    const id = extractShipmentIdFromSnoozeEntry(key);
    if (id) ids.add(id);
  }
  return ids;
}

export function isTrackingAlertSnoozed(
  alert: Pick<TrackingAlertItem, 'snoozeKey' | 'shipment'> | null | undefined,
  snoozedKeys: Set<string>
): boolean {
  if (!alert) return false;
  if (snoozedKeys.has(alert.snoozeKey)) return true;
  const shipmentMarker = `shipment:${alert.shipment.id}`;
  if (snoozedKeys.has(shipmentMarker)) return true;
  for (const k of snoozedKeys) {
    if (k.startsWith(`${alert.shipment.id}::`)) return true;
  }
  return false;
}

export function snoozeTrackingAlertKey(
  snoozeKey: string,
  durationMs: number = SNOOZE_DURATION_MS,
  shipmentId?: string | null,
): void {
  if (typeof window === 'undefined' || !snoozeKey) return;
  try {
    const nowMs = Date.now();
    const active = readActiveSnoozeMap(nowMs);
    const expiresAt = nowMs + durationMs;
    active[snoozeKey] = expiresAt;
    const derivedShipmentId = shipmentId || extractShipmentIdFromSnoozeEntry(snoozeKey);
    if (derivedShipmentId) {
      active[`shipment:${derivedShipmentId}`] = expiresAt;
    }
    window.localStorage.setItem(SNOOZED_ALERTS_STORAGE_KEY, JSON.stringify(active));
    window.dispatchEvent(
      new CustomEvent('ksr-tracking-alerts-snoozed', {
        detail: { snoozeKey, shipmentId: derivedShipmentId },
      })
    );
  } catch {
    // Ignore storage errors
  }
}

export function clearSnoozedTrackingAlerts(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(SNOOZED_ALERTS_STORAGE_KEY);
    window.dispatchEvent(new CustomEvent('ksr-tracking-alerts-snoozed', { detail: { reset: true } }));
  } catch {
    // Ignore storage errors
  }
}
