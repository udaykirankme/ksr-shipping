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
import { reportsService } from "@/lib/reports-service";
import { CarriersDestinationsReportData } from "@/lib/financial-reports";
import { formatKgs } from "@/components/reports/CustomerShared";
import { exportCarriersReportExcel } from "@/lib/excel-export";

const EXTENDED_DATE_OPTIONS = [
  ...DATE_FILTER_OPTIONS,
  { value: "last-12-months", label: "Last 12 Months" },
];

export function CarriersClient() {
  const [dateFilter, setDateFilter] = useState("all-time");
  const [selectedYear, setSelectedYear] = useState("all");
  const [data, setData] = useState<CarriersDestinationsReportData | null>(null);
  const [loading, setLoading] = useState(true);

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
    loadData();
  }, [loadData]);

  const yearOptions = useMemo(() => {
    const years = data?.availableYears || [];
    return [
      { value: "all", label: "All Years" },
      ...years.map((y) => ({ value: String(y), label: String(y) })),
    ];
  }, [data]);

  const summary = data?.summary;
  const carriers = data?.carriers || [];
  const shipmentTypeSplit = data?.shipmentTypeSplit || [];
  const countries = data?.countries || [];
  const cities = data?.cities || [];
  const routes = data?.routes || [];

  const hasFilters = dateFilter !== "all-time" || selectedYear !== "all";

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header & Filters */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Globe2 className="w-6 h-6 text-orange-500" />
            Carriers & Destinations
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Carrier profitability, Domestic vs. International mix, destination countries, and top shipping routes (IST)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
          <div className="w-40">
            <PremiumSelect
              compact
              value={dateFilter}
              onChange={setDateFilter}
              options={EXTENDED_DATE_OPTIONS}
            />
          </div>
          <div className="w-32">
            <PremiumSelect
              compact
              value={selectedYear}
              onChange={setSelectedYear}
              options={yearOptions}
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
            className="bg-white rounded-xl shrink-0"
          >
            <FileSpreadsheet className="w-4 h-4 mr-2 text-emerald-600" />
            Export Excel
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={loadData}
            disabled={loading}
            className="bg-white rounded-xl shrink-0"
          >
            <RefreshCw className={`w-4 h-4 mr-2 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setDateFilter("all-time");
                setSelectedYear("all");
              }}
              className="text-xs font-semibold text-orange-600 hover:text-orange-700 underline underline-offset-2 cursor-pointer ml-1"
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
