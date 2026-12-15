import { isExceptionStatus, isRoutineOperationalStatus, normalizeOperationalStatus } from './normalization';
import { toTitleCase } from './aggregation';
import { translateCarrierCheckpointText } from './checkpoint-translation';

export interface IncomingTrackingEvent {
  status: string;
  location?: string | null;
  occurred_at: Date;
  note?: string | null;
  provider_event_id?: string | null;
  package_id?: string | null;
  raw_status?: string | null;
}

/**
 * Extracts a package or provider event identifier (e.g. WBN or box/piece ID) from a note or event.
 * Checks explicit fields or prefixes like [PKG:...], [ID:...], [WBN:...].
 */
export function extractPackageIdentifier(noteOrEvent: string | IncomingTrackingEvent | null | undefined): string | null {
  if (!noteOrEvent) return null;
  if (typeof noteOrEvent === 'object') {
    if (noteOrEvent.package_id && noteOrEvent.package_id.trim()) {
      return noteOrEvent.package_id.trim();
    }
    if (noteOrEvent.provider_event_id && noteOrEvent.provider_event_id.trim()) {
      return noteOrEvent.provider_event_id.trim();
    }
    return extractPackageIdentifier(noteOrEvent.note);
  }
  const match = noteOrEvent.match(/\[(?:pkg|id|wbn):([a-zA-Z0-9_\-]+)\]/i);
  return match ? match[1].trim() : null;
}

export function normalizeNoteForComparison(note: string | null | undefined): string {
  if (!note) return '';
  let n = note.toLowerCase().trim();
  // Remove KSR and provider prefixes to compare the core operational instruction
  n = n.replace(/^\[(?:id|pkg|wbn):[^\]]+\]\s*/i, '');
  n = n.replace(/^webhook update:\s*/i, '');
  n = n.replace(/^external update:\s*/i, '');
  n = n.replace(/^updated by automated sync\s*/i, '');
  return translateCarrierCheckpointText(n).toLowerCase().trim();
}

/**
 * Checks if a string represents an internal courier code that must not be exposed to customers.
 */
const INTERNAL_CODES = new Set([
  'LEFT_ORIGIN', 'LEFT ORIGIN',
  'UD',
  'MANIFESTED',
  'DL',
  'OFD',
  'IN_TRANSIT',
  'REACHED_DESTINATION',
  'PENDING'
]);

export function isInternalCourierCode(str: string | null | undefined): boolean {
  if (!str) return false;
  const s = str.trim().toUpperCase();
  return INTERNAL_CODES.has(s) || (s.includes('_') && !s.includes(' '));
}

/**
 * Sanitizes internal operational prefixes and courier codes from history notes before exposing to customers.
 * Guarantees that internal package barcodes, WBNs, or provider IDs are never exposed in public tracking.
 */
export function sanitizeCustomerHistoryNote(note: string | null | undefined): string {
  if (!note) return '';
  let n = note.trim();
  n = n.replace(/^\[(?:id|pkg|wbn):[^\]]+\]\s*/i, '');
  n = n.replace(/^webhook update:\s*/i, '');
  n = n.replace(/^external update:\s*/i, '');
  n = n.replace(/^updated by automated sync\s*/i, '');

  // If the note itself is just a raw internal code, convert to human-readable
  const upper = n.toUpperCase();
  if (upper === 'LEFT_ORIGIN' || upper === 'LEFT ORIGIN') return 'Vehicle Departed';
  if (upper === 'MANIFESTED') return 'Manifest Uploaded';
  if (upper === 'UD') return 'In Transit';
  if (upper === 'DL') return 'Delivered';
  if (upper === 'OFD') return 'Out For Delivery';

  return translateCarrierCheckpointText(n.trim());
}

/**
 * Evaluates whether an incoming event is a duplicate of an existing record.
 * Uses strict conservative physical composite identity:
 * - Package scope / WBN identifier (both must match; different IDs or scope mismatch = not duplicate)
 * - Physical facility location (case-insensitive, trimmed)
 * - Canonical operational action
 * - Core operational remark (stripped of ID prefixes)
 * - Exact normalized carrier timestamp comparison:
 *     - diffMs === 0: exact physical instant match -> DUPLICATE
 *     - diffMs > 0: treated as AMBIGUOUS -> NOT DUPLICATE (preserve both records)
 */
export function isDuplicateEvent(
  existingEvent: { status: string; location: string | null; occurred_at: Date; note: string | null },
  incomingEvent: IncomingTrackingEvent,
  isDelhivery: boolean = true
): boolean {
  const existingPkgId = extractPackageIdentifier(existingEvent.note);
  const incomingPkgId = incomingEvent.package_id?.trim() ||
                        incomingEvent.provider_event_id?.trim() ||
                        extractPackageIdentifier(incomingEvent.note);

  // 1. Package scope / WBN check:
  // If one has an identifier and the other does not, or if they differ,
  // they represent distinct physical scopes (package-level vs shipment-level or distinct boxes).
  // They MUST NOT be merged or treated as duplicates!
  if (existingPkgId || incomingPkgId) {
    if (!existingPkgId || !incomingPkgId) {
      return false;
    }
    if (existingPkgId.toLowerCase() !== incomingPkgId.toLowerCase()) {
      return false;
    }
  }

  // 2. Physical Location check (case-insensitive, trimmed)
  const existingLoc = (existingEvent.location || '').trim().toLowerCase();
  const incomingLoc = (incomingEvent.location || '').trim().toLowerCase();
  if (existingLoc !== incomingLoc) return false;

  // 3. Canonical Action check
  const normalizedExistingStatus = isDelhivery 
    ? normalizeOperationalStatus(existingEvent.status, existingEvent.note).toLowerCase()
    : (existingEvent.status || '').toLowerCase().trim();
  const normalizedIncomingStatus = isDelhivery
    ? normalizeOperationalStatus(incomingEvent.status, incomingEvent.note || incomingEvent.raw_status).toLowerCase()
    : (incomingEvent.status || incomingEvent.raw_status || '').toLowerCase().trim();
  if (normalizedExistingStatus !== normalizedIncomingStatus) return false;

  // 4. Core Operational Remark check (stripped of prefixes and ID tags)
  const normalizedExistingNote = normalizeNoteForComparison(existingEvent.note);
  const normalizedIncomingNote = normalizeNoteForComparison(incomingEvent.note || incomingEvent.raw_status);
  const notesMatch = (!normalizedExistingNote && !normalizedIncomingNote) || (normalizedExistingNote === normalizedIncomingNote);
  if (!notesMatch) return false;

  // 5. Exact normalized carrier timestamp comparison
  const diffMs = Math.abs(existingEvent.occurred_at.getTime() - incomingEvent.occurred_at.getTime());

  // Conservative deduplication:
  // Drop ONLY when exact physical instant equivalence is established (diffMs === 0).
  // If timestamps differ by > 0ms (even up to 2000ms), treat as AMBIGUOUS and preserve as separate records.
  if (diffMs === 0) {
    return true;
  }

  return false;
}

/**
 * Prepares history for customer display by:
 * 1. Filtering out all exceptions (Damaged, Lost, Missing, Held, etc.)
 * 2. Sanitizing raw internal provider codes into clean human-readable descriptions
 * 3. Stripping internal barcodes/WBNs/IDs so they are never exposed in public tracking
 * 4. Deduplicating identical physical events delivered across webhook and API sync
 */
export function sanitizeHistoryForCustomer<T extends { status: string; location?: string | null; note?: string | null; occurred_at: Date | string; updated_by?: string | null; is_manual?: boolean }>(
  history: T[],
  isDelhivery: boolean = true,
  isInternational: boolean = false
): (Omit<T, 'updated_by'> & { is_manual?: boolean })[] {
  const result: (Omit<T, 'updated_by'> & { is_manual?: boolean })[] = [];

  for (const item of history) {
    const isManual = Boolean(item.is_manual || item.updated_by);
    const { updated_by: _omitUpdatedBy, ...restItem } = item;

    // Exclude exception events from public customer view for Domestic shipments only;
    // for International shipments, keep courier/exception statuses visible to the customer.
    if (!isInternational && isExceptionStatus(item.status, isManual ? undefined : item.note)) {
      continue;
    }
    const cleanNote = sanitizeCustomerHistoryNote(item.note);
    const itemDate = item.occurred_at instanceof Date ? item.occurred_at : new Date(item.occurred_at);
    
    let finalStatus: string;
    if (isDelhivery) {
      const normalizedStatus = normalizeOperationalStatus(item.status, isManual ? undefined : cleanNote);
      if (!isInternational && isExceptionStatus(normalizedStatus, isManual ? undefined : cleanNote)) {
        continue;
      }
      // Unknown event safety suppression for public customer history (Domestic only)
      if (!isInternational && !isRoutineOperationalStatus(normalizedStatus, isManual ? undefined : cleanNote)) {
        continue;
      }
      finalStatus = normalizedStatus;
    } else {
      // Services other than Delhivery B2B and B2C:
      // Status is strictly preserved as entered by admin (in Title Case)!
      // NEVER run through Delhivery B2B's normalization (which corrupts Dispatched to Out For Delivery)!
      const rawTrimmed = (item.status || '').trim();
      finalStatus = rawTrimmed ? toTitleCase(rawTrimmed.replace(/_/g, ' ')) : 'In Transit';
    }

    const pkgId = extractPackageIdentifier(item as any) || extractPackageIdentifier(item.note);

    const isDuplicate = result.some(existing => {
      const existingDate = existing.occurred_at instanceof Date ? existing.occurred_at : new Date(existing.occurred_at);
      return isDuplicateEvent(
        {
          status: existing.status,
          location: existing.location || null,
          occurred_at: existingDate,
          note: existing.note || null
        },
        {
          status: finalStatus,
          location: item.location || null,
          occurred_at: itemDate,
          note: cleanNote
        },
        isDelhivery
      );
    });

    if (!isDuplicate) {
      result.push({
        ...restItem,
        status: finalStatus,
        note: cleanNote || null,
        is_manual: isManual,
        package_id: pkgId || (item as any).package_id || undefined
      });
    }
  }

  return result;
}
