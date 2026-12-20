"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Download,
  History,
  Mic,
  MicOff,
  Package,
  Plus,
  RotateCcw,
  Scale,
  ScrollText,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  A4_HEIGHT_PX,
  A4_WIDTH_PX,
  DictatedChunkResult,
  MatterBox,
  MatterDocumentState,
  MatterLayoutTier,
  buildMatterPdfFilename,
  buildMatterSheetInnerHtml,
  buildMatterSheetStyles,
  calcBoxWeights,
  calcTotalWeights,
  createDefaultMatterState,
  createEmptyMatterItem,
  createMatterBox,
  exportMatterSinglePagePdf,
  getNormalizedBoxItems,
  getTierMetrics,
  normalizePackingItemKey,
  parseDictatedChunk,
  parseMatterSmartPaste,
  resolveInitialMatterFitTier,
  sanitizeKycReferenceNote,
} from "@/lib/matter-pdf";

interface BrowserSpeechRecognitionResult {
  isFinal: boolean;
  length?: number;
  [index: number]: { transcript: string } | undefined;
}

interface BrowserSpeechRecognitionEvent {
  resultIndex: number;
  results: ArrayLike<BrowserSpeechRecognitionResult>;
}

interface BrowserSpeechRecognitionErrorEvent {
  error: string;
}

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

const NUMBER_TOKEN_HINT_RE =
  /\b(?:\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|dozen)\b/i;

function pickBestDictationTranscript(
  res: BrowserSpeechRecognitionResult
): string {
  const primary = res?.[0]?.transcript || "";
  if (!primary || NUMBER_TOKEN_HINT_RE.test(primary)) {
    return primary;
  }
  const len = typeof res.length === "number" ? res.length : 1;
  // Pass 1: prefer alternatives with explicit digits or unambiguous number words
  for (let i = 1; i < len; i++) {
    const alt = res[i]?.transcript;
    if (alt && NUMBER_TOKEN_HINT_RE.test(alt)) {
      return alt;
    }
  }
  // Pass 2: prefer alternatives whose parsed form extracts a spoken homophone quantity
  for (let i = 1; i < len; i++) {
    const alt = res[i]?.transcript;
    if (!alt) continue;
    const parsed = parseDictatedChunk(alt);
    if (
      parsed.standaloneQty !== null ||
      parsed.items.some((item) => item.hasExplicitQty)
    ) {
      return alt;
    }
  }
  return primary;
}

type DictationPermissionState = PermissionState | "unknown";

interface DictationErrorState {
  boxId: string;
  code: string;
  message: string;
  permissionState?: DictationPermissionState;
}

type DictationLogStatus = "pending" | "approved" | "reverted";

interface DictationLogEntry {
  id: string;
  rawPhrase: string;
  normalizedItem: string;
  itemKey: string;
  deltaDisplay: string;
  deltaQtyRaw: string;
  resultingTotal: string;
  status: DictationLogStatus;
}

function parseQtyNumberAndUnit(
  raw: string
): { num: number; unit: string } | null {
  const m = (raw || "").trim().match(/^(\d+(?:\.\d+)?)(?:\s*(.+))?$/);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return null;
  return { num, unit: (m[2] || "").trim().toUpperCase() };
}

function formatQtyNumberAndUnit(num: number, unit: string): string {
  const rounded = Math.round(num * 100) / 100;
  const numStr = String(rounded);
  return unit ? `${numStr} ${unit}` : numStr;
}

function addQuantities(existingRaw: string, deltaRaw: string): string {
  const existing = parseQtyNumberAndUnit(existingRaw);
  const delta = parseQtyNumberAndUnit(deltaRaw);
  if (!existing && !delta) return deltaRaw || "1";
  if (!existing) return deltaRaw;
  if (!delta) return existingRaw;
  const unit = existing.unit || delta.unit;
  return formatQtyNumberAndUnit(existing.num + delta.num, unit);
}

function subtractQuantities(
  existingRaw: string,
  deltaRaw: string
): { nextQty: string; isZeroOrLess: boolean } {
  const existing = parseQtyNumberAndUnit(existingRaw);
  const delta = parseQtyNumberAndUnit(deltaRaw);
  if (!existing || !delta) {
    return { nextQty: existingRaw, isZeroOrLess: false };
  }
  const diff = Math.round((existing.num - delta.num) * 100) / 100;
  if (diff <= 0) {
    return { nextQty: "0", isZeroOrLess: true };
  }
  return {
    nextQty: formatQtyNumberAndUnit(diff, existing.unit || delta.unit),
    isZeroOrLess: false,
  };
}

let dictationLogSeq = 0;
function nextDictationLogId(): string {
  dictationLogSeq += 1;
  return `dlog_${Date.now()}_${dictationLogSeq}`;
}

async function queryMicrophonePermissionState(): Promise<DictationPermissionState> {
  if (
    typeof navigator === "undefined" ||
    !navigator.permissions ||
    typeof navigator.permissions.query !== "function"
  ) {
    return "unknown";
  }
  try {
    const status = await navigator.permissions.query({
      name: "microphone" as PermissionName,
    });
    return status?.state ?? "unknown";
  } catch {
    return "unknown";
  }
}

function formatDictationErrorMessage(
  code: string,
  permissionState?: DictationPermissionState
): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      if (permissionState === "denied") {
        return "Site or OS microphone permission is blocked. Enable mic access in browser settings or add items below.";
      }
      if (permissionState === "granted") {
        return "Microphone permission is granted, so the browser speech-recognition service rejected the request.";
      }
      if (permissionState === "prompt") {
        return "Microphone permission prompt was dismissed or blocked by the browser speech service.";
      }
      return "Speech recognition was rejected (site mic permission block or speech-service restriction).";
    case "network":
      return "Speech recognition could not connect to the browser speech service.";
    case "audio-capture":
      return "No working microphone or audio input device was detected.";
    case "no-speech":
      return "No speech was heard before dictation timed out.";
    case "aborted":
      return "Voice dictation was interrupted before finishing.";
    default:
      return "Voice dictation stopped unexpectedly.";
  }
}

type SpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

const SERVICE_QUICK_PICKS = [
  "UPS EXPRESS SAVER",
  "DHL",
  "FEDEX-IP",
  "DTDC",
  "DPD",
];

const MATTER_SERVICE_FREQ_KEY = "ksr_matter_service_freq";
const MATTER_COUNTRY_FREQ_KEY = "ksr_matter_country_freq";
const MATTER_FREQ_EVENT = "ksr-matter-freq-updated";

function subscribeMatterFreq(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", cb);
  window.addEventListener(MATTER_FREQ_EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(MATTER_FREQ_EVENT, cb);
  };
}

function getMatterFreqSnapshot(key: string): string {
  if (typeof window === "undefined") return "{}";
  try {
    return window.localStorage.getItem(key) || "{}";
  } catch {
    return "{}";
  }
}

function parseMatterFreqMap(rawJson: string): Record<string, number> {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const key = k.trim().toUpperCase();
      const count = typeof v === "number" ? v : Number(v);
      if (key && Number.isFinite(count) && count > 0) {
        clean[key] = (clean[key] || 0) + count;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function incrementMatterFreqStorage(key: string, rawValue: string): void {
  if (typeof window === "undefined") return;
  const normalized = (rawValue || "").trim().toUpperCase();
  if (!normalized) return;
  try {
    const current = parseMatterFreqMap(
      window.localStorage.getItem(key) || "{}"
    );
    current[normalized] = (current[normalized] || 0) + 1;
    window.localStorage.setItem(key, JSON.stringify(current));
    window.dispatchEvent(new Event(MATTER_FREQ_EVENT));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

const SAMPLE_SMART_PASTE = `PACKAGE TO USA BY UPS EXPRESS SAVER
Place: Hyderabad
Date: 19-12-2026
TO
SARAH JENKINS
4820 OAKCREST DR, SUITE 14
PLANOTX 75024, USA
CELL: 9725550184
FROM
CAN YOU PLEASE FOLLOW KYC COPY.
CELL: 9963814267
BOX 1 (14.5 KG / 48x38x34 CM)
1. SWEETS - 3
2. SNACKS - 4
3. PICKLES - 2
4. LADIES DRESS - 2
5. POOJA ITEMS - 1`;

interface DocumentsClientProps {
  initialQuickCountries?: string[];
}

export function DocumentsClient({
  initialQuickCountries = [],
}: DocumentsClientProps) {
  const [form, setForm] = useState<MatterDocumentState>(() =>
    createDefaultMatterState()
  );
  const [smartPasteText, setSmartPasteText] = useState("");
  const [smartPasteOpen, setSmartPasteOpen] = useState(false);

  // Client-side frequency ranking (zero DB writes)
  const serviceFreqJson = useSyncExternalStore(
    subscribeMatterFreq,
    () => getMatterFreqSnapshot(MATTER_SERVICE_FREQ_KEY),
    () => "{}"
  );
  const countryFreqJson = useSyncExternalStore(
    subscribeMatterFreq,
    () => getMatterFreqSnapshot(MATTER_COUNTRY_FREQ_KEY),
    () => "{}"
  );
  const serviceFreq = useMemo(
    () => parseMatterFreqMap(serviceFreqJson),
    [serviceFreqJson]
  );
  const countryFreq = useMemo(
    () => parseMatterFreqMap(countryFreqJson),
    [countryFreqJson]
  );
  const lastCommittedCountryRef = useRef<{ val: string; at: number } | null>(
    null
  );
  const lastCommittedServiceRef = useRef<{ val: string; at: number } | null>(
    null
  );

  const quickServices = useMemo(() => {
    const usedSorted = Object.entries(serviceFreq)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name]) => name);
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const svc of [...usedSorted, ...SERVICE_QUICK_PICKS]) {
      const norm = svc.trim().toUpperCase();
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      merged.push(norm);
    }
    return merged.slice(0, 8);
  }, [serviceFreq]);

  const serviceDatalistOptions = useMemo(() => {
    const all = new Set<string>(quickServices);
    for (const k of Object.keys(serviceFreq)) all.add(k);
    for (const s of SERVICE_QUICK_PICKS) all.add(s);
    return Array.from(all);
  }, [quickServices, serviceFreq]);

  const quickCountries = useMemo(() => {
    const reportOrder = new Map<string, number>();
    const allCountries = new Set<string>();
    initialQuickCountries.forEach((raw, idx) => {
      const norm = raw.trim().toUpperCase();
      if (!norm) return;
      if (!reportOrder.has(norm)) reportOrder.set(norm, idx);
      allCountries.add(norm);
    });
    for (const k of Object.keys(countryFreq)) {
      allCountries.add(k);
    }
    return Array.from(allCountries)
      .sort((a, b) => {
        const freqDiff = (countryFreq[b] || 0) - (countryFreq[a] || 0);
        if (freqDiff !== 0) return freqDiff;
        const idxA = reportOrder.get(a) ?? Number.MAX_SAFE_INTEGER;
        const idxB = reportOrder.get(b) ?? Number.MAX_SAFE_INTEGER;
        if (idxA !== idxB) return idxA - idxB;
        return a.localeCompare(b);
      })
      .slice(0, 8);
  }, [countryFreq, initialQuickCountries]);

  const countryDatalistOptions = useMemo(() => {
    const all = new Set<string>(quickCountries);
    for (const k of Object.keys(countryFreq)) all.add(k);
    for (const c of initialQuickCountries) {
      const norm = c.trim().toUpperCase();
      if (norm) all.add(norm);
    }
    return Array.from(all);
  }, [countryFreq, initialQuickCountries, quickCountries]);

  // Per-box Web Speech API dictation state
  const browserSpeechAvailable = useSyncExternalStore(
    () => () => {},
    () => Boolean(getSpeechRecognitionCtor()),
    () => true
  );
  const [speechUnavailableOverride, setSpeechUnavailableOverride] = useState(false);
  const speechSupported = browserSpeechAvailable && !speechUnavailableOverride;
  const [listeningBoxId, setListeningBoxId] = useState<string | null>(null);
  const [startingBoxId, setStartingBoxId] = useState<string | null>(null);
  const [dictationLang, setDictationLang] = useState<"en-IN" | "en-US">("en-IN");
  const [interimTranscript, setInterimTranscript] = useState("");
  const [dictationFeedback, setDictationFeedback] = useState<{
    heard: string;
    action: string;
  } | null>(null);
  const [dictationLogs, setDictationLogs] = useState<
    Record<string, DictationLogEntry[]>
  >({});
  const [dictationError, setDictationError] =
    useState<DictationErrorState | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const activeListeningBoxRef = useRef<string | null>(null);
  const isStartingDictationRef = useRef(false);
  const dictationSessionRef = useRef(0);
  const isMountedRef = useRef(true);
  const lastDictatedItemIdRef = useRef<Record<string, string>>({});
  const lastDictatedLogIdRef = useRef<Record<string, string>>({});
  const lastFinalChunkRef = useRef<{
    boxId: string;
    text: string;
    at: number;
  } | null>(null);
  const boxesRef = useRef<MatterBox[]>(form.boxes);
  const itemInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const smartPasteTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Live single-page auto-fit measurement state
  const baseTier = useMemo(() => resolveInitialMatterFitTier(form), [form]);
  const [escalatedTier, setEscalatedTier] = useState<{
    signature: string;
    tier: MatterLayoutTier;
    autoScale: number;
  } | null>(null);

  const formSignature = useMemo(() => JSON.stringify(form), [form]);

  const effectiveTier: MatterLayoutTier =
    escalatedTier && escalatedTier.signature === formSignature
      ? escalatedTier.tier
      : baseTier;

  const effectiveScale =
    escalatedTier && escalatedTier.signature === formSignature
      ? escalatedTier.autoScale
      : 1;

  const tierMetrics = useMemo(
    () => getTierMetrics(effectiveTier, form),
    [effectiveTier, form]
  );

  const totals = useMemo(() => calcTotalWeights(form.boxes), [form.boxes]);

  const previewViewportRef = useRef<HTMLDivElement | null>(null);
  const sheetMeasureRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(520);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      dictationSessionRef.current += 1;
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      activeListeningBoxRef.current = null;
      isStartingDictationRef.current = false;
      if (rec) {
        rec.onstart = null;
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        try {
          rec.abort();
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }, []);

  // Track container width cleanly for proportional A4 preview scaling
  useEffect(() => {
    const el = previewViewportRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (w && w > 0) setViewportWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Measure rendered A4 content height; step down density tier -> autoScale so PDF strictly fits 1 A4 page
  useEffect(() => {
    const measureEl = sheetMeasureRef.current;
    if (!measureEl || typeof ResizeObserver === "undefined") return;

    const evaluateFit = () => {
      const contentHeight = measureEl.scrollHeight;
      if (!contentHeight || contentHeight <= 0) return;

      const maxPrintablePx = A4_HEIGHT_PX - 12;
      if (contentHeight <= maxPrintablePx) {
        return;
      }

      if (effectiveTier === "Comfortable") {
        setEscalatedTier({
          signature: formSignature,
          tier: "Compact",
          autoScale: 1,
        });
        return;
      }

      if (effectiveTier === "Compact") {
        setEscalatedTier({
          signature: formSignature,
          tier: "Dense",
          autoScale: 1,
        });
        return;
      }

      // Already Dense: apply subtle scale-to-fit so even 40+ items stay on 1 single A4 page
      const neededScale = Math.max(
        0.62,
        Math.min(1, Number(((maxPrintablePx - 6) / contentHeight).toFixed(3)))
      );
      if (Math.abs(neededScale - effectiveScale) > 0.015) {
        setEscalatedTier({
          signature: formSignature,
          tier: "Dense",
          autoScale: neededScale,
        });
      }
    };

    const raf = requestAnimationFrame(evaluateFit);
    const ro = new ResizeObserver(evaluateFit);
    ro.observe(measureEl);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [effectiveTier, effectiveScale, formSignature, form]);

  useEffect(() => {
    boxesRef.current = form.boxes;
  }, [form.boxes]);

  const applyDictatedChunkToBox = useCallback(
    (boxId: string, finalized: string, chunk: DictatedChunkResult) => {
      if (chunk.ignoredFiller && chunk.items.length === 0 && !chunk.standaloneQty) {
        setDictationFeedback({
          heard: finalized,
          action: "Ignored filler/homophone without item",
        });
        return;
      }

      const now = Date.now();
      const prevChunk = lastFinalChunkRef.current;
      if (
        prevChunk &&
        prevChunk.boxId === boxId &&
        prevChunk.text.toLowerCase() === finalized.toLowerCase() &&
        now - prevChunk.at < 1200
      ) {
        setDictationFeedback({
          heard: finalized,
          action: "Duplicate callback ignored",
        });
        return;
      }
      lastFinalChunkRef.current = { boxId, text: finalized, at: now };

      const currentBox = boxesRef.current.find((b) => b.id === boxId);
      const existingNonEmpty = (currentBox?.items || []).filter(
        (r) => r.item.trim() !== "" || r.qty.trim() !== ""
      );

      // Carry-over unambiguous standalone number ("5", "two") right after an item -> updates last row's qty
      if (chunk.items.length === 0 && chunk.standaloneQty) {
        const targetItemId = lastDictatedItemIdRef.current[boxId];
        const targetRow =
          (targetItemId
            ? existingNonEmpty.find(
                (r) => r.id === targetItemId && r.item.trim() !== ""
              )
            : undefined) ??
          [...existingNonEmpty]
            .reverse()
            .find((r) => r.item.trim() !== "");

        if (!targetRow) {
          setDictationFeedback({
            heard: finalized,
            action: `Count ${chunk.standaloneQty} ignored (speak an item name first)`,
          });
          return;
        }

        const newQty = chunk.standaloneQty;
        const targetKey = normalizePackingItemKey(targetRow.item);
        lastDictatedItemIdRef.current[boxId] = targetRow.id;

        setForm((prev) => ({
          ...prev,
          boxes: prev.boxes.map((b) =>
            b.id !== boxId
              ? b
              : {
                  ...b,
                  items: b.items.map((r) =>
                    r.id === targetRow.id ? { ...r, qty: newQty } : r
                  ),
                }
          ),
        }));

        const lastLogId = lastDictatedLogIdRef.current[boxId];
        setDictationLogs((prev) => {
          const boxLogs = prev[boxId] || [];
          const matchLogIdx = lastLogId
            ? boxLogs.findIndex(
                (entry) =>
                  entry.id === lastLogId &&
                  entry.itemKey === targetKey &&
                  entry.status === "pending"
              )
            : -1;

          if (matchLogIdx !== -1) {
            const updatedLogs = boxLogs.map((entry, idx) =>
              idx !== matchLogIdx
                ? entry
                : {
                    ...entry,
                    rawPhrase: `${entry.rawPhrase} → ${finalized}`,
                    deltaDisplay: `+${newQty}`,
                    deltaQtyRaw: newQty,
                    resultingTotal: newQty,
                  }
            );
            return { ...prev, [boxId]: updatedLogs };
          }

          const createdLogId = nextDictationLogId();
          lastDictatedLogIdRef.current[boxId] = createdLogId;
          return {
            ...prev,
            [boxId]: [
              {
                id: createdLogId,
                rawPhrase: finalized,
                normalizedItem: targetKey || targetRow.item.trim().toUpperCase(),
                itemKey: targetKey,
                deltaDisplay: `+${newQty}`,
                deltaQtyRaw: newQty,
                resultingTotal: newQty,
                status: "pending",
              },
              ...boxLogs,
            ],
          };
        });

        setDictationFeedback({
          heard: finalized,
          action: `Updated ${targetKey || targetRow.item.trim().toUpperCase()} × ${newQty}`,
        });
        return;
      }

      if (chunk.items.length === 0) {
        setDictationFeedback({
          heard: finalized,
          action: "No packing item detected",
        });
        return;
      }

      const workingRows = existingNonEmpty.map((r) => ({ ...r }));
      const newLogEntries: DictationLogEntry[] = [];
      const actionLabels: string[] = [];

      for (const parsed of chunk.items) {
        const displayName = parsed.item.trim().toUpperCase();
        const matchKey =
          parsed.normalizedKey || normalizePackingItemKey(displayName);
        if (!displayName || !matchKey) continue;

        const matchIdx = (() => {
          for (let i = workingRows.length - 1; i >= 0; i--) {
            if (normalizePackingItemKey(workingRows[i].item) === matchKey) {
              return i;
            }
          }
          return -1;
        })();

        if (matchIdx === -1) {
          const newRow = createEmptyMatterItem(displayName, parsed.qty);
          workingRows.push(newRow);
          lastDictatedItemIdRef.current[boxId] = newRow.id;
          const logId = nextDictationLogId();
          lastDictatedLogIdRef.current[boxId] = logId;
          newLogEntries.push({
            id: logId,
            rawPhrase: finalized,
            normalizedItem: matchKey,
            itemKey: matchKey,
            deltaDisplay: `+${parsed.qty}`,
            deltaQtyRaw: parsed.qty,
            resultingTotal: parsed.qty,
            status: "pending",
          });
          actionLabels.push(`Added ${matchKey} × ${parsed.qty}`);
          continue;
        }

        const matched = workingRows[matchIdx];
        const nextTotal = addQuantities(matched.qty || "0", parsed.qty);
        workingRows[matchIdx] = { ...matched, qty: nextTotal };
        lastDictatedItemIdRef.current[boxId] = matched.id;

        const logId = nextDictationLogId();
        lastDictatedLogIdRef.current[boxId] = logId;
        newLogEntries.push({
          id: logId,
          rawPhrase: finalized,
          normalizedItem: matchKey,
          itemKey: matchKey,
          deltaDisplay: `+${parsed.qty}`,
          deltaQtyRaw: parsed.qty,
          resultingTotal: nextTotal,
          status: "pending",
        });
        actionLabels.push(`Added +${parsed.qty} → ${matchKey} total ${nextTotal}`);
      }

      if (actionLabels.length === 0) {
        setDictationFeedback({
          heard: finalized,
          action: "Ignored filler/homophone without item",
        });
        return;
      }

      setForm((prev) => ({
        ...prev,
        boxes: prev.boxes.map((b) =>
          b.id !== boxId ? b : { ...b, items: workingRows }
        ),
      }));

      setDictationLogs((prev) => ({
        ...prev,
        [boxId]: [...newLogEntries.reverse(), ...(prev[boxId] || [])],
      }));

      setDictationFeedback({
        heard: finalized,
        action: actionLabels.join(", "),
      });
    },
    []
  );

  const cleanupRecognition = useCallback((mode: "stop" | "abort" = "abort") => {
    dictationSessionRef.current += 1;
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    activeListeningBoxRef.current = null;
    isStartingDictationRef.current = false;
    setStartingBoxId(null);
    setListeningBoxId(null);
    setInterimTranscript("");
    setDictationFeedback(null);
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        if (mode === "abort") {
          rec.abort();
        } else {
          rec.stop();
        }
      } catch {
        // Ignore stop/abort errors on stale instances
      }
    }
  }, []);

  const stopDictation = useCallback(() => {
    cleanupRecognition("stop");
  }, [cleanupRecognition]);

  const handleFocusBoxItems = useCallback(
    (boxId: string) => {
      const box = form.boxes.find((b) => b.id === boxId);
      const targetRow =
        box?.items.find((r) => r.item.trim() === "") ?? box?.items[0];
      if (targetRow) {
        const inputEl = itemInputRefs.current[`${boxId}:${targetRow.id}`];
        if (inputEl) {
          inputEl.focus();
          inputEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
          return;
        }
      }
      setSmartPasteOpen(true);
      requestAnimationFrame(() => {
        smartPasteTextareaRef.current?.focus();
      });
    },
    [form.boxes]
  );

  const handleFocusSmartPaste = useCallback(() => {
    setSmartPasteOpen(true);
    requestAnimationFrame(() => {
      smartPasteTextareaRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
      smartPasteTextareaRef.current?.focus();
    });
  }, []);

  const toggleBoxDictation = useCallback(
    (boxId: string) => {
      if (isStartingDictationRef.current) {
        return;
      }

      if (listeningBoxId === boxId) {
        stopDictation();
        return;
      }

      // Always abort & clear any prior recognition instance before creating a new one
      cleanupRecognition("abort");

      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor) {
        setSpeechUnavailableOverride(true);
        const msg =
          "Voice dictation is not supported in this browser. Try Chrome or Edge.";
        setDictationError({
          boxId,
          code: "unsupported",
          message: msg,
        });
        toast.error(`Dictation error (unsupported): ${msg}`);
        return;
      }

      setDictationError(null);
      isStartingDictationRef.current = true;
      setStartingBoxId(boxId);
      const sessionId = ++dictationSessionRef.current;

      try {
        const recognition = new Ctor();
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.maxAlternatives = 3;
        recognition.lang = dictationLang;
        activeListeningBoxRef.current = boxId;
        recognitionRef.current = recognition;

        recognition.onstart = () => {
          if (dictationSessionRef.current !== sessionId) return;
          isStartingDictationRef.current = false;
          setStartingBoxId(null);
          setListeningBoxId(boxId);
          setInterimTranscript("");
          setDictationFeedback(null);
        };

        recognition.onresult = (event) => {
          if (
            dictationSessionRef.current !== sessionId ||
            activeListeningBoxRef.current !== boxId
          ) {
            return;
          }
          let interimBuf = "";
          let finalBuf = "";

          for (let i = event.resultIndex; i < event.results.length; i++) {
            const res = event.results[i];
            const text = res.isFinal
              ? pickBestDictationTranscript(res)
              : res?.[0]?.transcript || "";
            if (!text) continue;
            if (res.isFinal) {
              finalBuf += ` ${text}`;
            } else {
              interimBuf += ` ${text}`;
            }
          }

          setInterimTranscript(interimBuf.trim());

          const finalized = finalBuf.trim();
          if (finalized) {
            const chunk = parseDictatedChunk(finalized);
            applyDictatedChunkToBox(boxId, finalized, chunk);
          }
        };

        recognition.onerror = (event) => {
          if (dictationSessionRef.current !== sessionId) return;
          const code = event?.error || "unknown";

          recognition.onstart = null;
          recognition.onresult = null;
          recognition.onerror = null;
          recognition.onend = null;

          isStartingDictationRef.current = false;
          setStartingBoxId(null);
          setListeningBoxId(null);
          setInterimTranscript("");
          setDictationFeedback(null);
          activeListeningBoxRef.current = null;
          recognitionRef.current = null;

          void (async () => {
            const permissionState =
              code === "not-allowed" || code === "service-not-allowed"
                ? await queryMicrophonePermissionState()
                : undefined;

            if (
              !isMountedRef.current ||
              dictationSessionRef.current !== sessionId
            ) {
              return;
            }

            const message = formatDictationErrorMessage(code, permissionState);
            setDictationError({
              boxId,
              code,
              message,
              permissionState,
            });

            const permTag =
              permissionState && permissionState !== "unknown"
                ? ` · mic: ${permissionState}`
                : "";
            toast.error(`Dictation error (${code}${permTag}): ${message}`);
          })();
        };

        recognition.onend = () => {
          if (dictationSessionRef.current !== sessionId) return;
          isStartingDictationRef.current = false;
          setStartingBoxId(null);
          setListeningBoxId(null);
          setInterimTranscript("");
          setDictationFeedback(null);
          activeListeningBoxRef.current = null;
          recognitionRef.current = null;
        };

        recognition.start();
      } catch (err) {
        cleanupRecognition("abort");
        const errorCode =
          err instanceof Error && err.name ? err.name : "start-failed";
        const message = "Could not start browser voice recognition.";
        setDictationError({
          boxId,
          code: errorCode,
          message,
        });
        toast.error(`Dictation error (${errorCode}): ${message}`);
      }
    },
    [
      applyDictatedChunkToBox,
      cleanupRecognition,
      dictationLang,
      listeningBoxId,
      stopDictation,
    ]
  );

  const handleSmartPasteApply = () => {
    if (!smartPasteText.trim()) {
      toast.error("Paste WhatsApp or .docx matter text first.");
      return;
    }
    stopDictation();
    const parsed = parseMatterSmartPaste(smartPasteText, form);
    setForm(parsed);

    const parsedCountry = parsed.destinationCountry.trim().toUpperCase();
    const prevCountry = form.destinationCountry.trim().toUpperCase();
    if (parsedCountry && parsedCountry !== prevCountry) {
      incrementMatterFreqStorage(MATTER_COUNTRY_FREQ_KEY, parsedCountry);
      lastCommittedCountryRef.current = { val: parsedCountry, at: Date.now() };
    }

    const parsedService = parsed.service.trim().toUpperCase();
    const prevService = form.service.trim().toUpperCase();
    if (parsedService && parsedService !== prevService) {
      incrementMatterFreqStorage(MATTER_SERVICE_FREQ_KEY, parsedService);
      lastCommittedServiceRef.current = { val: parsedService, at: Date.now() };
    }

    const totalParsedItems = parsed.boxes.reduce(
      (sum, b) => sum + getNormalizedBoxItems(b).length,
      0
    );
    const receiverChanged =
      parsed.receiverName !== form.receiverName ||
      parsed.receiverAddress !== form.receiverAddress ||
      parsed.receiverPhone !== form.receiverPhone;

    if (totalParsedItems > 0 && receiverChanged) {
      toast.success(
        `Parsed ${parsed.boxes.length} ${
          parsed.boxes.length === 1 ? "box" : "boxes"
        }, ${totalParsedItems} ${
          totalParsedItems === 1 ? "item" : "items"
        }, and receiver details.`
      );
    } else if (totalParsedItems > 0) {
      toast.success(
        `Parsed ${parsed.boxes.length} ${
          parsed.boxes.length === 1 ? "box" : "boxes"
        } and ${totalParsedItems} ${totalParsedItems === 1 ? "item" : "items"}.`
      );
    } else if (receiverChanged) {
      toast.success("Parsed receiver address & phone details.");
    } else {
      toast.success("Smart Paste applied.");
    }
  };

  const handleAddBox = () => {
    setForm((prev) => ({
      ...prev,
      boxes: [...prev.boxes, createMatterBox(prev.boxes.length + 1, true)],
    }));
  };

  const handleRemoveBox = (boxId: string) => {
    if (listeningBoxId === boxId || startingBoxId === boxId) {
      stopDictation();
    }
    setDictationError((prev) => (prev?.boxId === boxId ? null : prev));
    setDictationLogs((prev) => {
      if (!prev[boxId]) return prev;
      const nextLogs = { ...prev };
      delete nextLogs[boxId];
      return nextLogs;
    });
    setForm((prev) => {
      if (prev.boxes.length <= 1) return prev;
      const remaining = prev.boxes
        .filter((b) => b.id !== boxId)
        .map((b, idx) => ({ ...b, label: `BOX ${idx + 1}` }));
      return { ...prev, boxes: remaining };
    });
  };

  const updateBoxField = (
    boxId: string,
    field: keyof Omit<MatterBox, "id" | "items" | "label">,
    value: string
  ) => {
    setForm((prev) => ({
      ...prev,
      boxes: prev.boxes.map((b) =>
        b.id === boxId ? { ...b, [field]: value } : b
      ),
    }));
  };

  const handleAddItemRow = (boxId: string) => {
    setForm((prev) => ({
      ...prev,
      boxes: prev.boxes.map((b) =>
        b.id === boxId
          ? { ...b, items: [...b.items, createEmptyMatterItem("", "")] }
          : b
      ),
    }));
  };

  const handleUpdateItemRow = (
    boxId: string,
    itemId: string,
    field: "item" | "qty",
    value: string
  ) => {
    setForm((prev) => ({
      ...prev,
      boxes: prev.boxes.map((b) =>
        b.id === boxId
          ? {
              ...b,
              items: b.items.map((row) =>
                row.id === itemId ? { ...row, [field]: value } : row
              ),
            }
          : b
      ),
    }));
  };

  const handleDeleteItemRow = (boxId: string, itemId: string) => {
    setForm((prev) => ({
      ...prev,
      boxes: prev.boxes.map((b) => {
        if (b.id !== boxId) return b;
        const remaining = b.items.filter((row) => row.id !== itemId);
        return {
          ...b,
          items: remaining.length > 0 ? remaining : [createEmptyMatterItem("", "")],
        };
      }),
    }));
  };

  const handleRevertLogEntry = (boxId: string, entryId: string) => {
    const entry = (dictationLogs[boxId] || []).find((e) => e.id === entryId);
    if (!entry || entry.status === "reverted") return;

    setForm((prev) => ({
      ...prev,
      boxes: prev.boxes.map((b) => {
        if (b.id !== boxId) return b;
        const matchIdx = b.items.findIndex(
          (row) => normalizePackingItemKey(row.item) === entry.itemKey
        );
        if (matchIdx === -1) return b;

        const targetRow = b.items[matchIdx];
        const dec = subtractQuantities(targetRow.qty, entry.deltaQtyRaw);
        const updatedItems = dec.isZeroOrLess
          ? b.items.filter((_, idx) => idx !== matchIdx)
          : b.items.map((row, idx) =>
              idx === matchIdx ? { ...row, qty: dec.nextQty } : row
            );

        return {
          ...b,
          items:
            updatedItems.length > 0
              ? updatedItems
              : [createEmptyMatterItem("", "")],
        };
      }),
    }));

    setDictationLogs((prev) => ({
      ...prev,
      [boxId]: (prev[boxId] || []).map((e) =>
        e.id === entryId ? { ...e, status: "reverted" } : e
      ),
    }));
  };

  const handleApproveLogEntry = (boxId: string, entryId: string) => {
    setDictationLogs((prev) => ({
      ...prev,
      [boxId]: (prev[boxId] || []).map((e) =>
        e.id === entryId && e.status === "pending"
          ? { ...e, status: "approved" }
          : e
      ),
    }));
  };

  const handleApproveAllLogs = (boxId: string) => {
    setDictationLogs((prev) => ({
      ...prev,
      [boxId]: (prev[boxId] || []).map((e) =>
        e.status === "pending" ? { ...e, status: "approved" } : e
      ),
    }));
  };

  const handleClearBoxLog = (boxId: string) => {
    setDictationLogs((prev) => ({
      ...prev,
      [boxId]: [],
    }));
  };

  const handleReset = () => {
    stopDictation();
    setDictationError(null);
    setDictationLogs({});
    setSmartPasteText("");
    setEscalatedTier(null);
    lastCommittedCountryRef.current = null;
    lastCommittedServiceRef.current = null;
    setForm(createDefaultMatterState());
    toast.success("Matter form reset.");
  };

  const commitCountryUsageOnBlur = (raw: string) => {
    const val = raw.trim().toUpperCase();
    if (!val) return;
    if (lastCommittedCountryRef.current?.val === val) return;
    incrementMatterFreqStorage(MATTER_COUNTRY_FREQ_KEY, val);
    lastCommittedCountryRef.current = { val, at: Date.now() };
  };

  const commitServiceUsageOnBlur = (raw: string) => {
    const val = raw.trim().toUpperCase();
    if (!val) return;
    if (lastCommittedServiceRef.current?.val === val) return;
    incrementMatterFreqStorage(MATTER_SERVICE_FREQ_KEY, val);
    lastCommittedServiceRef.current = { val, at: Date.now() };
  };

  const handleDownloadPdf = () => {
    const now = Date.now();
    const country = form.destinationCountry.trim().toUpperCase();
    const service = form.service.trim().toUpperCase();
    const blurredCountryRecently =
      lastCommittedCountryRef.current &&
      lastCommittedCountryRef.current.val === country &&
      now - lastCommittedCountryRef.current.at < 500;
    const blurredServiceRecently =
      lastCommittedServiceRef.current &&
      lastCommittedServiceRef.current.val === service &&
      now - lastCommittedServiceRef.current.at < 500;

    if (country && !blurredCountryRecently) {
      incrementMatterFreqStorage(MATTER_COUNTRY_FREQ_KEY, country);
    }
    if (service && !blurredServiceRecently) {
      incrementMatterFreqStorage(MATTER_SERVICE_FREQ_KEY, service);
    }
    if (country) lastCommittedCountryRef.current = { val: country, at: now };
    if (service) lastCommittedServiceRef.current = { val: service, at: now };

    exportMatterSinglePagePdf(form, tierMetrics, effectiveScale);
  };

  const previewCss = useMemo(
    () => buildMatterSheetStyles(tierMetrics),
    [tierMetrics]
  );

  const previewHtml = useMemo(
    () => buildMatterSheetInnerHtml(form, tierMetrics, "/logo.png"),
    [form, tierMetrics]
  );

  const previewViewportScale = Math.min(
    1,
    Math.max(0.32, viewportWidth / A4_WIDTH_PX)
  );
  const scaledPreviewHeight = Math.round(A4_HEIGHT_PX * previewViewportScale);
  const fitPercent = Math.round(effectiveScale * 100);
  const suggestedFilename = `${buildMatterPdfFilename(form)}.pdf`;

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Top Page Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <ScrollText className="w-6 h-6 text-orange-500 shrink-0" />
            <span>Documents · Single-Page Matter PDF</span>
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Stateless parcel matter &amp; packing list sheet with automatic single-page A4 fit and per-box voice dictation
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto">
          <Button
            type="button"
            variant="outline"
            onClick={handleReset}
            className="h-10 px-4 bg-white rounded-xl text-sm shrink-0"
          >
            <RotateCcw className="w-4 h-4 mr-1.5" />
            Reset
          </Button>
          <Button
            type="button"
            onClick={handleDownloadPdf}
            className="h-10 px-4 bg-orange-500 hover:bg-orange-600 text-white rounded-xl text-sm font-semibold shadow-xs shrink-0 flex-1 sm:flex-none"
          >
            <Download className="w-4 h-4 mr-1.5" />
            Download Single-Page PDF
          </Button>
        </div>
      </div>

      {/* Main Two-Column Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: Form / Controls */}
        <div className="xl:col-span-6 space-y-5">
          {/* 1. Smart Paste Helper */}
          <div className="bg-white rounded-3xl border border-orange-100/80 shadow-xs overflow-hidden">
            <div className="px-5 py-4 flex items-center justify-between gap-3 border-b border-gray-100">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center shrink-0">
                  <ClipboardPaste className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-gray-900">
                    Smart Paste Helper
                  </h2>
                  <p className="text-xs text-gray-500">
                    Paste raw WhatsApp or .docx matter text to auto-fill header, parties, boxes &amp; items
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSmartPasteOpen((prev) => !prev)}
                className="text-xs font-semibold text-orange-600 hover:text-orange-700 px-3 py-1.5 rounded-xl bg-orange-50/70 hover:bg-orange-100/70 transition-colors cursor-pointer shrink-0"
              >
                {smartPasteOpen ? "Hide" : "Open Paste"}
              </button>
            </div>

            {smartPasteOpen && (
              <div className="p-5 space-y-3 bg-orange-50/20">
                <textarea
                  ref={smartPasteTextareaRef}
                  value={smartPasteText}
                  onChange={(e) => setSmartPasteText(e.target.value)}
                  rows={6}
                  placeholder="Paste WhatsApp / .docx matter text (PACKAGE TO USA BY UPS, TO, FROM, BOX 1, WEIGHT, DIMENSIONS, ITEMS LIST)..."
                  className="w-full rounded-2xl border border-gray-200 bg-white px-3.5 py-2.5 text-xs sm:text-sm text-gray-900 focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 outline-none resize-y"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSmartPasteText(SAMPLE_SMART_PASTE)}
                      className="text-xs font-semibold text-gray-600 hover:text-orange-600 underline underline-offset-2 cursor-pointer"
                    >
                      Load Sample
                    </button>
                    {smartPasteText && (
                      <button
                        type="button"
                        onClick={() => setSmartPasteText("")}
                        className="text-xs font-medium text-gray-400 hover:text-gray-600 cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <Button
                    type="button"
                    onClick={handleSmartPasteApply}
                    className="h-9 px-4 bg-gray-900 hover:bg-gray-800 text-white rounded-xl text-xs font-semibold"
                  >
                    <Sparkles className="w-3.5 h-3.5 mr-1.5 text-orange-400" />
                    Parse &amp; Fill Form
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* 2. Header, Routing & KSR Dispatch */}
          <div className="bg-white rounded-3xl p-5 sm:p-6 border border-gray-100 shadow-xs space-y-4">
            <h2 className="text-base font-bold text-gray-900">
              Header &amp; Routing Details
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                  Destination Country
                </label>
                <Input
                  list="ksr-matter-country-list"
                  placeholder="e.g. USA, UK, Canada..."
                  value={form.destinationCountry}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      destinationCountry: e.target.value,
                    }))
                  }
                  onBlur={(e) => commitCountryUsageOnBlur(e.target.value)}
                  className="h-10 rounded-xl"
                />
                <datalist id="ksr-matter-country-list">
                  {countryDatalistOptions.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                  Service
                </label>
                <Input
                  list="ksr-matter-service-list"
                  placeholder="e.g. UPS EXPRESS SAVER, DHL..."
                  value={form.service}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, service: e.target.value }))
                  }
                  onBlur={(e) => commitServiceUsageOnBlur(e.target.value)}
                  className="h-10 rounded-xl"
                />
                <datalist id="ksr-matter-service-list">
                  {serviceDatalistOptions.map((svc) => (
                    <option key={svc} value={svc} />
                  ))}
                </datalist>
              </div>
            </div>

            <div className="space-y-2">
              {quickCountries.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-gray-400 mr-1">
                    Quick country:
                  </span>
                  {quickCountries.map((country) => (
                    <button
                      key={country}
                      type="button"
                      onClick={() =>
                        setForm((prev) => ({
                          ...prev,
                          destinationCountry: country,
                        }))
                      }
                      className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer ${
                        form.destinationCountry.trim().toUpperCase() === country
                          ? "bg-orange-500 text-white border-orange-500"
                          : "bg-orange-50/50 text-gray-700 border-orange-200/70 hover:bg-orange-100/70"
                      }`}
                    >
                      {country}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-medium text-gray-400 mr-1">
                  Quick service:
                </span>
                {quickServices.map((svc) => (
                  <button
                    key={svc}
                    type="button"
                    onClick={() =>
                      setForm((prev) => ({ ...prev, service: svc }))
                    }
                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer ${
                      form.service.trim().toUpperCase() === svc
                        ? "bg-orange-500 text-white border-orange-500"
                        : "bg-orange-50/50 text-gray-700 border-orange-200/70 hover:bg-orange-100/70"
                    }`}
                  >
                    {svc}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                  Place
                </label>
                <Input
                  value={form.place}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, place: e.target.value }))
                  }
                  className="h-10 rounded-xl"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                  Date (IST)
                </label>
                <Input
                  value={form.date}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, date: e.target.value }))
                  }
                  className="h-10 rounded-xl"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                KSR Dispatch Line
              </label>
              <Input
                value={form.ksrDispatchLine}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    ksrDispatchLine: e.target.value,
                  }))
                }
                className="h-10 rounded-xl text-xs sm:text-sm"
              />
            </div>
          </div>

          {/* 3. Receiver (TO) & Sender (FROM) */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-3.5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-orange-700 uppercase tracking-wider">
                  TO (Receiver)
                </h2>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Receiver Name
                </label>
                <Input
                  value={form.receiverName}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      receiverName: e.target.value,
                    }))
                  }
                  className="h-10 rounded-xl"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Full Address
                </label>
                <textarea
                  value={form.receiverAddress}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      receiverAddress: e.target.value,
                    }))
                  }
                  rows={3}
                  className="w-full rounded-xl border border-gray-200 px-3 py-2 text-sm text-gray-900 focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 outline-none resize-y"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Cell / Phone
                </label>
                <Input
                  value={form.receiverPhone}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      receiverPhone: e.target.value,
                    }))
                  }
                  className="h-10 rounded-xl"
                />
              </div>
            </div>

            <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-3.5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-orange-700 uppercase tracking-wider">
                  FROM (Sender)
                </h2>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  KYC Reference Note
                </label>
                <textarea
                  value={form.senderKycNote}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      senderKycNote: e.target.value,
                    }))
                  }
                  onBlur={() =>
                    setForm((prev) => ({
                      ...prev,
                      senderKycNote: sanitizeKycReferenceNote(
                        prev.senderKycNote
                      ),
                    }))
                  }
                  rows={3}
                  className="w-full rounded-xl border border-gray-200 px-3 py-2 text-sm text-gray-900 focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 outline-none resize-y"
                />
                <p className="text-[11px] text-gray-400 mt-1">
                  Raw 12-digit Aadhaar numbers are automatically masked and never printed.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Sender Cell / Phone
                </label>
                <Input
                  value={form.senderPhone}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      senderPhone: e.target.value,
                    }))
                  }
                  className="h-10 rounded-xl"
                />
              </div>
            </div>
          </div>

          {/* 4. Dynamic Boxes (1 to N) & Per-Box Dictate Items */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
                  <Package className="w-4 h-4 text-orange-500" />
                  <span>Boxes &amp; Packing Items</span>
                </h2>
                <p className="text-xs text-gray-500">
                  Add multiple boxes (`1+1`) and use each box&apos;s mic button to dictate directly into that box
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {speechSupported && (
                  <div
                    className="inline-flex items-center rounded-xl border border-orange-200 bg-white p-0.5 text-[11px] font-semibold"
                    title="Voice recognition accent/model"
                  >
                    {(["en-IN", "en-US"] as const).map((langOpt) => (
                      <button
                        key={langOpt}
                        type="button"
                        onClick={() => {
                          if (dictationLang !== langOpt) {
                            stopDictation();
                            setDictationLang(langOpt);
                          }
                        }}
                        className={`px-2 py-1 rounded-lg transition-colors cursor-pointer ${
                          dictationLang === langOpt
                            ? "bg-orange-500 text-white"
                            : "text-gray-600 hover:text-orange-700"
                        }`}
                      >
                        {langOpt === "en-IN" ? "IN" : "US"}
                      </button>
                    ))}
                  </div>
                )}
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleAddBox}
                  className="h-9 px-3.5 rounded-xl bg-white border-orange-200 text-orange-700 hover:bg-orange-50 text-xs font-semibold shrink-0"
                >
                  <Plus className="w-4 h-4 mr-1" />
                  Add Box
                </Button>
              </div>
            </div>

            {!speechSupported && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-2.5 text-xs text-amber-800">
                Browser voice dictation (Web Speech API) is unavailable here. Use Chrome or Edge for mic dictation, or enter/paste items manually.
              </div>
            )}

            {form.boxes.map((box, boxIdx) => {
              const weights = calcBoxWeights(box);
              const isListeningHere = listeningBoxId === box.id;
              const isStartingHere = startingBoxId === box.id;
              const boxDictationError =
                dictationError?.boxId === box.id ? dictationError : null;

              return (
                <div
                  key={box.id}
                  className={`bg-white rounded-3xl p-5 border shadow-xs space-y-4 transition-all ${
                    isListeningHere
                      ? "border-orange-400 ring-2 ring-orange-500/20"
                      : "border-gray-100"
                  }`}
                >
                  {/* Box Card Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-gray-100">
                    <div className="flex items-center gap-2">
                      <span className="px-3 py-1 rounded-full bg-orange-100 text-orange-800 text-xs font-extrabold tracking-wide">
                        BOX {boxIdx + 1}
                      </span>
                      <span className="text-xs text-gray-500 tabular-nums">
                        Vol: <strong className="text-gray-800">{weights.volumetricKg} kg</strong> · Chg:{" "}
                        <strong className="text-orange-700">{weights.chargeableKg} kg</strong>
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => toggleBoxDictation(box.id)}
                        disabled={!speechSupported || Boolean(startingBoxId)}
                        className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-xl text-xs font-semibold border transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                          isListeningHere
                            ? "bg-red-500 text-white border-red-500 animate-pulse"
                            : "bg-orange-50 text-orange-700 border-orange-200 hover:bg-orange-100"
                        }`}
                        title="Dictate items directly into this box"
                      >
                        {isListeningHere ? (
                          <>
                            <MicOff className="w-3.5 h-3.5" />
                            <span>Stop Dictating</span>
                          </>
                        ) : isStartingHere ? (
                          <>
                            <Mic className="w-3.5 h-3.5 animate-pulse" />
                            <span>Starting…</span>
                          </>
                        ) : (
                          <>
                            <Mic className="w-3.5 h-3.5" />
                            <span>Dictate Items</span>
                          </>
                        )}
                      </button>

                      {form.boxes.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveBox(box.id)}
                          className="inline-flex items-center gap-1 h-8 px-2.5 rounded-xl text-xs font-semibold text-red-600 hover:bg-red-50 border border-transparent hover:border-red-200 transition-colors cursor-pointer"
                          title={`Remove BOX ${boxIdx + 1}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">Remove</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Per-box Live Voice Transcript Preview */}
                  {isListeningHere && (
                    <div className="rounded-2xl border border-orange-200 bg-orange-50/70 px-3.5 py-2.5 text-xs space-y-1">
                      <div className="flex items-center gap-1.5 font-bold text-orange-800">
                        <span className="w-2 h-2 rounded-full bg-red-500 animate-ping" />
                        <span>Listening for BOX {boxIdx + 1}… Speak items like &ldquo;snacks 5, sweet 2, ladies dress 1&rdquo;</span>
                      </div>
                      <p className="text-gray-700 italic min-h-[16px]">
                        {interimTranscript || "Waiting for speech…"}
                      </p>
                      {dictationFeedback && (
                        <p className="text-[11px] text-orange-800/95">
                          Heard ({dictationLang}):{" "}
                          <span className="font-semibold">
                            &ldquo;{dictationFeedback.heard}&rdquo;
                          </span>{" "}
                          <span className="text-orange-700 font-bold">
                            &rarr; {dictationFeedback.action}
                          </span>
                        </p>
                      )}
                      <p className="text-[11px] text-gray-500">
                        Tip: If your browser drops trailing digits, try number first (&ldquo;5 snacks&rdquo;) or switch accent between <strong>IN</strong> and <strong>US</strong>.
                      </p>
                    </div>
                  )}

                  {/* Per-box Dictation Error Banner */}
                  {boxDictationError && !isListeningHere && (
                    <div
                      role="alert"
                      className="rounded-2xl border border-red-200 bg-red-50/80 px-3.5 py-2.5 text-xs text-red-900 flex flex-wrap items-start justify-between gap-2.5"
                    >
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-bold text-red-800">
                              Dictation failed
                            </span>
                            <code className="px-1.5 py-0.5 rounded bg-red-100 text-red-800 font-mono text-[11px] font-semibold">
                              {boxDictationError.code}
                            </code>
                            {boxDictationError.permissionState &&
                              boxDictationError.permissionState !== "unknown" && (
                                <span className="px-1.5 py-0.5 rounded bg-white/80 border border-red-200 text-red-700 font-medium text-[11px]">
                                  mic permission: {boxDictationError.permissionState}
                                </span>
                              )}
                          </div>
                          <p className="text-red-800/90 leading-relaxed">
                            {boxDictationError.message}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleFocusBoxItems(box.id)}
                          className="h-7 px-2.5 rounded-lg bg-white border border-red-200 hover:border-orange-300 hover:bg-orange-50 text-gray-900 font-semibold text-[11px] transition-colors cursor-pointer"
                        >
                          Paste / Type items
                        </button>
                        <button
                          type="button"
                          onClick={handleFocusSmartPaste}
                          className="h-7 px-2 rounded-lg text-red-700 hover:bg-red-100/70 font-medium text-[11px] transition-colors cursor-pointer"
                        >
                          Smart Paste
                        </button>
                        <button
                          type="button"
                          onClick={() => setDictationError(null)}
                          aria-label="Dismiss dictation error"
                          className="h-7 w-7 inline-flex items-center justify-center rounded-lg text-red-500 hover:bg-red-100/80 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Weight & Dimensions Inputs */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-gray-600 mb-1">
                        Actual Wt (kg)
                      </label>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        value={box.actualWeightKg}
                        onChange={(e) =>
                          updateBoxField(box.id, "actualWeightKg", e.target.value)
                        }
                        className="h-9 rounded-xl text-sm tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-gray-600 mb-1">
                        L (cm)
                      </label>
                      <Input
                        type="number"
                        step="0.1"
                        min="0"
                        value={box.lengthCm}
                        onChange={(e) =>
                          updateBoxField(box.id, "lengthCm", e.target.value)
                        }
                        className="h-9 rounded-xl text-sm tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-gray-600 mb-1">
                        B (cm)
                      </label>
                      <Input
                        type="number"
                        step="0.1"
                        min="0"
                        value={box.breadthCm}
                        onChange={(e) =>
                          updateBoxField(box.id, "breadthCm", e.target.value)
                        }
                        className="h-9 rounded-xl text-sm tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-gray-600 mb-1">
                        H (cm)
                      </label>
                      <Input
                        type="number"
                        step="0.1"
                        min="0"
                        value={box.heightCm}
                        onChange={(e) =>
                          updateBoxField(box.id, "heightCm", e.target.value)
                        }
                        className="h-9 rounded-xl text-sm tabular-nums"
                      />
                    </div>
                  </div>

                  {/* Structured Item | Qty Table */}
                  <div className="space-y-2">
                    <div className="grid grid-cols-[1fr_92px_34px] gap-2 px-1 text-[11px] font-bold uppercase tracking-wider text-gray-400">
                      <span>Item</span>
                      <span>Qty</span>
                      <span />
                    </div>

                    {box.items.map((row, rIdx) => (
                      <div
                        key={row.id}
                        className="grid grid-cols-[1fr_92px_34px] gap-2 items-center"
                      >
                        <Input
                          ref={(el) => {
                            const key = `${box.id}:${row.id}`;
                            if (el) {
                              itemInputRefs.current[key] = el;
                            } else {
                              delete itemInputRefs.current[key];
                            }
                          }}
                          value={row.item}
                          onChange={(e) =>
                            handleUpdateItemRow(
                              box.id,
                              row.id,
                              "item",
                              e.target.value
                            )
                          }
                          aria-label={`Box ${boxIdx + 1} Item ${rIdx + 1}`}
                          className="h-9 rounded-xl text-sm"
                        />
                        <Input
                          value={row.qty}
                          onChange={(e) =>
                            handleUpdateItemRow(
                              box.id,
                              row.id,
                              "qty",
                              e.target.value
                            )
                          }
                          aria-label={`Box ${boxIdx + 1} Qty ${rIdx + 1}`}
                          className="h-9 rounded-xl text-sm text-right tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() => handleDeleteItemRow(box.id, row.id)}
                          className="h-9 w-8 flex items-center justify-center rounded-xl text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                          aria-label="Delete item row"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}

                    <button
                      type="button"
                      onClick={() => handleAddItemRow(box.id)}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-orange-600 hover:text-orange-700 px-2 py-1 rounded-lg hover:bg-orange-50 transition-colors cursor-pointer mt-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Item Row
                    </button>
                  </div>

                  {/* Persistent Per-Box Dictation Approval Log (outside the orange bar) */}
                  {(dictationLogs[box.id] || []).length > 0 && (() => {
                    const entries = dictationLogs[box.id] || [];
                    const pendingCount = entries.filter(
                      (e) => e.status === "pending"
                    ).length;

                    return (
                      <div className="rounded-2xl border border-gray-200 bg-gray-50/70 p-3.5 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-gray-200/80">
                          <div className="flex items-center gap-2">
                            <History className="w-3.5 h-3.5 text-orange-600 shrink-0" />
                            <span className="text-xs font-bold text-gray-800">
                              Dictation Log / Pending Approval
                            </span>
                            {pendingCount > 0 ? (
                              <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-semibold">
                                {pendingCount} pending
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-semibold">
                                Reviewed
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            {pendingCount > 0 && (
                              <button
                                type="button"
                                onClick={() => handleApproveAllLogs(box.id)}
                                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold transition-colors cursor-pointer"
                              >
                                <CheckCircle2 className="w-3 h-3" />
                                <span>Approve All</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleClearBoxLog(box.id)}
                              className="h-7 px-2.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-100 text-gray-600 text-[11px] font-semibold transition-colors cursor-pointer"
                            >
                              Clear Log
                            </button>
                          </div>
                        </div>

                        <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
                          {entries.map((entry) => (
                            <div
                              key={entry.id}
                              className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                                entry.status === "reverted"
                                  ? "border-gray-200 bg-gray-100/70 text-gray-500"
                                  : entry.status === "approved"
                                  ? "border-emerald-200 bg-emerald-50/50 text-gray-800"
                                  : "border-amber-200 bg-white text-gray-800"
                              }`}
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-bold text-gray-900">
                                    {entry.normalizedItem}
                                  </span>
                                  <span className="px-1.5 py-0.5 rounded bg-orange-100 text-orange-800 font-bold text-[11px] tabular-nums">
                                    {entry.deltaDisplay}
                                  </span>
                                  <span className="text-[11px] text-gray-500 tabular-nums">
                                    → Total:{" "}
                                    <strong className="text-gray-800">
                                      {entry.resultingTotal}
                                    </strong>
                                  </span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide ${
                                      entry.status === "approved"
                                        ? "bg-emerald-100 text-emerald-700"
                                        : entry.status === "reverted"
                                        ? "bg-gray-200 text-gray-600"
                                        : "bg-amber-100 text-amber-800"
                                    }`}
                                  >
                                    {entry.status === "pending"
                                      ? "Pending"
                                      : entry.status === "approved"
                                      ? "Approved"
                                      : "Reverted"}
                                  </span>
                                </div>
                                <p className="text-[11px] text-gray-500 truncate">
                                  Heard: &ldquo;{entry.rawPhrase}&rdquo;
                                </p>
                              </div>

                              <div className="flex items-center gap-1 shrink-0">
                                {entry.status === "pending" && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleApproveLogEntry(box.id, entry.id)
                                    }
                                    className="inline-flex items-center gap-1 h-7 px-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 text-[11px] font-semibold transition-colors cursor-pointer"
                                    title="Approve addition"
                                  >
                                    <Check className="w-3 h-3" />
                                    <span>Approve</span>
                                  </button>
                                )}
                                {entry.status !== "reverted" && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleRevertLogEntry(box.id, entry.id)
                                    }
                                    className="inline-flex items-center gap-1 h-7 px-2 rounded-lg bg-white hover:bg-red-50 border border-gray-200 hover:border-red-200 text-gray-700 hover:text-red-700 text-[11px] font-semibold transition-colors cursor-pointer"
                                    title={`Revert ${entry.deltaDisplay}`}
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    <span>Undo</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              );
            })}
          </div>

          {/* 5. Live Summary Strip */}
          <div className="bg-white rounded-3xl p-5 border border-orange-200/80 shadow-xs">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-orange-700 mb-3">
              <Scale className="w-4 h-4" />
              <span>Totals Summary</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="rounded-2xl bg-orange-50/60 border border-orange-100 p-3">
                <div className="text-[11px] font-semibold text-gray-500">
                  Total Boxes
                </div>
                <div className="text-lg font-extrabold text-gray-900 tabular-nums mt-0.5">
                  {totals.boxesDisplay}
                </div>
              </div>
              <div className="rounded-2xl bg-orange-50/60 border border-orange-100 p-3">
                <div className="text-[11px] font-semibold text-gray-500">
                  Total Net Wt
                </div>
                <div className="text-lg font-extrabold text-gray-900 tabular-nums mt-0.5">
                  {totals.totalNetKg} kg
                </div>
              </div>
              <div className="rounded-2xl bg-orange-50/60 border border-orange-100 p-3">
                <div className="text-[11px] font-semibold text-gray-500">
                  Total Volumetric
                </div>
                <div className="text-lg font-extrabold text-gray-900 tabular-nums mt-0.5">
                  {totals.totalVolumetricKg} kg
                </div>
              </div>
              <div className="rounded-2xl bg-orange-500/10 border border-orange-200 p-3">
                <div className="text-[11px] font-semibold text-orange-800">
                  Total Chargeable
                </div>
                <div className="text-lg font-extrabold text-orange-700 tabular-nums mt-0.5">
                  {totals.totalChargeableKg} kg
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: Live Single-Page A4 Preview */}
        <div className="xl:col-span-6 xl:sticky xl:top-4 space-y-3">
          <div className="bg-white rounded-3xl p-4 sm:p-5 border border-gray-100 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>
                    Fits 1 Page · {effectiveTier}
                    {fitPercent < 100 ? ` (${fitPercent}%)` : ""}
                  </span>
                </span>
                <span className="text-[11px] text-gray-400 font-mono truncate max-w-[230px]">
                  {suggestedFilename}
                </span>
              </div>

              <Button
                type="button"
                size="sm"
                onClick={handleDownloadPdf}
                className="h-9 px-3.5 bg-orange-500 hover:bg-orange-600 text-white rounded-xl text-xs font-semibold"
              >
                <Download className="w-3.5 h-3.5 mr-1.5" />
                Export PDF
              </Button>
            </div>

            {/* Scoped A4 Sheet Styles */}
            <style>{previewCss}</style>

            <div
              ref={previewViewportRef}
              className="w-full overflow-hidden rounded-2xl border border-orange-200/70 bg-gray-100/70 p-2 sm:p-3 flex justify-center"
            >
              <div
                style={{
                  width: `${Math.round(A4_WIDTH_PX * previewViewportScale)}px`,
                  height: `${scaledPreviewHeight}px`,
                }}
                className="relative overflow-hidden bg-white shadow-md rounded-lg border border-gray-200 shrink-0"
              >
                <div
                  style={{
                    width: `${A4_WIDTH_PX}px`,
                    height: `${A4_HEIGHT_PX}px`,
                    transform: `scale(${previewViewportScale})`,
                    transformOrigin: "top left",
                  }}
                  className="relative overflow-hidden bg-white"
                >
                  <div className="matter-watermark-layer" aria-hidden="true">
                    <img
                      src="/logo.png"
                      alt=""
                      className="matter-watermark-img"
                    />
                  </div>
                  <div
                    ref={sheetMeasureRef}
                    style={{
                      width: `${100 / effectiveScale}%`,
                      transform: `scale(${effectiveScale})`,
                      transformOrigin: "top left",
                    }}
                    className="relative z-[2]"
                    dangerouslySetInnerHTML={{ __html: previewHtml }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
