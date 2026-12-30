export const MAX_BULK_EDIT_TRACKING_ROWS = 200;

export interface BulkEditTrackingInputRow {
  rowIndex?: number;
  tracking_id?: string;
  id?: string;
  current_official_tracking_id?: string;
  new_official_tracking_id: string;
  service?: string;
  current_status?: string;
}

export interface BulkEditTrackingUpdatedItem {
  rowIndex: number;
  id: string;
  tracking_id: string;
  service: string | null;
  old_official_tracking_id: string | null;
  new_official_tracking_id: string;
  status: 'updated' | 'unchanged' | 'would_update';
  sync_status?: 'synced' | 'skipped' | 'failed';
  sync_message?: string;
  new_events?: number;
}

export interface BulkEditTrackingErrorItem {
  rowIndex: number;
  tracking_id?: string;
  id?: string;
  old_official_tracking_id?: string | null;
  new_official_tracking_id?: string;
  error: string;
}

export interface BulkEditTrackingResult {
  dryRun: boolean;
  total: number;
  updatedCount: number;
  skippedCount: number;
  unchangedCount: number;
  syncedCount: number;
  syncFailedCount: number;
  updated: BulkEditTrackingUpdatedItem[];
  errors: BulkEditTrackingErrorItem[];
}

export type TrackingEditSpreadsheetField =
  | 'tracking_id'
  | 'id'
  | 'current_official_tracking_id'
  | 'new_official_tracking_id'
  | 'service'
  | 'current_status';

const HEADER_ALIAS_MAP: Record<string, TrackingEditSpreadsheetField> = {
  tracking_id: 'tracking_id',
  ksr_tracking_id: 'tracking_id',
  ksr_tracking_number: 'tracking_id',
  ksr_id: 'tracking_id',
  tracking_number: 'tracking_id',
  id: 'id',
  shipment_id: 'id',
  shipment_uuid: 'id',
  uuid: 'id',
  current_official_tracking_id: 'current_official_tracking_id',
  current_official_tracking_number: 'current_official_tracking_id',
  old_official_tracking_id: 'current_official_tracking_id',
  old_awb: 'current_official_tracking_id',
  current_awb: 'current_official_tracking_id',
  new_official_tracking_id: 'new_official_tracking_id',
  new_official_tracking_number: 'new_official_tracking_id',
  new_awb: 'new_official_tracking_id',
  new_awb_number: 'new_official_tracking_id',
  official_tracking_id: 'new_official_tracking_id',
  official_tracking_number: 'new_official_tracking_id',
  awb: 'new_official_tracking_id',
  awb_number: 'new_official_tracking_id',
  service: 'service',
  courier_service: 'service',
  current_status: 'current_status',
  status: 'current_status',
};

export function mapTrackingEditHeaderToField(
  rawHeader: string
): TrackingEditSpreadsheetField | null {
  const normalized = String(rawHeader || '')
    .trim()
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[*]+/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!normalized) return null;
  return HEADER_ALIAS_MAP[normalized] || null;
}
