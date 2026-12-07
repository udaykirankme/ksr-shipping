import { Suspense } from "react";
import TrackResult from "./TrackResult";
import { TrackingResultSkeleton } from "@/components/TrackingResultSkeleton";
import Link from "next/link";
import { Headset } from "lucide-react";
import type { Metadata } from "next";
import { absoluteUrl } from "@/lib/seo/site";
import { prisma } from "@/lib/db";
import { sanitizeHistoryForCustomer, sanitizeCustomerHistoryNote } from "@/lib/courier/identity";
import { normalizeOperationalStatus, resolveMilestoneFromHistory, resolveCustomerCurrentStatus, resolveCustomerEligibleUpdate } from "@/lib/courier/normalization";
import { isDelhiveryService } from '@/lib/courier/aggregation';

type TrackPageProps = {
  searchParams: Promise<{ id?: string }>;
};

export const dynamic = 'force-dynamic';
export const revalidate = 0;

async function getInitialTrackingData(id?: string) {
  if (!id?.trim()) return null;
  try {
    const shipment = await prisma.shipment.findUnique({
      where: {
        tracking_id: id.trim(),
      },
      select: {
        tracking_id: true,
        current_status: true,
        estimated_delivery: true,
        origin: true,
        destination: true,
        sender_name: true,
        receiver_name: true,
        sender_city: true,
        receiver_city: true,
        booked_date: true,
        medium: true,
        shipment_type: true,
        num_packages: true,
        service: true,
        service_through: true,
        courier: true,
        current_location: true,
        customer_update: true,
        history: {
          select: {
            status: true,
            location: true,
            note: true,
            occurred_at: true,
            updated_by: true,
          },
          orderBy: [
            { occurred_at: 'desc' },
            { created_at: 'desc' },
          ],
        },
      },
    });

    if (!shipment) return null;

    const isDelhivery = isDelhiveryService(shipment.service, shipment.service_through, shipment.courier);
    const isInternational = (shipment.shipment_type || '').trim().toLowerCase() === 'international';
    const cleanedHistoryWithPkg = sanitizeHistoryForCustomer(shipment.history, isDelhivery, isInternational);
    const cleanedCustomerUpdate = resolveCustomerEligibleUpdate(shipment.customer_update, cleanedHistoryWithPkg, isDelhivery, isInternational);
    let normalizedCurrentStatus = resolveCustomerCurrentStatus(shipment.current_status, cleanedHistoryWithPkg, cleanedCustomerUpdate, isDelhivery, isInternational);

    const resolvedStage = resolveMilestoneFromHistory(normalizedCurrentStatus, cleanedHistoryWithPkg, cleanedCustomerUpdate, isDelhivery, isInternational);
    if (resolvedStage === 0) {
      if (normalizedCurrentStatus === 'In Transit' || normalizedCurrentStatus === 'Vehicle Departed') {
        normalizedCurrentStatus = cleanedCustomerUpdate?.toLowerCase().includes('manifest')
          ? 'Manifest Uploaded'
          : 'Shipment Created';
      }
    }

    const isAir =
      (shipment.medium || '').toLowerCase() === 'air' ||
      (shipment.service_through || '').toLowerCase() === 'air' ||
      (shipment.service || '').toLowerCase().includes('air') ||
      (cleanedCustomerUpdate || '').toLowerCase().includes('through air') ||
      (cleanedCustomerUpdate || '').toLowerCase().includes('by air');

    const cleanedHistory = cleanedHistoryWithPkg.map((item) => {
      const { package_id: _omitPackageId, ...rest } = item as typeof item & { package_id?: unknown };
      return rest;
    });

    const {
      service: _omitService,
      service_through: _omitServiceThrough,
      courier: _omitCourier,
      medium: _omitMedium,
      shipment_type: _omitShipmentType,
      ...publicShipment
    } = shipment;

    return JSON.parse(JSON.stringify({
      ...publicShipment,
      current_status: normalizedCurrentStatus,
      customer_update: cleanedCustomerUpdate,
      history: cleanedHistory,
      isDelhivery,
      isInternational,
      isAir,
    }));
  } catch (err) {
    console.error("Server tracking fetch fallback:", err);
    return null;
  }
}

export async function generateMetadata({ searchParams }: TrackPageProps): Promise<Metadata> {
  const params = await searchParams;
  if (params?.id) {
    return {
      title: "Track Shipment",
      robots: {
        index: false,
        follow: false,
        nocache: true,
        googleBot: {
          index: false,
          follow: false,
          noimageindex: true,
        },
      },
      alternates: {
        canonical: absoluteUrl("/track"),
      },
    };
  }
  return {
    alternates: {
      canonical: absoluteUrl("/track"),
    },
  };
}

export default async function TrackPage({ searchParams }: TrackPageProps) {
  const params = await searchParams;
  const searchedId = params?.id ? params.id.trim() : null;
  const initialData = await getInitialTrackingData(searchedId || undefined);

  return (
    <div className="min-h-[90vh] bg-gray-50 pt-[74px] sm:pt-[82px] lg:pt-[92px] pb-24 relative overflow-hidden flex flex-col">
      {/* Premium Background */}
      <div className="absolute top-0 inset-x-0 h-96 bg-gradient-to-b from-orange-50 to-transparent pointer-events-none" />
      <div className="absolute top-0 inset-x-0 h-full bg-[url('/grid-pattern.svg')] opacity-[0.03] pointer-events-none bg-center" />

      <div className="w-full max-w-4xl lg:max-w-5xl xl:max-w-6xl 2xl:max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10 flex-grow flex flex-col transition-all duration-300">
        <div className="mb-20">
          <Suspense fallback={<TrackingResultSkeleton />}>







            <TrackResult initialData={initialData} searchedId={searchedId} />
          </Suspense>
        </div>

        {/* Contact Support CTA */}
        <div className="mt-auto bg-white p-8 md:p-10 rounded-2xl shadow-[0_4px_20px_rgba(0,0,0,0.03)] border border-gray-100 text-center flex flex-col items-center max-w-2xl mx-auto transition-all hover:shadow-[0_10px_30px_-15px_rgba(249,115,22,0.2)] hover:border-orange-200">
           <div className="w-14 h-14 bg-orange-50 rounded-full flex items-center justify-center mb-5 text-orange-500 shadow-inner">
              <Headset className="w-7 h-7" />
           </div>
           <h3 className="text-2xl font-bold text-gray-900 mb-3 tracking-tight">Facing Issues with Tracking?</h3>
           <p className="text-gray-600 mb-8 leading-relaxed max-w-lg">
             If your tracking information hasn&apos;t updated or you need further assistance with your shipment, our support team is ready to help.
           </p>
           <Link href="/contact" className="inline-flex h-12 items-center justify-center px-8 bg-gradient-to-r from-orange-500 to-orange-600 text-white font-bold rounded-full transition-all duration-300 shadow-lg hover:shadow-[0_0_20px_rgba(249,115,22,0.4)] hover:-translate-y-1 hover:from-orange-600 hover:to-orange-700">
              Contact Support
           </Link>
        </div>
      </div>
    </div>
  );
}
