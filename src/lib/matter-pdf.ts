import { toBusinessDateInput } from './datetime';

export interface MatterItemRow {
  id: string;
  item: string;
  qty: string;
}

export interface MatterBox {
  id: string;
  label: string;
  actualWeightKg: string;
  lengthCm: string;
  breadthCm: string;
  heightCm: string;
  items: MatterItemRow[];
}

export interface MatterDocumentState {
  destinationCountry: string;
  place: string;
  date: string;
  service: string;
  receiverName: string;
  receiverAddress: string;
  receiverPhone: string;
  senderKycNote: string;
  senderPhone: string;
  ksrDispatchLine: string;
  boxes: MatterBox[];
}

export type MatterLayoutTier = 'Comfortable' | 'Compact' | 'Dense';

export interface MatterTierMetrics {
  tier: MatterLayoutTier;
  sideBySideBoxes: boolean;
  splitSingleLongBox: boolean;
  pagePaddingMm: number;
  baseFontPx: number;
  tableFontPx: number;
  cellPadY: number;
  cellPadX: number;
  sectionGapPx: number;
  headerTitlePx: number;
}

export interface BoxWeightSummary {
  actualKg: number;
  volumetricKg: number;
  chargeableKg: number;
  lengthCm: number;
  breadthCm: number;
  heightCm: number;
  hasDimensions: boolean;
}

export const DEFAULT_SENDER_KYC_NOTE = 'CAN YOU PLEASE FOLLOW AADHAAR COPY.';
export const DEFAULT_SENDER_PHONE = '9963814267';
export const DEFAULT_KSR_DISPATCH_LINE =
  'PRAKASH NAGAR, BEGUMPET, HYDERABAD. CELL: 9963814267.';

export const A4_WIDTH_PX = 794;
export const A4_HEIGHT_PX = 1123;

let idCounter = 0;
export function createLocalId(prefix = 'id'): string {
  idCounter += 1;
  return `${prefix}_${Date.now()}_${idCounter}`;
}

export function getDefaultIstMatterDate(now: Date = new Date()): string {
  const ymd = toBusinessDateInput(now); // YYYY-MM-DD in Asia/Kolkata
  const [y, m, d] = ymd.split('-');
  if (!y || !m || !d) return '';
  return `${d}.${m}.${y}`;
}

export function createEmptyMatterItem(item = '', qty = ''): MatterItemRow {
  return { id: createLocalId('item'), item, qty };
}

export function createMatterBox(boxNumber: number, seedEmptyRow = true): MatterBox {
  return {
    id: createLocalId('box'),
    label: `BOX ${boxNumber}`,
    actualWeightKg: '',
    lengthCm: '',
    breadthCm: '',
    heightCm: '',
    items: seedEmptyRow ? [createEmptyMatterItem('', '')] : [],
  };
}

export function createDefaultMatterState(now: Date = new Date()): MatterDocumentState {
  return {
    destinationCountry: 'USA',
    place: 'Hyderabad',
    date: getDefaultIstMatterDate(now),
    service: 'UPS EXPRESS SAVER',
    receiverName: '',
    receiverAddress: '',
    receiverPhone: '',
    senderKycNote: DEFAULT_SENDER_KYC_NOTE,
    senderPhone: DEFAULT_SENDER_PHONE,
    ksrDispatchLine: DEFAULT_KSR_DISPATCH_LINE,
    boxes: [createMatterBox(1, true)],
  };
}

export function round2Weight(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 100) / 100;
}

export function parsePositiveNumber(raw: string | number | null | undefined): number {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : 0;
  const cleaned = String(raw || '')
    .replace(/,/g, '')
    .replace(/[^\d.]/g, '')
    .trim();
  const n = parseFloat(cleaned);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function calcBoxWeights(box: MatterBox): BoxWeightSummary {
  const actualKg = round2Weight(parsePositiveNumber(box.actualWeightKg));
  const lengthCm = round2Weight(parsePositiveNumber(box.lengthCm));
  const breadthCm = round2Weight(parsePositiveNumber(box.breadthCm));
  const heightCm = round2Weight(parsePositiveNumber(box.heightCm));
  const hasDimensions = lengthCm > 0 && breadthCm > 0 && heightCm > 0;
  const volumetricKg = hasDimensions
    ? round2Weight((lengthCm * breadthCm * heightCm) / 5000)
    : 0;
  const chargeableKg = round2Weight(Math.max(actualKg, volumetricKg));
  return {
    actualKg,
    volumetricKg,
    chargeableKg,
    lengthCm,
    breadthCm,
    heightCm,
    hasDimensions,
  };
}

export function calcTotalWeights(boxes: MatterBox[]): {
  boxCount: number;
  boxesDisplay: string;
  totalNetKg: number;
  totalVolumetricKg: number;
  totalChargeableKg: number;
} {
  let totalNet = 0;
  let totalVol = 0;
  let totalChg = 0;

  for (const box of boxes) {
    const w = calcBoxWeights(box);
    totalNet += w.actualKg;
    totalVol += w.volumetricKg;
    totalChg += w.chargeableKg;
  }

  const boxCount = boxes.length;
  const boxesDisplay =
    boxCount <= 1 ? String(boxCount) : `${boxCount} (${boxes.map(() => '1').join('+')})`;

  return {
    boxCount,
    boxesDisplay,
    totalNetKg: round2Weight(totalNet),
    totalVolumetricKg: round2Weight(totalVol),
    totalChargeableKg: round2Weight(totalChg),
  };
}

/** Masks 12-digit Aadhaar patterns so raw Aadhaar digits are never printed. */
export function sanitizeKycReferenceNote(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return DEFAULT_SENDER_KYC_NOTE;

  // Mask 12-digit Aadhaar sequences (spaced, dashed, or solid) while keeping 10-digit or +91 phone numbers intact
  const masked = trimmed.replace(
    /(?:aadhaar|aadhar|uid)\s*[:#-]?\s*\d[\d\s-]{8,16}\d|\b(?!91\d{10}\b)\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/gi,
    'KYC COPY VERIFIED'
  );

  return masked.replace(/\s{2,}/g, ' ').trim() || DEFAULT_SENDER_KYC_NOTE;
}

const NUMBER_WORD_MAP: Record<string, string> = {
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  ten: '10',
  eleven: '11',
  twelve: '12',
  thirteen: '13',
  fourteen: '14',
  fifteen: '15',
  sixteen: '16',
  seventeen: '17',
  eighteen: '18',
  nineteen: '19',
  twenty: '20',
};

function normalizeSpokenNumbers(text: string): string {
  return text.replace(
    /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/gi,
    (m) => NUMBER_WORD_MAP[m.toLowerCase()] || m
  );
}

/**
 * Parses voice-dictated item phrases into structured { item, qty } entries.
 * Handles both comma-separated ("snack 1, sweet 2, ladies dress 1") and
 * continuous speech ("snack 1 sweet 2 ladies dress 1").
 */
export function parseDictatedItems(transcript: string): Array<{ item: string; qty: string }> {
  const normalized = normalizeSpokenNumbers(transcript || '').trim();
  if (!normalized) return [];

  // Insert separator after a trailing numeric quantity if immediately followed by another item word
  const prepared = normalized
    .replace(/\band\b/gi, ',')
    .replace(/(\b\d+(?:\.\d+)?(?:\s*(?:kg|kgs|pcs|pc|pkt|pkts|pack|packs|nos|no))?)\s+(?=[a-zA-Z])/gi, '$1,');

  const segments = prepared
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const results: Array<{ item: string; qty: string }> = [];

  for (const seg of segments) {
    const cleaned = seg.replace(/^[\d]+[.)]\s*/, '').replace(/^[-•*]\s*/, '').trim();
    if (!cleaned) continue;

    // Leading quantity like "2 snacks" or "3x sweets"
    const leadingQtyMatch = cleaned.match(/^(\d+(?:\.\d+)?)\s*(?:x\s*)?([a-zA-Z].+)$/i);
    if (leadingQtyMatch) {
      results.push({
        item: leadingQtyMatch[2].trim().toUpperCase(),
        qty: leadingQtyMatch[1].trim(),
      });
      continue;
    }

    // Trailing quantity like "ladies dress 1" or "pickles - 2" or "sweets x 3"
    const trailingQtyMatch = cleaned.match(
      /^(.+?)\s*(?:[-–:=xX×]\s*|\s+)(\d+(?:\.\d+)?(?:\s*(?:kg|kgs|pcs|pkt|pkts|nos))?)$/i
    );
    if (trailingQtyMatch) {
      results.push({
        item: trailingQtyMatch[1].replace(/[-–:=]+$/, '').trim().toUpperCase(),
        qty: trailingQtyMatch[2].trim().toUpperCase(),
      });
      continue;
    }

    results.push({
      item: cleaned.toUpperCase(),
      qty: '1',
    });
  }

  return results;
}

function extractPhoneFromLine(line: string): { phone: string; remaining: string } {
  const cellLabeled = line.match(
    /(?:^|\b)(?:cell|ph(?:one)?|mob(?:ile)?|tel|contact)(?:\s*(?:number|no\.?|num))?\s*[:.–—-]?\s*([+]?\d[\d\s().-]{7,18}\d)/i
  );
  if (cellLabeled) {
    const rawNum = cellLabeled[1].trim();
    const digitsOnly = (rawNum.startsWith('+') ? '+' : '') + rawNum.replace(/\D/g, '');
    const remaining = line
      .replace(cellLabeled[0], '')
      .replace(/^[,:;.\s-]+|[,:;.\s-]+$/g, '')
      .trim();
    return { phone: digitsOnly, remaining };
  }

  // Fallback: standalone 10-digit Indian/US mobile or +country mobile not matching 12-digit Aadhaar
  const standalonePhone = line.match(
    /(?:^|\s)(\+\d{1,3}[\s.-]?\(?\d{2,5}\)?[\s.-]?\d{3,5}[\s.-]?\d{3,5}|\b[6-9]\d{4}[\s-]?\d{5}\b|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b|\b\d{10}\b)(?=\s|$|[,;])/
  );
  if (standalonePhone) {
    const rawNum = standalonePhone[1].trim();
    const digitsOnly = (rawNum.startsWith('+') ? '+' : '') + rawNum.replace(/\D/g, '');
    const remaining = line
      .replace(standalonePhone[1], '')
      .replace(/^[,:;.\s-]+|[,:;.\s-]+$/g, '')
      .trim();
    return { phone: digitsOnly, remaining };
  }

  return { phone: '', remaining: line };
}

const ADDRESS_LINE_START_RE =
  /^(?:\d|flat\b|plot\b|h\.?\s*no\b|house\b|door\b|d\.?\s*no\b|apt\b|apartment\b|suite\b|ste\b|shop\b|floor\b|flr\b|road\b|rd\b|street\b|st\b|lane\b|ln\b|near\b|opp\b|opposite\b|behind\b|beside\b|block\b|sector\b|phase\b|colony\b|nagar\b|village\b|po\s*box\b)/i;

function looksLikePersonName(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (ADDRESS_LINE_START_RE.test(trimmed)) return false;
  // Pure postal code or punctuation shouldn't be treated as a name
  if (/^[\d\s-]+$/.test(trimmed)) return false;
  return /[a-zA-Z]/.test(trimmed);
}

function extractDimensionsFromText(text: string): { l: string; b: string; h: string } | null {
  const m = text.match(/(\d+(?:\.\d+)?)\s*[xX*×]\s*(\d+(?:\.\d+)?)\s*[xX*×]\s*(\d+(?:\.\d+)?)/);
  if (!m) return null;
  return { l: m[1], b: m[2], h: m[3] };
}

function extractWeightFromText(text: string): string | null {
  const m = text.match(/(?:wt|weight|net\s*wt|actual\s*wt|w)?\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*(?:kgs?|kilos?)\b/i);
  if (m) return m[1];
  const labeledOnly = text.match(/^(?:actual\s*)?(?:wt|weight)\s*[:=-]\s*(\d+(?:\.\d+)?)\b/i);
  return labeledOnly ? labeledOnly[1] : null;
}

/**
 * Parses raw WhatsApp / .docx shipping matter text into structured form state.
 * Keeps existing fields if the pasted snippet omits them.
 */
export function parseMatterSmartPaste(
  rawText: string,
  current: MatterDocumentState
): MatterDocumentState {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return current;

  const hasExplicitMatterHeaders = lines.some(
    (l) =>
      /^package\s+to\b/i.test(l) ||
      /^(?:to|receiver|consignee)\s*(?:[:.-]|$)/i.test(l) ||
      /^(?:from|sender|consignor)\s*(?:[:.-]|$)/i.test(l) ||
      /^(?:service|courier)\s*[:=-]/i.test(l) ||
      /^(?:item'?s?\s*list|items|contents|packing\s*list)\s*(?:[:.-]|$)/i.test(l) ||
      /^(?:box\s*[-#:]?\s*\d+|wt|weight|dim|dimensions?)\b/i.test(l)
  );

  // Raw customer WhatsApp address fallback (no explicit matter section headers)
  if (!hasExplicitMatterHeaders) {
    const rawAddrLines: string[] = [];
    let extractedPhone = '';

    for (const rawLine of lines) {
      const { phone, remaining } = extractPhoneFromLine(rawLine);
      if (phone && !extractedPhone) {
        extractedPhone = phone;
      }
      if (remaining) {
        rawAddrLines.push(remaining);
      }
    }

    let receiverName = current.receiverName;
    let receiverAddress = current.receiverAddress;
    if (rawAddrLines.length > 0) {
      if (rawAddrLines.length >= 2 && looksLikePersonName(rawAddrLines[0])) {
        receiverName = rawAddrLines[0];
        receiverAddress = rawAddrLines.slice(1).join('\n');
      } else if (rawAddrLines.length === 1 && looksLikePersonName(rawAddrLines[0]) && !rawAddrLines[0].includes(',')) {
        receiverName = rawAddrLines[0];
      } else {
        receiverAddress = rawAddrLines.join('\n');
      }
    }

    return {
      ...current,
      receiverName,
      receiverAddress,
      receiverPhone: extractedPhone || current.receiverPhone,
    };
  }

  const next: MatterDocumentState = {
    ...current,
    boxes: [],
  };

  let section: 'none' | 'to' | 'from' | 'items' = 'none';
  const toLines: string[] = [];
  const fromLines: string[] = [];
  let activeBox: MatterBox | null = null;
  const parsedBoxes: MatterBox[] = [];

  const ensureActiveBox = () => {
    if (!activeBox) {
      activeBox = createMatterBox(parsedBoxes.length + 1, false);
      parsedBoxes.push(activeBox);
    }
    return activeBox;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    // Header: PACKAGE TO USA BY UPS EXPRESS SAVER
    const pkgMatch = line.match(
      /^package\s+to\s+([a-zA-Z\s.-]+?)\s+by\s+(.+)$/i
    );
    if (pkgMatch) {
      next.destinationCountry = pkgMatch[1].trim().toUpperCase();
      next.service = pkgMatch[2].trim().toUpperCase();
      continue;
    }

    // Place / Date
    const placeMatch = line.match(/^place\s*[:=-]\s*(.+)$/i);
    if (placeMatch) {
      next.place = placeMatch[1].trim();
      continue;
    }
    const dateMatch = line.match(/^date\s*[:=-]\s*(.+)$/i);
    if (dateMatch) {
      next.date = dateMatch[1].trim();
      continue;
    }

    // Service line
    const svcMatch = line.match(/^(?:service|courier)\s*[:=-]\s*(.+)$/i);
    if (svcMatch) {
      next.service = svcMatch[1].trim().toUpperCase();
      continue;
    }

    // KSR dispatch line (strip leading company name to avoid duplicating the header)
    if (/^ksr\s+shipping/i.test(line)) {
      const stripped = line
        .replace(/^ksr\s+shipping(?:\s+services)?\s*[,:-]?\s*/i, '')
        .trim();
      if (stripped) {
        next.ksrDispatchLine = stripped;
      }
      continue;
    }

    // Section switches: TO / FROM / ITEMS LIST
    if (/^(?:to|receiver|consignee)\s*[:.-]?$/i.test(line)) {
      section = 'to';
      continue;
    }
    const inlineTo = line.match(/^(?:to|receiver|consignee)\s*[:.-]\s*(.+)$/i);
    if (inlineTo) {
      section = 'to';
      const { phone, remaining } = extractPhoneFromLine(inlineTo[1].trim());
      if (phone && !next.receiverPhone) next.receiverPhone = phone;
      if (remaining) toLines.push(remaining);
      continue;
    }

    if (/^(?:from|sender|consignor)\s*[:.-]?$/i.test(line)) {
      section = 'from';
      continue;
    }
    const inlineFrom = line.match(/^(?:from|sender|consignor)\s*[:.-]\s*(.+)$/i);
    if (inlineFrom) {
      section = 'from';
      fromLines.push(inlineFrom[1].trim());
      continue;
    }

    if (/^(?:item'?s?\s*list|items|contents|packing\s*list)\s*[:.-]?$/i.test(line)) {
      section = 'items';
      ensureActiveBox();
      continue;
    }

    // Box marker: BOX 1, BOX - 2, BOX 2 (20 KG / 50x40x30)
    const boxHeaderMatch = line.match(/^box\s*[-#:]?\s*(\d+)\b(.*)$/i);
    if (boxHeaderMatch) {
      const num = Number(boxHeaderMatch[1]) || parsedBoxes.length + 1;
      activeBox = createMatterBox(num, false);
      activeBox.label = `BOX ${num}`;
      const tail = boxHeaderMatch[2] || '';
      const dims = extractDimensionsFromText(tail);
      if (dims) {
        activeBox.lengthCm = dims.l;
        activeBox.breadthCm = dims.b;
        activeBox.heightCm = dims.h;
      }
      const wt = extractWeightFromText(tail);
      if (wt) activeBox.actualWeightKg = wt;
      parsedBoxes.push(activeBox);
      section = 'items';
      continue;
    }

    // Standalone weight or dimension line outside items
    const dimOnly = extractDimensionsFromText(line);
    const wtOnly = extractWeightFromText(line);
    if (
      (dimOnly || wtOnly) &&
      section !== 'to' &&
      (/^(?:wt|weight|dim|dimensions?|size|box|actual|net)/i.test(line) ||
        Boolean(dimOnly && line.length < 40))
    ) {
      const box = ensureActiveBox();
      if (dimOnly) {
        box.lengthCm = dimOnly.l;
        box.breadthCm = dimOnly.b;
        box.heightCm = dimOnly.h;
      }
      if (wtOnly) {
        box.actualWeightKg = wtOnly;
      }
      continue;
    }

    if (section === 'to') {
      const { phone, remaining } = extractPhoneFromLine(line);
      if (phone && !next.receiverPhone) next.receiverPhone = phone;
      if (remaining) toLines.push(remaining);
      continue;
    }

    if (section === 'from') {
      const { phone, remaining } = extractPhoneFromLine(line);
      if (phone && !next.senderPhone) next.senderPhone = phone;
      if (remaining) fromLines.push(remaining);
      continue;
    }

    if (section === 'items') {
      const box = ensureActiveBox();
      const parsed = parseDictatedItems(line);
      if (parsed.length > 0) {
        for (const p of parsed) {
          box.items.push(createEmptyMatterItem(p.item, p.qty));
        }
      }
    }
  }

  if (toLines.length > 0) {
    if (toLines.length >= 2 && looksLikePersonName(toLines[0])) {
      next.receiverName = toLines[0];
      next.receiverAddress = toLines.slice(1).join('\n');
    } else if (toLines.length === 1 && looksLikePersonName(toLines[0]) && !toLines[0].includes(',')) {
      next.receiverName = toLines[0];
    } else {
      next.receiverAddress = toLines.join('\n');
    }
  }

  if (fromLines.length > 0) {
    const joinedFrom = fromLines.join(' ').trim();
    next.senderKycNote = sanitizeKycReferenceNote(joinedFrom);
  } else {
    next.senderKycNote = sanitizeKycReferenceNote(next.senderKycNote);
  }

  if (parsedBoxes.length > 0) {
    next.boxes = parsedBoxes.map((b, idx) => ({
      ...b,
      label: `BOX ${idx + 1}`,
      items: b.items.length > 0 ? b.items : [createEmptyMatterItem('', '')],
    }));
  } else {
    next.boxes = current.boxes.length > 0 ? current.boxes : [createMatterBox(1, true)];
  }

  return next;
}

export function getNormalizedBoxItems(box: MatterBox): MatterItemRow[] {
  return box.items.filter((row) => row.item.trim() !== '' || row.qty.trim() !== '');
}

export function resolveInitialMatterFitTier(state: MatterDocumentState): MatterLayoutTier {
  const boxCount = state.boxes.length;
  const totalItems = state.boxes.reduce(
    (sum, b) => sum + Math.max(1, getNormalizedBoxItems(b).length),
    0
  );
  const addrLines = (state.receiverAddress || '')
    .split('\n')
    .filter((l) => l.trim().length > 0).length;
  const loadScore = totalItems + boxCount * 2 + Math.max(0, addrLines - 2);

  if (boxCount >= 4 || totalItems > 24 || loadScore > 30) return 'Dense';
  if (boxCount === 3 || totalItems > 12 || loadScore > 16) return 'Compact';
  return 'Comfortable';
}

export function getTierMetrics(
  tier: MatterLayoutTier,
  state: MatterDocumentState
): MatterTierMetrics {
  const boxCount = state.boxes.length;
  const maxItemsInSingleBox = state.boxes.reduce(
    (max, b) => Math.max(max, getNormalizedBoxItems(b).length),
    0
  );

  if (tier === 'Dense') {
    return {
      tier: 'Dense',
      sideBySideBoxes: boxCount >= 2,
      splitSingleLongBox: boxCount === 1 && maxItemsInSingleBox > 18,
      pagePaddingMm: 7,
      baseFontPx: 9.5,
      tableFontPx: 9,
      cellPadY: 2.5,
      cellPadX: 6,
      sectionGapPx: 6,
      headerTitlePx: 14,
    };
  }

  if (tier === 'Compact') {
    return {
      tier: 'Compact',
      sideBySideBoxes: boxCount >= 2,
      splitSingleLongBox: boxCount === 1 && maxItemsInSingleBox > 14,
      pagePaddingMm: 9,
      baseFontPx: 10.5,
      tableFontPx: 10,
      cellPadY: 4,
      cellPadX: 7,
      sectionGapPx: 8,
      headerTitlePx: 15,
    };
  }

  return {
    tier: 'Comfortable',
    sideBySideBoxes: boxCount >= 2 && maxItemsInSingleBox <= 12 && boxCount >= 3,
    splitSingleLongBox: false,
    pagePaddingMm: 12,
    baseFontPx: 11.5,
    tableFontPx: 11,
    cellPadY: 6.5,
    cellPadX: 9,
    sectionGapPx: 12,
    headerTitlePx: 17,
  };
}

export function escapeMatterHtml(text: string | number | null | undefined): string {
  const s = text === null || text === undefined ? '' : String(text);
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildMatterPdfFilename(state: MatterDocumentState): string {
  const sanitizePart = (raw: string, fallback: string) =>
    (raw || fallback)
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || fallback;

  const country = sanitizePart(state.destinationCountry, 'DEST');
  const receiver = sanitizePart(state.receiverName, 'RECEIVER');
  const date = sanitizePart(state.date || getDefaultIstMatterDate(), 'TODAY');
  return `Matter-${country}-${receiver}-${date}`;
}

export function buildMatterSheetStyles(m: MatterTierMetrics): string {
  return `
    * { box-sizing: border-box; }
    .matter-sheet {
      background: #ffffff;
      color: #1A1A1A;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-size: ${m.baseFontPx}px;
      line-height: 1.32;
      padding: ${m.pagePaddingMm}mm;
      width: 100%;
    }
    .matter-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      padding-bottom: ${Math.max(6, m.sectionGapPx - 2)}px;
      border-bottom: 2.5px solid #FF6A00;
      margin-bottom: ${m.sectionGapPx}px;
    }
    .matter-brand-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .matter-logo {
      height: ${m.tier === 'Dense' ? 30 : m.tier === 'Compact' ? 34 : 40}px;
      width: auto;
      object-fit: contain;
      flex-shrink: 0;
    }
    .matter-brand-title {
      font-size: ${m.headerTitlePx}px;
      font-weight: 800;
      color: #000000;
      letter-spacing: 0.02em;
      line-height: 1.15;
    }
    .matter-dispatch {
      font-size: ${Math.max(8, m.baseFontPx - 2)}px;
      color: #4B5563;
      margin-top: 2px;
      font-weight: 500;
    }
    .matter-meta-box {
      text-align: right;
      background: #FFF7F0;
      border: 1px solid #FED7AA;
      border-radius: 8px;
      padding: ${m.tier === 'Dense' ? '4px 8px' : '6px 10px'};
      flex-shrink: 0;
      font-size: ${Math.max(8.5, m.baseFontPx - 1.5)}px;
    }
    .matter-meta-row { white-space: nowrap; }
    .matter-meta-row strong { color: #9A3412; }
    .matter-route-banner {
      background: linear-gradient(90deg, #FF6A00 0%, #EA580C 100%);
      color: #ffffff;
      border-radius: 8px;
      padding: ${m.tier === 'Dense' ? '5px 10px' : '7px 12px'};
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      margin-bottom: ${m.sectionGapPx}px;
    }
    .matter-route-title {
      font-size: ${m.tier === 'Dense' ? 11.5 : m.tier === 'Compact' ? 12.5 : 13.5}px;
      font-weight: 800;
      letter-spacing: 0.03em;
      text-transform: uppercase;
    }
    .matter-service-pill {
      background: rgba(255, 255, 255, 0.18);
      border: 1px solid rgba(255, 255, 255, 0.35);
      padding: 2px 8px;
      border-radius: 999px;
      font-size: ${Math.max(8, m.baseFontPx - 2)}px;
      font-weight: 700;
      white-space: nowrap;
      text-transform: uppercase;
    }
    .matter-parties-grid {
      display: grid;
      grid-template-columns: 1.35fr 1fr;
      gap: ${Math.max(6, m.sectionGapPx - 2)}px;
      margin-bottom: ${m.sectionGapPx}px;
    }
    .matter-party-card {
      border: 1px solid #FED7AA;
      background: #FFFBF7;
      border-radius: 8px;
      padding: ${m.tier === 'Dense' ? '6px 8px' : '8px 10px'};
    }
    .matter-party-label {
      font-size: ${Math.max(8, m.baseFontPx - 2.5)}px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #EA580C;
      border-bottom: 1px solid #FFEDD5;
      padding-bottom: 3px;
      margin-bottom: 4px;
    }
    .matter-party-name {
      font-weight: 700;
      color: #111827;
      font-size: ${m.baseFontPx + 0.5}px;
    }
    .matter-party-addr {
      color: #374151;
      white-space: pre-line;
      margin-top: 2px;
      line-height: 1.28;
    }
    .matter-party-cell {
      margin-top: 4px;
      font-weight: 700;
      color: #111827;
    }
    .matter-kpi-strip {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: ${Math.max(5, m.sectionGapPx - 4)}px;
      margin-bottom: ${m.sectionGapPx}px;
    }
    .matter-kpi-cell {
      background: #FFF7F0;
      border: 1px solid #FED7AA;
      border-radius: 7px;
      padding: ${m.tier === 'Dense' ? '4px 7px' : '6px 9px'};
    }
    .matter-kpi-label {
      font-size: ${Math.max(7.5, m.baseFontPx - 3)}px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #9A3412;
    }
    .matter-kpi-val {
      font-size: ${m.baseFontPx + 1.5}px;
      font-weight: 800;
      color: #111827;
      font-variant-numeric: tabular-nums;
      margin-top: 1px;
    }
    .matter-boxes-grid {
      display: grid;
      grid-template-columns: ${m.sideBySideBoxes ? 'repeat(2, minmax(0, 1fr))' : '1fr'};
      gap: ${Math.max(6, m.sectionGapPx - 2)}px;
      align-items: start;
    }
    .matter-box-card {
      border: 1px solid #FED7AA;
      border-radius: 8px;
      overflow: hidden;
      background: #ffffff;
    }
    .matter-box-header {
      background: #FFF2E6;
      border-bottom: 1px solid #FED7AA;
      padding: ${m.tier === 'Dense' ? '4px 7px' : '5px 9px'};
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 4px;
    }
    .matter-box-title {
      font-weight: 800;
      color: #9A3412;
      font-size: ${m.tableFontPx + 0.5}px;
      letter-spacing: 0.04em;
    }
    .matter-box-specs {
      font-size: ${Math.max(8, m.tableFontPx - 1)}px;
      color: #374151;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
    }
    .matter-split-tables {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      border-top: 0;
    }
    .matter-split-col:first-child {
      border-right: 1px solid #FED7AA;
    }
    .matter-items-table {
      width: 100%;
      border-collapse: collapse;
      font-size: ${m.tableFontPx}px;
    }
    .matter-items-table th {
      background: #FFFBF7;
      color: #9A3412;
      text-transform: uppercase;
      font-size: ${Math.max(7.5, m.tableFontPx - 1.5)}px;
      letter-spacing: 0.05em;
      font-weight: 800;
      text-align: left;
      padding: ${m.cellPadY}px ${m.cellPadX}px;
      border-bottom: 1px solid #FED7AA;
    }
    .matter-items-table th.num,
    .matter-items-table td.num {
      text-align: right;
      font-variant-numeric: tabular-nums;
    }
    .matter-items-table th.idx,
    .matter-items-table td.idx {
      width: 26px;
      color: #9CA3AF;
      text-align: center;
    }
    .matter-items-table td {
      padding: ${m.cellPadY}px ${m.cellPadX}px;
      border-bottom: 1px solid #F3F4F6;
      color: #1F2937;
      vertical-align: top;
      word-break: break-word;
    }
    .matter-items-table tr:last-child td {
      border-bottom: 0;
    }
  `;
}

function renderSingleBoxItemsTableHtml(
  items: MatterItemRow[],
  startIndex = 1
): string {
  const rowsHtml =
    items.length > 0
      ? items
          .map(
            (row, idx) => `
        <tr>
          <td class="idx">${startIndex + idx}</td>
          <td>${escapeMatterHtml(row.item.trim() || '—')}</td>
          <td class="num"><strong>${escapeMatterHtml(row.qty.trim() || '1')}</strong></td>
        </tr>`
          )
          .join('')
      : `<tr><td class="idx">—</td><td colspan="2" style="color:#9CA3AF;">No items entered</td></tr>`;

  return `
    <table class="matter-items-table">
      <thead>
        <tr>
          <th class="idx">#</th>
          <th>Item Description</th>
          <th class="num" style="width: 58px;">Qty</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}

export function buildMatterSheetInnerHtml(
  state: MatterDocumentState,
  metrics: MatterTierMetrics,
  logoSrc: string = '/logo.png'
): string {
  const totals = calcTotalWeights(state.boxes);
  const country = (state.destinationCountry || 'DESTINATION').trim().toUpperCase();
  const service = (state.service || 'EXPRESS').trim().toUpperCase();
  const place = (state.place || 'Hyderabad').trim();
  const date = (state.date || getDefaultIstMatterDate()).trim();
  const receiverName = (state.receiverName || '—').trim();
  const receiverAddr = (state.receiverAddress || '—').trim();
  const receiverPhone = (state.receiverPhone || '—').trim();
  const safeSenderKyc = sanitizeKycReferenceNote(state.senderKycNote);
  const senderPhone = (state.senderPhone || '—').trim();
  const dispatchLine = (state.ksrDispatchLine || DEFAULT_KSR_DISPATCH_LINE).trim();

  const boxesHtml = state.boxes
    .map((box, boxIdx) => {
      const w = calcBoxWeights(box);
      const validItems = getNormalizedBoxItems(box);
      const dimsText = w.hasDimensions
        ? `${w.lengthCm}×${w.breadthCm}×${w.heightCm} cm`
        : 'Dims: —';

      let tableContentHtml = '';
      if (metrics.splitSingleLongBox && validItems.length > 10) {
        const mid = Math.ceil(validItems.length / 2);
        const left = validItems.slice(0, mid);
        const right = validItems.slice(mid);
        tableContentHtml = `
          <div class="matter-split-tables">
            <div class="matter-split-col">${renderSingleBoxItemsTableHtml(left, 1)}</div>
            <div class="matter-split-col">${renderSingleBoxItemsTableHtml(right, mid + 1)}</div>
          </div>
        `;
      } else {
        tableContentHtml = renderSingleBoxItemsTableHtml(validItems, 1);
      }

      return `
        <div class="matter-box-card">
          <div class="matter-box-header">
            <span class="matter-box-title">${escapeMatterHtml(box.label || `BOX ${boxIdx + 1}`)}</span>
            <span class="matter-box-specs">
              Net: ${w.actualKg} kg &nbsp;|&nbsp; ${escapeMatterHtml(dimsText)} &nbsp;|&nbsp; Vol: ${w.volumetricKg} kg &nbsp;|&nbsp; Chg: ${w.chargeableKg} kg
            </span>
          </div>
          ${tableContentHtml}
        </div>
      `;
    })
    .join('');

  return `
    <div class="matter-sheet">
      <div class="matter-header">
        <div class="matter-brand-wrap">
          <img src="${escapeMatterHtml(logoSrc)}" alt="KSR Shipping Services" class="matter-logo" />
          <div>
            <div class="matter-brand-title">KSR SHIPPING SERVICES</div>
            <div class="matter-dispatch">${escapeMatterHtml(dispatchLine)}</div>
          </div>
        </div>
        <div class="matter-meta-box">
          <div class="matter-meta-row"><strong>PLACE:</strong> ${escapeMatterHtml(place)}</div>
          <div class="matter-meta-row"><strong>DATE:</strong> ${escapeMatterHtml(date)}</div>
        </div>
      </div>

      <div class="matter-route-banner">
        <div class="matter-route-title">PACKAGE TO ${escapeMatterHtml(country)} BY ${escapeMatterHtml(service)}</div>
        <div class="matter-service-pill">SERVICE: ${escapeMatterHtml(service)}</div>
      </div>

      <div class="matter-parties-grid">
        <div class="matter-party-card">
          <div class="matter-party-label">TO (RECEIVER)</div>
          <div class="matter-party-name">${escapeMatterHtml(receiverName)}</div>
          <div class="matter-party-addr">${escapeMatterHtml(receiverAddr)}</div>
          <div class="matter-party-cell">CELL: ${escapeMatterHtml(receiverPhone)}</div>
        </div>
        <div class="matter-party-card">
          <div class="matter-party-label">FROM (SENDER)</div>
          <div class="matter-party-addr">${escapeMatterHtml(safeSenderKyc)}</div>
          <div class="matter-party-cell">CELL: ${escapeMatterHtml(senderPhone)}</div>
        </div>
      </div>

      <div class="matter-kpi-strip">
        <div class="matter-kpi-cell">
          <div class="matter-kpi-label">Total Boxes</div>
          <div class="matter-kpi-val">${escapeMatterHtml(totals.boxesDisplay)}</div>
        </div>
        <div class="matter-kpi-cell">
          <div class="matter-kpi-label">Total Net Weight</div>
          <div class="matter-kpi-val">${totals.totalNetKg} kg</div>
        </div>
        <div class="matter-kpi-cell">
          <div class="matter-kpi-label">Total Volumetric</div>
          <div class="matter-kpi-val">${totals.totalVolumetricKg} kg</div>
        </div>
        <div class="matter-kpi-cell">
          <div class="matter-kpi-label">Total Chargeable</div>
          <div class="matter-kpi-val">${totals.totalChargeableKg} kg</div>
        </div>
      </div>

      <div class="matter-boxes-grid">${boxesHtml}</div>
    </div>
  `;
}

export function buildMatterPrintDocumentHtml(
  state: MatterDocumentState,
  metrics: MatterTierMetrics,
  autoScale: number,
  originUrl: string
): string {
  const filenameTitle = buildMatterPdfFilename(state);
  const logoSrc = `${originUrl.replace(/\/+$/, '')}/logo.png`;
  const clampedScale = Math.max(0.62, Math.min(1, autoScale));
  const sheetCss = buildMatterSheetStyles(metrics);
  const innerHtml = buildMatterSheetInnerHtml(state, metrics, logoSrc);

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeMatterHtml(filenameTitle)}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 0;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .print-page-frame {
      width: 210mm;
      height: 296.5mm;
      overflow: hidden;
      background: #ffffff;
    }
    .print-scale-wrap {
      width: ${100 / clampedScale}%;
      transform: scale(${clampedScale});
      transform-origin: top left;
    }
    ${sheetCss}
  </style>
</head>
<body>
  <div class="print-page-frame">
    <div class="print-scale-wrap">
      ${innerHtml}
    </div>
  </div>
</body>
</html>`;
}

export function exportMatterSinglePagePdf(
  state: MatterDocumentState,
  metrics: MatterTierMetrics,
  autoScale: number
): void {
  const originUrl = typeof window !== 'undefined' ? window.location.origin : '';
  const filenameTitle = buildMatterPdfFilename(state);
  const html = buildMatterPrintDocumentHtml(state, metrics, autoScale, originUrl);

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  const doc = win?.document;
  if (!win || !doc) {
    iframe.remove();
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const previousTitle = document.title;
  document.title = filenameTitle;

  let printed = false;
  const restoreAndCleanup = () => {
    document.title = previousTitle;
    setTimeout(() => {
      if (iframe.parentNode) iframe.remove();
    }, 1000);
  };

  const triggerPrint = () => {
    if (printed) return;
    printed = true;
    win.addEventListener('afterprint', restoreAndCleanup, { once: true });
    win.focus();
    win.print();
    setTimeout(() => {
      if (document.title === filenameTitle) {
        document.title = previousTitle;
      }
    }, 3000);
  };

  const img = doc.querySelector('img');
  if (img && !img.complete) {
    img.addEventListener('load', () => setTimeout(triggerPrint, 50), { once: true });
    img.addEventListener('error', () => setTimeout(triggerPrint, 50), { once: true });
    setTimeout(triggerPrint, 600);
  } else {
    setTimeout(triggerPrint, 120);
  }
}
