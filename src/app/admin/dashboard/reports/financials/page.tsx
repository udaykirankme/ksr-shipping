import { FinancialsClient } from "./financials-client";

export const metadata = {
  title: "Financials | Reports & Analytics | KSR Shipping Services Admin",
};

export default function FinancialsPage() {
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      <FinancialsClient />
    </div>
  );
}
