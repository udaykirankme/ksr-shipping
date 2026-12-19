"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  FileSpreadsheet,
  Globe2,
  MapPin,
  Package,
  Plane,
  RefreshCw,
  Route,
  Scale,
  TrendingUp,
  Truck,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PremiumSelect } from "@/components/ui/PremiumSelect";
import { DATE_FILTER_OPTIONS } from "@/components/dashboard/date-filter";
import { formatCurrency } from "@/lib/format";
import { toBusinessDateInput } from "@/lib/datetime";
import { reportsService } from "@/lib/reports-service";
import {
  CarriersDestinationsReportData,
  formatIndianFyLabel,
  formatServiceThroughDisplayName,
  getIndianFyStartYear,
} from "@/lib/financial-reports";
import { formatKgs } from "@/components/reports/CustomerShared";
import { exportCarriersReportExcel } from "@/lib/excel-export";

const EXTENDED_DATE_OPTIONS = [
  ...DATE_FILTER_OPTIONS,
  { value: "this-fy", label: "This Financial Year" },
  { value: "last-fy", label: "Last Financial Year" },
  { value: "last-12-months", label: "Last 12 Months" },
];

function getCurrentIndianFyYear(): string {
  const todayIst = toBusinessDateInput(new Date());
  const y = Number(todayIst.slice(0, 4));
  const m = Number(todayIst.slice(5, 7));
  return String(getIndianFyStartYear(y, m));
}

export function CarriersClient() {
  const defaultFyYear = useMemo(() => getCurrentIndianFyYear(), []);
  const [dateFilter, setDateFilter] = useState("all-time");
  const [selectedYear, setSelectedYear] = useState<string>(() => getCurrentIndianFyYear());
  const [data, setData] = useState<CarriersDestinationsReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedVendor, setSelectedVendor] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await reportsService.getCarriersReport({
        dateFilter,
        year: selectedYear,
      });
      setData(res);
    } catch (err: unknown) {
      toast.error(
        err instanceof Error
          ? err.message
          : "Failed to load carriers & destinations report."
      );
    } finally {
      setLoading(false);
    }
  }, [dateFilter, selectedYear]);

  useEffect(() => {
    setSelectedVendor(null);
    loadData();
  }, [loadData]);

  const yearOptions = useMemo(() => {
    const years =
      data?.availableYears && data.availableYears.length > 0
        ? data.availableYears
        : [Number(defaultFyYear)];
    return [
      { value: "all", label: "All Financial Years" },
      ...years.map((y) => ({
        value: String(y),
        label: formatIndianFyLabel(y),
      })),
    ];
  }, [data, defaultFyYear]);

  const summary = data?.summary;
  const carriers = data?.carriers || [];
  const byServiceThrough = data?.byServiceThrough || [];
  const shipmentTypeSplit = data?.shipmentTypeSplit || [];
  const countries = data?.countries || [];
  const cities = data?.cities || [];
  const routes = data?.routes || [];

  const hasFilters = dateFilter !== "all-time" || selectedYear !== defaultFyYear;

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header & Filters */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Globe2 className="w-6 h-6 text-orange-500 shrink-0" />
            <span>Carriers & Destinations</span>
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Carrier profitability, Domestic vs. International mix, destination countries, and top shipping routes (IST)
          </p>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap lg:flex-nowrap items-center gap-2 w-full lg:w-auto lg:justify-end shrink-0">
          <div className="w-full sm:w-40 shrink-0">
            <PremiumSelect
              compact
              value={dateFilter}
              onChange={setDateFilter}
              options={EXTENDED_DATE_OPTIONS}
              buttonClassName="h-9 sm:h-10 bg-white text-xs sm:text-sm whitespace-nowrap"
            />
          </div>
          <div className="w-full sm:w-44 shrink-0">
            <PremiumSelect
              compact
              value={selectedYear}
              onChange={setSelectedYear}
              options={yearOptions}
              buttonClassName="h-9 sm:h-10 bg-white text-xs sm:text-sm whitespace-nowrap"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={loading || !data}
            onClick={() => {
              if (!data) return;
              exportCarriersReportExcel(data);
              toast.success("Carriers & Destinations exported to Excel.");
            }}
            className="h-9 sm:h-10 px-3 sm:px-3.5 bg-white rounded-xl text-xs sm:text-sm whitespace-nowrap shrink-0 w-full sm:w-auto justify-center"
          >
            <FileSpreadsheet className="w-4 h-4 mr-1.5 text-emerald-600 shrink-0" />
            <span>Export Excel</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={loadData}
            disabled={loading}
            className="h-9 sm:h-10 px-3 sm:px-3.5 bg-white rounded-xl text-xs sm:text-sm whitespace-nowrap shrink-0 w-full sm:w-auto justify-center"
          >
            <RefreshCw className={`w-4 h-4 mr-1.5 shrink-0 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </Button>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setDateFilter("all-time");
                setSelectedYear(defaultFyYear);
              }}
              className="col-span-2 sm:col-span-1 justify-self-start h-8 sm:h-10 px-2 text-xs font-semibold text-orange-600 hover:text-orange-700 underline underline-offset-2 cursor-pointer whitespace-nowrap shrink-0"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Top 4 Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-gray-500">
              Active Carriers
            </p>
            <p className="text-2xl font-bold text-gray-900 mt-1 tabular-nums">
              {loading && !data ? "—" : summary?.carrierCount ?? 0}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              {summary?.shipments ?? 0} total shipments
            </p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
            <Package className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-gray-500">
              Total KGS
            </p>
            <p className="text-2xl font-bold text-gray-900 mt-1 tabular-nums">
              {loading && !data ? "—" : formatKgs(summary?.totalKgs ?? 0)}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              Avg {formatKgs(summary?.avgKgsPerShipment ?? 0)} / shipment
            </p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-orange-50 text-orange-600 flex items-center justify-center shrink-0">
            <Scale className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-gray-500">
              Countries Served
            </p>
            <p className="text-2xl font-bold text-gray-900 mt-1 tabular-nums">
              {loading && !data ? "—" : summary?.countryCount ?? 0}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              {summary?.routeCount ?? 0} distinct routes
            </p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-purple-50 text-purple-600 flex items-center justify-center shrink-0">
            <Globe2 className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-gray-500">
              Net Profit & Margin
            </p>
            <p
              className={`text-2xl font-bold mt-1 tabular-nums ${
                (summary?.profit ?? 0) < 0 ? "text-red-600" : "text-emerald-700"
              }`}
            >
              {loading && !data ? "—" : formatCurrency(summary?.profit ?? 0)}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              {summary?.marginPct ?? 0}% margin ·{" "}
              {summary?.profitPerKg !== null && summary?.profitPerKg !== undefined
                ? `${formatCurrency(summary.profitPerKg)}/kg`
                : "—"}
            </p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <TrendingUp className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Domestic vs International Split */}
      <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-gray-900">
              Domestic vs. International Split
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Shipment count, KGS volume, revenue, profit, and unit economics by shipment type
            </p>
          </div>
        </div>

        {loading && !data ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 animate-pulse">
            <div className="h-32 rounded-2xl bg-gray-50" />
            <div className="h-32 rounded-2xl bg-gray-50" />
          </div>
        ) : shipmentTypeSplit.length === 0 ? (
          <p className="text-sm text-gray-400 py-4">
            No shipments found for the selected filter.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {shipmentTypeSplit.map((row) => {
              const isIntl = row.shipmentType.toLowerCase() === "international";
              const Icon = isIntl ? Plane : Truck;
              return (
                <div
                  key={row.shipmentType}
                  className="rounded-2xl border border-gray-100 bg-gray-50/70 p-5 space-y-3"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                          isIntl
                            ? "bg-orange-100 text-orange-600"
                            : "bg-blue-100 text-blue-600"
                        }`}
                      >
                        <Icon className="w-5 h-5" />
                      </div>
                      <div>
                        <h3 className="text-base font-bold text-gray-900">
                          {row.shipmentType}
                        </h3>
                        <p className="text-xs text-gray-500">
                          {row.shipments} shipments ({row.shipmentSharePct}%) ·{" "}
                          {formatKgs(row.totalKgs)} ({row.kgsSharePct}% of KGS)
                        </p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p
                        className={`text-lg font-bold tabular-nums ${
                          row.profit < 0 ? "text-red-600" : "text-emerald-700"
                        }`}
                      >
                        {formatCurrency(row.profit)}
                      </p>
                      <p className="text-xs text-gray-500">
                        Margin {row.marginPct}%
                      </p>
                    </div>
                  </div>

                  <div className="h-2 rounded-full bg-white border border-gray-100 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        isIntl ? "bg-orange-500" : "bg-blue-500"
                      }`}
                      style={{
                        width: `${Math.max(4, Math.min(100, row.revenueSharePct))}%`,
                      }}
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-1 text-xs">
                    <div>
                      <span className="text-gray-400 block">Revenue</span>
                      <strong className="text-gray-900 tabular-nums">
                        {formatCurrency(row.revenue)}
                      </strong>
                    </div>
                    <div>
                      <span className="text-gray-400 block">Avg KGS</span>
                      <strong className="text-gray-900 tabular-nums">
                        {formatKgs(row.avgKgsPerShipment)}
                      </strong>
                    </div>
                    <div className="text-right">
                      <span className="text-gray-400 block">Profit / kg</span>
                      <strong className="text-gray-900 tabular-nums">
                        {row.profitPerKg !== null
                          ? `${formatCurrency(row.profitPerKg)}/kg`
                          : "—"}
                      </strong>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Carrier / Partner Performance Table */}
      <div className="bg-white rounded-3xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="px-6 py-5 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-gray-900">
              Carrier / Partner Performance
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Profitability, margin %, KGS volume, profit per kg, and average parcel weight by carrier/service
            </p>
          </div>
          <span className="text-xs font-semibold text-gray-600 bg-gray-100 px-3 py-1 rounded-full">
            {carriers.length} carriers
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[900px]">
            <thead className="bg-gray-50/90 border-b border-gray-100">
              <tr className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
                <th className="py-3.5 px-5">Carrier / Service</th>
                <th className="py-3.5 px-4 text-right">Shipments</th>
                <th className="py-3.5 px-4 text-right">Total KGS</th>
                <th className="py-3.5 px-4 text-right">Avg KGS</th>
                <th className="py-3.5 px-4 text-right">Revenue</th>
                <th className="py-3.5 px-4 text-right">Cost</th>
                <th className="py-3.5 px-4 text-right">Profit</th>
                <th className="py-3.5 px-4 text-right">Margin %</th>
                <th className="py-3.5 px-4 text-right">Profit / kg</th>
                <th className="py-3.5 px-5 text-right">Rev Share</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-sm">
              {loading && !data ? (
                [...Array(4)].map((_, i) => (
                  <tr key={i} className="animate-pulse">
                    <td colSpan={10} className="py-4 px-5">
                      <div className="h-4 bg-gray-100 rounded w-full" />
                    </td>
                  </tr>
                ))
              ) : carriers.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 px-6 text-center text-gray-400">
                    No carrier records found for the selected filter.
                  </td>
                </tr>
              ) : (
                carriers.map((c) => (
                  <tr key={c.service} className="hover:bg-orange-50/35 transition-colors">
                    <td className="py-3.5 px-5 font-bold text-gray-900">
                      {c.service}
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums text-gray-800 font-medium">
                      {c.shipments}
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums text-gray-700">
                      {formatKgs(c.totalKgs)}
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums text-gray-600">
                      {formatKgs(c.avgKgsPerShipment)}
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums font-medium text-gray-900">
                      {formatCurrency(c.revenue)}
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums text-gray-600">
                      {formatCurrency(c.cost)}
                    </td>
                    <td
                      className={`py-3.5 px-4 text-right tabular-nums font-semibold ${
                        c.profit < 0 ? "text-red-600" : "text-emerald-600"
                      }`}
                    >
                      {formatCurrency(c.profit)}
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums font-semibold text-gray-800">
                      {c.marginPct}%
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums text-gray-700">
                      {c.profitPerKg !== null
                        ? `${formatCurrency(c.profitPerKg)}/kg`
                        : "—"}
                    </td>
                    <td className="py-3.5 px-5 text-right tabular-nums text-xs font-semibold text-orange-600">
                      {c.revenueSharePct}%
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* By Service Through (Vendor) Performance */}
      <div className="bg-white rounded-3xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="px-5 sm:px-6 py-5 border-b border-gray-100 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-gray-900">
              By Service Through
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Vendor-wise shipments, KGS volume, profit, margin %, and revenue share matching active period &amp; year filters
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {selectedVendor && (
              <button
                type="button"
                onClick={() => setSelectedVendor(null)}
                className="text-xs font-semibold text-orange-600 hover:text-orange-700 underline underline-offset-2 cursor-pointer whitespace-nowrap"
              >
                Clear ({selectedVendor})
              </button>
            )}
            <span className="text-xs font-semibold text-orange-700 bg-orange-50 border border-orange-200/70 px-3 py-1 rounded-full whitespace-nowrap">
              {byServiceThrough.length}{" "}
              {byServiceThrough.length === 1 ? "vendor" : "vendors"}
            </span>
          </div>
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[920px]">
            <thead className="bg-gray-50/90 border-b border-gray-100">
              <tr className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
                <th className="py-3.5 px-5">Vendor</th>
                <th className="py-3.5 px-4 text-right">Shipments</th>
                <th className="py-3.5 px-4 text-right">Total KGS</th>
                <th className="py-3.5 px-4 text-right">Avg KGS</th>
                <th className="py-3.5 px-4 text-right">Revenue</th>
                <th className="py-3.5 px-4 text-right">Cost</th>
                <th className="py-3.5 px-4 text-right">Profit</th>
                <th className="py-3.5 px-4 text-right">Margin %</th>
                <th className="py-3.5 px-4 text-right">Profit / kg</th>
                <th className="py-3.5 px-5 text-right">Rev Share</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-sm">
              {loading && !data ? (
                [...Array(4)].map((_, i) => (
                  <tr key={i} className="animate-pulse">
                    <td colSpan={10} className="py-4 px-5">
                      <div className="h-4 bg-gray-100 rounded w-full" />
                    </td>
                  </tr>
                ))
              ) : byServiceThrough.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 px-6 text-center text-gray-400">
                    No service through vendor records found for the selected filter.
                  </td>
                </tr>
              ) : (
                byServiceThrough.map((row) => {
                  const displayVendor = formatServiceThroughDisplayName(row.vendor);
                  const isSelected = selectedVendor === displayVendor;
                  return (
                    <tr
                      key={row.vendor}
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      onClick={() =>
                        setSelectedVendor((prev) =>
                          prev === displayVendor ? null : displayVendor
                        )
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSelectedVendor((prev) =>
                            prev === displayVendor ? null : displayVendor
                          );
                        }
                      }}
                      className={`cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500/70 ${
                        isSelected ? "bg-orange-50/85" : "hover:bg-orange-50/35"
                      }`}
                    >
                      <td className="py-3.5 px-5 font-bold text-gray-900">
                        <span
                          className={`inline-flex items-center gap-1.5 ${
                            displayVendor === "Unspecified"
                              ? "text-gray-500 italic font-semibold"
                              : isSelected
                              ? "text-orange-700"
                              : ""
                          }`}
                        >
                          {displayVendor}
                          {isSelected && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-orange-500 text-white">
                              Selected
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right tabular-nums text-gray-800 font-medium">
                        {row.shipments}
                      </td>
                      <td className="py-3.5 px-4 text-right tabular-nums text-gray-700">
                        {formatKgs(row.totalKgs)}
                      </td>
                      <td className="py-3.5 px-4 text-right tabular-nums text-gray-600">
                        {formatKgs(row.avgKgs)}
                      </td>
                      <td className="py-3.5 px-4 text-right tabular-nums font-medium text-gray-900">
                        {formatCurrency(row.revenue)}
                      </td>
                      <td className="py-3.5 px-4 text-right tabular-nums text-gray-600">
                        {formatCurrency(row.cost)}
                      </td>
                      <td
                        className={`py-3.5 px-4 text-right tabular-nums font-semibold ${
                          row.profit < 0 ? "text-red-600" : "text-emerald-600"
                        }`}
                      >
                        {formatCurrency(row.profit)}
                      </td>
                      <td className="py-3.5 px-4 text-right tabular-nums font-semibold text-gray-800">
                        {row.marginPct}%
                      </td>
                      <td className="py-3.5 px-4 text-right tabular-nums text-gray-700">
                        {row.profitPerKg !== null
                          ? `${formatCurrency(row.profitPerKg)}/kg`
                          : "—"}
                      </td>
                      <td className="py-3.5 px-5 text-right tabular-nums text-xs font-semibold text-orange-600">
                        {row.revSharePct}%
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Stacked Cards */}
        <div className="md:hidden p-4 space-y-3">
          {loading && !data ? (
            [...Array(3)].map((_, i) => (
              <div key={i} className="h-28 rounded-2xl bg-gray-50 animate-pulse" />
            ))
          ) : byServiceThrough.length === 0 ? (
            <p className="text-sm text-gray-400 py-4 text-center">
              No service through vendor records found for the selected filter.
            </p>
          ) : (
            byServiceThrough.map((row) => {
              const displayVendor = formatServiceThroughDisplayName(row.vendor);
              const isSelected = selectedVendor === displayVendor;
              return (
                <button
                  key={row.vendor}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() =>
                    setSelectedVendor((prev) =>
                      prev === displayVendor ? null : displayVendor
                    )
                  }
                  className={`w-full text-left rounded-2xl border p-3.5 space-y-2.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500/70 ${
                    isSelected
                      ? "border-orange-400 bg-orange-50/75 ring-1 ring-orange-400/50"
                      : "border-orange-100/80 bg-orange-50/20 hover:bg-orange-50/45"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div
                        className={`text-sm font-bold break-words flex flex-wrap items-center gap-1.5 ${
                          displayVendor === "Unspecified"
                            ? "text-gray-500 italic"
                            : isSelected
                            ? "text-orange-700"
                            : "text-gray-900"
                        }`}
                      >
                        <span>{displayVendor}</span>
                        {isSelected && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-orange-500 text-white">
                            Selected
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-gray-500 mt-0.5 tabular-nums">
                        {row.shipments}{" "}
                        {row.shipments === 1 ? "shipment" : "shipments"} ·{" "}
                        {formatKgs(row.totalKgs)} · Avg {formatKgs(row.avgKgs)}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div
                        className={`text-sm font-bold tabular-nums ${
                          row.profit < 0 ? "text-red-600" : "text-emerald-600"
                        }`}
                      >
                        {formatCurrency(row.profit)}
                      </div>
                      <div className="text-[11px] font-medium text-gray-500 tabular-nums">
                        {row.marginPct}% margin
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-orange-100/70 text-xs">
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                        Revenue
                      </div>
                      <div className="font-semibold text-gray-900 tabular-nums mt-0.5">
                        {formatCurrency(row.revenue)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                        Cost
                      </div>
                      <div className="font-medium text-gray-700 tabular-nums mt-0.5">
                        {formatCurrency(row.cost)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                        Profit / kg
                      </div>
                      <div className="font-semibold text-gray-800 tabular-nums mt-0.5">
                        {row.profitPerKg !== null
                          ? `${formatCurrency(row.profitPerKg)}/kg`
                          : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                        Rev Share
                      </div>
                      <div className="font-semibold text-orange-600 tabular-nums mt-0.5">
                        {row.revSharePct}%
                      </div>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Destination Countries Table */}
      <div className="bg-white rounded-3xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="px-6 py-5 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-gray-900">
              Destination Countries
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Ranked by shipment count and total weight (parsed from receiver city & shipment type)
            </p>
          </div>
          <span className="text-xs font-semibold text-gray-600 bg-gray-100 px-3 py-1 rounded-full">
            {countries.length} countries
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[820px]">
            <thead className="bg-gray-50/90 border-b border-gray-100">
              <tr className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
                <th className="py-3.5 px-5">Country</th>
                <th className="py-3.5 px-4 text-right">Shipments</th>
                <th className="py-3.5 px-4 text-right">Share</th>
                <th className="py-3.5 px-4 text-right">Total KGS</th>
                <th className="py-3.5 px-4 text-right">Avg KGS</th>
                <th className="py-3.5 px-4 text-right">Revenue</th>
                <th className="py-3.5 px-4 text-right">Profit</th>
                <th className="py-3.5 px-5 text-right">Profit / kg</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-sm">
              {countries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 px-6 text-center text-gray-400">
                    No destination data available.
                  </td>
                </tr>
              ) : (
                countries.map((c) => (
                  <tr key={c.country} className="hover:bg-orange-50/35 transition-colors">
                    <td className="py-3.5 px-5 font-bold text-gray-900">
                      {c.country}
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums font-medium text-gray-800">
                      {c.shipments}
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums text-xs font-semibold text-orange-600">
                      {c.sharePct}%
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums text-gray-700">
                      {formatKgs(c.totalKgs)}
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums text-gray-600">
                      {formatKgs(c.avgKgsPerShipment)}
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums font-medium text-gray-900">
                      {formatCurrency(c.revenue)}
                    </td>
                    <td
                      className={`py-3.5 px-4 text-right tabular-nums font-semibold ${
                        c.profit < 0 ? "text-red-600" : "text-emerald-600"
                      }`}
                    >
                      {formatCurrency(c.profit)}
                    </td>
                    <td className="py-3.5 px-5 text-right tabular-nums text-gray-700">
                      {c.profitPerKg !== null
                        ? `${formatCurrency(c.profitPerKg)}/kg`
                        : "—"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Top Cities & Top Origin-to-Destination Routes */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Top Destination Cities */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <MapPin className="w-5 h-5 text-orange-500" />
              Top Destination Cities
            </h2>
            <span className="text-xs text-gray-500">
              Showing top {Math.min(cities.length, 15)} of {cities.length}
            </span>
          </div>

          {cities.length === 0 ? (
            <p className="text-sm text-gray-400 py-6">No destination cities recorded.</p>
          ) : (
            <div className="divide-y divide-gray-100 max-h-96 overflow-y-auto pr-1">
              {cities.slice(0, 15).map((city, idx) => (
                <div
                  key={`${city.city}-${city.country}-${idx}`}
                  className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-900 truncate">
                      {city.city}
                    </p>
                    <p className="text-gray-500">
                      {city.country} · {city.shipments}{" "}
                      {city.shipments === 1 ? "shipment" : "shipments"} ·{" "}
                      {formatKgs(city.totalKgs)}
                    </p>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <p
                      className={`text-sm font-bold ${
                        city.profit < 0 ? "text-red-600" : "text-emerald-600"
                      }`}
                    >
                      {formatCurrency(city.profit)}
                    </p>
                    <p className="text-[11px] text-gray-400">
                      Rev: {formatCurrency(city.revenue)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Top Origin -> Destination Routes */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <Route className="w-5 h-5 text-orange-500" />
              Top Routes (Origin → Destination)
            </h2>
            <span className="text-xs text-gray-500">
              Showing top {Math.min(routes.length, 15)} of {routes.length}
            </span>
          </div>

          {routes.length === 0 ? (
            <p className="text-sm text-gray-400 py-6">No route records found.</p>
          ) : (
            <div className="divide-y divide-gray-100 max-h-96 overflow-y-auto pr-1">
              {routes.slice(0, 15).map((r, idx) => (
                <div
                  key={`${r.route}-${r.country}-${idx}`}
                  className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-900 truncate">
                      {r.origin}{" "}
                      <span className="text-orange-500 font-bold mx-1">→</span>{" "}
                      {r.destination}
                    </p>
                    <p className="text-gray-500">
                      {r.country} · {r.shipments}{" "}
                      {r.shipments === 1 ? "shipment" : "shipments"} ·{" "}
                      {formatKgs(r.totalKgs)}
                      {r.profitPerKg !== null &&
                        ` · ${formatCurrency(r.profitPerKg)}/kg`}
                    </p>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <p
                      className={`text-sm font-bold ${
                        r.profit < 0 ? "text-red-600" : "text-emerald-600"
                      }`}
                    >
                      {formatCurrency(r.profit)}
                    </p>
                    <p className="text-[11px] text-gray-400">
                      Rev: {formatCurrency(r.revenue)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
