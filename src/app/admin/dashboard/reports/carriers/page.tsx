import { CarriersClient } from "./carriers-client";

export const metadata = {
  title: "Carriers & Destinations | Reports & Analytics | KSR Shipping Services Admin",
};

export default function CarriersReportPage() {
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      <CarriersClient />
    </div>
  );
}
