import { CustomerDetailClient } from "./customer-detail-client";

export const metadata = {
  title: "Customer Profile | Reports & Analytics | KSR Shipping Services Admin",
};

export default async function CustomerDetailPage({
  params,
}: {
  params: Promise<{ customerId: string }>;
}) {
  const { customerId } = await params;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      <CustomerDetailClient customerId={customerId} />
    </div>
  );
}
