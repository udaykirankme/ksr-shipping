"use client";

import React, { useEffect, useRef } from 'react';
import { apiFetch, API_HOST } from '@/lib/api-client';
import { Sparkles, UserCheck, Users, AlertCircle, MapPin, Check } from 'lucide-react';

export interface PreviousRecipientSuggestion {
  receiver_name: string;
  receiver_phone: string;
  receiver_email: string;
  receiver_address: string;
  receiver_city: string;
  receiver_pincode: string;
  country?: string;
  shipment_count: number;
  last_shipment_date?: string | null;
}

export interface CustomerSuggestion {
  id: string;
  name: string;
  mobile: string;
  city?: string | null;
  email?: string | null;
  address?: string | null;
  pincode?: string | null;
  tag?: string;
  shipment_count: number;
  lifetime_shipment_count?: number;
  recipients?: PreviousRecipientSuggestion[];
}

const API_CUSTOMERS_BASE = `${API_HOST}/api/admin/customers`;
const API_RECIPIENTS_SUGGESTIONS = `${API_HOST}/api/admin/recipients/suggestions`;

function unwrapList<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === 'object' && Array.isArray((res as { data?: unknown }).data)) {
    return (res as { data: T[] }).data;
  }
  return [];
}

export async function searchCustomerSuggestions(
  query: string,
  limit = 8
): Promise<CustomerSuggestion[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const params = new URLSearchParams({
    limit: String(limit),
    includeRecipients: 'true',
    suggestions: 'true',
    search: trimmed,
  });
  const res = await apiFetch(`${API_CUSTOMERS_BASE}?${params.toString()}`, {
    credentials: 'include',
  });
  return unwrapList<CustomerSuggestion>(res);
}

export async function lookupCustomerByMobile(
  mobile: string
): Promise<CustomerSuggestion | null> {
  const trimmed = mobile.trim();
  if (!trimmed) return null;
  const params = new URLSearchParams({
    mobile: trimmed,
    limit: '1',
    includeRecipients: 'true',
    suggestions: 'true',
  });
  const res = await apiFetch(`${API_CUSTOMERS_BASE}?${params.toString()}`, {
    credentials: 'include',
  });
  const list = unwrapList<CustomerSuggestion>(res);
  return list[0] ?? null;
}

export async function searchRecipientSuggestions(
  query: string,
  limit = 8
): Promise<PreviousRecipientSuggestion[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const params = new URLSearchParams({
    limit: String(limit),
    search: trimmed,
  });
  const res = await apiFetch(`${API_RECIPIENTS_SUGGESTIONS}?${params.toString()}`, {
    credentials: 'include',
  });
  return unwrapList<PreviousRecipientSuggestion>(res);
}

export async function fetchCustomerForPrefill(customerId: string): Promise<{
  customer: CustomerSuggestion;
  recipients: PreviousRecipientSuggestion[];
} | null> {
  const res = (await apiFetch(
    `${API_CUSTOMERS_BASE}/${encodeURIComponent(customerId)}`,
    { credentials: 'include' }
  )) as
    | {
        customer?: {
          id: string;
          name: string;
          mobile: string;
          city?: string | null;
          email?: string | null;
          address?: string | null;
          pincode?: string | null;
        };
        tag?: string;
        stats?: { shipment_count?: number };
        recipients?: PreviousRecipientSuggestion[];
        data?: {
          customer?: {
            id: string;
            name: string;
            mobile: string;
            city?: string | null;
            email?: string | null;
            address?: string | null;
            pincode?: string | null;
          };
          tag?: string;
          stats?: { shipment_count?: number };
          recipients?: PreviousRecipientSuggestion[];
        };
      }
    | null;
  const profile = res?.customer ? res : res?.data;
  if (!profile?.customer) return null;

  const recipients: PreviousRecipientSuggestion[] = Array.isArray(profile.recipients)
    ? profile.recipients
    : [];

  const customer: CustomerSuggestion = {
    id: profile.customer.id,
    name: profile.customer.name,
    mobile: profile.customer.mobile,
    city: profile.customer.city,
    email: profile.customer.email,
    address: profile.customer.address,
    pincode: profile.customer.pincode,
    tag: profile.tag,
    shipment_count: Number(profile.stats?.shipment_count) || 0,
    lifetime_shipment_count: Number(profile.stats?.shipment_count) || 0,
    recipients,
  };

  return { customer, recipients };
}

function getTagBadgeClasses(tag?: string): string {
  switch (tag) {
    case 'Loyal':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'Repeat':
      return 'bg-orange-50 text-orange-700 border-orange-200';
    case 'Receiver':
      return 'bg-sky-50 text-sky-700 border-sky-200';
    case 'Inactive':
      return 'bg-slate-100 text-slate-600 border-slate-200';
    case 'New':
    default:
      return 'bg-gray-100 text-gray-600 border-gray-200';
  }
}

interface CustomerDropdownProps {
  open: boolean;
  loading: boolean;
  suggestions: CustomerSuggestion[];
  highlightedIndex: number;
  onHighlight: (index: number) => void;
  onSelect: (customer: CustomerSuggestion) => void;
}

export function CustomerSuggestionDropdown({
  open,
  loading,
  suggestions,
  highlightedIndex,
  onHighlight,
  onSelect,
}: CustomerDropdownProps) {
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open || highlightedIndex < 0) return;
    itemRefs.current[highlightedIndex]?.scrollIntoView({ block: 'nearest' });
  }, [open, highlightedIndex, suggestions.length]);

  if (!open) return null;
  if (!loading && suggestions.length === 0) return null;

  return (
    <div
      role="listbox"
      onMouseDown={(e) => e.preventDefault()}
      className="absolute z-40 left-0 right-0 mt-1.5 bg-white rounded-2xl border border-gray-200 shadow-xl overflow-hidden max-h-64 overflow-y-auto"
    >
      {loading && suggestions.length === 0 ? (
        <div className="px-4 py-3 text-xs text-gray-500 flex items-center gap-2">
          <Sparkles className="w-3.5 h-3.5 text-orange-500 animate-pulse" />
          <span>Searching saved customers...</span>
        </div>
      ) : (
        <div className="divide-y divide-gray-100">
          {suggestions.map((customer, index) => {
            const count = customer.lifetime_shipment_count ?? customer.shipment_count ?? 0;
            const shipmentLabel = `${count} ${count === 1 ? 'shipment' : 'shipments'}`;
            const cityPart = customer.city?.trim() ? customer.city.trim() : '—';
            const isHighlighted = index === highlightedIndex;

            return (
              <button
                key={customer.id}
                ref={(el) => {
                  itemRefs.current[index] = el;
                }}
                type="button"
                role="option"
                aria-selected={isHighlighted}
                onMouseEnter={() => onHighlight(index)}
                onMouseDown={(e) => {
                  // Select before input onBlur closes the dropdown
                  e.preventDefault();
                  onSelect(customer);
                }}
                className={`w-full text-left px-3.5 py-2.5 transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                  isHighlighted
                    ? 'bg-orange-50/90 text-gray-900'
                    : 'bg-white hover:bg-orange-50/50 text-gray-800'
                }`}
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-900 truncate">
                    <span className="font-semibold">{customer.name}</span>
                    <span className="text-gray-400 mx-1.5">·</span>
                    <span className="font-mono text-xs text-gray-700">{customer.mobile}</span>
                    <span className="text-gray-400 mx-1.5">·</span>
                    <span className="text-xs text-gray-600">{cityPart}</span>
                    <span className="text-xs text-gray-500 ml-1">({shipmentLabel})</span>
                  </p>
                </div>
                {customer.tag && (
                  <span
                    className={`shrink-0 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border ${getTagBadgeClasses(
                      customer.tag
                    )}`}
                  >
                    {customer.tag}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface RecipientDropdownProps {
  open: boolean;
  loading: boolean;
  suggestions: PreviousRecipientSuggestion[];
  highlightedIndex: number;
  onHighlight: (index: number) => void;
  onSelect: (recipient: PreviousRecipientSuggestion, key: string) => void;
}

export function RecipientSuggestionDropdown({
  open,
  loading,
  suggestions,
  highlightedIndex,
  onHighlight,
  onSelect,
}: RecipientDropdownProps) {
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open || highlightedIndex < 0) return;
    itemRefs.current[highlightedIndex]?.scrollIntoView({ block: 'nearest' });
  }, [open, highlightedIndex, suggestions.length]);

  if (!open) return null;
  if (!loading && suggestions.length === 0) return null;

  return (
    <div
      role="listbox"
      onMouseDown={(e) => e.preventDefault()}
      className="absolute z-40 left-0 right-0 mt-1.5 bg-white rounded-2xl border border-gray-200 shadow-xl overflow-hidden max-h-64 overflow-y-auto"
    >
      {loading && suggestions.length === 0 ? (
        <div className="px-4 py-3 text-xs text-gray-500 flex items-center gap-2">
          <Sparkles className="w-3.5 h-3.5 text-orange-500 animate-pulse" />
          <span>Searching saved recipients...</span>
        </div>
      ) : (
        <div className="divide-y divide-gray-100">
          {suggestions.map((rec, index) => {
            const key = `${rec.receiver_name.toLowerCase()}|${rec.receiver_phone}`;
            const shipmentLabel = `${rec.shipment_count} ${
              rec.shipment_count === 1 ? 'shipment' : 'shipments'
            }`;
            const locationPart = rec.receiver_city?.trim() || rec.country || '—';
            const isHighlighted = index === highlightedIndex;

            return (
              <button
                key={`${key}-${index}`}
                ref={(el) => {
                  itemRefs.current[index] = el;
                }}
                type="button"
                role="option"
                aria-selected={isHighlighted}
                onMouseEnter={() => onHighlight(index)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect(rec, key);
                }}
                className={`w-full text-left px-3.5 py-2.5 transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                  isHighlighted
                    ? 'bg-orange-50/90 text-gray-900'
                    : 'bg-white hover:bg-orange-50/50 text-gray-800'
                }`}
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-900 truncate">
                    <span className="font-semibold">
                      {rec.receiver_name || 'Unnamed Recipient'}
                    </span>
                    {rec.receiver_phone && (
                      <>
                        <span className="text-gray-400 mx-1.5">·</span>
                        <span className="font-mono text-xs text-gray-700">
                          {rec.receiver_phone}
                        </span>
                      </>
                    )}
                    <span className="text-gray-400 mx-1.5">·</span>
                    <span className="text-xs text-gray-600">{locationPart}</span>
                  </p>
                </div>
                <span className="shrink-0 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border bg-orange-50 text-orange-700 border-orange-200">
                  {shipmentLabel}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface MobileMismatchHintProps {
  matchedCustomer: CustomerSuggestion | null;
  currentSenderName: string;
  onUseSavedCustomer: (customer: CustomerSuggestion) => void;
}

export function MobileMismatchHint({
  matchedCustomer,
  currentSenderName,
  onUseSavedCustomer,
}: MobileMismatchHintProps) {
  if (!matchedCustomer) return null;

  const savedName = matchedCustomer.name.trim();
  const typedName = currentSenderName.trim();
  if (!savedName || savedName.toLowerCase() === typedName.toLowerCase()) {
    return null;
  }

  return (
    <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-2 text-xs text-amber-900 flex items-start gap-2">
      <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
      <div className="flex-1 leading-relaxed">
        <span>
          Saved customer for this mobile:{' '}
          <strong className="font-semibold text-amber-950">{savedName}</strong>
          {' — '}
        </span>
        <button
          type="button"
          onClick={() => onUseSavedCustomer(matchedCustomer)}
          className="font-semibold text-orange-700 hover:text-orange-800 underline underline-offset-2 cursor-pointer"
        >
          click to use
        </button>
        <span> or saving will update their profile.</span>
      </div>
    </div>
  );
}

interface PreviousRecipientsPanelProps {
  customerName: string;
  recipients: PreviousRecipientSuggestion[];
  selectedRecipientKey: string | null;
  onSelectRecipient: (recipient: PreviousRecipientSuggestion, key: string) => void;
}

export function PreviousRecipientsPanel({
  customerName,
  recipients,
  selectedRecipientKey,
  onSelectRecipient,
}: PreviousRecipientsPanelProps) {
  if (!recipients || recipients.length === 0) return null;

  return (
    <div className="mb-5 rounded-2xl border border-orange-100 bg-orange-50/45 p-3.5">
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-800">
          <Users className="w-3.5 h-3.5 text-orange-500" />
          <span>Previous Recipients</span>
          {customerName && (
            <span className="font-normal text-gray-500 truncate max-w-[180px]">
              for {customerName}
            </span>
          )}
        </div>
        <span className="text-[11px] font-medium text-orange-600">
          Click to auto-fill
        </span>
      </div>

      <div className="flex flex-wrap gap-2">
        {recipients.map((rec) => {
          const key = `${rec.receiver_name.toLowerCase()}|${rec.receiver_phone}`;
          const isSelected = selectedRecipientKey === key;
          const countLabel = `${rec.shipment_count} ${
            rec.shipment_count === 1 ? 'shipment' : 'shipments'
          }`;

          return (
            <button
              key={key}
              type="button"
              onClick={() => onSelectRecipient(rec, key)}
              className={`group text-left px-3 py-2 rounded-xl border text-xs transition-all cursor-pointer flex items-center gap-2 ${
                isSelected
                  ? 'border-orange-500 bg-white text-gray-900 ring-1 ring-orange-500 shadow-xs'
                  : 'border-orange-200/80 bg-white/90 text-gray-800 hover:border-orange-400 hover:bg-white shadow-2xs'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 font-semibold text-gray-900">
                  {isSelected && <Check className="w-3 h-3 text-orange-500 shrink-0" />}
                  <span className="truncate max-w-[160px]">
                    {rec.receiver_name || 'Unnamed Recipient'}
                  </span>
                </div>
                <div className="flex items-center gap-1 text-[11px] text-gray-500 mt-0.5">
                  <MapPin className="w-3 h-3 text-gray-400 shrink-0" />
                  <span className="truncate max-w-[150px]">
                    {rec.receiver_city || rec.country || 'Unknown city'}
                  </span>
                  <span className="text-gray-300">·</span>
                  <span className="font-medium text-orange-600 shrink-0">{countLabel}</span>
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface SelectedCustomerBadgeProps {
  customer: CustomerSuggestion | null;
  onClear: () => void;
}

export function SelectedCustomerBadge({ customer, onClear }: SelectedCustomerBadgeProps) {
  if (!customer) return null;
  const count = customer.lifetime_shipment_count ?? customer.shipment_count ?? 0;

  return (
    <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 flex items-center justify-between gap-2 text-xs text-emerald-900">
      <div className="flex items-center gap-2 min-w-0">
        <UserCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        <span className="truncate">
          Linked customer: <strong>{customer.name}</strong> ({customer.mobile} · {count}{' '}
          {count === 1 ? 'shipment' : 'shipments'})
        </span>
      </div>
      <button
        type="button"
        onClick={onClear}
        className="shrink-0 text-[11px] font-semibold text-emerald-700 hover:text-emerald-900 underline underline-offset-2 cursor-pointer"
      >
        Clear
      </button>
    </div>
  );
}
