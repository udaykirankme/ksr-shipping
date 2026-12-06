import { parseCalendarDate } from '@/lib/datetime';
import { KSRTrackingStatus } from './types';
import { TrackingMoreV5Event, TrackingMoreV5Package } from '@/server/services/trackingmore';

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

  const isReturn =
    ds === 'return' ||
    ms === 'return' ||
    /\brto\b/i.test(combined) ||
    combined.includes('return_to_') ||
    combined.includes('return to origin') ||
    combined.includes('return to sender') ||
    combined.includes('return to shipper') ||
    combined.includes('returned to shipper') ||
    combined.includes('returned to sender') ||
    combined.includes('returned to origin') ||
    combined.includes('return in transit') ||
    sub.startsWith('return');

  if (isReturn) {
    if (combined.includes('out_for_delivery') || combined.includes('out for delivery') || /\bofd\b/i.test(combined)) {
      return 'Return Out For Delivery';
    }
    return 'Returned';
  }

  if (
    sub.includes('cancel') ||
    combined.includes('shipment cancelled') ||
    combined.includes('order cancelled') ||
    combined.includes('canceled by') ||
    combined.includes('cancelled by')
  ) {
    return 'Cancelled';
  }

  switch (ds) {
    case 'delivered':
      return 'Delivered';

    case 'out_for_delivery':
      return 'Out For Delivery';

    case 'available_for_pickup':
      if (combined.includes('out_for_delivery') || combined.includes('out for delivery')) {
        return 'Out For Delivery';
      }
      return 'At Hub';

    case 'in_transit':
      if (
        ms === 'picked_up' ||
        sub === 'picked_up' ||
        sub.includes('pickup') ||
        combined.includes('picked up') ||
        combined.includes('shipment picked up') ||
        combined.includes('collected from')
      ) {
        return 'Picked Up';
      }
      if (
        ms === 'out_for_delivery' ||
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
      return 'In Transit';

    case 'delivery_attempted':
    case 'exception':
    case 'expired':
    case 'info_mistake':
      return 'Delivery Exception';

    case 'processing':
    case 'pending':
    case 'querying':
      return 'Shipment Created';

    default:
      if (ms === 'out_for_delivery' || combined.includes('out_for_delivery') || combined.includes('out for delivery') || /\bofd\b/i.test(combined)) {
        return 'Out For Delivery';
      }
      if (
        ms === 'delivered' ||
        (combined.includes('delivered') &&
          !combined.includes('undeliver') &&
          !combined.includes('attempt') &&
          !combined.includes('failed'))
      ) {
        return 'Delivered';
      }
      if (ms === 'picked_up' || combined.includes('picked up') || combined.includes('collected')) {
        return 'Picked Up';
      }
      if (ms === 'in_transit' || combined.includes('transit') || combined.includes('departed') || combined.includes('arrived')) {
        return 'In Transit';
      }
      return 'Shipment Created';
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

function parseEventTimestamp(rawDate: string | null | undefined): Date | null {
  if (!rawDate) return null;
  let ts = String(rawDate).trim();
  if (!ts) return null;

  // Normalize "YYYY-MM-DD HH:mm:ss" without explicit timezone offset to IST (+05:30)
  if (!/[zZ]|[+-]\d{2}(?::?\d{2})?$/.test(ts)) {
    ts = ts.includes(' ') ? `${ts.replace(' ', 'T')}+05:30` : `${ts}T00:00:00+05:30`;
  }

  const parsed = new Date(ts);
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
  officialTrackingId?: string | null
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

    const occurredAt = parseEventTimestamp(cp.event_date);
    if (!occurredAt) continue;

    const cleanDetail = sanitizeTrackingMoreText(cp.detail || '', trackingNumber);
    const cleanLocation = buildV5EventLocation(cp, trackingNumber);
    const cpStatus = cp.event_status || mainStatus;
    const cpSubstatus = cp.event_substatus || mainSubStatus;
    const cpMilestone = cp.milestone || latestMilestone;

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
      raw_status: cpStatus || mainStatus || 'unknown',
    });
  }

  // Sort chronologically ascending (oldest first)
  dedupedCheckpoints.sort((a, b) => a.occurred_at.getTime() - b.occurred_at.getTime());

  const latestCheckpoint =
    dedupedCheckpoints.length > 0 ? dedupedCheckpoints[dedupedCheckpoints.length - 1] : null;

  const overallStatus = mainStatus
    ? mapTrackingMoreStatus(mainStatus, mainSubStatus, latestCheckpoint?.note, latestMilestone)
    : latestCheckpoint?.status || 'Shipment Created';

  const deliveryDate = parseEventTimestamp(item.delivery_date);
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
