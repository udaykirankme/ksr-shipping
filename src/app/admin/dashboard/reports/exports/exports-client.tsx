"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Download,
  FileSpreadsheet,
  FileText,
  Globe2,
  Loader2,
  Printer,
  RefreshCw,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PremiumSelect } from "@/components/ui/PremiumSelect";
import { DATE_FILTER_OPTIONS } from "@/components/dashboard/date-filter";
import { reportsService } from "@/lib/reports-service";
import {
  DataQualityDiagnosticsData,
  formatIndianFyLabel,
  ReportsOverviewData,
} from "@/lib/financial-reports";
import {
  CustomerListItem,
  fetchCustomerDetail,
  fetchCustomersList,
} from "@/components/reports/CustomerShared";
import {
  exportCarriersReportExcel,
  exportCustomersExcel,
  exportCustomerStatementExcel,
  exportFinancialMonthExcel,
} from "@/lib/excel-export";
import {
  buildCustomerStatementHtml,
  buildMonthEndSummaryHtml,
  printCustomerStatementPdf,
  printMonthEndSummaryPdf,
} from "@/components/reports/ReportPrintViews";
import { DataQualityPanel } from "@/components/reports/DataQualityPanel";

const TAG_OPTIONS = [
  { value: "all", label: "All Customer Tags" },
  { value: "New", label: "New" },
  { value: "Repeat", label: "Repeat" },
  { value: "Loyal", label: "Loyal" },
  { value: "Inactive", label: "Inactive" },
];

export function ExportsClient() {
  const [qualityData, setQualityData] = useState<DataQualityDiagnosticsData | null>(null);
  const [overviewData, setOverviewData] = useState<ReportsOverviewData | null>(null);
  const [fallbackMonths, setFallbackMonths] = useState<
    Array<{ month: string; label: string; shortLabel: string; shipments: number }>
  >([]);
  const [customerOptionsList, setCustomerOptionsList] = useState<CustomerListItem[]>([]);
  const [availableYears, setAvailableYears] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);

  const [customerTagFilter, setCustomerTagFilter] = useState("all");
  const [selectedMonth, setSelectedMonth] = useState("");
  const [carriersDateFilter, setCarriersDateFilter] = useState("all-time");
  const [carriersYear, setCarriersYear] = useState("all");
  const [selectedCustomerId, setSelectedCustomerId] = useState("");

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{ title: string; html: string } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [dq, ov, finOverview, custRes, carriersRes] = await Promise.all([
        reportsService.getDataQualityReport().catch(() => null),
        reportsService.getReportsOverview("this-month").catch(() => null),
        reportsService.getFinancialsOverview("all").catch(() => null),
        fetchCustomersList({ sortBy: "shipment_count", sortOrder: "desc" }).catch(() => null),
        reportsService.getCarriersReport({ dateFilter: "all-time", year: "all" }).catch(() => null),
      ]);

      setQualityData(dq ?? null);
      setOverviewData(ov ?? null);

      const custRows = Array.isArray(custRes?.data) ? custRes.data : [];
      setCustomerOptionsList(custRows);

      const years =
        carriersRes?.availableYears?.length
          ? carriersRes.availableYears
          : finOverview?.availableYears || [];
      setAvailableYears(years);

      const monthsList =
        dq?.availableMonths && dq.availableMonths.length > 0
          ? dq.availableMonths
          : (finOverview?.months || []).map((m) => ({
              month: m.month,
              label: m.label,
              shortLabel: m.shortLabel,
              shipments: m.shipments,
            }));
      setFallbackMonths(monthsList);

      if (monthsList.length > 0) {
        setSelectedMonth((prev) => prev || monthsList[0].month);
      }
      if (custRows.length > 0) {
        setSelectedCustomerId((prev) => prev || custRows[0].id);
      }
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Failed to load exports & data quality."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const monthSelectOptions = useMemo(() => {
    const months =
      qualityData?.availableMonths && qualityData.availableMonths.length > 0
        ? qualityData.availableMonths
        : fallbackMonths;
    return months.map((m) => ({
      value: m.month,
      label: `${m.label} (${m.shipments})`,
    }));
  }, [qualityData, fallbackMonths]);

  const yearSelectOptions = useMemo(
    () => [
      { value: "all", label: "All Financial Years" },
      ...availableYears.map((y) => ({
        value: String(y),
        label: formatIndianFyLabel(y),
      })),
    ],
    [availableYears]
  );

  const customerSelectOptions = useMemo(
    () =>
      customerOptionsList.map((c) => ({
        value: c.id,
        label: `${c.name} · ${c.mobile} (${c.lifetime_shipment_count})`,
      })),
    [customerOptionsList]
  );

  const handleExportCustomers = async () => {
    setBusyAction("excel-customers");
    try {
      const res = await fetchCustomersList({ tag: customerTagFilter });
      const rows = Array.isArray(res?.data) ? res.data : [];
      exportCustomersExcel(
        rows,
        customerTagFilter === "all"
          ? "ksr_customers_all"
          : `ksr_customers_${customerTagFilter.toLowerCase()}`
      );
      toast.success(`Exported ${rows.length} customer(s) to Excel.`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to export customers.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportMonthExcel = async () => {
    if (!selectedMonth) return;
    setBusyAction("excel-month");
    try {
      const detail = await reportsService.getFinancialMonthDetail(selectedMonth);
      exportFinancialMonthExcel(detail);
      toast.success(`Exported ${detail.label} workbook (.xls).`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to export month workbook.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportCarriersExcel = async () => {
    setBusyAction("excel-carriers");
    try {
      const report = await reportsService.getCarriersReport({
        dateFilter: carriersDateFilter,
        year: carriersYear,
      });
      exportCarriersReportExcel(report);
      toast.success("Exported Carriers & Destinations workbook (.xls).");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to export carriers workbook.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleMonthPdf = async (previewOnly = false) => {
    if (!selectedMonth) return;
    setBusyAction(previewOnly ? "preview-month" : "pdf-month");
    try {
      const detail = await reportsService.getFinancialMonthDetail(selectedMonth);
      if (previewOnly) {
        setPreviewDoc({
          title: `Month-End Summary — ${detail.label}`,
          html: buildMonthEndSummaryHtml(detail),
        });
      } else {
        printMonthEndSummaryPdf(detail);
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to prepare Month-End Summary.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCustomerStatement = async (mode: "pdf" | "preview" | "excel") => {
    if (!selectedCustomerId) return;
    setBusyAction(`statement-${mode}`);
    try {
      const profile = await fetchCustomerDetail(selectedCustomerId);
      if (mode === "excel") {
        exportCustomerStatementExcel(profile);
        toast.success(`Exported statement for ${profile.customer.name}.`);
      } else if (mode === "preview") {
        setPreviewDoc({
          title: `Customer Statement — ${profile.customer.name}`,
          html: buildCustomerStatementHtml(profile),
        });
      } else {
        printCustomerStatementPdf(profile);
      }
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Failed to generate customer statement."
      );
    } finally {
      setBusyAction(null);
    }
  };

  const yoyAlert = overviewData?.alerts?.find((a) => a.id === "yoy-profit-change");

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Download className="w-6 h-6 text-orange-500" />
            Exports, Statements &amp; Data Quality
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Download formatted Excel workbooks, generate printable Month-End &amp; Customer PDFs, and resolve data quality flags
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={loadAll}
          disabled={loading}
          className="bg-white rounded-xl shrink-0"
        >
          <RefreshCw className={`w-4 h-4 mr-2 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {/* YoY Profit Alert Strip (when available) */}
      {yoyAlert && (
        <div className="rounded-2xl border border-blue-200 bg-blue-50/75 px-4 py-3 text-xs sm:text-sm text-blue-900 flex items-center gap-2.5">
          <TrendingUp className="w-4 h-4 text-blue-600 shrink-0" />
          <span>
            <strong>{yoyAlert.title}:</strong> {yoyAlert.message}
          </span>
        </div>
      )}

      {/* Excel Exports Grid (3 Cards) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* 1. Customer Directory Excel */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs flex flex-col justify-between space-y-4">
          <div className="space-y-2">
            <div className="w-10 h-10 rounded-2xl bg-orange-50 text-orange-600 flex items-center justify-center">
              <Users className="w-5 h-5" />
            </div>
            <h2 className="text-base font-bold text-gray-900">Customer Directory Excel</h2>
            <p className="text-xs text-gray-500">
              Normalized mobiles, tags, lifetime shipments, total KGS, revenue (₹), profit (₹), and IST last shipment date.
            </p>
          </div>

          <div className="space-y-3">
            <PremiumSelect
              compact
              value={customerTagFilter}
              onChange={setCustomerTagFilter}
              options={TAG_OPTIONS}
            />
            <Button
              type="button"
              onClick={handleExportCustomers}
              disabled={busyAction !== null}
              className="w-full bg-orange-500 hover:bg-orange-600 text-white rounded-xl"
            >
              {busyAction === "excel-customers" ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-4 h-4 mr-2" />
              )}
              Download Customers Excel (.xls)
            </Button>
          </div>
        </div>

        {/* 2. Monthly Financial Shipments Excel */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs flex flex-col justify-between space-y-4">
          <div className="space-y-2">
            <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <h2 className="text-base font-bold text-gray-900">Monthly Financials Excel</h2>
            <p className="text-xs text-gray-500">
              Multi-sheet workbook containing Summary &amp; YoY, full IST Shipment Ledger, and Carrier breakdown.
            </p>
          </div>

          <div className="space-y-3">
            <PremiumSelect
              compact
              value={selectedMonth}
              onChange={setSelectedMonth}
              options={
                monthSelectOptions.length > 0
                  ? monthSelectOptions
                  : [{ value: "", label: "No months available" }]
              }
            />
            <Button
              type="button"
              onClick={handleExportMonthExcel}
              disabled={!selectedMonth || busyAction !== null}
              className="w-full bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl"
            >
              {busyAction === "excel-month" ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-4 h-4 mr-2" />
              )}
              Download Month Workbook (.xls)
            </Button>
          </div>
        </div>

        {/* 3. Carriers & Destinations Excel */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs flex flex-col justify-between space-y-4">
          <div className="space-y-2">
            <div className="w-10 h-10 rounded-2xl bg-purple-50 text-purple-600 flex items-center justify-center">
              <Globe2 className="w-5 h-5" />
            </div>
            <h2 className="text-base font-bold text-gray-900">Carriers &amp; Routes Excel</h2>
            <p className="text-xs text-gray-500">
              Multi-sheet workbook for Carrier profit/kg, Domestic vs. International split, Countries, and Top Routes.
            </p>
          </div>

          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <PremiumSelect
                compact
                value={carriersDateFilter}
                onChange={setCarriersDateFilter}
                options={DATE_FILTER_OPTIONS}
              />
              <PremiumSelect
                compact
                value={carriersYear}
                onChange={setCarriersYear}
                options={yearSelectOptions}
              />
            </div>
            <Button
              type="button"
              onClick={handleExportCarriersExcel}
              disabled={busyAction !== null}
              className="w-full bg-gray-900 hover:bg-gray-800 text-white rounded-xl"
            >
              {busyAction === "excel-carriers" ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-4 h-4 mr-2" />
              )}
              Download Carriers Excel (.xls)
            </Button>
          </div>
        </div>
      </div>

      {/* Printable PDF Summaries Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Month-End Summary PDF */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
                <FileText className="w-5 h-5 text-orange-500" />
                Month-End Summary PDF / Print View
              </h2>
              <p className="text-xs text-gray-500 mt-0.5">
                Executive A4 report with KPI cards, YoY comparison, carriers, top 5 customers, and full IST shipment ledger.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex-1 min-w-[200px]">
              <PremiumSelect
                compact
                value={selectedMonth}
                onChange={setSelectedMonth}
                options={
                  monthSelectOptions.length > 0
                    ? monthSelectOptions
                    : [{ value: "", label: "No months available" }]
                }
              />
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={!selectedMonth || busyAction !== null}
              onClick={() => handleMonthPdf(true)}
              className="rounded-xl bg-white"
            >
              Preview
            </Button>
            <Button
              type="button"
              disabled={!selectedMonth || busyAction !== null}
              onClick={() => handleMonthPdf(false)}
              className="rounded-xl bg-orange-500 hover:bg-orange-600 text-white"
            >
              <Printer className="w-4 h-4 mr-1.5" />
              Print / Save PDF
            </Button>
          </div>
        </div>

        {/* Single-Customer Statement PDF / Excel */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
          <div>
            <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <FileText className="w-5 h-5 text-emerald-600" />
              Single-Customer Statement PDF &amp; Excel
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Generate a clean printable statement or Excel ledger for any saved customer profile.
            </p>
          </div>

          <div className="space-y-2.5">
            <PremiumSelect
              compact
              value={selectedCustomerId}
              onChange={setSelectedCustomerId}
              options={
                customerSelectOptions.length > 0
                  ? customerSelectOptions
                  : [{ value: "", label: "No customers available" }]
              }
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={!selectedCustomerId || busyAction !== null}
                onClick={() => handleCustomerStatement("preview")}
                className="rounded-xl bg-white"
              >
                Preview Statement
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!selectedCustomerId || busyAction !== null}
                onClick={() => handleCustomerStatement("excel")}
                className="rounded-xl bg-white"
              >
                <FileSpreadsheet className="w-4 h-4 mr-1.5 text-emerald-600" />
                Excel (.xls)
              </Button>
              <Button
                type="button"
                disabled={!selectedCustomerId || busyAction !== null}
                onClick={() => handleCustomerStatement("pdf")}
                className="rounded-xl bg-orange-500 hover:bg-orange-600 text-white"
              >
                <Printer className="w-4 h-4 mr-1.5" />
                Print Statement PDF
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Live Print Preview Container */}
      {previewDoc && (
        <div className="bg-white rounded-3xl border border-orange-200 shadow-md overflow-hidden">
          <div className="px-6 py-4 bg-orange-50/70 border-b border-orange-100 flex items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-gray-900">{previewDoc.title}</h3>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  const frame = document.getElementById(
                    "ksr-print-preview-frame"
                  ) as HTMLIFrameElement | null;
                  frame?.contentWindow?.focus();
                  frame?.contentWindow?.print();
                }}
                className="rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs"
              >
                <Printer className="w-3.5 h-3.5 mr-1.5" />
                Print / Save PDF
              </Button>
              <button
                type="button"
                onClick={() => setPreviewDoc(null)}
                className="p-1.5 rounded-lg text-gray-500 hover:text-gray-800 hover:bg-white cursor-pointer"
                aria-label="Close preview"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <iframe
            id="ksr-print-preview-frame"
            title={previewDoc.title}
            srcDoc={previewDoc.html}
            className="w-full h-[540px] bg-white border-0"
          />
        </div>
      )}

      {/* Alerts, Insights & Data Quality Diagnostics */}
      <DataQualityPanel
        data={qualityData}
        loading={loading}
        onMerged={loadAll}
      />
    </div>
  );
}
