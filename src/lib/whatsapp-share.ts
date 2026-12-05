import { business } from '@/lib/config';
import { isAdminBrowserHost } from '@/lib/admin-host';
import { formatDateTime } from '@/lib/format';
import { parseBusinessDateTime } from '@/lib/datetime';

export function normalizeWhatsAppPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  if (digits.startsWith('91')) return digits;
  return digits;
}

function getTrackUrl(trackingId: string): string {
  if (typeof window === 'undefined' || isAdminBrowserHost()) {
    return `${business.siteUrl.replace(/\/$/, '')}/track?id=${trackingId}`;
  }
  return `${window.location.origin}/track?id=${trackingId}`;
}

function formatOccurredAtLabel(occurredAt: string): string {
  if (!occurredAt) return 'N/A';
  return formatDateTime(parseBusinessDateTime(occurredAt));
}

export function buildShipmentCreatedShareMessage(
  trackingId: string,
  recipientName?: string,
): string {
  const greeting = recipientName?.trim() ? `Dear ${recipientName.trim()},` : 'Dear Customer,';
  const trackUrl = getTrackUrl(trackingId);

  return `${greeting}

Your shipment has been created successfully with *KSR Shipping Services*.

Tracking Number: *${trackingId}*

You can track your shipment and view real-time status updates here:
${trackUrl}

Thank you for choosing *KSR Shipping Services*. We appreciate your trust in us.

— Team *KSR Shipping Services*`;
}

export function buildPackingCreatedShareMessage(
  receiptId: string,
  amount: number | string,
  customerName?: string,
): string {
  const greeting = customerName?.trim() ? `Dear ${customerName.trim()},` : 'Dear Customer,';

  return `${greeting}

Thank you for choosing *KSR Shipping Services*. Your packing service has been recorded successfully.

Receipt / Ref: ${receiptId}
Amount Received: ₹${amount}

We appreciate your trust in us.

— Team *KSR Shipping Services*`;
}


export type StatusUpdateShareDetails = {
  trackingId: string;
  status: string;
  location?: string;
  occurredAt: string;
  note?: string;
  recipientName?: string;
};

export function buildStatusUpdateShareMessage(details: StatusUpdateShareDetails): string {
  const greeting = details.recipientName?.trim()
    ? `Dear ${details.recipientName.trim()},`
    : 'Dear Customer,';
  const trackUrl = getTrackUrl(details.trackingId);
  const updatedOn = formatOccurredAtLabel(details.occurredAt);
  const noteBlock = details.note?.trim()
    ? `\nNote: ${details.note.trim()}\n`
    : '\n';
  const locationLine = details.location?.trim()
    ? `Location: ${details.location.trim()}\n`
    : '';

  const isDelivered = details.status.toLowerCase() === 'delivered';
  const isCreated = details.status.trim().toLowerCase() === 'shipment created';

  if (isCreated) {
    return buildShipmentCreatedShareMessage(details.trackingId, details.recipientName);
  }

  if (isDelivered) {
    return `${greeting}

We are delighted to inform you that your shipment (Tracking Number: *${details.trackingId}*) was successfully *DELIVERED on ${updatedOn}.*
${noteBlock}We would love to hear about your experience! Please leave us a review on Google:
${business.googleReviewUrl}

Thank you for choosing *KSR Shipping Services*.

— Team *KSR Shipping Services*`;
  }

  return `${greeting}

We have an update on your shipment with *KSR Shipping Services*.

Tracking Number: *${details.trackingId}*

Current Status: *${details.status}*
${locationLine}Updated On: ${updatedOn}
${noteBlock}You can track your shipment and view further status updates here:
${trackUrl}

Thank you for choosing *KSR Shipping Services*.

— Team *KSR Shipping Services*`;
}

export function buildContactReplyMessage(customerName?: string): string {
  const greeting = customerName?.trim()
    ? `Hello Mr/Mrs. ${customerName.trim()},`
    : 'Hello,';

  return `${greeting}

Thank you for contacting *KSR Shipping Services*.

We're here to assist you.

Regards,
*KSR Shipping Services* - A Courier Service`;
}

export function buildQuoteReplyMessage(customerName?: string): string {
  const greeting = customerName?.trim()
    ? `Hello Mr/Mrs. ${customerName.trim()},`
    : 'Hello,';

  return `${greeting}

Thank you for your quotation request.

We'll be happy to assist you.

Regards, *KSR Shipping Services* - A Courier Service`;
}

export function openWhatsAppShare(phone: string, message: string) {
  if (!phone?.trim()) {
    alert('Phone number is not available for this contact.');
    return;
  }

  const normalizedPhone = normalizeWhatsAppPhone(phone);
  if (!normalizedPhone) {
    alert('Please enter a valid phone number.');
    return;
  }

  const encoded = encodeURIComponent(message);
  window.open(`https://wa.me/${normalizedPhone}?text=${encoded}`, '_blank', 'noopener,noreferrer');
}

export function getDialerHref(phone?: string | null): string | null {
  if (!phone?.trim()) return null;
  let cleaned = phone.trim().replace(/[^\d+]/g, '');
  if (!cleaned) return null;

  if (cleaned.startsWith('+')) {
    return `tel:${cleaned}`;
  }

  // Remove leading 0 if 11 digits (Indian STD/trunk prefix e.g., 09876543210)
  if (cleaned.startsWith('0') && cleaned.length === 11) {
    cleaned = cleaned.slice(1);
  }

  // 10-digit Indian mobile number
  if (cleaned.length === 10) {
    return `tel:+91${cleaned}`;
  }

  // 12-digit Indian number starting with 91
  if (cleaned.length === 12 && cleaned.startsWith('91')) {
    return `tel:+${cleaned}`;
  }

  return `tel:${cleaned}`;
}
