import { parseCalendarDate } from '@/lib/datetime';
import { KSRTrackingStatus } from './types';
import type { TrackingMoreV5Event, TrackingMoreV5Package } from '@/server/services/trackingmore';
import { translateCarrierCheckpointText } from './checkpoint-translation';

function classifyRoutineCheckpointText(combined: string): KSRTrackingStatus | string | null {
  const hasCompletedPickup =
    /\bpicked[\s_-]*up\b/i.test(combined) ||
    /\bpick[\s_-]*up\s+done\b/i.test(combined) ||
    /\bcollected\b/i.test(combined);

  if (
    !hasCompletedPickup &&
    (combined.includes('available for pickup') ||
      combined.includes('ready for pickup') ||
      combined.includes('awaiting pickup') ||
      combined.includes('arrived at hub') ||
      combined.includes('at hub') ||
      combined.includes('arrived at destination') ||
      combined.includes('reached destination'))
  ) {
    return 'At Hub';
  }
  if (
    !hasCompletedPickup &&
    (combined.includes('not picked') ||
      combined.includes('not_picked') ||
      combined.includes('pickup cancel') ||
      combined.includes('pick up cancel') ||
      combined.includes('pickup_cancel'))
  ) {
    return 'Shipment Created';
  }
  if (
    !hasCompletedPickup &&
    (combined.includes('pickup requested') ||
      combined.includes('pick up requested') ||
      combined.includes('pick up request') ||
      combined.includes('pickup_requested') ||
      combined.includes('pickup scheduled') ||
      combined.includes('pick up is scheduled'))
  ) {
    return 'Pickup Requested';
  }
  if (
    hasCompletedPickup ||
    combined.includes('handed over to') ||
    combined.includes('pick up') ||
    combined.includes('pickup')
  ) {
    return 'Picked Up';
  }
  if (
    combined.includes('out_for_delivery') ||
    combined.includes('out for delivery') ||
    /\bofd\b/i.test(combined) ||
    combined.includes('with delivery courier') ||
    combined.includes('on vehicle for delivery')
  ) {
    return 'Out For Delivery';
  }
  if (
    (combined.includes('booked') ||
      combined.includes('booking') ||
      combined.includes('manifest') ||
      combined.includes('label created') ||
      combined.includes('order created') ||
      combined.includes('softdata') ||
      combined.includes('electronic info received') ||
      combined.includes('info received')) &&
    !combined.includes('transit') &&
    !combined.includes('depart') &&
    !combined.includes('delivered')
  ) {
    return 'Shipment Created';
  }
  return null;
}

export interface NormalizedTrackingMoreCheckpoint {
  status: KSRTrackingStatus | string;
  location: string;
  note: string;
  occurred_at: Date;
  raw_status: string;
}

export interface NormalizedTrackingMorePayload {
  delivery_status: string;
  sub_status: string;
  current_status: KSRTrackingStatus | string;
  current_location: string;
  estimated_delivery: Date | null;
  delivery_date: Date | null;
  last_scan_at: Date | null;
  checkpoints: NormalizedTrackingMoreCheckpoint[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strips TrackingMore's glued secondary scan fragments such as:
 * "On The WayDec 05, 2026 8:50PM" or "Pickup requestedDec 05, 2026 4:13PM"
 * where a secondary title is jammed directly onto a Mon DD, YYYY H:MMAM/PM timestamp.
 */
export function stripGluedTrackingMoreFragments(text: string): string {
  if (!text) return '';
  return text
    .replace(
      /(^|,\s*)[A-Za-z][A-Za-z0-9\s/-]{1,40}?[A-Za-z](?=(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},\s*\d{4}\s+\d{1,2}:\d{2}(?:\s*(?:AM|PM))?)(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},\s*\d{4}\s+\d{1,2}:\d{2}(?:\s*(?:AM|PM))?\s*/gi,
      '$1'
    )
    .replace(/\s{2,}/g, ' ')
    .replace(/,\s*$/, '')
    .trim();
}

/**
 * Strips/redacts the official carrier tracking number if it appears inside scan text,
 * while preserving normal scan descriptions, locations, and delivery agent phone numbers.
 */
export function sanitizeTrackingMoreText(
  text: string | null | undefined,
  officialTrackingId?: string | null
): string {
  if (!text) return '';
  let result = String(text).trim();
  if (!result) return '';

  const trackingId = (officialTrackingId || '').trim();
  if (trackingId.length >= 4) {
    const exactRegex = new RegExp(escapeRegExp(trackingId), 'gi');
    result = result.replace(exactRegex, '[REDACTED]');

    // Also match hyphen/space-separated variants when tracking ID has >= 6 alphanumeric chars
    const alnum = trackingId.replace(/[^a-zA-Z0-9]/g, '');
    if (alnum.length >= 6) {
      const flexiblePattern = alnum.split('').map(escapeRegExp).join('[\\s\\-]*');
      const flexibleRegex = new RegExp(`(?<![a-zA-Z0-9])${flexiblePattern}(?![a-zA-Z0-9])`, 'gi');
      result = result.replace(flexibleRegex, '[REDACTED]');
    }
  }

  return result.replace(/\s{2,}/g, ' ').trim();
}

function hasExplicitDeliveryText(detailLower: string): boolean {
  if (!detailLower) return false;
  if (
    detailLower.includes('out for delivery') ||
    detailLower.includes('out_for_delivery') ||
    /\bofd\b/i.test(detailLower) ||
    detailLower.includes('undeliver') ||
    detailLower.includes('not delivered') ||
    detailLower.includes('could not be delivered') ||
    detailLower.includes('unable to deliver') ||
    detailLower.includes('will be delivered') ||
    detailLower.includes('expected to be delivered') ||
    detailLower.includes('to be delivered') ||
    detailLower.includes('estimated delivery') ||
    detailLower.includes('attempt') ||
    detailLower.includes('failed') ||
    detailLower.includes('return') ||
    /\brto\b/i.test(detailLower)
  ) {
    return false;
  }
  return (
    detailLower.includes('delivered') ||
    detailLower.includes('delivery done') ||
    /\bpod\b/i.test(detailLower) ||
    detailLower.includes('signed by') ||
    detailLower.includes('handed over to consignee')
  );
}

function hasExplicitOutForDeliveryText(detailLower: string): boolean {
  if (!detailLower) return false;
  return (
    detailLower.includes('out_for_delivery') ||
    detailLower.includes('out for delivery') ||
    /\bofd\b/i.test(detailLower) ||
    detailLower.includes('with delivery courier') ||
    detailLower.includes('on vehicle for delivery')
  );
}

function isScheduledForDeliveryText(textLower: string): boolean {
  if (!textLower) return false;
  return (
    /\bscheduled\s+for\s+delivery\b/i.test(textLower) ||
    /\bschedule\s+for\s+delivery\b/i.test(textLower) ||
    /\bdelivery\s+scheduled\b/i.test(textLower) ||
    /\bscheduled\s+delivery\b/i.test(textLower) ||
    /\bestimated\s+delivery\b/i.test(textLower) ||
    /\bdelivery\s+window\b/i.test(textLower)
  );
}

function classifyNonDeliveryDetail(detailLower: string): KSRTrackingStatus | string | null {
  if (!detailLower) return null;
  const textMatch = classifyRoutineCheckpointText(detailLower);
  if (textMatch) {
    return textMatch;
  }
  if (
    detailLower.includes('transit') ||
    detailLower.includes('on its way') ||
    detailLower.includes('on the way') ||
    detailLower.includes('dispatched') ||
    detailLower.includes('departed') ||
    detailLower.includes('arrived') ||
    detailLower.includes('received') ||
    detailLower.includes('processing centre') ||
    detailLower.includes('processing center')
  ) {
    return 'In Transit';
  }
  return null;
}

function hasExplicitReturnText(detailLower: string): boolean {
  if (!detailLower) return false;
  if (
    /\bnot\s+return/i.test(detailLower) ||
    /\bno\s+return/i.test(detailLower) ||
    /\breturn\s+not\b/i.test(detailLower) ||
    /\brto\s+cancel+e?d\b/i.test(detailLower) ||
    /\bcancel+e?d?\s+rto\b/i.test(detailLower) ||
    /\bnon[\s-]*returnable\b/i.test(detailLower) ||
    /\breturn(?:ed|ing)?\s+(?:back\s+)?to\s+(?:the\s+)?(?:hub|branch|centre|center|facility|warehouse|station|depot)\b/i.test(detailLower)
  ) {
    return false;
  }
  return (
    /\brto\b/i.test(detailLower) ||
    detailLower.includes('return_to_') ||
    /\breturn(?:ed|ing)?\s+(?:back\s+)?to\s+(?:the\s+)?(?:origin|sender|shipper|consignor)\b/i.test(detailLower) ||
    /\breturn(?:ed|ing)?\s+(?:due\s+to|by\s+(?:shipper|sender|courier|carrier)|shipment|parcel|package)\b/i.test(detailLower) ||
    /\breturn\s+(?:in\s+transit|in\s+progress|out\s+for\s+delivery|initiated|started)\b/i.test(detailLower) ||
    /^\s*return(?:ed|ing)?\s*$/i.test(detailLower)
  );
}

function hasExplicitCancelledText(detailLower: string): boolean {
  if (!detailLower) return false;
  if (
    /\bnot\s+cancel+e?d\b/i.test(detailLower) ||
    /\bcancellation\s+(?:rejected|declined|failed|reversed|withdrawn)\b/i.test(detailLower) ||
    /\b(?:rto|pickup|pick[\s_-]*up|delivery\s+attempt|attempt|cod|request)\s+cancel+e?d\b/i.test(detailLower) ||
    /\breschedul/i.test(detailLower)
  ) {
    return false;
  }
  return (
    /\b(?:shipment|order|parcel|package|awb|consignment|waybill|booking|tracking)\s+(?:is\s+|has\s+been\s+|was\s+)?cancel+(?:ed|lation)\b/i.test(detailLower) ||
    /\bcancel+e?d\s+(?:shipment|order|parcel|package|awb|consignment|waybill|booking)\b/i.test(detailLower) ||
    /\bcancel+e?d\s+by\s+(?:shipper|sender|seller|merchant|customer|consignor|consignee|courier|carrier)\b/i.test(detailLower) ||
    /^\s*cancel+e?d\s*$/i.test(detailLower)
  );
}

function classifyFallbackDetail(detailLower: string, isException = false): KSRTrackingStatus | string {
  if (hasExplicitCancelledText(detailLower)) {
    return 'Cancelled';
  }
  if (hasExplicitDeliveryText(detailLower)) {
    return 'Delivered';
  }
  if (hasExplicitOutForDeliveryText(detailLower)) {
    return 'Out For Delivery';
  }
  return classifyNonDeliveryDetail(detailLower) || (isException ? 'Delivery Exception' : 'In Transit');
}

function resolveOutForDeliveryStatus(
  subLower: string,
  detailLower: string
): KSRTrackingStatus | string {
  // Upstream TrackingMore V5 mis-tags routine transit/hub/scheduled scans
  // (e.g. "On The Way", "At Processing Centre, Scheduled for delivery") as out_for_delivery.
  if (!hasExplicitOutForDeliveryText(detailLower)) {
    if (detailLower) {
      const nonOfdStatus = classifyNonDeliveryDetail(detailLower);
      if (nonOfdStatus) {
        return nonOfdStatus;
      }
      if (isScheduledForDeliveryText(`${subLower} ${detailLower}`)) {
        return 'In Transit';
      }
    } else if (isScheduledForDeliveryText(subLower)) {
      return 'In Transit';
    }
  }
  return 'Out For Delivery';
}

export function resolveMisclassifiedOutForDeliveryStatus(
  status: string,
  detailText?: string | null
): string {
  const cleanStatus = (status || '').trim();
  const s = cleanStatus.toLowerCase();
  const detail = (detailText || '').trim().toLowerCase();
  if (!detail) return cleanStatus;
  if (s === 'out for delivery' || s === 'out_for_delivery' || s === 'ofd') {
    return String(resolveOutForDeliveryStatus('', detail));
  }
  return cleanStatus;
}

/**
 * Maps TrackingMore V5 status + sub_status + milestone + detail text into KSR shipment statuses.
 */
export function mapTrackingMoreStatus(
  v5Status: string | null | undefined,
  subStatus?: string | null | undefined,
  detailText?: string | null | undefined,
  milestone?: string | null | undefined
): KSRTrackingStatus | string {
  const ds = (v5Status || '').trim().toLowerCase();
  const sub = (subStatus || '').trim().toLowerCase();
  const ms = (milestone || '').trim().toLowerCase();
  const detail = (detailText || '').trim().toLowerCase();
  const combined = `${sub} ${ms} ${detail}`;

  const hasReturnSignal =
    ds === 'return' ||
    ms === 'return' ||
    sub.startsWith('return') ||
    hasExplicitReturnText(detail);

  if (hasReturnSignal) {
    // Only mark Returned / Return Out For Delivery when scan notes explicitly confirm a return
    if (hasExplicitReturnText(detail)) {
      if (hasExplicitOutForDeliveryText(detail)) {
        return 'Return Out For Delivery';
      }
      return 'Returned';
    }

    return classifyFallbackDetail(detail, ds === 'exception');
  }

  const hasCancelSignal =
    ds === 'cancelled' ||
    ds === 'canceled' ||
    ms === 'cancelled' ||
    ms === 'canceled' ||
    sub.includes('cancel') ||
    hasExplicitCancelledText(detail);

  if (hasCancelSignal) {
    // Only mark Cancelled when scan notes explicitly confirm shipment cancellation
    if (hasExplicitCancelledText(detail)) {
      return 'Cancelled';
    }

    return classifyFallbackDetail(detail, ds === 'exception');
  }

  switch (ds) {
    case 'delivered': {
      // Guard against upstream TrackingMore V5 mis-tagging booking/pickup/transit scans as "delivered"
      if (detail && !hasExplicitDeliveryText(detail)) {
        const nonDeliveryStatus = classifyNonDeliveryDetail(detail);
        if (nonDeliveryStatus) {
          return nonDeliveryStatus;
        }
      }
      return 'Delivered';
    }

    case 'out_for_delivery':
      return resolveOutForDeliveryStatus(sub, detail);

    case 'available_for_pickup':
      if (hasExplicitOutForDeliveryText(detail) || (combined.includes('out_for_delivery') && !isScheduledForDeliveryText(`${sub} ${detail}`))) {
        return resolveOutForDeliveryStatus(sub, detail);
      }
      return 'At Hub';

    case 'pickup':
      return classifyRoutineCheckpointText(combined) || 'Picked Up';

    case 'info_received':
      return classifyRoutineCheckpointText(combined) || 'Shipment Created';

    case 'in_transit': {
      if (
        ms === 'out_for_delivery' ||
        sub.includes('out_for_delivery') ||
        sub.includes('out for delivery')
      ) {
        return resolveOutForDeliveryStatus(sub, detail);
      }
      if (isScheduledForDeliveryText(`${sub} ${detail}`) && !hasExplicitOutForDeliveryText(detail)) {
        return classifyNonDeliveryDetail(detail) || 'In Transit';
      }
      const textMatch = classifyRoutineCheckpointText(combined);
      if (textMatch) {
        return textMatch;
      }
      if (ms === 'picked_up' || sub === 'picked_up') {
        return 'Picked Up';
      }
      return 'In Transit';
    }

    case 'delivery_attempted':
    case 'exception':
    case 'expired':
    case 'info_mistake':
      return 'Delivery Exception';

    case 'processing':
    case 'pending':
    case 'querying':
      return classifyRoutineCheckpointText(combined) || 'Shipment Created';

    default: {
      if (
        ms === 'out_for_delivery' ||
        sub.includes('out_for_delivery') ||
        sub.includes('out for delivery')
      ) {
        return resolveOutForDeliveryStatus(sub, detail);
      }
      if (isScheduledForDeliveryText(`${sub} ${detail}`) && !hasExplicitOutForDeliveryText(detail)) {
        return classifyNonDeliveryDetail(detail) || 'In Transit';
      }
      if (hasExplicitDeliveryText(detail) || (ms === 'delivered' && !detail)) {
        return 'Delivered';
      }
      if (ms === 'delivered' && detail) {
        const nonDeliveryStatus = classifyNonDeliveryDetail(detail);
        if (nonDeliveryStatus) {
          return nonDeliveryStatus;
        }
        return 'Delivered';
      }
      const textMatch = classifyRoutineCheckpointText(combined);
      if (textMatch) {
        return textMatch;
      }
      if (ms === 'picked_up') {
        return 'Picked Up';
      }
      if (
        ms === 'in_transit' ||
        combined.includes('transit') ||
        combined.includes('departed') ||
        combined.includes('arrived') ||
        combined.includes('dispatched') ||
        combined.includes('received') ||
        combined.includes('delay') ||
        combined.includes('rescheduled') ||
        combined.includes('forwarded')
      ) {
        return 'In Transit';
      }
      if (
        combined.includes('unsuccessful') ||
        combined.includes('not available') ||
        combined.includes('refused') ||
        combined.includes('address not found') ||
        combined.includes('incorrect') ||
        combined.includes('incomplete') ||
        combined.includes('damaged')
      ) {
        return 'Delivery Exception';
      }
      return 'Shipment Created';
    }
  }
}

/**
 * Extracts dynamic V5 scheduled/estimated delivery date if present; never invents an EDD.
 */
export function extractTrackingMoreEdd(item: TrackingMoreV5Package | Record<string, any>): Date | null {
  if (!item || typeof item !== 'object') return null;

  const pkg = item as TrackingMoreV5Package;
  const est = pkg.estimated_delivery_date;

  const candidates: Array<string | null | undefined> = [pkg.scheduled_delivery_date];

  if (typeof est === 'string') {
    candidates.push(est);
  } else if (est && typeof est === 'object') {
    candidates.push(est.max, est.min);
  }

  for (const candidate of candidates) {
    if (!candidate) continue;
    const parsed = parseCalendarDate(candidate);
    if (parsed) {
      return parsed;
    }
  }

  return null;
}

function isInternationalShipment(shipmentType?: string | null): boolean {
  return (shipmentType || '').trim().toLowerCase() === 'international';
}

function getTimeZoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(utcMs));

  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number(part.value);
    }
  }
  const hour = map.hour === 24 ? 0 : map.hour;
  const asUtcMs = Date.UTC(map.year, map.month - 1, map.day, hour, map.minute, map.second);
  return asUtcMs - utcMs;
}

function zonedWallClockToUtcDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): Date {
  const wallMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const offset1 = getTimeZoneOffsetMs(wallMs, timeZone);
  const guessMs = wallMs - offset1;
  const offset2 = getTimeZoneOffsetMs(guessMs, timeZone);
  return new Date(wallMs - offset2);
}

export interface TrackingMorePackageContext {
  receiverCity?: string | null;
  receiverState?: string | null;
  receiverCountry?: string | null;
  destination?: string | null;
}

interface ScanTimeZoneResolution {
  timeZone: string | null;
  country: 'IN' | 'US' | 'OTHER' | null;
  isTransitRelay?: boolean;
}

function resolveUsStateTimeZone(loc: string): string | null {
  // Check Alaska & Hawaii first
  if (/\bhawaii\b|(?:,\s*|\s+)hi(?=$|[-,\s])/i.test(loc)) return 'Pacific/Honolulu';
  if (/\balaska\b|(?:,\s*|\s+)ak(?=$|[-,\s])/i.test(loc)) return 'America/Anchorage';

  // Pacific Time (CA, NV, OR, WA — guard against Washington DC)
  if (
    /\b(?:california|oregon|nevada)\b|\bwashington(?!\s*,?\s*d\.?\s*c\.?)\b|(?:,\s*|\s+)(?:ca|nv|or|wa)(?=$|[-,\s])/i.test(
      loc,
    )
  ) {
    return 'America/Los_Angeles';
  }

  // Arizona (no DST)
  if (/\barizona\b|(?:,\s*|\s+)az(?=$|[-,\s])/i.test(loc)) return 'America/Phoenix';

  // Mountain Time (CO, ID, MT, NM, UT, WY)
  if (
    /\b(?:colorado|idaho|montana|new mexico|utah|wyoming)\b|(?:,\s*|\s+)(?:co|id|mt|nm|ut|wy)(?=$|[-,\s])/i.test(
      loc,
    )
  ) {
    return 'America/Denver';
  }

  // Central Time (AL, AR, IA, IL, KS, LA, MN, MO, MS, NE, ND, OK, SD, TN, TX, WI)
  if (
    /\b(?:alabama|arkansas|illinois|iowa|kansas|louisiana|minnesota|missouri|mississippi|nebraska|north dakota|oklahoma|south dakota|tennessee|texas|wisconsin)\b|(?:,\s*|\s+)(?:al|ar|il|ia|ks|la|mn|mo|ms|ne|nd|ok|sd|tn|tx|wi)(?=$|[-,\s])/i.test(
      loc,
    )
  ) {
    return 'America/Chicago';
  }

  // Indiana
  if (/\b(?:indiana|indianapolis)\b|(?:,\s*|\s+)in(?=$|[-,\s])/i.test(loc)) {
    return 'America/Indiana/Indianapolis';
  }

  // Eastern Time (CT, DE, DC, FL, GA, KY, ME, MD, MA, MI, NH, NJ, NY, NC, OH, PA, RI, SC, VT, VA, WV)
  if (
    /\b(?:connecticut|delaware|district of columbia|florida|georgia|kentucky|maine|maryland|massachusetts|michigan|new hampshire|new jersey|new york|north carolina|ohio|pennsylvania|rhode island|south carolina|vermont|virginia|west virginia)\b|(?:,\s*|\s+)(?:ct|de|dc|fl|ga|ky|me|md|ma|mi|nh|nj|ny|nc|oh|pa|ri|sc|vt|va|wv)(?=$|[-,\s])/i.test(
      loc,
    )
  ) {
    return 'America/New_York';
  }

  return null;
}

/**
 * Infers the IANA timezone of a carrier scan location so wall-clock timestamps
 * returned by TrackingMore without an offset (or tagged with dummy Z / +00:00)
 * are converted accurately into UTC instants.
 */
function resolveScanTimeZoneDetails(
  locationText?: string | null,
  isInternational: boolean = false,
): ScanTimeZoneResolution {
  if (!isInternational) {
    return { timeZone: 'Asia/Kolkata', country: 'IN' };
  }

  const loc = (locationText || '').trim().toLowerCase();
  if (!loc) {
    return { timeZone: null, country: null };
  }

  const looksExplicitlyUS =
    /(?:\busa\b|\bunited states\b|\bindiana\b|\bindianapolis\b|[-,\s]us\b)/i.test(loc);

  // India origins & gateways (e.g. "HYDERABAD-IN", "BANGALORE-INDIA", "IN", "Hyderabad IN")
  if (
    /\bindia\b|\b(?:hyderabad|secunderabad|bangalore|bengaluru|mumbai|bombay|new delhi|delhi|chennai|madras|kolkata|calcutta|pune|ahmedabad|surat|jaipur|kochi|cochin|visakhapatnam|vijayawada|tirupati|sikar|gurugram|gurgaon|noida|faridabad|ghaziabad|lucknow|kanpur|indore|bhopal|nagpur|nashik|vadodara|rajkot|chandigarh|coimbatore|madurai|trichy|trivandrum|thiruvananthapuram|mangalore|mysore|bhubaneswar|patna|ranchi|raipur|guwahati|ludhiana|amritsar|hyd|blr|bom|del|maa|ccu)\b/i.test(
      loc,
    ) ||
    (!looksExplicitlyUS &&
      !/(?:bloomington|fort wayne|south bend|evansville|lafayette|terre haute|gary|carmel|fishers)[,\s-]+in\b/i.test(
        loc,
      ) &&
      /(?:^|[-,\s])in\b/i.test(loc))
  ) {
    return { timeZone: 'Asia/Kolkata', country: 'IN' };
  }

  // Foreign non-US hyphenated / explicit country hubs (checked before US comma-state codes)
  if (!looksExplicitlyUS) {
    // UK (guard "london, on" Canada if -ca is absent vs UK cities)
    if (
      /\b(?:uk|u\.k\.|united kingdom|great britain|england|scotland|wales|heathrow|gatwick|stansted|east midlands|birmingham|manchester|glasgow|edinburgh|leeds|bristol|liverpool|coventry|luton|worcester park)\b|[-,\s](?:gb|uk)\b/i.test(
        loc,
      ) ||
      (/\blondon\b/i.test(loc) && !/(?:\bcanada\b|\bontario\b|[-,\s](?:ca|on)\b)/i.test(loc))
    ) {
      return { timeZone: 'Europe/London', country: 'OTHER' };
    }

    // Middle East transit & destination hubs
    if (/\b(?:uae|united arab emirates|dubai|abu dhabi|sharjah|ajman)\b|[-,\s]ae\b/i.test(loc)) {
      return { timeZone: 'Asia/Dubai', country: 'OTHER' };
    }
    if (/\b(?:saudi arabia|riyadh|jeddah|dammam|dhahran)\b|[-,\s]sa\b/i.test(loc)) {
      return { timeZone: 'Asia/Riyadh', country: 'OTHER' };
    }
    if (/\b(?:qatar|doha)\b|[-,\s]qa\b/i.test(loc)) return { timeZone: 'Asia/Qatar', country: 'OTHER' };
    if (/\b(?:bahrain|manama|muharraq)\b|[-,\s]bh\b/i.test(loc)) return { timeZone: 'Asia/Bahrain', country: 'OTHER' };
    if (/\bkuwait\b|[-,\s]kw\b/i.test(loc)) return { timeZone: 'Asia/Kuwait', country: 'OTHER' };
    if (/\b(?:oman|muscat)\b|[-,\s]om\b/i.test(loc)) return { timeZone: 'Asia/Muscat', country: 'OTHER' };

    // Asia-Pacific hubs
    if (/\bsingapore\b|[-,\s]sg\b/i.test(loc)) return { timeZone: 'Asia/Singapore', country: 'OTHER' };
    if (/\b(?:hong kong|chek lap kok)\b|[-,\s]hk\b/i.test(loc)) return { timeZone: 'Asia/Hong_Kong', country: 'OTHER' };
    if (/\b(?:china|shanghai|shenzhen|guangzhou|beijing|hangzhou)\b|[-,\s]cn\b/i.test(loc)) return { timeZone: 'Asia/Shanghai', country: 'OTHER' };
    if (/\b(?:taiwan|taipei|taoyuan)\b|[-,\s]tw\b/i.test(loc)) return { timeZone: 'Asia/Taipei', country: 'OTHER' };
    if (/\b(?:japan|tokyo|narita|haneda|osaka|kansai|utsunomiyashi|utsunomiya)\b|[-,\s]jp\b/i.test(loc)) {
      return { timeZone: 'Asia/Tokyo', country: 'OTHER' };
    }
    if (/\b(?:korea|seoul|incheon)\b|[-,\s]kr\b/i.test(loc)) return { timeZone: 'Asia/Seoul', country: 'OTHER' };
    if (/\b(?:malaysia|kuala lumpur|sepang|penang|subang|senai)\b|[-,\s]my\b/i.test(loc)) {
      return { timeZone: 'Asia/Kuala_Lumpur', country: 'OTHER' };
    }
    if (/\b(?:thailand|bangkok)\b|[-,\s]th\b/i.test(loc)) return { timeZone: 'Asia/Bangkok', country: 'OTHER' };

    // Europe (notice Delaware uses ", DE" so hyphen "-de" or "germany"/city catches Germany cleanly)
    if (/\b(?:germany|leipzig|frankfurt|cologne|koeln|köln|munich|berlin|hamburg)\b|-\s*de\b/i.test(loc)) {
      return { timeZone: 'Europe/Berlin', country: 'OTHER' };
    }
    if (/\b(?:netherlands|amsterdam|schiphol|rotterdam)\b|-\s*nl\b/i.test(loc)) return { timeZone: 'Europe/Amsterdam', country: 'OTHER' };
    if (/\b(?:france|paris|roissy|charles de gaulle|lyon)\b|-\s*fr\b/i.test(loc)) return { timeZone: 'Europe/Paris', country: 'OTHER' };
    if (/\b(?:belgium|brussels|liege|antwerp)\b|-\s*be\b/i.test(loc)) return { timeZone: 'Europe/Brussels', country: 'OTHER' };
    if (/\b(?:italy|milan|malpensa|rome|bologna)\b|-\s*it\b/i.test(loc)) return { timeZone: 'Europe/Rome', country: 'OTHER' };
    if (/\b(?:spain|madrid|barcelona|valencia)\b|-\s*es\b/i.test(loc)) return { timeZone: 'Europe/Madrid', country: 'OTHER' };
    if (/\b(?:ireland|dublin|shannon|cork)\b|-\s*ie\b/i.test(loc)) return { timeZone: 'Europe/Dublin', country: 'OTHER' };
    if (/\b(?:switzerland|zurich|basel|geneva|kloten)\b|-\s*ch\b/i.test(loc)) return { timeZone: 'Europe/Zurich', country: 'OTHER' };

    // Canada (require explicit Canadian province/city/country, NOT bare "Ontario, CA")
    if (/\b(?:vancouver|richmond, bc|victoria, bc)\b/i.test(loc)) return { timeZone: 'America/Vancouver', country: 'OTHER' };
    if (/\b(?:calgary|edmonton|winnipeg)\b/i.test(loc)) return { timeZone: 'America/Edmonton', country: 'OTHER' };
    if (
      /\b(?:canada|toronto|mississauga|brampton|markham|hamilton|ottawa|montreal|mirabel|quebec|scarborough)\b|-\s*ca\b/i.test(
        loc,
      ) ||
      (/\bontario\b/i.test(loc) && !/,\s*ca(?=$|[-,\s])/i.test(loc))
    ) {
      return { timeZone: 'America/Toronto', country: 'OTHER' };
    }

    // Australia & New Zealand
    if (/\bperth\b/i.test(loc)) return { timeZone: 'Australia/Perth', country: 'OTHER' };
    if (/\b(?:brisbane|gold coast)\b/i.test(loc)) return { timeZone: 'Australia/Brisbane', country: 'OTHER' };
    if (/\badelaide\b/i.test(loc)) return { timeZone: 'Australia/Adelaide', country: 'OTHER' };
    if (/\b(?:australia|sydney|melbourne|canberra|hobart)\b|[-,\s]au\b/i.test(loc)) {
      return { timeZone: 'Australia/Sydney', country: 'OTHER' };
    }
    if (/\b(?:new zealand|auckland|wellington|christchurch)\b|[-,\s]nz\b/i.test(loc)) {
      return { timeZone: 'Pacific/Auckland', country: 'OTHER' };
    }
  }

  // United States: explicit state codes & full state names always win over ambiguous town names
  const explicitUsStateTz = resolveUsStateTimeZone(loc);
  if (explicitUsStateTz) {
    const isTransitRelay = /\bcincinnati\s+hub\b/i.test(loc);
    return { timeZone: explicitUsStateTz, country: 'US', isTransitRelay };
  }

  // Unambiguous major US metropolitan/courier hub cities (without state code)
  if (/\b(?:honolulu)\b/i.test(loc)) return { timeZone: 'Pacific/Honolulu', country: 'US' };
  if (/\b(?:anchorage)\b/i.test(loc)) return { timeZone: 'America/Anchorage', country: 'US' };
  if (
    /\b(?:los angeles|lax|san francisco|sfo|oakland|san diego|sacramento|fremont|sunnyvale|milpitas|seattle|tacoma|las vegas|reno)\b/i.test(
      loc,
    ) ||
    (/\bsan jose\b/i.test(loc) && !/-\s*cr\b|\bcosta rica\b/i.test(loc))
  ) {
    return { timeZone: 'America/Los_Angeles', country: 'US' };
  }
  if (/\b(?:phoenix|tucson|mesa)\b/i.test(loc)) return { timeZone: 'America/Phoenix', country: 'US' };
  if (/\b(?:denver|salt lake|albuquerque|boise)\b/i.test(loc)) {
    return { timeZone: 'America/Denver', country: 'US' };
  }
  if (
    /\b(?:chicago|ord|franklin park|dallas|dfw|fort worth|houston|iah|sugarland|sugar land|austin|san antonio|pflugerville|aubrey|memphis|nashville|minneapolis|st\.?\s*louis|kansas city|milwaukee|new orleans|omaha|tulsa|oklahoma city|naperville)\b/i.test(
      loc,
    )
  ) {
    return { timeZone: 'America/Chicago', country: 'US' };
  }
  if (/\b(?:indianapolis)\b/i.test(loc)) {
    return { timeZone: 'America/Indiana/Indianapolis', country: 'US' };
  }
  if (
    /\b(?:new york|jfk|ewr|newark|jersey city|edison|piscataway|east windsor|philadelphia|boston|miami|atlanta|charlotte|raleigh|cincinnati|cvg|louisville|sdf|detroit|cleveland|pittsburgh|baltimore|tampa|orlando|wesley chapel|glen allen|brambleton|ashburn|aldie|washington,?\s*d\.?\s*c\.?)\b/i.test(
      loc,
    )
  ) {
    const isTransitRelay = /\bcincinnati\s+hub\b/i.test(loc);
    return { timeZone: 'America/New_York', country: 'US', isTransitRelay };
  }

  // Generic US scan with ambiguous or bare town name (e.g. "Chesterfield-US", "Bloomington-US"):
  // let package-level context infer the state's timezone before defaulting to America/New_York.
  if (looksExplicitlyUS) {
    return { timeZone: null, country: 'US' };
  }

  return { timeZone: null, country: null };
}

function parseEventTimestamp(
  rawDate: string | null | undefined,
  shipmentType?: string | null,
  locationText?: string | null,
  overrideTimeZone?: string | null,
): Date | null {
  if (!rawDate) return null;
  const ts = String(rawDate).trim();
  if (!ts) return null;

  const isInternational = isInternationalShipment(shipmentType);
  const normalizedSep = ts.includes(' ') && !ts.includes('T') ? ts.replace(' ', 'T') : ts;

  // Check if string carries a genuine non-UTC offset (e.g. +05:30, -05:00, +0100)
  const hasAnyOffset = /(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/.test(normalizedSep);
  const hasZeroOffset = /(?:[zZ]|[+-]00(?::?00)?)$/.test(normalizedSep);

  if (hasAnyOffset && !hasZeroOffset) {
    const parsedExplicit = new Date(normalizedSep);
    if (isNaN(parsedExplicit.getTime()) || parsedExplicit.getFullYear() <= 1970) {
      return null;
    }
    return parsedExplicit;
  }

  // TrackingMore V5 omits offsets or attaches dummy Z / +00:00 onto local facility wall-clock times.
  const stripped = normalizedSep.replace(/(?:[zZ]|[+-]00(?::?00)?)$/, '');
  const partsMatch = stripped.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?$/
  );

  if (partsMatch) {
    const year = Number(partsMatch[1]);
    const month = Number(partsMatch[2]);
    const day = Number(partsMatch[3]);
    const hour = partsMatch[4] ? Number(partsMatch[4]) : 0;
    const minute = partsMatch[5] ? Number(partsMatch[5]) : 0;
    const second = partsMatch[6] ? Number(partsMatch[6]) : 0;

    if (year <= 1970 || month < 1 || month > 12 || day < 1 || day > 31) {
      return null;
    }

    const resolvedDetails = resolveScanTimeZoneDetails(locationText, isInternational);
    const timeZone =
      overrideTimeZone ||
      resolvedDetails.timeZone ||
      (resolvedDetails.country === 'US' ? 'America/New_York' : 'UTC');
    if (timeZone === 'UTC') {
      const parsedUtc = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
      return isNaN(parsedUtc.getTime()) ? null : parsedUtc;
    }
    try {
      const zoned = zonedWallClockToUtcDate(year, month, day, hour, minute, second, timeZone);
      if (!isNaN(zoned.getTime()) && zoned.getFullYear() > 1970) {
        return zoned;
      }
    } catch {
      // Fallback below if Intl timeZone lookup fails
    }
  }

  const parsed = new Date(normalizedSep);
  if (isNaN(parsed.getTime()) || parsed.getFullYear() <= 1970) {
    return null;
  }

  return parsed;
}

function buildV5EventLocation(cp: TrackingMoreV5Event, trackingNumber: string): string {
  const explicit = sanitizeTrackingMoreText(cp.location, trackingNumber);
  if (explicit) return explicit;

  const parts = [cp.city, cp.state, cp.postal_code]
    .map((p) => sanitizeTrackingMoreText(p, trackingNumber))
    .filter(Boolean);

  return parts.join(', ');
}

/**
 * Normalizes a TrackingMore V5 package object (from search, import, or webhook) into sanitized,
 * deduplicated, chronologically ordered checkpoints plus overall status, EDD, and delivery_date.
 */
export function normalizeTrackingMorePayload(
  item: TrackingMoreV5Package,
  officialTrackingId?: string | null,
  _courierCode?: string | null,
  shipmentType?: string | null,
  packageContext?: TrackingMorePackageContext | null,
): NormalizedTrackingMorePayload {
  const trackingNumber = officialTrackingId || item.tracking_number;
  const mainStatus = (item.status || '').trim().toLowerCase();
  const mainSubStatus = (item.sub_status || '').trim();
  const latestMilestone = (item.latest_milestone || '').trim();
  const isInternational = isInternationalShipment(shipmentType);

  const receiverHintStr = [
    packageContext?.receiverCity,
    packageContext?.receiverState,
    packageContext?.receiverCountry,
    packageContext?.destination,
  ]
    .filter(Boolean)
    .join(', ');
  const receiverTzInfo = resolveScanTimeZoneDetails(receiverHintStr, isInternational);

  const rawEvents = Array.isArray(item.events) ? item.events : [];
  const preparedEvents = rawEvents
    .filter((cp): cp is TrackingMoreV5Event => Boolean(cp && typeof cp === 'object'))
    .map((cp) => {
      const rawDetail =
        cp.detail ||
        (cp as any).event_description ||
        (cp as any).details ||
        '';
      const cleanDetail = translateCarrierCheckpointText(
        stripGluedTrackingMoreFragments(
          sanitizeTrackingMoreText(rawDetail, trackingNumber)
        )
      );
      const cleanLocation = buildV5EventLocation(cp, trackingNumber);
      const locationHint = [cp.location, cp.city, cp.state, cleanDetail]
        .filter(Boolean)
        .join(', ');
      const tzInfo = resolveScanTimeZoneDetails(locationHint, isInternational);
      return { cp, cleanDetail, cleanLocation, locationHint, tzInfo };
    });

  // Identify best non-customs-gateway local US timezone (e.g. EAST WINDSOR, NJ or BLOOMINGTON, IL)
  // so ambiguous town names like "Chesterfield-US" inherit the shipment's actual local US timezone.
  const localUsFacilityTz =
    preparedEvents.find((e) => e.tzInfo.country === 'US' && e.tzInfo.timeZone && !e.tzInfo.isTransitRelay)
      ?.tzInfo.timeZone ||
    preparedEvents.find((e) => e.tzInfo.country === 'US' && e.tzInfo.timeZone)?.tzInfo.timeZone ||
    (receiverTzInfo.country === 'US' ? receiverTzInfo.timeZone : null) ||
    null;

  const indexedCheckpoints: Array<NormalizedTrackingMoreCheckpoint & { _rawIdx: number }> = [];
  const seenKeys = new Set<string>();

  for (let idx = 0; idx < preparedEvents.length; idx++) {
    const { cp, cleanDetail, cleanLocation, locationHint, tzInfo } = preparedEvents[idx];

    let overrideTimeZone: string | null = null;
    if (isInternational && !tzInfo.timeZone) {
      if (tzInfo.country === 'US') {
        // Find nearest unambiguous non-relay US facility event first, then any US facility, then receiver/default
        let nearestUsTz: string | null = null;
        let bestDist = Infinity;
        for (let j = 0; j < preparedEvents.length; j++) {
          const other = preparedEvents[j];
          if (other.tzInfo.country === 'US' && other.tzInfo.timeZone && !other.tzInfo.isTransitRelay) {
            const d = Math.abs(j - idx);
            if (d < bestDist) {
              bestDist = d;
              nearestUsTz = other.tzInfo.timeZone;
            }
          }
        }
        overrideTimeZone = nearestUsTz || localUsFacilityTz || 'America/New_York';
      } else if (
        !cleanLocation &&
        /\b(?:clearing\s+agency|customs\s+clearance|import\s+clearance)\b/i.test(cleanDetail)
      ) {
        overrideTimeZone =
          localUsFacilityTz ||
          receiverTzInfo.timeZone ||
          (receiverTzInfo.country === 'US' ? 'America/New_York' : null);
      }
    }

    const occurredAt = parseEventTimestamp(
      cp.event_date,
      shipmentType,
      locationHint,
      overrideTimeZone,
    );
    if (!occurredAt) continue;

    const hasOwnSignal = Boolean(
      (cp.event_status || '').trim() ||
      (cp.event_substatus || '').trim() ||
      (cp.milestone || '').trim() ||
      cleanDetail
    );
    const cpStatus = cp.event_status || (hasOwnSignal ? '' : mainStatus);
    const cpSubstatus = cp.event_substatus || (hasOwnSignal ? '' : mainSubStatus);
    const cpMilestone = cp.milestone || (hasOwnSignal ? '' : latestMilestone);

    const mappedStatus = mapTrackingMoreStatus(cpStatus, cpSubstatus, cleanDetail, cpMilestone);
    const finalNote = cleanDetail || mappedStatus;

    const dedupKey = `${occurredAt.getTime()}::${finalNote.toLowerCase()}::${cleanLocation.toLowerCase()}`;
    if (seenKeys.has(dedupKey)) {
      continue;
    }
    seenKeys.add(dedupKey);

    indexedCheckpoints.push({
      status: mappedStatus,
      location: cleanLocation,
      note: finalNote,
      occurred_at: occurredAt,
      raw_status: cpStatus || 'unknown',
      _rawIdx: idx,
    });
  }

  // Detect whether the upstream carrier returned events newest-first (standard in TrackingMore V5)
  // so equal-timestamp events preserve true carrier order when sorted oldest-first.
  const firstTime = indexedCheckpoints[0]?.occurred_at.getTime() ?? 0;
  const lastTime = indexedCheckpoints[indexedCheckpoints.length - 1]?.occurred_at.getTime() ?? 0;
  const isInputReverseChronological = firstTime >= lastTime;

  indexedCheckpoints.sort((a, b) => {
    const diff = a.occurred_at.getTime() - b.occurred_at.getTime();
    if (diff !== 0) return diff;
    return isInputReverseChronological ? b._rawIdx - a._rawIdx : a._rawIdx - b._rawIdx;
  });

  const dedupedCheckpoints: NormalizedTrackingMoreCheckpoint[] = indexedCheckpoints.map(
    ({ _rawIdx: _omitIdx, ...checkpoint }) => checkpoint
  );

  const latestCheckpoint =
    dedupedCheckpoints.length > 0 ? dedupedCheckpoints[dedupedCheckpoints.length - 1] : null;

  const rawOverallStatus = mainStatus
    ? mapTrackingMoreStatus(mainStatus, mainSubStatus, latestCheckpoint?.note, latestMilestone)
    : latestCheckpoint?.status || 'Shipment Created';
  const overallStatus = rawOverallStatus === 'Pickup Requested' ? 'Shipment Created' : rawOverallStatus;

  const deliveryLocationHint = [
    latestCheckpoint?.location,
    latestCheckpoint?.note,
    receiverHintStr,
  ]
    .filter(Boolean)
    .join(', ');
  const deliveryTzInfo = resolveScanTimeZoneDetails(deliveryLocationHint, isInternational);
  const deliveryOverrideTz =
    isInternational && !deliveryTzInfo.timeZone && deliveryTzInfo.country === 'US'
      ? localUsFacilityTz || 'America/New_York'
      : null;

  const deliveryDate = parseEventTimestamp(
    item.delivery_date,
    shipmentType,
    deliveryLocationHint,
    deliveryOverrideTz,
  );
  const currentLocation = latestCheckpoint?.location || '';
  const estimatedDelivery = extractTrackingMoreEdd(item);

  return {
    delivery_status: mainStatus || 'pending',
    sub_status: mainSubStatus.toLowerCase(),
    current_status: overallStatus,
    current_location: currentLocation,
    estimated_delivery: estimatedDelivery,
    delivery_date: deliveryDate,
    last_scan_at: latestCheckpoint?.occurred_at ?? deliveryDate ?? null,
    checkpoints: dedupedCheckpoints,
  };
}
