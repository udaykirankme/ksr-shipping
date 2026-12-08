"use client";

import React, { useEffect, useState } from "react";
import { apiFetch, API_HOST } from "@/lib/api-client";
import { getAdminLoginPath } from "@/lib/admin-host";
import { Button } from "@/components/ui/button";
import { Loader2, X, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";

const CUSTOMERS_API = `${API_HOST}/api/admin/customers`;

export interface CustomerRecord {
  id: string;
  name: string;
  mobile: string;
  city: string | null;
  email: string | null;
  address: string | null;
  pincode: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomerListItem extends CustomerRecord {
  tag: "New" | "Repeat" | "Loyal" | "Inactive" | string;
  shipment_count: number;
  lifetime_shipment_count: number;
  total_kgs: number;
  total_revenue: number;
  total_profit: number;
  first_shipment_date: string | null;
  last_shipment_date: string | null;
  countries: Array<{ country: string; count: number }>;
  carriers: Array<{ carrier: string; count: number }>;
}

export interface CustomerListResponse {
  success: boolean;
  data: CustomerListItem[];
  total: number;
  summary: {
    totalCustomers: number;
    tagCounts: {
      New: number;
      Repeat: number;
      Loyal: number;
      Inactive: number;
    };
    totalShipments: number;
    totalKgs: number;
    totalRevenue: number;
    totalProfit: number;
  };
  filterOptions: {
    countries: string[];
    carriers: string[];
  };
}

export interface CustomerDestinationStat {
  country: string;
  shipment_count: number;
  total_kgs: number;
  total_revenue: number;
  total_profit: number;
  last_shipment_date: string;
}

export interface CustomerRecipientStat {
  receiver_name: string;
  receiver_phone: string;
  receiver_email: string;
  receiver_address: string;
  receiver_city: string;
  receiver_pincode: string;
  country: string;
  shipment_count: number;
  total_kgs: number;
  total_revenue: number;
  last_shipment_date: string;
}

export interface CustomerCarrierStat {
  service: string;
  shipment_count: number;
  total_kgs: number;
  total_revenue: number;
  total_profit: number;
}

export interface CustomerShipmentItem {
  id: string;
  tracking_id: string;
  official_tracking_id: string | null;
  shipment_type: string;
  service: string;
  sender_city: string | null;
  receiver_name: string | null;
  receiver_city: string | null;
  destination: string | null;
  country: string;
  weight: number | string;
  received_amount: number | string;
  profit: number | string | null;
  current_status: string;
  booked_date: string;
}

export interface CustomerProfileData {
  customer: CustomerRecord;
  tag: "New" | "Repeat" | "Loyal" | "Inactive" | string;
  stats: {
    shipment_count: number;
    total_kgs: number;
    total_revenue: number;
    total_paid: number;
    total_misc: number;
    total_profit: number;
    avg_order_value: number;
    first_shipment_date: string | null;
    last_shipment_date: string | null;
  };
  destinations: CustomerDestinationStat[];
  recipients: CustomerRecipientStat[];
  carriers: CustomerCarrierStat[];
  shipments: CustomerShipmentItem[];
}

export interface CustomerQueryParams {
  search?: string;
  tag?: string;
  dateFilter?: string;
  country?: string;
  carrier?: string;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
}

export async function fetchCustomersList(
  params: CustomerQueryParams = {}
): Promise<CustomerListResponse> {
  const sp = new URLSearchParams();
  if (params.search?.trim()) sp.set("search", params.search.trim());
  if (params.tag && params.tag !== "all") sp.set("tag", params.tag);
  if (params.dateFilter && params.dateFilter !== "all-time") {
    sp.set("dateFilter", params.dateFilter);
  }
  if (params.country && params.country !== "all") sp.set("country", params.country);
  if (params.carrier && params.carrier !== "all") sp.set("carrier", params.carrier);
  if (params.sortBy) sp.set("sortBy", params.sortBy);
  if (params.sortOrder) sp.set("sortOrder", params.sortOrder);

  const qs = sp.toString();
  // Use raw fetch here because GET /api/admin/customers returns sibling metadata
  // (summary, filterOptions, total) alongside `data`, which apiFetch strips.
  const res = await fetch(`${CUSTOMERS_API}${qs ? `?${qs}` : ""}`, {
    credentials: "include",
    cache: "no-store",
  });

  if (res.status === 401) {
    if (typeof window !== "undefined") {
      const currentPath = window.location.pathname;
      if (currentPath !== "/admin/login" && currentPath !== "/login") {
        document.cookie = "auth_token=; Max-Age=0; path=/;";
        window.location.href = getAdminLoginPath();
      }
    }
    throw new Error("Session expired. Please sign in again.");
  }

  const json = (await res.json()) as Partial<CustomerListResponse> & {
    message?: string;
    error?: string;
  };

  if (!res.ok || json.success === false) {
    throw new Error(json?.message || json?.error || "Failed to load customers.");
  }

  const rows = Array.isArray(json.data) ? json.data : [];
  return {
    success: true,
    data: rows,
    total: typeof json.total === "number" ? json.total : rows.length,
    summary: json.summary ?? {
      totalCustomers: rows.length,
      tagCounts: { New: 0, Repeat: 0, Loyal: 0, Inactive: 0 },
      totalShipments: 0,
      totalKgs: 0,
      totalRevenue: 0,
      totalProfit: 0,
    },
    filterOptions: json.filterOptions ?? { countries: [], carriers: [] },
  };
}

export async function fetchCustomerDetail(
  customerId: string
): Promise<CustomerProfileData> {
  return (await apiFetch(
    `${CUSTOMERS_API}/${encodeURIComponent(customerId)}`,
    { credentials: "include" }
  )) as CustomerProfileData;
}

export async function updateCustomerRecord(
  customerId: string,
  payload: {
    name?: string;
    mobile?: string;
    city?: string | null;
    email?: string | null;
    address?: string | null;
    pincode?: string | null;
    notes?: string | null;
  }
): Promise<CustomerRecord> {
  return (await apiFetch(
    `${CUSTOMERS_API}/${encodeURIComponent(customerId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(payload),
    }
  )) as CustomerRecord;
}

export async function deleteCustomerRecord(customerId: string): Promise<{
  unlinkedShipmentsCount: number;
}> {
  const res = (await apiFetch(
    `${CUSTOMERS_API}/${encodeURIComponent(customerId)}`,
    {
      method: "DELETE",
      credentials: "include",
    }
  )) as { unlinkedShipmentsCount?: number } | undefined;
  return {
    unlinkedShipmentsCount: res?.unlinkedShipmentsCount ?? 0,
  };
}

export function formatKgs(val: number | string | null | undefined): string {
  const num = Number(val) || 0;
  const rounded = Math.round(num * 100) / 100;
  return `${Number.isInteger(rounded) ? rounded : rounded.toString()} kg`;
}

export function buildWhatsAppUrl(mobile: string): string {
  const trimmed = (mobile || "").trim();
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return "https://wa.me/";
  if (!trimmed.startsWith("+") && digits.length === 10) {
    return `https://wa.me/91${digits}`;
  }
  return `https://wa.me/${digits}`;
}

export function CustomerTagBadge({
  tag,
  className,
}: {
  tag: string;
  className?: string;
}) {
  const styles: Record<string, string> = {
    Loyal: "bg-emerald-50 text-emerald-700 border-emerald-200",
    Repeat: "bg-orange-50 text-orange-700 border-orange-200",
    Inactive: "bg-slate-100 text-slate-600 border-slate-200",
    New: "bg-blue-50 text-blue-700 border-blue-200",
  };
  return (
    <span
      className={cn(
        "inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border whitespace-nowrap",
        styles[tag] || "bg-gray-100 text-gray-700 border-gray-200",
        className
      )}
    >
      {tag}
    </span>
  );
}

export function ShipmentStatusBadge({ status }: { status: string }) {
  const normalized = (status || "").toLowerCase();
  let cls = "bg-gray-100 text-gray-700 border-gray-200";
  if (normalized.includes("deliver")) {
    cls = "bg-emerald-50 text-emerald-700 border-emerald-200";
  } else if (
    normalized.includes("cancel") ||
    normalized.includes("return") ||
    normalized.includes("rto")
  ) {
    cls = "bg-red-50 text-red-700 border-red-200";
  } else if (normalized.includes("out for")) {
    cls = "bg-purple-50 text-purple-700 border-purple-200";
  } else if (
    normalized.includes("transit") ||
    normalized.includes("dispatch") ||
    normalized.includes("picked")
  ) {
    cls = "bg-orange-50 text-orange-700 border-orange-200";
  }
  return (
    <span
      className={cn(
        "inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border whitespace-nowrap",
        cls
      )}
    >
      {status || "Unknown"}
    </span>
  );
}

interface CustomerEditModalProps {
  customer: CustomerRecord | null;
  open: boolean;
  onClose: () => void;
  onSaved: (updated: CustomerRecord) => void;
}

export function CustomerEditModal({
  customer,
  open,
  onClose,
  onSaved,
}: CustomerEditModalProps) {
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [city, setCity] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [pincode, setPincode] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open || !customer) return;
    setName(customer.name || "");
    setMobile(customer.mobile || "");
    setCity(customer.city || "");
    setEmail(customer.email || "");
    setAddress(customer.address || "");
    setPincode(customer.pincode || "");
    setNotes(customer.notes || "");
    setError("");
  }, [open, customer]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, saving, onClose]);

  if (!open || !customer) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("Customer name is required.");
      return;
    }
    if (!mobile.trim()) {
      setError("Mobile number is required.");
      return;
    }

    setSaving(true);
    setError("");
    try {
      const updated = await updateCustomerRecord(customer.id, {
        name: name.trim(),
        mobile: mobile.trim(),
        city: city.trim() || null,
        email: email.trim() || null,
        address: address.trim() || null,
        pincode: pincode.trim() || null,
        notes: notes.trim() || null,
      });
      onSaved(updated);
      onClose();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Failed to update customer."
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[180] flex items-center justify-center p-4 sm:p-6 animate-in fade-in duration-150">
      <div
        className="absolute inset-0 bg-black/45 backdrop-blur-xs"
        onClick={() => !saving && onClose()}
      />
      <div className="relative bg-white rounded-3xl shadow-2xl border border-orange-100 w-full max-w-lg max-h-[90vh] overflow-y-auto p-6 sm:p-8 animate-in zoom-in-95 duration-150">
        <div className="flex items-start justify-between gap-4 mb-6">
          <div>
            <h2 className="text-xl font-bold text-gray-900">Edit Customer</h2>
            <p className="text-xs text-gray-500 mt-1">
              Update contact details or admin notes for this customer profile.
            </p>
          </div>
          <button
            type="button"
            onClick={() => !saving && onClose()}
            className="p-2 rounded-full text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                Customer Name <span className="text-red-500">*</span>
              </label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                Mobile <span className="text-red-500">*</span>
              </label>
              <input
                required
                value={mobile}
                onChange={(e) => setMobile(e.target.value)}
                className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm font-mono focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                City
              </label>
              <input
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="e.g., Hyderabad"
                className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                Pincode
              </label>
              <input
                value={pincode}
                onChange={(e) => setPincode(e.target.value)}
                className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1.5">
              Email
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="customer@example.com"
              className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1.5">
              Address
            </label>
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1.5">
              Admin Notes
            </label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Preferences, rate notes, pickup remarks..."
              className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none resize-y"
            />
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={saving}
              className="rounded-xl"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={saving}
              className="bg-orange-500 hover:bg-orange-600 text-white rounded-xl"
            >
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Saving...
                </>
              ) : (
                "Save Changes"
              )}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
