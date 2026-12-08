import { ExportsClient } from "./exports-client";

export const metadata = {
  title: "Exports & Data Quality | Reports & Analytics | KSR Shipping Services Admin",
};

export default function ExportsPage() {
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      <ExportsClient />
    </div>
  );
}
