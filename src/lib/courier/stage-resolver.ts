import { isDelhiveryService } from './aggregation';
import { sanitizeHistoryForCustomer } from './identity';
import {
  resolveCustomerCurrentStatus,
  resolveCustomerEligibleUpdate,
  resolveMilestoneFromHistory,
} from './normalization';

export interface StageResolvableShipment {
  current_status: string;
  customer_update?: string | null;
  service?: string | null;
  service_through?: string | null;
  courier?: string | null;
  shipment_type?: string | null;
  history?: Array<{
    status: string;
    note?: string | null;
    location?: string | null;
    occurred_at: Date | string;
    is_manual?: boolean;
    updated_by?: string | null;
  }> | null;
}

/**
 * Resolves the milestone stage index (0 to 4) for a shipment using the exact same
 * normalization, history sanitization, and milestone resolution pipeline as the
 * customer tracking page (/track):
 * 0 = Shipment Created, 1 = Shipped, 2 = In Transit, 3 = Out for Delivery, 4 = Delivered.
 */
export function resolveTrackingMilestoneStage(shipment: StageResolvableShipment): number {
  const isDelhivery = isDelhiveryService(
    shipment.service,
    shipment.service_through,
    shipment.courier,
  );
  const isInternational =
    (shipment.shipment_type || '').trim().toLowerCase() === 'international';
  const cleanedHistory = sanitizeHistoryForCustomer(
    shipment.history || [],
    isDelhivery,
    isInternational,
  );
  const cleanedCustomerUpdate = resolveCustomerEligibleUpdate(
    shipment.customer_update,
    cleanedHistory,
    isDelhivery,
    isInternational,
  );
  const normalizedCurrentStatus = resolveCustomerCurrentStatus(
    shipment.current_status,
    cleanedHistory,
    cleanedCustomerUpdate,
    isDelhivery,
    isInternational,
  );

  return resolveMilestoneFromHistory(
    normalizedCurrentStatus,
    cleanedHistory,
    cleanedCustomerUpdate,
    isDelhivery,
    isInternational,
  );
}
