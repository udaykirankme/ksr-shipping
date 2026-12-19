import { parseBusinessDateTime, toBusinessDateInput } from './datetime';
import { isCancelledOrReturnedStatus } from './courier/normalization';
import {
  CUSTOMER_TAG_THRESHOLDS,
  extractCountryFromReceiverCity,
  isCustomerInactive,
  normalizeCustomerMobile,
} from './customer-identity';

export interface FinancialShipmentRow {
  id: string;
  tracking_id: string;
  official_tracking_id: string | null;
  booked_date: Date | string;
  created_at?: Date | string;
  shipment_type: string;
  service: string | null;
  service_through?: string | null;
  sender_name: string | null;
  sender_phone: string | null;
  sender_city: string | null;
  origin?: string | null;
  customer_id: string | null;
  receiver_name: string | null;
  receiver_phone?: string | null;
  receiver_city: string | null;
  destination: string | null;
  weight: number | null;
  received_amount: number | null;
  paid_amount: number | null;
  miscellaneous_charges: number | null;
  profit: number | null;
  profit_decision: string | null;
  current_status: string;
}

export interface CoreFinancialMetrics {
  shipments: number;
  totalKgs: number;
  revenue: number;
  cost: number;
  profit: number;
  marginPct: number;
  profitPerKg: number | null;
  pendingProfitCount: number;
}

export interface FinancialYoyComparison {
  hasPriorYear: boolean;
  priorYearLabel: string | null;
  prevYearShipments: number | null;
  shipmentsDiff: number | null;
  shipmentsGrowthPct: number | null;
  prevYearKgs: number | null;
  kgsDiff: number | null;
  kgsGrowthPct: number | null;
  prevYearRevenue: number | null;
  revenueDiff: number | null;
  revenueGrowthPct: number | null;
  prevYearProfit: number | null;
  profitDiff: number | null;
  profitGrowthPct: number | null;
}

export interface FinancialMonthSummary extends CoreFinancialMetrics {
  month: string; // YYYY-MM
  year: number;
  monthNumber: number;
  label: string; // e.g., "December 2026"
  shortLabel: string; // e.g., "Dec 2026"
  yoy: FinancialYoyComparison;
}

export interface FinancialsListData {
  selectedYear: string; // 'all' | 'YYYY' (FY start year)
  availableYears: number[];
  ytd: CoreFinancialMetrics & {
    year: number;
    fyLabel: string;
    throughLabel: string;
    yoy: FinancialYoyComparison;
  };
  totals: CoreFinancialMetrics;
  months: FinancialMonthSummary[];
}

export interface DailyFinancialPoint {
  date: string; // YYYY-MM-DD (IST)
  day: number;
  shipments: number;
  totalKgs: number;
  revenue: number;
  cost: number;
  profit: number;
}

export interface CarrierBreakdownRow extends CoreFinancialMetrics {
  service: string;
  sharePct: number;
}

export interface ServiceThroughBreakdownRow extends CoreFinancialMetrics {
  vendor: string;
}

const KNOWN_SERVICE_THROUGH_NAMES: Record<string, string> = {
  'flytex-logistics-private-limited': 'FLYTEX LOGISTICS PRIVATE LIMITED',
  'ksr-own': 'KSR(own)',
  'firstwin': 'FIRSTWIN',
  'world-first': 'WORLD FIRST',
  'self': 'SELF',
  'courierwala-express': 'COURIERWALA EXPRESS',
  'vamshi-intl-courier-services': 'VAMSHI INTL COURIER SERVICES',
  'tirupati-courier': 'TIRUPATI COURIER',
  'icl': 'ICL',
  'united-express': 'UNITED EXPRESS',
  'own': 'OWN',
};

export function formatServiceThroughDisplayName(
  raw: string | null | undefined
): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return 'Unspecified';
  if (trimmed.toLowerCase() === 'unspecified') return 'Unspecified';

  const normalizedSlug = trimmed.toLowerCase().replace(/\s+/g, '-');
  if (KNOWN_SERVICE_THROUGH_NAMES[normalizedSlug]) {
    return KNOWN_SERVICE_THROUGH_NAMES[normalizedSlug];
  }

  // Convert lowercase kebab-case or plain lowercase slug tokens to readable uppercase display names
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(trimmed)) {
    return trimmed.replace(/-/g, ' ').toUpperCase();
  }

  return trimmed;
}

export interface ShipmentTypeBreakdownRow extends CoreFinancialMetrics {
  shipmentType: string;
  shipmentSharePct: number;
  revenueSharePct: number;
}

export interface TopCustomerProfitRow {
  customerId: string | null;
  name: string;
  mobile: string;
  shipments: number;
  totalKgs: number;
  revenue: number;
  profit: number;
}

export interface DestinationBreakdownRow {
  city: string;
  country: string;
  shipments: number;
  totalKgs: number;
  revenue: number;
  profit: number;
}

export interface CountryBreakdownRow {
  country: string;
  shipments: number;
  totalKgs: number;
  revenue: number;
  profit: number;
}

export interface FinancialMonthShipmentItem {
  id: string;
  tracking_id: string;
  official_tracking_id: string | null;
  booked_date: string;
  shipment_type: string;
  service: string;
  service_through: string | null;
  sender_name: string;
  sender_phone: string;
  sender_city: string;
  customer_id: string | null;
  receiver_name: string;
  receiver_phone: string;
  receiver_city: string;
  destination: string;
  country: string;
  weight: number;
  revenue: number;
  cost: number;
  profit: number;
  profit_decision: string | null;
  current_status: string;
}

export interface FinancialMonthDetailData {
  month: string;
  year: number;
  monthNumber: number;
  label: string;
  shortLabel: string;
  prevMonth: string | null;
  nextMonth: string | null;
  metrics: CoreFinancialMetrics;
  yoy: FinancialYoyComparison;
  dailySeries: DailyFinancialPoint[];
  byCarrier: CarrierBreakdownRow[];
  byServiceThrough: ServiceThroughBreakdownRow[];
  byShipmentType: ShipmentTypeBreakdownRow[];
  topCustomers: TopCustomerProfitRow[];
  byCountry: CountryBreakdownRow[];
  topDestinations: DestinationBreakdownRow[];
  shipments: FinancialMonthShipmentItem[];
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export const YEAR_MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isValidYearMonth(monthStr: string): boolean {
  return YEAR_MONTH_REGEX.test(monthStr);
}

export function formatYearMonthMeta(monthStr: string): {
  year: number;
  monthNumber: number;
  label: string;
  shortLabel: string;
} {
  const [yStr, mStr] = monthStr.split('-');
  const year = Number(yStr);
  const monthNumber = Number(mStr);
  const monthName = MONTH_NAMES[monthNumber - 1] || mStr;
  const shortName = SHORT_MONTH_NAMES[monthNumber - 1] || mStr;
  return {
    year,
    monthNumber,
    label: `${monthName} ${year}`,
    shortLabel: `${shortName} ${year}`,
  };
}

export function getDaysInCalendarMonth(year: number, monthNumber: number): number {
  return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
}

export function getIndianFyStartYear(year: number, monthNumber: number): number {
  return monthNumber >= 4 ? year : year - 1;
}

export function formatIndianFyLabel(fyStartYear: number): string {
  const endShort = String((fyStartYear + 1) % 100).padStart(2, '0');
  return `FY ${fyStartYear}–${endShort}`;
}

export function formatIstYmdDisplay(ymd: string): string {
  const [yStr, mStr, dStr] = ymd.split('-');
  const year = Number(yStr);
  const monthNum = Number(mStr);
  const dayNum = Number(dStr);
  const shortMonth = SHORT_MONTH_NAMES[monthNum - 1] || mStr;
  return `${shortMonth} ${dayNum}, ${year}`;
}

export function getIndianFyWindow(
  fyStartYear: number,
  todayIstYmd: string
): {
  fyStartYear: number;
  fyLabel: string;
  isCurrentFy: boolean;
  startYmd: string;
  endYmd: string;
  priorStartYmd: string;
  priorEndYmd: string;
  throughLabel: string;
  priorLabel: string;
} {
  const todayYear = Number(todayIstYmd.slice(0, 4));
  const todayMonth = Number(todayIstYmd.slice(5, 7));
  const currentFyStartYear = getIndianFyStartYear(todayYear, todayMonth);
  const isCurrentFy = fyStartYear === currentFyStartYear;

  const startYmd = `${fyStartYear}-04-01`;
  const endYmd = isCurrentFy ? todayIstYmd : `${fyStartYear + 1}-03-31`;

  const priorStartYmd = `${fyStartYear - 1}-04-01`;
  const endYear = Number(endYmd.slice(0, 4));
  const endMonth = Number(endYmd.slice(5, 7));
  const endDay = Number(endYmd.slice(8, 10));
  const priorEndYear = endYear - 1;
  const clampedPriorEndDay = Math.min(
    endDay,
    getDaysInCalendarMonth(priorEndYear, endMonth)
  );
  const priorEndYmd = `${priorEndYear}-${String(endMonth).padStart(2, '0')}-${String(
    clampedPriorEndDay
  ).padStart(2, '0')}`;

  return {
    fyStartYear,
    fyLabel: formatIndianFyLabel(fyStartYear),
    isCurrentFy,
    startYmd,
    endYmd,
    priorStartYmd,
    priorEndYmd,
    throughLabel: `${formatIstYmdDisplay(startYmd)} – ${formatIstYmdDisplay(endYmd)}`,
    priorLabel: `${formatIndianFyLabel(fyStartYear - 1)} (${formatIstYmdDisplay(
      priorStartYmd
    )} – ${formatIstYmdDisplay(priorEndYmd)})`,
  };
}

export function formatMonthDayWindowLabel(
  monthStr: string,
  endDay: number
): string {
  const meta = formatYearMonthMeta(monthStr);
  const shortMonth = SHORT_MONTH_NAMES[meta.monthNumber - 1] || String(meta.monthNumber);
  const dayRange = endDay <= 1 ? "1" : `1–${endDay}`;
  return `${shortMonth} ${dayRange}, ${meta.year}`;
}

export function shiftYearMonth(monthStr: string, deltaMonths: number): string {
  const [yStr, mStr] = monthStr.split('-');
  const year = Number(yStr);
  const monthIdx = Number(mStr) - 1;
  const target = new Date(Date.UTC(year, monthIdx + deltaMonths, 1));
  const ty = target.getUTCFullYear();
  const tm = String(target.getUTCMonth() + 1).padStart(2, '0');
  return `${ty}-${tm}`;
}

export function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

interface MutableAccumulator {
  shipments: number;
  totalKgs: number;
  revenue: number;
  profit: number;
  pendingProfitCount: number;
}

function createAccumulator(): MutableAccumulator {
  return {
    shipments: 0,
    totalKgs: 0,
    revenue: 0,
    profit: 0,
    pendingProfitCount: 0,
  };
}

export function isZeroProfitCancelledOrReturned(s: {
  current_status?: string | null;
  profit_decision?: string | null;
}): boolean {
  return isCancelledOrReturnedStatus(s.current_status) && s.profit_decision === 'zero';
}

export function resolveReportFinancialContribution(s: {
  current_status?: string | null;
  profit_decision?: string | null;
  weight?: number | null;
  received_amount?: number | null;
  profit?: number | null;
}): {
  isZeroedCancelReturn: boolean;
  weight: number;
  revenue: number;
  profit: number;
} {
  if (isZeroProfitCancelledOrReturned(s)) {
    return {
      isZeroedCancelReturn: true,
      weight: 0,
      revenue: 0,
      profit: 0,
    };
  }
  return {
    isZeroedCancelReturn: false,
    weight: Number(s.weight) || 0,
    revenue: Number(s.received_amount) || 0,
    profit: Number(s.profit) || 0,
  };
}

export function formatProfitDecisionLabel(decision: string | null | undefined): string {
  switch (decision) {
    case 'pending':
      return 'Pending Review';
    case 'zero':
      return '₹0 (Confirmed)';
    case 'keep':
      return 'Kept';
    default:
      return '—';
  }
}

function addShipmentToAccumulator(acc: MutableAccumulator, s: FinancialShipmentRow) {
  const contrib = resolveReportFinancialContribution(s);
  acc.shipments += 1;
  acc.totalKgs += contrib.weight;
  acc.revenue += contrib.revenue;
  acc.profit += contrib.profit;
  if (s.profit_decision === 'pending') {
    acc.pendingProfitCount += 1;
  }
}

function finalizeMetrics(acc: MutableAccumulator): CoreFinancialMetrics {
  const totalKgs = round2(acc.totalKgs);
  const revenue = round2(acc.revenue);
  const profit = round2(acc.profit);
  const cost = round2(revenue - profit);
  const marginPct = revenue > 0 ? round1((profit / revenue) * 100) : 0;
  const profitPerKg = totalKgs > 0 ? round2(profit / totalKgs) : null;

  return {
    shipments: acc.shipments,
    totalKgs,
    revenue,
    cost,
    profit,
    marginPct,
    profitPerKg,
    pendingProfitCount: acc.pendingProfitCount,
  };
}

function calcGrowthPct(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return round1(((current - previous) / Math.abs(previous)) * 100);
}

export function computeYoyComparison(
  current: CoreFinancialMetrics,
  prior: CoreFinancialMetrics | null | undefined,
  priorYearLabel: string | null = null
): FinancialYoyComparison {
  if (!prior || prior.shipments === 0) {
    return {
      hasPriorYear: false,
      priorYearLabel,
      prevYearShipments: null,
      shipmentsDiff: null,
      shipmentsGrowthPct: null,
      prevYearKgs: null,
      kgsDiff: null,
      kgsGrowthPct: null,
      prevYearRevenue: null,
      revenueDiff: null,
      revenueGrowthPct: null,
      prevYearProfit: null,
      profitDiff: null,
      profitGrowthPct: null,
    };
  }

  return {
    hasPriorYear: true,
    priorYearLabel,
    prevYearShipments: prior.shipments,
    shipmentsDiff: current.shipments - prior.shipments,
    shipmentsGrowthPct: calcGrowthPct(current.shipments, prior.shipments),
    prevYearKgs: prior.totalKgs,
    kgsDiff: round2(current.totalKgs - prior.totalKgs),
    kgsGrowthPct: prior.totalKgs > 0 ? calcGrowthPct(current.totalKgs, prior.totalKgs) : null,
    prevYearRevenue: prior.revenue,
    revenueDiff: round2(current.revenue - prior.revenue),
    revenueGrowthPct: prior.revenue > 0 ? calcGrowthPct(current.revenue, prior.revenue) : null,
    prevYearProfit: prior.profit,
    profitDiff: round2(current.profit - prior.profit),
    profitGrowthPct: calcGrowthPct(current.profit, prior.profit),
  };
}

export function buildFinancialsOverview(
  rows: FinancialShipmentRow[],
  selectedYearParam: string = 'all',
  now: Date = new Date()
): FinancialsListData {
  const monthAccumulators = new Map<string, MutableAccumulator>();
  const fyStartYearSet = new Set<number>();

  const todayIstYmd = toBusinessDateInput(now); // YYYY-MM-DD in IST
  const currentIstYear = Number(todayIstYmd.slice(0, 4));
  const currentIstMonth = Number(todayIstYmd.slice(5, 7));
  const currentFyStartYear = getIndianFyStartYear(currentIstYear, currentIstMonth);

  const indexedRows = rows.map((s) => {
    const ymd = toBusinessDateInput(s.booked_date);
    const month = ymd.slice(0, 7);
    const year = Number(ymd.slice(0, 4));
    const monthNumber = Number(ymd.slice(5, 7));
    const fyStartYear = isValidYearMonth(month)
      ? getIndianFyStartYear(year, monthNumber)
      : 0;
    return { row: s, ymd, month, year, monthNumber, fyStartYear };
  });

  for (const item of indexedRows) {
    if (!isValidYearMonth(item.month)) continue;
    fyStartYearSet.add(item.fyStartYear);
    const acc = monthAccumulators.get(item.month) || createAccumulator();
    addShipmentToAccumulator(acc, item.row);
    monthAccumulators.set(item.month, acc);
  }

  const availableYears = Array.from(fyStartYearSet).sort((a, b) => b - a);
  if (!availableYears.includes(currentFyStartYear)) {
    availableYears.unshift(currentFyStartYear);
    availableYears.sort((a, b) => b - a);
  }

  const normalizedMatch =
    selectedYearParam && selectedYearParam !== 'all'
      ? selectedYearParam.trim().match(/^(?:fy[\s-]*)?(\d{4})/i)
      : null;
  const normalizedYear = normalizedMatch ? normalizedMatch[1] : 'all';

  const finalizedByMonth = new Map<string, CoreFinancialMetrics>();
  for (const [m, acc] of monthAccumulators.entries()) {
    finalizedByMonth.set(m, finalizeMetrics(acc));
  }

  const months: FinancialMonthSummary[] = [];
  const filteredTotalAcc = createAccumulator();

  const sortedMonthKeys = Array.from(finalizedByMonth.keys()).sort((a, b) =>
    b.localeCompare(a)
  );

  for (const monthKey of sortedMonthKeys) {
    const meta = formatYearMonthMeta(monthKey);
    const monthFyStartYear = getIndianFyStartYear(meta.year, meta.monthNumber);
    if (normalizedYear !== 'all' && String(monthFyStartYear) !== normalizedYear) {
      continue;
    }

    const metrics = finalizedByMonth.get(monthKey)!;
    const rawAcc = monthAccumulators.get(monthKey)!;
    filteredTotalAcc.shipments += rawAcc.shipments;
    filteredTotalAcc.totalKgs += rawAcc.totalKgs;
    filteredTotalAcc.revenue += rawAcc.revenue;
    filteredTotalAcc.profit += rawAcc.profit;
    filteredTotalAcc.pendingProfitCount += rawAcc.pendingProfitCount;

    const priorMonthKey = `${meta.year - 1}-${String(meta.monthNumber).padStart(2, '0')}`;
    const priorMetrics = finalizedByMonth.get(priorMonthKey) ?? null;
    const priorLabel = formatYearMonthMeta(priorMonthKey).shortLabel;

    months.push({
      month: monthKey,
      year: meta.year,
      monthNumber: meta.monthNumber,
      label: meta.label,
      shortLabel: meta.shortLabel,
      ...metrics,
      yoy: computeYoyComparison(metrics, priorMetrics, priorLabel),
    });
  }

  // Indian Financial Year (Apr 1 - Mar 31 IST) summary for target FY
  const targetFyStartYear =
    normalizedYear !== 'all' ? Number(normalizedYear) : currentFyStartYear;
  const fyWindow = getIndianFyWindow(targetFyStartYear, todayIstYmd);

  const fyCurrentAcc = createAccumulator();
  const fyPriorAcc = createAccumulator();

  for (const item of indexedRows) {
    if (!isValidYearMonth(item.month)) continue;
    if (item.ymd >= fyWindow.startYmd && item.ymd <= fyWindow.endYmd) {
      addShipmentToAccumulator(fyCurrentAcc, item.row);
    } else if (
      item.ymd >= fyWindow.priorStartYmd &&
      item.ymd <= fyWindow.priorEndYmd
    ) {
      addShipmentToAccumulator(fyPriorAcc, item.row);
    }
  }

  const fyMetrics = finalizeMetrics(fyCurrentAcc);
  const fyPriorMetrics = finalizeMetrics(fyPriorAcc);

  return {
    selectedYear: normalizedYear,
    availableYears,
    ytd: {
      year: targetFyStartYear,
      fyLabel: fyWindow.fyLabel,
      throughLabel: fyWindow.throughLabel,
      ...fyMetrics,
      yoy: computeYoyComparison(
        fyMetrics,
        fyPriorMetrics.shipments > 0 ? fyPriorMetrics : null,
        formatIndianFyLabel(targetFyStartYear - 1)
      ),
    },
    totals: finalizeMetrics(filteredTotalAcc),
    months,
  };
}

export function buildFinancialMonthDetail(
  rows: FinancialShipmentRow[],
  monthStr: string,
  now: Date = new Date()
): FinancialMonthDetailData {
  const meta = formatYearMonthMeta(monthStr);
  const priorMonthKey = `${meta.year - 1}-${String(meta.monthNumber).padStart(2, '0')}`;

  const currentIstMonth = toBusinessDateInput(now).slice(0, 7);
  const prevCalendarMonth = shiftYearMonth(monthStr, -1);
  const nextCalendarMonth = shiftYearMonth(monthStr, 1);

  const monthAcc = createAccumulator();
  const priorAcc = createAccumulator();

  const dailyMap = new Map<string, MutableAccumulator>();
  const carrierMap = new Map<string, MutableAccumulator>();
  const serviceThroughMap = new Map<
    string,
    {
      acc: MutableAccumulator;
      variants: Map<string, number>;
    }
  >();
  const typeMap = new Map<string, MutableAccumulator>();
  const customerMap = new Map<
    string,
    {
      customerId: string | null;
      name: string;
      mobile: string;
      shipments: number;
      totalKgs: number;
      revenue: number;
      profit: number;
    }
  >();
  const countryMap = new Map<
    string,
    {
      country: string;
      shipments: number;
      totalKgs: number;
      revenue: number;
      profit: number;
    }
  >();
  const destMap = new Map<
    string,
    {
      city: string;
      country: string;
      shipments: number;
      totalKgs: number;
      revenue: number;
      profit: number;
    }
  >();

  const shipments: FinancialMonthShipmentItem[] = [];
  let maxDataMonth = monthStr;

  for (const s of rows) {
    const ymd = toBusinessDateInput(s.booked_date);
    const rowMonth = ymd.slice(0, 7);
    if (rowMonth > maxDataMonth) maxDataMonth = rowMonth;

    if (rowMonth === priorMonthKey) {
      addShipmentToAccumulator(priorAcc, s);
      continue;
    }

    if (rowMonth !== monthStr) continue;

    addShipmentToAccumulator(monthAcc, s);

    // Daily bucket
    const dayAcc = dailyMap.get(ymd) || createAccumulator();
    addShipmentToAccumulator(dayAcc, s);
    dailyMap.set(ymd, dayAcc);

    // Carrier/Service bucket
    const serviceKey = (s.service || 'Unknown').trim().toUpperCase();
    const carrierAcc = carrierMap.get(serviceKey) || createAccumulator();
    addShipmentToAccumulator(carrierAcc, s);
    carrierMap.set(serviceKey, carrierAcc);

    // Service Through (Vendor) bucket (case-insensitive grouping on clean display name)
    const vendorDisplay = formatServiceThroughDisplayName(s.service_through);
    const vendorKey =
      vendorDisplay === 'Unspecified' ? '__unspecified__' : vendorDisplay.toLowerCase();
    const vendorEntry = serviceThroughMap.get(vendorKey) || {
      acc: createAccumulator(),
      variants: new Map<string, number>(),
    };
    addShipmentToAccumulator(vendorEntry.acc, s);
    vendorEntry.variants.set(
      vendorDisplay,
      (vendorEntry.variants.get(vendorDisplay) || 0) + 1
    );
    serviceThroughMap.set(vendorKey, vendorEntry);

    // Domestic vs International vs Packing
    const typeKey = (s.shipment_type || 'Domestic').trim();
    const typeAcc = typeMap.get(typeKey) || createAccumulator();
    addShipmentToAccumulator(typeAcc, s);
    typeMap.set(typeKey, typeAcc);

    // Top Customers by Profit
    const normPhone = normalizeCustomerMobile(s.sender_phone) || (s.sender_phone || '').trim();
    const custKey = s.customer_id || (normPhone ? `phone:${normPhone}` : `name:${(s.sender_name || 'Walk-in').trim().toLowerCase()}`);
    const contrib = resolveReportFinancialContribution(s);
    const weight = contrib.weight;
    const revenue = contrib.revenue;
    const profit = contrib.profit;
    const cost = contrib.isZeroedCancelReturn ? 0 : round2(revenue - profit);

    const existingCust = customerMap.get(custKey);
    if (existingCust) {
      existingCust.shipments += 1;
      existingCust.totalKgs += weight;
      existingCust.revenue += revenue;
      existingCust.profit += profit;
    } else {
      customerMap.set(custKey, {
        customerId: s.customer_id || null,
        name: (s.sender_name || 'Walk-in Customer').trim(),
        mobile: normPhone || '—',
        shipments: 1,
        totalKgs: weight,
        revenue,
        profit,
      });
    }

    // Country & Destination City breakdown
    const country = extractCountryFromReceiverCity(
      s.receiver_city,
      s.shipment_type,
      s.destination
    );
    const countryEntry = countryMap.get(country);
    if (countryEntry) {
      countryEntry.shipments += 1;
      countryEntry.totalKgs += weight;
      countryEntry.revenue += revenue;
      countryEntry.profit += profit;
    } else {
      countryMap.set(country, {
        country,
        shipments: 1,
        totalKgs: weight,
        revenue,
        profit,
      });
    }

    const cityLabel = (s.receiver_city || s.destination || (s.shipment_type === 'Packing' ? 'KSR Office' : '—')).trim();
    const destKey = `${cityLabel.toLowerCase()}|${country.toLowerCase()}`;
    const destEntry = destMap.get(destKey);
    if (destEntry) {
      destEntry.shipments += 1;
      destEntry.totalKgs += weight;
      destEntry.revenue += revenue;
      destEntry.profit += profit;
    } else {
      destMap.set(destKey, {
        city: cityLabel,
        country,
        shipments: 1,
        totalKgs: weight,
        revenue,
        profit,
      });
    }

    shipments.push({
      id: s.id,
      tracking_id: s.tracking_id,
      official_tracking_id: s.official_tracking_id,
      booked_date:
        s.booked_date instanceof Date ? s.booked_date.toISOString() : String(s.booked_date),
      shipment_type: typeKey,
      service: s.service || '—',
      service_through: vendorDisplay === 'Unspecified' ? null : vendorDisplay,
      sender_name: s.sender_name || '—',
      sender_phone: (s.sender_phone || '').trim() || '—',
      sender_city: s.sender_city || '—',
      customer_id: s.customer_id,
      receiver_name: s.receiver_name || '—',
      receiver_phone: (s.receiver_phone || '').trim() || '—',
      receiver_city: s.receiver_city || '—',
      destination: s.destination || '—',
      country,
      weight: round2(Number(s.weight) || 0),
      revenue: round2(revenue),
      cost,
      profit: round2(profit),
      profit_decision: s.profit_decision,
      current_status: s.current_status,
    });
  }

  const metrics = finalizeMetrics(monthAcc);
  const priorMetrics = finalizeMetrics(priorAcc);
  const yoy = computeYoyComparison(
    metrics,
    priorMetrics,
    formatYearMonthMeta(priorMonthKey).shortLabel
  );

  // Full calendar-day series for the month (01..daysInMonth)
  const daysInMonth = new Date(Date.UTC(meta.year, meta.monthNumber, 0)).getUTCDate();
  const dailySeries: DailyFinancialPoint[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const dayStr = String(d).padStart(2, '0');
    const dateKey = `${monthStr}-${dayStr}`;
    const acc = dailyMap.get(dateKey);
    const fin = acc ? finalizeMetrics(acc) : null;
    dailySeries.push({
      date: dateKey,
      day: d,
      shipments: fin?.shipments ?? 0,
      totalKgs: fin?.totalKgs ?? 0,
      revenue: fin?.revenue ?? 0,
      cost: fin?.cost ?? 0,
      profit: fin?.profit ?? 0,
    });
  }

  const byCarrier: CarrierBreakdownRow[] = Array.from(carrierMap.entries())
    .map(([service, acc]) => {
      const m = finalizeMetrics(acc);
      return {
        service,
        ...m,
        sharePct: metrics.revenue > 0 ? round1((m.revenue / metrics.revenue) * 100) : 0,
      };
    })
    .sort((a, b) => b.profit - a.profit || b.shipments - a.shipments);

  const byServiceThrough: ServiceThroughBreakdownRow[] = Array.from(
    serviceThroughMap.values()
  )
    .map(({ acc, variants }) => {
      let vendor = 'Unspecified';
      let bestCount = -1;
      for (const [label, count] of variants.entries()) {
        if (count > bestCount) {
          bestCount = count;
          vendor = label;
        }
      }
      return {
        vendor,
        ...finalizeMetrics(acc),
      };
    })
    .sort((a, b) => b.profit - a.profit || b.shipments - a.shipments);

  const byShipmentType: ShipmentTypeBreakdownRow[] = Array.from(typeMap.entries())
    .map(([shipmentType, acc]) => {
      const m = finalizeMetrics(acc);
      return {
        shipmentType,
        ...m,
        shipmentSharePct:
          metrics.shipments > 0 ? round1((m.shipments / metrics.shipments) * 100) : 0,
        revenueSharePct:
          metrics.revenue > 0 ? round1((m.revenue / metrics.revenue) * 100) : 0,
      };
    })
    .sort((a, b) => b.revenue - a.revenue || b.shipments - a.shipments);

  const topCustomers: TopCustomerProfitRow[] = Array.from(customerMap.values())
    .map((c) => ({
      ...c,
      totalKgs: round2(c.totalKgs),
      revenue: round2(c.revenue),
      profit: round2(c.profit),
    }))
    .sort((a, b) => b.profit - a.profit || b.revenue - a.revenue)
    .slice(0, 5);

  const byCountry: CountryBreakdownRow[] = Array.from(countryMap.values())
    .map((c) => ({
      ...c,
      totalKgs: round2(c.totalKgs),
      revenue: round2(c.revenue),
      profit: round2(c.profit),
    }))
    .sort((a, b) => b.shipments - a.shipments || b.totalKgs - a.totalKgs);

  const topDestinations: DestinationBreakdownRow[] = Array.from(destMap.values())
    .map((d) => ({
      ...d,
      totalKgs: round2(d.totalKgs),
      revenue: round2(d.revenue),
      profit: round2(d.profit),
    }))
    .sort((a, b) => b.shipments - a.shipments || b.totalKgs - a.totalKgs);

  const maxAllowedNext = currentIstMonth > maxDataMonth ? currentIstMonth : maxDataMonth;

  return {
    month: monthStr,
    year: meta.year,
    monthNumber: meta.monthNumber,
    label: meta.label,
    shortLabel: meta.shortLabel,
    prevMonth: prevCalendarMonth,
    nextMonth: nextCalendarMonth <= maxAllowedNext ? nextCalendarMonth : null,
    metrics,
    yoy,
    dailySeries,
    byCarrier,
    byServiceThrough,
    byShipmentType,
    topCustomers,
    byCountry,
    topDestinations,
    shipments,
  };
}

// --- Phase 5: Overview Dashboard & Carriers & Destinations Reports (Asia/Kolkata IST) ---

export interface IstDateBounds {
  gte?: Date;
  lt?: Date;
  lte?: Date;
}

function shiftUtcCalendarDays(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function resolveIstDateBounds(
  params: {
    dateFilter?: string;
    year?: string;
    startDate?: string;
    endDate?: string;
    useFinancialYear?: boolean;
  },
  now: Date = new Date()
): IstDateBounds | undefined {
  const todayIst = toBusinessDateInput(now); // YYYY-MM-DD
  const [yStr, mStr, dStr] = todayIst.split('-');
  const currentYear = Number(yStr);
  const currentMonth = Number(mStr);
  const yearMatch =
    params.year && params.year !== 'all'
      ? params.year.trim().match(/^(?:fy[\s-]*)?(\d{4})/i)
      : null;
  const yearParam = yearMatch ? Number(yearMatch[1]) : null;
  const isFyMode =
    Boolean(params.useFinancialYear) ||
    Boolean(params.year && /^fy[\s-]*\d{4}/i.test(params.year.trim()));
  const df = params.dateFilter || 'all-time';

  let range: IstDateBounds | undefined;

  if (df === 'today') {
    range = {
      gte: parseBusinessDateTime(`${todayIst}T00:00:00`),
      lt: parseBusinessDateTime(`${shiftUtcCalendarDays(todayIst, 1)}T00:00:00`),
    };
  } else if (df === 'yesterday') {
    const yesterday = shiftUtcCalendarDays(todayIst, -1);
    range = {
      gte: parseBusinessDateTime(`${yesterday}T00:00:00`),
      lt: parseBusinessDateTime(`${todayIst}T00:00:00`),
    };
  } else if (df === 'this-week') {
    const dt = new Date(Date.UTC(currentYear, currentMonth - 1, Number(dStr)));
    const weekStart = shiftUtcCalendarDays(todayIst, -dt.getUTCDay());
    range = { gte: parseBusinessDateTime(`${weekStart}T00:00:00`) };
  } else if (df === 'last-week') {
    const dt = new Date(Date.UTC(currentYear, currentMonth - 1, Number(dStr)));
    const thisWeekStart = shiftUtcCalendarDays(todayIst, -dt.getUTCDay());
    const lastWeekStart = shiftUtcCalendarDays(thisWeekStart, -7);
    range = {
      gte: parseBusinessDateTime(`${lastWeekStart}T00:00:00`),
      lt: parseBusinessDateTime(`${thisWeekStart}T00:00:00`),
    };
  } else if (df === 'this-month') {
    const startMonth = `${yStr}-${mStr}-01`;
    const nextMonth = shiftYearMonth(`${yStr}-${mStr}`, 1);
    range = {
      gte: parseBusinessDateTime(`${startMonth}T00:00:00`),
      lt: parseBusinessDateTime(`${nextMonth}-01T00:00:00`),
    };
  } else if (df === 'last-month') {
    const lastMonth = shiftYearMonth(`${yStr}-${mStr}`, -1);
    const thisMonth = `${yStr}-${mStr}`;
    range = {
      gte: parseBusinessDateTime(`${lastMonth}-01T00:00:00`),
      lt: parseBusinessDateTime(`${thisMonth}-01T00:00:00`),
    };
  } else if (df === 'last-12-months') {
    const startMonth = shiftYearMonth(`${yStr}-${mStr}`, -11);
    range = { gte: parseBusinessDateTime(`${startMonth}-01T00:00:00`) };
  } else if (df === 'this-fy') {
    const fyStartYear = getIndianFyStartYear(currentYear, currentMonth);
    range = {
      gte: parseBusinessDateTime(`${fyStartYear}-04-01T00:00:00`),
      lt: parseBusinessDateTime(`${fyStartYear + 1}-04-01T00:00:00`),
    };
  } else if (df === 'last-fy') {
    const fyStartYear = getIndianFyStartYear(currentYear, currentMonth) - 1;
    range = {
      gte: parseBusinessDateTime(`${fyStartYear}-04-01T00:00:00`),
      lt: parseBusinessDateTime(`${fyStartYear + 1}-04-01T00:00:00`),
    };
  } else if (df === 'custom' && (params.startDate || params.endDate)) {
    range = {};
    if (params.startDate) {
      range.gte = parseBusinessDateTime(`${params.startDate}T00:00:00`);
    }
    if (params.endDate) {
      range.lte = parseBusinessDateTime(`${params.endDate}T23:59:59`);
    }
  }

  if (yearParam !== null) {
    const yearStart = isFyMode
      ? parseBusinessDateTime(`${yearParam}-04-01T00:00:00`)
      : parseBusinessDateTime(`${yearParam}-01-01T00:00:00`);
    const yearEnd = isFyMode
      ? parseBusinessDateTime(`${yearParam + 1}-04-01T00:00:00`)
      : parseBusinessDateTime(`${yearParam + 1}-01-01T00:00:00`);
    if (!range) {
      return { gte: yearStart, lt: yearEnd };
    }
    const gte = range.gte && range.gte > yearStart ? range.gte : yearStart;
    const upperBound =
      range.lt && range.lt < yearEnd
        ? { lt: range.lt }
        : range.lte && range.lte < yearEnd
          ? { lte: range.lte }
          : { lt: yearEnd };
    return { gte, ...upperBound };
  }

  return range;
}

function matchesIstBounds(bookedDate: Date | string, bounds?: IstDateBounds): boolean {
  if (!bounds) return true;
  const d = bookedDate instanceof Date ? bookedDate : new Date(bookedDate);
  if (Number.isNaN(d.getTime())) return false;
  if (bounds.gte && d < bounds.gte) return false;
  if (bounds.lt && d >= bounds.lt) return false;
  if (bounds.lte && d > bounds.lte) return false;
  return true;
}

export interface OverviewPeriodBucket {
  month: string;
  label: string;
  shortLabel: string;
  windowLabel: string;
  startDay: number;
  endDay: number;
  metrics: CoreFinancialMetrics;
}

export interface OverviewQuickAlert {
  id: string;
  severity: 'warning' | 'danger' | 'info' | 'success';
  title: string;
  message: string;
  count?: number;
  linkHref: string;
  linkLabel: string;
}

export interface OverviewMonthlyTrendPoint {
  month: string;
  shortLabel: string;
  label: string;
  shipments: number;
  totalKgs: number;
  revenue: number;
  cost: number;
  profit: number;
}

export interface ReportsOverviewData {
  dateFilter: string;
  periodMetrics: CoreFinancialMetrics;
  periodComparison: {
    thisMonth: OverviewPeriodBucket;
    lastMonth: OverviewPeriodBucket;
    sameMonthLastYear: OverviewPeriodBucket & { hasData: boolean };
    vsLastMonth: FinancialYoyComparison;
    vsLastYear: FinancialYoyComparison;
  };
  trend12Months: OverviewMonthlyTrendPoint[];
  topCustomers: TopCustomerProfitRow[];
  topCountries: CountryBreakdownRow[];
  topCities: DestinationBreakdownRow[];
  customerSplit: {
    totalActiveCustomers: number;
    newCustomers: number;
    repeatCustomers: number;
    newShipments: number;
    repeatShipments: number;
    newRevenue: number;
    repeatRevenue: number;
    repeatCustomerPct: number;
  };
  alerts: OverviewQuickAlert[];
}

export function buildReportsOverviewDashboard(
  rows: FinancialShipmentRow[],
  dateFilter: string = 'this-month',
  now: Date = new Date()
): ReportsOverviewData {
  const todayIst = toBusinessDateInput(now);
  const thisMonthKey = todayIst.slice(0, 7);
  const currentIstDay = Math.max(1, Number(todayIst.slice(8, 10)) || 1);
  const lastMonthKey = shiftYearMonth(thisMonthKey, -1);
  const thisMeta = formatYearMonthMeta(thisMonthKey);
  const lastYearMonthKey = `${thisMeta.year - 1}-${String(thisMeta.monthNumber).padStart(2, '0')}`;

  const thisMonthMeta = formatYearMonthMeta(thisMonthKey);
  const lastMonthMeta = formatYearMonthMeta(lastMonthKey);
  const lastYearMeta = formatYearMonthMeta(lastYearMonthKey);

  const thisMonthEndDay = Math.min(
    currentIstDay,
    getDaysInCalendarMonth(thisMonthMeta.year, thisMonthMeta.monthNumber)
  );
  const lastMonthEndDay = Math.min(
    currentIstDay,
    getDaysInCalendarMonth(lastMonthMeta.year, lastMonthMeta.monthNumber)
  );
  const lastYearEndDay = Math.min(
    currentIstDay,
    getDaysInCalendarMonth(lastYearMeta.year, lastYearMeta.monthNumber)
  );

  const monthAccMap = new Map<string, MutableAccumulator>();
  const thisMonthWindowAcc = createAccumulator();
  const lastMonthWindowAcc = createAccumulator();
  const lastYearWindowAcc = createAccumulator();
  const lifetimeCountBySender = new Map<string, number>();
  const latestBookedBySender = new Map<
    string,
    { lastBooked: Date; name: string; customerId: string | null }
  >();

  let totalPendingAllTime = 0;

  for (const s of rows) {
    const rowDateIst = toBusinessDateInput(s.booked_date);
    const rowMonth = rowDateIst.slice(0, 7);
    const rowDay = Number(rowDateIst.slice(8, 10)) || 0;
    if (isValidYearMonth(rowMonth)) {
      const mAcc = monthAccMap.get(rowMonth) || createAccumulator();
      addShipmentToAccumulator(mAcc, s);
      monthAccMap.set(rowMonth, mAcc);

      if (rowMonth === thisMonthKey && rowDay >= 1 && rowDay <= thisMonthEndDay) {
        addShipmentToAccumulator(thisMonthWindowAcc, s);
      } else if (rowMonth === lastMonthKey && rowDay >= 1 && rowDay <= lastMonthEndDay) {
        addShipmentToAccumulator(lastMonthWindowAcc, s);
      } else if (rowMonth === lastYearMonthKey && rowDay >= 1 && rowDay <= lastYearEndDay) {
        addShipmentToAccumulator(lastYearWindowAcc, s);
      }
    }

    if (s.profit_decision === 'pending') {
      totalPendingAllTime += 1;
    }

    const normPhone = normalizeCustomerMobile(s.sender_phone) || (s.sender_phone || '').trim();
    const senderKey =
      s.customer_id ||
      (normPhone ? `phone:${normPhone}` : `name:${(s.sender_name || 'Walk-in').trim().toLowerCase()}`);

    lifetimeCountBySender.set(senderKey, (lifetimeCountBySender.get(senderKey) || 0) + 1);

    const bd = s.booked_date instanceof Date ? s.booked_date : new Date(s.booked_date);
    if (!Number.isNaN(bd.getTime())) {
      const existingLatest = latestBookedBySender.get(senderKey);
      if (!existingLatest || bd > existingLatest.lastBooked) {
        latestBookedBySender.set(senderKey, {
          lastBooked: bd,
          name: (s.sender_name || 'Customer').trim(),
          customerId: s.customer_id || null,
        });
      }
    }
  }

  const getMonthMetrics = (key: string) =>
    finalizeMetrics(monthAccMap.get(key) || createAccumulator());

  const thisMonthWindowLabel = formatMonthDayWindowLabel(thisMonthKey, thisMonthEndDay);
  const lastMonthWindowLabel = formatMonthDayWindowLabel(lastMonthKey, lastMonthEndDay);
  const lastYearWindowLabel = formatMonthDayWindowLabel(lastYearMonthKey, lastYearEndDay);

  const thisMonthMetrics = finalizeMetrics(thisMonthWindowAcc);
  const lastMonthMetrics = finalizeMetrics(lastMonthWindowAcc);
  const lastYearMetrics = finalizeMetrics(lastYearWindowAcc);

  const vsLastMonth = computeYoyComparison(
    thisMonthMetrics,
    lastMonthMetrics,
    lastMonthWindowLabel
  );
  const vsLastYear = computeYoyComparison(
    thisMonthMetrics,
    lastYearMetrics,
    lastYearWindowLabel
  );

  // 12-month trend ending at current IST month
  const trend12Months: OverviewMonthlyTrendPoint[] = [];
  for (let offset = -11; offset <= 0; offset++) {
    const key = shiftYearMonth(thisMonthKey, offset);
    const m = formatYearMonthMeta(key);
    const fin = getMonthMetrics(key);
    trend12Months.push({
      month: key,
      shortLabel: m.shortLabel,
      label: m.label,
      shipments: fin.shipments,
      totalKgs: fin.totalKgs,
      revenue: fin.revenue,
      cost: fin.cost,
      profit: fin.profit,
    });
  }

  // Active filtered period slice
  const bounds = resolveIstDateBounds({ dateFilter }, now);
  const periodRows = rows.filter((s) => matchesIstBounds(s.booked_date, bounds));

  const periodAcc = createAccumulator();
  const customerMap = new Map<
    string,
    {
      customerId: string | null;
      name: string;
      mobile: string;
      shipments: number;
      totalKgs: number;
      revenue: number;
      profit: number;
    }
  >();
  const countryMap = new Map<
    string,
    { country: string; shipments: number; totalKgs: number; revenue: number; profit: number }
  >();
  const cityMap = new Map<
    string,
    { city: string; country: string; shipments: number; totalKgs: number; revenue: number; profit: number }
  >();

  const periodNewSenders = new Set<string>();
  const periodRepeatSenders = new Set<string>();
  let newShipments = 0;
  let repeatShipments = 0;
  let newRevenue = 0;
  let repeatRevenue = 0;
  let negativeProfitShipments = 0;
  let zeroProfitShipments = 0;

  for (const s of periodRows) {
    addShipmentToAccumulator(periodAcc, s);

    const contrib = resolveReportFinancialContribution(s);
    const weight = contrib.weight;
    const revenue = contrib.revenue;
    const profit = contrib.profit;

    if (profit < 0) negativeProfitShipments += 1;
    else if (!contrib.isZeroedCancelReturn && profit === 0) zeroProfitShipments += 1;

    const normPhone = normalizeCustomerMobile(s.sender_phone) || (s.sender_phone || '').trim();
    const senderKey =
      s.customer_id ||
      (normPhone ? `phone:${normPhone}` : `name:${(s.sender_name || 'Walk-in').trim().toLowerCase()}`);

    const lifetimeCount = lifetimeCountBySender.get(senderKey) || 1;
    if (lifetimeCount >= CUSTOMER_TAG_THRESHOLDS.REPEAT_MIN) {
      periodRepeatSenders.add(senderKey);
      repeatShipments += 1;
      repeatRevenue += revenue;
    } else {
      periodNewSenders.add(senderKey);
      newShipments += 1;
      newRevenue += revenue;
    }

    const existingCust = customerMap.get(senderKey);
    if (existingCust) {
      existingCust.shipments += 1;
      existingCust.totalKgs += weight;
      existingCust.revenue += revenue;
      existingCust.profit += profit;
    } else {
      customerMap.set(senderKey, {
        customerId: s.customer_id || null,
        name: (s.sender_name || 'Walk-in Customer').trim(),
        mobile: normPhone || '—',
        shipments: 1,
        totalKgs: weight,
        revenue,
        profit,
      });
    }

    const country = extractCountryFromReceiverCity(
      s.receiver_city,
      s.shipment_type,
      s.destination
    );
    const cEntry = countryMap.get(country);
    if (cEntry) {
      cEntry.shipments += 1;
      cEntry.totalKgs += weight;
      cEntry.revenue += revenue;
      cEntry.profit += profit;
    } else {
      countryMap.set(country, {
        country,
        shipments: 1,
        totalKgs: weight,
        revenue,
        profit,
      });
    }

    const cityLabel = (
      s.receiver_city ||
      s.destination ||
      (s.shipment_type === 'Packing' ? 'KSR Office' : '—')
    ).trim();
    const cityKey = `${cityLabel.toLowerCase()}|${country.toLowerCase()}`;
    const cityEntry = cityMap.get(cityKey);
    if (cityEntry) {
      cityEntry.shipments += 1;
      cityEntry.totalKgs += weight;
      cityEntry.revenue += revenue;
      cityEntry.profit += profit;
    } else {
      cityMap.set(cityKey, {
        city: cityLabel,
        country,
        shipments: 1,
        totalKgs: weight,
        revenue,
        profit,
      });
    }
  }

  const periodMetrics = finalizeMetrics(periodAcc);

  const topCustomers: TopCustomerProfitRow[] = Array.from(customerMap.values())
    .map((c) => ({
      ...c,
      totalKgs: round2(c.totalKgs),
      revenue: round2(c.revenue),
      profit: round2(c.profit),
    }))
    .sort((a, b) => b.profit - a.profit || b.revenue - a.revenue)
    .slice(0, 5);

  const topCountries: CountryBreakdownRow[] = Array.from(countryMap.values())
    .map((c) => ({
      ...c,
      totalKgs: round2(c.totalKgs),
      revenue: round2(c.revenue),
      profit: round2(c.profit),
    }))
    .sort((a, b) => b.shipments - a.shipments || b.totalKgs - a.totalKgs)
    .slice(0, 5);

  const topCities: DestinationBreakdownRow[] = Array.from(cityMap.values())
    .map((d) => ({
      ...d,
      totalKgs: round2(d.totalKgs),
      revenue: round2(d.revenue),
      profit: round2(d.profit),
    }))
    .sort((a, b) => b.shipments - a.shipments || b.totalKgs - a.totalKgs)
    .slice(0, 5);

  const newCustomers = periodNewSenders.size;
  const repeatCustomers = periodRepeatSenders.size;
  const totalActiveCustomers = newCustomers + repeatCustomers;
  const repeatCustomerPct =
    totalActiveCustomers > 0 ? round1((repeatCustomers / totalActiveCustomers) * 100) : 0;

  // Rule-Based Quick Alerts
  let inactiveCustomersCount = 0;
  for (const info of latestBookedBySender.values()) {
    if (isCustomerInactive(info.lastBooked, now)) {
      inactiveCustomersCount += 1;
    }
  }

  const zeroOrNegCount = negativeProfitShipments + zeroProfitShipments;
  const pendingTotal = Math.max(periodMetrics.pendingProfitCount, totalPendingAllTime);

  const alerts: OverviewQuickAlert[] = [
    {
      id: 'inactive-customers',
      severity: inactiveCustomersCount > 0 ? 'warning' : 'success',
      title: `Inactive Customers (${CUSTOMER_TAG_THRESHOLDS.INACTIVE_MONTHS}+ Months)`,
      message:
        inactiveCustomersCount > 0
          ? `${inactiveCustomersCount} saved ${inactiveCustomersCount === 1 ? 'customer has' : 'customers have'} not shipped in ${CUSTOMER_TAG_THRESHOLDS.INACTIVE_MONTHS}+ months.`
          : `All tracked customers shipped within the last ${CUSTOMER_TAG_THRESHOLDS.INACTIVE_MONTHS} months.`,
      count: inactiveCustomersCount,
      linkHref: '/admin/dashboard/alerts?card=inactive_customer',
      linkLabel: 'View in Alerts',
    },
    {
      id: 'zero-neg-profit',
      severity: negativeProfitShipments > 0 ? 'danger' : zeroProfitShipments > 0 ? 'warning' : 'success',
      title: 'Zero / Negative Profit Shipments',
      message:
        zeroOrNegCount > 0
          ? `${zeroOrNegCount} ${zeroOrNegCount === 1 ? 'shipment' : 'shipments'} in selected range with ≤ ₹0 profit (${negativeProfitShipments} negative, ${zeroProfitShipments} zero).`
          : 'Every shipment in the selected range recorded positive profit.',
      count: zeroOrNegCount,
      linkHref: '/admin/dashboard/alerts?card=zero_negative_profit',
      linkLabel: 'View in Alerts',
    },
    {
      id: 'pending-profit-decisions',
      severity: pendingTotal > 0 ? 'warning' : 'success',
      title: 'Pending Profit Confirmations',
      message:
        pendingTotal > 0
          ? `${pendingTotal} cancelled/returned ${pendingTotal === 1 ? 'shipment is' : 'shipments are'} awaiting profit confirmation.`
          : 'No cancelled or returned shipments awaiting profit confirmation.',
      count: pendingTotal,
      linkHref: '/admin/dashboard/alerts?card=pending_profit',
      linkLabel: 'View in Alerts',
    },
    {
      id: 'yoy-profit-change',
      severity: !vsLastYear.hasPriorYear
        ? 'info'
        : (vsLastYear.profitGrowthPct ?? 0) < 0
          ? 'danger'
          : 'success',
      title: `YoY Profit Performance (${thisMonthWindowLabel})`,
      message: !vsLastYear.hasPriorYear
        ? `No data for last year (${lastYearWindowLabel}) yet — YoY profit delta will activate once prior-year baseline data exists.`
        : `Profit is ${(vsLastYear.profitGrowthPct ?? 0) >= 0 ? 'up' : 'down'} ${Math.abs(vsLastYear.profitGrowthPct ?? 0)}% vs ${lastYearWindowLabel}.`,
      linkHref: '/admin/dashboard/alerts?card=profit_period',
      linkLabel: 'View in Alerts',
    },
  ];

  return {
    dateFilter,
    periodMetrics,
    periodComparison: {
      thisMonth: {
        month: thisMonthKey,
        label: thisMonthMeta.label,
        shortLabel: thisMonthMeta.shortLabel,
        windowLabel: thisMonthWindowLabel,
        startDay: 1,
        endDay: thisMonthEndDay,
        metrics: thisMonthMetrics,
      },
      lastMonth: {
        month: lastMonthKey,
        label: lastMonthMeta.label,
        shortLabel: lastMonthMeta.shortLabel,
        windowLabel: lastMonthWindowLabel,
        startDay: 1,
        endDay: lastMonthEndDay,
        metrics: lastMonthMetrics,
      },
      sameMonthLastYear: {
        month: lastYearMonthKey,
        label: lastYearMeta.label,
        shortLabel: lastYearMeta.shortLabel,
        windowLabel: lastYearWindowLabel,
        startDay: 1,
        endDay: lastYearEndDay,
        hasData: lastYearMetrics.shipments > 0,
        metrics: lastYearMetrics,
      },
      vsLastMonth,
      vsLastYear,
    },
    trend12Months,
    topCustomers,
    topCountries,
    topCities,
    customerSplit: {
      totalActiveCustomers,
      newCustomers,
      repeatCustomers,
      newShipments,
      repeatShipments,
      newRevenue: round2(newRevenue),
      repeatRevenue: round2(repeatRevenue),
      repeatCustomerPct,
    },
    alerts,
  };
}

export interface CarrierPerformanceRow extends CoreFinancialMetrics {
  service: string;
  avgKgsPerShipment: number;
  revenueSharePct: number;
}

export interface CarrierServiceThroughRow extends CoreFinancialMetrics {
  vendor: string;
  avgKgs: number;
  revSharePct: number;
}

export interface CarrierTypeSplitRow extends CoreFinancialMetrics {
  shipmentType: string;
  avgKgsPerShipment: number;
  shipmentSharePct: number;
  kgsSharePct: number;
  revenueSharePct: number;
}

export interface CountryPerformanceRow extends CoreFinancialMetrics {
  country: string;
  avgKgsPerShipment: number;
  sharePct: number;
}

export interface RoutePerformanceRow {
  route: string;
  origin: string;
  destination: string;
  country: string;
  shipments: number;
  totalKgs: number;
  revenue: number;
  profit: number;
  profitPerKg: number | null;
}

export interface CarriersDestinationsReportData {
  dateFilter: string;
  selectedYear: string;
  availableYears: number[];
  summary: CoreFinancialMetrics & {
    avgKgsPerShipment: number;
    carrierCount: number;
    countryCount: number;
    routeCount: number;
  };
  carriers: CarrierPerformanceRow[];
  byServiceThrough: CarrierServiceThroughRow[];
  shipmentTypeSplit: CarrierTypeSplitRow[];
  countries: CountryPerformanceRow[];
  cities: DestinationBreakdownRow[];
  routes: RoutePerformanceRow[];
}

export function buildCarriersAndDestinationsReport(
  rows: FinancialShipmentRow[],
  params: {
    dateFilter?: string;
    year?: string;
    startDate?: string;
    endDate?: string;
  } = {},
  now: Date = new Date()
): CarriersDestinationsReportData {
  const fyStartYearSet = new Set<number>();
  const todayIst = toBusinessDateInput(now);
  const currentIstYear = Number(todayIst.slice(0, 4));
  const currentIstMonth = Number(todayIst.slice(5, 7));
  const currentFyStartYear = getIndianFyStartYear(currentIstYear, currentIstMonth);

  for (const s of rows) {
    const ymd = toBusinessDateInput(s.booked_date);
    const y = Number(ymd.slice(0, 4));
    const m = Number(ymd.slice(5, 7));
    if (y >= 2000 && m >= 1 && m <= 12) {
      fyStartYearSet.add(getIndianFyStartYear(y, m));
    }
  }
  const availableYears = Array.from(fyStartYearSet).sort((a, b) => b - a);
  if (!availableYears.includes(currentFyStartYear)) {
    availableYears.unshift(currentFyStartYear);
    availableYears.sort((a, b) => b - a);
  }

  const dateFilter = params.dateFilter || 'all-time';
  const normalizedYearMatch =
    params.year && params.year !== 'all'
      ? params.year.trim().match(/^(?:fy[\s-]*)?(\d{4})/i)
      : null;
  const selectedYear = normalizedYearMatch ? normalizedYearMatch[1] : 'all';

  const bounds = resolveIstDateBounds(
    {
      dateFilter,
      year: selectedYear,
      startDate: params.startDate,
      endDate: params.endDate,
      useFinancialYear: true,
    },
    now
  );

  const filtered = rows.filter((s) => matchesIstBounds(s.booked_date, bounds));

  const summaryAcc = createAccumulator();
  const carrierMap = new Map<string, MutableAccumulator>();
  const serviceThroughMap = new Map<
    string,
    { acc: MutableAccumulator; variants: Map<string, number> }
  >();
  const typeMap = new Map<string, MutableAccumulator>();
  const countryMap = new Map<string, MutableAccumulator>();
  const cityMap = new Map<
    string,
    { city: string; country: string; shipments: number; totalKgs: number; revenue: number; profit: number }
  >();
  const routeMap = new Map<
    string,
    {
      origin: string;
      destination: string;
      country: string;
      shipments: number;
      totalKgs: number;
      revenue: number;
      profit: number;
    }
  >();

  for (const s of filtered) {
    addShipmentToAccumulator(summaryAcc, s);

    const serviceKey = (s.service || 'Unknown').trim().toUpperCase();
    const cAcc = carrierMap.get(serviceKey) || createAccumulator();
    addShipmentToAccumulator(cAcc, s);
    carrierMap.set(serviceKey, cAcc);

    const vendorDisplay = formatServiceThroughDisplayName(s.service_through);
    const vendorKey =
      vendorDisplay === 'Unspecified' ? '__unspecified__' : vendorDisplay.toLowerCase();
    const vendorEntry = serviceThroughMap.get(vendorKey) || {
      acc: createAccumulator(),
      variants: new Map<string, number>(),
    };
    addShipmentToAccumulator(vendorEntry.acc, s);
    vendorEntry.variants.set(
      vendorDisplay,
      (vendorEntry.variants.get(vendorDisplay) || 0) + 1
    );
    serviceThroughMap.set(vendorKey, vendorEntry);

    const typeKey = (s.shipment_type || 'Domestic').trim();
    const tAcc = typeMap.get(typeKey) || createAccumulator();
    addShipmentToAccumulator(tAcc, s);
    typeMap.set(typeKey, tAcc);

    const country = extractCountryFromReceiverCity(
      s.receiver_city,
      s.shipment_type,
      s.destination
    );
    const coAcc = countryMap.get(country) || createAccumulator();
    addShipmentToAccumulator(coAcc, s);
    countryMap.set(country, coAcc);

    const contrib = resolveReportFinancialContribution(s);
    const weight = contrib.weight;
    const revenue = contrib.revenue;
    const profit = contrib.profit;

    const destLabel = (
      s.receiver_city ||
      s.destination ||
      (typeKey === 'Packing' ? 'KSR Office' : '—')
    ).trim();
    const cityKey = `${destLabel.toLowerCase()}|${country.toLowerCase()}`;
    const existingCity = cityMap.get(cityKey);
    if (existingCity) {
      existingCity.shipments += 1;
      existingCity.totalKgs += weight;
      existingCity.revenue += revenue;
      existingCity.profit += profit;
    } else {
      cityMap.set(cityKey, {
        city: destLabel,
        country,
        shipments: 1,
        totalKgs: weight,
        revenue,
        profit,
      });
    }

    const originLabel = (s.sender_city || s.origin || 'Hyderabad').trim();
    const routeKey = `${originLabel.toLowerCase()}->${destLabel.toLowerCase()}|${country.toLowerCase()}`;
    const existingRoute = routeMap.get(routeKey);
    if (existingRoute) {
      existingRoute.shipments += 1;
      existingRoute.totalKgs += weight;
      existingRoute.revenue += revenue;
      existingRoute.profit += profit;
    } else {
      routeMap.set(routeKey, {
        origin: originLabel,
        destination: destLabel,
        country,
        shipments: 1,
        totalKgs: weight,
        revenue,
        profit,
      });
    }
  }

  const baseSummary = finalizeMetrics(summaryAcc);

  const carriers: CarrierPerformanceRow[] = Array.from(carrierMap.entries())
    .map(([service, acc]) => {
      const m = finalizeMetrics(acc);
      return {
        service,
        ...m,
        avgKgsPerShipment: m.shipments > 0 ? round2(m.totalKgs / m.shipments) : 0,
        revenueSharePct:
          baseSummary.revenue > 0 ? round1((m.revenue / baseSummary.revenue) * 100) : 0,
      };
    })
    .sort((a, b) => b.profit - a.profit || b.totalKgs - a.totalKgs);

  const byServiceThrough: CarrierServiceThroughRow[] = Array.from(
    serviceThroughMap.values()
  )
    .map(({ acc, variants }) => {
      let vendor = 'Unspecified';
      let bestCount = -1;
      for (const [label, count] of variants.entries()) {
        if (count > bestCount) {
          bestCount = count;
          vendor = label;
        }
      }
      const m = finalizeMetrics(acc);
      return {
        vendor,
        ...m,
        avgKgs: m.shipments > 0 ? round2(m.totalKgs / m.shipments) : 0,
        revSharePct:
          baseSummary.revenue > 0 ? round1((m.revenue / baseSummary.revenue) * 100) : 0,
      };
    })
    .sort((a, b) => b.profit - a.profit || b.shipments - a.shipments);

  const shipmentTypeSplit: CarrierTypeSplitRow[] = Array.from(typeMap.entries())
    .map(([shipmentType, acc]) => {
      const m = finalizeMetrics(acc);
      return {
        shipmentType,
        ...m,
        avgKgsPerShipment: m.shipments > 0 ? round2(m.totalKgs / m.shipments) : 0,
        shipmentSharePct:
          baseSummary.shipments > 0
            ? round1((m.shipments / baseSummary.shipments) * 100)
            : 0,
        kgsSharePct:
          baseSummary.totalKgs > 0
            ? round1((m.totalKgs / baseSummary.totalKgs) * 100)
            : 0,
        revenueSharePct:
          baseSummary.revenue > 0 ? round1((m.revenue / baseSummary.revenue) * 100) : 0,
      };
    })
    .sort((a, b) => b.revenue - a.revenue || b.shipments - a.shipments);

  const countries: CountryPerformanceRow[] = Array.from(countryMap.entries())
    .map(([country, acc]) => {
      const m = finalizeMetrics(acc);
      return {
        country,
        ...m,
        avgKgsPerShipment: m.shipments > 0 ? round2(m.totalKgs / m.shipments) : 0,
        sharePct:
          baseSummary.shipments > 0
            ? round1((m.shipments / baseSummary.shipments) * 100)
            : 0,
      };
    })
    .sort((a, b) => b.shipments - a.shipments || b.totalKgs - a.totalKgs);

  const cities: DestinationBreakdownRow[] = Array.from(cityMap.values())
    .map((d) => ({
      ...d,
      totalKgs: round2(d.totalKgs),
      revenue: round2(d.revenue),
      profit: round2(d.profit),
    }))
    .sort((a, b) => b.shipments - a.shipments || b.totalKgs - a.totalKgs);

  const routes: RoutePerformanceRow[] = Array.from(routeMap.values())
    .map((r) => {
      const totalKgs = round2(r.totalKgs);
      const profit = round2(r.profit);
      return {
        route: `${r.origin} → ${r.destination}`,
        origin: r.origin,
        destination: r.destination,
        country: r.country,
        shipments: r.shipments,
        totalKgs,
        revenue: round2(r.revenue),
        profit,
        profitPerKg: totalKgs > 0 ? round2(profit / totalKgs) : null,
      };
    })
    .sort((a, b) => b.profit - a.profit || b.shipments - a.shipments);

  return {
    dateFilter,
    selectedYear,
    availableYears,
    summary: {
      ...baseSummary,
      avgKgsPerShipment:
        baseSummary.shipments > 0
          ? round2(baseSummary.totalKgs / baseSummary.shipments)
          : 0,
      carrierCount: carriers.length,
      countryCount: countries.length,
      routeCount: routes.length,
    },
    carriers,
    byServiceThrough,
    shipmentTypeSplit,
    countries,
    cities,
    routes,
  };
}

// --- Phase 6: Data Quality Diagnostics & Rule-Based Insights ---

export interface CustomerQualityInput {
  id: string;
  name: string;
  mobile: string;
  city: string | null;
  email: string | null;
}

export interface DuplicateCustomerParty {
  id: string;
  name: string;
  mobile: string;
  city: string | null;
  shipments: number;
  revenue: number;
  lastShipmentDate: string | null;
}

export interface DuplicateCustomerPair {
  pairKey: string;
  reason: 'Same normalized mobile' | 'Identical normalized name' | 'Similar customer name';
  confidence: 'High' | 'Medium';
  primary: DuplicateCustomerParty;
  secondary: DuplicateCustomerParty;
}

export interface MobileNameVariantWarning {
  customerId: string;
  customerName: string;
  mobile: string;
  variantNames: string[];
  shipments: number;
}

export interface MissingFieldShipment {
  id: string;
  tracking_id: string;
  booked_date: string;
  sender_name: string;
  sender_phone: string;
  destination: string;
  weight: number | null;
  profit: number | null;
  missingFields: Array<'Weight' | 'Mobile' | 'Destination' | 'Profit'>;
}

export interface ProfitPerKgOutlier {
  id: string;
  tracking_id: string;
  booked_date: string;
  sender_name: string;
  service: string;
  country: string;
  weight: number;
  revenue: number;
  profit: number;
  profitPerKg: number;
  kind: 'low' | 'high';
}

export interface ActionableProfitShipment {
  id: string;
  tracking_id: string;
  booked_date: string;
  sender_name: string;
  service: string;
  revenue: number;
  profit: number;
  profit_decision: string | null;
  current_status: string;
}

export interface InactiveCustomerInsight {
  id: string;
  name: string;
  mobile: string;
  city: string | null;
  shipments: number;
  totalRevenue: number;
  lastShipmentDate: string;
}

export interface DataQualityDiagnosticsData {
  thresholds: {
    inactiveMonths: number;
    lowProfitPerKg: number;
    highProfitPerKg: number;
    medianProfitPerKg: number;
  };
  availableMonths: Array<{ month: string; label: string; shortLabel: string; shipments: number }>;
  summary: {
    duplicatePairs: number;
    nameVariantsCount: number;
    missingDataShipments: number;
    outlierProfitPerKg: number;
    zeroOrNegativeProfitCount: number;
    pendingProfitDecisionCount: number;
    inactiveCustomersCount: number;
  };
  duplicateCustomers: DuplicateCustomerPair[];
  mobileNameVariants: MobileNameVariantWarning[];
  missingDataShipments: MissingFieldShipment[];
  profitPerKgOutliers: ProfitPerKgOutlier[];
  zeroOrNegativeProfitShipments: ActionableProfitShipment[];
  pendingProfitShipments: ActionableProfitShipment[];
  inactiveCustomers: InactiveCustomerInsight[];
}

function normalizeNameForCompare(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  const curr = new Array<number>(b.length + 1).fill(0);

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

export function buildDataQualityDiagnostics(
  rows: FinancialShipmentRow[],
  customers: CustomerQualityInput[],
  now: Date = new Date()
): DataQualityDiagnosticsData {
  const monthCounts = new Map<string, number>();
  const shipmentsByCustomer = new Map<
    string,
    { count: number; revenue: number; lastDate: Date | null; names: Set<string> }
  >();

  const missingDataShipments: MissingFieldShipment[] = [];
  const zeroOrNegativeProfitShipments: ActionableProfitShipment[] = [];
  const pendingProfitShipments: ActionableProfitShipment[] = [];
  const profitPerKgCandidates: Array<{
    row: FinancialShipmentRow;
    weight: number;
    revenue: number;
    profit: number;
    profitPerKg: number;
  }> = [];

  for (const s of rows) {
    const bd = s.booked_date instanceof Date ? s.booked_date : new Date(s.booked_date);
    const ymd = toBusinessDateInput(bd);
    const monthKey = ymd.slice(0, 7);
    if (isValidYearMonth(monthKey)) {
      monthCounts.set(monthKey, (monthCounts.get(monthKey) || 0) + 1);
    }

    const weightNum = s.weight !== null && s.weight !== undefined ? Number(s.weight) : null;
    const contrib = resolveReportFinancialContribution(s);
    const revenueNum = contrib.revenue;
    const profitNum =
      contrib.isZeroedCancelReturn
        ? 0
        : s.profit !== null && s.profit !== undefined
          ? Number(s.profit)
          : null;
    const bookedIso = Number.isNaN(bd.getTime()) ? String(s.booked_date) : bd.toISOString();

    if (s.customer_id) {
      const entry = shipmentsByCustomer.get(s.customer_id) || {
        count: 0,
        revenue: 0,
        lastDate: null,
        names: new Set<string>(),
      };
      entry.count += 1;
      entry.revenue += revenueNum;
      if (!Number.isNaN(bd.getTime()) && (!entry.lastDate || bd > entry.lastDate)) {
        entry.lastDate = bd;
      }
      if (s.sender_name?.trim()) {
        entry.names.add(s.sender_name.trim());
      }
      shipmentsByCustomer.set(s.customer_id, entry);
    }

    const missingFields: MissingFieldShipment['missingFields'] = [];
    if (s.shipment_type !== 'Packing' && (weightNum === null || weightNum <= 0)) {
      missingFields.push('Weight');
    }
    if (!normalizeCustomerMobile(s.sender_phone)) {
      missingFields.push('Mobile');
    }
    if (
      s.shipment_type !== 'Packing' &&
      !(s.receiver_city?.trim() || s.destination?.trim())
    ) {
      missingFields.push('Destination');
    }
    if (profitNum === null) {
      missingFields.push('Profit');
    }

    if (missingFields.length > 0) {
      missingDataShipments.push({
        id: s.id,
        tracking_id: s.tracking_id,
        booked_date: bookedIso,
        sender_name: s.sender_name || '—',
        sender_phone: s.sender_phone || '—',
        destination: s.receiver_city || s.destination || '—',
        weight: weightNum,
        profit: profitNum,
        missingFields,
      });
    }

    if (profitNum !== null && profitNum <= 0) {
      zeroOrNegativeProfitShipments.push({
        id: s.id,
        tracking_id: s.tracking_id,
        booked_date: bookedIso,
        sender_name: s.sender_name || '—',
        service: s.service || '—',
        revenue: round2(revenueNum),
        profit: round2(profitNum),
        profit_decision: s.profit_decision,
        current_status: s.current_status,
      });
    }

    if (s.profit_decision === 'pending') {
      pendingProfitShipments.push({
        id: s.id,
        tracking_id: s.tracking_id,
        booked_date: bookedIso,
        sender_name: s.sender_name || '—',
        service: s.service || '—',
        revenue: round2(revenueNum),
        profit: round2(profitNum ?? 0),
        profit_decision: s.profit_decision,
        current_status: s.current_status,
      });
    }

    if (
      !contrib.isZeroedCancelReturn &&
      s.shipment_type !== 'Packing' &&
      weightNum !== null &&
      weightNum > 0 &&
      profitNum !== null
    ) {
      profitPerKgCandidates.push({
        row: s,
        weight: round2(weightNum),
        revenue: round2(revenueNum),
        profit: round2(profitNum),
        profitPerKg: round2(profitNum / weightNum),
      });
    }
  }

  // Compute profit-per-kg outliers
  const sortedRates = [...profitPerKgCandidates]
    .map((c) => c.profitPerKg)
    .sort((a, b) => a - b);
  const medianProfitPerKg =
    sortedRates.length > 0 ? sortedRates[Math.floor(sortedRates.length / 2)] : 0;
  const lowProfitPerKg = 25;
  const highProfitPerKg = Math.max(1000, round2(medianProfitPerKg * 3.5));

  const profitPerKgOutliers: ProfitPerKgOutlier[] = profitPerKgCandidates
    .filter((c) => c.profitPerKg < lowProfitPerKg || c.profitPerKg > highProfitPerKg)
    .map((c) => {
      const bd = c.row.booked_date instanceof Date ? c.row.booked_date : new Date(c.row.booked_date);
      return {
        id: c.row.id,
        tracking_id: c.row.tracking_id,
        booked_date: Number.isNaN(bd.getTime()) ? String(c.row.booked_date) : bd.toISOString(),
        sender_name: c.row.sender_name || '—',
        service: c.row.service || '—',
        country: extractCountryFromReceiverCity(
          c.row.receiver_city,
          c.row.shipment_type,
          c.row.destination
        ),
        weight: c.weight,
        revenue: c.revenue,
        profit: c.profit,
        profitPerKg: c.profitPerKg,
        kind: (c.profitPerKg < lowProfitPerKg ? 'low' : 'high') as 'low' | 'high',
      };
    })
    .sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'low' ? -1 : 1;
      return a.kind === 'low'
        ? a.profitPerKg - b.profitPerKg
        : b.profitPerKg - a.profitPerKg;
    });

  // Build customer stats & detect duplicate candidates + inactive customers
  const enrichedCustomers = customers.map((c) => {
    const stat = shipmentsByCustomer.get(c.id);
    const party: DuplicateCustomerParty = {
      id: c.id,
      name: c.name,
      mobile: c.mobile,
      city: c.city,
      shipments: stat?.count ?? 0,
      revenue: round2(stat?.revenue ?? 0),
      lastShipmentDate: stat?.lastDate ? stat.lastDate.toISOString() : null,
    };
    return {
      raw: c,
      party,
      normMobile: normalizeCustomerMobile(c.mobile),
      normName: normalizeNameForCompare(c.name),
      stat,
    };
  });

  const duplicateCustomers: DuplicateCustomerPair[] = [];
  const seenPairs = new Set<string>();

  for (let i = 0; i < enrichedCustomers.length; i++) {
    for (let j = i + 1; j < enrichedCustomers.length; j++) {
      const a = enrichedCustomers[i];
      const b = enrichedCustomers[j];
      const pairKey = a.raw.id < b.raw.id ? `${a.raw.id}|${b.raw.id}` : `${b.raw.id}|${a.raw.id}`;
      if (seenPairs.has(pairKey)) continue;

      let reason: DuplicateCustomerPair['reason'] | null = null;
      let confidence: DuplicateCustomerPair['confidence'] = 'Medium';

      if (a.normMobile && a.normMobile === b.normMobile) {
        reason = 'Same normalized mobile';
        confidence = 'High';
      } else if (a.normName.length >= 4 && a.normName === b.normName) {
        reason = 'Identical normalized name';
        confidence = 'High';
      } else if (a.normName.length >= 6 && b.normName.length >= 6) {
        const maxLen = Math.max(a.normName.length, b.normName.length);
        const dist = levenshteinDistance(a.normName, b.normName);
        if (dist > 0 && dist <= 2 && dist / maxLen <= 0.22) {
          reason = 'Similar customer name';
          confidence = 'Medium';
        }
      }

      if (reason) {
        seenPairs.add(pairKey);
        const aScore = a.party.shipments * 100000 + a.party.revenue;
        const bScore = b.party.shipments * 100000 + b.party.revenue;
        duplicateCustomers.push({
          pairKey,
          reason,
          confidence,
          primary: aScore >= bScore ? a.party : b.party,
          secondary: aScore >= bScore ? b.party : a.party,
        });
      }
    }
  }

  const mobileNameVariants: MobileNameVariantWarning[] = [];
  const inactiveCustomers: InactiveCustomerInsight[] = [];

  for (const item of enrichedCustomers) {
    if (item.stat && item.stat.names.size > 1) {
      mobileNameVariants.push({
        customerId: item.raw.id,
        customerName: item.raw.name,
        mobile: item.raw.mobile,
        variantNames: Array.from(item.stat.names),
        shipments: item.stat.count,
      });
    }

    if (item.stat?.lastDate && isCustomerInactive(item.stat.lastDate, now)) {
      inactiveCustomers.push({
        id: item.raw.id,
        name: item.raw.name,
        mobile: item.raw.mobile,
        city: item.raw.city,
        shipments: item.stat.count,
        totalRevenue: round2(item.stat.revenue),
        lastShipmentDate: item.stat.lastDate.toISOString(),
      });
    }
  }

  inactiveCustomers.sort((a, b) => b.totalRevenue - a.totalRevenue);

  const availableMonths = Array.from(monthCounts.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([month, shipments]) => {
      const meta = formatYearMonthMeta(month);
      return {
        month,
        label: meta.label,
        shortLabel: meta.shortLabel,
        shipments,
      };
    });

  return {
    thresholds: {
      inactiveMonths: CUSTOMER_TAG_THRESHOLDS.INACTIVE_MONTHS,
      lowProfitPerKg,
      highProfitPerKg,
      medianProfitPerKg,
    },
    availableMonths,
    summary: {
      duplicatePairs: duplicateCustomers.length,
      nameVariantsCount: mobileNameVariants.length,
      missingDataShipments: missingDataShipments.length,
      outlierProfitPerKg: profitPerKgOutliers.length,
      zeroOrNegativeProfitCount: zeroOrNegativeProfitShipments.length,
      pendingProfitDecisionCount: pendingProfitShipments.length,
      inactiveCustomersCount: inactiveCustomers.length,
    },
    duplicateCustomers,
    mobileNameVariants,
    missingDataShipments,
    profitPerKgOutliers,
    zeroOrNegativeProfitShipments,
    pendingProfitShipments,
    inactiveCustomers,
  };
}

