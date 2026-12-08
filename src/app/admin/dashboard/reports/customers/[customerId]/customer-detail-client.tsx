"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Calendar,
  Check,
  Edit3,
  FileSpreadsheet,
  Globe2,
  IndianRupee,
  Loader2,
  Mail,
  MapPin,
  MessageCircle,
  Package,
  Phone,
  Plus,
  Printer,
  RefreshCw,
  Scale,
  StickyNote,
  Trash2,
  TrendingUp,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-modal";
import { formatCurrency, formatDate, formatDateToYYYYMMDD } from "@/lib/format";
import { BUSINESS_TIMEZONE } from "@/lib/datetime";
import {
  buildWhatsAppUrl,
  CustomerEditModal,
  CustomerProfileData,
  CustomerTagBadge,
  deleteCustomerRecord,
  fetchCustomerDetail,
  formatKgs,
  ShipmentStatusBadge,
  updateCustomerRecord,
} from "@/components/reports/CustomerShared";
import { exportCustomerStatementExcel } from "@/lib/excel-export";
import { printCustomerStatementPdf } from "@/components/reports/ReportPrintViews";

interface CustomerDetailClientProps {
  customerId: string;
}

export function CustomerDetailClient({ customerId }: CustomerDetailClientProps) {
  const router = useRouter();
  const confirm = useConfirm();

  const [profile, setProfile] = useState<CustomerProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  const [editOpen, setEditOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [notesDraft, setNotesDraft] = useState("");
  const [savingNotes, setSavingNotes] = useState(false);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setNotFound(false);
    try {
      const data = await fetchCustomerDetail(customerId);
      setProfile(data);
      setNotesDraft(data?.customer?.notes || "");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to load customer";
      if (msg.toLowerCase().includes("not found") || msg.toLowerCase().includes("invalid customer id")) {
        setNotFound(true);
      } else {
        toast.error(msg);
      }
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const metrics = useMemo(() => {
    if (!profile) {
      return {
        avgKgs: 0,
        avgProfit: 0,
        profitPerKg: null as number | null,
      };
    }
    const count = profile.stats.shipment_count || 0;
    const totalKgs = profile.stats.total_kgs || 0;
    const totalProfit = profile.stats.total_profit || 0;
    return {
      avgKgs: count > 0 ? totalKgs / count : 0,
      avgProfit: count > 0 ? totalProfit / count : 0,
      profitPerKg: totalKgs > 0 ? totalProfit / totalKgs : null,
    };
  }, [profile]);

  // Where They Send: ranked cities breakdown alongside backend country totals
  const cityBreakdown = useMemo(() => {
    if (!profile?.shipments) return [];
    const map = new Map<
      string,
      { city: string; country: string; count: number; totalKgs: number }
    >();
    for (const s of profile.shipments) {
      const city = (s.receiver_city || s.destination || "Unknown").trim();
      const country = s.country || "International";
      const key = `${city.toLowerCase()}|${country.toLowerCase()}`;
      const existing = map.get(key);
      const weight = Number(s.weight) || 0;
      if (existing) {
        existing.count++;
        existing.totalKgs += weight;
      } else {
        map.set(key, { city, country, count: 1, totalKgs: weight });
      }
    }
    return Array.from(map.values())
      .map((c) => ({ ...c, totalKgs: Math.round(c.totalKgs * 100) / 100 }))
      .sort((a, b) => b.count - a.count || b.totalKgs - a.totalKgs);
  }, [profile]);

  // Profit Over Time series: monthly IST buckets when multi-month, or per-shipment chronologically when single month
  const profitSeries = useMemo(() => {
    const shipments = profile?.shipments || [];
    if (shipments.length === 0) {
      return { mode: "monthly" as const, points: [] as Array<{ label: string; profit: number; count: number }> };
    }

    const monthMap = new Map<string, { label: string; profit: number; count: number }>();
    const monthFormatter = new Intl.DateTimeFormat("en-IN", {
      timeZone: BUSINESS_TIMEZONE,
      month: "short",
      year: "2-digit",
    });

    const chronological = [...shipments].sort(
      (a, b) => new Date(a.booked_date).getTime() - new Date(b.booked_date).getTime()
    );

    for (const s of chronological) {
      const bd = new Date(s.booked_date);
      const monthKey = formatDateToYYYYMMDD(bd).slice(0, 7);
      const profit = Number(s.profit) || 0;
      const existing = monthMap.get(monthKey);
      if (existing) {
        existing.profit += profit;
        existing.count++;
      } else {
        monthMap.set(monthKey, {
          label: monthFormatter.format(bd),
          profit,
          count: 1,
        });
      }
    }

    if (monthMap.size > 1 || chronological.length === 1) {
      return {
        mode: "monthly" as const,
        points: Array.from(monthMap.entries())
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([, v]) => ({
            ...v,
            profit: Math.round(v.profit * 100) / 100,
          })),
      };
    }

    const dayFormatter = new Intl.DateTimeFormat("en-IN", {
      timeZone: BUSINESS_TIMEZONE,
      day: "2-digit",
      month: "short",
    });

    return {
      mode: "shipment" as const,
      points: chronological.map((s) => ({
        label: dayFormatter.format(new Date(s.booked_date)),
        profit: Math.round((Number(s.profit) || 0) * 100) / 100,
        count: 1,
      })),
    };
  }, [profile]);

  const notesDirty = useMemo(() => {
    const saved = (profile?.customer?.notes || "").trim();
    return notesDraft.trim() !== saved;
  }, [notesDraft, profile]);

  const handleSaveNotes = async () => {
    if (!profile) return;
    setSavingNotes(true);
    try {
      const updated = await updateCustomerRecord(profile.customer.id, {
        notes: notesDraft.trim() || null,
      });
      setProfile((prev) => (prev ? { ...prev, customer: updated } : prev));
      setNotesDraft(updated.notes || "");
      toast.success("Admin notes saved.");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to save notes.");
    } finally {
      setSavingNotes(false);
    }
  };

  const handleDelete = async () => {
    if (!profile) return;
    const ok = await confirm({
      title: "Delete Customer Profile?",
      message: `Are you sure you want to delete "${profile.customer.name}" (${profile.customer.mobile})?\n\nAll ${profile.stats.shipment_count} historical shipment(s) will remain intact and will simply be unlinked.`,
      confirmText: "Delete Customer",
      cancelText: "Cancel",
    });
    if (!ok) return;

    setDeleting(true);
    try {
      const res = await deleteCustomerRecord(profile.customer.id);
      toast.success(
        `Customer deleted. ${res.unlinkedShipmentsCount} historical shipment(s) preserved.`
      );
      router.push("/admin/dashboard/reports/customers");
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Failed to delete customer."
      );
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-8 w-40 bg-gray-200 rounded-xl" />
        <div className="bg-white rounded-3xl p-8 border border-gray-100 h-44" />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[...Array(7)].map((_, i) => (
            <div key={i} className="bg-white rounded-2xl p-5 border border-gray-100 h-24" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white rounded-3xl p-6 border border-gray-100 h-60" />
          <div className="bg-white rounded-3xl p-6 border border-gray-100 h-60" />
        </div>
      </div>
    );
  }

  if (notFound || !profile) {
    return (
      <div className="bg-white rounded-3xl p-10 border border-gray-100 shadow-sm text-center max-w-lg mx-auto space-y-4">
        <Users className="w-10 h-10 text-orange-400 mx-auto" />
        <h2 className="text-xl font-bold text-gray-900">Customer Not Found</h2>
        <p className="text-sm text-gray-500">
          This customer profile may have been deleted or the ID is invalid.
        </p>
        <Link href="/admin/dashboard/reports/customers">
          <Button className="bg-orange-500 hover:bg-orange-600 text-white rounded-xl mt-2">
            Back to Customers
          </Button>
        </Link>
      </div>
    );
  }

  const { customer, tag, stats, destinations, recipients, shipments } = profile;
  const maxCountryShipments = Math.max(
    1,
    ...destinations.map((d) => d.shipment_count || 0)
  );
  const maxAbsProfit = Math.max(
    1,
    ...profitSeries.points.map((p) => Math.abs(p.profit))
  );

  const statCards = [
    {
      label: "Total Shipments",
      value: String(stats.shipment_count),
      icon: Package,
      color: "text-blue-600 bg-blue-50",
    },
    {
      label: "Total KGS",
      value: formatKgs(stats.total_kgs),
      icon: Scale,
      color: "text-orange-600 bg-orange-50",
    },
    {
      label: "Avg KGS / Shipment",
      value: formatKgs(metrics.avgKgs),
      icon: Scale,
      color: "text-amber-600 bg-amber-50",
    },
    {
      label: "Total Revenue",
      value: formatCurrency(stats.total_revenue),
      icon: IndianRupee,
      color: "text-indigo-600 bg-indigo-50",
    },
    {
      label: "Total Profit",
      value: formatCurrency(stats.total_profit),
      icon: TrendingUp,
      color:
        stats.total_profit >= 0
          ? "text-emerald-600 bg-emerald-50"
          : "text-red-600 bg-red-50",
    },
    {
      label: "Avg Profit / Shipment",
      value: formatCurrency(metrics.avgProfit),
      icon: TrendingUp,
      color: "text-teal-600 bg-teal-50",
    },
    {
      label: "Profit per kg",
      value:
        metrics.profitPerKg !== null
          ? `${formatCurrency(metrics.profitPerKg)}/kg`
          : "—",
      icon: IndianRupee,
      color: "text-purple-600 bg-purple-50",
    },
  ];

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Back Row */}
      <div className="flex items-center justify-between gap-3">
        <Link
          href="/admin/dashboard/reports/customers"
          className="inline-flex items-center gap-2 text-sm font-semibold text-gray-600 hover:text-orange-600 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Customers
        </Link>
        <Button
          variant="outline"
          size="sm"
          onClick={loadProfile}
          className="bg-white rounded-xl"
        >
          <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
          Refresh
        </Button>
      </div>

      {/* Header Card */}
      <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm space-y-5">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 min-w-0">
              <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">
                {customer.name}
              </h1>
              <CustomerTagBadge tag={tag} className="text-xs px-3 py-1" />
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
              <span className="inline-flex items-center gap-1.5 bg-gray-50 px-3 py-1.5 rounded-xl border border-gray-100">
                <Calendar className="w-3.5 h-3.5 text-gray-400" />
                First Shipment:{" "}
                <strong className="text-gray-800">
                  {stats.first_shipment_date ? formatDate(stats.first_shipment_date) : "—"}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1.5 bg-gray-50 px-3 py-1.5 rounded-xl border border-gray-100">
                <Calendar className="w-3.5 h-3.5 text-orange-500" />
                Last Shipment:{" "}
                <strong className="text-gray-800">
                  {stats.last_shipment_date ? formatDate(stats.last_shipment_date) : "—"}
                </strong>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-gray-600">
            <span className="inline-flex items-center gap-1.5 font-mono font-medium text-gray-800">
              <Phone className="w-4 h-4 text-orange-500" />
              {customer.mobile}
            </span>
            {customer.city && (
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-gray-400" />
                {customer.city}
                {customer.pincode ? ` - ${customer.pincode}` : ""}
              </span>
            )}
            {customer.email && (
              <span className="inline-flex items-center gap-1.5">
                <Mail className="w-4 h-4 text-gray-400" />
                {customer.email}
              </span>
            )}
          </div>

          {customer.address && (
            <p className="text-xs text-gray-500 max-w-3xl">{customer.address}</p>
          )}
        </div>

        {/* Action Buttons Bar */}
        <div className="pt-4 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/admin/dashboard/shipments/new?customerId=${customer.id}`}>
              <Button className="bg-orange-500 hover:bg-orange-600 text-white rounded-xl h-9 px-4 text-xs sm:text-sm shadow-xs">
                <Plus className="w-4 h-4 mr-1.5" />
                Create Shipment
              </Button>
            </Link>
            <a
              href={buildWhatsAppUrl(customer.mobile)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-xl bg-[#25D366] hover:bg-[#1fb855] text-white text-xs sm:text-sm font-semibold shadow-xs transition-colors"
            >
              <MessageCircle className="w-4 h-4" />
              WhatsApp
            </a>
            <a
              href={`tel:${customer.mobile}`}
              className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 text-xs sm:text-sm font-semibold transition-colors"
            >
              <Phone className="w-4 h-4 text-gray-500" />
              Call
            </a>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => printCustomerStatementPdf(profile)}
              className="rounded-xl bg-white h-9 px-3.5 text-xs sm:text-sm"
            >
              <Printer className="w-4 h-4 mr-1.5 text-orange-500" />
              Statement PDF
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                exportCustomerStatementExcel(profile);
                toast.success("Customer statement exported to Excel.");
              }}
              className="rounded-xl bg-white h-9 px-3.5 text-xs sm:text-sm"
            >
              <FileSpreadsheet className="w-4 h-4 mr-1.5 text-emerald-600" />
              Export Excel
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setEditOpen(true)}
              className="rounded-xl bg-white h-9 px-3.5 text-xs sm:text-sm"
            >
              <Edit3 className="w-4 h-4 mr-1.5 text-orange-500" />
              Edit Customer
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={deleting}
              onClick={handleDelete}
              className="rounded-xl bg-white h-9 px-3.5 text-xs sm:text-sm border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700"
            >
              <Trash2 className="w-4 h-4 mr-1.5" />
              Delete
            </Button>
          </div>
        </div>
      </div>

      {/* 7 Stat Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
        {statCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <p className="text-xs font-medium text-gray-500 truncate">
                  {card.label}
                </p>
                <p className="text-xl font-bold text-gray-900 mt-1 tabular-nums">
                  {card.value}
                </p>
              </div>
              <div
                className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${card.color}`}
              >
                <Icon className="w-5 h-5" />
              </div>
            </div>
          );
        })}
      </div>

      {/* Breakdown & Insights Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Where They Send */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <Globe2 className="w-5 h-5 text-orange-500" />
              Where They Send
            </h2>
            <span className="text-xs text-gray-500">
              {destinations.length}{" "}
              {destinations.length === 1 ? "country" : "countries"}
            </span>
          </div>

          {destinations.length === 0 ? (
            <p className="text-sm text-gray-400 py-4">
              No active shipment destinations recorded yet.
            </p>
          ) : (
            <div className="space-y-4">
              <div className="space-y-2.5">
                {destinations.map((dest) => {
                  const pct = Math.max(
                    8,
                    Math.round((dest.shipment_count / maxCountryShipments) * 100)
                  );
                  return (
                    <div key={dest.country} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-gray-800">
                          {dest.country}
                        </span>
                        <span className="text-gray-600 tabular-nums">
                          {dest.shipment_count}{" "}
                          {dest.shipment_count === 1 ? "shipment" : "shipments"} ·{" "}
                          {formatKgs(dest.total_kgs)}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-orange-50 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-orange-500 transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {cityBreakdown.length > 0 && (
                <div className="pt-3 border-t border-gray-100">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-gray-400 mb-2.5">
                    Top Destination Cities
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {cityBreakdown.slice(0, 8).map((c) => (
                      <div
                        key={`${c.city}-${c.country}`}
                        className="px-3 py-1.5 rounded-xl bg-gray-50 border border-gray-100 text-xs text-gray-700"
                      >
                        <span className="font-semibold text-gray-900">{c.city}</span>{" "}
                        <span className="text-gray-400">({c.country})</span> ·{" "}
                        <span className="font-medium text-orange-600">
                          {c.count}
                        </span>{" "}
                        · {formatKgs(c.totalKgs)}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Whom They Send To */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <Users className="w-5 h-5 text-orange-500" />
              Whom They Send To
            </h2>
            <span className="text-xs text-gray-500">
              {recipients.length}{" "}
              {recipients.length === 1 ? "recipient" : "recipients"}
            </span>
          </div>

          {recipients.length === 0 ? (
            <p className="text-sm text-gray-400 py-4">
              No recipient records available yet.
            </p>
          ) : (
            <div className="divide-y divide-gray-100 max-h-72 overflow-y-auto pr-1">
              {recipients.map((rec, idx) => (
                <div
                  key={`${rec.receiver_name}-${rec.receiver_phone}-${idx}`}
                  className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-900 truncate">
                      {rec.receiver_name || "Unnamed Recipient"}
                    </p>
                    <p className="text-xs text-gray-500 truncate mt-0.5">
                      {rec.receiver_city || rec.country || "—"}
                      {rec.receiver_phone ? ` · ${rec.receiver_phone}` : ""}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-orange-50 text-orange-700 border border-orange-200">
                      {rec.shipment_count}{" "}
                      {rec.shipment_count === 1 ? "shipment" : "shipments"}
                    </span>
                    <p className="text-[11px] text-gray-400 mt-1">
                      Last: {formatDate(rec.last_shipment_date)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Profit Over Time Mini Chart */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <TrendingUp className="w-5 h-5 text-emerald-600" />
              Profit Over Time
            </h2>
            <span className="text-xs text-gray-500">
              {profitSeries.mode === "monthly" ? "By IST Month" : "By Shipment Date"}
            </span>
          </div>

          {profitSeries.points.length === 0 ? (
            <p className="text-sm text-gray-400 py-8 text-center">
              No profit history to chart yet.
            </p>
          ) : (
            <div className="pt-2">
              <div className="h-44 flex items-end gap-2 sm:gap-3 border-b border-gray-100 pb-2 pt-16">
                {profitSeries.points.map((pt, idx) => {
                  const pct = Math.max(
                    10,
                    Math.round((Math.abs(pt.profit) / maxAbsProfit) * 100)
                  );
                  const isNeg = pt.profit < 0;
                  const alignCls =
                    idx === 0
                      ? "left-0"
                      : idx === profitSeries.points.length - 1
                        ? "right-0"
                        : "left-1/2 -translate-x-1/2";

                  return (
                    <div
                      key={`${pt.label}-${idx}`}
                      className="relative flex-1 min-w-0 flex flex-col items-center justify-end h-full group cursor-pointer"
                    >
                      {/* Themed KSR Hover Tooltip */}
                      <div
                        className={`pointer-events-none opacity-0 group-hover:opacity-100 translate-y-1 group-hover:translate-y-0 transition-all duration-150 absolute bottom-full mb-2 z-30 w-max min-w-[138px] rounded-xl bg-[#1F1A17] text-white px-3 py-2 shadow-xl border border-orange-500/35 text-left ${alignCls}`}
                      >
                        <div className="text-[10px] font-medium text-orange-200">
                          {pt.label}
                        </div>
                        <div
                          className={`text-xs font-bold tabular-nums mt-0.5 ${
                            isNeg ? "text-red-400" : "text-emerald-400"
                          }`}
                        >
                          Profit: {formatCurrency(pt.profit)}
                        </div>
                        <div className="text-[10px] text-gray-300 mt-0.5">
                          {pt.count} {pt.count === 1 ? "shipment" : "shipments"}
                        </div>
                      </div>

                      <span className="text-[10px] font-semibold text-gray-600 mb-1 truncate max-w-full tabular-nums">
                        {formatCurrency(pt.profit)}
                      </span>
                      <div className="w-full max-w-[44px] flex-1 flex items-end justify-center">
                        <div
                          className={`w-full rounded-t-xl transition-all ${
                            isNeg
                              ? "bg-red-400 group-hover:bg-red-500"
                              : "bg-orange-400 group-hover:bg-orange-500"
                          }`}
                          style={{ height: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex items-center gap-2 sm:gap-3 pt-2">
                {profitSeries.points.map((pt, idx) => (
                  <div
                    key={`${pt.label}-lbl-${idx}`}
                    className="flex-1 min-w-0 text-center text-[11px] font-medium text-gray-500 truncate"
                  >
                    {pt.label}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Inline Editable Admin Notes */}
        <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs flex flex-col justify-between space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <StickyNote className="w-5 h-5 text-orange-500" />
              Admin Notes
            </h2>
            {notesDirty ? (
              <span className="text-xs font-semibold text-amber-600">
                Unsaved changes
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600">
                <Check className="w-3.5 h-3.5" />
                Saved
              </span>
            )}
          </div>

          <textarea
            rows={5}
            value={notesDraft}
            onChange={(e) => setNotesDraft(e.target.value)}
            placeholder="Add internal customer notes (preferred pickup window, packing instructions, pricing agreement)..."
            className="w-full rounded-2xl border border-gray-200 px-4 py-3 text-sm text-gray-800 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none resize-y flex-1"
          />

          <div className="flex items-center justify-end gap-2">
            {notesDirty && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={savingNotes}
                onClick={() => setNotesDraft(customer.notes || "")}
                className="rounded-xl"
              >
                Reset
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              disabled={!notesDirty || savingNotes}
              onClick={handleSaveNotes}
              className="bg-orange-500 hover:bg-orange-600 text-white rounded-xl"
            >
              {savingNotes ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                  Saving...
                </>
              ) : (
                "Save Notes"
              )}
            </Button>
          </div>
        </div>
      </div>

      {/* Complete Shipment History Table */}
      <div className="bg-white rounded-3xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="px-6 py-5 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-gray-900">Shipment History</h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Click any shipment row to view or edit full shipment details
            </p>
          </div>
          <span className="text-xs font-semibold text-gray-600 bg-gray-100 px-3 py-1 rounded-full">
            {shipments.length} {shipments.length === 1 ? "shipment" : "shipments"}
          </span>
        </div>

        <div className="max-h-[560px] overflow-auto">
          <table className="w-full text-left border-collapse min-w-[960px]">
            <thead className="sticky top-0 z-10 bg-gray-50/95 backdrop-blur-xs border-b border-gray-100">
              <tr className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
                <th className="py-3.5 px-5">Date</th>
                <th className="py-3.5 px-4">Tracking ID</th>
                <th className="py-3.5 px-4">From → To</th>
                <th className="py-3.5 px-4">Recipient</th>
                <th className="py-3.5 px-4 text-right">KGS</th>
                <th className="py-3.5 px-4">Carrier/Service</th>
                <th className="py-3.5 px-4 text-right">Revenue</th>
                <th className="py-3.5 px-4 text-right">Profit</th>
                <th className="py-3.5 px-5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-sm">
              {shipments.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 px-6 text-center text-gray-400">
                    No active shipments linked to this customer yet.
                  </td>
                </tr>
              ) : (
                shipments.map((s) => {
                  const profitNum = Number(s.profit) || 0;
                  const fromCity = s.sender_city || "—";
                  const toLoc = s.receiver_city || s.destination || s.country || "—";
                  return (
                    <tr
                      key={s.id}
                      onClick={() => router.push(`/admin/dashboard/shipments/${s.id}`)}
                      className="hover:bg-orange-50/45 transition-colors cursor-pointer group"
                    >
                      <td className="py-3.5 px-5 text-xs text-gray-600 whitespace-nowrap">
                        {formatDate(s.booked_date)}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="font-mono font-semibold text-gray-900 group-hover:text-orange-600 transition-colors">
                          {s.tracking_id}
                        </div>
                        {s.official_tracking_id && (
                          <div className="text-[11px] font-mono text-gray-400">
                            {s.official_tracking_id}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-gray-700">
                        <span className="font-medium text-gray-900">{fromCity}</span>
                        <span className="text-orange-500 mx-1.5">→</span>
                        <span>{toLoc}</span>
                      </td>
                      <td className="py-3.5 px-4 text-sm text-gray-800">
                        {s.receiver_name || "—"}
                      </td>
                      <td className="py-3.5 px-4 text-right text-gray-700 tabular-nums whitespace-nowrap">
                        {formatKgs(s.weight)}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span className="text-xs font-semibold uppercase text-gray-800">
                          {s.service || "—"}
                        </span>
                        <span className="block text-[11px] text-gray-400">
                          {s.shipment_type}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right font-medium text-gray-900 tabular-nums whitespace-nowrap">
                        {formatCurrency(Number(s.received_amount) || 0)}
                      </td>
                      <td
                        className={`py-3.5 px-4 text-right font-semibold tabular-nums whitespace-nowrap ${
                          profitNum < 0 ? "text-red-600" : "text-emerald-600"
                        }`}
                      >
                        {formatCurrency(profitNum)}
                      </td>
                      <td className="py-3.5 px-5">
                        <ShipmentStatusBadge status={s.current_status} />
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
        customer={customer}
        open={editOpen}
        onClose={() => setEditOpen(false)}
        onSaved={(updated) => {
          setProfile((prev) => (prev ? { ...prev, customer: updated } : prev));
          setNotesDraft(updated.notes || "");
          toast.success("Customer updated successfully.");
        }}
      />
    </div>
  );
}
