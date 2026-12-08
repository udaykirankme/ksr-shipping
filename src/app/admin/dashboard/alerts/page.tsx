import { loadAdminAlertsOverview } from "@/lib/admin-alerts-server";
import { AlertsClient } from "./alerts-client";

export const metadata = {
  title: "Alerts | KSR Shipping Services Admin",
};

export const dynamic = "force-dynamic";

export default async function AdminAlertsPage() {
  let initialData = null;
  try {
    initialData = await loadAdminAlertsOverview();
  } catch (err) {
    console.error("Failed to load initial admin alerts:", err);
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      <AlertsClient initialData={initialData} />
    </div>
  );
}
