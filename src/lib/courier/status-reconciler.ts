import { isCancelledOrReturnedStatus, isCancelledStatus } from './normalization';
import { getStatusRank } from './types';

export interface ReconcilableHistoryEvent {
  status: string;
  note?: string | null;
  location?: string | null;
  occurred_at: Date;
  created_at?: Date | null;
  updated_by?: string | null;
}

export interface StatusReconciliationInput {
  currentStatus: string;
  customerUpdate?: string | null;
  deliveredAt?: Date | null;
  history: readonly ReconcilableHistoryEvent[];
}

export interface StatusReconciliationResult {
  shouldUpdate: boolean;
  nextStatus: string;
  nextDeliveredAt?: Date | null;
  nextProfitDecision?: 'pending' | null;
  shouldClearDeliveredAt?: boolean;
  highestAchievedEvent: ReconcilableHistoryEvent | null;
  chronologicallyLatestEvent: ReconcilableHistoryEvent | null;
}

function getTimeMs(raw: Date | null | undefined): number {
  if (!raw) return 0;
  const t = raw.getTime();
  return Number.isNaN(t) ? 0 : t;
}

function compareEventsChronological(
  a: ReconcilableHistoryEvent,
  b: ReconcilableHistoryEvent
): number {
  const timeDiff = getTimeMs(a.occurred_at) - getTimeMs(b.occurred_at);
  if (timeDiff !== 0) return timeDiff;
  return getTimeMs(a.created_at) - getTimeMs(b.created_at);
}

function isCreationOrSwapPlaceholder(event: ReconcilableHistoryEvent): boolean {
  return Boolean(event.updated_by) && getStatusRank(event.status, event.note) <= 10;
}

function selectTargetFromPool(
  pool: readonly ReconcilableHistoryEvent[]
): {
  highestAchievedEvent: ReconcilableHistoryEvent | null;
  chronologicallyLatestEvent: ReconcilableHistoryEvent | null;
} {
  let highestAchievedEvent: ReconcilableHistoryEvent | null = null;
  let chronologicallyLatestEvent: ReconcilableHistoryEvent | null = null;
  let chronologicallyLatestRealEvent: ReconcilableHistoryEvent | null = null;

  for (const event of pool) {
    if (!event) continue;

    if (
      !chronologicallyLatestEvent ||
      compareEventsChronological(event, chronologicallyLatestEvent) >= 0
    ) {
      chronologicallyLatestEvent = event;
    }

    if (
      !isCreationOrSwapPlaceholder(event) &&
      (!chronologicallyLatestRealEvent ||
        compareEventsChronological(event, chronologicallyLatestRealEvent) >= 0)
    ) {
      chronologicallyLatestRealEvent = event;
    }

    if (!highestAchievedEvent) {
      highestAchievedEvent = event;
      continue;
    }

    const currentRank = getStatusRank(
      highestAchievedEvent.status,
      highestAchievedEvent.note
    );
    const newRank = getStatusRank(event.status, event.note);

    if (newRank > currentRank) {
      highestAchievedEvent = event;
    } else if (
      newRank === currentRank &&
      compareEventsChronological(event, highestAchievedEvent) > 0
    ) {
      if (newRank < 100 || event.status === highestAchievedEvent.status) {
        highestAchievedEvent = event;
      }
    }
  }

  return {
    highestAchievedEvent,
    chronologicallyLatestEvent: chronologicallyLatestRealEvent ?? chronologicallyLatestEvent,
  };
}

/**
 * Derives the authoritative shipment current_status from ShipmentStatusHistory.
 * - Advances Out For Pickup (15) / Picked Up (20) cleanly to Bag (30), In Transit (60), At Hub (70), etc.
 * - Allows Cancelled shipments to recover when newer valid non-cancelled carrier scans/AWB updates exist,
 *   while still protecting Return/RTO shipments from generic stale In Transit scans.
 */
export function reconcileShipmentStatusFromHistory(
  input: StatusReconciliationInput
): StatusReconciliationResult {
  const { currentStatus, customerUpdate, deliveredAt, history } = input;
  const { highestAchievedEvent, chronologicallyLatestEvent } =
    selectTargetFromPool(history);

  const existingCancelled = isCancelledStatus(currentStatus);

  if (history.length === 0) {
    if (existingCancelled) {
      return {
        shouldUpdate: true,
        nextStatus: 'Shipment Created',
        nextProfitDecision: null,
        shouldClearDeliveredAt: Boolean(deliveredAt),
        highestAchievedEvent: null,
        chronologicallyLatestEvent: null,
      };
    }
    return {
      shouldUpdate: false,
      nextStatus: currentStatus,
      highestAchievedEvent: null,
      chronologicallyLatestEvent: null,
    };
  }

  // Strictly tie Cancelled status to an actual cancelled event in history
  if (existingCancelled) {
    const cancelledEvents = history
      .filter((evt) => isCancelledStatus(evt.status))
      .sort(compareEventsChronological);
    const latestCancelledEvent =
      cancelledEvents.length > 0
        ? cancelledEvents[cancelledEvents.length - 1]
        : null;

    // No cancelled event in history at all -> recover unconditionally from current history
    if (!latestCancelledEvent) {
      const recovered = selectTargetFromPool(history);
      const recHighRank = recovered.highestAchievedEvent
        ? getStatusRank(
            recovered.highestAchievedEvent.status,
            recovered.highestAchievedEvent.note
          )
        : 0;
      const recLatestRank = recovered.chronologicallyLatestEvent
        ? getStatusRank(
            recovered.chronologicallyLatestEvent.status,
            recovered.chronologicallyLatestEvent.note
          )
        : 0;
      const recHasDelivered =
        recHighRank >= 100 &&
        !isCancelledOrReturnedStatus(recovered.highestAchievedEvent?.status);

      let chosen = recovered.highestAchievedEvent;
      if (
        !recHasDelivered &&
        recovered.chronologicallyLatestEvent &&
        recLatestRank >= 60 &&
        recLatestRank < 100 &&
        chosen &&
        recovered.chronologicallyLatestEvent.status !== chosen.status
      ) {
        chosen = recovered.chronologicallyLatestEvent;
      }

      const nextStatus = chosen?.status || 'Shipment Created';
      const isDelivered = nextStatus.trim().toLowerCase() === 'delivered';
      return {
        shouldUpdate: true,
        nextStatus,
        nextDeliveredAt:
          isDelivered && !deliveredAt && chosen ? chosen.occurred_at : undefined,
        nextProfitDecision: isCancelledOrReturnedStatus(nextStatus)
          ? 'pending'
          : null,
        shouldClearDeliveredAt: !isDelivered && Boolean(deliveredAt),
        highestAchievedEvent: chosen,
        chronologicallyLatestEvent: recovered.chronologicallyLatestEvent,
      };
    }

    const latestIsActiveCarrierProgress =
      Boolean(chronologicallyLatestEvent) &&
      !isCancelledOrReturnedStatus(chronologicallyLatestEvent!.status) &&
      getStatusRank(
        chronologicallyLatestEvent!.status,
        chronologicallyLatestEvent!.note
      ) >= 10;

    const hasNewerActiveAfterCancel =
      latestIsActiveCarrierProgress &&
      compareEventsChronological(chronologicallyLatestEvent!, latestCancelledEvent) > 0;

    if (hasNewerActiveAfterCancel) {
      const recoveryPool = history.filter(
        (evt) =>
          !isCancelledStatus(evt.status) &&
          compareEventsChronological(evt, latestCancelledEvent) > 0
      );

      const hasCarrierAdvance = recoveryPool.some(
        (evt) =>
          !evt.updated_by ||
          getStatusRank(evt.status, evt.note) >= 15 ||
          (evt.note || '').toLowerCase().includes('official tracking updated')
      );

      if (recoveryPool.length > 0 && hasCarrierAdvance) {
        const recovered = selectTargetFromPool(recoveryPool);
        const recHighRank = recovered.highestAchievedEvent
          ? getStatusRank(
              recovered.highestAchievedEvent.status,
              recovered.highestAchievedEvent.note
            )
          : 0;
        const recLatestRank = recovered.chronologicallyLatestEvent
          ? getStatusRank(
              recovered.chronologicallyLatestEvent.status,
              recovered.chronologicallyLatestEvent.note
            )
          : 0;
        const recHasDelivered =
          recHighRank >= 100 &&
          !isCancelledOrReturnedStatus(recovered.highestAchievedEvent?.status);

        let chosen = recovered.highestAchievedEvent;
        if (
          !recHasDelivered &&
          recovered.chronologicallyLatestEvent &&
          recLatestRank >= 60 &&
          recLatestRank < 100 &&
          chosen &&
          recovered.chronologicallyLatestEvent.status !== chosen.status
        ) {
          chosen = recovered.chronologicallyLatestEvent;
        }

        if (chosen) {
          const isDelivered = chosen.status.trim().toLowerCase() === 'delivered';
          return {
            shouldUpdate: true,
            nextStatus: chosen.status,
            nextDeliveredAt: isDelivered && !deliveredAt ? chosen.occurred_at : undefined,
            nextProfitDecision: isCancelledOrReturnedStatus(chosen.status)
              ? 'pending'
              : null,
            shouldClearDeliveredAt: !isDelivered && Boolean(deliveredAt),
            highestAchievedEvent: chosen,
            chronologicallyLatestEvent: recovered.chronologicallyLatestEvent,
          };
        }
      }
    }
  }

  const existingRank = getStatusRank(currentStatus, customerUpdate);
  const highestRank = highestAchievedEvent
    ? getStatusRank(highestAchievedEvent.status, highestAchievedEvent.note)
    : 0;
  const latestRank = chronologicallyLatestEvent
    ? getStatusRank(
        chronologicallyLatestEvent.status,
        chronologicallyLatestEvent.note
      )
    : 0;

  const isExistingDelivered = currentStatus.trim().toLowerCase() === 'delivered';
  const hasDeliveredHistory =
    highestRank >= 100 &&
    !isCancelledOrReturnedStatus(highestAchievedEvent?.status);

  let nextTargetEvent = highestAchievedEvent;
  let nextTargetRank = highestRank;

  const allowActiveRegressionTransition =
    !isExistingDelivered &&
    !hasDeliveredHistory &&
    Boolean(chronologicallyLatestEvent) &&
    latestRank >= 60 &&
    latestRank < 100 &&
    (!isCancelledOrReturnedStatus(currentStatus) ||
      isCancelledOrReturnedStatus(chronologicallyLatestEvent!.status)) &&
    chronologicallyLatestEvent!.status !== currentStatus;

  if (allowActiveRegressionTransition) {
    nextTargetEvent = chronologicallyLatestEvent;
    nextTargetRank = latestRank;
  }

  const shouldUpdate =
    Boolean(nextTargetEvent) &&
    (nextTargetRank > existingRank ||
      (nextTargetRank === existingRank &&
        nextTargetEvent!.status !== currentStatus &&
        nextTargetRank < 100) ||
      allowActiveRegressionTransition);

  if (!shouldUpdate || !nextTargetEvent) {
    return {
      shouldUpdate: false,
      nextStatus: currentStatus,
      highestAchievedEvent,
      chronologicallyLatestEvent,
    };
  }

  const isNextDelivered =
    nextTargetEvent.status.trim().toLowerCase() === 'delivered';

  return {
    shouldUpdate: true,
    nextStatus: nextTargetEvent.status,
    nextDeliveredAt:
      isNextDelivered && !deliveredAt ? nextTargetEvent.occurred_at : undefined,
    nextProfitDecision: isCancelledOrReturnedStatus(nextTargetEvent.status)
      ? 'pending'
      : isCancelledOrReturnedStatus(currentStatus)
        ? null
        : undefined,
    highestAchievedEvent,
    chronologicallyLatestEvent,
  };
}
