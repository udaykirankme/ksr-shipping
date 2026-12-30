import { isCancelledOrReturnedStatus, isCancelledStatus } from './normalization';
import { prisma } from '@/lib/db';
import { getCourierProvider } from './index';
import { isDuplicateEvent } from './identity';
import { TrackingEvent, TrackingResponse } from './types';
import { reconcileShipmentStatusFromHistory } from './status-reconciler';
import { parseCalendarDate } from '@/lib/datetime';
import { runWithShipmentLock } from '@/lib/concurrency';

export interface SyncOptions {
  skipLock?: boolean;
  prefetchedTrackingData?: TrackingResponse;
}

/**
 * Public entrypoint for tracking synchronization.
 * Acquires the centralized execution lock for this shipment unless skipLock is specified.
 */
export async function syncTracking(shipmentId: string, options?: SyncOptions) {
  if (options?.skipLock) {
    return syncTrackingCore(shipmentId, options);
  }
  return runWithShipmentLock(shipmentId, () => syncTrackingCore(shipmentId, options));
}

/**
 * Core synchronization implementation.
 * Can be called directly by internal callers (e.g., webhook reconciliation) that already hold the lock.
 */
export async function syncTrackingCore(shipmentId: string, options?: SyncOptions) {
  // 1. Load the shipment
  const shipment = await prisma.shipment.findUnique({
    where: { id: shipmentId },
    include: {
      history: true
    }
  });

  if (!shipment) {
    throw new Error(`Shipment with ID ${shipmentId} not found.`);
  }

  // 2. Read the internal service field
  if (!shipment.service) {
    throw new Error("Shipment does not have a courier service specified.");
  }

  // 3. Read the official tracking ID (AWB)
  if (!shipment.official_tracking_id) {
    throw new Error("Shipment does not have an official tracking ID (AWB) assigned.");
  }

  // 4-6. Use pre-fetched bulk data if provided, else call the direct CourierProvider API
  const trackingData = options?.prefetchedTrackingData
    ? options.prefetchedTrackingData
    : await getCourierProvider(shipment.service).trackShipment(shipment.official_tracking_id);

  // Execute database reads and updates atomically inside a transaction to prevent stale-read overwrites
  return await prisma.$transaction(async (tx) => {
    // Acquire database-level exclusive row lock across all instances
    await tx.$queryRaw`SELECT id FROM "shipments" WHERE id = ${shipment.id}::uuid FOR UPDATE`;

    // Re-read current state within transaction to guard against concurrent mutations
    const freshShipment = await tx.shipment.findUnique({
      where: { id: shipment.id },
      include: { history: true }
    });

    if (!freshShipment) {
      throw new Error(`Shipment ${shipmentId} disappeared during synchronization.`);
    }

    // Find the max occurred_at from existing history to know our current freshest state
    let maxDbDate = new Date(0);
    for (const h of freshShipment.history) {
      if (h.occurred_at.getTime() > maxDbDate.getTime()) {
        maxDbDate = h.occurred_at;
      }
    }

    let newEventsInserted = 0;
    let currentHistory = [...freshShipment.history];

    // If DB is currently Cancelled from an older/replaced AWB, but the live carrier response
    // for the current AWB is explicitly active (non-cancelled), clear stale automated Cancelled rows
    // so historical replacement AWBs (whose scans may predate old cancellation timestamps) recover cleanly.
    const liveCarrierHasCancel =
      isCancelledStatus(trackingData.current_status) ||
      trackingData.events.some((e) => isCancelledStatus(e.status));
    if (
      isCancelledStatus(freshShipment.current_status) &&
      trackingData.events.length > 0 &&
      !liveCarrierHasCancel
    ) {
      await tx.shipmentStatusHistory.deleteMany({
        where: {
          shipment_id: freshShipment.id,
          updated_by: null,
          OR: [
            { status: { contains: 'cancel', mode: 'insensitive' } },
            { status: { contains: 'canceled', mode: 'insensitive' } },
          ],
        },
      });
      currentHistory = currentHistory.filter(
        (h) => !(h.updated_by === null && isCancelledStatus(h.status))
      );
    }

    // Insert only genuinely new events, avoid duplicates
    for (const event of trackingData.events) {
      const isDuplicate = currentHistory.some(existingEvent => {
        return isDuplicateEvent(existingEvent, event);
      });

      if (!isDuplicate) {
        let finalNote = event.note || (event.raw_status ? `External Update: ${event.raw_status}` : 'Updated by automated sync');
        if (event.provider_event_id) {
          finalNote = `[ID:${event.provider_event_id}] ${finalNote}`;
        }

        try {
          const newHistoryRecord = await tx.shipmentStatusHistory.create({
            data: {
              shipment_id: freshShipment.id,
              status: event.status,
              location: event.location,
              note: finalNote,
              occurred_at: event.occurred_at,
            }
          });

          newEventsInserted++;
          currentHistory.push(newHistoryRecord);
        } catch (err: any) {
          console.error(`[Sync Error] Failed to insert event for ${freshShipment.official_tracking_id}:`, err.message);
        }
      }
    }

    // Reconcile status and chronological state from ALL history via shared reconciler
    const reconciliation = reconcileShipmentStatusFromHistory({
      currentStatus: freshShipment.current_status,
      customerUpdate: freshShipment.customer_update,
      deliveredAt: freshShipment.delivered_at,
      history: currentHistory,
    });
    const { chronologicallyLatestEvent } = reconciliation;

    const updateData: any = {};
    
    // Evaluate Estimated Delivery Date updates with completeness & SLA protection
    if (trackingData.estimated_delivery) {
      const parsedEdd = parseCalendarDate(trackingData.estimated_delivery);
      if (parsedEdd) {
        const existingEdd = freshShipment.estimated_delivery ? parseCalendarDate(freshShipment.estimated_delivery) : null;
        const totalManifestCount = trackingData.manifest_package_count || freshShipment.num_packages || 1;
        const returnedCount = trackingData.returned_package_count ?? 1;
        const isCompleteResponse = trackingData.is_complete_response !== false && returnedCount >= totalManifestCount;

        if (trackingData.is_dynamic_edd || trackingData.is_dynamic_edd === undefined) {
          if (!existingEdd) {
            // Initial dynamic EDD assignment
            updateData.estimated_delivery = parsedEdd;
          } else if (parsedEdd.getTime() >= existingEdd.getTime()) {
            // Same or later date: always accepted (even from partial response, because any delayed package delays whole shipment)
            updateData.estimated_delivery = parsedEdd;
          } else {
            // Earlier dynamic date:
            // Only accept earlier date if the response is verified complete (all packages accounted for).
            // A partial response (e.g. 1 of 8 waybills) must NEVER downgrade an established shipment EDD.
            if (isCompleteResponse) {
              updateData.estimated_delivery = parsedEdd;
            }
          }
        } else if (!existingEdd) {
          // Static promised SLA fallback is ONLY allowed if shipment has no EDD yet
          updateData.estimated_delivery = parsedEdd;
        }
      }
    }

    if (reconciliation.shouldUpdate) {
      updateData.current_status = reconciliation.nextStatus;
      if (reconciliation.nextDeliveredAt) {
        updateData.delivered_at = reconciliation.nextDeliveredAt;
      } else if (reconciliation.shouldClearDeliveredAt) {
        updateData.delivered_at = null;
      }
      if (reconciliation.nextProfitDecision !== undefined) {
        updateData.profit_decision = reconciliation.nextProfitDecision;
        if (
          reconciliation.nextProfitDecision === null &&
          freshShipment.profit_decision === 'zero'
        ) {
          const restoredProfit =
            Math.round(
              ((Number(freshShipment.received_amount) || 0) -
                (Number(freshShipment.paid_amount) || 0) -
                (Number((freshShipment as any).miscellaneous_charges) || 0)) *
                100
            ) / 100;
          updateData.profit = restoredProfit;
        }
      }
    } else {
      const effectiveStatus = freshShipment.current_status;
      if (isCancelledOrReturnedStatus(effectiveStatus)) {
        const hasGenuineCancelOrReturn =
          !isCancelledStatus(effectiveStatus) ||
          currentHistory.some((h) => isCancelledStatus(h.status));
        if (hasGenuineCancelOrReturn && !freshShipment.profit_decision) {
          updateData.profit_decision = 'pending';
        }
      } else if (freshShipment.profit_decision) {
        updateData.profit_decision = null;
        if (freshShipment.profit_decision === 'zero') {
          updateData.profit =
            Math.round(
              ((Number(freshShipment.received_amount) || 0) -
                (Number(freshShipment.paid_amount) || 0) -
                (Number((freshShipment as any).miscellaneous_charges) || 0)) *
                100
            ) / 100;
        }
      }
    }

    // Update location from the chronologically latest event if newer than maxDbDate or first sync
    if (chronologicallyLatestEvent && (chronologicallyLatestEvent.occurred_at.getTime() >= maxDbDate.getTime() || currentHistory.length === newEventsInserted)) {
      if (chronologicallyLatestEvent.location && chronologicallyLatestEvent.location !== freshShipment.current_location) {
        updateData.current_location = chronologicallyLatestEvent.location;
      }
    }

    if (Object.keys(updateData).length > 0) {
      await tx.shipment.update({
        where: { id: freshShipment.id },
        data: updateData
      });
    }

    return {
      success: true,
      shipment_id: freshShipment.tracking_id,
      new_events: newEventsInserted,
      current_status: updateData.current_status || freshShipment.current_status,
      estimated_delivery: updateData.estimated_delivery || freshShipment.estimated_delivery,
    };
  }, {
    maxWait: 10000,
    timeout: 10000,
  });
}
