export function isDomesticMobileRule(shipmentType?: string | null): boolean {
  return shipmentType === 'Packing';
}

export function stripPhoneSeparators(value: string): string {
  return String(value ?? '').replace(/[\s\-()]/g, '').trim();
}

/**
 * Strips non-mobile characters while typing or pasting.
 * Packing: numeric digits only, max 10 digits.
 * Shipments (Domestic/International/unspecified): optional leading '+' followed by up to 15 digits.
 */
export function sanitizeMobileNumberInput(
  value: string,
  shipmentType?: string | null,
): string {
  if (!value) return '';

  if (isDomesticMobileRule(shipmentType)) {
    return value.replace(/\D/g, '').slice(0, 10);
  }

  const trimmed = value.trimStart();
  const hasLeadingPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '').slice(0, 15);
  return hasLeadingPlus ? `+${digits}` : digits;
}

/**
 * Converts a pre-entered phone value when switching to strict 10-digit domestic mode.
 * Preserves the 10-digit Indian mobile part if prefixed with 91/+91.
 */
export function normalizePhoneForDomesticSwitch(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits.slice(0, 10);
}

/**
 * Validates a mobile number string against Packing (10 digits) or
 * Shipment (7-15 digits with optional leading '+' for Domestic & International) rules.
 * Returns an error message string, or null when valid.
 */
export function validateMobileNumber(
  value: string | null | undefined,
  label: string,
  shipmentType?: string | null,
  required: boolean = true,
): string | null {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) {
    return required ? `${label} is required` : null;
  }

  if (isDomesticMobileRule(shipmentType)) {
    if (!/^\d{10}$/.test(trimmed)) {
      return `${label} must be a valid 10-digit mobile number`;
    }
    return null;
  }

  if (!/^\+?\d{7,15}$/.test(trimmed)) {
    return `${label} must be a valid mobile number (7–15 digits, optional leading +)`;
  }

  return null;
}
