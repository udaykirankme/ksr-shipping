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
  CheckCircle2,
  ClipboardPaste,
  Download,
  Mic,
  MicOff,
  Package,
  Plus,
  RotateCcw,
  Scale,
  ScrollText,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  A4_HEIGHT_PX,
  A4_WIDTH_PX,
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
  parseDictatedItems,
  parseMatterSmartPaste,
  resolveInitialMatterFitTier,
  sanitizeKycReferenceNote,
} from "@/lib/matter-pdf";

interface BrowserSpeechRecognitionResult {
  isFinal: boolean;
  0?: { transcript: string };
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
  lang: string;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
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

const SAMPLE_SMART_PASTE = `PACKAGE TO USA BY UPS EXPRESS SAVER
Place: Hyderabad
Date: 19.12.2026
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

export function DocumentsClient() {
  const [form, setForm] = useState<MatterDocumentState>(() =>
    createDefaultMatterState()
  );
  const [smartPasteText, setSmartPasteText] = useState("");
  const [smartPasteOpen, setSmartPasteOpen] = useState(false);

  // Per-box Web Speech API dictation state
  const browserSpeechAvailable = useSyncExternalStore(
    () => () => {},
    () => Boolean(getSpeechRecognitionCtor()),
    () => true
  );
  const [speechUnavailableOverride, setSpeechUnavailableOverride] = useState(false);
  const speechSupported = browserSpeechAvailable && !speechUnavailableOverride;
  const [listeningBoxId, setListeningBoxId] = useState<string | null>(null);
  const [interimTranscript, setInterimTranscript] = useState("");
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const activeListeningBoxRef = useRef<string | null>(null);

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
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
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

  const appendItemsToBox = useCallback(
    (boxId: string, newRows: Array<{ item: string; qty: string }>) => {
      if (newRows.length === 0) return;
      setForm((prev) => ({
        ...prev,
        boxes: prev.boxes.map((b) => {
          if (b.id !== boxId) return b;
          const nonEmptyExisting = b.items.filter(
            (r) => r.item.trim() !== "" || r.qty.trim() !== ""
          );
          return {
            ...b,
            items: [
              ...nonEmptyExisting,
              ...newRows.map((nr) => createEmptyMatterItem(nr.item, nr.qty)),
            ],
          };
        }),
      }));
    },
    []
  );

  const stopDictation = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    activeListeningBoxRef.current = null;
    setListeningBoxId(null);
    setInterimTranscript("");
    if (rec) {
      try {
        rec.stop();
      } catch {
        // Ignore stop errors
      }
    }
  }, []);

  const toggleBoxDictation = useCallback(
    (boxId: string) => {
      if (listeningBoxId === boxId) {
        stopDictation();
        return;
      }

      if (recognitionRef.current) {
        stopDictation();
      }

      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor) {
        setSpeechUnavailableOverride(true);
        toast.error(
          "Voice dictation is not supported in this browser. Try Chrome or Edge."
        );
        return;
      }

      try {
        const recognition = new Ctor();
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = "en-IN";
        activeListeningBoxRef.current = boxId;
        recognitionRef.current = recognition;
        setListeningBoxId(boxId);
        setInterimTranscript("");

        recognition.onresult = (event) => {
          if (activeListeningBoxRef.current !== boxId) return;
          let interimBuf = "";
          let finalBuf = "";

          for (let i = event.resultIndex; i < event.results.length; i++) {
            const res = event.results[i];
            const text = res?.[0]?.transcript || "";
            if (!text) continue;
            if (res.isFinal) {
              finalBuf += ` ${text}`;
            } else {
              interimBuf += ` ${text}`;
            }
          }

          setInterimTranscript(interimBuf.trim());

          if (finalBuf.trim()) {
            const parsed = parseDictatedItems(finalBuf);
            if (parsed.length > 0) {
              appendItemsToBox(boxId, parsed);
            }
          }
        };

        recognition.onerror = (event) => {
          if (event.error === "not-allowed" || event.error === "service-not-allowed") {
            toast.error("Microphone permission was denied for voice dictation.");
          } else if (event.error !== "aborted" && event.error !== "no-speech") {
            toast.error(`Dictation error: ${event.error}`);
          }
          if (activeListeningBoxRef.current === boxId) {
            setListeningBoxId(null);
            setInterimTranscript("");
            activeListeningBoxRef.current = null;
            recognitionRef.current = null;
          }
        };

        recognition.onend = () => {
          if (activeListeningBoxRef.current === boxId) {
            setListeningBoxId(null);
            setInterimTranscript("");
            activeListeningBoxRef.current = null;
            recognitionRef.current = null;
          }
        };

        recognition.start();
      } catch {
        toast.error("Could not start microphone dictation.");
        stopDictation();
      }
    },
    [appendItemsToBox, listeningBoxId, stopDictation]
  );

  const handleSmartPasteApply = () => {
    if (!smartPasteText.trim()) {
      toast.error("Paste WhatsApp or .docx matter text first.");
      return;
    }
    stopDictation();
    const parsed = parseMatterSmartPaste(smartPasteText, form);
    setForm(parsed);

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
    if (listeningBoxId === boxId) {
      stopDictation();
    }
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

  const handleReset = () => {
    stopDictation();
    setSmartPasteText("");
    setEscalatedTier(null);
    setForm(createDefaultMatterState());
    toast.success("Matter form reset.");
  };

  const handleDownloadPdf = () => {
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
                  value={form.destinationCountry}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      destinationCountry: e.target.value,
                    }))
                  }
                  className="h-10 rounded-xl"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                  Service
                </label>
                <Input
                  value={form.service}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, service: e.target.value }))
                  }
                  className="h-10 rounded-xl"
                />
              </div>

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

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-gray-400 mr-1">
                Quick service:
              </span>
              {SERVICE_QUICK_PICKS.map((svc) => (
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

            {!speechSupported && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-2.5 text-xs text-amber-800">
                Browser voice dictation (Web Speech API) is unavailable here. Use Chrome or Edge for mic dictation, or enter/paste items manually.
              </div>
            )}

            {form.boxes.map((box, boxIdx) => {
              const weights = calcBoxWeights(box);
              const isListeningHere = listeningBoxId === box.id;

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
                        disabled={!speechSupported}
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
                        <span>Listening for BOX {boxIdx + 1}… Speak items like &ldquo;snack 1, sweet 2, ladies dress 1&rdquo;</span>
                      </div>
                      <p className="text-gray-700 italic min-h-[16px]">
                        {interimTranscript || "Waiting for speech…"}
                      </p>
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
                  className="overflow-hidden bg-white"
                >
                  <div
                    ref={sheetMeasureRef}
                    style={{
                      width: `${100 / effectiveScale}%`,
                      transform: `scale(${effectiveScale})`,
                      transformOrigin: "top left",
                    }}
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
