import { DocumentsClient } from "./documents-client";

export const metadata = {
  title: "Documents | KSR Shipping Services Admin",
};

export default function DocumentsPage() {
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-[1600px] mx-auto">
      <DocumentsClient />
    </div>
  );
}
