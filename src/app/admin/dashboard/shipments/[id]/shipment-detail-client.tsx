"use client";

import { isCancelledOrReturnedStatus } from '@/lib/courier/normalization';
import { translateCarrierCheckpointText } from '@/lib/courier/checkpoint-translation';
import { getTrackingMode, getTrackingMoreCode, normalizeServiceSlug } from '@/lib/courier/registry';
import {
  DEFAULT_TRACKING_ALERT_THRESHOLDS,
  TrackingAlertThresholds,
  clearSnoozedTrackingAlerts,
  evaluateTrackingAlert,
  getSnoozedAlertKeys,
  isTrackingAlertSnoozed,
  parseTrackingAlertThresholds,
  snoozeTrackingAlertKey,
} from '@/lib/courier/tracking-alerts';
import { TrackingAlertModal, RetrySyncResult } from '@/components/admin/TrackingAlertModal';
import { ProfitDecisionModal } from '@/components/admin/ProfitDecisionModal';
import { SettingsService } from '@/lib/settings-service';

import { useState, useEffect, useRef, useMemo } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { shipmentService } from '@/lib/shipment-service';
import { formatDateTime, formatCurrency, formatDateToYYYYMMDD, formatIndianNumberString } from '@/lib/format';
import {
  getCurrentBusinessDateTimeInput,
  toBusinessDateTimeFields,
  toBusinessTimeInput,
  toBusinessDateInput,
} from '@/lib/datetime';
import { ArrowLeft, Save, MapPin, Clock, Copy, ArchiveRestore, Trash2, Truck, Plane, CheckCircle2, RefreshCw, Share2, Edit3, RotateCcw, X, Check, Sparkles, AlertTriangle, BellOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { PremiumSelect } from "@/components/ui/PremiumSelect";
import { PremiumDatePicker } from "@/components/ui/PremiumDatePicker";
import { PremiumTimePicker } from "@/components/ui/PremiumTimePicker";
import { ServicesApi, ServiceThroughApi, ServiceItem } from '@/lib/services-api';
import {
  sanitizeMobileNumberInput,
  normalizePhoneForDomesticSwitch,
  validateMobileNumber,
} from '@/lib/phone';
import {
  buildStatusUpdateShareMessage,
  openWhatsAppShare,
} from '@/lib/whatsapp-share';
import { useConfirm } from "@/components/ui/confirm-modal";

type PendingProfitAction =
  | { kind: 'pending_review'; statusLabel: string; subtitle?: string }
  | {
      kind: 'add_status';
      statusLabel: string;
      subtitle?: string;
      payload: { status: string; location: string; note: string; occurred_at: string };
    }
  | {
      kind: 'edit_history';
      statusLabel: string;
      subtitle?: string;
      historyId: string;
      payload: { status: string; location: string; occurred_at: string; note: string };
    }
  | { kind: 'undo'; statusLabel: string; subtitle?: string }
  | { kind: 'delete_history'; statusLabel: string; subtitle?: string; historyId: string; statusName: string };

function toComparableTimestampMs(raw: string | Date | undefined | null): number {
  if (!raw) return 0;
  if (raw instanceof Date) return raw.getTime();
  const s = String(raw).trim();
  if (!s) return 0;
  const hasOffset = /(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/.test(s);
  const parsed = new Date(hasOffset ? s : `${s}+05:30`);
  return isNaN(parsed.getTime()) ? new Date(s).getTime() || 0 : parsed.getTime();
}

function getSortedHistoryLatestStatus(
  entries: Array<{ status?: string | null; occurred_at?: string | Date | null; created_at?: string | Date | null }>
): string {
  if (!entries || entries.length === 0) return 'Shipment Created';
  const sorted = [...entries].sort((a, b) => {
    const timeDiff = toComparableTimestampMs(b.occurred_at) - toComparableTimestampMs(a.occurred_at);
    if (timeDiff !== 0) return timeDiff;
    return toComparableTimestampMs(b.created_at) - toComparableTimestampMs(a.created_at);
  });
  return sorted[0]?.status || 'Shipment Created';
}

const STATUS_WORKFLOW = [
  'Shipment Created',
  'Picked Up',
  'Shipment Bagged',
  'Shipment Received',
  'Dispatched',
  'In Transit',
  'At Hub',
  'Out For Delivery',
  'Delivered',
  'Returned',
  'Cancelled'
];

function getOfficialTrackingInfo(service: string, trackingId: string) {
  if (!service || !trackingId) return null;
  const s = service.toLowerCase();
  
  if (s.includes('dhl')) {
    return { name: 'DHL', url: `https://www.dhl.com/in-en/home/tracking.html?tracking-id=${trackingId}&submit=1` };
  }
  if (s.includes('ups')) {
    return { name: 'UPS', url: `https://www.ups.com/track?loc=en_IN&requester=ST/&tracknum=${trackingId}` };
  }
  if (s.includes('fedex')) {
    return { name: 'FedEx', url: `https://www.fedex.com/en-in/tracking.html?trackingnumber=${trackingId}` };
  }
  if (s.includes('delhivery')) {
    return { name: 'Delhivery', url: `https://www.delhivery.com/tracking?id=${trackingId}` };
  }
  if (s.includes('dtdc')) {
    return { name: 'DTDC', url: `https://www.dtdc.com/track-your-shipment/?trkNo=${trackingId}` };
  }
  if (s.includes('united')) {
    return { name: 'United', url: `https://unitedexpress.in/track` };
  }
  
  return null;
}

function getCurrentOccurredAt(): string {
  return getCurrentBusinessDateTimeInput();
}

function getNextStatusUpdate(currentStatus: string) {
  if (!currentStatus) return { status: '', occurred_at: '' };
  const normalized = currentStatus.trim().toLowerCase();
  const currentIndex = STATUS_WORKFLOW.findIndex(s => s.toLowerCase() === normalized);
  const deliveredIndex = STATUS_WORKFLOW.findIndex(s => s.toLowerCase() === 'delivered');
  
  if (currentIndex > -1 && currentIndex < deliveredIndex) {
    return {
      status: STATUS_WORKFLOW[currentIndex + 1],
      occurred_at: '',
    };
  }
  return { status: '', occurred_at: '' };
}

type SavedStatusShare = {
  status: string;
  location: string;
  occurredAt: string;
  note?: string;
};

function isStatusFormComplete(update: {
  status: string;
  location: string;
  occurred_at: string;
}): boolean {
  if (!update.status?.trim() || !update.location?.trim()) return false;
  if (!update.occurred_at?.includes('T')) return false;
  const [datePart, timePart] = update.occurred_at.split('T');
  return Boolean(datePart && timePart?.substring(0, 5));
}

function getShareableStatus(shipment: {
  history?: any[];
  current_location?: string | null;
}): SavedStatusShare | null {
  const latest = shipment.history?.[0];
  if (!latest?.status || !latest?.occurred_at) return null;

  const location =
    latest.location?.trim() ||
    shipment.current_location?.trim() ||
    '';

  const occurredAt =
    typeof latest.occurred_at === 'string'
      ? latest.occurred_at
      : latest.occurred_at.toISOString();

  const { date, time } = toBusinessDateTimeFields(occurredAt);

  return {
    status: latest.status,
    location,
    occurredAt: `${date}T${time}:00`,
    note: latest.note ? translateCarrierCheckpointText(latest.note) : undefined,
  };
}

export function ShipmentDetailClient({ shipmentId, initialData }: { shipmentId: string, initialData: any }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const confirm = useConfirm();
  const [shipment, setShipment] = useState(initialData);
  const [formData, setFormData] = useState<any>({ 
    ...initialData,
    miscellaneous_charges: (initialData.miscellaneous_charges && Number(initialData.miscellaneous_charges) > 0) ? initialData.miscellaneous_charges : '',
    estimated_delivery: initialData.estimated_delivery ? toBusinessDateInput(initialData.estimated_delivery) : '',
    booked_time: initialData.booked_date ? toBusinessTimeInput(initialData.booked_date) : ''
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [syncing, setSyncing] = useState(false);
  
  const [isEditing, setIsEditing] = useState(false);
  const [isEditingFinancials, setIsEditingFinancials] = useState(false);
  const [savingFinancials, setSavingFinancials] = useState(false);
  
  // Status Update state
  const [statusUpdate, setStatusUpdate] = useState(() => ({
    status: getNextStatusUpdate(initialData.current_status).status,
    location: '',
    note: '',
    occurred_at: '',
  }));
  const [dbServices, setDbServices] = useState<ServiceItem[]>([]);
  const [dbServiceThrough, setDbServiceThrough] = useState<ServiceItem[]>([]);

  // Live carrier auto-detect state (Edit mode only)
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
  const hasEditedTrackingIdRef = useRef(false);
  const manualOverrideTrackingRef = useRef<string | null>(null);
  const detectSeqRef = useRef(0);
  const officialTrackingInputRef = useRef<HTMLInputElement>(null);
  const syncingRef = useRef(false);

  // Tracking warning alert state
  const [alertThresholds, setAlertThresholds] = useState<TrackingAlertThresholds>(
    DEFAULT_TRACKING_ALERT_THRESHOLDS
  );
  const [snoozedKeys, setSnoozedKeys] = useState<Set<string>>(() => new Set());
  const [alertsReady, setAlertsReady] = useState(false);
  const [alertModalOpen, setAlertModalOpen] = useState(false);
  const [noUpdatesPrompt, setNoUpdatesPrompt] = useState<{
    statusText: string;
    skipped?: boolean;
    reason?: string;
  } | null>(null);
  const hasAutoOpenedAlertRef = useRef(false);

  // Profit confirmation dialog state (Returned / Cancelled)
  const [pendingProfitAction, setPendingProfitAction] = useState<PendingProfitAction | null>(null);
  const [profitDecisionBusy, setProfitDecisionBusy] = useState(false);
  const [profitDecisionError, setProfitDecisionError] = useState<string | null>(null);
  const dismissedPendingVersionRef = useRef<number | null>(null);

  // Edit Status modal state
  const [editingHistoryItem, setEditingHistoryItem] = useState<any | null>(null);
  const [editStatusForm, setEditStatusForm] = useState({
    status: '',
    location: '',
    date: '',
    time: '',
    note: ''
  });
  const [editLoading, setEditLoading] = useState(false);

  const isInitialSame = Boolean(
    shipment.sender_name &&
    shipment.receiver_name &&
    shipment.sender_name.trim().toLowerCase() === shipment.receiver_name.trim().toLowerCase() &&
    shipment.sender_phone &&
    shipment.receiver_phone &&
    shipment.sender_phone.trim() === shipment.receiver_phone.trim()
  );
  const [sameAsSender, setSameAsSender] = useState(isInitialSame);
  const isDelivered = shipment.current_status === 'Delivered';
  const shareableStatus = getShareableStatus(shipment);
  
  useEffect(() => {
    const nextUpdate = getNextStatusUpdate(shipment.current_status);
    setStatusUpdate((prev) => ({
      ...prev,
      status: nextUpdate.status,
      occurred_at: nextUpdate.occurred_at,
    }));
  }, [shipment.current_status]);

  // Layout refs and dynamic height calculation for Timeline card
  const leftColRef = useRef<HTMLDivElement>(null);
  const updateStatusRef = useRef<HTMLDivElement>(null);
  const timelineCardRef = useRef<HTMLDivElement>(null);
  const [timelineHeight, setTimelineHeight] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    shipmentService.getShipment(shipmentId)
      .then((fresh: any) => {
        if (!active || !fresh) return;
        setShipment(fresh);
        if (!isEditing && !isEditingFinancials) {
          setFormData((prev: any) => ({
            ...prev,
            ...fresh,
            estimated_delivery: fresh.estimated_delivery ? toBusinessDateInput(fresh.estimated_delivery) : '',
            miscellaneous_charges:
              fresh.miscellaneous_charges && Number(fresh.miscellaneous_charges) > 0
                ? fresh.miscellaneous_charges
                : '',
            booked_time: fresh.booked_date ? toBusinessTimeInput(fresh.booked_date) : '',
          }));
        }
      })
      .catch(() => {
        // Keep SSR initialData if silent background sync fails
      });
    return () => {
      active = false;
    };
    // Intentionally run once on mount to bypass stale Next.js Client Router Cache
  }, [shipmentId]);

  useEffect(() => {
    const syncSnoozed = () => setSnoozedKeys(getSnoozedAlertKeys());
    syncSnoozed();
    window.addEventListener('ksr-tracking-alerts-snoozed', syncSnoozed);
    window.addEventListener('ksr-alerts-updated', syncSnoozed);
    Promise.all([
      ServicesApi.getServices().catch(() => []),
      ServiceThroughApi.getItems().catch(() => []),
      SettingsService.getSettings().catch(() => ({})),
    ]).then(([s, st, settings]) => {
      if (Array.isArray(s)) setDbServices(s.filter(i => i.is_enabled));
      if (Array.isArray(st)) setDbServiceThrough(st.filter(i => i.is_enabled));
      if (settings && typeof settings === 'object') {
        setAlertThresholds(parseTrackingAlertThresholds(settings as Record<string, string>));
      }
    }).finally(() => {
      setAlertsReady(true);
    });
    return () => {
      window.removeEventListener('ksr-tracking-alerts-snoozed', syncSnoozed);
      window.removeEventListener('ksr-alerts-updated', syncSnoozed);
    };
  }, []);

  useEffect(() => {
    const action = searchParams.get('action');
    if (!action || isDelivered) return;

    if (action === 'edit-carrier') {
      hasAutoOpenedAlertRef.current = true;
      setIsEditing(true);
      setTimeout(() => {
        officialTrackingInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        officialTrackingInputRef.current?.focus();
      }, 120);
    } else if (action === 'manual-update') {
      hasAutoOpenedAlertRef.current = true;
      setTimeout(() => {
        updateStatusRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
    }
  }, [searchParams, isDelivered]);

  const shipmentAlert = useMemo(
    () => (alertsReady ? evaluateTrackingAlert(shipment, alertThresholds) : null),
    [alertsReady, shipment, alertThresholds]
  );

  useEffect(() => {
    if (!alertsReady || hasAutoOpenedAlertRef.current) return;
    if (shipmentAlert && !isTrackingAlertSnoozed(shipmentAlert, snoozedKeys)) {
      hasAutoOpenedAlertRef.current = true;
      setAlertModalOpen(true);
    }
  }, [alertsReady, shipmentAlert, snoozedKeys]);

  const currentModalProfit = useMemo(() => {
    if (shipment.profit_decision === 'zero') return 0;
    if (shipment.profit !== undefined && shipment.profit !== null) {
      return Number(shipment.profit) || 0;
    }
    const received = parseFloat(String(formData.received_amount ?? shipment.received_amount ?? 0).replace(/,/g, '')) || 0;
    const paid = parseFloat(String(formData.paid_amount ?? shipment.paid_amount ?? 0).replace(/,/g, '')) || 0;
    const misc = parseFloat(String(formData.miscellaneous_charges ?? shipment.miscellaneous_charges ?? 0).replace(/,/g, '')) || 0;
    return Math.round((received - paid - misc) * 100) / 100;
  }, [formData.received_amount, formData.paid_amount, formData.miscellaneous_charges, shipment]);

  useEffect(() => {
    if (
      shipment?.profit_decision === 'pending' &&
      isCancelledOrReturnedStatus(shipment?.current_status) &&
      !pendingProfitAction &&
      dismissedPendingVersionRef.current !== shipment.version
    ) {
      setProfitDecisionError(null);
      setPendingProfitAction({
        kind: 'pending_review',
        statusLabel: shipment.current_status,
      });
    }
  }, [shipment?.id, shipment?.version, shipment?.profit_decision, shipment?.current_status, pendingProfitAction]);

  useEffect(() => {
    if (!isEditing || isDelivered || !hasEditedTrackingIdRef.current) return;

    const trimmed = String(formData.official_tracking_id || '').trim();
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

    const seq = ++detectSeqRef.current;
    const timer = setTimeout(async () => {
      setDetectingCarrier(true);
      try {
        const res = await shipmentService.detectCarrier(trimmed);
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
          setFormData((prev: any) => ({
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
  }, [formData.official_tracking_id, isEditing, isDelivered, dbServices]);

  useEffect(() => {
    const calculateTimelineHeight = () => {
      if (typeof window === 'undefined') return;
      // Below 1280px (xl breakpoint), cards stack into single column
      if (window.innerWidth < 1280) {
        setTimelineHeight(null);
        return;
      }

      if (!leftColRef.current) return;

      const leftHeight = leftColRef.current.offsetHeight || 
        Array.from(leftColRef.current.children).reduce((acc, el) => acc + (el as HTMLElement).offsetHeight, 0);
      
      const updateHeight = updateStatusRef.current ? updateStatusRef.current.offsetHeight : 0;
      const gap = updateHeight > 0 ? 24 : 0; // gap-6 (1.5rem = 24px)
      const available = leftHeight - updateHeight - gap;

      if (available > 200) {
        setTimelineHeight(Math.round(available));
      }
    };

    calculateTimelineHeight();
    const animId = requestAnimationFrame(calculateTimelineHeight);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        calculateTimelineHeight();
      });

      if (leftColRef.current) observer.observe(leftColRef.current);
      if (updateStatusRef.current) observer.observe(updateStatusRef.current);
    }

    window.addEventListener('resize', calculateTimelineHeight);

    return () => {
      cancelAnimationFrame(animId);
      if (observer) observer.disconnect();
      window.removeEventListener('resize', calculateTimelineHeight);
    };
  }, [shipment, isEditing, isEditingFinancials, isDelivered, shareableStatus]);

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

    const handleSameAsSenderChange = (checked: boolean) => {
    if (!isEditing || isDelivered) return;
    setSameAsSender(checked);
    if (checked) {
      setFormData((prev: any) => ({
        ...prev,
        receiver_name: prev.sender_name || '',
        receiver_phone: prev.sender_phone || '',
        receiver_email: prev.sender_email || prev.receiver_email || '',
      }));
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name } = e.target;
    let value = e.target.value;
    if (name === 'official_tracking_id') {
      hasEditedTrackingIdRef.current = true;
    }
    if (e.target.type === 'number') {
      if (value.length > 1 && value.startsWith('0') && !value.startsWith('0.')) {
        value = value.replace(/^0+/, '');
        if (value === '') value = '0';
      }
    } else if (name === 'sender_phone' || name === 'receiver_phone') {
      value = sanitizeMobileNumberInput(
        value,
        formData.shipment_type || shipment?.shipment_type,
      );
    }
    setFormData((prev: any) => {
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
  };

  const handleStatusChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setStatusUpdate((prev: any) => ({ ...prev, [e.target.name]: e.target.value }));
  };

  const getSavedStatusShareMessage = (recipientName?: string) => {
    if (!shareableStatus) return '';
    return buildStatusUpdateShareMessage({
      trackingId: shipment.tracking_id,
      status: shareableStatus.status,
      location: shareableStatus.location,
      occurredAt: shareableStatus.occurredAt,
      note: shareableStatus.note,
      recipientName,
    });
  };

  const handleShareStatusToSender = () => {
    if (!shareableStatus) return;
    openWhatsAppShare(formData.sender_phone, getSavedStatusShareMessage(formData.sender_name));
  };

  const handleShareStatusToReceiver = () => {
    if (!shareableStatus) return;
    openWhatsAppShare(formData.receiver_phone, getSavedStatusShareMessage(formData.receiver_name));
  };

  const canSubmitStatusUpdate = isStatusFormComplete(statusUpdate);
  const canShareStatusUpdate = shareableStatus !== null;
  const trackingMode = getTrackingMode(shipment.service);
  const canSyncCourierTracking = trackingMode === 'delhivery_direct' || trackingMode === 'trackingmore';

  const notifyShipmentsChanged = () => {
    try {
      sessionStorage.setItem('ksr_shipments_need_refresh', 'true');
      window.dispatchEvent(new CustomEvent('ksr-shipment-updated'));
    } catch {}
    router.refresh();
  };

  const handleSaveFinancials = async (e?: React.MouseEvent | React.FormEvent) => {
    if (e) e.preventDefault();
    setError('');
    setSuccess('');

    const parseMoney = (val: any) => {
      if (val === undefined || val === null || val === '') return 0;
      const clean = String(val).replace(/,/g, '').trim();
      const num = parseFloat(clean);
      return isNaN(num) ? 0 : num;
    };

    const receivedNum = parseMoney(formData.received_amount);
    const paidNum = parseMoney(formData.paid_amount);
    const miscNum = parseMoney(formData.miscellaneous_charges);

    if (receivedNum < 0 || paidNum < 0 || miscNum < 0) {
      setError('Financial amounts cannot be negative.');
      return;
    }

    setSavingFinancials(true);
    try {
      const res = await shipmentService.updateFinancials(shipmentId, {
        received_amount: receivedNum,
        paid_amount: paidNum,
        miscellaneous_charges: miscNum,
        version: shipment.version
      }) as any;

      const updated = res.data || res;

      setShipment((prev: any) => ({
        ...prev,
        ...updated,
        history: updated.history || prev.history || []
      }));
      setFormData((prev: any) => ({
        ...prev,
        received_amount: updated.received_amount,
        paid_amount: updated.paid_amount,
        miscellaneous_charges: (updated.miscellaneous_charges && Number(updated.miscellaneous_charges) > 0) ? updated.miscellaneous_charges : '',
        profit: updated.profit,
        version: updated.version,
      }));
      setIsEditingFinancials(false);
      setSuccess('Financial details and profit updated successfully');
      notifyShipmentsChanged();
    } catch (err: unknown) {
      setError((err as Error).message || 'Failed to update financials');
    } finally {
      setSavingFinancials(false);
    }
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!formData.estimated_delivery) {
      setError('Estimated Delivery Date is required');
      return;
    }

    if (!formData.official_tracking_id || !formData.official_tracking_id.trim()) {
      setError('Official Tracking Number is required');
      return;
    }

    const effectiveShipmentType = formData.shipment_type || shipment?.shipment_type || 'Domestic';
    const normalizedSenderPhone =
      effectiveShipmentType === 'Domestic'
        ? normalizePhoneForDomesticSwitch(String(formData.sender_phone || ''))
        : sanitizeMobileNumberInput(String(formData.sender_phone || ''), effectiveShipmentType);
    const normalizedReceiverPhone =
      effectiveShipmentType === 'Domestic'
        ? normalizePhoneForDomesticSwitch(String(formData.receiver_phone || ''))
        : sanitizeMobileNumberInput(String(formData.receiver_phone || ''), effectiveShipmentType);

    const senderPhoneError = validateMobileNumber(
      normalizedSenderPhone,
      'Sender Phone',
      effectiveShipmentType,
      true,
    );
    if (senderPhoneError) {
      setError(senderPhoneError);
      return;
    }

    const receiverPhoneError = validateMobileNumber(
      normalizedReceiverPhone,
      'Receiver Phone',
      effectiveShipmentType,
      true,
    );
    if (receiverPhoneError) {
      setError(receiverPhoneError);
      return;
    }

    if (getTrackingMoreCode(formData.service) === 'dpd' && !String(formData.receiver_pincode || '').trim()) {
      setError('Receiver Pincode is required for DPD shipments');
      return;
    }

    setLoading(true);

    try {
      const { booked_date, booked_time, ...submitData } = formData as any;
      let finalBookedDate = shipment.booked_date;
      if (booked_date && booked_time) {
        const dateStr = booked_date.split('T')[0];
        finalBookedDate = new Date(`${dateStr}T${booked_time}:00`).toISOString();
      }

      const updated = await shipmentService.updateShipment(shipmentId, {
        ...submitData,
        sender_phone: normalizedSenderPhone,
        receiver_phone: normalizedReceiverPhone,
        official_tracking_id: formData.official_tracking_id.trim(),
        booked_date: finalBookedDate,
        weight: formData.weight ? parseFloat(formData.weight) : null,
        num_packages: parseInt(formData.num_packages) || 1,
        paid_amount: parseFloat(formData.paid_amount) || 0,
        received_amount: parseFloat(formData.received_amount) || 0,
        miscellaneous_charges: formData.miscellaneous_charges ? (parseFloat(formData.miscellaneous_charges) || 0) : 0,
        version: shipment.version // OCC
      }) as any;
      
      setShipment((prev: any) => ({
        ...prev,
        ...updated,
        history: updated.history || prev.history || []
      }));
      setFormData((prev: any) => ({
        ...prev,
        ...updated,
        booked_time: updated.booked_date ? toBusinessTimeInput(updated.booked_date) : prev.booked_time
      }));
      setIsEditing(false);
      hasEditedTrackingIdRef.current = false;
      manualOverrideTrackingRef.current = null;
      setDetectedMatches([]);
      setAutoDetectedForTracking(null);
      setSuccess('Shipment details updated successfully');
      notifyShipmentsChanged();
    } catch (err: unknown) {
      setError((err as Error).message || 'Failed to update shipment');
      if ((err as Error).message?.includes('refresh')) {
        // Automatically fetch latest if OCC conflict? We can just ask them to refresh manually or we can trigger it.
      }
    } finally {
      setLoading(false);
    }
  };

  const executeStatusUpdate = async (
    submittedUpdate: { status: string; location: string; note: string; occurred_at: string },
    profitDecision?: 'zero' | 'keep'
  ) => {
    setError('');
    setSuccess('');
    setLoading(true);

    try {
      const res = await shipmentService.updateStatus(shipmentId, {
        ...submittedUpdate,
        version: shipment.version,
        ...(profitDecision ? { profit_decision: profitDecision } : {}),
      });

      const resData = res as any;
      const newShipment = {
        ...resData.shipment,
        history: [resData.history, ...(shipment.history || [])]
      };
      setShipment(newShipment);
      setFormData((prev: any) => ({ ...prev, ...newShipment }));
      setSuccess('Status updated successfully. You can now share this update with the sender or receiver.');
      notifyShipmentsChanged();

      const nextUpdate = getNextStatusUpdate(resData.shipment.current_status);
      setStatusUpdate({
        status: nextUpdate.status,
        location: '',
        note: '',
        occurred_at: nextUpdate.occurred_at,
      });
    } catch (err: unknown) {
      setError((err as Error).message || 'Failed to update status');
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const handleStatusUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmitStatusUpdate) {
      setError('Please fill in status, location, update date, and update time.');
      return;
    }

    const submittedUpdate = { ...statusUpdate };
    const simulatedLatestStatus = getSortedHistoryLatestStatus([
      ...(shipment.history || []),
      { status: submittedUpdate.status, occurred_at: submittedUpdate.occurred_at, created_at: new Date() },
    ]);
    const isAlreadyDecided = shipment.profit_decision === 'zero' || shipment.profit_decision === 'keep';

    if (isCancelledOrReturnedStatus(simulatedLatestStatus) && !isAlreadyDecided) {
      setProfitDecisionError(null);
      setPendingProfitAction({
        kind: 'add_status',
        statusLabel: simulatedLatestStatus,
        payload: submittedUpdate,
      });
      return;
    }

    await executeStatusUpdate(submittedUpdate).catch(() => {});
  };

  const executeUndoStatus = async (profitDecision?: 'zero' | 'keep') => {
    setError('');
    setSuccess('');
    setLoading(true);

    try {
      const res = await shipmentService.undoStatus(shipmentId, profitDecision) as any;
      const updatedShipment = res.data || res;
      setShipment(updatedShipment);
      setFormData((prev: any) => ({
        ...prev,
        ...updatedShipment,
        estimated_delivery: updatedShipment.estimated_delivery ? toBusinessDateInput(updatedShipment.estimated_delivery) : prev.estimated_delivery,
        booked_time: updatedShipment.booked_date ? toBusinessTimeInput(updatedShipment.booked_date) : prev.booked_time
      }));
      setSuccess(`Status update undone. Shipment reverted to "${updatedShipment.current_status}".`);
      notifyShipmentsChanged();

      const nextUpdate = getNextStatusUpdate(updatedShipment.current_status);
      setStatusUpdate({
        status: nextUpdate.status,
        location: '',
        note: '',
        occurred_at: nextUpdate.occurred_at,
      });
    } catch (err: unknown) {
      setError((err as Error).message || 'Failed to undo status update');
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const handleUndoStatus = async () => {
    if (!shipment.history || shipment.history.length <= 1) {
      setError('Cannot undo the initial shipment creation status.');
      return;
    }

    const latest = shipment.history[0];
    const previous = shipment.history[1];
    const remainingLatestStatus = previous?.status || 'Shipment Created';
    const isAlreadyDecided = shipment.profit_decision === 'zero' || shipment.profit_decision === 'keep';

    if (isCancelledOrReturnedStatus(remainingLatestStatus) && !isAlreadyDecided) {
      setProfitDecisionError(null);
      setPendingProfitAction({
        kind: 'undo',
        statusLabel: remainingLatestStatus,
        subtitle: `Undoing "${latest.status}" will revert this shipment to "${remainingLatestStatus}". Confirm whether to set profit to ₹0 or keep the current profit.`,
      });
      return;
    }

    const confirmMessage = `Are you sure you want to undo the status update "${latest.status}"? The shipment status will revert to "${previous.status}".`;
    
    if (!(await confirm({
      title: 'Undo Status Update',
      message: confirmMessage,
      confirmText: 'Undo Update',
      cancelText: 'Cancel'
    }))) {
      return;
    }

    await executeUndoStatus().catch(() => {});
  };

  const executeDeleteStatus = async (
    historyId: string,
    statusName: string,
    profitDecision?: 'zero' | 'keep'
  ) => {
    setError('');
    setSuccess('');
    setLoading(true);

    try {
      const res = await shipmentService.deleteStatusHistory(shipmentId, historyId, profitDecision) as any;
      const updatedShipment = res.data || res;
      setShipment(updatedShipment);
      setFormData((prev: any) => ({
        ...prev,
        ...updatedShipment,
        estimated_delivery: updatedShipment.estimated_delivery ? toBusinessDateInput(updatedShipment.estimated_delivery) : prev.estimated_delivery,
        booked_time: updatedShipment.booked_date ? toBusinessTimeInput(updatedShipment.booked_date) : prev.booked_time
      }));
      setSuccess(`Status entry "${statusName}" deleted successfully.`);
      notifyShipmentsChanged();

      const nextUpdate = getNextStatusUpdate(updatedShipment.current_status);
      setStatusUpdate({
        status: nextUpdate.status,
        location: '',
        note: '',
        occurred_at: nextUpdate.occurred_at,
      });
    } catch (err: unknown) {
      setError((err as Error).message || 'Failed to delete status entry');
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteStatus = async (historyId: string, statusName: string) => {
    if (!shipment.history || shipment.history.length <= 1) {
      setError('Cannot delete the initial shipment creation status.');
      return;
    }

    const remainingHistory = (shipment.history || []).filter((evt: any) => evt.id !== historyId);
    const remainingLatestStatus = getSortedHistoryLatestStatus(remainingHistory);
    const isAlreadyDecided = shipment.profit_decision === 'zero' || shipment.profit_decision === 'keep';

    if (isCancelledOrReturnedStatus(remainingLatestStatus) && !isAlreadyDecided) {
      setProfitDecisionError(null);
      setPendingProfitAction({
        kind: 'delete_history',
        historyId,
        statusName,
        statusLabel: remainingLatestStatus,
        subtitle: `Deleting "${statusName}" leaves this shipment at "${remainingLatestStatus}". Confirm whether to set profit to ₹0 or keep the current profit.`,
      });
      return;
    }

    if (!(await confirm({
      title: 'Delete Status Entry',
      message: `Are you sure you want to delete the status entry "${statusName}" from the timeline?`,
      confirmText: 'Delete Entry',
      cancelText: 'Cancel'
    }))) {
      return;
    }

    await executeDeleteStatus(historyId, statusName).catch(() => {});
  };

  const handleStartEditStatus = (event: any) => {
    const occurredAt = typeof event.occurred_at === 'string' ? event.occurred_at : new Date(event.occurred_at).toISOString();
    const { date, time } = toBusinessDateTimeFields(occurredAt);
    setEditStatusForm({
      status: event.status || '',
      location: event.location || '',
      date,
      time,
      note: event.note || ''
    });
    setEditingHistoryItem(event);
  };

  const executeSaveEditStatus = async (
    historyId: string,
    payload: { status: string; location: string; occurred_at: string; note: string },
    profitDecision?: 'zero' | 'keep'
  ) => {
    setError('');
    setSuccess('');
    setEditLoading(true);

    try {
      const res = await shipmentService.editStatus(shipmentId, historyId, {
        ...payload,
        version: shipment.version,
        ...(profitDecision ? { profit_decision: profitDecision } : {}),
      }) as any;

      const updatedShipment = res.data || res;
      setShipment(updatedShipment);
      setFormData((prev: any) => ({
        ...prev,
        ...updatedShipment,
        estimated_delivery: updatedShipment.estimated_delivery ? toBusinessDateInput(updatedShipment.estimated_delivery) : prev.estimated_delivery,
        booked_time: updatedShipment.booked_date ? toBusinessTimeInput(updatedShipment.booked_date) : prev.booked_time
      }));
      setSuccess('Status entry updated successfully.');
      notifyShipmentsChanged();
      setEditingHistoryItem(null);

      const nextUpdate = getNextStatusUpdate(updatedShipment.current_status);
      setStatusUpdate({
        status: nextUpdate.status,
        location: '',
        note: '',
        occurred_at: nextUpdate.occurred_at,
      });
    } catch (err: unknown) {
      setError((err as Error).message || 'Failed to edit status');
      throw err;
    } finally {
      setEditLoading(false);
    }
  };

  const handleSaveEditStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingHistoryItem) return;

    if (!editStatusForm.status?.trim() || !editStatusForm.location?.trim() || !editStatusForm.date || !editStatusForm.time) {
      setError('Please fill in status, location, date, and time.');
      return;
    }

    const occurred_at = `${editStatusForm.date}T${editStatusForm.time}:00`;
    const payload = {
      status: editStatusForm.status,
      location: editStatusForm.location,
      occurred_at,
      note: editStatusForm.note,
    };

    const simulatedHistory = (shipment.history || []).map((evt: any) =>
      evt.id === editingHistoryItem.id
        ? { ...evt, status: payload.status, occurred_at: payload.occurred_at }
        : evt
    );
    const simulatedLatestStatus = getSortedHistoryLatestStatus(simulatedHistory);
    const isAlreadyDecided = shipment.profit_decision === 'zero' || shipment.profit_decision === 'keep';

    if (isCancelledOrReturnedStatus(simulatedLatestStatus) && !isAlreadyDecided) {
      setProfitDecisionError(null);
      setPendingProfitAction({
        kind: 'edit_history',
        historyId: editingHistoryItem.id,
        statusLabel: simulatedLatestStatus,
        payload,
      });
      return;
    }

    await executeSaveEditStatus(editingHistoryItem.id, payload).catch(() => {});
  };

  const handleConfirmProfitDecision = async (decision: 'zero' | 'keep') => {
    if (!pendingProfitAction || profitDecisionBusy) return;
    setProfitDecisionBusy(true);
    setProfitDecisionError(null);

    try {
      if (pendingProfitAction.kind === 'pending_review') {
        const res = await shipmentService.decideProfit(shipmentId, decision, shipment.version) as any;
        const updatedShipment = res.data || res;
        setShipment(updatedShipment);
        setFormData((prev: any) => ({
          ...prev,
          ...updatedShipment,
          estimated_delivery: updatedShipment.estimated_delivery ? toBusinessDateInput(updatedShipment.estimated_delivery) : prev.estimated_delivery,
          booked_time: updatedShipment.booked_date ? toBusinessTimeInput(updatedShipment.booked_date) : prev.booked_time,
        }));
        setSuccess(
          decision === 'zero'
            ? 'Profit confirmed and set to ₹0.'
            : `Profit confirmed and kept at ${formatCurrency(updatedShipment.profit || 0)}.`
        );
        notifyShipmentsChanged();
      } else if (pendingProfitAction.kind === 'add_status') {
        await executeStatusUpdate(pendingProfitAction.payload, decision);
      } else if (pendingProfitAction.kind === 'edit_history') {
        await executeSaveEditStatus(pendingProfitAction.historyId, pendingProfitAction.payload, decision);
      } else if (pendingProfitAction.kind === 'undo') {
        await executeUndoStatus(decision);
      } else if (pendingProfitAction.kind === 'delete_history') {
        await executeDeleteStatus(pendingProfitAction.historyId, pendingProfitAction.statusName, decision);
      }
      setPendingProfitAction(null);
    } catch (err: unknown) {
      setProfitDecisionError((err as Error).message || 'Failed to save profit decision');
    } finally {
      setProfitDecisionBusy(false);
    }
  };

  const handleEditStatusFromProfitModal = () => {
    const action = pendingProfitAction;
    if (action?.kind === 'pending_review') {
      dismissedPendingVersionRef.current = shipment.version ?? null;
    }
    setPendingProfitAction(null);
    setProfitDecisionError(null);

    if (action?.kind === 'edit_history') {
      return;
    }

    if (
      (action?.kind === 'pending_review' || action?.kind === 'undo' || action?.kind === 'delete_history') &&
      shipment.history &&
      shipment.history.length > 0
    ) {
      handleStartEditStatus(shipment.history[0]);
      return;
    }

    setTimeout(() => {
      updateStatusRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 100);
  };

  const handleCancelProfitModal = () => {
    if (pendingProfitAction?.kind === 'pending_review') {
      dismissedPendingVersionRef.current = shipment.version ?? null;
    }
    setPendingProfitAction(null);
    setProfitDecisionError(null);
  };

  const handleCustomerUpdateSave = async () => {
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const res = await shipmentService.updateCustomerUpdate(shipmentId, {
        customer_update: formData.customer_update,
        version: shipment.version
      });
      const resData = res as any;
      setShipment((prev: any) => ({
        ...prev,
        ...resData,
        history: resData.history || prev.history || []
      }));
      setFormData((prev: any) => ({ ...prev, ...resData }));
      setSuccess('Customer update saved successfully');
      notifyShipmentsChanged();
    } catch (err: unknown) {
      setError((err as Error).message || 'Failed to save customer update');
    } finally {
      setLoading(false);
    }
  };

  const handleArchiveToggle = async () => {
    if (!(await confirm(`Are you sure you want to ${shipment.is_active ? 'archive' : 'unarchive'} this shipment?`))) return;
    
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const updated = await shipmentService.archiveShipment(shipmentId, !shipment.is_active);
      const updatedData = updated as any;
      setShipment((prev: any) => ({ ...prev, is_active: updatedData.is_active }));
      setSuccess(`Shipment ${updatedData.is_active ? 'unarchived' : 'archived'} successfully`);
      notifyShipmentsChanged();
    } catch (err: unknown) {
      setError((err as Error).message || 'Failed to archive shipment');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!(await confirm("Are you sure you want to permanently delete this shipment? This action cannot be undone."))) return;
    try {
      setLoading(true);
      await shipmentService.deleteShipment(shipmentId);
      notifyShipmentsChanged();
      router.push('/admin/dashboard/shipments');
    } catch (err: unknown) {
      alert((err as Error).message || 'Failed to delete shipment');
      setLoading(false);
    }
  };

  const refreshData = async (preserveSuccessMsg: boolean | React.MouseEvent = false) => {
    const shouldPreserve = preserveSuccessMsg === true;
    try {
      if (!shouldPreserve) setError('');
      setLoading(true);
      const data = await shipmentService.getShipment(shipmentId);
      setShipment(data);
      const dataToSpread = data as any;
      setFormData({
        ...dataToSpread,
        estimated_delivery: dataToSpread.estimated_delivery ? toBusinessDateInput(dataToSpread.estimated_delivery) : '',
        miscellaneous_charges: (dataToSpread.miscellaneous_charges && Number(dataToSpread.miscellaneous_charges) > 0) ? dataToSpread.miscellaneous_charges : '',
        booked_time: dataToSpread.booked_date ? toBusinessTimeInput(dataToSpread.booked_date) : '',
      });
      
      const [s, st] = await Promise.all([
        ServicesApi.getServices(),
        ServiceThroughApi.getItems()
      ]);
      setDbServices(s.filter(i => i.is_enabled));
      setDbServiceThrough(st.filter(i => i.is_enabled));
      
      if (!shouldPreserve) {
        setSuccess('Data refreshed');
      }
    } catch(err) {
      console.error(err);
      if (shouldPreserve) {
        throw err;
      }
    } finally {
      setLoading(false);
    }
  };

  const executeSyncTracking = async (
    options: { rethrowOnError?: boolean; fromModal?: boolean } = {}
  ): Promise<RetrySyncResult | undefined> => {
    const { rethrowOnError = false, fromModal = false } = options;
    if (syncingRef.current || syncing) return undefined;
    if (!canSyncCourierTracking) {
      const msg = 'Sync tracking is only supported for Delhivery and TrackingMore-enabled shipments.';
      setError(msg);
      if (rethrowOnError) throw new Error(msg);
      return undefined;
    }
    if (!shipment.official_tracking_id) {
      const msg = 'Cannot sync tracking: No official tracking ID (AWB/LR) assigned to this shipment.';
      setError(msg);
      if (rethrowOnError) throw new Error(msg);
      return undefined;
    }

    syncingRef.current = true;
    setSyncing(true);
    setError('');
    setSuccess('');
    if (!fromModal) {
      setNoUpdatesPrompt(null);
    }

    let syncResult: any = null;
    try {
      const res = await shipmentService.syncTracking(shipmentId) as any;
      syncResult = res?.data || res;
    } catch (err: any) {
      console.error('[Sync Error]', err);
      const msg = err.message || 'Courier synchronization failed';
      setError(msg);
      syncingRef.current = false;
      setSyncing(false);
      if (rethrowOnError) throw err instanceof Error ? err : new Error(msg);
      return undefined;
    }

    const statusText = syncResult?.current_status || shipment.current_status || 'Updated';
    const eventCount = Number(syncResult?.new_events ?? 0);
    const isSkipped = Boolean(syncResult?.skipped);
    const reason = typeof syncResult?.reason === 'string' ? syncResult.reason : undefined;
    const hasNewUpdates = !isSkipped && eventCount > 0;
    const successMsg = hasNewUpdates
      ? `Tracking synced successfully: ${statusText} (${eventCount} update${eventCount === 1 ? '' : 's'} recorded)`
      : '';

    try {
      await refreshData(true);
      if (!fromModal) {
        if (hasNewUpdates) {
          setSuccess(successMsg);
          setNoUpdatesPrompt(null);
        } else {
          setSuccess('');
          setNoUpdatesPrompt({ statusText, skipped: isSkipped, reason });
        }
      }
      notifyShipmentsChanged();
    } catch (refreshErr: any) {
      console.error('[Refresh Error after Sync]', refreshErr);
      setError('Tracking synced, but the page could not refresh automatically. Please refresh manually.');
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }

    return {
      new_events: eventCount,
      current_status: statusText,
      skipped: isSkipped,
      reason,
    };
  };

  const handleSyncTracking = () => executeSyncTracking({ rethrowOnError: false, fromModal: false });

  const handlePromptUpdateManually = () => {
    setNoUpdatesPrompt(null);
    setTimeout(() => {
      updateStatusRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 100);
  };

  const handlePromptSnooze24h = () => {
    const snoozeKey = shipmentAlert?.snoozeKey || `shipment:${shipment.id}`;
    snoozeTrackingAlertKey(snoozeKey, undefined, shipment.id);
    setSnoozedKeys(getSnoozedAlertKeys());
    setNoUpdatesPrompt(null);
    setSuccess('Tracking alerts snoozed for 24 hours.');
  };

  const handleCopy = (textToCopy: string, label: string) => {
    if (!textToCopy) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(textToCopy).catch(() => {
        // Fallback if permission rejected
        try {
          const textarea = document.createElement('textarea');
          textarea.value = textToCopy;
          textarea.style.position = 'fixed';
          textarea.style.opacity = '0';
          document.body.appendChild(textarea);
          textarea.focus();
          textarea.select();
          document.execCommand('copy');
          document.body.removeChild(textarea);
        } catch (e) {
          console.error(e);
        }
      });
    } else {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = textToCopy;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch (e) {
        console.error(e);
      }
    }
    setSuccess(`${label} copied to clipboard!`);
    setTimeout(() => setSuccess(''), 3000);
  };

  return (
    <div className="space-y-6 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 sm:gap-4">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <Link href="/admin/dashboard/shipments" prefetch={false} onClick={() => router.refresh()} className="shrink-0 mt-0.5 sm:mt-0 p-2 hover:bg-gray-100 rounded-full transition-colors">
            <ArrowLeft className="w-5 h-5 text-gray-600" />
          </Link>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900 tracking-tight whitespace-nowrap">Shipment</h1>
              <span className="text-lg sm:text-xl xl:text-2xl font-mono text-orange-500 font-bold tracking-wider cursor-pointer hover:text-orange-600 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap" onClick={() => handleCopy(shipment.tracking_id, 'KSR Tracking Number')} title="Click to copy KSR Tracking Number">
                {shipment.tracking_id}
                <Copy className="w-4 h-4 text-gray-400 hover:text-orange-500 shrink-0" />
              </span>
              <a 
                href={`/track?id=${shipment.tracking_id}`} 
                target="_blank" 
                rel="noopener noreferrer"
                onClick={() => handleCopy(shipment.tracking_id, 'KSR Tracking Number')}
                className="hidden sm:inline-flex items-center gap-1.5 h-8 px-3 text-xs sm:text-sm font-semibold text-orange-600 bg-orange-50 border border-orange-200 rounded-lg hover:bg-orange-100 hover:text-orange-700 transition-colors whitespace-nowrap shrink-0"
                title="Open KSR tracking page and copy tracking number"
              >
                Track on KSR
              </a>
              {!shipment.is_active && (
                <Badge variant="outline" className="bg-gray-100 text-gray-600 border-gray-300 shrink-0">Archived</Badge>
              )}
            </div>
            {(shipment.official_tracking_id || isEditing) && (
              <div className="flex flex-wrap items-center gap-2 sm:gap-3 mt-1 sm:mt-1.5">
                <p 
                  className="text-sm text-gray-500 flex items-center gap-2 cursor-pointer hover:text-gray-700 transition-colors break-all" 
                  onClick={() => handleCopy(formData.official_tracking_id || shipment.official_tracking_id, 'Official Tracking Number')} 
                  title="Click to copy Official Tracking Number"
                >
                  <span className="shrink-0">Official Tracking:</span> 
                  <span className="font-medium font-mono">
                    {formData.official_tracking_id || shipment.official_tracking_id || <span className="text-gray-400 italic font-sans">Not assigned</span>}
                  </span>
                  {(formData.official_tracking_id || shipment.official_tracking_id) && (
                    <Copy className="w-3 h-3 text-gray-400 hover:text-gray-600 shrink-0" />
                  )}
                </p>
                {(() => {
                  const currentTracking = formData.official_tracking_id || shipment.official_tracking_id;
                  if (!currentTracking) return null;
                  const currentService = formData.service || shipment.service;
                  const info = getOfficialTrackingInfo(currentService, currentTracking);
                  if (!info) return null;
                  return (
                    <a 
                      href={info.url} 
                      target="_blank" 
                      rel="noopener noreferrer"
                      onClick={() => handleCopy(currentTracking, 'Official Tracking Number')}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-blue-600 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 hover:text-blue-700 transition-colors whitespace-nowrap shrink-0"
                      title={`Track on ${info.name} and copy tracking number`}
                    >
                      <span>Track on {info.name}</span>
                    </a>
                  );
                })()}
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap xl:flex-nowrap items-center justify-start lg:justify-end gap-2 w-full lg:w-auto shrink-0">
          <a
            href={`/track?id=${shipment.tracking_id}`}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => handleCopy(shipment.tracking_id, 'KSR Tracking Number')}
            className="sm:hidden inline-flex items-center gap-1.5 h-8 rounded-xl bg-orange-50 px-2.5 text-xs font-semibold text-orange-600 border border-orange-200 hover:bg-orange-100 hover:text-orange-700 transition-colors whitespace-nowrap shrink-0"
            title="Open KSR tracking page and copy tracking number"
          >
            Track on KSR
          </a>
          {shipment.profit_decision === 'pending' && isCancelledOrReturnedStatus(shipment.current_status) && (
            <button
              type="button"
              onClick={() => {
                setProfitDecisionError(null);
                setPendingProfitAction({
                  kind: 'pending_review',
                  statusLabel: shipment.current_status,
                });
              }}
              className="inline-flex items-center gap-1.5 h-8 sm:h-9 rounded-xl bg-amber-100 px-2.5 sm:px-3 text-xs sm:text-sm font-semibold text-amber-900 border border-amber-300 hover:bg-amber-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title="Confirm profit for Cancelled or Returned shipment"
            >
              <AlertTriangle className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-700 shrink-0" />
              <span>Profit needs confirmation</span>
            </button>
          )}
          {shipmentAlert && (
            <button
              type="button"
              onClick={() => setAlertModalOpen(true)}
              className="inline-flex items-center gap-1.5 h-8 sm:h-9 rounded-xl bg-amber-50 px-2.5 sm:px-3 text-xs sm:text-sm font-semibold text-amber-800 border border-amber-200 hover:bg-amber-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title="View tracking attention warning"
            >
              <AlertTriangle className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-600 shrink-0" />
              <span>{shipmentAlert.badgeLabel}</span>
            </button>
          )}
          {canSyncCourierTracking && (
            <button 
              type="button"
              onClick={handleSyncTracking}
              disabled={syncing || !shipment.official_tracking_id}
              className="inline-flex items-center gap-1.5 h-8 sm:h-9 rounded-xl bg-white px-2.5 sm:px-3 text-xs sm:text-sm font-semibold text-gray-700 shadow-sm border border-gray-200 hover:bg-gray-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
              title={shipment.official_tracking_id ? "Sync tracking events from courier partner" : "No official tracking ID assigned to sync"}
            >
              <RefreshCw className={`w-3.5 h-3.5 sm:w-4 sm:h-4 text-orange-500 shrink-0 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'Syncing...' : 'Sync Now'}</span>
            </button>
          )}
          <button onClick={() => refreshData()} className="inline-flex items-center justify-center h-8 w-8 sm:h-9 sm:w-9 hover:bg-gray-100 rounded-xl transition-colors border border-gray-200 shrink-0 cursor-pointer" title="Refresh">
            <RefreshCw className="w-4 h-4 text-gray-600" />
          </button>
          {isDelivered && (
             <button onClick={handleArchiveToggle} className="inline-flex items-center gap-1.5 h-8 sm:h-9 rounded-xl bg-white px-2.5 sm:px-3 text-xs sm:text-sm font-semibold text-gray-700 shadow-sm border border-gray-200 hover:bg-gray-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer">
               <ArchiveRestore className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
               {shipment.is_active ? 'Archive' : 'Unarchive'}
             </button>
          )}
          <button onClick={handleDelete} className="inline-flex items-center gap-1.5 h-8 sm:h-9 rounded-xl bg-red-50 text-red-600 px-2.5 sm:px-3 text-xs sm:text-sm font-semibold shadow-sm border border-red-100 hover:bg-red-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer">
            <Trash2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
            Delete
          </button>
          <Badge variant="outline" className={`inline-flex items-center h-8 sm:h-9 px-2.5 sm:px-3 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0
            ${isDelivered ? 'bg-green-50 text-green-700 border-green-200' : 'bg-blue-50 text-blue-700 border-blue-200'}`}>
            <span className={`w-2 h-2 rounded-full mr-2 shrink-0 ${isDelivered ? 'bg-green-500' : 'bg-blue-500 animate-pulse'}`}></span>
            {shipment.current_status}
          </Badge>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 text-red-600 border border-red-100 font-medium flex justify-between items-center">
          {error}
          {error.includes('refresh') && (
            <button onClick={refreshData} className="text-sm bg-white px-3 py-1 rounded-lg border border-red-200 shadow-sm text-gray-800 hover:bg-gray-50">Refresh Now</button>
          )}
        </div>
      )}
      {success && (
        <div className="p-4 rounded-xl bg-green-50 text-green-700 border border-green-100 font-medium flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 text-green-600 shrink-0" />
            <span>{success}</span>
          </div>
          {success.includes('Status') && shipment.history && shipment.history.length > 1 && (
            <button
              type="button"
              onClick={handleUndoStatus}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-800 bg-amber-100/80 hover:bg-amber-200 border border-amber-300/60 rounded-lg transition-colors shrink-0 shadow-2xs cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Undo Update
            </button>
          )}
        </div>
      )}

      {noUpdatesPrompt && (
        <div
          role="status"
          className="p-4 sm:p-5 rounded-2xl bg-amber-50/95 text-amber-950 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-2xs"
        >
          <div className="flex items-start gap-3 min-w-0">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5 min-w-0">
              <p className="text-sm font-bold text-amber-950">
                No new updates found for {shipment.tracking_id}
              </p>
              <p className="text-xs sm:text-sm text-amber-800">
                {noUpdatesPrompt.skipped && noUpdatesPrompt.reason
                  ? `Sync skipped (${noUpdatesPrompt.reason}). `
                  : `Synced with courier API — status is still ${noUpdatesPrompt.statusText}. `}
                Do you want to update manually or snooze for 24 hours?
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handlePromptUpdateManually}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold ring-2 ring-orange-400/80 ring-offset-1 shadow-md shadow-orange-500/25 transition-all cursor-pointer"
            >
              <Clock className="w-3.5 h-3.5" />
              <span>Update Manually</span>
            </button>
            <button
              type="button"
              onClick={handlePromptSnooze24h}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-400 text-xs font-semibold ring-2 ring-amber-300/80 ring-offset-1 shadow-sm transition-all cursor-pointer"
            >
              <BellOff className="w-3.5 h-3.5" />
              <span>Snooze 24h</span>
            </button>
            <button
              type="button"
              onClick={() => setNoUpdatesPrompt(null)}
              aria-label="Dismiss no updates prompt"
              className="inline-flex items-center justify-center h-9 w-9 rounded-xl text-amber-700 hover:bg-amber-100/80 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

            {/* Unified 2-Column Responsive Layout */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 items-start">
        {/* Left Column (2 cols on xl): Shipment Details, Contact Details, Financials, Package Details */}
        <div ref={leftColRef} className="contents xl:flex xl:flex-col xl:col-span-2 xl:gap-6">
          {/* Shipment Details */}
          <div className="order-3 xl:order-none">
            <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm">
              <div className="flex justify-between items-center mb-6">
                 <div className="flex items-center gap-2">
                   <h2 className="text-lg font-semibold text-gray-900">Shipment Details</h2>
                   <button
                     type="button"
                      onClick={() => {
                        if (isEditing) {
                          hasEditedTrackingIdRef.current = false;
                          manualOverrideTrackingRef.current = null;
                          setDetectedMatches([]);
                          setAutoDetectedForTracking(null);
                          setFormData((prev: any) => ({
                            ...prev,
                            ...shipment,
                            estimated_delivery: shipment.estimated_delivery ? toBusinessDateInput(shipment.estimated_delivery) : "",
                            booked_time: shipment.booked_date ? toBusinessTimeInput(shipment.booked_date) : "",
                            miscellaneous_charges: (shipment.miscellaneous_charges && Number(shipment.miscellaneous_charges) > 0) ? shipment.miscellaneous_charges : "",
                          }));
                        }
                        setIsEditing(!isEditing);
                      }}
                     className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${isEditing ? 'bg-orange-100 text-orange-600' : 'bg-gray-100 text-gray-600 hover:text-orange-500 hover:bg-orange-50'}`}
                     title={isEditing ? "Lock Editing" : "Unlock Editing"}
                   >
                     <Edit3 className="w-4 h-4" />
                     {isEditing ? "Lock Edit" : "Unlock Edit"}
                   </button>
                 </div>
              </div>
              
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Booked Date <span className="text-red-500">*</span></label>
                  <PremiumDatePicker 
                    value={formData.booked_date ? formData.booked_date.split('T')[0] : ''} 
                    onChange={(date) => setFormData((prev: any) => ({ ...prev, booked_date: formatDateToYYYYMMDD(date) }))} 
                    disabled={isDelivered || !isEditing} 
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Booked Time <span className="text-red-500">*</span></label>
                  <PremiumTimePicker 
                    value={formData.booked_time} 
                    onChange={(timeStr) => setFormData((prev: any) => ({ ...prev, booked_time: timeStr }))} 
                    disabled={isDelivered || !isEditing} 
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Shipment Type <span className="text-red-500">*</span></label>
                  <PremiumSelect
                    value={formData.shipment_type || 'Domestic'}
                    onChange={(value) => {
                      setFormData((prev: any) => ({
                        ...prev,
                        shipment_type: value,
                        medium: value === 'International' ? 'Air' : prev.medium,
                        sender_phone:
                          value === 'Domestic'
                            ? normalizePhoneForDomesticSwitch(String(prev.sender_phone || ''))
                            : prev.sender_phone,
                        receiver_phone:
                          value === 'Domestic'
                            ? normalizePhoneForDomesticSwitch(String(prev.receiver_phone || ''))
                            : prev.receiver_phone,
                      }));
                    }}
                    options={[
                      { label: "Domestic", value: "Domestic" },
                      { label: "International", value: "International" }
                    ]}
                    disabled={isDelivered || !isEditing}
                    required
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Estimated Delivery Date <span className="text-red-500">*</span></label>
                  <PremiumDatePicker 
                    value={formData.estimated_delivery} 
                    onChange={(date) => setFormData((prev: any) => ({ ...prev, estimated_delivery: formatDateToYYYYMMDD(date) }))} 
                    disabled={isDelivered || !isEditing} 
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Service <span className="text-red-500">*</span></label>
                  <PremiumSelect
                    value={formData.service || ''}
                    onChange={(value) => {
                      manualOverrideTrackingRef.current = String(formData.official_tracking_id || '').trim() || '__manual__';
                      setAutoDetectedForTracking(null);
                      handleChange({ target: { name: 'service', value } } as any);
                    }}
                    options={[
                      ...dbServices.map(s => ({ label: s.name, value: s.slug })),
                      ...(formData.service && !dbServices.find(s => s.slug === formData.service) ? [{ label: formData.service, value: formData.service }] : [])
                    ]}
                    placeholder="Select Service..."
                    disabled={isDelivered || !isEditing}
                    required
                  />
                  {isEditing && detectingCarrier && (
                    <p className="mt-1.5 text-xs text-gray-500 flex items-center gap-1.5">
                      <RefreshCw className="w-3 h-3 animate-spin text-orange-500" />
                      <span>Detecting carrier...</span>
                    </p>
                  )}
                  {isEditing && !detectingCarrier && autoDetectedForTracking === String(formData.official_tracking_id || '').trim() && detectedMatches.length > 0 && (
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
                            setAutoDetectedForTracking(String(formData.official_tracking_id || '').trim());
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
                    value={formData.service_through || ''}
                    onChange={(value) => handleChange({ target: { name: 'service_through', value } } as any)}
                    options={[
                      ...dbServiceThrough.map(st => ({ label: st.name, value: st.slug })),
                      ...(formData.service_through && !dbServiceThrough.find(st => st.slug === formData.service_through) ? [{ label: formData.service_through, value: formData.service_through }] : [])
                    ]}
                    placeholder="Select Vendor..."
                    disabled={isDelivered || !isEditing}
                    required
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Official Tracking Number <span className="text-red-500">*</span>
                  </label>
                  <input
                    ref={officialTrackingInputRef}
                    required
                    name="official_tracking_id"
                    value={formData.official_tracking_id || ''}
                    onChange={handleChange}
                    disabled={isDelivered || !isEditing}
                    placeholder="Enter partner AWB / tracking number"
                    className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all disabled:bg-gray-50 disabled:text-gray-500 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Medium <span className="text-red-500">*</span>
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    <label
                      className={`flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl border text-sm font-medium transition-all select-none ${
                        isDelivered || !isEditing ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'
                      } ${
                        formData.medium === 'Surface'
                          ? 'border-orange-500 bg-orange-50/70 text-orange-600 ring-1 ring-orange-500 shadow-xs'
                          : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="medium"
                        value="Surface"
                        checked={formData.medium === 'Surface'}
                        onChange={handleChange}
                        disabled={isDelivered || !isEditing}
                        className="w-4 h-4 text-orange-500 border-gray-300 focus:ring-orange-500 accent-orange-500 cursor-pointer"
                      />
                      <Truck className={`w-4 h-4 ${formData.medium === 'Surface' ? 'text-orange-500' : 'text-gray-400'}`} />
                      <span>Surface</span>
                    </label>
                    <label
                      className={`flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl border text-sm font-medium transition-all select-none ${
                        isDelivered || !isEditing ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'
                      } ${
                        formData.medium === 'Air'
                          ? 'border-orange-500 bg-orange-50/70 text-orange-600 ring-1 ring-orange-500 shadow-xs'
                          : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="medium"
                        value="Air"
                        checked={formData.medium === 'Air'}
                        onChange={handleChange}
                        disabled={isDelivered || !isEditing}
                        className="w-4 h-4 text-orange-500 border-gray-300 focus:ring-orange-500 accent-orange-500 cursor-pointer"
                      />
                      <Plane className={`w-4 h-4 ${formData.medium === 'Air' ? 'text-orange-500' : 'text-gray-400'}`} />
                      <span>Air</span>
                    </label>
                  </div>
                </div>
                <div className="md:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Shipment Update (Visible to Customer - to be added for Delays or Emergencies)</label>
                  <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center">
                    <textarea name="customer_update" value={formData.customer_update || ''} onChange={handleChange} rows={3} disabled={isDelivered} className="flex-1 w-full rounded-xl border border-gray-200 px-4 py-3 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all disabled:bg-gray-50 disabled:text-gray-500" placeholder="E.g. Customs clearance is taking longer than expected."></textarea>
                    <button 
                      type="button" 
                      onClick={handleCustomerUpdateSave}
                      disabled={isDelivered || loading || formData.customer_update === shipment.customer_update}
                      className="px-5 py-3 bg-green-600 hover:bg-green-500 hover:shadow-[0_0_15px_rgba(34,197,94,0.6)] text-white font-semibold rounded-xl transition-all flex items-center gap-2 disabled:bg-gray-300 disabled:text-gray-500 disabled:hover:shadow-none disabled:cursor-not-allowed whitespace-nowrap self-end sm:self-auto"
                    >
                      <Save className="w-5 h-5" /> Save Note
                    </button>
                  </div>
                </div>
                <div className="md:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Internal Notes</label>
                  <textarea name="internal_notes" value={formData.internal_notes || ''} onChange={handleChange} rows={3} disabled={isDelivered || !isEditing} className="w-full rounded-xl border border-gray-200 px-4 py-3 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all disabled:bg-gray-50 disabled:text-gray-500"></textarea>
                </div>
              </div>
            </div>
          </div>

          {/* Contact Details, Financials, Package Details & Save Button */}
          <form onSubmit={handleUpdate} className="order-4 xl:order-none flex flex-col gap-6 opacity-100 transition-opacity" >
          {/* Same Sender and Receiver Details Full-Width Checkbox */}
            {!isDelivered && (
              <div className="w-full">
                <label
                  className={`group flex items-center justify-between p-3.5 sm:px-4 sm:py-3 rounded-2xl border select-none transition-all duration-200 min-h-[48px] w-full ${
                    !isEditing || isDelivered
                      ? 'cursor-not-allowed opacity-60 bg-gray-50/80 border-gray-200 text-gray-500'
                      : sameAsSender
                        ? 'cursor-pointer border-orange-400 bg-orange-50/70 text-orange-950 ring-1 ring-orange-400/30 shadow-xs'
                        : 'cursor-pointer border-gray-200/90 bg-white text-gray-700 hover:border-orange-200 hover:bg-orange-50/30 hover:text-gray-900 shadow-xs'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <input
                      type="checkbox"
                      id="sameSenderAndReceiverDetails"
                      name="same_contact_details"
                      checked={sameAsSender}
                      disabled={!isEditing || isDelivered}
                      onChange={(e) => handleSameAsSenderChange(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div
                      className={`w-5 h-5 rounded-lg border flex items-center justify-center transition-all duration-200 peer-focus-visible:ring-2 peer-focus-visible:ring-orange-500 peer-focus-visible:ring-offset-2 ${
                        !isEditing || isDelivered
                          ? sameAsSender
                            ? 'bg-gray-300 border-gray-300 text-gray-600'
                            : 'bg-gray-100 border-gray-300'
                          : sameAsSender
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
                    {(!isEditing || isDelivered) && (
                      <span className="text-[11px] font-medium text-gray-400 ml-1 hidden sm:inline">
                        (Locked - unlock edit to modify)
                      </span>
                    )}
                  </div>
                  <Copy className={`w-4 h-4 ml-4 transition-colors ${
                    !isEditing || isDelivered
                      ? 'text-gray-300'
                      : sameAsSender
                        ? 'text-orange-500'
                        : 'text-gray-400 group-hover:text-orange-400'
                  }`} />
                </label>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Sender Info */}
              <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm">
                <h2 className="text-lg font-semibold text-gray-900 mb-6">Sender Details</h2>
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Name <span className="text-red-500">*</span></label>
                    <input required name="sender_name" value={formData.sender_name || ''} onChange={handleChange} disabled={isDelivered || !isEditing} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all disabled:bg-gray-50 disabled:text-gray-500" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Phone <span className="text-red-500">*</span></label>
                    <input
                      required
                      type="tel"
                      inputMode={(formData.shipment_type || shipment?.shipment_type) === 'Domestic' ? 'numeric' : 'tel'}
                      maxLength={(formData.shipment_type || shipment?.shipment_type) === 'Domestic' ? 10 : 16}
                      placeholder={(formData.shipment_type || shipment?.shipment_type) === 'Domestic' ? '10-digit mobile number' : 'Mobile number'}
                      name="sender_phone"
                      value={formData.sender_phone || ''}
                      onChange={handleChange}
                      disabled={isDelivered || !isEditing}
                      className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all disabled:bg-gray-50 disabled:text-gray-500"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">City <span className="text-red-500">*</span></label>
                    <input required name="sender_city" value={formData.sender_city || ''} onChange={handleChange} disabled={isDelivered || !isEditing} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all disabled:bg-gray-50 disabled:text-gray-500" />
                  </div>
                </div>
              </div>

              {/* Receiver Info */}
              <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm">
                <h2 className="text-lg font-semibold text-gray-900 mb-6">Receiver Details</h2>
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Name <span className="text-red-500">*</span></label>
                    <input required name="receiver_name" value={formData.receiver_name || ''} onChange={handleChange} disabled={isDelivered || !isEditing} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all disabled:bg-gray-50 disabled:text-gray-500" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Phone <span className="text-red-500">*</span></label>
                    <input
                      required
                      type="tel"
                      inputMode={(formData.shipment_type || shipment?.shipment_type) === 'Domestic' ? 'numeric' : 'tel'}
                      maxLength={(formData.shipment_type || shipment?.shipment_type) === 'Domestic' ? 10 : 16}
                      placeholder={(formData.shipment_type || shipment?.shipment_type) === 'Domestic' ? '10-digit mobile number' : 'Mobile number'}
                      name="receiver_phone"
                      value={formData.receiver_phone || ''}
                      onChange={handleChange}
                      disabled={isDelivered || !isEditing}
                      className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all disabled:bg-gray-50 disabled:text-gray-500"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">City <span className="text-red-500">*</span></label>
                    <input required name="receiver_city" value={formData.receiver_city || ''} onChange={handleChange} disabled={isDelivered || !isEditing} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all disabled:bg-gray-50 disabled:text-gray-500" />
                  </div>
                  {(getTrackingMoreCode(formData.service) === 'dpd' || Boolean(formData.receiver_pincode)) && (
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
                        value={formData.receiver_pincode || ''}
                        onChange={handleChange}
                        disabled={isDelivered || !isEditing}
                        placeholder="Enter destination pincode"
                        className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all disabled:bg-gray-50 disabled:text-gray-500"
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Financials & Package */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between mb-6">
                    <h2 className="text-lg font-semibold text-gray-900">Financials</h2>
                    <div className="flex items-center gap-2">
                      {isEditingFinancials ? (
                        <>
                          <button
                            type="button"
                            onClick={handleSaveFinancials}
                            disabled={savingFinancials || loading}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-green-600 text-white hover:bg-green-500 shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <Save className="w-3.5 h-3.5" />
                            {savingFinancials ? 'Saving...' : 'Save Financials'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setFormData((prev: any) => ({
                                ...prev,
                                received_amount: shipment.received_amount,
                                paid_amount: shipment.paid_amount,
                                miscellaneous_charges: (shipment.miscellaneous_charges && Number(shipment.miscellaneous_charges) > 0) ? shipment.miscellaneous_charges : '',
                              }));
                              setIsEditingFinancials(false);
                            }}
                            disabled={savingFinancials || loading}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-gray-100 text-gray-600 hover:bg-gray-200 transition-colors cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setIsEditingFinancials(true)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-orange-50 text-orange-600 hover:bg-orange-100 border border-orange-200/60 transition-colors cursor-pointer"
                          title="Edit Financials"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Edit Financials
                        </button>
                      )}
                    </div>
                  </div>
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
                        disabled={!isEditing && !isEditingFinancials} 
                        className="w-full h-11 rounded-xl border border-gray-200 px-3 sm:px-4 py-2.5 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all text-emerald-600 font-semibold bg-emerald-50/50 disabled:text-emerald-500 text-base sm:text-lg" 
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
                        disabled={!isEditing && !isEditingFinancials} 
                        className="w-full h-11 rounded-xl border border-gray-200 px-3 sm:px-4 py-2.5 focus:border-red-500 focus:ring-1 focus:ring-red-500 outline-none transition-all text-red-600 font-semibold bg-red-50/50 disabled:text-red-500 text-base sm:text-lg" 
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
                        disabled={!isEditing && !isEditingFinancials} 
                        className="w-full h-11 rounded-xl border border-gray-200 px-3 sm:px-4 py-2.5 focus:border-amber-500 focus:ring-1 focus:ring-amber-500 outline-none transition-all text-amber-700 font-semibold bg-amber-50/40 disabled:text-amber-600 text-base sm:text-lg" 
                      />
                    </div>
                  </div>
                </div>
                <div className="p-4 bg-gray-50 rounded-xl flex items-center justify-between border border-gray-100 mt-6">
                   <span className="font-semibold text-gray-700">Profit</span>
                   <span className="text-2xl font-bold text-gray-900">
                     {formatCurrency(
                       shipment.profit_decision === 'zero'
                         ? 0
                         : (isEditing || isEditingFinancials)
                           ? Math.round((
                               (parseFloat(String(formData.received_amount || 0).replace(/,/g, '')) || 0) -
                               (parseFloat(String(formData.paid_amount || 0).replace(/,/g, '')) || 0) -
                               (parseFloat(String(formData.miscellaneous_charges || 0).replace(/,/g, '')) || 0)
                             ) * 100) / 100
                           : (shipment.profit !== undefined && shipment.profit !== null ? shipment.profit : 0)
                     )}
                   </span>
                </div>
              </div>

              <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm flex flex-col justify-between">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900 mb-6">Package Details</h2>
                  <div className="grid grid-cols-2 gap-4 mb-4">
                    <div>
                      <label className="h-10 flex items-end text-xs sm:text-sm font-medium text-gray-700 mb-2">
                        <span>Weight (kg) <span className="text-red-500">*</span></span>
                      </label>
                      <input 
                        required 
                        type="number" 
                        step="any" 
                        name="weight" 
                        value={formData.weight || ''} 
                        onChange={handleChange} 
                        disabled={isDelivered || !isEditing} 
                        className="w-full h-11 rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 outline-none transition-all disabled:bg-gray-50 disabled:text-gray-500 text-gray-900" 
                      />
                    </div>
                    <div>
                      <label className="h-10 flex items-end text-xs sm:text-sm font-medium text-gray-700 mb-2">
                        <span>Packages <span className="text-red-500">*</span></span>
                      </label>
                      <input 
                        required 
                        type="number" 
                        name="num_packages" 
                        value={formData.num_packages || 1} 
                        onChange={handleChange} 
                        disabled={isDelivered || !isEditing} 
                        className="w-full h-11 rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 outline-none transition-all disabled:bg-gray-50 disabled:text-gray-500 text-gray-900" 
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs sm:text-sm font-medium text-gray-700 mb-2">Description</label>
                    <textarea 
                      name="description" 
                      value={formData.description || ''} 
                      onChange={handleChange} 
                      disabled={isDelivered || !isEditing} 
                      rows={2} 
                      className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 outline-none transition-all disabled:bg-gray-50 disabled:text-gray-500 resize-none text-gray-900" 
                    />
                  </div>
                </div>
              </div>
            </div>
            
            {isEditing && (
              <div className="flex justify-end pt-4">
                <button 
                  type="submit"
                  disabled={loading}
                  className="flex items-center gap-2 rounded-xl bg-green-600 px-8 py-3 text-sm font-bold text-white shadow-sm hover:bg-green-500 hover:shadow-[0_0_15px_rgba(34,197,94,0.6)] transition-all disabled:opacity-50"
                >
                  <Save className="w-5 h-5" /> Save Changes
                </button>
              </div>
            )}
        </form>
        </div>

        {/* Right Column (1 col on xl): Update Status & Timeline */}
        <div className="contents xl:flex xl:flex-col xl:col-span-1 xl:gap-6 xl:min-h-0">
          {/* Update Status Card */}
          {(shareableStatus || !isDelivered) && (
            <div ref={updateStatusRef} className="order-1 xl:order-none bg-white rounded-3xl p-6 sm:p-8 border border-orange-200 shadow-sm relative overflow-hidden shrink-0">
              <div className="absolute top-0 right-0 w-32 h-32 bg-orange-50 rounded-bl-full -z-10 opacity-50"></div>
              <h2 className="text-lg font-bold text-gray-900 mb-6">
                {isDelivered ? 'Share Status Update' : 'Update Status'}
              </h2>
              {!isDelivered ? (
                <form onSubmit={handleStatusUpdate} className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">New Status <span className="text-red-500">*</span></label>
                    <PremiumSelect
                      value={statusUpdate.status}
                      onChange={(value) => {
                        const newLoc = value === 'Delivered' ? (formData.receiver_city || '') : statusUpdate.location;
                        setStatusUpdate((prev) => ({
                          ...prev,
                          status: value,
                          location: newLoc,
                        }))
                      }}
                      options={STATUS_WORKFLOW.map(s => ({ label: s, value: s }))}
                      placeholder="Select status..."
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Location <span className="text-red-500">*</span></label>
                    <input required name="location" value={statusUpdate.location} onChange={handleStatusChange} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all" placeholder="e.g. Mumbai Hub" />
                  </div>
                  <div className="md:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Update Date <span className="text-red-500">*</span></label>
                      <PremiumDatePicker 
                        value={statusUpdate.occurred_at && statusUpdate.occurred_at.includes('T') ? statusUpdate.occurred_at.split('T')[0] : ''} 
                        onChange={(date) => {
                          const dateStr = date ? formatDateToYYYYMMDD(date) : '';
                          setStatusUpdate(prev => {
                            const timeStr = prev.occurred_at && prev.occurred_at.includes('T') ? prev.occurred_at.split('T')[1].substring(0, 5) : '';
                            return { ...prev, occurred_at: dateStr || timeStr ? `${dateStr}T${timeStr ? timeStr + ':00' : ''}` : '' };
                          });
                        }} 
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Update Time <span className="text-red-500">*</span></label>
                      <PremiumTimePicker 
                        value={statusUpdate.occurred_at && statusUpdate.occurred_at.includes('T') ? statusUpdate.occurred_at.split('T')[1].substring(0, 5) : ''} 
                        onChange={(timeStr) => {
                          setStatusUpdate(prev => {
                            const dateStr = prev.occurred_at && prev.occurred_at.includes('T') ? prev.occurred_at.split('T')[0] : '';
                            return { ...prev, occurred_at: dateStr || timeStr ? `${dateStr}T${timeStr ? timeStr + ':00' : ''}` : '' };
                          });
                        }} 
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Note (Optional)</label>
                    <textarea name="note" value={statusUpdate.note} onChange={handleStatusChange} rows={2} className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all" placeholder="Add any operational notes..." />
                  </div>
                  <button 
                    type="submit"
                    disabled={loading || !canSubmitStatusUpdate}
                    className="w-full flex items-center justify-center gap-2 rounded-xl bg-gray-900 px-6 py-3 text-sm font-semibold text-white shadow-sm hover:bg-gray-800 transition-colors disabled:opacity-50"
                  >
                    <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                    Update Status
                  </button>
                </form>
              ) : (
                shareableStatus && (
                  <p className="text-sm text-gray-600 mb-4">
                    Share the <span className="font-semibold text-gray-900">{shareableStatus.status}</span> update
                    {shareableStatus.location ? ` from ${shareableStatus.location}` : ''} with the sender or receiver.
                  </p>
                )
              )}
              <div className={`grid grid-cols-1 sm:grid-cols-2 gap-3 ${!isDelivered ? 'pt-1' : ''}`}>
                <button
                  type="button"
                  onClick={handleShareStatusToSender}
                  disabled={!canShareStatusUpdate || !formData.sender_phone?.trim()}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#25D366] px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-[#1fb855] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Share2 className="w-4 h-4" />
                  Share to Sender
                </button>
                <button
                  type="button"
                  onClick={handleShareStatusToReceiver}
                  disabled={!canShareStatusUpdate || !formData.receiver_phone?.trim()}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#25D366] px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-[#1fb855] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Share2 className="w-4 h-4" />
                  Share to Receiver
                </button>
              </div>
            </div>
          )}

          {/* Timeline Card: Starts directly below Update Status with 24px gap, stretches to bottom */}
          <div
            ref={timelineCardRef}
            style={timelineHeight ? { height: `${timelineHeight}px`, maxHeight: `${timelineHeight}px` } : undefined}
            className="order-2 xl:order-none bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm flex flex-col flex-1 min-h-[440px] max-h-[560px] xl:max-h-none xl:min-h-0 overflow-hidden"
          >
            <div className="flex items-center justify-between mb-6 shrink-0">
              <div className="flex items-center gap-3">
                <h2 className="text-lg font-bold text-gray-900">Timeline</h2>
                {shipment.history && shipment.history.length > 1 && (
                  <button
                    type="button"
                    onClick={handleUndoStatus}
                    disabled={loading}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200/90 rounded-lg transition-colors shadow-2xs cursor-pointer"
                    title="Undo latest status update"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-amber-600" />
                    <span>Undo</span>
                  </button>
                )}
              </div>
              <span className="text-xs font-semibold text-gray-500 bg-gray-100 px-2.5 py-1 rounded-full">
                {shipment.history?.length || 0} updates
              </span>
            </div>
            <div className="flow-root flex-1 min-h-0 overflow-y-auto overscroll-contain pr-2 select-text [scrollbar-gutter:stable]">
              <ul role="list" className="-mb-8 pb-4">
                {shipment.history?.map((event: any, eventIdx: number) => {
                  const isLast = eventIdx === shipment.history.length - 1;
                  const isTop = eventIdx === 0;
                  const canDeleteThis = !isTop && !isLast && shipment.history.length > 1;

                  return (
                    <li key={event.id || eventIdx} className="relative transition-all duration-300 ease-in-out group">
                      <div className="relative pb-8">
                        {!isLast ? (
                          <span className="absolute left-5 top-5 -ml-[0.5px] h-full w-[1px] bg-gray-200" aria-hidden="true" />
                        ) : null}
                        <div className="relative flex items-start space-x-3.5">
                          <div>
                            <span className={`h-10 w-10 rounded-full flex items-center justify-center ring-4 ring-white shadow-sm
                              ${event.status === 'Delivered' ? 'bg-green-100 text-green-600' : 
                                event.status === 'Cancelled' ? 'bg-red-100 text-red-600' :
                                event.status === 'Returned' ? 'bg-purple-100 text-purple-600' :
                                'bg-blue-50 text-blue-500'}`}>
                              {event.status === 'Delivered' ? <CheckCircle2 className="w-5 h-5" /> : 
                               event.status === 'In Transit' ? <Truck className="w-5 h-5" /> : 
                               <Clock className="w-5 h-5" />}
                            </span>
                          </div>
                          <div className="flex min-w-0 flex-1 flex-col pt-1">
                            {/* Line 1: Status Title (Left) + Timestamp (Right) */}
                            <div className="flex justify-between items-baseline gap-2 mb-1">
                              <p className="text-sm font-bold text-gray-900 leading-snug truncate">
                                {event.status}
                              </p>
                              <time className="whitespace-nowrap text-xs text-gray-400 font-medium shrink-0 ml-auto" dateTime={event.occurred_at}>
                                {formatDateTime(event.occurred_at)}
                              </time>
                            </div>

                            {/* Line 2: Location & Current Badge (Left) + Edit/Delete Actions (Right) */}
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                                {event.location && (
                                  <span className="font-medium text-gray-500 flex items-center gap-1 truncate">
                                    <MapPin className="w-3.5 h-3.5 text-gray-400 shrink-0" /> {event.location}
                                  </span>
                                )}
                                {isTop && (
                                  <span className="text-[10px] font-bold text-orange-700 bg-orange-100/90 px-1.5 py-0.5 rounded uppercase tracking-wider shrink-0">
                                    Current
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                                <button
                                  type="button"
                                  onClick={() => handleStartEditStatus(event)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-orange-600 bg-orange-50 hover:bg-orange-100 border border-orange-200/90 hover:border-orange-300 transition-all shadow-2xs cursor-pointer"
                                  title="Edit status details"
                                >
                                  <Edit3 className="w-3.5 h-3.5 text-orange-600" />
                                  <span>Edit</span>
                                </button>
                                {canDeleteThis && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteStatus(event.id, event.status)}
                                    className="inline-flex items-center justify-center p-1.5 rounded-lg text-red-600 bg-red-50 hover:bg-red-100 border border-red-200/90 hover:border-red-300 transition-all shadow-2xs cursor-pointer"
                                    title="Delete this status entry"
                                  >
                                    <Trash2 className="w-3.5 h-3.5 text-red-600" />
                                  </button>
                                )}
                              </div>
                            </div>
                            {event.note && (
                              <p className="mt-2 text-xs text-gray-600 bg-gray-50 p-2.5 rounded-lg border border-gray-100 leading-relaxed">
                                "{translateCarrierCheckpointText(event.note)}"
                              </p>
                            )}
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </div>
      </div>

      {/* Edit Status Modal */}
      {editingHistoryItem && (
        <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 sm:p-6 animate-in fade-in duration-200">
          <div className="absolute inset-0 bg-black/40 backdrop-blur-xs" onClick={() => setEditingHistoryItem(null)} />
          <div className="relative bg-white rounded-3xl p-6 sm:p-8 max-w-lg w-full shadow-2xl border border-gray-100 z-10 animate-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between mb-5">
              <div>
                <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-orange-500" />
                  Edit Status Entry
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Modify status milestone, location, timestamp, or note.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingHistoryItem(null)}
                className="p-1.5 text-gray-400 hover:text-gray-600 rounded-xl hover:bg-gray-100 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEditStatus} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Status <span className="text-red-500">*</span>
                </label>
                <PremiumSelect
                  value={editStatusForm.status}
                  onChange={(val) => setEditStatusForm((prev: any) => ({ ...prev, status: val }))}
                  options={STATUS_WORKFLOW.map(s => ({ label: s, value: s }))}
                  placeholder="Select status..."
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Location <span className="text-red-500">*</span>
                </label>
                <input
                  required
                  name="location"
                  value={editStatusForm.location}
                  onChange={(e) => setEditStatusForm((prev: any) => ({ ...prev, location: e.target.value }))}
                  className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all text-sm"
                  placeholder="e.g. Surat Hub"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">
                    Date <span className="text-red-500">*</span>
                  </label>
                  <PremiumDatePicker
                    value={editStatusForm.date}
                    onChange={(date) => {
                      const dateStr = date ? formatDateToYYYYMMDD(date) : '';
                      setEditStatusForm((prev: any) => ({ ...prev, date: dateStr }));
                    }}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">
                    Time (IST) <span className="text-red-500">*</span>
                  </label>
                  <PremiumTimePicker
                    value={editStatusForm.time}
                    onChange={(timeStr) => {
                      setEditStatusForm((prev: any) => ({ ...prev, time: timeStr }));
                    }}
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Note (Optional)
                </label>
                <textarea
                  name="note"
                  value={editStatusForm.note}
                  onChange={(e) => setEditStatusForm((prev: any) => ({ ...prev, note: e.target.value }))}
                  rows={2}
                  className="w-full rounded-xl border border-gray-200 px-4 py-2.5 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition-all text-sm"
                  placeholder="Add operational notes or details..."
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingHistoryItem(null)}
                  className="px-4 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600 hover:bg-gray-50 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editLoading || !editStatusForm.status?.trim() || !editStatusForm.location?.trim() || !editStatusForm.date || !editStatusForm.time}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-green-600 hover:bg-green-700 text-sm font-semibold text-white shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {editLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Tracking Attention Warning Modal */}
      <TrackingAlertModal
        open={alertModalOpen}
        alerts={shipmentAlert ? [shipmentAlert] : []}
        hasSnoozedAlerts={Boolean(shipmentAlert && isTrackingAlertSnoozed(shipmentAlert, snoozedKeys))}
        externalNoUpdatesIds={noUpdatesPrompt ? [shipment.id] : undefined}
        onClose={() => setAlertModalOpen(false)}
        onRetrySync={async () => {
          return executeSyncTracking({ rethrowOnError: true, fromModal: true });
        }}
        onChangeCarrier={() => {
          setAlertModalOpen(false);
          if (!isDelivered) {
            setIsEditing(true);
            setTimeout(() => {
              officialTrackingInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              officialTrackingInputRef.current?.focus();
            }, 140);
          }
        }}
        onUpdateManually={() => {
          setAlertModalOpen(false);
          setTimeout(() => {
            updateStatusRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }, 140);
        }}
        onSnooze={(snoozeKey) => {
          snoozeTrackingAlertKey(snoozeKey, undefined, shipmentAlert?.shipment.id ?? shipment.id);
          setSnoozedKeys(getSnoozedAlertKeys());
          setAlertModalOpen(false);
        }}
        onResetSnoozed={() => {
          clearSnoozedTrackingAlerts();
          setSnoozedKeys(new Set());
        }}
      />
      <ProfitDecisionModal
        open={Boolean(pendingProfitAction)}
        trackingId={shipment.tracking_id}
        statusLabel={pendingProfitAction?.statusLabel || shipment.current_status || 'Cancelled/Returned'}
        currentProfit={currentModalProfit}
        busy={profitDecisionBusy}
        errorMessage={profitDecisionError}
        subtitle={pendingProfitAction?.subtitle}
        onChooseZero={() => handleConfirmProfitDecision('zero')}
        onChooseKeep={() => handleConfirmProfitDecision('keep')}
        onEditStatus={handleEditStatusFromProfitModal}
        onCancel={handleCancelProfitModal}
      />
    </div>
  );
}
