import { ALLOWED_TRACKINGMORE_CODES } from '@/lib/courier/registry';

const TRACKINGMORE_BASE_URL = 'https://api.trackingmore.com/v5';
const REQUEST_TIMEOUT_MS = 10_000;

export interface TrackingMoreDetectCandidate {
  courier_code: string;
  courier_name?: string;
}

export interface TrackingMoreV5Event {
  event_date?: string | null;
  event_status?: string | null;
  event_substatus?: string | null;
  detail?: string | null;
  location?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  milestone?: string | null;
}

export interface TrackingMoreEstimatedDeliveryRange {
  min?: string | null;
  max?: string | null;
}

export interface TrackingMoreV5Package {
  id?: string;
  tracking_number: string;
  courier_code: string;
  status?: string | null;
  sub_status?: string | null;
  latest_milestone?: string | null;
  scheduled_delivery_date?: string | null;
  estimated_delivery_date?: TrackingMoreEstimatedDeliveryRange | string | null;
  delivery_date?: string | null;
  archived?: boolean;
  is_archived?: boolean;
  events?: TrackingMoreV5Event[] | null;
}

function isArchivedPackage(pkg: TrackingMoreV5Package | null | undefined): boolean {
  return Boolean(pkg?.archived === true || pkg?.is_archived === true);
}

export interface TrackingMoreCreateOptions {
  destinationPostalCode?: string | null;
}

export interface TrackingMoreCreateResult {
  ok: boolean;
  skipped?: boolean;
  duplicate?: boolean;
  tracking: TrackingMoreV5Package | null;
  error?: string;
}

export interface TrackingMoreRetrackResult {
  ok: boolean;
  skipped?: boolean;
  code?: number;
  message?: string;
}

export type TrackingMoreLookupStatus = 'found' | 'not_found' | 'error';

export interface TrackingMoreLookupResult {
  status: TrackingMoreLookupStatus;
  tracking: TrackingMoreV5Package | null;
  code?: number;
  error?: string;
}

interface TrackingMoreV5Response<T> {
  meta?: {
    code?: number;
    type?: string;
    message?: string;
  };
  data?: T;
}

interface TrackingMoreV5ImportData {
  success?: TrackingMoreV5Package[];
  error?: Array<{
    tracking_number?: string;
    courier_code?: string;
    error_code?: number;
    error_message?: string;
  }>;
}

function getApiKey(): string {
  return (process.env.TRACKINGMORE_API_KEY || '').trim();
}

function buildHeaders(apiKey: string): Record<string, string> {
  return {
    'Tracking-Api-Key': apiKey,
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  };
}

/**
 * Calls POST /v5/couriers/detect with ONLY { tracking_number },
 * filtering returned candidates to the 19 allowed TrackingMore courier codes.
 * Treats meta.code === 1110404 (no matching courier) as an empty array cleanly.
 */
export async function detectCourier(trackingNumber: string): Promise<TrackingMoreDetectCandidate[]> {
  const apiKey = getApiKey();
  const cleanNumber = (trackingNumber || '').trim();
  if (!apiKey || !cleanNumber) {
    return [];
  }

  try {
    const response = await fetch(`${TRACKINGMORE_BASE_URL}/couriers/detect`, {
      method: 'POST',
      headers: buildHeaders(apiKey),
      body: JSON.stringify({ tracking_number: cleanNumber }),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const json = (await response.json().catch(() => null)) as TrackingMoreV5Response<
      TrackingMoreDetectCandidate[]
    > | null;

    if (!json) {
      if (!response.ok) {
        console.warn(`[TrackingMore V5] detectCourier HTTP ${response.status}: ${response.statusText}`);
      }
      return [];
    }

    if (json.meta?.code === 1110404) {
      return [];
    }

    if (!response.ok || (json.meta?.code !== undefined && json.meta.code !== 0)) {
      console.warn(
        `[TrackingMore V5] detectCourier error (${json.meta?.code ?? response.status}): ${json.meta?.message || response.statusText}`
      );
      return [];
    }

    if (!Array.isArray(json.data)) {
      return [];
    }

    return json.data.filter((item) => {
      const code = (item?.courier_code || '').trim().toLowerCase();
      return Boolean(code) && ALLOWED_TRACKINGMORE_CODES.has(code);
    });
  } catch (err: any) {
    console.warn(`[TrackingMore V5] detectCourier failed: ${err?.message || 'Unknown error'}`);
    return [];
  }
}

/**
 * Calls POST /v5/packages/import with a 1-element JSON array:
 * [{ tracking_number, courier_code, auto_correct: 0, translate: 0 }]
 * Includes destination_postal_code ONLY when courierCode === 'dpd' and provided.
 * Treats error_code === 1214001 (already exists) as idempotent success.
 */
export async function createTracking(
  trackingNumber: string,
  courierCode: string,
  options?: TrackingMoreCreateOptions
): Promise<TrackingMoreCreateResult> {
  const apiKey = getApiKey();
  const cleanNumber = (trackingNumber || '').trim();
  const cleanCode = (courierCode || '').trim().toLowerCase();

  if (!apiKey) {
    return { ok: false, skipped: true, tracking: null, error: 'TRACKINGMORE_API_KEY not configured' };
  }
  if (!cleanNumber || !cleanCode) {
    return { ok: false, tracking: null, error: 'tracking_number and courier_code are required' };
  }

  const importItem: Record<string, string | number> = {
    tracking_number: cleanNumber,
    courier_code: cleanCode,
    auto_correct: 0,
    translate: 0,
  };

  const postalCode = (options?.destinationPostalCode || '').trim();
  if (cleanCode === 'dpd' && postalCode) {
    importItem.destination_postal_code = postalCode;
  }

  try {
    const response = await fetch(`${TRACKINGMORE_BASE_URL}/packages/import`, {
      method: 'POST',
      headers: buildHeaders(apiKey),
      body: JSON.stringify([importItem]),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const json = (await response.json().catch(() => null)) as TrackingMoreV5Response<
      TrackingMoreV5ImportData | TrackingMoreV5Package[]
    > | null;

    const metaCode = json?.meta?.code;

    if (!json) {
      const msg = response.statusText || `HTTP ${response.status}`;
      console.warn(`[TrackingMore V5] createTracking HTTP ${response.status} for ${cleanCode}: ${msg}`);
      return { ok: false, tracking: null, error: msg };
    }

    const dataObj = !Array.isArray(json.data) ? json.data : undefined;
    const successList = Array.isArray(dataObj?.success)
      ? dataObj!.success!
      : Array.isArray(json.data)
        ? json.data
        : [];
    const errorList = Array.isArray(dataObj?.error) ? dataObj!.error! : [];

    const matchedSuccess = successList.find(
      (pkg) => (pkg?.tracking_number || '').trim().toLowerCase() === cleanNumber.toLowerCase()
    );
    if (matchedSuccess || (metaCode === 0 && successList.length > 0)) {
      return { ok: true, tracking: matchedSuccess ?? successList[0] ?? null };
    }

    const alreadyExistsErr = errorList.find((errItem) => errItem?.error_code === 1214001);
    if (alreadyExistsErr || response.status === 409) {
      const existing = await getTracking(cleanNumber, cleanCode);
      return { ok: true, duplicate: true, tracking: existing };
    }

    const nonDuplicateErrors = errorList.filter((errItem) => errItem?.error_code !== 1214001);
    if (nonDuplicateErrors.length > 0) {
      const firstErr = nonDuplicateErrors[0];
      const errCode = firstErr?.error_code ?? metaCode ?? response.status;
      const errText =
        firstErr?.error_message || json.meta?.message || response.statusText || `HTTP ${response.status}`;
      const formatted = `TrackingMore import error (${errCode}): ${errText}`;
      console.warn(`[TrackingMore V5] createTracking failed for ${cleanCode}: ${formatted}`);
      return { ok: false, tracking: null, error: formatted };
    }

    if (metaCode === 0) {
      return { ok: true, tracking: null };
    }

    const firstErrorMsg =
      json.meta?.message || response.statusText || `HTTP ${response.status}`;
    if (metaCode === 1210000 || metaCode === 1210001 || !response.ok || (metaCode !== undefined && metaCode !== 0)) {
      const formatted = `TrackingMore import error (${metaCode ?? response.status}): ${firstErrorMsg}`;
      console.warn(`[TrackingMore V5] createTracking failed for ${cleanCode}: ${formatted}`);
      return { ok: false, tracking: null, error: formatted };
    }

    return { ok: true, tracking: null };
  } catch (err: any) {
    const msg = err?.message || 'Network error';
    console.warn(`[TrackingMore V5] createTracking error for ${cleanCode}: ${msg}`);
    return { ok: false, tracking: null, error: msg };
  }
}

/**
 * Calls POST /v5/packages/search with { tracking_numbers, courier_code } and distinguishes
 * explicit 1220404/not-found from transient network/HTTP errors.
 */
export async function lookupTracking(
  trackingNumber: string,
  courierCode: string
): Promise<TrackingMoreLookupResult> {
  const apiKey = getApiKey();
  const cleanNumber = (trackingNumber || '').trim();
  const cleanCode = (courierCode || '').trim().toLowerCase();

  if (!apiKey || !cleanNumber || !cleanCode) {
    return {
      status: 'error',
      tracking: null,
      error: !apiKey ? 'TRACKINGMORE_API_KEY not configured' : 'tracking_number and courier_code are required',
    };
  }

  try {
    const response = await fetch(`${TRACKINGMORE_BASE_URL}/packages/search`, {
      method: 'POST',
      headers: buildHeaders(apiKey),
      body: JSON.stringify({
        tracking_numbers: cleanNumber,
        courier_code: cleanCode,
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const json = (await response.json().catch(() => null)) as TrackingMoreV5Response<
      TrackingMoreV5Package[] | TrackingMoreV5Package
    > | null;

    if (!json) {
      const msg = response.statusText || `HTTP ${response.status}`;
      if (!response.ok) {
        console.warn(`[TrackingMore V5] getTracking HTTP ${response.status}: ${msg}`);
      }
      return { status: 'error', tracking: null, code: response.status, error: msg };
    }

    const metaCode = json.meta?.code;

    if (metaCode === 1220404) {
      return { status: 'not_found', tracking: null, code: 1220404 };
    }

    if (!response.ok || (metaCode !== undefined && metaCode !== 0)) {
      const msg = json.meta?.message || response.statusText || `HTTP ${response.status}`;
      console.warn(
        `[TrackingMore V5] getTracking error (${metaCode ?? response.status}): ${msg}`
      );
      return { status: 'error', tracking: null, code: metaCode ?? response.status, error: msg };
    }

    const data = json.data;
    if (!data) {
      return { status: 'not_found', tracking: null, code: metaCode ?? 0 };
    }

    if (Array.isArray(data)) {
      if (data.length === 0) {
        return { status: 'not_found', tracking: null, code: metaCode ?? 0 };
      }
      const match = data.find(
        (item) =>
          (item?.tracking_number || '').trim().toLowerCase() === cleanNumber.toLowerCase() &&
          !isArchivedPackage(item)
      );
      return match
        ? { status: 'found', tracking: match, code: metaCode ?? 0 }
        : { status: 'not_found', tracking: null, code: metaCode ?? 0 };
    }

    const singleNumber = (data.tracking_number || '').trim().toLowerCase();
    if ((singleNumber && singleNumber !== cleanNumber.toLowerCase()) || isArchivedPackage(data)) {
      return { status: 'not_found', tracking: null, code: metaCode ?? 0 };
    }

    return { status: 'found', tracking: data, code: metaCode ?? 0 };
  } catch (err: any) {
    const msg = err?.message || 'Unknown error';
    console.warn(`[TrackingMore V5] getTracking failed for ${cleanCode}: ${msg}`);
    return { status: 'error', tracking: null, error: msg };
  }
}

/**
 * Calls POST /v5/packages/search with { tracking_numbers, courier_code }.
 * Treats meta.code === 0 as success and meta.code === 1220404 (no package found) as null cleanly.
 */
export async function getTracking(
  trackingNumber: string,
  courierCode: string
): Promise<TrackingMoreV5Package | null> {
  const result = await lookupTracking(trackingNumber, courierCode);
  return result.tracking;
}

/**
 * Calls POST /v5/packages/retrack with { ids } for prolonged_no_info / prolonged_info_gap packages.
 * Handles meta.code === 1254000 cleanly without crashing.
 */
export async function retrackPackages(ids: string[]): Promise<TrackingMoreRetrackResult> {
  const apiKey = getApiKey();
  const cleanIds = Array.isArray(ids)
    ? ids.map((id) => String(id || '').trim()).filter(Boolean)
    : [];

  if (!apiKey || cleanIds.length === 0) {
    return { ok: false, skipped: true, message: !apiKey ? 'TRACKINGMORE_API_KEY not configured' : 'No package ids' };
  }

  try {
    const response = await fetch(`${TRACKINGMORE_BASE_URL}/packages/retrack`, {
      method: 'POST',
      headers: buildHeaders(apiKey),
      body: JSON.stringify({ ids: cleanIds }),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const json = (await response.json().catch(() => null)) as TrackingMoreV5Response<unknown> | null;
    const metaCode = json?.meta?.code;

    if (metaCode === 1254000) {
      return {
        ok: false,
        skipped: true,
        code: 1254000,
        message: json?.meta?.message || 'Package not eligible for retrack',
      };
    }

    if (!response.ok || (metaCode !== undefined && metaCode !== 0)) {
      const msg = json?.meta?.message || response.statusText || `HTTP ${response.status}`;
      console.warn(`[TrackingMore V5] retrackPackages error (${metaCode ?? response.status}): ${msg}`);
      return { ok: false, code: metaCode, message: msg };
    }

    return { ok: true, code: 0, message: json?.meta?.message || 'Retrack requested' };
  } catch (err: any) {
    console.warn(`[TrackingMore V5] retrackPackages failed: ${err?.message || 'Unknown error'}`);
    return { ok: false, message: err?.message || 'Network error' };
  }
}
