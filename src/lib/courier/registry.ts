export type TrackingMode = 'delhivery_direct' | 'shadowfax_direct' | 'trackingmore' | 'manual';

export interface TrackingMoreCarrierSpec {
  serviceSlug: string;
  trackingmoreCode: string;
  displayName: string;
}

export const TRACKINGMORE_CARRIERS: readonly TrackingMoreCarrierSpec[] = [
  { serviceSlug: 'dhl', trackingmoreCode: 'dhl', displayName: 'DHL' },
  { serviceSlug: 'ups', trackingmoreCode: 'ups', displayName: 'UPS' },
  { serviceSlug: 'fedex', trackingmoreCode: 'fedex', displayName: 'FedEx' },
  { serviceSlug: 'dtdc', trackingmoreCode: 'dtdc', displayName: 'DTDC' },
  { serviceSlug: 'dtdc-plus', trackingmoreCode: 'dtdc-plus', displayName: 'DTDC Plus' },
  { serviceSlug: 'bluedart', trackingmoreCode: 'bluedart', displayName: 'Blue Dart' },
  { serviceSlug: 'couriers-please', trackingmoreCode: 'couriers-please', displayName: 'Couriers Please' },
  { serviceSlug: 'dpd', trackingmoreCode: 'dpd', displayName: 'DPD' },
  { serviceSlug: 'amazon', trackingmoreCode: 'amazon', displayName: 'Amazon' },
  { serviceSlug: 'amazon-shipping-fr', trackingmoreCode: 'amazon-shipping-fr', displayName: 'Amazon Shipping FR' },
  { serviceSlug: 'amazon-shipping-it', trackingmoreCode: 'amazon-shipping-it', displayName: 'Amazon Shipping IT' },
  { serviceSlug: 'aramex', trackingmoreCode: 'aramex', displayName: 'Aramex' },
  { serviceSlug: 'ekart', trackingmoreCode: 'ekart', displayName: 'Ekart' },
  { serviceSlug: 'xpressbees', trackingmoreCode: 'xpressbees', displayName: 'XpressBees' },
  { serviceSlug: 'shree-tirupati-courier', trackingmoreCode: 'shree-tirupati-courier', displayName: 'Shree Tirupati Courier' },
  { serviceSlug: 'shree-maruti-courier', trackingmoreCode: 'shree-maruti-courier', displayName: 'Shree Maruti Courier' },
  { serviceSlug: 'trackon-courier', trackingmoreCode: 'trackon-courier', displayName: 'Trackon Courier' },
  { serviceSlug: 'india-post', trackingmoreCode: 'india-post', displayName: 'India Post' },
] as const;

const DELHIVERY_DIRECT_SLUGS = new Set(['delhiveryb2b', 'delhiveryb2c', 'delhivery']);
export const SHADOWFAX_DIRECT_SLUGS = new Set(['shadowfax', 'shadowfaxcourier', 'sfx']);

const TRACKINGMORE_BY_NORMALIZED_SLUG = new Map<string, TrackingMoreCarrierSpec>(
  TRACKINGMORE_CARRIERS.map((spec) => [normalizeServiceSlug(spec.serviceSlug), spec])
);

const TRACKINGMORE_BY_CODE = new Map<string, TrackingMoreCarrierSpec>(
  TRACKINGMORE_CARRIERS.map((spec) => [spec.trackingmoreCode, spec])
);

export const ALLOWED_TRACKINGMORE_CODES = new Set<string>(
  TRACKINGMORE_CARRIERS.map((spec) => spec.trackingmoreCode)
);

/**
 * Normalizes a carrier/service slug using the same convention as getCourierProvider.
 */
export function normalizeServiceSlug(serviceSlug: string | null | undefined): string {
  if (!serviceSlug) return '';
  return serviceSlug.toLowerCase().replace(/[\s\-_]+/g, '');
}

/**
 * Checks whether a tracking number matches standard Shadowfax AWB prefixes (e.g. SF1234567890).
 */
export function isShadowfaxTrackingNumber(trackingNumber: string | null | undefined): boolean {
  const clean = (trackingNumber || '').trim();
  return /^SF\d+/i.test(clean);
}

/**
 * Returns the tracking automation mode for a given service slug.
 */
export function getTrackingMode(serviceSlug: string | null | undefined): TrackingMode {
  const normalized = normalizeServiceSlug(serviceSlug);
  if (!normalized) return 'manual';
  if (DELHIVERY_DIRECT_SLUGS.has(normalized)) return 'delhivery_direct';
  if (SHADOWFAX_DIRECT_SLUGS.has(normalized)) return 'shadowfax_direct';
  if (TRACKINGMORE_BY_NORMALIZED_SLUG.has(normalized)) return 'trackingmore';
  return 'manual';
}

/**
 * Resolves the TrackingMore v4 courier_code for a KSR service slug, or null if unsupported.
 */
export function getTrackingMoreCode(serviceSlug: string | null | undefined): string | null {
  const normalized = normalizeServiceSlug(serviceSlug);
  if (!normalized) return null;
  return TRACKINGMORE_BY_NORMALIZED_SLUG.get(normalized)?.trackingmoreCode ?? null;
}

/**
 * Resolves a TrackingMore courier_code back to its canonical KSR carrier spec.
 */
export function getTrackingMoreCarrierSpec(courierCode: string | null | undefined): TrackingMoreCarrierSpec | null {
  if (!courierCode) return null;
  return TRACKINGMORE_BY_CODE.get(courierCode.trim().toLowerCase()) ?? null;
}

/**
 * Checks whether a TrackingMore courier_code is in the 19 allowed carrier codes.
 */
export function isAllowedTrackingMoreCode(courierCode: string | null | undefined): boolean {
  if (!courierCode) return false;
  return ALLOWED_TRACKINGMORE_CODES.has(courierCode.trim().toLowerCase());
}

export interface DetectedTrackingMoreCarrier {
  courier_code: string;
  courier_name: string;
  service_slug: string;
  display_name: string;
}

/**
 * Detects matching TrackingMore carriers for a tracking number, filtered to the 19 supported codes.
 * Intended for server-side execution (dynamically imports the server TrackingMore client).
 */
export async function detectTrackingMoreCarrier(
  trackingNumber: string
): Promise<DetectedTrackingMoreCarrier[]> {
  const { detectCourier } = await import('@/server/services/trackingmore');
  const candidates = await detectCourier(trackingNumber);

  const results: DetectedTrackingMoreCarrier[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const code = (candidate.courier_code || '').trim().toLowerCase();
    if (!code || seen.has(code)) continue;
    const spec = TRACKINGMORE_BY_CODE.get(code);
    if (!spec) continue;
    seen.add(code);
    results.push({
      courier_code: spec.trackingmoreCode,
      courier_name: candidate.courier_name || spec.displayName,
      service_slug: spec.serviceSlug,
      display_name: spec.displayName,
    });
  }

  return results;
}
