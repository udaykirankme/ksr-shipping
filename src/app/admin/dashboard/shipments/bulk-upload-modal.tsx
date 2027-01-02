"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as XLSX from "xlsx";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Trash2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ServicesApi, ServiceThroughApi, ServiceItem } from "@/lib/services-api";
import { shipmentService } from "@/lib/shipment-service";
import { getTrackingMode } from "@/lib/courier/registry";
import { formatDateToYYYYMMDD } from "@/lib/format";
import { BUSINESS_TIMEZONE } from "@/lib/datetime";
import {
  BULK_SHIPMENT_COLUMNS,
  BulkShipmentInputRow,
  BulkUploadResult,
  MAX_BULK_SHIPMENT_ROWS,
  NormalizedBulkShipmentData,
  mapSpreadsheetHeaderToField,
  validateAndNormalizeBulkRow,
} from "@/lib/bulk-shipments";

interface BulkUploadModalProps {
  open: boolean;
  onClose: () => void;
  onImported: () => void | Promise<void>;
}

interface PreviewRowItem {
  rowIndex: number;
  raw: BulkShipmentInputRow;
  valid: boolean;
  errors: string[];
  normalized?: NormalizedBulkShipmentData;
  isSampleRow: boolean;
}

const SAMPLE_OFFICIAL_ID = "REPLACE-SAMPLE-AWB-001";
const CLIENT_UPLOAD_CHUNK_SIZE = 50;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function normalizeSpreadsheetDateCell(
  val: unknown,
  includeTimeFallback = false
): { dateStr: string; timeStr?: string } {
  if (val === undefined || val === null || val === "") {
    return { dateStr: "" };
  }

  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const dateStr = `${val.getFullYear()}-${pad2(val.getMonth() + 1)}-${pad2(val.getDate())}`;
    if (includeTimeFallback && (val.getHours() !== 0 || val.getMinutes() !== 0)) {
      return { dateStr, timeStr: `${pad2(val.getHours())}:${pad2(val.getMinutes())}` };
    }
    return { dateStr };
  }

  if (typeof val === "number" && Number.isFinite(val)) {
    const utcMs = Math.round((val - 25569) * 86400 * 1000);
    const d = new Date(utcMs);
    if (!Number.isNaN(d.getTime())) {
      const dateStr = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
      if (includeTimeFallback && (d.getUTCHours() !== 0 || d.getUTCMinutes() !== 0)) {
        return { dateStr, timeStr: `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}` };
      }
      return { dateStr };
    }
  }

  const raw = String(val).trim();
  if (!raw) return { dateStr: "" };

  // Support DD/MM/YYYY or DD-MM-YYYY entered manually in Excel
  const dmyMatch = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { dateStr: `${year}-${pad2(month)}-${pad2(day)}` };
    }
  }

  return { dateStr: raw };
}

function normalizeSpreadsheetTimeCell(val: unknown): string {
  if (val === undefined || val === null || val === "") return "";
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return `${pad2(val.getHours())}:${pad2(val.getMinutes())}`;
  }
  if (typeof val === "number" && Number.isFinite(val)) {
    const totalMinutes = Math.round((val % 1) * 24 * 60);
    const hrs = Math.floor(totalMinutes / 60) % 24;
    const mins = totalMinutes % 60;
    return `${pad2(hrs)}:${pad2(mins)}`;
  }
  return String(val).trim();
}

function getTodayAndEddStrings(): { todayIst: string; eddIst: string } {
  const now = new Date();
  const todayIst = formatDateToYYYYMMDD(now);
  const future = new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000);
  const eddIst = new Intl.DateTimeFormat("en-CA", {
    timeZone: BUSINESS_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(future);
  return { todayIst, eddIst };
}

export function BulkUploadModal({ open, onClose, onImported }: BulkUploadModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [services, setServices] = useState<ServiceItem[]>([]);
  const [serviceThroughList, setServiceThroughList] = useState<ServiceItem[]>([]);
  const [loadingRefs, setLoadingRefs] = useState(false);

  const [fileName, setFileName] = useState("");
  const [parseError, setParseError] = useState("");
  const [rawRows, setRawRows] = useState<Array<{ rowIndex: number; raw: BulkShipmentInputRow }>>([]);
  const [isDragging, setIsDragging] = useState(false);

  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [uploadResult, setUploadResult] = useState<BulkUploadResult | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoadingRefs(true);
    Promise.all([
      ServicesApi.getServices().catch(() => [] as ServiceItem[]),
      ServiceThroughApi.getItems().catch(() => [] as ServiceItem[]),
    ])
      .then(([svcRows, vendorRows]) => {
        if (!active) return;
        setServices((svcRows || []).filter((s) => s.is_enabled));
        setServiceThroughList((vendorRows || []).filter((v) => v.is_enabled));
      })
      .finally(() => {
        if (active) setLoadingRefs(false);
      });

    return () => {
      active = false;
    };
  }, [open]);

  const previewRows = useMemo<PreviewRowItem[]>(() => {
    if (rawRows.length === 0) return [];
    const seenOfficialIds = new Set<string>();
    return rawRows.map(({ rowIndex, raw }) => {
      const validation = validateAndNormalizeBulkRow(raw as unknown as Record<string, unknown>, {
        enabledServices: services.map((s) => ({ slug: s.slug, name: s.name })),
        seenOfficialIds,
      });
      const idUpper = String(raw.official_tracking_id || "").trim().toUpperCase();
      const senderUpper = String(raw.sender_name || "").trim().toUpperCase();
      const isSampleRow =
        idUpper === SAMPLE_OFFICIAL_ID || senderUpper.includes("SAMPLE SENDER");

      return {
        rowIndex,
        raw,
        valid: validation.valid,
        errors: validation.errors,
        normalized: validation.normalized,
        isSampleRow,
      };
    });
  }, [rawRows, services]);

  const validPreviewRows = useMemo(
    () => previewRows.filter((r) => r.valid),
    [previewRows]
  );
  const invalidPreviewRows = useMemo(
    () => previewRows.filter((r) => !r.valid),
    [previewRows]
  );
  const hasSampleRows = useMemo(
    () => previewRows.some((r) => r.isSampleRow),
    [previewRows]
  );

  const resetAll = () => {
    setFileName("");
    setParseError("");
    setRawRows([]);
    setImportProgress("");
    setSubmitError("");
    setUploadResult(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleClose = () => {
    if (importing) return;
    resetAll();
    onClose();
  };

  const handleDownloadTemplate = () => {
    const { todayIst, eddIst } = getTodayAndEddStrings();
    const defaultServiceSlug = services[0]?.slug || "delhivery-b2c";
    const defaultVendor = serviceThroughList[0]?.slug || "ksr-own";

    const sampleRowValues: Record<string, string | number> = {
      official_tracking_id: SAMPLE_OFFICIAL_ID,
      booked_date: todayIst,
      booked_time: "14:30",
      estimated_delivery: eddIst,
      shipment_type: "Domestic",
      service: defaultServiceSlug,
      service_through: defaultVendor,
      medium: "Surface",
      sender_name: "SAMPLE SENDER (DELETE OR REPLACE ROW)",
      sender_phone: "9876543210",
      sender_city: "Hyderabad",
      receiver_name: "SAMPLE RECEIVER",
      receiver_phone: "9123456789",
      receiver_city: "Bengaluru",
      receiver_pincode: "560001",
      weight: 2.5,
      num_packages: 1,
      paid_amount: 180,
      received_amount: 320,
      miscellaneous_charges: 0,
      sender_email: "",
      sender_address: "Prakash Nagar, Begumpet",
      sender_state: "Telangana",
      sender_pincode: "500016",
      sender_country: "India",
      receiver_email: "",
      receiver_address: "Indiranagar",
      receiver_state: "Karnataka",
      receiver_country: "India",
      origin: "Hyderabad",
      destination: "Bengaluru",
      description: "Documents / Parcels",
      internal_notes: "SAMPLE ROW — Replace values or delete this row before uploading",
    };

    const headers = BULK_SHIPMENT_COLUMNS.map((c) => c.header);
    const sampleDataRow = BULK_SHIPMENT_COLUMNS.map((c) => sampleRowValues[c.key] ?? "");

    const shipmentsSheet = XLSX.utils.aoa_to_sheet([headers, sampleDataRow]);
    shipmentsSheet["!cols"] = BULK_SHIPMENT_COLUMNS.map((c) => ({
      wch: Math.max(18, Math.min(36, c.header.length + 4)),
    }));

    const referenceRows: Array<Array<string>> = [
      ["CATEGORY", "ALLOWED / ENABLED VALUE", "DISPLAY NAME / NOTES"],
      ["Shipment Type", "Domestic", "Allowed value"],
      ["Shipment Type", "International", "Allowed value"],
      ["Medium", "Surface", "Allowed value"],
      ["Medium", "Air", "Allowed value"],
      ["Dates", "YYYY-MM-DD", "Booked Date & Estimated Delivery format (e.g. 2026-12-29)"],
      ["DPD Pincode Rule", "receiver_pincode required", "Mandatory when service is dpd"],
      ["", "", ""],
      ["ENABLED SERVICE SLUGS", "SERVICE SLUG (USE IN 'Service*' COLUMN)", "NAME / TRACKING MODE"],
      ...services.map((svc) => [
        "Service",
        svc.slug,
        `${svc.name} (${getTrackingMode(svc.slug)})`,
      ]),
      ["", "", ""],
      ["SERVICE THROUGH", "VENDOR VALUE (USE IN 'Service Through*' COLUMN)", "DISPLAY NAME"],
      ...serviceThroughList.map((v) => ["Service Through", v.slug, v.name]),
    ];

    const referenceSheet = XLSX.utils.aoa_to_sheet(referenceRows);
    referenceSheet["!cols"] = [{ wch: 24 }, { wch: 38 }, { wch: 44 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, shipmentsSheet, "Shipments");
    XLSX.utils.book_append_sheet(wb, referenceSheet, "Reference");
    XLSX.writeFile(wb, `KSR-Bulk-Shipments-Template-${todayIst}.xlsx`);
  };

  const handleParseFile = async (file: File) => {
    setParseError("");
    setSubmitError("");
    setUploadResult(null);
    setRawRows([]);
    setFileName(file.name);

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: "array", cellDates: true });
      const preferredSheetName =
        workbook.SheetNames.find((name) => name.toLowerCase() === "shipments") ||
        workbook.SheetNames.find((name) => name.toLowerCase() !== "reference") ||
        workbook.SheetNames[0];

      if (!preferredSheetName) {
        setParseError("No readable worksheet found in the uploaded file.");
        return;
      }

      const sheet = workbook.Sheets[preferredSheetName];
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        defval: "",
        blankrows: false,
      });

      if (!matrix || matrix.length < 2) {
        setParseError("The worksheet is empty or contains only a header row.");
        return;
      }

      const headerRow = (matrix[0] || []).map((cell) => String(cell ?? ""));
      const colFields = headerRow.map((h) => mapSpreadsheetHeaderToField(h));

      if (!colFields.some(Boolean)) {
        setParseError(
          "Could not match column headers. Please use the downloadable Excel template headers."
        );
        return;
      }

      const extracted: Array<{ rowIndex: number; raw: BulkShipmentInputRow }> = [];

      for (let r = 1; r < matrix.length; r++) {
        const cells = matrix[r] || [];
        const record: Record<string, unknown> = {};
        let hasAnyValue = false;

        for (let c = 0; c < colFields.length; c++) {
          const fieldKey = colFields[c];
          if (!fieldKey) continue;
          const cellVal = cells[c];
          if (cellVal !== undefined && cellVal !== null && String(cellVal).trim() !== "") {
            hasAnyValue = true;
          }

          if (fieldKey === "booked_date") {
            const { dateStr, timeStr } = normalizeSpreadsheetDateCell(cellVal, true);
            record.booked_date = dateStr;
            if (timeStr && !record.booked_time) {
              record.booked_time = timeStr;
            }
          } else if (fieldKey === "estimated_delivery") {
            const { dateStr } = normalizeSpreadsheetDateCell(cellVal, false);
            record.estimated_delivery = dateStr;
          } else if (fieldKey === "booked_time") {
            const parsedTime = normalizeSpreadsheetTimeCell(cellVal);
            if (parsedTime) record.booked_time = parsedTime;
          } else {
            record[fieldKey] =
              cellVal === undefined || cellVal === null ? "" : String(cellVal).trim();
          }
        }

        if (!hasAnyValue) continue;
        extracted.push({
          rowIndex: r + 1,
          raw: {
            ...(record as unknown as BulkShipmentInputRow),
            rowIndex: r + 1,
          },
        });
      }

      if (extracted.length === 0) {
        setParseError("No data rows found below the header row.");
        return;
      }

      if (extracted.length > MAX_BULK_SHIPMENT_ROWS) {
        setParseError(
          `Uploaded file has ${extracted.length} rows, exceeding the maximum of ${MAX_BULK_SHIPMENT_ROWS} rows per batch.`
        );
        return;
      }

      setRawRows(extracted);
    } catch (err: unknown) {
      setParseError(
        err instanceof Error ? err.message : "Failed to parse the uploaded spreadsheet."
      );
    }
  };

  const handleRemovePreviewRow = (rowIndex: number) => {
    setRawRows((prev) => prev.filter((item) => item.rowIndex !== rowIndex));
  };

  const handleImportValidRows = async () => {
    if (importing || validPreviewRows.length === 0) return;
    setImporting(true);
    setImportProgress("");
    setSubmitError("");

    const payloadRows = validPreviewRows.map((item) => ({
      ...item.raw,
      rowIndex: item.rowIndex,
    }));

    const aggregated: BulkUploadResult = {
      total: payloadRows.length,
      createdCount: 0,
      failedCount: 0,
      created: [],
      errors: [],
    };

    try {
      const totalChunks = Math.ceil(payloadRows.length / CLIENT_UPLOAD_CHUNK_SIZE);

      for (let i = 0; i < payloadRows.length; i += CLIENT_UPLOAD_CHUNK_SIZE) {
        const chunkIndex = Math.floor(i / CLIENT_UPLOAD_CHUNK_SIZE) + 1;
        const chunk = payloadRows.slice(i, i + CLIENT_UPLOAD_CHUNK_SIZE);
        setImportProgress(
          totalChunks > 1
            ? `Batch ${chunkIndex}/${totalChunks} (${Math.min(i + chunk.length, payloadRows.length)}/${payloadRows.length})`
            : `${payloadRows.length}`
        );

        const chunkResult = await shipmentService.bulkCreateShipments(chunk);
        aggregated.createdCount += chunkResult.createdCount;
        aggregated.failedCount += chunkResult.failedCount;
        aggregated.created.push(...chunkResult.created);
        aggregated.errors.push(...chunkResult.errors);
      }

      setUploadResult(aggregated);

      if (aggregated.createdCount > 0) {
        toast.success(
          `Imported ${aggregated.createdCount} shipment${aggregated.createdCount === 1 ? "" : "s"} cleanly.`
        );
        try {
          sessionStorage.setItem("ksr_shipments_need_refresh", "true");
          window.dispatchEvent(new CustomEvent("ksr-shipment-updated"));
        } catch {
          // Ignore storage errors
        }
        await onImported();
      } else {
        toast.error("No shipments were created. Review the row errors below.");
      }
    } catch (err: unknown) {
      if (aggregated.createdCount > 0) {
        setUploadResult(aggregated);
        try {
          sessionStorage.setItem("ksr_shipments_need_refresh", "true");
          window.dispatchEvent(new CustomEvent("ksr-shipment-updated"));
        } catch {
          // Ignore storage errors
        }
        await onImported();
      }
      setSubmitError(
        err instanceof Error ? err.message : "Bulk import request failed."
      );
    } finally {
      setImporting(false);
      setImportProgress("");
    }
  };

  const handleDownloadResults = () => {
    if (!uploadResult) return;
    const wb = XLSX.utils.book_new();

    const createdSheetRows = uploadResult.created.map((item) => ({
      "Excel Row": item.rowIndex,
      "KSR Tracking ID": item.tracking_id,
      "Official Tracking Number": item.official_tracking_id,
      Service: item.service,
      Warning: item.tracking_warning || "",
    }));
    const createdWs = XLSX.utils.json_to_sheet(
      createdSheetRows.length > 0
        ? createdSheetRows
        : [{ "Excel Row": "", "KSR Tracking ID": "", "Official Tracking Number": "", Service: "", Warning: "No rows created" }]
    );
    createdWs["!cols"] = [{ wch: 12 }, { wch: 20 }, { wch: 26 }, { wch: 18 }, { wch: 40 }];
    XLSX.utils.book_append_sheet(wb, createdWs, "Created Shipments");

    if (uploadResult.errors.length > 0) {
      const errorSheetRows = uploadResult.errors.map((errItem) => ({
        "Excel Row": errItem.rowIndex,
        "Official Tracking Number": errItem.official_tracking_id || "",
        Error: errItem.error,
      }));
      const errWs = XLSX.utils.json_to_sheet(errorSheetRows);
      errWs["!cols"] = [{ wch: 12 }, { wch: 26 }, { wch: 52 }];
      XLSX.utils.book_append_sheet(wb, errWs, "Errors");
    }

    const todayStr = formatDateToYYYYMMDD(new Date());
    XLSX.writeFile(wb, `KSR-Bulk-Import-Results-${todayStr}.xlsx`);
  };

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center p-4 sm:p-6 bg-black/50 backdrop-blur-xs animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-upload-modal-title"
    >
      <div className="bg-white rounded-3xl shadow-2xl border border-orange-100 w-full max-w-5xl max-h-[88vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 sm:px-6 py-4 bg-gradient-to-r from-orange-50/90 via-amber-50/50 to-white border-b border-orange-100 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-orange-500 text-white flex items-center justify-center shrink-0 shadow-xs">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="bulk-upload-modal-title"
                className="text-base sm:text-lg font-bold text-gray-900 truncate"
              >
                Bulk Upload Shipments (Excel)
              </h2>
              <p className="text-xs text-gray-500 truncate">
                Upload .xlsx, .xls, or .csv (max {MAX_BULK_SHIPMENT_ROWS} rows) to auto-generate KSR tracking IDs
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
            disabled={importing}
            className="p-2 rounded-xl text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors cursor-pointer disabled:opacity-50"
            aria-label="Close bulk upload modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
          {/* Step 1: Template Download & Reference */}
          <div className="rounded-2xl border border-orange-100 bg-orange-50/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-gray-900">
                1. Download Template &amp; Prepare Rows
              </p>
              <p className="text-xs text-gray-600">
                Includes required/optional headers, 1 sample row (replace or delete before uploading), and a{" "}
                <strong>Reference</strong> sheet listing all enabled courier slugs ({loadingRefs ? "loading..." : `${services.length} active`}).
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={handleDownloadTemplate}
              disabled={loadingRefs}
              className="shrink-0 bg-white border-orange-200 text-orange-700 hover:bg-orange-50 gap-2 h-10 rounded-xl"
            >
              <Download className="w-4 h-4" />
              Download Excel Template (.xlsx)
            </Button>
          </div>

          {/* Step 2: Upload / Dropzone */}
          {!uploadResult && (
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleParseFile(f);
                }}
              />
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) handleParseFile(f);
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`rounded-2xl border-2 border-dashed p-6 sm:p-8 text-center cursor-pointer transition-all ${
                  isDragging
                    ? "border-orange-500 bg-orange-50/70"
                    : "border-gray-200 hover:border-orange-300 hover:bg-orange-50/20 bg-gray-50/50"
                }`}
              >
                <Upload className="w-8 h-8 mx-auto text-orange-500 mb-2" />
                <p className="text-sm font-semibold text-gray-900">
                  {fileName ? `Selected: ${fileName}` : "Drop Excel / CSV file here, or click to browse"}
                </p>
                <p className="text-xs text-gray-500 mt-1">
                  Supported formats: .xlsx, .xls, .csv · Direct Delhivery &amp; Shadowfax rows never consume TrackingMore credits
                </p>
              </div>
            </div>
          )}

          {parseError && (
            <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-start gap-2.5">
              <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{parseError}</span>
            </div>
          )}

          {submitError && (
            <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-start gap-2.5">
              <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{submitError}</span>
            </div>
          )}

          {/* Step 3: Validation Preview Table */}
          {!uploadResult && previewRows.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="px-2.5 py-1 rounded-full font-semibold bg-gray-100 text-gray-700">
                    Total: {previewRows.length}
                  </span>
                  <span className="px-2.5 py-1 rounded-full font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Ready: {validPreviewRows.length}
                  </span>
                  {invalidPreviewRows.length > 0 && (
                    <span className="px-2.5 py-1 rounded-full font-semibold bg-red-50 text-red-700 border border-red-200">
                      Errors: {invalidPreviewRows.length}
                    </span>
                  )}
                </div>

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={resetAll}
                  className="text-xs text-gray-500 hover:text-gray-800"
                >
                  Clear File
                </Button>
              </div>

              {hasSampleRows && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>
                      A template sample row was detected. Remove it if you did not mean to import it.
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setRawRows((prev) =>
                        prev.filter((r) => {
                          const idUp = String(r.raw.official_tracking_id || "").trim().toUpperCase();
                          const sUp = String(r.raw.sender_name || "").trim().toUpperCase();
                          return idUp !== SAMPLE_OFFICIAL_ID && !sUp.includes("SAMPLE SENDER");
                        })
                      )
                    }
                    className="font-semibold text-amber-800 hover:underline shrink-0 cursor-pointer"
                  >
                    Remove Sample Row
                  </button>
                </div>
              )}

              <div className="border border-gray-200 rounded-2xl overflow-hidden">
                <div className="max-h-72 overflow-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-gray-50 text-gray-600 font-semibold border-b border-gray-200 sticky top-0 z-10">
                      <tr>
                        <th className="px-3 py-2.5">Row</th>
                        <th className="px-3 py-2.5">Official AWB</th>
                        <th className="px-3 py-2.5">Service</th>
                        <th className="px-3 py-2.5">Sender → Receiver</th>
                        <th className="px-3 py-2.5 text-right">Amount</th>
                        <th className="px-3 py-2.5">Validation</th>
                        <th className="px-2 py-2.5 text-center">Drop</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {previewRows.map((row) => (
                        <tr
                          key={row.rowIndex}
                          className={row.valid ? "bg-white" : "bg-red-50/40"}
                        >
                          <td className="px-3 py-2.5 font-mono text-gray-500">
                            {row.rowIndex}
                          </td>
                          <td className="px-3 py-2.5 font-medium text-gray-900">
                            {row.raw.official_tracking_id || "—"}
                          </td>
                          <td className="px-3 py-2.5 uppercase text-gray-700">
                            {row.normalized?.service || row.raw.service || "—"}
                          </td>
                          <td className="px-3 py-2.5 text-gray-700">
                            {(row.raw.sender_name || "—") + " → " + (row.raw.receiver_name || "—")}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-gray-900">
                            {row.normalized
                              ? `₹${row.normalized.received_amount.toLocaleString("en-IN")} (Profit ₹${row.normalized.profit.toLocaleString("en-IN")})`
                              : row.raw.received_amount || "—"}
                          </td>
                          <td className="px-3 py-2.5">
                            {row.valid ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                <CheckCircle2 className="w-3 h-3" />
                                Ready
                              </span>
                            ) : (
                              <span className="inline-flex items-start gap-1 text-[11px] font-medium text-red-700">
                                <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                <span>Error: {row.errors.join("; ")}</span>
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-2.5 text-center">
                            <button
                              type="button"
                              onClick={() => handleRemovePreviewRow(row.rowIndex)}
                              className="p-1 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                              title="Remove row from import"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Step 4: Import Results */}
          {uploadResult && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-2xl border border-gray-200 bg-gray-50 p-3.5">
                  <p className="text-xs text-gray-500 font-medium">Rows Submitted</p>
                  <p className="text-xl font-bold text-gray-900 mt-0.5">{uploadResult.total}</p>
                </div>
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3.5">
                  <p className="text-xs text-emerald-700 font-medium">Created</p>
                  <p className="text-xl font-bold text-emerald-800 mt-0.5">
                    {uploadResult.createdCount}
                  </p>
                </div>
                <div
                  className={`rounded-2xl border p-3.5 ${
                    uploadResult.failedCount > 0
                      ? "border-red-200 bg-red-50"
                      : "border-gray-200 bg-gray-50"
                  }`}
                >
                  <p
                    className={`text-xs font-medium ${
                      uploadResult.failedCount > 0 ? "text-red-700" : "text-gray-500"
                    }`}
                  >
                    Failed
                  </p>
                  <p
                    className={`text-xl font-bold mt-0.5 ${
                      uploadResult.failedCount > 0 ? "text-red-800" : "text-gray-900"
                    }`}
                  >
                    {uploadResult.failedCount}
                  </p>
                </div>
              </div>

              {uploadResult.created.length > 0 && (
                <div className="border border-gray-200 rounded-2xl overflow-hidden">
                  <div className="px-4 py-2.5 bg-gray-50 border-b border-gray-200 text-xs font-semibold text-gray-700">
                    Generated KSR Tracking IDs
                  </div>
                  <div className="max-h-56 overflow-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-white text-gray-500 border-b border-gray-100 sticky top-0">
                        <tr>
                          <th className="px-3 py-2">Row</th>
                          <th className="px-3 py-2">KSR Tracking ID</th>
                          <th className="px-3 py-2">Official AWB</th>
                          <th className="px-3 py-2">Service</th>
                          <th className="px-3 py-2">Notes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {uploadResult.created.map((c) => (
                          <tr key={c.tracking_id} className="bg-white">
                            <td className="px-3 py-2 font-mono text-gray-500">{c.rowIndex}</td>
                            <td className="px-3 py-2 font-mono font-bold text-orange-600">
                              {c.tracking_id}
                            </td>
                            <td className="px-3 py-2 text-gray-900">{c.official_tracking_id}</td>
                            <td className="px-3 py-2 uppercase text-gray-700">{c.service}</td>
                            <td className="px-3 py-2 text-amber-700">
                              {c.tracking_warning || "OK"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {uploadResult.errors.length > 0 && (
                <div className="border border-red-200 rounded-2xl overflow-hidden">
                  <div className="px-4 py-2.5 bg-red-50 border-b border-red-200 text-xs font-semibold text-red-800">
                    Failed Rows ({uploadResult.errors.length})
                  </div>
                  <div className="max-h-44 overflow-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-white text-gray-500 border-b border-red-100">
                        <tr>
                          <th className="px-3 py-2">Row</th>
                          <th className="px-3 py-2">Official AWB</th>
                          <th className="px-3 py-2">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-red-100">
                        {uploadResult.errors.map((errItem, idx) => (
                          <tr key={`${errItem.rowIndex}-${idx}`} className="bg-white">
                            <td className="px-3 py-2 font-mono text-gray-500">
                              {errItem.rowIndex}
                            </td>
                            <td className="px-3 py-2 text-gray-900">
                              {errItem.official_tracking_id || "—"}
                            </td>
                            <td className="px-3 py-2 text-red-700">{errItem.error}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 sm:px-6 py-4 bg-gray-50/80 border-t border-gray-100 flex flex-wrap items-center justify-between gap-3 shrink-0">
          {uploadResult ? (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={resetAll}
                className="rounded-xl bg-white"
              >
                Upload Another File
              </Button>
              <div className="flex items-center gap-2 ml-auto">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleDownloadResults}
                  className="rounded-xl bg-white border-orange-200 text-orange-700 hover:bg-orange-50 gap-2"
                >
                  <Download className="w-4 h-4" />
                  Download Results (.xlsx)
                </Button>
                <Button
                  type="button"
                  onClick={handleClose}
                  className="rounded-xl bg-orange-500 hover:bg-orange-600 text-white"
                >
                  Done
                </Button>
              </div>
            </>
          ) : (
            <>
              <span className="text-xs text-gray-500">
                {previewRows.length > 0 && invalidPreviewRows.length > 0
                  ? `${invalidPreviewRows.length} invalid row(s) will be skipped; only Ready rows are submitted.`
                  : "All created shipments start with status Shipment Created."}
              </span>
              <div className="flex items-center gap-2 ml-auto">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleClose}
                  disabled={importing}
                  className="rounded-xl bg-white"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={handleImportValidRows}
                  disabled={importing || validPreviewRows.length === 0}
                  className="rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold gap-2"
                >
                  <Upload className="w-4 h-4" />
                  {importing
                    ? `Importing ${importProgress || `${validPreviewRows.length}`}...`
                    : `Import Valid Rows (${validPreviewRows.length})`}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
