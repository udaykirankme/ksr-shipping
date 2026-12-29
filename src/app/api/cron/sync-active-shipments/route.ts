import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { syncTracking } from '@/lib/courier/sync';
import { getTrackingMode } from '@/lib/courier/registry';
import { isCancelledOrReturnedStatus } from '@/lib/courier/normalization';
import { bulkTrackShadowfax } from '@/lib/courier/providers/shadowfax';
import { syncShipmentWithTrackingMore } from '@/server/services/trackingmore-sync';

const TRACKINGMORE_RECONCILE_MIN_AGE_MS = 60 * 60 * 1000; // 1 hour backup reconcile interval
const TRACKINGMORE_THROTTLE_MS = 150;
const TRACKINGMORE_BATCH_LIMIT = 40;

// Next.js config for Vercel Cron
// Optionally you can set maxDuration if this is a long-running job.
export const maxDuration = 60; // 1 minute max duration
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  // Authentication: Vercel sends the CRON_SECRET in the Authorization header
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

  console.log('[CRON] Starting batch synchronization for active shipments...');

  try {
    // 0. Process Pending Webhook Events (Retry Mechanism)
    console.log('[CRON] Checking for unprocessed Pending Webhook Events...');
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60000);
    const pendingEvents = await prisma.pendingWebhookEvent.findMany({
      where: { created_at: { lt: fiveMinutesAgo } },
      orderBy: { created_at: 'asc' }
    });

    let pendingSuccess = 0;
    let pendingFail = 0;

    if (pendingEvents.length > 0) {
      const { extractWebhookFieldsFromPending, processWebhookEventCore } = await import('@/server/routes/webhooks');
      for (const pending of pendingEvents) {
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

            // Delete if successful or duplicate (HTTP 2xx). Unknown shipment returns 404, so it stays.
            if (result.status >= 200 && result.status < 300) {
              await prisma.pendingWebhookEvent.delete({ where: { id: pending.id } });
              pendingSuccess++;
            } else {
              pendingFail++;
            }
          } else {
            pendingFail++;
          }
        } catch (e) {
          console.error(`[CRON] Failed to process pending event ${pending.id}:`, e);
          pendingFail++;
        }
      }
    }

    console.log(`[CRON] Processed ${pendingEvents.length} pending events (${pendingSuccess} succeeded, ${pendingFail} skipped/failed).`);

    // 1. Find active/non-delivered shipments
    // Only looking for shipments that have an official tracking ID and service
    const activeShipments = await prisma.shipment.findMany({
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

    console.log(`[CRON] Found ${activeShipments.length} active shipments to synchronize.`);

    let successCount = 0;
    let failCount = 0;
    let trackingMorePolled = 0;
    const hasTrackingMoreKey = Boolean((process.env.TRACKINGMORE_API_KEY || '').trim());
    const hasShadowfaxToken = Boolean((process.env.SHADOWFAX_API_TOKEN || '').trim());
    const shadowfaxBatchShipments: typeof activeShipments = [];

    // 2. Process them in controlled batches
    // (Doing sequentially here to avoid rate-limiting the courier APIs prematurely)
    for (const shipment of activeShipments) {
      if (
        shipment.current_status?.trim().toLowerCase() === 'delivered' ||
        isCancelledOrReturnedStatus(shipment.current_status)
      ) {
        continue;
      }

      const mode = getTrackingMode(shipment.service);

      if (mode === 'delhivery_direct') {
        try {
          await syncTracking(shipment.id);
          successCount++;
        } catch (err: any) {
          console.error(`[CRON] Failed to sync shipment ${shipment.tracking_id}:`, err.message);
          failCount++;
          // 5. Continue processing other shipments if one fails.
        }
        continue;
      }

      if (mode === 'shadowfax_direct') {
        shadowfaxBatchShipments.push(shipment);
        continue;
      }

      if (mode === 'trackingmore') {
        if (!hasTrackingMoreKey) {
          continue;
        }
        if (trackingMorePolled >= TRACKINGMORE_BATCH_LIMIT) {
          continue;
        }
        const ageMs = Date.now() - shipment.updated_at.getTime();
        if (ageMs < TRACKINGMORE_RECONCILE_MIN_AGE_MS) {
          continue;
        }

        try {
          if (trackingMorePolled > 0) {
            await new Promise((resolve) => setTimeout(resolve, TRACKINGMORE_THROTTLE_MS));
          }
          await syncShipmentWithTrackingMore(shipment.id, { createIfMissing: true });
          trackingMorePolled++;
          successCount++;
        } catch (err: any) {
          console.error(`[CRON] Failed TrackingMore reconcile for ${shipment.tracking_id}:`, err.message);
          failCount++;
        }
      }
    }

    // 3. Daily Shadowfax bulk reconciliation (chunks of 50 AWBs), falling back to single sync if absent
    if (shadowfaxBatchShipments.length > 0 && hasShadowfaxToken) {
      let bulkMap = new Map<string, Awaited<ReturnType<typeof bulkTrackShadowfax>> extends Map<string, infer V> ? V : never>();
      try {
        bulkMap = await bulkTrackShadowfax(
          shadowfaxBatchShipments
            .map((s) => s.official_tracking_id || '')
            .filter(Boolean)
        );
      } catch (err: any) {
        console.error('[CRON] Shadowfax bulkTrack failed, falling back to single sync:', err?.message || err);
      }

      for (const shipment of shadowfaxBatchShipments) {
        const awbKey = (shipment.official_tracking_id || '').trim().toUpperCase();
        const prefetched = awbKey ? bulkMap.get(awbKey) : undefined;
        try {
          await syncTracking(
            shipment.id,
            prefetched ? { prefetchedTrackingData: prefetched } : undefined
          );
          successCount++;
        } catch (err: any) {
          console.error(`[CRON] Failed Shadowfax sync for ${shipment.tracking_id}:`, err?.message || err);
          failCount++;
        }
      }
    }

    const success = failCount === 0;

    return NextResponse.json(
      {
        success,
        total: activeShipments.length,
        successful: successCount,
        failed: failCount,
        pendingProcessed: pendingEvents.length,
        pendingSuccess: pendingSuccess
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
