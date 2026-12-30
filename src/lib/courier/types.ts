export type KSRTrackingStatus = 
  | 'Shipment Created' 
  | 'Picked Up' 
  | 'Shipment Bagged' 
  | 'Shipment Received' 
  | 'Dispatched' 
  | 'In Transit' 
  | 'At Hub' 
  | 'Out For Delivery' 
  | 'Return In Transit'
  | 'Return at Hub'
  | 'Return Out For Delivery'
  | 'Delivered' 
  | 'Cancelled' 
  | 'Shipment Cancelled'
  | 'Returned'
  | 'Returned to Origin'
  | 'RTO';

export const STATUS_RANKS: Record<KSRTrackingStatus, number> = {
  'Shipment Created': 10,
  'Picked Up': 20,
  'Shipment Bagged': 30,
  'Shipment Received': 40,
  'Dispatched': 50,
  'In Transit': 60,
  'At Hub': 70,
  'Out For Delivery': 80,
  'Return In Transit': 90,
  'Return at Hub': 90,
  'Return Out For Delivery': 95,
  'Delivered': 100,
  'Cancelled': 100,
  'Shipment Cancelled': 100,
  'Returned': 100,
  'Returned to Origin': 100,
  'RTO': 100,
};

export function getStatusRank(status: string | null | undefined, note?: string | null | undefined): number {
  if (!status) return 0;
  const s = status.trim().toLowerCase();
  const n = (note || '').trim().toLowerCase();

  // If note or status indicates Manifest / Ready to Ship / Order Created,
  // it must NEVER advance the shipment to Shipped or In Transit (Stage 1 / Rank 10)
  if (
    n.includes('manifest') ||
    n.includes('ready to ship') ||
    n.includes('label created') ||
    n.includes('order created') ||
    s === 'manifested' ||
    s === 'manifest uploaded' ||
    s === 'ready to ship' ||
    s === 'label created' ||
    s === 'order created' ||
    s === 'shipment created'
  ) {
    return 10;
  }

  // Facility scans at origin center must NOT independently imply pickup
  if ((s.includes('origin') || n.includes('origin')) && (s.includes('receiv') || n.includes('receiv') || s.includes('center') || n.includes('center'))) {
    if (!s.includes('pick') && !n.includes('pick') && !s.includes('depart') && !n.includes('depart')) {
      return 10;
    }
  }

  // Terminal Cancellations & Terminal Returns (Rank 100) — evaluated BEFORE Delivery Exception / Delivered
  if (
    s === 'cancelled' ||
    s === 'canceled' ||
    s === 'shipment cancelled' ||
    s === 'shipment canceled' ||
    s === 'returned' ||
    s === 'returned to origin' ||
    s === 'rto' ||
    s === 'rto delivered' ||
    s === 'rto_delivered'
  ) {
    return 100;
  }

  // Active Return Out For Delivery (Rank 95 — outranks forward OFD and Return In Transit/Hub)
  if (s === 'return out for delivery' || s === 'rto out for delivery') {
    return 95;
  }

  // Active Return Journey (Rank 90 — outranks forward In Transit / At Hub / Out For Delivery)
  if (
    s === 'return in transit' ||
    s === 'return at hub' ||
    s.startsWith('return ') ||
    s.startsWith('return_') ||
    s.startsWith('rto ') ||
    s.startsWith('rto_')
  ) {
    return 90;
  }

  // Delivery Exception / Undelivered / Delays / Damage are non-terminal operational holds (Rank 60)
  // Must be evaluated BEFORE Delivered so substrings like "delivery exception" or "delayed delivery"
  // never lock current_status at terminal Rank 100.
  if (
    s === 'delivery exception' ||
    s === 'undelivered' ||
    s.includes('exception') ||
    s.includes('undeliver') ||
    s.includes('attempt') ||
    s.includes('failed') ||
    s.includes('damag') ||
    s.includes('lost') ||
    s.includes('miss') ||
    s.includes('misplac') ||
    s.includes('held') ||
    s.includes('hold') ||
    s.includes('reject') ||
    s.includes('refus') ||
    s.includes('investigat') ||
    n.includes('undeliver') ||
    n.includes('not delivered') ||
    n.includes('failed to deliver') ||
    n.includes('delivery exception') ||
    n.includes('delayed delivery')
  ) {
    return 60;
  }

  // Delivered (Terminal - Rank 100)
  if (
    s === 'delivered' ||
    s === 'dl' ||
    s === 'successfully delivered' ||
    (s.includes('deliver') &&
      !s.includes('out for delivery') &&
      !s.includes('ofd') &&
      !s.includes('exception') &&
      !s.includes('delay') &&
      !s.includes('attempt') &&
      !s.includes('fail') &&
      !s.includes('return') &&
      !s.includes('rto')) ||
    (n.includes('delivered') &&
      !n.includes('out for delivery') &&
      !n.includes('ofd') &&
      !n.includes('exception') &&
      !n.includes('undeliver') &&
      !n.includes('not delivered') &&
      !n.includes('attempt') &&
      !n.includes('fail') &&
      !n.includes('return') &&
      !/\brto\b/.test(n))
  ) {
    return 100;
  }

  // Out For Delivery (Rank 80)
  if (s === 'out for delivery' || s === 'ofd' || n.includes('out for delivery') || n.includes('ofd')) {
    return 80;
  }

  // At Hub / Hub Receipt (Rank 70)
  if (
    s === 'at hub' ||
    s === 'arrived at hub' ||
    s === 'arrived at destination hub' ||
    s === 'reached_destination' ||
    s === 'reached destination' ||
    s === 'received at reverse hub' ||
    s === 'received at hub' ||
    s.includes('received at hub') ||
    s.includes('received at reverse hub') ||
    s.includes('received at fwd hub') ||
    s.includes('recd at fwd hub') ||
    s.includes('recd at rev hub') ||
    n.includes('received at hub') ||
    n.includes('recd at fwd hub')
  ) {
    return 70;
  }

  // In Transit / Vehicle Departed / Linehaul / Bag In Transit (Rank 60)
  if (
    s === 'vehicle departed' ||
    s === 'vehicle departed from client location' ||
    s === 'left origin' ||
    s === 'left_origin' ||
    s === 'in transit' ||
    s === 'in_transit' ||
    s === 'bag in transit' ||
    s === 'bag_in_transit' ||
    s === 'dispatched' ||
    s === 'bag added to trip' ||
    s === 'bag received at facility' ||
    s.includes('bag in transit') ||
    s.includes('linehaul') ||
    n.includes('bag in transit') ||
    n.includes('linehaul') ||
    n.includes('vehicle departed') ||
    n.includes('left origin') ||
    n.includes('bag added to trip') ||
    n.includes('trip arrived')
  ) {
    return 60;
  }

  // Dispatched (Rank 50)
  if (s === 'dispatched' || n.includes('dispatched')) {
    return 50;
  }

  // Shipment Received (Rank 40)
  if (s === 'shipment received') {
    return 40;
  }

  // Shipment Bagged / Item Added to Bag (Rank 30 — strictly above Out For Pickup at 15 and Picked Up at 20)
  if (
    s === 'shipment bagged' ||
    s === 'item added to bag' ||
    s === 'added to bag' ||
    s === 'bagged' ||
    s.includes('added to bag') ||
    n.includes('added to bag') ||
    n.includes('added to manifest bag')
  ) {
    return 30;
  }

  // Confirmed Courier Pickup (Stage 2 - Rank 20)
  if (
    s === 'picked up' ||
    s === 'picked_up' ||
    s === 'shipment picked up' ||
    s === 'picked up by courier' ||
    s === 'collected from client' ||
    s === 'shipped' ||
    n.includes('picked up') ||
    n.includes('collected from client') ||
    n.includes('shipment picked up')
  ) {
    return 20;
  }

  // Out For Pickup / Pickup In Progress (Rank 15 — above Shipment Created/Manifested at 10, below Picked Up at 20)
  if (
    s === 'out for pickup' ||
    s === 'out_for_pickup' ||
    s === 'out for seller pickup' ||
    s === 'out_for_seller_pickup' ||
    s === 'pickup in progress' ||
    n.includes('out for pickup')
  ) {
    return 15;
  }

  return STATUS_RANKS[status as KSRTrackingStatus] || 0;
}

export interface TrackingEvent {
  status: KSRTrackingStatus;
  location: string;
  note: string;
  occurred_at: Date;
  raw_status?: string; // For debugging/logging if an unknown status arrives
  provider_event_id?: string; // Stable ID from the courier API, if available
}

export interface TrackingResponse {
  current_status: KSRTrackingStatus;
  current_location?: string;
  estimated_delivery?: Date | null;
  is_dynamic_edd?: boolean;
  manifest_package_count?: number;
  returned_package_count?: number;
  is_complete_response?: boolean;
  events: TrackingEvent[];
}

export interface CourierProvider {
  /**
   * Fetch tracking information from the external courier API.
   * @param awb The official tracking number (AWB) from the courier
   * @throws Error if the API call fails or is not configured
   */
  trackShipment(awb: string): Promise<TrackingResponse>;
}
