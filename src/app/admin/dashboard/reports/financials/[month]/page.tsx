import { formatYearMonthMeta, isValidYearMonth } from "@/lib/financial-reports";
import { MonthDetailClient } from "./month-detail-client";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ month: string }>;
}) {
  const { month } = await params;
  const titleLabel = isValidYearMonth(month)
    ? formatYearMonthMeta(month).label
    : "Financial Month";
  return {
    title: `${titleLabel} | Financials | KSR Shipping Services Admin`,
  };
}

export default async function FinancialMonthDetailPage({
  params,
}: {
  params: Promise<{ month: string }>;
}) {
  const { month } = await params;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      <MonthDetailClient month={month} />
    </div>
  );
}
