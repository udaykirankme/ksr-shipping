import { parseCalendarDate } from '@/lib/datetime';
import { KSRTrackingStatus } from './types';
import type { TrackingMoreV5Event, TrackingMoreV5Package } from '@/server/services/trackingmore';

function classifyRoutineCheckpointText(combined: string): KSRTrackingStatus | string | null {
  const hasCompletedPickup =
    /\bpicked[\s_-]*up\b/i.test(combined) ||
    /\bpick[\s_-]*up\s+done\b/i.test(combined) ||
    /\bcollected\b/i.test(combined);

  if (
    !hasCompletedPickup &&
    (combined.includes('not picked') ||
      combined.includes('not_picked') ||
      combined.includes('awaiting pickup') ||
      combined.includes('ready for pickup') ||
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
    combined.includes('arrived at hub') ||
    combined.includes('at hub') ||
    combined.includes('arrived at destination') ||
    combined.includes('reached destination')
  ) {
    return 'At Hub';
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
    /\bscheduled\s+delivery\b/i.test(textLower)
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
        combined.includes('received')
      ) {
        return 'In Transit';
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

/**
 * Infers the IANA timezone of a carrier scan location so wall-clock timestamps
 * returned by TrackingMore without an offset (or tagged with dummy Z / +00:00)
 * are converted accurately into UTC instants.
 */
function resolveScanTimeZone(
  locationText?: string | null,
  isInternational: boolean = false,
): string {
  if (!isInternational) {
    return 'Asia/Kolkata';
  }

  const loc = (locationText || '').trim().toLowerCase();
  if (!loc) {
    return 'UTC';
  }

  const looksExplicitlyUS =
    /(?:\busa\b|\bunited states\b|\bindiana\b|\bindianapolis\b|[-,\s]us\b)/i.test(loc);

  // India origins & gateways (e.g. "HYDERABAD-IN", "BANGALORE-INDIA", "MUMBAI, IN")
  if (
    /\bindia\b|\b(?:hyderabad|secunderabad|bangalore|bengaluru|mumbai|bombay|new delhi|delhi|chennai|madras|kolkata|calcutta|pune|ahmedabad|surat|jaipur|kochi|cochin|visakhapatnam|vijayawada|tirupati|sikar|gurugram|gurgaon|noida|faridabad|ghaziabad|lucknow|kanpur|indore|bhopal|nagpur|nashik|vadodara|rajkot|chandigarh|coimbatore|madurai|trichy|trivandrum|thiruvananthapuram|mangalore|mysore|bhubaneswar|patna|ranchi|raipur|guwahati|ludhiana|amritsar|hyd|blr|bom|del|maa|ccu)\b/i.test(
      loc,
    ) ||
    (!looksExplicitlyUS && /(?:^|[-,\s])in\b/i.test(loc))
  ) {
    return 'Asia/Kolkata';
  }

  // United States hubs & cities
  if (
    looksExplicitlyUS ||
    /\b(?:cincinnati|memphis|louisville|indianapolis|chesterfield|anchorage|honolulu|new york|newark|los angeles|chicago|miami|atlanta|houston|dallas|fort worth|austin|san antonio|san francisco|oakland|san diego|san jose|sacramento|seattle|portland|las vegas|boston|philadelphia|phoenix|denver|salt lake|albuquerque|detroit|columbus|charlotte|nashville|minneapolis|st\.?\s*louis|kansas city|milwaukee|new orleans|orlando|tampa|baltimore|raleigh|pittsburgh|cleveland|oklahoma|jfk|ewr|cvg|ord|dfw|lax|sfo|iah|sdf|anc|mia|atl)\b/i.test(
      loc,
    )
  ) {
    if (/\b(?:honolulu|hawaii)\b|[-,\s]hi\b/i.test(loc)) return 'Pacific/Honolulu';
    if (/\b(?:anchorage|alaska)\b|[-,\s]ak\b/i.test(loc)) return 'America/Anchorage';
    if (
      /\b(?:los angeles|lax|ontario|san francisco|sfo|oakland|san diego|san jose|sacramento|seattle|tacoma|portland|las vegas|reno|california|washington|oregon|nevada)\b|[-,\s](?:ca|wa|or|nv)\b/i.test(
        loc,
      )
    ) {
      return 'America/Los_Angeles';
    }
    if (/\b(?:phoenix|tucson|mesa|arizona)\b|[-,\s]az\b/i.test(loc)) return 'America/Phoenix';
    if (
      /\b(?:denver|salt lake|albuquerque|boise|colorado|utah|new mexico)\b|[-,\s](?:co|ut|nm|wy|mt)\b/i.test(
        loc,
      )
    ) {
      return 'America/Denver';
    }
    if (
      /\b(?:memphis|chicago|ord|dallas|dfw|fort worth|houston|iah|austin|san antonio|minneapolis|st\.?\s*louis|chesterfield|kansas city|milwaukee|nashville|new orleans|omaha|tulsa|oklahoma|texas|illinois|tennessee|missouri|minnesota|wisconsin|alabama|louisiana)\b|[-,\s](?:tx|il|tn|mo|mn|wi|al|la|ia|ks|ok|ar|ne|ms)\b/i.test(
        loc,
      )
    ) {
      return 'America/Chicago';
    }
    return 'America/New_York';
  }

  // United Kingdom
  if (
    /\b(?:uk|u\.k\.|united kingdom|great britain|england|scotland|wales|london|heathrow|gatwick|stansted|east midlands|birmingham|manchester|glasgow|edinburgh|leeds|bristol|liverpool|coventry|luton)\b|[-,\s](?:gb|uk)\b/i.test(
      loc,
    )
  ) {
    return 'Europe/London';
  }

  // Middle East transit & destination hubs
  if (/\b(?:uae|united arab emirates|dubai|abu dhabi|sharjah|ajman)\b|[-,\s]ae\b/i.test(loc)) return 'Asia/Dubai';
  if (/\b(?:saudi arabia|riyadh|jeddah|dammam|dhahran)\b|[-,\s]sa\b/i.test(loc)) return 'Asia/Riyadh';
  if (/\b(?:qatar|doha)\b|[-,\s]qa\b/i.test(loc)) return 'Asia/Qatar';
  if (/\b(?:bahrain|manama|muharraq)\b|[-,\s]bh\b/i.test(loc)) return 'Asia/Bahrain';
  if (/\b(?:kuwait)\b|[-,\s]kw\b/i.test(loc)) return 'Asia/Kuwait';
  if (/\b(?:oman|muscat)\b|[-,\s]om\b/i.test(loc)) return 'Asia/Muscat';

  // Asia-Pacific hubs
  if (/\bsingapore\b|[-,\s]sg\b/i.test(loc)) return 'Asia/Singapore';
  if (/\b(?:hong kong|chek lap kok)\b|[-,\s]hk\b/i.test(loc)) return 'Asia/Hong_Kong';
  if (/\b(?:china|shanghai|shenzhen|guangzhou|beijing|hangzhou)\b|[-,\s]cn\b/i.test(loc)) return 'Asia/Shanghai';
  if (/\b(?:taiwan|taipei|taoyuan)\b|[-,\s]tw\b/i.test(loc)) return 'Asia/Taipei';
  if (/\b(?:japan|tokyo|narita|haneda|osaka|kansai)\b|[-,\s]jp\b/i.test(loc)) return 'Asia/Tokyo';
  if (/\b(?:korea|seoul|incheon)\b|[-,\s]kr\b/i.test(loc)) return 'Asia/Seoul';
  if (/\b(?:malaysia|kuala lumpur|sepang|penang|subang|senai)\b|[-,\s]my\b/i.test(loc)) return 'Asia/Kuala_Lumpur';
  if (/\b(?:thailand|bangkok)\b|[-,\s]th\b/i.test(loc)) return 'Asia/Bangkok';

  // Europe
  if (/\b(?:germany|leipzig|frankfurt|cologne|koeln|köln|munich|berlin|hamburg)\b|[-,\s]de\b/i.test(loc)) return 'Europe/Berlin';
  if (/\b(?:netherlands|amsterdam|schiphol|rotterdam)\b|[-,\s]nl\b/i.test(loc)) return 'Europe/Amsterdam';
  if (/\b(?:france|paris|roissy|charles de gaulle|lyon)\b|[-,\s]fr\b/i.test(loc)) return 'Europe/Paris';
  if (/\b(?:belgium|brussels|liege|antwerp)\b|[-,\s]be\b/i.test(loc)) return 'Europe/Brussels';
  if (/\b(?:italy|milan|malpensa|rome|bologna)\b|[-,\s]it\b/i.test(loc)) return 'Europe/Rome';
  if (/\b(?:spain|madrid|barcelona|valencia)\b|[-,\s]es\b/i.test(loc)) return 'Europe/Madrid';
  if (/\b(?:ireland|dublin|shannon|cork)\b|[-,\s]ie\b/i.test(loc)) return 'Europe/Dublin';
  if (/\b(?:switzerland|zurich|basel|geneva)\b|[-,\s]ch\b/i.test(loc)) return 'Europe/Zurich';

  // Canada (checked after US so CA/Ontario with US marker stay US)
  if (/\b(?:vancouver|richmond, bc|victoria, bc)\b/i.test(loc)) return 'America/Vancouver';
  if (/\b(?:calgary|edmonton|winnipeg)\b/i.test(loc)) return 'America/Edmonton';
  if (/\b(?:canada|toronto|mississauga|brampton|markham|hamilton|ottawa|montreal|mirabel|quebec|ontario)\b|[-,\s]ca\b/i.test(loc)) {
    return 'America/Toronto';
  }

  // Australia & New Zealand
  if (/\bperth\b/i.test(loc)) return 'Australia/Perth';
  if (/\b(?:brisbane|gold coast)\b/i.test(loc)) return 'Australia/Brisbane';
  if (/\badelaide\b/i.test(loc)) return 'Australia/Adelaide';
  if (/\b(?:australia|sydney|melbourne|canberra|hobart)\b|[-,\s]au\b/i.test(loc)) return 'Australia/Sydney';
  if (/\b(?:new zealand|auckland|wellington|christchurch)\b|[-,\s]nz\b/i.test(loc)) return 'Pacific/Auckland';

  return 'UTC';
}

function parseEventTimestamp(
  rawDate: string | null | undefined,
  shipmentType?: string | null,
  locationText?: string | null,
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

    const timeZone = resolveScanTimeZone(locationText, isInternational);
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
  shipmentType?: string | null
): NormalizedTrackingMorePayload {
  const trackingNumber = officialTrackingId || item.tracking_number;
  const mainStatus = (item.status || '').trim().toLowerCase();
  const mainSubStatus = (item.sub_status || '').trim();
  const latestMilestone = (item.latest_milestone || '').trim();

  const rawEvents = Array.isArray(item.events) ? item.events : [];
  const dedupedCheckpoints: NormalizedTrackingMoreCheckpoint[] = [];
  const seenKeys = new Set<string>();

  for (const cp of rawEvents) {
    if (!cp || typeof cp !== 'object') continue;

    const locationHint = [cp.location, cp.city, cp.state].filter(Boolean).join(', ');
    const occurredAt = parseEventTimestamp(cp.event_date, shipmentType, locationHint);
    if (!occurredAt) continue;

    const rawDetail =
      cp.detail ||
      (cp as any).event_description ||
      (cp as any).details ||
      '';
    const cleanDetail = stripGluedTrackingMoreFragments(
      sanitizeTrackingMoreText(rawDetail, trackingNumber)
    );
    const cleanLocation = buildV5EventLocation(cp, trackingNumber);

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

    dedupedCheckpoints.push({
      status: mappedStatus,
      location: cleanLocation,
      note: finalNote,
      occurred_at: occurredAt,
      raw_status: cpStatus || 'unknown',
    });
  }

  // Sort chronologically ascending (oldest first)
  dedupedCheckpoints.sort((a, b) => a.occurred_at.getTime() - b.occurred_at.getTime());

  const latestCheckpoint =
    dedupedCheckpoints.length > 0 ? dedupedCheckpoints[dedupedCheckpoints.length - 1] : null;

  const rawOverallStatus = mainStatus
    ? mapTrackingMoreStatus(mainStatus, mainSubStatus, latestCheckpoint?.note, latestMilestone)
    : latestCheckpoint?.status || 'Shipment Created';
  const overallStatus = rawOverallStatus === 'Pickup Requested' ? 'Shipment Created' : rawOverallStatus;

  const deliveryDate = parseEventTimestamp(
    item.delivery_date,
    shipmentType,
    latestCheckpoint?.location,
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
