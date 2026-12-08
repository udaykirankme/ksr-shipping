"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowUpDown,
  Edit3,
  FileSpreadsheet,
  PackageCheck,
  Percent,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PremiumSelect } from "@/components/ui/PremiumSelect";
import { useConfirm } from "@/components/ui/confirm-modal";
import { DATE_FILTER_OPTIONS } from "@/components/dashboard/date-filter";
import { formatCurrency, formatDate, formatDateToYYYYMMDD } from "@/lib/format";
import {
  CustomerEditModal,
  CustomerListItem,
  CustomerRecord,
  CustomerTagBadge,
  deleteCustomerRecord,
  fetchCustomersList,
  formatKgs,
} from "@/components/reports/CustomerShared";
import { exportCustomersExcel } from "@/lib/excel-export";

const TAG_FILTER_OPTIONS = [
  { value: "all", label: "All Tags" },
  { value: "New", label: "New" },
  { value: "Repeat", label: "Repeat" },
  { value: "Loyal", label: "Loyal" },
  { value: "Inactive", label: "Inactive" },
];

const SORT_OPTIONS = [
  { value: "last_shipment_date", label: "Sort: Most Recent" },
  { value: "total_profit", label: "Sort: Profit" },
  { value: "shipment_count", label: "Sort: Shipments" },
  { value: "total_kgs", label: "Sort: KGS" },
];

export function CustomersClient() {
  const router = useRouter();
  const confirm = useConfirm();

  const [customers, setCustomers] = useState<CustomerListItem[]>([]);
  const [baselineCustomers, setBaselineCustomers] = useState<CustomerListItem[]>([]);
  const [countries, setCountries] = useState<string[]>([]);
  const [carriers, setCarriers] = useState<string[]>([]);

  const [loading, setLoading] = useState(true);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [tagFilter, setTagFilter] = useState("all");
  const [dateFilter, setDateFilter] = useState("all-time");
  const [countryFilter, setCountryFilter] = useState("all");
  const [carrierFilter, setCarrierFilter] = useState("all");
  const [sortBy, setSortBy] = useState("last_shipment_date");
  const [sortOrder, setSortOrder] = useState<"desc" | "asc">("desc");

  const [editingCustomer, setEditingCustomer] = useState<CustomerRecord | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadBaseline = useCallback(async () => {
    try {
      const res = await fetchCustomersList({});
      if (res?.data) setBaselineCustomers(res.data);
      if (res?.filterOptions) {
        setCountries(res.filterOptions.countries || []);
        setCarriers(res.filterOptions.carriers || []);
      }
    } catch {
      // Non-fatal; table loader handles error toast
    }
  }, []);

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchCustomersList({
        search: debouncedSearch,
        tag: tagFilter,
        dateFilter,
        country: countryFilter,
        carrier: carrierFilter,
        sortBy,
        sortOrder,
      });

      const rows = Array.isArray(res?.data) ? res.data : [];
      setCustomers(rows);
      if (res?.filterOptions) {
        setCountries(res.filterOptions.countries || []);
        setCarriers(res.filterOptions.carriers || []);
      }
      if (
        !debouncedSearch &&
        tagFilter === "all" &&
        dateFilter === "all-time" &&
        countryFilter === "all" &&
        carrierFilter === "all"
      ) {
        setBaselineCustomers(rows);
      }
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Failed to load customers."
      );
    } finally {
      setLoading(false);
    }
  }, [
    debouncedSearch,
    tagFilter,
    dateFilter,
    countryFilter,
    carrierFilter,
    sortBy,
    sortOrder,
  ]);

  useEffect(() => {
    loadBaseline();
  }, [loadBaseline]);

  useEffect(() => {
    loadCustomers();
  }, [loadCustomers]);

  const kpis = useMemo(() => {
    const source = baselineCustomers.length > 0 ? baselineCustomers : customers;
    const total = source.length;
    const currentIstMonth = formatDateToYYYYMMDD(new Date()).slice(0, 7);

    let newThisMonth = 0;
    let repeatCount = 0;
    let repeatTierCount = 0;
    let loyalTierCount = 0;

    for (const c of source) {
      const cohortDate = c.first_shipment_date || c.created_at;
      if (cohortDate) {
        const istMonth = formatDateToYYYYMMDD(new Date(cohortDate)).slice(0, 7);
        if (istMonth === currentIstMonth) newThisMonth++;
      }
      const count = c.lifetime_shipment_count ?? c.shipment_count ?? 0;
      if (count >= 2) {
        repeatCount++;
      }
      if (c.tag === "Repeat") repeatTierCount++;
      if (c.tag === "Loyal") loyalTierCount++;
    }

    const repeatRate = total > 0 ? (repeatCount / total) * 100 : 0;
    return {
      total,
      newThisMonth,
      repeatCount,
      repeatRate: `${repeatRate.toFixed(1)}%`,
      repeatSublabel: `${repeatTierCount} Repeat · ${loyalTierCount} Loyal`,
    };
  }, [baselineCustomers, customers]);

  const hasActiveFilters =
    Boolean(debouncedSearch) ||
    tagFilter !== "all" ||
    dateFilter !== "all-time" ||
    countryFilter !== "all" ||
    carrierFilter !== "all";

  const resetFilters = () => {
    setSearchInput("");
    setDebouncedSearch("");
    setTagFilter("all");
    setDateFilter("all-time");
    setCountryFilter("all");
    setCarrierFilter("all");
    setSortBy("last_shipment_date");
    setSortOrder("desc");
  };

  const handleDeleteCustomer = async (
    e: React.MouseEvent,
    customer: CustomerListItem
  ) => {
    e.stopPropagation();
    const ok = await confirm({
      title: "Delete Customer Profile?",
      message: `Are you sure you want to delete "${customer.name}" (${customer.mobile})?\n\nTheir historical shipments (${customer.lifetime_shipment_count}) will NOT be deleted—only unlinked from this customer profile.`,
      confirmText: "Delete Customer",
      cancelText: "Cancel",
    });
    if (!ok) return;

    setDeletingId(customer.id);
    try {
      const res = await deleteCustomerRecord(customer.id);
      toast.success(
        `Customer deleted. ${res.unlinkedShipmentsCount} historical shipment(s) preserved.`
      );
      await Promise.all([loadBaseline(), loadCustomers()]);
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Failed to delete customer."
      );
    } finally {
      setDeletingId(null);
    }
  };

  const countryOptions = useMemo(
    () => [
      { value: "all", label: "All Countries" },
      ...countries.map((c) => ({ value: c, label: c })),
    ],
    [countries]
  );

  const carrierOptions = useMemo(
    () => [
      { value: "all", label: "All Carriers" },
      ...carriers.map((c) => ({ value: c, label: c.toUpperCase() })),
    ],
    [carriers]
  );

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Users className="w-6 h-6 text-orange-500" />
            Customer Intelligence
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Track repeat senders, lifetime KGS, revenue, profit, and shipment history across customers
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            disabled={loading || customers.length === 0}
            onClick={() => {
              exportCustomersExcel(customers, `ksr_customers_${tagFilter}`);
              toast.success(`Exported ${customers.length} customer(s) to Excel.`);
            }}
            className="bg-white rounded-xl"
          >
            <FileSpreadsheet className="w-4 h-4 mr-2 text-emerald-600" />
            Export Excel
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              loadBaseline();
              loadCustomers();
            }}
            disabled={loading}
            className="bg-white rounded-xl shrink-0"
          >
            <RefreshCw className={`w-4 h-4 mr-2 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {/* 4 Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-gray-500">
              Total Customers
            </p>
            <p className="text-2xl font-bold text-gray-900 mt-1.5">
              {loading && baselineCustomers.length === 0 ? "—" : kpis.total}
            </p>
            <p className="text-xs text-gray-500 mt-1">Unique normalized mobiles</p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-orange-50 text-orange-500 flex items-center justify-center shrink-0">
            <Users className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-gray-500">
              New This Month
            </p>
            <p className="text-2xl font-bold text-gray-900 mt-1.5">
              {loading && baselineCustomers.length === 0 ? "—" : kpis.newThisMonth}
            </p>
            <p className="text-xs text-gray-500 mt-1">First shipment in current IST month</p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-blue-50 text-blue-500 flex items-center justify-center shrink-0">
            <UserPlus className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-gray-500">
              Repeat Customers
            </p>
            <p className="text-2xl font-bold text-gray-900 mt-1.5">
              {loading && baselineCustomers.length === 0 ? "—" : kpis.repeatCount}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              {loading && baselineCustomers.length === 0
                ? "2+ lifetime shipments"
                : kpis.repeatSublabel}
            </p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <PackageCheck className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-gray-500">
              Repeat Rate %
            </p>
            <p className="text-2xl font-bold text-gray-900 mt-1.5">
              {loading && baselineCustomers.length === 0 ? "—" : kpis.repeatRate}
            </p>
            <p className="text-xs text-gray-500 mt-1">Share with 2+ shipments</p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-purple-50 text-purple-600 flex items-center justify-center shrink-0">
            <Percent className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Filters & Search Bar */}
      <div className="bg-white rounded-3xl p-4 sm:p-5 border border-gray-100 shadow-xs space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
          {/* Search */}
          <div className="relative md:col-span-4">
            <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search name or mobile..."
              className="w-full h-10 pl-9 pr-8 rounded-xl border border-gray-200 text-sm text-gray-900 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="md:col-span-2">
            <PremiumSelect
              compact
              value={tagFilter}
              onChange={setTagFilter}
              options={TAG_FILTER_OPTIONS}
            />
          </div>

          <div className="md:col-span-2">
            <PremiumSelect
              compact
              value={dateFilter}
              onChange={setDateFilter}
              options={DATE_FILTER_OPTIONS}
            />
          </div>

          <div className="md:col-span-2">
            <PremiumSelect
              compact
              value={countryFilter}
              onChange={setCountryFilter}
              options={countryOptions}
            />
          </div>

          <div className="md:col-span-2">
            <PremiumSelect
              compact
              value={carrierFilter}
              onChange={setCarrierFilter}
              options={carrierOptions}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-gray-100">
          <div>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="text-xs text-orange-600 hover:text-orange-700 font-semibold underline underline-offset-2 cursor-pointer"
              >
                Reset filters
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <div className="w-44">
              <PremiumSelect
                compact
                value={sortBy}
                onChange={setSortBy}
                options={SORT_OPTIONS}
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setSortOrder((prev) => (prev === "desc" ? "asc" : "desc"))}
              className="h-9 rounded-xl bg-white px-3 text-xs font-semibold"
              title={`Order: ${sortOrder === "desc" ? "Descending" : "Ascending"}`}
            >
              <ArrowUpDown className="w-3.5 h-3.5 mr-1.5 text-orange-500" />
              {sortOrder === "desc" ? "High → Low" : "Low → High"}
            </Button>
          </div>
        </div>
      </div>

      {/* Customer Table with Sticky Header */}
      <div className="bg-white rounded-3xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="max-h-[640px] overflow-auto">
          <table className="w-full text-left border-collapse min-w-[920px]">
            <thead className="sticky top-0 z-10 bg-gray-50/95 backdrop-blur-xs border-b border-gray-100">
              <tr className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
                <th className="py-3.5 px-5">Name</th>
                <th className="py-3.5 px-4">Mobile</th>
                <th className="py-3.5 px-4">Tag</th>
                <th className="py-3.5 px-4 text-right">Shipments</th>
                <th className="py-3.5 px-4 text-right">Total KGS</th>
                <th className="py-3.5 px-4 text-right">Total Revenue</th>
                <th className="py-3.5 px-4 text-right">Total Profit</th>
                <th className="py-3.5 px-4">Last Shipment Date</th>
                <th className="py-3.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-sm">
              {loading ? (
                [...Array(6)].map((_, idx) => (
                  <tr key={idx} className="animate-pulse">
                    <td className="py-4 px-5">
                      <div className="h-4 w-36 bg-gray-200 rounded" />
                      <div className="h-3 w-20 bg-gray-100 rounded mt-1.5" />
                    </td>
                    <td className="py-4 px-4">
                      <div className="h-4 w-24 bg-gray-200 rounded" />
                    </td>
                    <td className="py-4 px-4">
                      <div className="h-5 w-16 bg-gray-100 rounded-full" />
                    </td>
                    <td className="py-4 px-4 text-right">
                      <div className="h-4 w-8 bg-gray-200 rounded ml-auto" />
                    </td>
                    <td className="py-4 px-4 text-right">
                      <div className="h-4 w-16 bg-gray-200 rounded ml-auto" />
                    </td>
                    <td className="py-4 px-4 text-right">
                      <div className="h-4 w-20 bg-gray-200 rounded ml-auto" />
                    </td>
                    <td className="py-4 px-4 text-right">
                      <div className="h-4 w-20 bg-gray-200 rounded ml-auto" />
                    </td>
                    <td className="py-4 px-4">
                      <div className="h-4 w-24 bg-gray-200 rounded" />
                    </td>
                    <td className="py-4 px-5 text-right">
                      <div className="h-7 w-16 bg-gray-100 rounded ml-auto" />
                    </td>
                  </tr>
                ))
              ) : customers.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-16 px-6 text-center">
                    <div className="mx-auto max-w-sm space-y-3">
                      <div className="mx-auto w-12 h-12 rounded-2xl bg-orange-50 text-orange-500 flex items-center justify-center">
                        <Sparkles className="w-6 h-6" />
                      </div>
                      <h3 className="text-base font-bold text-gray-900">
                        No matching customers found
                      </h3>
                      <p className="text-xs text-gray-500">
                        Try clearing your search or switching date, tag, destination, or carrier filters.
                      </p>
                      {hasActiveFilters && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={resetFilters}
                          className="rounded-xl"
                        >
                          Clear all filters
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                customers.map((c) => {
                  const isNegativeProfit = c.total_profit < 0;
                  return (
                    <tr
                      key={c.id}
                      onClick={() =>
                        router.push(`/admin/dashboard/reports/customers/${c.id}`)
                      }
                      className="hover:bg-orange-50/45 transition-colors cursor-pointer group"
                    >
                      <td className="py-3.5 px-5">
                        <div className="font-semibold text-gray-900 group-hover:text-orange-600 transition-colors">
                          {c.name}
                        </div>
                        <div className="text-xs text-gray-500">
                          {c.city || "—"}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs text-gray-700 whitespace-nowrap">
                        {c.mobile}
                      </td>
                      <td className="py-3.5 px-4">
                        <CustomerTagBadge tag={c.tag} />
                      </td>
                      <td className="py-3.5 px-4 text-right font-semibold text-gray-900 tabular-nums">
                        {c.shipment_count}
                        {c.lifetime_shipment_count !== c.shipment_count && (
                          <span className="text-[11px] font-normal text-gray-400 ml-1">
                            /{c.lifetime_shipment_count}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right text-gray-700 tabular-nums whitespace-nowrap">
                        {formatKgs(c.total_kgs)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-medium text-gray-900 tabular-nums whitespace-nowrap">
                        {formatCurrency(c.total_revenue)}
                      </td>
                      <td
                        className={`py-3.5 px-4 text-right font-semibold tabular-nums whitespace-nowrap ${
                          isNegativeProfit
                            ? "text-red-600"
                            : "text-emerald-600"
                        }`}
                      >
                        {formatCurrency(c.total_profit)}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-gray-600 whitespace-nowrap">
                        {c.last_shipment_date ? formatDate(c.last_shipment_date) : "—"}
                      </td>
                      <td
                        className="py-3.5 px-5 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingCustomer(c);
                            }}
                            className="p-2 rounded-lg text-gray-500 hover:text-orange-600 hover:bg-orange-50 transition-colors cursor-pointer"
                            title="Edit customer"
                            aria-label={`Edit ${c.name}`}
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={deletingId === c.id}
                            onClick={(e) => handleDeleteCustomer(e, c)}
                            className="p-2 rounded-lg text-gray-500 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer disabled:opacity-40"
                            title="Delete customer"
                            aria-label={`Delete ${c.name}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Edit Modal */}
      <CustomerEditModal
        customer={editingCustomer}
        open={Boolean(editingCustomer)}
        onClose={() => setEditingCustomer(null)}
        onSaved={() => {
          toast.success("Customer updated successfully.");
          loadBaseline();
          loadCustomers();
        }}
      />
    </div>
  );
}
