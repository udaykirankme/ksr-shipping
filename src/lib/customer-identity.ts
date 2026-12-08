export const CUSTOMER_TAG_THRESHOLDS = {
  NEW_MAX: 1,
  REPEAT_MIN: 2,
  REPEAT_MAX: 4,
  LOYAL_MIN: 5,
  INACTIVE_MONTHS: 6,
} as const;

export type CustomerTag = 'New' | 'Repeat' | 'Loyal' | 'Inactive';

export function isCustomerInactive(
  lastShipmentDate: Date | string | null | undefined,
  now: Date = new Date()
): boolean {
  if (!lastShipmentDate) return false;
  const lastDate = lastShipmentDate instanceof Date ? lastShipmentDate : new Date(lastShipmentDate);
  if (Number.isNaN(lastDate.getTime())) return false;

  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - CUSTOMER_TAG_THRESHOLDS.INACTIVE_MONTHS);
  return lastDate < cutoff;
}

export function deriveCustomerTag(
  shipmentCount: number,
  lastShipmentDate?: Date | string | null,
  now: Date = new Date()
): CustomerTag {
  if (shipmentCount > 0 && isCustomerInactive(lastShipmentDate, now)) {
    return 'Inactive';
  }
  if (shipmentCount >= CUSTOMER_TAG_THRESHOLDS.LOYAL_MIN) {
    return 'Loyal';
  }
  if (
    shipmentCount >= CUSTOMER_TAG_THRESHOLDS.REPEAT_MIN &&
    shipmentCount <= CUSTOMER_TAG_THRESHOLDS.REPEAT_MAX
  ) {
    return 'Repeat';
  }
  return 'New';
}

/**
 * Normalizes a customer mobile number into a canonical lookup key:
 * - Strips spaces, dashes, parentheses, and dots.
 * - Normalizes Indian 10-digit numbers by stripping leading +91, 0091, 91 (when 12 digits), or 0 (when 11 digits).
 * - Preserves international numbers with leading `+` and country code.
 * - Returns '' for empty or malformed inputs (< 7 digits or > 20 chars).
 */
export function normalizeCustomerMobile(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // Remove spaces, dashes, parens, dots, and any other separators except leading '+'
  const hasLeadingPlus = trimmed.startsWith('+');
  const digitsOnly = trimmed.replace(/[^\d]/g, '');
  if (digitsOnly.length < 7) return '';

  if (hasLeadingPlus) {
    if (digitsOnly.startsWith('91') && digitsOnly.length === 12) {
      return digitsOnly.slice(2);
    }
    const intl = `+${digitsOnly}`;
    return intl.length <= 20 ? intl : '';
  }

  // Handle 00-prefixed international dialing format (e.g. 0091..., 001...)
  if (digitsOnly.startsWith('00') && digitsOnly.length >= 9) {
    const without00 = digitsOnly.slice(2);
    if (without00.startsWith('91') && without00.length === 12) {
      return without00.slice(2);
    }
    const intl = `+${without00}`;
    return intl.length <= 20 ? intl : '';
  }

  // Indian 12-digit with 91 prefix
  if (digitsOnly.startsWith('91') && digitsOnly.length === 12) {
    return digitsOnly.slice(2);
  }

  // Indian 11-digit with leading 0
  if (digitsOnly.startsWith('0') && digitsOnly.length === 11) {
    return digitsOnly.slice(1);
  }

  // Plain 10-digit Indian mobile
  if (digitsOnly.length === 10) {
    return digitsOnly;
  }

  // Non-Indian raw digits > 10 (preserve with '+') or shorter local digits
  if (digitsOnly.length > 10 && digitsOnly.length <= 15) {
    return `+${digitsOnly}`;
  }

  return digitsOnly.length <= 20 ? digitsOnly : '';
}

const COUNTRY_EXACT_ALIASES: Record<string, string> = {
  USA: 'USA',
  US: 'USA',
  'U.S': 'USA',
  'U.S.A': 'USA',
  'UNITED STATES': 'USA',
  'UNITED STATES OF AMERICA': 'USA',
  AMERICA: 'USA',
  UK: 'UK',
  'U.K': 'UK',
  'UNITED KINGDOM': 'UK',
  ENGLAND: 'UK',
  SCOTLAND: 'UK',
  WALES: 'UK',
  'GREAT BRITAIN': 'UK',
  GB: 'UK',
  BRITAIN: 'UK',
  CANADA: 'Canada',
  SWITZERLAND: 'Switzerland',
  JAPAN: 'Japan',
  AUSTRALIA: 'Australia',
  SINGAPORE: 'Singapore',
  UAE: 'UAE',
  'U.A.E': 'UAE',
  'UNITED ARAB EMIRATES': 'UAE',
  DUBAI: 'UAE',
  'ABU DHABI': 'UAE',
  SHARJAH: 'UAE',
  INDIA: 'India',
  GERMANY: 'Germany',
  FRANCE: 'France',
  ITALY: 'Italy',
  SPAIN: 'Spain',
  NETHERLANDS: 'Netherlands',
  HOLLAND: 'Netherlands',
  IRELAND: 'Ireland',
  'NEW ZEALAND': 'New Zealand',
  NZ: 'New Zealand',
  MALAYSIA: 'Malaysia',
  'SAUDI ARABIA': 'Saudi Arabia',
  KSA: 'Saudi Arabia',
  QATAR: 'Qatar',
  OMAN: 'Oman',
  KUWAIT: 'Kuwait',
  BAHRAIN: 'Bahrain',
  'SOUTH KOREA': 'South Korea',
  KOREA: 'South Korea',
  CHINA: 'China',
  'HONG KONG': 'Hong Kong',
  THAILAND: 'Thailand',
  INDONESIA: 'Indonesia',
  PHILIPPINES: 'Philippines',
  VIETNAM: 'Vietnam',
  SWEDEN: 'Sweden',
  NORWAY: 'Norway',
  DENMARK: 'Denmark',
  FINLAND: 'Finland',
  BELGIUM: 'Belgium',
  AUSTRIA: 'Austria',
  POLAND: 'Poland',
  PORTUGAL: 'Portugal',
  'SOUTH AFRICA': 'South Africa',
  KENYA: 'Kenya',
  NIGERIA: 'Nigeria',
  MEXICO: 'Mexico',
  BRAZIL: 'Brazil',
  ARGENTINA: 'Argentina',
  CHILE: 'Chile',
  COLOMBIA: 'Colombia',
  PERU: 'Peru',
  TURKEY: 'Turkey',
  ISRAEL: 'Israel',
  EGYPT: 'Egypt',
  RUSSIA: 'Russia',
  TAIWAN: 'Taiwan',
  SRI_LANKA: 'Sri Lanka',
  'SRI LANKA': 'Sri Lanka',
  NEPAL: 'Nepal',
  BANGLADESH: 'Bangladesh',
};

const US_STATE_NAMES_AND_CODES = new Set([
  'AL', 'ALABAMA', 'AK', 'ALASKA', 'AZ', 'ARIZONA', 'AR', 'ARKANSAS',
  'CA', 'CALIFORNIA', 'CO', 'COLORADO', 'CT', 'CONNECTICUT', 'DE', 'DELAWARE',
  'FL', 'FLORIDA', 'GA', 'GEORGIA', 'HI', 'HAWAII', 'ID', 'IDAHO',
  'IL', 'ILLINOIS', 'IN', 'INDIANA', 'IA', 'IOWA', 'KS', 'KANSAS',
  'KY', 'KENTUCKY', 'LA', 'LOUISIANA', 'ME', 'MAINE', 'MD', 'MARYLAND',
  'MA', 'MASSACHUSETTS', 'MI', 'MICHIGAN', 'MN', 'MINNESOTA', 'MS', 'MISSISSIPPI',
  'MO', 'MISSOURI', 'MT', 'MONTANA', 'NE', 'NEBRASKA', 'NV', 'NEVADA',
  'NH', 'NEW HAMPSHIRE', 'NJ', 'NEW JERSEY', 'NM', 'NEW MEXICO', 'NY', 'NEW YORK',
  'NC', 'NORTH CAROLINA', 'ND', 'NORTH DAKOTA', 'OH', 'OHIO', 'OK', 'OKLAHOMA',
  'OR', 'OREGON', 'PA', 'PENNSYLVANIA', 'RI', 'RHODE ISLAND', 'SC', 'SOUTH CAROLINA',
  'SD', 'SOUTH DAKOTA', 'TN', 'TENNESSEE', 'TX', 'TEXAS', 'UT', 'UTAH',
  'VT', 'VERMONT', 'VA', 'VIRGINIA', 'WA', 'WASHINGTON', 'WV', 'WEST VIRGINIA',
  'WI', 'WISCONSIN', 'WY', 'WYOMING', 'DC',
]);

const KNOWN_CITY_COUNTRY_HINTS: Record<string, string> = {
  CONROE: 'USA',
  FULSHER: 'USA',
  FULSHEAR: 'USA',
  'WESLEY CHAPEL': 'USA',
  'LAS VEGAS': 'USA',
  PISCATAWAY: 'USA',
  NOVI: 'USA',
  GEORGETOWN: 'USA',
  'GLEN ALLEN': 'USA',
  FREMONT: 'USA',
  SUNNYVALE: 'USA',
  CYPRESS: 'USA',
  PEORIA: 'USA',
  CHESTERFIELD: 'USA',
  RAEFORD: 'USA',
  CELINA: 'USA',
  'JERSEY CITY': 'USA',
  MADISON: 'USA',
  HOUSTON: 'USA',
  LOUISVILLE: 'USA',
  SUGARLAND: 'USA',
  'SUGAR LAND': 'USA',
  BRAMBLETON: 'USA',
  HUDSON: 'USA',
  ATLANTA: 'USA',
  PFLUGERVILLE: 'USA',
  CENTREVILLE: 'USA',
  SANJOSE: 'USA',
  'SAN JOSE': 'USA',
  HICKORY: 'USA',
  EDISON: 'USA',
  MLFORD: 'USA',
  MILFORD: 'USA',
  MILPITS: 'USA',
  MILPITAS: 'USA',
  BOSTON: 'USA',
  DALLAS: 'USA',
  AUSTIN: 'USA',
  SEATTLE: 'USA',
  CHICAGO: 'USA',
  PHOENIX: 'USA',
  'SAN FRANCISCO': 'USA',
  'SAN DIEGO': 'USA',
  'LOS ANGELES': 'USA',
  'NEW YORK': 'USA',
  DENVER: 'USA',
  MIAMI: 'USA',
  ORLANDO: 'USA',
  CHARLOTTE: 'USA',
  RALEIGH: 'USA',
  PHILADELPHIA: 'USA',
  DETROIT: 'USA',
  TAMPA: 'USA',
  IRVING: 'USA',
  FRISCO: 'USA',
  PLANO: 'USA',
  ASHBURN: 'USA',
  HERNDON: 'USA',
  RESTON: 'USA',
  'WORCESTER PARK': 'UK',
  BIRMINGHAM: 'UK',
  BRISTOL: 'UK',
  LONDON: 'UK',
  MANCHESTER: 'UK',
  SCARBOROUGH: 'Canada',
  TORONTO: 'Canada',
  VANCOUVER: 'Canada',
  BRAMPTON: 'Canada',
  MISSISSAUGA: 'Canada',
  CALGARY: 'Canada',
  KLOTEN: 'Switzerland',
  ZURICH: 'Switzerland',
  GENEVA: 'Switzerland',
  UTSUNOMIYASHI: 'Japan',
  UTSUNOMIYA: 'Japan',
  TOKYO: 'Japan',
  OSAKA: 'Japan',
  SYDNEY: 'Australia',
  MELBOURNE: 'Australia',
  BRISBANE: 'Australia',
  PERTH: 'Australia',
};

function cleanLocationToken(token: string): string {
  return token
    .trim()
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

function matchCountryFromString(input: string): string | null {
  if (!input.trim()) return null;

  // Strip parenthetical hints while also checking parenthetical & outer portions
  const withoutParens = input.replace(/\([^)]*\)/g, ' ');
  const candidates = [input, withoutParens];

  for (const candidate of candidates) {
    // 1. Split by commas (right-most segments most likely carry country)
    const commaParts = candidate
      .split(',')
      .map(cleanLocationToken)
      .filter(Boolean);

    for (let i = commaParts.length - 1; i >= 0; i--) {
      const part = commaParts[i];
      if (COUNTRY_EXACT_ALIASES[part]) {
        return COUNTRY_EXACT_ALIASES[part];
      }
      // Handle phrases like "SPRING TX" or "CELINA TX"
      const words = part.split(' ').filter(Boolean);
      for (let w = words.length - 1; w >= 0; w--) {
        if (COUNTRY_EXACT_ALIASES[words[w]]) {
          return COUNTRY_EXACT_ALIASES[words[w]];
        }
      }
    }

    // 2. Check two-word country aliases across the string
    const fullClean = cleanLocationToken(candidate);
    if (COUNTRY_EXACT_ALIASES[fullClean]) {
      return COUNTRY_EXACT_ALIASES[fullClean];
    }

    // 3. Check US states / known city hints across comma parts
    for (let i = commaParts.length - 1; i >= 0; i--) {
      const part = commaParts[i];
      if (US_STATE_NAMES_AND_CODES.has(part)) {
        return 'USA';
      }
      if (KNOWN_CITY_COUNTRY_HINTS[part]) {
        return KNOWN_CITY_COUNTRY_HINTS[part];
      }
      const words = part.split(' ').filter(Boolean);
      const lastWord = words[words.length - 1];
      if (lastWord && US_STATE_NAMES_AND_CODES.has(lastWord)) {
        return 'USA';
      }
      if (lastWord && KNOWN_CITY_COUNTRY_HINTS[lastWord]) {
        return KNOWN_CITY_COUNTRY_HINTS[lastWord];
      }
    }
  }

  return null;
}

/**
 * Extracts normalized destination country from `receiver_city` and `shipment_type`
 * without requiring a separate `receiver_country` input column.
 */
export function extractCountryFromReceiverCity(
  receiverCity: string | null | undefined,
  shipmentType: string | null | undefined,
  fallbackDestination?: string | null
): string {
  const typeNormalized = (shipmentType || '').trim().toLowerCase();
  if (typeNormalized === 'domestic' || typeNormalized === 'packing') {
    return 'India';
  }

  const city = (receiverCity || '').trim();
  const matchedCity = matchCountryFromString(city);
  if (matchedCity) {
    return matchedCity;
  }

  if (fallbackDestination) {
    const matchedFallback = matchCountryFromString(fallbackDestination);
    if (matchedFallback) {
      return matchedFallback;
    }
  }

  if (!city) {
    return typeNormalized === 'international' ? 'International' : 'India';
  }

  return 'International';
}
