import { parseBusinessDateTime, parseCalendarDate } from './datetime';
import { getTrackingMoreCode, normalizeServiceSlug } from './courier/registry';
import { stripPhoneSeparators, validateMobileNumber } from './phone';

export const MAX_BULK_SHIPMENT_ROWS = 200;

export interface BulkShipmentColumnDef {
  key: keyof BulkShipmentInputRow;
  header: string;
  required: boolean;
  aliases: string[];
}

export interface BulkShipmentInputRow {
  rowIndex?: number;
  official_tracking_id: string;
  booked_date: string;
  booked_time?: string;
  estimated_delivery: string;
  shipment_type: string;
  service: string;
  service_through: string;
  medium: string;
  sender_name: string;
  sender_phone: string;
  sender_city: string;
  sender_email?: string;
  sender_address?: string;
  sender_state?: string;
  sender_pincode?: string;
  sender_country?: string;
  receiver_name: string;
  receiver_phone: string;
  receiver_city: string;
  receiver_pincode?: string;
  receiver_email?: string;
  receiver_address?: string;
  receiver_state?: string;
  receiver_country?: string;
  origin?: string;
  destination?: string;
  weight: number | string;
  num_packages: number | string;
  paid_amount: number | string;
  received_amount: number | string;
  miscellaneous_charges?: number | string;
  description?: string;
  internal_notes?: string;
}

export const BULK_SHIPMENT_COLUMNS: BulkShipmentColumnDef[] = [
  {
    key: 'official_tracking_id',
    header: 'Official Tracking Number*',
    required: true,
    aliases: ['official_tracking_id', 'official tracking number', 'awb', 'awb number', 'tracking number'],
  },
  {
    key: 'booked_date',
    header: 'Booked Date* (YYYY-MM-DD)',
    required: true,
    aliases: ['booked_date', 'booked date', 'booking date', 'book date'],
  },
  {
    key: 'booked_time',
    header: 'Booked Time (HH:mm)',
    required: false,
    aliases: ['booked_time', 'booked time', 'booking time', 'book time'],
  },
  {
    key: 'estimated_delivery',
    header: 'Estimated Delivery* (YYYY-MM-DD)',
    required: true,
    aliases: ['estimated_delivery', 'estimated delivery', 'estimated delivery date', 'edd'],
  },
  {
    key: 'shipment_type',
    header: 'Shipment Type* (Domestic/International)',
    required: true,
    aliases: ['shipment_type', 'shipment type', 'type'],
  },
  {
    key: 'service',
    header: 'Service* (slug)',
    required: true,
    aliases: ['service', 'courier service', 'service slug', 'carrier'],
  },
  {
    key: 'service_through',
    header: 'Service Through*',
    required: true,
    aliases: ['service_through', 'service through', 'vendor'],
  },
  {
    key: 'medium',
    header: 'Medium* (Surface/Air)',
    required: true,
    aliases: ['medium', 'mode'],
  },
  {
    key: 'sender_name',
    header: 'Sender Name*',
    required: true,
    aliases: ['sender_name', 'sender name', 'customer name'],
  },
  {
    key: 'sender_phone',
    header: 'Sender Phone*',
    required: true,
    aliases: ['sender_phone', 'sender phone', 'sender mobile', 'customer mobile'],
  },
  {
    key: 'sender_city',
    header: 'Sender City*',
    required: true,
    aliases: ['sender_city', 'sender city'],
  },
  {
    key: 'receiver_name',
    header: 'Receiver Name*',
    required: true,
    aliases: ['receiver_name', 'receiver name'],
  },
  {
    key: 'receiver_phone',
    header: 'Receiver Phone*',
    required: true,
    aliases: ['receiver_phone', 'receiver phone', 'receiver mobile'],
  },
  {
    key: 'receiver_city',
    header: 'Receiver City*',
    required: true,
    aliases: ['receiver_city', 'receiver city'],
  },
  {
    key: 'receiver_pincode',
    header: 'Receiver Pincode (Required for DPD)',
    required: false,
    aliases: ['receiver_pincode', 'receiver pincode', 'receiver postal code', 'pincode'],
  },
  {
    key: 'weight',
    header: 'Weight (kg)*',
    required: true,
    aliases: ['weight', 'weight kg', 'weight (kg)', 'kgs'],
  },
  {
    key: 'num_packages',
    header: 'Num Packages*',
    required: true,
    aliases: ['num_packages', 'num packages', 'number of boxes', 'boxes', 'packages'],
  },
  {
    key: 'paid_amount',
    header: 'Paid Amount*',
    required: true,
    aliases: ['paid_amount', 'paid amount', 'cost', 'paid'],
  },
  {
    key: 'received_amount',
    header: 'Received Amount*',
    required: true,
    aliases: ['received_amount', 'received amount', 'revenue', 'received'],
  },
  {
    key: 'miscellaneous_charges',
    header: 'Misc Charges',
    required: false,
    aliases: ['miscellaneous_charges', 'misc charges', 'miscellaneous charges', 'misc'],
  },
  {
    key: 'sender_email',
    header: 'Sender Email',
    required: false,
    aliases: ['sender_email', 'sender email'],
  },
  {
    key: 'sender_address',
    header: 'Sender Address',
    required: false,
    aliases: ['sender_address', 'sender address'],
  },
  {
    key: 'sender_state',
    header: 'Sender State',
    required: false,
    aliases: ['sender_state', 'sender state'],
  },
  {
    key: 'sender_pincode',
    header: 'Sender Pincode',
    required: false,
    aliases: ['sender_pincode', 'sender pincode'],
  },
  {
    key: 'sender_country',
    header: 'Sender Country',
    required: false,
    aliases: ['sender_country', 'sender country'],
  },
  {
    key: 'receiver_email',
    header: 'Receiver Email',
    required: false,
    aliases: ['receiver_email', 'receiver email'],
  },
  {
    key: 'receiver_address',
    header: 'Receiver Address',
    required: false,
    aliases: ['receiver_address', 'receiver address'],
  },
  {
    key: 'receiver_state',
    header: 'Receiver State',
    required: false,
    aliases: ['receiver_state', 'receiver state'],
  },
  {
    key: 'receiver_country',
    header: 'Receiver Country',
    required: false,
    aliases: ['receiver_country', 'receiver country'],
  },
  {
    key: 'origin',
    header: 'Origin',
    required: false,
    aliases: ['origin'],
  },
  {
    key: 'destination',
    header: 'Destination',
    required: false,
    aliases: ['destination'],
  },
  {
    key: 'description',
    header: 'Description',
    required: false,
    aliases: ['description', 'contents'],
  },
  {
    key: 'internal_notes',
    header: 'Internal Notes',
    required: false,
    aliases: ['internal_notes', 'internal notes', 'notes'],
  },
];

const HEADER_TO_FIELD_MAP: Map<string, keyof BulkShipmentInputRow> = (() => {
  const map = new Map<string, keyof BulkShipmentInputRow>();
  for (const col of BULK_SHIPMENT_COLUMNS) {
    map.set(normalizeHeaderKey(col.key), col.key);
    map.set(normalizeHeaderKey(col.header), col.key);
    for (const alias of col.aliases) {
      map.set(normalizeHeaderKey(alias), col.key);
    }
  }
  return map;
})();

export function normalizeHeaderKey(rawHeader: string): string {
  return String(rawHeader || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[*]+/g, ' ')
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function mapSpreadsheetHeaderToField(
  rawHeader: string
): keyof BulkShipmentInputRow | null {
  const clean = normalizeHeaderKey(rawHeader);
  if (!clean) return null;
  return HEADER_TO_FIELD_MAP.get(clean) ?? null;
}

export interface EnabledServiceRef {
  slug: string;
  name: string;
}

export interface NormalizedBulkShipmentData {
  official_tracking_id: string;
  booked_date: Date;
  estimated_delivery: Date;
  shipment_type: 'Domestic' | 'International';
  service: string;
  service_through: string;
  medium: 'Surface' | 'Air';
  sender_name: string;
  sender_phone: string;
  sender_city: string;
  sender_email: string | null;
  sender_address: string | null;
  sender_state: string | null;
  sender_pincode: string | null;
  sender_country: string | null;
  receiver_name: string;
  receiver_phone: string;
  receiver_city: string;
  receiver_pincode: string | null;
  receiver_email: string | null;
  receiver_address: string | null;
  receiver_state: string | null;
  receiver_country: string | null;
  origin: string | null;
  destination: string | null;
  weight: number;
  num_packages: number;
  paid_amount: number;
  received_amount: number;
  miscellaneous_charges: number;
  profit: number;
  description: string | null;
  internal_notes: string | null;
}

export interface BulkRowValidationResult {
  valid: boolean;
  errors: string[];
  normalized?: NormalizedBulkShipmentData;
}

function cleanOptionalString(val: unknown): string | null {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  return s ? s : null;
}

function cleanRequiredString(val: unknown): string {
  if (val === undefined || val === null) return '';
  return String(val).trim();
}

function parseFiniteMoneyOrNumber(val: unknown): number | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  const str = String(val).replace(/,/g, '').trim();
  if (!str) return null;
  const parsed = Number(str);
  return Number.isFinite(parsed) ? parsed : null;
}

export function resolveEnabledServiceSlug(
  rawService: string,
  enabledServices: readonly EnabledServiceRef[]
): string | null {
  const clean = rawService.trim();
  if (!clean) return null;
  const normInput = normalizeServiceSlug(clean);
  for (const svc of enabledServices) {
    if (
      svc.slug.toLowerCase() === clean.toLowerCase() ||
      svc.name.toLowerCase() === clean.toLowerCase() ||
      normalizeServiceSlug(svc.slug) === normInput ||
      normalizeServiceSlug(svc.name) === normInput
    ) {
      return svc.slug;
    }
  }
  return null;
}

export function validateAndNormalizeBulkRow(
  raw: Record<string, unknown>,
  options: {
    enabledServices: readonly EnabledServiceRef[];
    existingOfficialIds?: ReadonlySet<string>;
    seenOfficialIds?: Set<string>;
  }
): BulkRowValidationResult {
  const errors: string[] = [];

  const official_tracking_id = cleanRequiredString(raw.official_tracking_id);
  const bookedDateRaw = cleanRequiredString(raw.booked_date);
  const bookedTimeRaw = cleanOptionalString(raw.booked_time);
  const eddRaw = cleanRequiredString(raw.estimated_delivery);
  const shipmentTypeRaw = cleanRequiredString(raw.shipment_type);
  const serviceRaw = cleanRequiredString(raw.service);
  const service_through = cleanRequiredString(raw.service_through);
  const mediumRaw = cleanRequiredString(raw.medium);

  const sender_name = cleanRequiredString(raw.sender_name);
  const senderPhoneRaw = cleanRequiredString(raw.sender_phone);
  const sender_city = cleanRequiredString(raw.sender_city);

  const receiver_name = cleanRequiredString(raw.receiver_name);
  const receiverPhoneRaw = cleanRequiredString(raw.receiver_phone);
  const receiver_city = cleanRequiredString(raw.receiver_city);
  const receiver_pincode = cleanOptionalString(raw.receiver_pincode);

  if (!official_tracking_id) errors.push('official_tracking_id is required');
  if (!bookedDateRaw) errors.push('booked_date is required');
  if (!eddRaw) errors.push('estimated_delivery is required');
  if (!shipmentTypeRaw) errors.push('shipment_type is required');
  if (!serviceRaw) errors.push('service is required');
  if (!service_through) errors.push('service_through is required');
  if (!mediumRaw) errors.push('medium is required');
  if (!sender_name) errors.push('sender_name is required');
  if (!senderPhoneRaw) errors.push('sender_phone is required');
  if (!sender_city) errors.push('sender_city is required');
  if (!receiver_name) errors.push('receiver_name is required');
  if (!receiverPhoneRaw) errors.push('receiver_phone is required');
  if (!receiver_city) errors.push('receiver_city is required');

  let shipment_type: 'Domestic' | 'International' = 'Domestic';
  if (shipmentTypeRaw) {
    const stLower = shipmentTypeRaw.toLowerCase();
    if (stLower === 'domestic') {
      shipment_type = 'Domestic';
    } else if (stLower === 'international') {
      shipment_type = 'International';
    } else {
      errors.push('shipment_type must be Domestic or International');
    }
  }

  let medium: 'Surface' | 'Air' = 'Surface';
  if (mediumRaw) {
    const mLower = mediumRaw.toLowerCase();
    if (mLower === 'surface') {
      medium = 'Surface';
    } else if (mLower === 'air') {
      medium = 'Air';
    } else {
      errors.push('medium must be Surface or Air');
    }
  }

  let resolvedService = '';
  if (serviceRaw) {
    const matched = resolveEnabledServiceSlug(serviceRaw, options.enabledServices);
    if (!matched) {
      errors.push(`Unknown or disabled service "${serviceRaw}"`);
    } else {
      resolvedService = matched;
    }
  }

  if (
    resolvedService &&
    getTrackingMoreCode(resolvedService) === 'dpd' &&
    !receiver_pincode
  ) {
    errors.push('receiver_pincode is required for DPD shipments');
  }

  const sender_phone = stripPhoneSeparators(senderPhoneRaw);
  if (senderPhoneRaw) {
    const senderPhoneErr = validateMobileNumber(sender_phone, 'Sender Phone', shipment_type, true);
    if (senderPhoneErr) errors.push(senderPhoneErr);
  }

  const receiver_phone = stripPhoneSeparators(receiverPhoneRaw);
  if (receiverPhoneRaw) {
    const receiverPhoneErr = validateMobileNumber(receiver_phone, 'Receiver Phone', shipment_type, true);
    if (receiverPhoneErr) errors.push(receiverPhoneErr);
  }

  const weightNum = parseFiniteMoneyOrNumber(raw.weight);
  if (weightNum === null || weightNum <= 0) {
    errors.push('weight must be greater than 0');
  }

  const numPkgRaw = parseFiniteMoneyOrNumber(raw.num_packages);
  if (numPkgRaw === null || !Number.isInteger(numPkgRaw) || numPkgRaw < 1) {
    errors.push('num_packages must be a whole number >= 1');
  }

  const paidNum = parseFiniteMoneyOrNumber(raw.paid_amount);
  if (paidNum === null || paidNum < 0) {
    errors.push('paid_amount is required and must be >= 0');
  }

  const receivedNum = parseFiniteMoneyOrNumber(raw.received_amount);
  if (receivedNum === null || receivedNum < 0) {
    errors.push('received_amount is required and must be >= 0');
  }

  const miscRawEmpty =
    raw.miscellaneous_charges === undefined ||
    raw.miscellaneous_charges === null ||
    String(raw.miscellaneous_charges).trim() === '';
  const miscNum = miscRawEmpty ? 0 : parseFiniteMoneyOrNumber(raw.miscellaneous_charges);
  if (!miscRawEmpty && (miscNum === null || miscNum < 0)) {
    errors.push('miscellaneous_charges must be >= 0');
  }

  let bookedDate: Date | null = null;
  if (bookedDateRaw) {
    if (bookedTimeRaw) {
      const normalizedTime = /^\d{1,2}:\d{2}$/.test(bookedTimeRaw)
        ? `${bookedTimeRaw.padStart(5, '0')}:00`
        : bookedTimeRaw;
      const parsed = parseBusinessDateTime(`${bookedDateRaw}T${normalizedTime}`);
      if (!Number.isNaN(parsed.getTime())) {
        bookedDate = parsed;
      } else {
        const fallback = parseBusinessDateTime(bookedDateRaw);
        bookedDate = Number.isNaN(fallback.getTime()) ? null : fallback;
      }
    } else {
      const parsed = parseBusinessDateTime(bookedDateRaw);
      bookedDate = Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    if (!bookedDate) {
      errors.push(`Invalid booked_date "${bookedDateRaw}"`);
    }
  }

  let eddDate: Date | null = null;
  if (eddRaw) {
    const parsedCal = parseCalendarDate(eddRaw);
    if (parsedCal) {
      eddDate = parsedCal;
    } else {
      const parsedFallback = new Date(eddRaw);
      eddDate = Number.isNaN(parsedFallback.getTime()) ? null : parsedFallback;
    }
    if (!eddDate) {
      errors.push(`Invalid estimated_delivery "${eddRaw}"`);
    }
  }

  if (official_tracking_id) {
    const idKey = official_tracking_id.toUpperCase();
    if (options.seenOfficialIds?.has(idKey)) {
      errors.push(`Duplicate official_tracking_id "${official_tracking_id}" in uploaded file`);
    } else {
      options.seenOfficialIds?.add(idKey);
    }
    if (options.existingOfficialIds?.has(idKey)) {
      errors.push(`official_tracking_id "${official_tracking_id}" already exists in database`);
    }
  }

  if (official_tracking_id.length > 100) errors.push('official_tracking_id max 100 characters');
  if (service_through.length > 50) errors.push('service_through max 50 characters');
  if (sender_name.length > 100) errors.push('sender_name max 100 characters');
  if (sender_city.length > 100) errors.push('sender_city max 100 characters');
  if (receiver_name.length > 100) errors.push('receiver_name max 100 characters');
  if (receiver_city.length > 100) errors.push('receiver_city max 100 characters');
  if (receiver_pincode && receiver_pincode.length > 20) errors.push('receiver_pincode max 20 characters');

  const sender_email = cleanOptionalString(raw.sender_email);
  const sender_address = cleanOptionalString(raw.sender_address);
  const sender_state = cleanOptionalString(raw.sender_state);
  const sender_pincode = cleanOptionalString(raw.sender_pincode);
  const sender_country = cleanOptionalString(raw.sender_country);
  const receiver_email = cleanOptionalString(raw.receiver_email);
  const receiver_address = cleanOptionalString(raw.receiver_address);
  const receiver_state = cleanOptionalString(raw.receiver_state);
  const receiver_country = cleanOptionalString(raw.receiver_country);
  const origin = cleanOptionalString(raw.origin);
  const destination = cleanOptionalString(raw.destination);

  if (sender_email && sender_email.length > 150) errors.push('sender_email max 150 characters');
  if (sender_address && sender_address.length > 255) errors.push('sender_address max 255 characters');
  if (sender_state && sender_state.length > 100) errors.push('sender_state max 100 characters');
  if (sender_pincode && sender_pincode.length > 20) errors.push('sender_pincode max 20 characters');
  if (sender_country && sender_country.length > 100) errors.push('sender_country max 100 characters');
  if (receiver_email && receiver_email.length > 150) errors.push('receiver_email max 150 characters');
  if (receiver_address && receiver_address.length > 255) errors.push('receiver_address max 255 characters');
  if (receiver_state && receiver_state.length > 100) errors.push('receiver_state max 100 characters');
  if (receiver_country && receiver_country.length > 100) errors.push('receiver_country max 100 characters');
  if (origin && origin.length > 150) errors.push('origin max 150 characters');
  if (destination && destination.length > 150) errors.push('destination max 150 characters');

  if (errors.length > 0 || !bookedDate || !eddDate || weightNum === null || numPkgRaw === null || paidNum === null || receivedNum === null || miscNum === null) {
    return { valid: false, errors };
  }

  const profit = Math.round((receivedNum - paidNum - miscNum) * 100) / 100;

  return {
    valid: true,
    errors: [],
    normalized: {
      official_tracking_id,
      booked_date: bookedDate,
      estimated_delivery: eddDate,
      shipment_type,
      service: resolvedService,
      service_through,
      medium,
      sender_name,
      sender_phone,
      sender_city,
      sender_email,
      sender_address,
      sender_state,
      sender_pincode,
      sender_country,
      receiver_name,
      receiver_phone,
      receiver_city,
      receiver_pincode,
      receiver_email,
      receiver_address,
      receiver_state,
      receiver_country,
      origin,
      destination,
      weight: weightNum,
      num_packages: numPkgRaw,
      paid_amount: paidNum,
      received_amount: receivedNum,
      miscellaneous_charges: miscNum,
      profit,
      description: cleanOptionalString(raw.description),
      internal_notes: cleanOptionalString(raw.internal_notes),
    },
  };
}

export interface BulkUploadCreatedItem {
  rowIndex: number;
  tracking_id: string;
  official_tracking_id: string;
  service: string;
  tracking_warning?: string;
}

export interface BulkUploadErrorItem {
  rowIndex: number;
  official_tracking_id: string;
  error: string;
}

export interface BulkUploadResult {
  total: number;
  createdCount: number;
  failedCount: number;
  created: BulkUploadCreatedItem[];
  errors: BulkUploadErrorItem[];
}
