import React from "react";
import { ReportsSubNav } from "@/components/reports/ReportsSubNav";

export default function ReportsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="px-4 sm:px-6 lg:px-8 pt-4 sm:pt-6 max-w-7xl mx-auto">
        <ReportsSubNav />
      </div>
      {children}
    </div>
  );
}
