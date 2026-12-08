import { CustomersClient } from "./customers-client";

export const metadata = {
  title: "Customers | Reports & Analytics | KSR Shipping Services Admin",
};

export default function CustomersReportPage() {
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      <CustomersClient />
    </div>
  );
}
