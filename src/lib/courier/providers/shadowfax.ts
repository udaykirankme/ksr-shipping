import { CourierProvider, TrackingEvent, TrackingResponse, KSRTrackingStatus } from '../types';
import { normalizeShadowfaxStatus } from '../normalization';

const DEFAULT_SHADOWFAX_API_URL = 'https://dale.shadowfax.in/api';
const REQUEST_TIMEOUT_MS = 10_000;
const BULK_REQUEST_TIMEOUT_MS = 12_000;
const BULK_TRACK_CHUNK_SIZE = 50;

export interface ShadowfaxTrackingCheckpoint {
  created?: string | number | null;
  location?: string | null;
  status_id?: string | null;
  status?: string | null;
  remarks?: string | null;
  awb_number?: string | null;
}

export interface ShadowfaxOrderTrackingItem {
  awb_number?: string | null;
  client_order_id?: string | null;
  status?: string | null;
  status_display?: string | null;
  order_details?: ShadowfaxOrderTrackingItem | null;
  tracking_details?: ShadowfaxTrackingCheckpoint[] | null;
}

interface ShadowfaxSingleTrackResponse {
  message?: string | null;
  order_details?: ShadowfaxOrderTrackingItem | null;
  tracking_details?: ShadowfaxTrackingCheckpoint[] | null;
}

interface ShadowfaxBulkTrackResponse {
  message?: string | null;
  data?: ShadowfaxOrderTrackingItem[] | null;
}

function getShadowfaxConfig(): { baseUrl: string; token: string } {
  const rawToken = process.env.SHADOWFAX_API_TOKEN;
  if (!rawToken) {
    throw new Error('SHADOWFAX_API_TOKEN environment variable is not configured.');
  }
  const token = rawToken.trim().replace(/^["']|["']$/g, '').trim();
  if (!token) {
    throw new Error('SHADOWFAX_API_TOKEN environment variable is empty.');
  }

  const rawUrl = (process.env.SHADOWFAX_API_URL || DEFAULT_SHADOWFAX_API_URL).trim();
  const baseUrl = rawUrl.replace(/\/+$/, '');
  return { baseUrl, token };
}

export function parseShadowfaxTimestamp(raw: string | number | null | undefined): Date {
  if (raw === null || raw === undefined || raw === '') {
    return new Date();
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const parsed = new Date(ms);
    if (!Number.isNaN(parsed.getTime()) && parsed.getFullYear() > 1970) {
      return parsed;
    }
    return new Date();
  }

  let str = String(raw).trim();
  if (!str) return new Date();
  if (/^\d{10,13}$/.test(str)) {
    const num = Number(str);
    const ms = num < 1e12 ? num * 1000 : num;
    const parsed = new Date(ms);
    if (!Number.isNaN(parsed.getTime()) && parsed.getFullYear() > 1970) {
      return parsed;
    }
  }

  if (!/[zZ]|[+-]\d{2}(?::?\d{2})?$/.test(str)) {
    str = str.replace(' ', 'T') + '+05:30';
  }
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime()) && parsed.getFullYear() > 1970) {
    return parsed;
  }
  return new Date();
}

export function buildShadowfaxEventNote(
  statusId: string | null | undefined,
  statusDisplay: string | null | undefined,
  remarks: string | null | undefined
): string {
  const rawId = (statusId || '').trim();
  const cleanId = rawId.toLowerCase();
  const cleanDisplay = (statusDisplay || '').trim();
  const cleanRemarks = (remarks || '').trim();
  const isSnakeCode = (v: string) => /^[a-z0-9_]+$/i.test(v) && v.includes('_');

  const preferredLabel =
    cleanDisplay && !isSnakeCode(cleanDisplay)
      ? cleanDisplay
      : rawId && !isSnakeCode(rawId)
        ? rawId
        : cleanDisplay || rawId;

  if (cleanRemarks && preferredLabel) {
    const needsContext =
      cleanId === 'reopen_ndr' ||
      cleanId === 'lost' ||
      cleanId === 'cid' ||
      cleanId === 'sid' ||
      cleanId === 'nc' ||
      cleanId === 'na' ||
      cleanId === 'on_hold';
    if (needsContext && !cleanRemarks.toLowerCase().includes(preferredLabel.toLowerCase())) {
      return `${preferredLabel} — ${cleanRemarks}`;
    }
    return cleanRemarks;
  }

  if (cleanRemarks) return cleanRemarks;
  if (preferredLabel) return preferredLabel;
  if (cleanId === 'reopen_ndr') return 'Reopen NDR - In Transit';
  if (cleanId === 'lost') return 'Lost';
  return cleanId || '';
}

export function normalizeShadowfaxTrackingResponse(
  orderDetails: ShadowfaxOrderTrackingItem | null | undefined,
  trackingDetails: ShadowfaxTrackingCheckpoint[] | null | undefined
): TrackingResponse {
  const rawCheckpoints = Array.isArray(trackingDetails) ? trackingDetails : [];
  const events: TrackingEvent[] = [];

  for (const cp of rawCheckpoints) {
    if (!cp || (!cp.status_id && !cp.status)) continue;
    const occurred_at = parseShadowfaxTimestamp(cp.created);
    const normalized = normalizeShadowfaxStatus(cp.status_id, cp.status) as KSRTrackingStatus;
    events.push({
      status: normalized,
      location: (cp.location || '').trim(),
      occurred_at,
      note: buildShadowfaxEventNote(cp.status_id, cp.status, cp.remarks),
      raw_status: (cp.status_id || cp.status || '').trim(),
    });
  }

  events.sort((a, b) => a.occurred_at.getTime() - b.occurred_at.getTime());

  const latestEvent = events.length > 0 ? events[events.length - 1] : null;
  const orderStatusRaw = (orderDetails?.status || orderDetails?.status_display || '').trim();
  const current_status = (
    orderStatusRaw
      ? normalizeShadowfaxStatus(orderDetails?.status, orderDetails?.status_display)
      : latestEvent?.status || 'In Transit'
  ) as KSRTrackingStatus;

  const current_location = latestEvent?.location || '';

  return {
    current_status,
    current_location,
    estimated_delivery: null,
    events,
  };
}

export class ShadowfaxProvider implements CourierProvider {
  async trackShipment(awb: string): Promise<TrackingResponse> {
    if (!awb || !awb.trim()) {
      throw new Error('Shadowfax requires a valid AWB Number.');
    }

    const { baseUrl, token } = getShadowfaxConfig();
    const cleanAwb = awb.trim();
    const url = `${baseUrl}/v4/clients/orders/${encodeURIComponent(cleanAwb)}/track/`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Token ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err: any) {
      throw new Error(`Shadowfax network request failed: ${err?.message || 'Unknown error'}`);
    }

    let data: ShadowfaxSingleTrackResponse;
    try {
      data = (await response.json()) as ShadowfaxSingleTrackResponse;
    } catch {
      if (!response.ok) {
        throw new Error(`Shadowfax API failed with status: ${response.status} ${response.statusText}`);
      }
      throw new Error('Shadowfax API returned invalid JSON.');
    }

    if (!response.ok) {
      console.error(`[Shadowfax API Error for ${cleanAwb}]:`, JSON.stringify(data));
      throw new Error(
        `Shadowfax API Error: ${response.status} - ${data?.message || response.statusText}`
      );
    }

    if (data?.message !== 'Success') {
      throw new Error(
        `Shadowfax API Error: ${data?.message || 'Tracking lookup did not return Success'}`
      );
    }

    const trackingDetails = data.tracking_details ?? data.order_details?.tracking_details ?? [];
    return normalizeShadowfaxTrackingResponse(data.order_details, trackingDetails);
  }
}

/**
 * Queries POST /v4/clients/bulk_track/ in chunks of up to 50 AWBs.
 * Returns a map keyed by uppercased, trimmed AWB number.
 */
export async function bulkTrackShadowfax(
  awbs: string[],
  options?: { timeoutMs?: number }
): Promise<Map<string, TrackingResponse>> {
  const results = new Map<string, TrackingResponse>();
  const uniqueAwbs = Array.from(
    new Set(awbs.map((a) => (a || '').trim()).filter(Boolean))
  );

  if (uniqueAwbs.length === 0) {
    return results;
  }

  const { baseUrl, token } = getShadowfaxConfig();
  const url = `${baseUrl}/v4/clients/bulk_track/`;
  const timeoutMs = Math.max(1_000, Math.min(BULK_REQUEST_TIMEOUT_MS, options?.timeoutMs ?? BULK_REQUEST_TIMEOUT_MS));

  for (let i = 0; i < uniqueAwbs.length; i += BULK_TRACK_CHUNK_SIZE) {
    const chunk = uniqueAwbs.slice(i, i + BULK_TRACK_CHUNK_SIZE);
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Token ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ awb_numbers: chunk }),
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err: any) {
      console.error('[Shadowfax Bulk Track Network Error]:', err?.message || err);
      continue;
    }

    let json: ShadowfaxBulkTrackResponse | null = null;
    try {
      json = (await response.json()) as ShadowfaxBulkTrackResponse;
    } catch {
      console.error(`[Shadowfax Bulk Track Invalid JSON] HTTP ${response.status}`);
      continue;
    }

    if (!response.ok || json?.message !== 'Success' || !Array.isArray(json?.data)) {
      console.warn(
        `[Shadowfax Bulk Track Error] HTTP ${response.status} - ${json?.message || response.statusText}`
      );
      continue;
    }

    for (const rawItem of json.data) {
      const orderDetails = rawItem?.order_details ?? rawItem;
      const awbKey = (rawItem?.awb_number || orderDetails?.awb_number || '').trim().toUpperCase();
      if (!awbKey) continue;
      const trackingDetails = rawItem?.tracking_details ?? orderDetails?.tracking_details;
      const tracking = normalizeShadowfaxTrackingResponse(orderDetails, trackingDetails);
      results.set(awbKey, tracking);
    }
  }

  return results;
}
