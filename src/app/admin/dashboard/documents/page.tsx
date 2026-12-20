import { prisma } from "@/lib/db";
import { extractCountryFromReceiverCity } from "@/lib/customer-identity";
import { DocumentsClient } from "./documents-client";

export const metadata = {
  title: "Documents | KSR Shipping Services Admin",
};

export const dynamic = "force-dynamic";

async function getInitialQuickCountries(): Promise<string[]> {
  try {
    const grouped = await prisma.shipment.groupBy({
      by: ["receiver_city", "shipment_type", "destination"],
      where: { is_active: true },
      _count: { _all: true },
    });

    const counts = new Map<string, number>();
    for (const row of grouped) {
      const country = extractCountryFromReceiverCity(
        row.receiver_city,
        row.shipment_type,
        row.destination
      )
        .trim()
        .toUpperCase();
      if (!country || country === "INTERNATIONAL") continue;
      counts.set(country, (counts.get(country) || 0) + row._count._all);
    }

    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([country]) => country);
  } catch {
    return [];
  }
}

export default async function DocumentsPage() {
  const initialQuickCountries = await getInitialQuickCountries();

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-[1600px] mx-auto">
      <DocumentsClient initialQuickCountries={initialQuickCountries} />
    </div>
  );
}
