import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { syncTracking } from '@/lib/courier/sync';
import { getTrackingMode } from '@/lib/courier/registry';
import { isCancelledOrReturnedStatus, isCancelledStatus } from '@/lib/courier/normalization';
import { bulkTrackShadowfax } from '@/lib/courier/providers/shadowfax';
import { syncShipmentWithTrackingMore } from '@/server/services/trackingmore-sync';

const CRON_WALL_CLOCK_BUDGET_MS = 38_000; // Stop starting new work well under maxDuration = 60s
const CRON_HARD_DEADLINE_MS = 48_000; // Hard response deadline guaranteeing no 504 at 60s
const BUDGET_RESERVE_MS = 4_000;
const CARRIER_CONCURRENCY = 5;
const TRACKINGMORE_CONCURRENCY = 3;

const DELHIVERY_BATCH_LIMIT = 20;
const SHADOWFAX_BATCH_LIMIT = 150; // Up to 3 bulk_track API calls (50 AWBs per call)
const SHADOWFAX_CANCELLED_CHECK_LIMIT = 100; // Up to 2 bulk_track calls to detect active AWBs on stale Cancelled rows
const SHADOWFAX_CANCELLED_SYNC_LIMIT = 50; // Cap DB transactions per run to stay well under 60s
const SHADOWFAX_SINGLE_FALLBACK_LIMIT = 5;
const TRACKINGMORE_RECONCILE_MIN_AGE_MS = 60 * 60 * 1000; // 1 hour backup reconcile interval
const TRACKINGMORE_BATCH_LIMIT = 20;
const PENDING_REPLAY_QUERY_LIMIT = 200;
const PENDING_REPLAY_BATCH_LIMIT = 25;
const MAX_REPORTED_ERRORS = 25;
const CRON_SLOT_MS = 15 * 60 * 1000;

// Next.js config for Vercel Cron
export const maxDuration = 60; // 1 minute max duration
export const dynamic = 'force-dynamic';

interface CronSyncError {
  scope: 'pending_webhook' | 'delhivery_direct' | 'shadowfax_direct' | 'trackingmore';
  shipmentId?: string;
  trackingId?: string;
  officialTrackingId?: string | null;
  error: string;
}

interface ModeStats {
  eligible: number;
  processed: number;
  succeeded: number;
  failed: number;
  remaining: number;
}

/**
 * Selects a bounded rotating slice across runs so partial invocations cover all shipments fairly.
 */
function selectRotatingBatch<T>(items: T[], limit: number, slot: number): T[] {
  if (limit <= 0 || items.length === 0) return [];
  if (items.length <= limit) return items;
  const startIndex = (slot * limit) % items.length;
  const selected: T[] = [];
  for (let i = 0; i < limit; i++) {
    selected.push(items[(startIndex + i) % items.length]);
  }
  return selected;
}

async function raceWithHardDeadline<T>(
  work: Promise<T>,
  remainingHardMs: number
): Promise<{ timedOut: boolean; value?: T }> {
  if (remainingHardMs <= 0) {
    work.catch(() => {});
    return { timedOut: true };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), remainingHardMs);
  });
  try {
    const outcome = await Promise.race([
      work.then((value) => ({ timedOut: false as const, value })),
      timeoutPromise,
    ]);
    if (outcome.timedOut) {
      work.catch(() => {});
    }
    return outcome;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runWithBudgetAndConcurrency<T>(
  items: T[],
  concurrency: number,
  hasBudget: () => boolean,
  getHardRemainingMs: () => number,
  worker: (item: T) => Promise<void>
): Promise<{ started: number; stoppedForBudget: boolean }> {
  if (items.length === 0) return { started: 0, stoppedForBudget: false };

  let nextIndex = 0;
  let started = 0;
  let stoppedForBudget = false;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      if (!hasBudget()) {
        stoppedForBudget = true;
        return;
      }
      const idx = nextIndex++;
      if (idx >= items.length) {
        return;
      }
      started++;
      await worker(items[idx]);
    }
  });

  const raced = await raceWithHardDeadline(Promise.all(workers), getHardRemainingMs());
  if (raced.timedOut) {
    stoppedForBudget = true;
  }
  return { started, stoppedForBudget };
}

export async function GET(req: NextRequest) {
  // Authentication: Vercel / GitHub Action sends CRON_SECRET in Authorization header
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;

  if (!cronSecret) {
    console.error('CRON_SECRET environment variable is not configured.');
    return NextResponse.json(
      { success: false, message: 'Cron secret not configured on server.' },
      { status: 500 }
    );
  }

  if (authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json(
      { success: false, message: 'Unauthorized' },
      { status: 401 }
    );
  }

  const startedAt = Date.now();
  const hasBudget = (reserveMs = BUDGET_RESERVE_MS) =>
    Date.now() - startedAt < CRON_WALL_CLOCK_BUDGET_MS - reserveMs;
  const getHardRemainingMs = () => Math.max(0, startedAt + CRON_HARD_DEADLINE_MS - Date.now());
  const rotationSlot = Math.floor(startedAt / CRON_SLOT_MS);

  console.log('[CRON] Starting batch synchronization for active shipments...');

  try {
    const errors: CronSyncError[] = [];
    const pushError = (err: CronSyncError) => {
      if (errors.length < MAX_REPORTED_ERRORS) {
        errors.push(err);
      }
    };
    let budgetExhausted = false;

    // 0. Process Pending Webhook Events (pre-filtered against existing shipments in 1 query)
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60000);
    const pendingEvents = await prisma.pendingWebhookEvent.findMany({
      where: { created_at: { lt: fiveMinutesAgo } },
      orderBy: { created_at: 'asc' },
      take: PENDING_REPLAY_QUERY_LIMIT,
    });

    let pendingMatched = 0;
    let pendingAttempted = 0;
    let pendingSuccess = 0;
    let pendingFail = 0;
    let pendingRemaining = 0;

    if (pendingEvents.length > 0 && hasBudget(10_000)) {
      const uniquePendingAwbs = Array.from(
        new Set(pendingEvents.map((p) => p.official_tracking_id.trim()).filter(Boolean))
      );

      const existingMatches =
        uniquePendingAwbs.length > 0
          ? await prisma.shipment.findMany({
              where: {
                OR: uniquePendingAwbs.map((awb) => ({
                  official_tracking_id: { equals: awb, mode: 'insensitive' as const },
                })),
              },
              select: { official_tracking_id: true },
            })
          : [];

      const matchedAwbsLower = new Set(
        existingMatches
          .map((s) => s.official_tracking_id?.trim().toLowerCase())
          .filter((v): v is string => Boolean(v))
      );

      const matchingPending = pendingEvents.filter((p) =>
        matchedAwbsLower.has(p.official_tracking_id.trim().toLowerCase())
      );
      pendingMatched = matchingPending.length;

      const pendingBatch = matchingPending.slice(0, PENDING_REPLAY_BATCH_LIMIT);
      if (pendingBatch.length > 0) {
        const { extractWebhookFieldsFromPending, processWebhookEventCore } = await import('@/server/routes/webhooks');
        for (const pending of pendingBatch) {
          if (!hasBudget(10_000)) {
            budgetExhausted = true;
            break;
          }
          pendingAttempted++;
          try {
            const payload = pending.payload as any;
            const {
              eventStatus,
              eventLocation,
              eventTimeStr,
              eventCustomerUpdate,
              estimatedDeliveryStr,
            } = extractWebhookFieldsFromPending(pending.provider, payload);

            if (eventStatus) {
              const result = await processWebhookEventCore(
                pending.official_tracking_id,
                pending.provider,
                eventStatus,
                eventLocation,
                eventTimeStr,
                eventCustomerUpdate,
                estimatedDeliveryStr,
                payload
              );

              // Delete if successful or duplicate (HTTP 2xx). Unknown shipment stays for retry.
              if (result.status >= 200 && result.status < 300) {
                await prisma.pendingWebhookEvent.delete({ where: { id: pending.id } });
                pendingSuccess++;
              } else {
                pendingFail++;
                pushError({
                  scope: 'pending_webhook',
                  officialTrackingId: pending.official_tracking_id,
                  error: result.message || `Webhook replay status ${result.status}`,
                });
              }
            } else {
              pendingFail++;
              pushError({
                scope: 'pending_webhook',
                officialTrackingId: pending.official_tracking_id,
                error: 'Missing event status in pending webhook payload',
              });
            }
          } catch (e: any) {
            console.error(`[CRON] Failed to process pending event ${pending.id}:`, e);
            pendingFail++;
            pushError({
              scope: 'pending_webhook',
              officialTrackingId: pending.official_tracking_id,
              error: e?.message || 'Pending webhook replay failed',
            });
          }
        }
      }
      pendingRemaining = Math.max(0, pendingMatched - pendingAttempted);
    }

    const orphanedPendingCount = Math.max(0, pendingEvents.length - pendingMatched);

    // 1. Load active non-delivered shipments and classify strictly by tracking mode
    const rawActiveShipments = await prisma.shipment.findMany({
      where: {
        is_active: true,
        current_status: { not: 'Delivered' },
        official_tracking_id: { not: null },
        service: { not: null },
      },
      select: {
        id: true,
        tracking_id: true,
        official_tracking_id: true,
        service: true,
        current_status: true,
        updated_at: true,
      },
      orderBy: {
        updated_at: 'asc',
      },
    });

    const eligibleShipments = rawActiveShipments.filter(
      (s) =>
        s.current_status?.trim().toLowerCase() !== 'delivered' &&
        !isCancelledOrReturnedStatus(s.current_status)
    );

    const delhiveryEligible: typeof eligibleShipments = [];
    const shadowfaxEligible: typeof eligibleShipments = [];
    const shadowfaxCancelledCandidates: typeof rawActiveShipments = [];
    const trackingMoreAllEligible: typeof eligibleShipments = [];

    const thirtyDaysAgoMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
    for (const s of rawActiveShipments) {
      if (s.current_status?.trim().toLowerCase() === 'delivered') continue;
      const mode = getTrackingMode(s.service);
      if (isCancelledOrReturnedStatus(s.current_status)) {
        // Only check recent Cancelled shadowfax_direct shipments via free bulk_track API
        // (never spend TrackingMore credits on Cancelled/Returned shipments).
        if (
          mode === 'shadowfax_direct' &&
          isCancelledStatus(s.current_status) &&
          s.updated_at.getTime() >= thirtyDaysAgoMs
        ) {
          shadowfaxCancelledCandidates.push(s);
        }
        continue;
      }

      if (mode === 'delhivery_direct') {
        delhiveryEligible.push(s);
      } else if (mode === 'shadowfax_direct') {
        shadowfaxEligible.push(s);
      } else if (mode === 'trackingmore') {
        // Strict credit protection: only shipments explicitly in trackingmore mode enter here
        trackingMoreAllEligible.push(s);
      }
    }

    const hasTrackingMoreKey = Boolean((process.env.TRACKINGMORE_API_KEY || '').trim());
    const hasShadowfaxToken = Boolean((process.env.SHADOWFAX_API_TOKEN || '').trim());

    const nowMs = Date.now();
    const trackingMoreDue = hasTrackingMoreKey
      ? trackingMoreAllEligible.filter(
          (s) => nowMs - s.updated_at.getTime() >= TRACKINGMORE_RECONCILE_MIN_AGE_MS
        )
      : [];

    const delhiveryStats: ModeStats = {
      eligible: delhiveryEligible.length,
      processed: 0,
      succeeded: 0,
      failed: 0,
      remaining: delhiveryEligible.length,
    };
    const shadowfaxStats: ModeStats = {
      eligible: shadowfaxEligible.length,
      processed: 0,
      succeeded: 0,
      failed: 0,
      remaining: shadowfaxEligible.length,
    };
    const trackingMoreStats: ModeStats = {
      eligible: trackingMoreDue.length,
      processed: 0,
      succeeded: 0,
      failed: 0,
      remaining: trackingMoreDue.length,
    };

    // 2. Sync Delhivery Direct with bounded concurrency & batch cap
    const delhiveryBatch = selectRotatingBatch(delhiveryEligible, DELHIVERY_BATCH_LIMIT, rotationSlot);
    if (delhiveryBatch.length > 0 && hasBudget()) {
      const res = await runWithBudgetAndConcurrency(
        delhiveryBatch,
        CARRIER_CONCURRENCY,
        () => hasBudget(),
        getHardRemainingMs,
        async (shipment) => {
          delhiveryStats.processed++;
          try {
            await syncTracking(shipment.id);
            delhiveryStats.succeeded++;
          } catch (err: any) {
            delhiveryStats.failed++;
            console.error(`[CRON] Failed Delhivery sync for ${shipment.tracking_id}:`, err?.message || err);
            pushError({
              scope: 'delhivery_direct',
              shipmentId: shipment.id,
              trackingId: shipment.tracking_id,
              officialTrackingId: shipment.official_tracking_id,
              error: err?.message || 'Delhivery sync failed',
            });
          }
        }
      );
      if (res.stoppedForBudget) budgetExhausted = true;
    }
    delhiveryStats.remaining = Math.max(0, delhiveryStats.eligible - delhiveryStats.processed);

    // 3. Sync Shadowfax Direct via capped bulk_track + bounded concurrent DB sync
    const shadowfaxBatch = hasShadowfaxToken
      ? selectRotatingBatch(shadowfaxEligible, SHADOWFAX_BATCH_LIMIT, rotationSlot)
      : [];

    if (shadowfaxBatch.length > 0 && hasBudget(8_000)) {
      let bulkMap = new Map<
        string,
        Awaited<ReturnType<typeof bulkTrackShadowfax>> extends Map<string, infer V> ? V : never
      >();
      let bulkTrackSucceeded = false;

      try {
        const sfxAwbs = shadowfaxBatch.map((s) => s.official_tracking_id || '').filter(Boolean);
        const chunkCount = Math.max(1, Math.ceil(sfxAwbs.length / 50));
        const perChunkTimeoutMs = Math.min(
          8_000,
          Math.max(2_000, Math.floor((getHardRemainingMs() - 4_000) / chunkCount))
        );
        const bulkCall = bulkTrackShadowfax(sfxAwbs, { timeoutMs: perChunkTimeoutMs });
        const racedBulk = await raceWithHardDeadline(bulkCall, getHardRemainingMs());
        if (racedBulk.timedOut) {
          budgetExhausted = true;
          pushError({
            scope: 'shadowfax_direct',
            error: 'Shadowfax bulk_track reached cron hard deadline',
          });
        } else if (racedBulk.value) {
          bulkMap = racedBulk.value;
          bulkTrackSucceeded = bulkMap.size > 0;
        }
      } catch (err: any) {
        console.error('[CRON] Shadowfax bulkTrack failed:', err?.message || err);
        pushError({
          scope: 'shadowfax_direct',
          error: err?.message || 'Shadowfax bulk_track failed',
        });
      }

      // Only apply prefetched results or a strictly capped single-AWB fallback so failed bulk calls never cascade into 504
      let singleFallbacksUsed = 0;
      const shadowfaxTargets = shadowfaxBatch.filter((shipment) => {
        const awbKey = (shipment.official_tracking_id || '').trim().toUpperCase();
        if (awbKey && bulkMap.has(awbKey)) return true;
        if (!bulkTrackSucceeded && !budgetExhausted && singleFallbacksUsed < SHADOWFAX_SINGLE_FALLBACK_LIMIT) {
          singleFallbacksUsed++;
          return true;
        }
        return false;
      });

      if (shadowfaxTargets.length > 0 && hasBudget()) {
        const res = await runWithBudgetAndConcurrency(
          shadowfaxTargets,
          CARRIER_CONCURRENCY,
          () => hasBudget(),
          getHardRemainingMs,
          async (shipment) => {
            const awbKey = (shipment.official_tracking_id || '').trim().toUpperCase();
            const prefetched = awbKey ? bulkMap.get(awbKey) : undefined;
            shadowfaxStats.processed++;
            try {
              await syncTracking(
                shipment.id,
                prefetched ? { prefetchedTrackingData: prefetched } : undefined
              );
              shadowfaxStats.succeeded++;
            } catch (err: any) {
              shadowfaxStats.failed++;
              console.error(`[CRON] Failed Shadowfax sync for ${shipment.tracking_id}:`, err?.message || err);
              pushError({
                scope: 'shadowfax_direct',
                shipmentId: shipment.id,
                trackingId: shipment.tracking_id,
                officialTrackingId: shipment.official_tracking_id,
                error: err?.message || 'Shadowfax sync failed',
              });
            }
          }
        );
        if (res.stoppedForBudget) budgetExhausted = true;
      }
    } else if (shadowfaxBatch.length > 0 && !hasBudget(8_000)) {
      budgetExhausted = true;
    }
    shadowfaxStats.remaining = Math.max(0, shadowfaxStats.eligible - shadowfaxStats.processed);

    // 3b. Recover Shadowfax shipments stuck in Cancelled whose current AWB is actually active on Shadowfax
    const shadowfaxCancelledStats = {
      candidates: shadowfaxCancelledCandidates.length,
      checked: 0,
      activeFound: 0,
      recovered: 0,
      failed: 0,
      remaining: shadowfaxCancelledCandidates.length,
    };

    const cancelledCheckBatch = hasShadowfaxToken
      ? selectRotatingBatch(
          shadowfaxCancelledCandidates,
          SHADOWFAX_CANCELLED_CHECK_LIMIT,
          rotationSlot
        )
      : [];

    if (cancelledCheckBatch.length > 0 && hasBudget(10_000)) {
      const chunkCount = Math.max(1, Math.ceil(cancelledCheckBatch.length / 50));
      const perChunkTimeoutMs = Math.min(
        8_000,
        Math.max(2_000, Math.floor((getHardRemainingMs() - 4_000) / chunkCount))
      );

      let cancelledBulkMap = new Map<
        string,
        Awaited<ReturnType<typeof bulkTrackShadowfax>> extends Map<string, infer V> ? V : never
      >();

      try {
        const bulkCheckCall = bulkTrackShadowfax(
          cancelledCheckBatch.map((s) => s.official_tracking_id || '').filter(Boolean),
          { timeoutMs: perChunkTimeoutMs }
        );
        const racedCheck = await raceWithHardDeadline(bulkCheckCall, getHardRemainingMs());
        if (racedCheck.timedOut) {
          budgetExhausted = true;
          pushError({
            scope: 'shadowfax_direct',
            error: 'Shadowfax cancelled recovery bulk_track reached cron hard deadline',
          });
        } else if (racedCheck.value) {
          cancelledBulkMap = racedCheck.value;
          shadowfaxCancelledStats.checked = cancelledCheckBatch.length;
        }
      } catch (err: any) {
        console.error('[CRON] Shadowfax cancelled-recovery bulkTrack failed:', err?.message || err);
        pushError({
          scope: 'shadowfax_direct',
          error: err?.message || 'Shadowfax cancelled-recovery bulk_track failed',
        });
      }

      const recoveringTargets = cancelledCheckBatch.filter((shipment) => {
        const awbKey = (shipment.official_tracking_id || '').trim().toUpperCase();
        const prefetched = awbKey ? cancelledBulkMap.get(awbKey) : undefined;
        if (!prefetched) return false;
        const carrierHasCancel =
          isCancelledStatus(prefetched.current_status) ||
          prefetched.events.some((e) => isCancelledStatus(e.status));
        return !carrierHasCancel && prefetched.events.length > 0;
      });

      shadowfaxCancelledStats.activeFound = recoveringTargets.length;
      const syncRecoverBatch = recoveringTargets.slice(0, SHADOWFAX_CANCELLED_SYNC_LIMIT);

      if (syncRecoverBatch.length > 0 && hasBudget()) {
        const res = await runWithBudgetAndConcurrency(
          syncRecoverBatch,
          CARRIER_CONCURRENCY,
          () => hasBudget(),
          getHardRemainingMs,
          async (shipment) => {
            const awbKey = (shipment.official_tracking_id || '').trim().toUpperCase();
            const prefetched = awbKey ? cancelledBulkMap.get(awbKey) : undefined;
            try {
              await syncTracking(
                shipment.id,
                prefetched ? { prefetchedTrackingData: prefetched } : undefined
              );
              shadowfaxCancelledStats.recovered++;
            } catch (err: any) {
              shadowfaxCancelledStats.failed++;
              console.error(
                `[CRON] Failed Shadowfax cancelled recovery for ${shipment.tracking_id}:`,
                err?.message || err
              );
              pushError({
                scope: 'shadowfax_direct',
                shipmentId: shipment.id,
                trackingId: shipment.tracking_id,
                officialTrackingId: shipment.official_tracking_id,
                error: err?.message || 'Shadowfax cancelled recovery sync failed',
              });
            }
          }
        );
        if (res.stoppedForBudget) budgetExhausted = true;
      }

      shadowfaxCancelledStats.remaining = Math.max(
        0,
        recoveringTargets.length - shadowfaxCancelledStats.recovered - shadowfaxCancelledStats.failed
      );
    } else if (cancelledCheckBatch.length > 0 && !hasBudget(10_000)) {
      budgetExhausted = true;
    }

    // 4. Reconcile TrackingMore-backed shipments with bounded concurrency & strict cap
    const trackingMoreBatch = selectRotatingBatch(
      trackingMoreDue,
      TRACKINGMORE_BATCH_LIMIT,
      rotationSlot
    );
    if (trackingMoreBatch.length > 0 && hasBudget(6_000)) {
      const res = await runWithBudgetAndConcurrency(
        trackingMoreBatch,
        TRACKINGMORE_CONCURRENCY,
        () => hasBudget(),
        getHardRemainingMs,
        async (shipment) => {
          trackingMoreStats.processed++;
          try {
            await syncShipmentWithTrackingMore(shipment.id, { createIfMissing: true });
            trackingMoreStats.succeeded++;
          } catch (err: any) {
            trackingMoreStats.failed++;
            console.error(
              `[CRON] Failed TrackingMore reconcile for ${shipment.tracking_id}:`,
              err?.message || err
            );
            pushError({
              scope: 'trackingmore',
              shipmentId: shipment.id,
              trackingId: shipment.tracking_id,
              officialTrackingId: shipment.official_tracking_id,
              error: err?.message || 'TrackingMore sync failed',
            });
          }
        }
      );
      if (res.stoppedForBudget) budgetExhausted = true;
    } else if (trackingMoreBatch.length > 0 && !hasBudget(6_000)) {
      budgetExhausted = true;
    }
    trackingMoreStats.remaining = Math.max(0, trackingMoreStats.eligible - trackingMoreStats.processed);

    const processed =
      delhiveryStats.processed +
      shadowfaxStats.processed +
      shadowfaxCancelledStats.recovered +
      shadowfaxCancelledStats.failed +
      trackingMoreStats.processed;
    const successful =
      delhiveryStats.succeeded +
      shadowfaxStats.succeeded +
      shadowfaxCancelledStats.recovered +
      trackingMoreStats.succeeded;
    const failed =
      delhiveryStats.failed +
      shadowfaxStats.failed +
      shadowfaxCancelledStats.failed +
      trackingMoreStats.failed;
    const remaining =
      delhiveryStats.remaining +
      shadowfaxStats.remaining +
      shadowfaxCancelledStats.remaining +
      trackingMoreStats.remaining;

    const totalEligible = delhiveryStats.eligible + shadowfaxStats.eligible + trackingMoreStats.eligible;
    const durationMs = Date.now() - startedAt;

    return NextResponse.json(
      {
        success: failed === 0 && pendingFail === 0,
        partial: remaining > 0 || pendingRemaining > 0 || budgetExhausted,
        stoppedReason: budgetExhausted
          ? 'wall_clock_budget'
          : remaining > 0 || pendingRemaining > 0
            ? 'batch_cap'
            : null,
        durationMs,
        total: totalEligible,
        activeShipments: eligibleShipments.length,
        processed,
        successful,
        failed,
        remaining,
        errors,
        pending: {
          queued: pendingEvents.length,
          matched: pendingMatched,
          processed: pendingAttempted,
          succeeded: pendingSuccess,
          failed: pendingFail,
          remaining: pendingRemaining,
          skippedOrphaned: orphanedPendingCount,
        },
        byMode: {
          delhivery_direct: delhiveryStats,
          shadowfax_direct: {
            ...shadowfaxStats,
            cancelledRecovery: shadowfaxCancelledStats,
          },
          trackingmore: {
            ...trackingMoreStats,
            totalActive: trackingMoreAllEligible.length,
            skippedRecentOrDisabled: Math.max(0, trackingMoreAllEligible.length - trackingMoreDue.length),
          },
        },
        pendingProcessed: pendingAttempted,
        pendingSuccess,
      },
      { status: 200 }
    );
  } catch (err: any) {
    console.error('[CRON] Critical error during batch synchronization:', err);
    return NextResponse.json(
      { success: false, message: 'Internal Server Error' },
      { status: 500 }
    );
  }
}
