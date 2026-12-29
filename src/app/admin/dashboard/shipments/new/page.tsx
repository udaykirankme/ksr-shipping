"use client";

import { useState, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { shipmentService } from '@/lib/shipment-service';
import { getQuote } from '@/lib/quote-service';
import { ArrowLeft, Save, RefreshCw, Share2, Plane, Truck, Check, Copy, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { ServicesApi, ServiceThroughApi, ServiceItem } from '@/lib/services-api';
import {
  SHADOWFAX_DIRECT_SLUGS,
  getTrackingMode,
  getTrackingMoreCode,
  isShadowfaxTrackingNumber,
  normalizeServiceSlug,
} from '@/lib/courier/registry';
import { PremiumSelect } from "@/components/ui/PremiumSelect";
import { PremiumDatePicker } from "@/components/ui/PremiumDatePicker";
import { PremiumTimePicker } from "@/components/ui/PremiumTimePicker";
import { formatDateToYYYYMMDD, formatIndianNumberString } from "@/lib/format";
import { toBusinessTimeInput } from "@/lib/datetime";
import {
  sanitizeMobileNumberInput,
  validateMobileNumber,
} from '@/lib/phone';
import { normalizeCustomerMobile } from '@/lib/customer-identity';
import {
  CustomerSuggestion,
  PreviousRecipientSuggestion,
  CustomerSuggestionDropdown,
  RecipientSuggestionDropdown,
  MobileMismatchHint,
  PreviousRecipientsPanel,
  SelectedCustomerBadge,
  searchCustomerSuggestions,
  searchRecipientSuggestions,
  lookupCustomerByMobile,
  fetchCustomerForPrefill,
} from '@/components/admin/CustomerAutocompleteFields';
import {
  buildShipmentCreatedShareMessage,
  buildPackingCreatedShareMessage,
  openWhatsAppShare,
} from '@/lib/whatsapp-share';

function getCurrentBookedDateTime() {
  const now = new Date();
  return {
    booked_date: formatDateToYYYYMMDD(now),
    booked_time: toBusinessTimeInput(now),
  };
}

export default function NewShipmentPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const quoteId = searchParams.get('quoteId');
  const customerIdParam = searchParams.get('customerId');

  const [loading, setLoading] = useState(false);
  const [fetchingQuote, setFetchingQuote] = useState(!!quoteId);
  const [fetchingCustomer, setFetchingCustomer] = useState(!!customerIdParam);
  const [error, setError] = useState('');
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [entryType, setEntryType] = useState<'shipment' | 'packing'>('shipment');
  const [sameAsSender, setSameAsSender] = useState(false);
  const [weightUnit, setWeightUnit] = useState<'kg' | 'g'>('kg');

  const [activeAutocompleteField, setActiveAutocompleteField] = useState<
    'sender_name' | 'sender_phone' | 'packing_name' | 'packing_phone' | null
  >(null);
  const [customerSuggestions, setCustomerSuggestions] = useState<CustomerSuggestion[]>([]);
  const [searchingCustomers, setSearchingCustomers] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [activeRecipientField, setActiveRecipientField] = useState<
    'receiver_name' | 'receiver_phone' | null
  >(null);
  const [recipientSuggestions, setRecipientSuggestions] = useState<PreviousRecipientSuggestion[]>([]);
  const [searchingRecipients, setSearchingRecipients] = useState(false);
  const [highlightedRecipientIndex, setHighlightedRecipientIndex] = useState(0);
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerSuggestion | null>(null);
  const [previousRecipients, setPreviousRecipients] = useState<PreviousRecipientSuggestion[]>([]);
  const [selectedRecipientKey, setSelectedRecipientKey] = useState<string | null>(null);
  const [mobileMismatchCustomer, setMobileMismatchCustomer] = useState<CustomerSuggestion | null>(null);
  const searchSeqRef = useRef(0);
  const recipientSearchSeqRef = useRef(0);
  const mobileLookupSeqRef = useRef(0);
  const loadedCustomerIdRef = useRef<string | null>(null);
  const selectedServiceRef = useRef<string>('');

  const [dbServices, setDbServices] = useState<ServiceItem[]>([]);
  const [dbServiceThrough, setDbServiceThrough] = useState<ServiceItem[]>([]);

  const [detectingCarrier, setDetectingCarrier] = useState(false);
  const [detectedMatches, setDetectedMatches] = useState<
    Array<{
      courier_code: string;
      courier_name: string;
      service_slug: string;
      service_name: string;
    }>
  >([]);
  const [autoDetectedForTracking, setAutoDetectedForTracking] = useState<string | null>(null);
  const manualOverrideTrackingRef = useRef<string | null>(null);
  const detectSeqRef = useRef(0);
  const submittingRef = useRef(false);

  const [formData, setFormData] = useState(() => ({
    official_tracking_id: '',
    shipment_type: '',
    medium: '',
    ...getCurrentBookedDateTime(),
    estimated_delivery: '',
    service: '',
    service_through: '',
    
    sender_name: '',
    sender_phone: '',
    sender_email: '',
    sender_address: '',
    sender_city: 'Hyderabad',
    sender_state: '',
    sender_pincode: '',
    sender_country: '',
    
    receiver_name: '',
    receiver_phone: '',
    receiver_email: '',
    receiver_address: '',
    receiver_city: '',
    receiver_state: '',
    receiver_pincode: '',
    receiver_country: '',
    
    weight: '',
    num_packages: '',
    description: '',
    
    paid_amount: '',
    received_amount: '',
    miscellaneous_charges: '',
    
    internal_notes: '',
    source_quote_id: ''
  }));

  useEffect(() => {
    setFormData((prev) => ({ ...prev, ...getCurrentBookedDateTime() }));

    Promise.all([
      ServicesApi.getServices(),
      ServiceThroughApi.getItems()
    ]).then(([s, st]) => {
      setDbServices(s.filter(i => i.is_enabled));
      setDbServiceThrough(st.filter(i => i.is_enabled));
    }).catch(console.error);

    if (quoteId) {
      getQuote(quoteId)
        .then(quote => {
          const rawApproxWeight = quote.approx_weight || '';
          if (
            rawApproxWeight &&
            !/\b(?:kg|kgs|kilogram|kilograms)\b/i.test(rawApproxWeight) &&
            /\b\d+(?:\.\d+)?\s*(?:g|gm|gms|gram|grams)\b/i.test(rawApproxWeight)
          ) {
            setWeightUnit('g');
          }
          setFormData(prev => ({
            ...prev,
            sender_name: quote.name || '',
            sender_phone: quote.phone ? sanitizeMobileNumberInput(quote.phone) : '',
            sender_email: quote.email || '',
            sender_city: quote.pickup_location || 'Hyderabad', // mapping location to city for simplicity
            receiver_city: quote.drop_location || '',
            weight: rawApproxWeight ? rawApproxWeight.replace(/[^0-9.]/g, '') : '',
            description: quote.package_description || '',
            internal_notes: quote.internal_notes || '',
            service_through: quote.preferred_courier || '',
            source_quote_id: quote.id
          }));
        })
        .catch(err => {
          console.error(err);
          setError('Failed to load quote details');
        })
        .finally(() => {
          setFetchingQuote(false);
        });
    }
  }, [quoteId]);

  const notifyShipmentsChanged = () => {
    try {
      sessionStorage.setItem('ksr_shipments_need_refresh', 'true');
      window.dispatchEvent(new CustomEvent('ksr-shipment-updated'));
    } catch {}
    router.refresh();
  };

  const applyCustomerSelection = (
    customer: CustomerSuggestion,
    recipientsOverride?: PreviousRecipientSuggestion[]
  ) => {
    const isSavedCustomer = Boolean(customer.id && !customer.id.startsWith('rec:'));
    const resolvedRecipients = isSavedCustomer ? recipientsOverride ?? customer.recipients ?? [] : [];
    setSelectedCustomer(isSavedCustomer ? customer : null);
    setPreviousRecipients(resolvedRecipients);
    setSelectedRecipientKey(null);
    setMobileMismatchCustomer(null);
    setActiveAutocompleteField(null);
    setCustomerSuggestions([]);
    setHighlightedIndex(0);

    setFormData((prev) => {
      const phoneMode =
        entryType === 'packing'
          ? 'Packing'
          : prev.shipment_type === 'Domestic'
            ? 'Domestic'
            : 'International';
      const sanitizedPhone = sanitizeMobileNumberInput(customer.mobile || '', phoneMode);
      const nextName = customer.name || prev.sender_name;
      const nextEmail = customer.email || '';

      return {
        ...prev,
        sender_name: nextName,
        sender_phone: sanitizedPhone,
        sender_email: nextEmail,
        sender_address: customer.address || '',
        sender_city: customer.city || prev.sender_city || 'Hyderabad',
        sender_pincode: customer.pincode || '',
        ...(sameAsSender
          ? {
              receiver_name: nextName,
              receiver_phone: sanitizedPhone,
              receiver_email: nextEmail,
            }
          : {}),
      };
    });
  };

  const clearSelectedCustomer = () => {
    setSelectedCustomer(null);
    setPreviousRecipients([]);
    setSelectedRecipientKey(null);
  };

  const handleSelectPreviousRecipient = (rec: PreviousRecipientSuggestion, key: string) => {
    setSelectedRecipientKey(key);
    setSameAsSender(false);
    setActiveRecipientField(null);
    setRecipientSuggestions([]);
    setHighlightedRecipientIndex(0);
    setFormData((prev) => {
      const phoneMode =
        prev.shipment_type === 'Domestic'
          ? 'Domestic'
          : rec.receiver_phone.startsWith('+') || (rec.country && rec.country !== 'India')
            ? 'International'
            : prev.shipment_type || 'Domestic';
      return {
        ...prev,
        receiver_name: rec.receiver_name || '',
        receiver_phone: sanitizeMobileNumberInput(rec.receiver_phone || '', phoneMode),
        receiver_email: rec.receiver_email || '',
        receiver_address: rec.receiver_address || '',
        receiver_city: rec.receiver_city || '',
        receiver_pincode: rec.receiver_pincode || '',
      };
    });
  };

  useEffect(() => {
    if (!customerIdParam) {
      setFetchingCustomer(false);
      return;
    }
    if (loadedCustomerIdRef.current === customerIdParam) return;
    loadedCustomerIdRef.current = customerIdParam;

    setFetchingCustomer(true);
    fetchCustomerForPrefill(customerIdParam)
      .then((res) => {
        if (!res) {
          setError('Saved customer not found for pre-fill');
          return;
        }
        applyCustomerSelection(res.customer, res.recipients);
      })
      .catch((err) => {
        console.error('Customer prefill error:', err);
        setError('Failed to load customer details for pre-fill');
      })
      .finally(() => {
        setFetchingCustomer(false);
      });
  }, [customerIdParam]);

  useEffect(() => {
    if (!activeAutocompleteField) return;
    const isPhoneField =
      activeAutocompleteField === 'sender_phone' || activeAutocompleteField === 'packing_phone';
    const rawQuery = isPhoneField ? formData.sender_phone : formData.sender_name;
    const query = rawQuery.trim();

    if (query.length < 1) {
      searchSeqRef.current += 1;
      setCustomerSuggestions([]);
      setSearchingCustomers(false);
      setHighlightedIndex(0);
      return;
    }

    const seq = ++searchSeqRef.current;
    const timer = setTimeout(async () => {
      setSearchingCustomers(true);
      try {
        const list = await searchCustomerSuggestions(query, 8);
        if (seq !== searchSeqRef.current) return;
        setCustomerSuggestions(list);
        setHighlightedIndex(0);
      } catch {
        if (seq === searchSeqRef.current) {
          setCustomerSuggestions([]);
        }
      } finally {
        if (seq === searchSeqRef.current) {
          setSearchingCustomers(false);
        }
      }
    }, 140);

    return () => clearTimeout(timer);
  }, [activeAutocompleteField, formData.sender_name, formData.sender_phone]);

  useEffect(() => {
    if (!activeRecipientField) return;
    const rawQuery =
      activeRecipientField === 'receiver_phone'
        ? formData.receiver_phone
        : formData.receiver_name;
    const query = rawQuery.trim();
    const queryLower = query.toLowerCase();

    if (query.length < 1) {
      recipientSearchSeqRef.current += 1;
      setRecipientSuggestions([]);
      setSearchingRecipients(false);
      setHighlightedRecipientIndex(0);
      return;
    }

    const matchesLocal = previousRecipients.filter((r) => {
      return (
        r.receiver_name.toLowerCase().includes(queryLower) ||
        r.receiver_phone.toLowerCase().includes(queryLower) ||
        r.receiver_city.toLowerCase().includes(queryLower)
      );
    });

    if (matchesLocal.length > 0) {
      setRecipientSuggestions(matchesLocal);
      setHighlightedRecipientIndex(0);
    }

    const seq = ++recipientSearchSeqRef.current;
    const timer = setTimeout(async () => {
      setSearchingRecipients(true);
      try {
        const remoteList = await searchRecipientSuggestions(query, 8);
        if (seq !== recipientSearchSeqRef.current) return;

        const seen = new Set<string>();
        const merged: PreviousRecipientSuggestion[] = [];
        for (const r of [...matchesLocal, ...remoteList]) {
          const dedupeKey = `${r.receiver_name.toLowerCase()}|${
            normalizeCustomerMobile(r.receiver_phone) || r.receiver_phone
          }`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);
          merged.push(r);
        }

        setRecipientSuggestions(merged.slice(0, 8));
        setHighlightedRecipientIndex(0);
      } catch {
        if (seq === recipientSearchSeqRef.current) {
          setRecipientSuggestions(matchesLocal);
        }
      } finally {
        if (seq === recipientSearchSeqRef.current) {
          setSearchingRecipients(false);
        }
      }
    }, 140);

    return () => clearTimeout(timer);
  }, [activeRecipientField, formData.receiver_name, formData.receiver_phone, previousRecipients]);

  useEffect(() => {
    const normalizedTyped = normalizeCustomerMobile(formData.sender_phone);
    if (normalizedTyped.length < 10) {
      setMobileMismatchCustomer(null);
      return;
    }

    if (
      selectedCustomer &&
      normalizeCustomerMobile(selectedCustomer.mobile) === normalizedTyped
    ) {
      setMobileMismatchCustomer(null);
      return;
    }

    const seq = ++mobileLookupSeqRef.current;
    const timer = setTimeout(async () => {
      try {
        const match = await lookupCustomerByMobile(normalizedTyped);
        if (seq !== mobileLookupSeqRef.current) return;
        setMobileMismatchCustomer(match);
      } catch {
        if (seq === mobileLookupSeqRef.current) {
          setMobileMismatchCustomer(null);
        }
      }
    }, 280);

    return () => clearTimeout(timer);
  }, [formData.sender_phone, selectedCustomer]);

  useEffect(() => {
    selectedServiceRef.current = formData.service;
  }, [formData.service]);

  useEffect(() => {
    if (entryType !== 'shipment') return;

    const trimmed = formData.official_tracking_id.trim();
    if (!trimmed) {
      manualOverrideTrackingRef.current = null;
      setDetectedMatches([]);
      setAutoDetectedForTracking(null);
      setDetectingCarrier(false);
      return;
    }

    if (manualOverrideTrackingRef.current && manualOverrideTrackingRef.current !== trimmed) {
      manualOverrideTrackingRef.current = null;
    }

    if (trimmed.length < 6) {
      setDetectedMatches([]);
      setAutoDetectedForTracking(null);
      setDetectingCarrier(false);
      return;
    }

    // Local Shadowfax AWB match + strict credit protection: never call TrackingMore detect for Shadowfax
    if (isShadowfaxTrackingNumber(trimmed)) {
      const dbMatch = dbServices.find(
        (s) =>
          SHADOWFAX_DIRECT_SLUGS.has(normalizeServiceSlug(s.slug)) ||
          SHADOWFAX_DIRECT_SLUGS.has(normalizeServiceSlug(s.name))
      );
      if (dbMatch) {
        setDetectedMatches([
          {
            courier_code: 'shadowfax',
            courier_name: 'Shadowfax',
            service_slug: dbMatch.slug,
            service_name: dbMatch.name,
          },
        ]);
        if (manualOverrideTrackingRef.current !== trimmed) {
          setFormData((prev) => ({
            ...prev,
            service: dbMatch.slug,
          }));
          setAutoDetectedForTracking(trimmed);
        }
      } else {
        setDetectedMatches([]);
        setAutoDetectedForTracking(null);
      }
      setDetectingCarrier(false);
      return;
    }

    if (getTrackingMode(selectedServiceRef.current) === 'shadowfax_direct') {
      setDetectedMatches([]);
      setAutoDetectedForTracking(null);
      setDetectingCarrier(false);
      return;
    }

    const seq = ++detectSeqRef.current;
    const timer = setTimeout(async () => {
      setDetectingCarrier(true);
      try {
        const res = await shipmentService.detectCarrier(trimmed, selectedServiceRef.current);
        if (seq !== detectSeqRef.current) return;

        const resolved = (res?.matches || [])
          .map((match) => {
            const normTarget = normalizeServiceSlug(match.service_slug);
            const dbMatch = dbServices.find(
              (s) =>
                s.slug === match.service_slug ||
                normalizeServiceSlug(s.slug) === normTarget ||
                normalizeServiceSlug(s.name) === normTarget
            );
            if (!dbMatch) return null;
            return {
              ...match,
              service_slug: dbMatch.slug,
              service_name: dbMatch.name,
            };
          })
          .filter((item): item is NonNullable<typeof item> => item !== null);

        setDetectedMatches(resolved);

        if (resolved.length > 0 && manualOverrideTrackingRef.current !== trimmed) {
          setFormData((prev) => ({
            ...prev,
            service: resolved[0].service_slug,
          }));
          setAutoDetectedForTracking(trimmed);
        } else if (resolved.length === 0) {
          setAutoDetectedForTracking(null);
        }
      } catch {
        if (seq === detectSeqRef.current) {
          setDetectedMatches([]);
          setAutoDetectedForTracking(null);
        }
      } finally {
        if (seq === detectSeqRef.current) {
          setDetectingCarrier(false);
        }
      }
    }, 450);

    return () => clearTimeout(timer);
  }, [formData.official_tracking_id, entryType, dbServices]);

  const handleSameAsSenderChange = (checked: boolean) => {
    setSameAsSender(checked);
    if (checked) {
      setFormData(prev => ({
        ...prev,
        receiver_name: prev.sender_name,
        receiver_phone: prev.sender_phone,
        receiver_email: prev.sender_email,
      }));
    }
  };

    const handleMoneyChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    const raw = value.replace(/,/g, '');
    if (raw === '' || /^\d*\.?\d*$/.test(raw)) {
      let clean = raw;
      if (clean.length > 1 && clean.startsWith('0') && !clean.startsWith('0.')) {
        clean = clean.replace(/^0+/, '');
        if (clean === '') clean = '0';
      }
      setFormData((prev: any) => ({ ...prev, [name]: clean }));
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name } = e.target;
    let value = e.target.value;
    if (e.target.type === 'number') {
      if (value.length > 1 && value.startsWith('0') && !value.startsWith('0.')) {
        value = value.replace(/^0+/, '');
        if (value === '') value = '0';
      }
    } else if (name === 'sender_phone' || name === 'receiver_phone') {
      value = sanitizeMobileNumberInput(
        value,
        entryType === 'packing' ? 'Packing' : formData.shipment_type,
      );
    }
    setFormData(prev => {
      const updated = { ...prev, [name]: value };

      if (sameAsSender) {
        if (name === 'sender_name') updated.receiver_name = value;
        if (name === 'sender_phone') updated.receiver_phone = value;
        if (name === 'sender_email') updated.receiver_email = value;
      }

      return updated;
    });

    if (sameAsSender && (name === 'receiver_name' || name === 'receiver_phone' || name === 'receiver_email')) {
      setSameAsSender(false);
    }

    if (selectedRecipientKey && name.startsWith('receiver_')) {
      setSelectedRecipientKey(null);
    }

    if (
      name === 'sender_phone' &&
      selectedCustomer &&
      normalizeCustomerMobile(value) !== normalizeCustomerMobile(selectedCustomer.mobile)
    ) {
      clearSelectedCustomer();
    }
  };

  const handleCustomerFieldKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    field: 'sender_name' | 'sender_phone' | 'packing_name' | 'packing_phone'
  ) => {
    if (activeAutocompleteField !== field || customerSuggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % customerSuggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev - 1 + customerSuggestions.length) % customerSuggestions.length);
    } else if (e.key === 'Enter') {
      const picked = customerSuggestions[highlightedIndex];
      if (picked) {
        e.preventDefault();
        applyCustomerSelection(picked);
      }
    } else if (e.key === 'Escape') {
      setActiveAutocompleteField(null);
    }
  };

  const handleRecipientFieldKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    field: 'receiver_name' | 'receiver_phone'
  ) => {
    if (activeRecipientField !== field || recipientSuggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedRecipientIndex((prev) => (prev + 1) % recipientSuggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedRecipientIndex(
        (prev) => (prev - 1 + recipientSuggestions.length) % recipientSuggestions.length
      );
    } else if (e.key === 'Enter') {
      const picked = recipientSuggestions[highlightedRecipientIndex];
      if (picked) {
        e.preventDefault();
        const key = `${picked.receiver_name.toLowerCase()}|${picked.receiver_phone}`;
        handleSelectPreviousRecipient(picked, key);
      }
    } else if (e.key === 'Escape') {
      setActiveRecipientField(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || loading) return;
    setError('');
    
    if (entryType === 'packing') {
      if (!formData.booked_date) {
        setError('Booked Date is mandatory');
        return;
      }
      const received = parseFloat(formData.received_amount);
      if (!formData.received_amount || isNaN(received) || received <= 0) {
        setError('Received Amount is mandatory and must be greater than 0');
        return;
      }
      const packingPhoneError = validateMobileNumber(
        formData.sender_phone,
        'Contact Number',
        'Packing',
        false,
      );
      if (packingPhoneError) {
        setError(packingPhoneError);
        return;
      }

      submittingRef.current = true;
      setLoading(true);

      try {
        const res = await shipmentService.createShipment({
          entry_type: 'packing',
          booked_date: formData.booked_date,
          booked_time: formData.booked_time,
          received_amount: received,
          paid_amount: 0,
          description: formData.description || 'Packing Service',
          sender_name: formData.sender_name?.trim() || null,
          sender_phone: formData.sender_phone?.trim() || null,
        });
        const resData = res as any;
        notifyShipmentsChanged();
        setCreatedId(resData.data?.tracking_id || resData.tracking_id || 'SUCCESS');
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Failed to record packing');
      } finally {
        submittingRef.current = false;
        setLoading(false);
      }
      return;
    }

    if (!formData.shipment_type) {
      setError('Shipment Type is required');
      return;
    }

    if (!formData.estimated_delivery) {
      setError('Estimated Delivery Date is required');
      return;
    }

    if (!formData.service) {
      setError('Service is required');
      return;
    }

    if (!formData.service_through) {
      setError('Service Through is required');
      return;
    }

    if (!formData.medium) {
      setError('Medium is required');
      return;
    }

    const senderPhoneError = validateMobileNumber(
      formData.sender_phone,
      'Sender Phone',
      formData.shipment_type,
      true,
    );
    if (senderPhoneError) {
      setError(senderPhoneError);
      return;
    }

    const receiverPhoneError = validateMobileNumber(
      formData.receiver_phone,
      'Receiver Phone',
      formData.shipment_type,
      true,
    );
    if (receiverPhoneError) {
      setError(receiverPhoneError);
      return;
    }

    if (getTrackingMoreCode(formData.service) === 'dpd' && !formData.receiver_pincode?.trim()) {
      setError('Receiver Pincode is required for DPD shipments');
      return;
    }

    if (!formData.num_packages || parseInt(formData.num_packages) <= 0 || isNaN(parseInt(formData.num_packages))) {
      setError('Number of Boxes is required and must be at least 1');
      return;
    }

    const parsedWeight = parseFloat(formData.weight);
    if (!formData.weight || isNaN(parsedWeight) || parsedWeight <= 0) {
      setError('Weight is required and must be greater than 0');
      return;
    }
    const weightInKg =
      weightUnit === 'g'
        ? Math.round((parsedWeight / 1000) * 1000000) / 1000000
        : parsedWeight;
    
    submittingRef.current = true;
    setLoading(true);

    try {
      const res = await shipmentService.createShipment({
        entry_type: 'shipment',
        ...formData,
        receiver_pincode: formData.receiver_pincode?.trim() || null,
        weight: weightInKg,
        num_packages: parseInt(formData.num_packages),
        paid_amount: parseFloat(formData.paid_amount) || 0,
        received_amount: parseFloat(formData.received_amount) || 0,
        miscellaneous_charges: formData.miscellaneous_charges ? (parseFloat(formData.miscellaneous_charges) || 0) : 0,
        source_quote_id: formData.source_quote_id || null
      });
      const resData = res as any;
      notifyShipmentsChanged();
      setCreatedId(resData.data?.tracking_id || resData.tracking_id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create shipment');
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  };

  if (createdId) {
    return (
      <div className="max-w-3xl mx-auto mt-8 bg-white p-12 rounded-3xl border border-gray-100 shadow-sm text-center">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-green-100 mb-6">
          <svg className="h-8 w-8 text-green-600" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
             <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
          </svg>
        </div>
        <h2 className="text-3xl font-bold text-gray-900 mb-3">
          {entryType === 'packing' ? 'Packing Recorded Successfully!' : 'Shipment Created Successfully!'}
        </h2>
        <p className="text-gray-500 mb-8">
          {entryType === 'packing' 
            ? 'The packing revenue has been added directly to your monthly profits.' 
            : 'The customer tracking number has been generated securely.'}
        </p>
        
        <div className="bg-gray-50 rounded-2xl p-8 mb-8 border border-gray-100 inline-block min-w-[300px]">
           <span className="block text-sm font-semibold text-gray-500 uppercase tracking-wider mb-2">
             {entryType === 'packing' ? 'Packing Record ID' : 'Customer Tracking ID'}
           </span>
           <span className="block text-4xl font-mono font-bold text-orange-500 tracking-wider cursor-pointer hover:text-orange-600 transition-colors" 
                 onClick={() => {
                   navigator.clipboard.writeText(createdId);
                   alert('Copied to clipboard'); // In reality, use sonner toast
                 }}>
             {createdId}
           </span>
        </div>

        <div className="flex flex-col items-center gap-4">
          <div className="flex flex-wrap justify-center gap-4">
            <button 
              onClick={() => {
                router.refresh();
                router.push('/admin/dashboard/shipments');
              }}
              className="rounded-xl bg-white px-6 py-3 text-sm font-semibold text-gray-700 border border-gray-200 hover:bg-gray-50 transition-colors"
            >
              Back to Shipments
            </button>
            <button 
              onClick={() => {
                setCreatedId(null);
                setSameAsSender(false);
                setWeightUnit('kg');
                manualOverrideTrackingRef.current = null;
                setDetectedMatches([]);
                setAutoDetectedForTracking(null);
                clearSelectedCustomer();
                setMobileMismatchCustomer(null);
                setCustomerSuggestions([]);
                setFormData((prev) => ({
                  ...prev,
                  official_tracking_id: '',
                  shipment_type: '',
                  medium: '',
                  received_amount: '',
                  paid_amount: '',
                  miscellaneous_charges: '',
                  sender_name: '',
                  sender_phone: '',
                  sender_email: '',
                  sender_address: '',
                  sender_city: 'Hyderabad',
                  sender_pincode: '',
                  weight: '',
                  num_packages: '',
                  ...getCurrentBookedDateTime(),
                }));
              }}
              className="rounded-xl bg-orange-500 px-6 py-3 text-sm font-semibold text-white shadow-sm hover:bg-orange-600 transition-colors"
            >
              {entryType === 'packing' ? 'Record Another Packing' : 'Create Another'}
            </button>
          </div>
          {entryType === 'packing' && formData.sender_phone?.trim() && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() =>
                  openWhatsAppShare(
                    formData.sender_phone,
                    buildPackingCreatedShareMessage(createdId, formData.received_amount, formData.sender_name),
                  )
                }
                className="inline-flex items-center gap-2 rounded-xl bg-[#25D366] px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-[#1fb855] transition-colors"
              >
                <Share2 className="w-4 h-4" />
                Share Receipt to Customer
              </button>
            </div>
          )}
          {entryType === 'shipment' && (
            <div className="flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={() =>
                  openWhatsAppShare(
                    formData.sender_phone,
                    buildShipmentCreatedShareMessage(createdId, formData.sender_name),
                  )
                }
                className="inline-flex items-center gap-2 rounded-xl bg-[#25D366] px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-[#1fb855] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                disabled={!formData.sender_phone?.trim()}
              >
                <Share2 className="w-4 h-4" />
                Share to Sender
              </button>
              <button
                type="button"
                onClick={() =>
                  openWhatsAppShare(
                    formData.receiver_phone,
                    buildShipmentCreatedShareMessage(createdId, formData.receiver_name),
                  )
                }
                className="inline-flex items-center gap-2 rounded-xl bg-[#25D366] px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-[#1fb855] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                disabled={!formData.receiver_phone?.trim()}
              >
                <Share2 className="w-4 h-4" />
                Share to Receiver
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 lg:p-8 space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4">
          <Link href="/admin/dashboard/shipments" className="p-2 hover:bg-gray-100 rounded-full transition-colors">
            <ArrowLeft className="w-5 h-5 text-gray-600" />
          </Link>
          <div>
            <h1 className="text-2xl font-bold text-gray-900">
              {entryType === 'packing' ? 'Record Packing' : 'Create Shipment'}
            </h1>
            <p className="text-sm text-gray-500 mt-1">
              {entryType === 'packing'
                ? 'Record packing charges directly to monthly profit'
                : 'Enter all details to register a new shipment'}
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 text-red-600 border border-red-100 font-medium">
          {error}
        </div>
      )}

      {fetchingQuote && (
        <div className="p-4 rounded-xl bg-blue-50 text-blue-600 border border-blue-100 font-medium flex items-center gap-2">
          <RefreshCw className="w-4 h-4 animate-spin" /> Fetching quote details...
        </div>
      )}

      {fetchingCustomer && (
        <div className="p-4 rounded-xl bg-orange-50 text-orange-700 border border-orange-100 font-medium flex items-center gap-2">
          <RefreshCw className="w-4 h-4 animate-spin" /> Loading saved customer details...
        </div>
      )}

      {customerIdParam && selectedCustomer && !fetchingCustomer && (
        <div className="p-4 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium flex items-center justify-between gap-3">
          <span>
            Pre-filled sender details for <strong>{selectedCustomer.name}</strong> ({selectedCustomer.mobile}).
            {previousRecipients.length > 0 && ` ${previousRecipients.length} previous recipient${previousRecipients.length === 1 ? '' : 's'} available below.`}
          </span>
          <button
            type="button"
            onClick={clearSelectedCustomer}
            className="text-xs font-semibold text-emerald-700 hover:text-emerald-900 underline underline-offset-2 shrink-0 cursor-pointer"
          >
            Unlink
          </button>
        </div>
      )}

      {formData.source_quote_id && !fetchingQuote && (
        <div className="p-4 rounded-xl bg-green-50 text-green-700 border border-green-200 font-medium">
          Creating shipment from Quote #{quoteId}. Upon successful creation, the quote will be automatically Closed.
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        
        {/* Type Selection */}
        <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm">
          <label className="block text-sm font-semibold text-gray-900 uppercase tracking-wider mb-4">
            Type <span className="text-red-500">*</span>
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label
              className={`flex items-center gap-3.5 p-4 rounded-2xl border cursor-pointer transition-all select-none ${
                entryType === 'shipment'
                  ? 'border-orange-500 bg-orange-50/60 ring-1 ring-orange-500 shadow-xs'
                  : 'border-gray-200 hover:border-gray-300 hover:bg-gray-50/50'
              }`}
            >
              <input
                type="radio"
                name="entry_type"
                value="shipment"
                checked={entryType === 'shipment'}
                onChange={() => setEntryType('shipment')}
                className="w-4 h-4 text-orange-500 accent-orange-500 cursor-pointer"
              />
              <div>
                <span className="block font-bold text-gray-900">1. Shipment</span>
                <span className="block text-xs text-gray-500 mt-0.5">
                  Standard shipment with tracking, sender, receiver, and parcel details
                </span>
              </div>
            </label>

            <label
              className={`flex items-center gap-3.5 p-4 rounded-2xl border cursor-pointer transition-all select-none ${
                entryType === 'packing'
                  ? 'border-orange-500 bg-orange-50/60 ring-1 ring-orange-500 shadow-xs'
                  : 'border-gray-200 hover:border-gray-300 hover:bg-gray-50/50'
              }`}
            >
              <input
                type="radio"
                name="entry_type"
                value="packing"
                checked={entryType === 'packing'}
                onChange={() => setEntryType('packing')}
                className="w-4 h-4 text-orange-500 accent-orange-500 cursor-pointer"
              />
              <div>
                <span className="block font-bold text-gray-900">2. Packing</span>
                <span className="block text-xs text-gray-500 mt-0.5">
                  Packing charges only — credited directly into this month&apos;s profits
                </span>
              </div>
            </label>
          </div>
        </div>

        {entryType === 'packing' ? (
          /* Packing Mode: Basic Info (Booked Date, Customer Name, Contact Number) and Financials (Received Amount) */
          <>
            <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm">
              <h2 className="text-lg font-semibold text-gray-900 mb-6">Basic Information</h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Booked Date <span className="text-red-500">*</span>
                  </label>
                  <PremiumDatePicker 
                    value={formData.booked_date} 
                    onChange={(date) => setFormData((prev: any) => ({ ...prev, booked_date: formatDateToYYYYMMDD(date) }))} 
                  />
                </div>

                <div className="relative">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Customer Name
                  </label>
                  <input
                    type="text"
                    name="sender_name"
                    autoComplete="off"
                    value={formData.sender_name}
                    onFocus={() => setActiveAutocompleteField('packing_name')}
                    onBlur={() => setActiveAutocompleteField((prev) => (prev === 'packing_name' ? null : prev))}
                    onKeyDown={(e) => handleCustomerFieldKeyDown(e, 'packing_name')}
                    onChange={handleChange}
                    className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all text-gray-900"
                  />
                  <CustomerSuggestionDropdown
                    open={
                      activeAutocompleteField === 'packing_name' &&
                      formData.sender_name.trim().length >= 1
                    }
                    loading={searchingCustomers}
                    suggestions={customerSuggestions}
                    highlightedIndex={highlightedIndex}
                    onHighlight={setHighlightedIndex}
                    onSelect={applyCustomerSelection}
                  />
                </div>

                <div className="relative">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Contact Number
                  </label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    name="sender_phone"
                    autoComplete="off"
                    value={formData.sender_phone}
                    onFocus={() => setActiveAutocompleteField('packing_phone')}
                    onBlur={() => setActiveAutocompleteField((prev) => (prev === 'packing_phone' ? null : prev))}
                    onKeyDown={(e) => handleCustomerFieldKeyDown(e, 'packing_phone')}
                    onChange={handleChange}
                    className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all text-gray-900"
                  />
                  <CustomerSuggestionDropdown
                    open={
                      activeAutocompleteField === 'packing_phone' &&
                      formData.sender_phone.trim().length >= 1
                    }
                    loading={searchingCustomers}
                    suggestions={customerSuggestions}
                    highlightedIndex={highlightedIndex}
                    onHighlight={setHighlightedIndex}
                    onSelect={applyCustomerSelection}
                  />
                </div>
              </div>
              {!customerIdParam && selectedCustomer && (
                <div className="mt-4">
                  <SelectedCustomerBadge customer={selectedCustomer} onClear={clearSelectedCustomer} />
                </div>
              )}
              <MobileMismatchHint
                matchedCustomer={mobileMismatchCustomer}
                currentSenderName={formData.sender_name}
                onUseSavedCustomer={applyCustomerSelection}
              />
            </div>

            <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm space-y-6">
              <h2 className="text-lg font-semibold text-gray-900">Financials</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Received Amount (₹) <span className="text-red-500">*</span>
                  </label>
                  <input 
                    required 
                    type="text" 
                    inputMode="decimal"
                    name="received_amount" 
                    value={formatIndianNumberString(formData.received_amount)}
                    onChange={handleMoneyChange} 
                    className="w-full rounded-xl border border-emerald-300 px-4 py-2.5 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all text-emerald-600 text-lg font-bold bg-emerald-50/40" 
                  />
                </div>
              </div>

              <div className="p-4 bg-emerald-50/50 rounded-xl flex items-center justify-between border border-emerald-100">
                <div>
                  <span className="block font-semibold text-gray-900">Added to Month&apos;s Profit</span>
                  <span className="text-xs text-gray-500">100% of received packing amount counts as profit</span>
                </div>
                <span className="text-2xl font-bold text-emerald-600">
                  ₹{Number(formData.received_amount) || 0}
                </span>
              </div>
            </div>
          </>
        ) : (
          /* Shipment Mode */
          <>
            {/* Basic Info */}
            <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm">
              <h2 className="text-lg font-semibold text-gray-900 mb-6">Basic Information</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Official Tracking Number <span className="text-red-500">*</span></label>
                  <input required name="official_tracking_id" value={formData.official_tracking_id} onChange={handleChange} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Booked Date <span className="text-red-500">*</span></label>
                  <PremiumDatePicker 
                    value={formData.booked_date} 
                    onChange={(date) => setFormData((prev: any) => ({ ...prev, booked_date: formatDateToYYYYMMDD(date) }))} 
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Booked Time <span className="text-red-500">*</span></label>
                  <PremiumTimePicker 
                    value={formData.booked_time} 
                    onChange={(time: string) => setFormData((prev: any) => ({ ...prev, booked_time: time }))} 
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Shipment Type <span className="text-red-500">*</span></label>
                  <PremiumSelect
                    value={formData.shipment_type}
                    onChange={(value) => {
                      setFormData((prev) => ({
                        ...prev,
                        shipment_type: value,
                        medium: value === 'International' ? 'Air' : prev.medium,
                        sender_phone: sanitizeMobileNumberInput(prev.sender_phone, value),
                        receiver_phone: sanitizeMobileNumberInput(prev.receiver_phone, value),
                      }));
                    }}
                    options={[
                      { label: "Domestic", value: "Domestic" },
                      { label: "International", value: "International" }
                    ]}
                    placeholder="Select Shipment Type..."
                    required
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Estimated Delivery Date <span className="text-red-500">*</span></label>
                  <PremiumDatePicker 
                    value={formData.estimated_delivery} 
                    onChange={(date) => setFormData((prev: any) => ({ ...prev, estimated_delivery: formatDateToYYYYMMDD(date) }))} 
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Service <span className="text-red-500">*</span></label>
                  <PremiumSelect
                    value={formData.service}
                    onChange={(value) => {
                      manualOverrideTrackingRef.current = formData.official_tracking_id.trim() || '__manual__';
                      setAutoDetectedForTracking(null);
                      handleChange({ target: { name: 'service', value } } as any);
                    }}
                    options={dbServices.map(s => ({ label: s.name, value: s.slug }))}
                    placeholder="Select Service..."
                    required
                  />
                  {detectingCarrier && (
                    <p className="mt-1.5 text-xs text-gray-500 flex items-center gap-1.5">
                      <RefreshCw className="w-3 h-3 animate-spin text-orange-500" />
                      <span>Detecting carrier...</span>
                    </p>
                  )}
                  {!detectingCarrier && autoDetectedForTracking === formData.official_tracking_id.trim() && detectedMatches.length > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <Sparkles className="w-3 h-3" />
                        Auto-detected: {detectedMatches.find(m => m.service_slug === formData.service)?.service_name || detectedMatches[0].service_name}
                      </span>
                      {detectedMatches.length > 1 && detectedMatches.map((match) => (
                        <button
                          key={match.courier_code}
                          type="button"
                          onClick={() => {
                            manualOverrideTrackingRef.current = null;
                            setAutoDetectedForTracking(formData.official_tracking_id.trim());
                            handleChange({ target: { name: 'service', value: match.service_slug } } as any);
                          }}
                          className={`px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                            formData.service === match.service_slug
                              ? 'bg-orange-500 text-white border-orange-500'
                              : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-orange-50 hover:border-orange-200'
                          }`}
                        >
                          {match.service_name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Service Through <span className="text-red-500">*</span></label>
                  <PremiumSelect
                    value={formData.service_through}
                    onChange={(value) => handleChange({ target: { name: 'service_through', value } } as any)}
                    options={dbServiceThrough.map(st => ({ label: st.name, value: st.slug }))}
                    placeholder="Select Vendor..."
                    required
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Medium <span className="text-red-500">*</span>
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    <label
                      className={`flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl border cursor-pointer text-sm font-medium transition-all select-none ${
                        formData.medium === 'Surface'
                          ? 'border-orange-500 bg-orange-50/70 text-orange-600 ring-1 ring-orange-500 shadow-xs'
                          : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50 hover:border-gray-300'
                      }`}
                    >
                      <input
                        type="radio"
                        name="medium"
                        value="Surface"
                        checked={formData.medium === 'Surface'}
                        onChange={handleChange}
                        required
                        className="w-4 h-4 text-orange-500 border-gray-300 focus:ring-orange-500 accent-orange-500 cursor-pointer"
                      />
                      <Truck className={`w-4 h-4 ${formData.medium === 'Surface' ? 'text-orange-500' : 'text-gray-400'}`} />
                      <span>Surface</span>
                    </label>
                    <label
                      className={`flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl border cursor-pointer text-sm font-medium transition-all select-none ${
                        formData.medium === 'Air'
                          ? 'border-orange-500 bg-orange-50/70 text-orange-600 ring-1 ring-orange-500 shadow-xs'
                          : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50 hover:border-gray-300'
                      }`}
                    >
                      <input
                        type="radio"
                        name="medium"
                        value="Air"
                        checked={formData.medium === 'Air'}
                        onChange={handleChange}
                        required
                        className="w-4 h-4 text-orange-500 border-gray-300 focus:ring-orange-500 accent-orange-500 cursor-pointer"
                      />
                      <Plane className={`w-4 h-4 ${formData.medium === 'Air' ? 'text-orange-500' : 'text-gray-400'}`} />
                      <span>Air</span>
                    </label>
                  </div>
                </div>
              </div>
            </div>

            {/* Same Contact Details Full-Width Checkbox */}
            <div className="w-full">
              <label
                className={`group flex items-center justify-between p-3.5 sm:px-4 sm:py-3 rounded-2xl border cursor-pointer select-none transition-all duration-200 min-h-[48px] w-full ${
                  sameAsSender
                    ? 'border-orange-400 bg-orange-50/70 text-orange-950 ring-1 ring-orange-400/30 shadow-xs'
                    : 'border-gray-200/90 bg-white text-gray-700 hover:border-orange-200 hover:bg-orange-50/30 hover:text-gray-900 shadow-xs'
                }`}
              >
                <div className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    name="same_contact_details"
                    checked={sameAsSender}
                    onChange={(e) => handleSameAsSenderChange(e.target.checked)}
                    className="sr-only peer"
                  />
                  <div
                    className={`w-5 h-5 rounded-lg border flex items-center justify-center transition-all duration-200 peer-focus-visible:ring-2 peer-focus-visible:ring-orange-500 peer-focus-visible:ring-offset-2 ${
                      sameAsSender
                        ? 'bg-orange-500 border-orange-500 text-white shadow-xs'
                        : 'bg-white border-gray-300 group-hover:border-orange-300'
                    }`}
                  >
                    <Check
                      className={`w-3.5 h-3.5 stroke-[3] transition-transform duration-200 ${
                        sameAsSender ? 'scale-100 opacity-100' : 'scale-50 opacity-0'
                      }`}
                    />
                  </div>
                  <span className="text-sm font-semibold tracking-tight">Same Sender and Receiver Details</span>
                </div>
                <Copy className={`w-4 h-4 ml-4 transition-colors ${sameAsSender ? 'text-orange-500' : 'text-gray-400 group-hover:text-orange-400'}`} />
              </label>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Sender Info */}
              <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm">
                <h2 className="text-lg font-semibold text-gray-900 mb-6">Sender Details</h2>
                {!customerIdParam && (
                  <SelectedCustomerBadge customer={selectedCustomer} onClear={clearSelectedCustomer} />
                )}
                <div className="space-y-4">
                  <div className="relative">
                    <label className="block text-sm font-medium text-gray-700 mb-2">Name <span className="text-red-500">*</span></label>
                    <input
                      required
                      autoComplete="off"
                      name="sender_name"
                      value={formData.sender_name}
                      onFocus={() => setActiveAutocompleteField('sender_name')}
                      onBlur={() => setActiveAutocompleteField((prev) => (prev === 'sender_name' ? null : prev))}
                      onKeyDown={(e) => handleCustomerFieldKeyDown(e, 'sender_name')}
                      onChange={handleChange}
                      className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all"
                    />
                    <CustomerSuggestionDropdown
                      open={
                        activeAutocompleteField === 'sender_name' &&
                        formData.sender_name.trim().length >= 1
                      }
                      loading={searchingCustomers}
                      suggestions={customerSuggestions}
                      highlightedIndex={highlightedIndex}
                      onHighlight={setHighlightedIndex}
                      onSelect={applyCustomerSelection}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="relative">
                      <label className="block text-sm font-medium text-gray-700 mb-2">Phone <span className="text-red-500">*</span></label>
                      <input
                        required
                        type="tel"
                        autoComplete="off"
                        inputMode="tel"
                        maxLength={16}
                        name="sender_phone"
                        value={formData.sender_phone}
                        onFocus={() => setActiveAutocompleteField('sender_phone')}
                        onBlur={() => setActiveAutocompleteField((prev) => (prev === 'sender_phone' ? null : prev))}
                        onKeyDown={(e) => handleCustomerFieldKeyDown(e, 'sender_phone')}
                        onChange={handleChange}
                        className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all"
                      />
                      <CustomerSuggestionDropdown
                        open={
                          activeAutocompleteField === 'sender_phone' &&
                          formData.sender_phone.trim().length >= 1
                        }
                        loading={searchingCustomers}
                        suggestions={customerSuggestions}
                        highlightedIndex={highlightedIndex}
                        onHighlight={setHighlightedIndex}
                        onSelect={applyCustomerSelection}
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Email</label>
                      <input type="email" name="sender_email" value={formData.sender_email} onChange={handleChange} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all" />
                    </div>
                  </div>
                  <MobileMismatchHint
                    matchedCustomer={mobileMismatchCustomer}
                    currentSenderName={formData.sender_name}
                    onUseSavedCustomer={applyCustomerSelection}
                  />
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Address</label>
                    <input name="sender_address" value={formData.sender_address} onChange={handleChange} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all" />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">City <span className="text-red-500">*</span></label>
                      <input required name="sender_city" value={formData.sender_city} onChange={handleChange} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all" />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Pincode</label>
                      <input name="sender_pincode" value={formData.sender_pincode} onChange={handleChange} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all" />
                    </div>
                  </div>


                </div>
              </div>

              {/* Receiver Info */}
              <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm">
                <h2 className="text-lg font-semibold text-gray-900 mb-6">Receiver Details</h2>
                <PreviousRecipientsPanel
                  customerName={selectedCustomer?.name || formData.sender_name}
                  recipients={previousRecipients}
                  selectedRecipientKey={selectedRecipientKey}
                  onSelectRecipient={handleSelectPreviousRecipient}
                />
                <div className="space-y-4">
                  <div className="relative">
                    <label className="block text-sm font-medium text-gray-700 mb-2">Name <span className="text-red-500">*</span></label>
                    <input
                      required
                      autoComplete="off"
                      name="receiver_name"
                      value={formData.receiver_name}
                      onFocus={() => setActiveRecipientField('receiver_name')}
                      onBlur={() => setActiveRecipientField((prev) => (prev === 'receiver_name' ? null : prev))}
                      onKeyDown={(e) => handleRecipientFieldKeyDown(e, 'receiver_name')}
                      onChange={handleChange}
                      className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all"
                    />
                    <RecipientSuggestionDropdown
                      open={
                        activeRecipientField === 'receiver_name' &&
                        formData.receiver_name.trim().length >= 1
                      }
                      loading={searchingRecipients}
                      suggestions={recipientSuggestions}
                      highlightedIndex={highlightedRecipientIndex}
                      onHighlight={setHighlightedRecipientIndex}
                      onSelect={handleSelectPreviousRecipient}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="relative">
                      <label className="block text-sm font-medium text-gray-700 mb-2">Phone <span className="text-red-500">*</span></label>
                      <input
                        required
                        type="tel"
                        autoComplete="off"
                        inputMode="tel"
                        maxLength={16}
                        name="receiver_phone"
                        value={formData.receiver_phone}
                        onFocus={() => setActiveRecipientField('receiver_phone')}
                        onBlur={() => setActiveRecipientField((prev) => (prev === 'receiver_phone' ? null : prev))}
                        onKeyDown={(e) => handleRecipientFieldKeyDown(e, 'receiver_phone')}
                        onChange={handleChange}
                        className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all"
                      />
                      <RecipientSuggestionDropdown
                        open={
                          activeRecipientField === 'receiver_phone' &&
                          formData.receiver_phone.trim().length >= 1
                        }
                        loading={searchingRecipients}
                        suggestions={recipientSuggestions}
                        highlightedIndex={highlightedRecipientIndex}
                        onHighlight={setHighlightedRecipientIndex}
                        onSelect={handleSelectPreviousRecipient}
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Email</label>
                      <input type="email" name="receiver_email" value={formData.receiver_email} onChange={handleChange} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Address</label>
                    <input name="receiver_address" value={formData.receiver_address} onChange={handleChange} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all" />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">City <span className="text-red-500">*</span></label>
                      <input required name="receiver_city" value={formData.receiver_city} onChange={handleChange} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all" />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Pincode
                        {getTrackingMoreCode(formData.service) === 'dpd' && (
                          <>
                            {' '}<span className="text-red-500">*</span>
                            <span className="ml-1.5 text-[11px] font-semibold text-orange-600">(Required for DPD)</span>
                          </>
                        )}
                      </label>
                      <input
                        name="receiver_pincode"
                        required={getTrackingMoreCode(formData.service) === 'dpd'}
                        value={formData.receiver_pincode}
                        onChange={handleChange}
                        className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all"
                      />
                    </div>
                  </div>

                </div>
              </div>
            </div>

            {/* Package & Payment */}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm flex flex-col justify-between">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900 mb-6">Package Details</h2>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 sm:gap-5 mb-4">
                    <div className="sm:col-span-7">
                      <label className="h-10 flex items-end text-xs sm:text-sm font-medium text-gray-700 mb-2">
                        <span>Weight ({weightUnit === 'kg' ? 'Kgs' : 'Grams'}) <span className="text-red-500">*</span></span>
                      </label>
                      <div className="flex items-center gap-2">
                        <input 
                          required 
                          type="number" 
                          step="any" 
                          min="0"
                          name="weight" 
                          value={formData.weight} 
                          onChange={handleChange} 
                          className="min-w-0 flex-1 h-11 rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all text-gray-900" 
                        />
                        <PremiumSelect
                          compact
                          value={weightUnit}
                          onChange={(value) => setWeightUnit(value as 'kg' | 'g')}
                          options={[
                            { label: "Kgs", value: "kg" },
                            { label: "Grams", value: "g" },
                          ]}
                          placeholder="Unit"
                          className="w-[92px] shrink-0"
                          menuClassName="min-w-[128px] right-0"
                        />
                      </div>
                      {weightUnit === 'g' && formData.weight && !isNaN(parseFloat(formData.weight)) && parseFloat(formData.weight) > 0 && (
                        <p className="mt-1.5 text-xs text-gray-500">
                          = {(Math.round((parseFloat(formData.weight) / 1000) * 1000000) / 1000000)} kg
                        </p>
                      )}
                    </div>
                    <div className="sm:col-span-5">
                      <label className="h-10 flex items-end text-xs sm:text-sm font-medium text-gray-700 mb-2">
                        <span>Number of Boxes <span className="text-red-500">*</span></span>
                      </label>
                      <input 
                        required 
                        type="number" 
                        min="1" 
                        name="num_packages" 
                        value={formData.num_packages} 
                        onChange={handleChange} 
                        className="w-full h-11 rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all text-gray-900" 
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs sm:text-sm font-medium text-gray-700 mb-2">Description / Contents</label>
                    <textarea 
                      name="description" 
                      value={formData.description} 
                      onChange={handleChange} 
                      rows={3} 
                      className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all resize-none text-gray-900" 
                    />
                  </div>
                </div>
              </div>

              <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm flex flex-col justify-between">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900 mb-6">Financials</h2>
                  <div className="grid grid-cols-2 gap-4 sm:gap-6 mb-4">
                    <div>
                      <label className="block text-xs sm:text-sm font-medium text-gray-700 mb-2">
                        Received (₹) <span className="text-red-500">*</span>
                      </label>
                      <input 
                        required 
                        type="text" 
                        inputMode="decimal" 
                        name="received_amount" 
                        value={formatIndianNumberString(formData.received_amount)} 
                        onChange={handleMoneyChange} 
                        className="w-full h-11 rounded-xl border border-gray-200 px-3 sm:px-4 py-2.5 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all text-emerald-600 font-semibold bg-emerald-50/50 text-base sm:text-lg" 
                      />
                    </div>
                    <div>
                      <label className="block text-xs sm:text-sm font-medium text-gray-700 mb-2">
                        Paid (₹) <span className="text-red-500">*</span>
                      </label>
                      <input 
                        required 
                        type="text" 
                        inputMode="decimal" 
                        name="paid_amount" 
                        value={formatIndianNumberString(formData.paid_amount)} 
                        onChange={handleMoneyChange} 
                        className="w-full h-11 rounded-xl border border-gray-200 px-3 sm:px-4 py-2.5 focus:border-red-500 focus:ring-1 focus:ring-red-500 outline-none transition-all text-red-600 font-semibold bg-red-50/50 text-base sm:text-lg" 
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6 sm:items-center mb-6">
                    <div>
                      <label className="block text-xs sm:text-sm font-medium text-gray-700">
                        Miscellaneous Charges (₹)
                      </label>
                    </div>
                    <div>
                      <input 
                        type="text" 
                        inputMode="decimal" 
                        name="miscellaneous_charges" 
                        value={formatIndianNumberString(formData.miscellaneous_charges)} 
                        onChange={handleMoneyChange} 
                        className="w-full h-11 rounded-xl border border-gray-200 px-3 sm:px-4 py-2.5 focus:border-amber-500 focus:ring-1 focus:ring-amber-500 outline-none transition-all text-amber-700 font-semibold bg-amber-50/40 text-base sm:text-lg" 
                      />
                    </div>
                  </div>
                </div>
                <div className="p-4 bg-gray-50 rounded-xl flex items-center justify-between border border-gray-100 mt-6">
                   <span className="font-semibold text-gray-700">Estimated Profit</span>
                   <span className="text-2xl font-bold text-gray-900">
                     ₹{((Number(formData.received_amount) || 0) - (Number(formData.paid_amount) || 0) - (Number(formData.miscellaneous_charges) || 0)).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
                   </span>
                </div>
              </div>
            </div>
          </>
        )}

        <div className="flex justify-end pt-4">
          <button 
            type="submit"
            disabled={loading}
            className="flex items-center gap-2 rounded-xl bg-green-600 px-8 py-3 text-sm font-bold text-white shadow-sm hover:bg-green-500 hover:shadow-[0_0_15px_rgba(34,197,94,0.6)] transition-all disabled:opacity-50"
          >
            <Save className="w-5 h-5" />
            {loading ? 'Saving...' : entryType === 'packing' ? 'Save Packing' : 'Save Shipment'}
          </button>
        </div>

      </form>
    </div>
  );
}
