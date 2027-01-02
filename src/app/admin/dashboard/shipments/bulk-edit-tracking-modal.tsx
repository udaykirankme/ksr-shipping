"use client";

import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as XLSX from "xlsx";
import {
  CheckCircle2,
  Download,
  FileEdit,
  MinusCircle,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { shipmentService } from "@/lib/shipment-service";
import { formatDateToYYYYMMDD } from "@/lib/format";
import {
  BulkEditTrackingInputRow,
  BulkEditTrackingResult,
  MAX_BULK_EDIT_TRACKING_ROWS,
  mapTrackingEditHeaderToField,
} from "@/lib/bulk-tracking-edit";

interface BulkEditTrackingModalProps {
  open: boolean;
  onClose: () => void;
  onUpdated: () => void | Promise<void>;
}

interface ParsedEditRow {
  rowIndex: number;
  tracking_id: string;
  id: string;
  current_official_tracking_id: string;
  new_official_tracking_id: string;
  service: string;
  current_status: string;
}

interface DryRunRowOutcome {
  status: "would_update" | "unchanged" | "error";
  service?: string | null;
  old_official_tracking_id?: string | null;
  error?: string;
}

interface PreviewEditRow extends ParsedEditRow {
  clientValid: boolean;
  clientErrors: string[];
  localUnchanged: boolean;
  dryRunOutcome?: DryRunRowOutcome;
}

export function BulkEditTrackingModal({
  open,
  onClose,
  onUpdated,
}: BulkEditTrackingModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [exportingActive, setExportingActive] = useState(false);

  const [fileName, setFileName] = useState("");
  const [parseError, setParseError] = useState("");
  const [parsedRows, setParsedRows] = useState<ParsedEditRow[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const [autoSync, setAutoSync] = useState(true);
  const [dryRunning, setDryRunning] = useState(false);
  const [dryRunMap, setDryRunMap] = useState<Record<number, DryRunRowOutcome>>({});
  const [dryRunCompleted, setDryRunCompleted] = useState(false);

  const [applying, setApplying] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [applyResult, setApplyResult] = useState<BulkEditTrackingResult | null>(null);

  const previewRows = useMemo<PreviewEditRow[]>(() => {
    if (parsedRows.length === 0) return [];
    const seenTargets = new Map<string, number>();
    const seenNewAwbs = new Map<string, number>();

    return parsedRows.map((row) => {
      const errs: string[] = [];
      const targetKey = row.tracking_id
        ? `tid:${row.tracking_id.toUpperCase()}`
        : row.id
          ? `id:${row.id.toLowerCase()}`
          : "";

      if (!targetKey) {
        errs.push("Missing tracking_id (KSR...) or id");
      } else {
        const firstRow = seenTargets.get(targetKey);
        if (firstRow !== undefined) {
          errs.push(`Duplicate shipment row (already on row ${firstRow})`);
        } else {
          seenTargets.set(targetKey, row.rowIndex);
        }
      }

      if (!row.new_official_tracking_id) {
        errs.push("New official tracking ID is empty");
      } else {
        const awbKey = row.new_official_tracking_id.toLowerCase();
        const firstAwbRow = seenNewAwbs.get(awbKey);
        if (firstAwbRow !== undefined) {
          errs.push(`Duplicate new AWB in file (row ${firstAwbRow})`);
        } else {
          seenNewAwbs.set(awbKey, row.rowIndex);
        }
      }

      const localUnchanged =
        Boolean(row.current_official_tracking_id) &&
        Boolean(row.new_official_tracking_id) &&
        row.current_official_tracking_id.trim() === row.new_official_tracking_id.trim();

      return {
        ...row,
        clientValid: errs.length === 0,
        clientErrors: errs,
        localUnchanged,
        dryRunOutcome: dryRunMap[row.rowIndex],
      };
    });
  }, [parsedRows, dryRunMap]);

  const submitCandidateRows = useMemo(
    () => previewRows.filter((r) => r.clientValid),
    [previewRows]
  );

  const readyToApplyRows = useMemo(
    () =>
      previewRows.filter((r) => {
        if (!r.clientValid) return false;
        if (r.dryRunOutcome) {
          return r.dryRunOutcome.status === "would_update";
        }
        return !r.localUnchanged;
      }),
    [previewRows]
  );

  const unchangedPreviewCount = useMemo(
    () =>
      previewRows.filter((r) => {
        if (!r.clientValid) return false;
        if (r.dryRunOutcome) return r.dryRunOutcome.status === "unchanged";
        return r.localUnchanged;
      }).length,
    [previewRows]
  );

  const errorPreviewCount = useMemo(
    () =>
      previewRows.filter(
        (r) => !r.clientValid || r.dryRunOutcome?.status === "error"
      ).length,
    [previewRows]
  );

  const resetAll = () => {
    setFileName("");
    setParseError("");
    setParsedRows([]);
    setDryRunMap({});
    setDryRunCompleted(false);
    setSubmitError("");
    setApplyResult(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleClose = () => {
    if (applying || dryRunning) return;
    resetAll();
    onClose();
  };

  const fetchShipmentsByStatus = async (status: string): Promise<Array<Record<string, any>>> => {
    const collected: Array<Record<string, any>> = [];
    let page = 1;
    const limit = 200;
    let total = Infinity;

    while (collected.length < total && page <= 15) {
      const res = (await shipmentService.getShipments({
        status,
        page,
        limit,
      })) as any;
      const payload = res?.data || res;
      const batch: Array<Record<string, any>> = Array.isArray(payload?.shipments)
        ? payload.shipments
        : [];
      total = typeof payload?.total === "number" ? payload.total : batch.length;
      collected.push(...batch);
      if (batch.length < limit) break;
      page++;
    }

    return collected;
  };

  const handleDownloadActiveShipments = async () => {
    if (exportingActive) return;
    setExportingActive(true);
    try {
      const [activeRows, returnedCancelledRows] = await Promise.all([
        fetchShipmentsByStatus("Non-delivered"),
        fetchShipmentsByStatus("Returned/Cancelled"),
      ]);

      const mergedByKey = new Map<string, Record<string, any>>();
      for (const s of [...activeRows, ...returnedCancelledRows]) {
        const statusLower = String(s.current_status || "").trim().toLowerCase();
        if (statusLower === "delivered") continue;
        const dedupKey = String(s.id || s.tracking_id || "");
        if (dedupKey && !mergedByKey.has(dedupKey)) {
          mergedByKey.set(dedupKey, s);
        }
      }

      const allExportRows = Array.from(mergedByKey.values()).sort((a, b) => {
        const aTime = new Date(a.booked_date || a.created_at || 0).getTime();
        const bTime = new Date(b.booked_date || b.created_at || 0).getTime();
        return bTime - aTime;
      });

      if (allExportRows.length === 0) {
        toast.info("No active or cancelled shipments found to export.");
        return;
      }

      const headers = [
        "tracking_id",
        "current_official_tracking_id",
        "new_official_tracking_id",
        "service",
        "current_status",
        "sender_name",
        "receiver_name",
      ];

      const sheetRows = allExportRows.map((s) => [
        s.tracking_id || "",
        s.official_tracking_id || "",
        s.official_tracking_id || "",
        s.service || "",
        s.current_status || "",
        s.sender_name || "",
        s.receiver_name || "",
      ]);

      const ws = XLSX.utils.aoa_to_sheet([headers, ...sheetRows]);
      ws["!cols"] = [
        { wch: 18 },
        { wch: 28 },
        { wch: 28 },
        { wch: 18 },
        { wch: 20 },
        { wch: 24 },
        { wch: 24 },
      ];

      const notesWs = XLSX.utils.aoa_to_sheet([
        ["Bulk Edit Official Tracking IDs — Guide"],
        ["1. Includes all non-delivered shipments (active + cancelled / return in transit)."],
        ["2. Keep 'tracking_id' (KSR...) unchanged so updates match the exact shipment."],
        ["3. Replace 'new_official_tracking_id' with the updated courier AWB / LR number."],
        ["4. Unedited rows where new_official_tracking_id == current_official_tracking_id are skipped safely as Unchanged."],
        ["5. Keep 'current_official_tracking_id' intact as your rollback reference."],
        [`6. Maximum ${MAX_BULK_EDIT_TRACKING_ROWS} rows can be uploaded per batch.`],
      ]);
      notesWs["!cols"] = [{ wch: 84 }];

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Active & Cancelled");
      XLSX.utils.book_append_sheet(wb, notesWs, "Instructions");

      const todayStr = formatDateToYYYYMMDD(new Date());
      XLSX.writeFile(wb, `KSR-Active-Cancelled-AWB-Edit-${todayStr}.xlsx`);
      toast.success(`Exported ${allExportRows.length} active & cancelled shipments.`);
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Failed to export shipments."
      );
    } finally {
      setExportingActive(false);
    }
  };

  const handleParseFile = async (file: File) => {
    setParseError("");
    setSubmitError("");
    setApplyResult(null);
    setDryRunMap({});
    setDryRunCompleted(false);
    setParsedRows([]);
    setFileName(file.name);

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: "array" });
      const preferredSheetName =
        workbook.SheetNames.find((name) => name.toLowerCase() !== "instructions") ||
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

      const rawHeaders = (matrix[0] || []).map((cell) => String(cell ?? ""));
      const mappedFields = rawHeaders.map((h) => mapTrackingEditHeaderToField(h));

      const hasExplicitNewCol = mappedFields.includes("new_official_tracking_id");
      const hasTrackingCol =
        mappedFields.includes("tracking_id") || mappedFields.includes("id");

      if (!hasTrackingCol || !hasExplicitNewCol) {
        setParseError(
          "Could not match required columns. Ensure headers include 'tracking_id' (or 'id') and 'new_official_tracking_id' (or 'official_tracking_id')."
        );
        return;
      }

      // If both 'current_official_tracking_id' and 'new_official_tracking_id' exist, prefer explicit new_* column cleanly
      const extracted: ParsedEditRow[] = [];

      for (let r = 1; r < matrix.length; r++) {
        const cells = matrix[r] || [];
        let trackingId = "";
        let id = "";
        let currentOfficial = "";
        let newOfficial = "";
        let fallbackOfficial = "";
        let service = "";
        let currentStatus = "";
        let hasAnyValue = false;

        for (let c = 0; c < mappedFields.length; c++) {
          const field = mappedFields[c];
          if (!field) continue;
          const val = cells[c] === undefined || cells[c] === null ? "" : String(cells[c]).trim();
          if (val !== "") hasAnyValue = true;

          if (field === "tracking_id") trackingId = val.toUpperCase();
          else if (field === "id") id = val;
          else if (field === "current_official_tracking_id") currentOfficial = val;
          else if (field === "new_official_tracking_id") {
            const rawLower = rawHeaders[c].trim().toLowerCase();
            if (rawLower.includes("new")) {
              newOfficial = val;
            } else if (!fallbackOfficial) {
              fallbackOfficial = val;
            }
          } else if (field === "service") service = val;
          else if (field === "current_status") currentStatus = val;
        }

        if (!hasAnyValue) continue;
        extracted.push({
          rowIndex: r + 1,
          tracking_id: trackingId,
          id,
          current_official_tracking_id: currentOfficial,
          new_official_tracking_id: newOfficial || fallbackOfficial,
          service,
          current_status: currentStatus,
        });
      }

      if (extracted.length === 0) {
        setParseError("No data rows found below the header row.");
        return;
      }

      if (extracted.length > MAX_BULK_EDIT_TRACKING_ROWS) {
        setParseError(
          `Uploaded file has ${extracted.length} rows, exceeding the maximum of ${MAX_BULK_EDIT_TRACKING_ROWS} rows per batch.`
        );
        return;
      }

      setParsedRows(extracted);
    } catch (err: unknown) {
      setParseError(
        err instanceof Error ? err.message : "Failed to parse the uploaded spreadsheet."
      );
    }
  };

  const handleRemoveRow = (rowIndex: number) => {
    setParsedRows((prev) => prev.filter((item) => item.rowIndex !== rowIndex));
    setDryRunMap((prev) => {
      const next = { ...prev };
      delete next[rowIndex];
      return next;
    });
  };

  const buildPayloadRows = (): BulkEditTrackingInputRow[] =>
    submitCandidateRows.map((r) => ({
      rowIndex: r.rowIndex,
      ...(r.tracking_id ? { tracking_id: r.tracking_id } : {}),
      ...(r.id ? { id: r.id } : {}),
      new_official_tracking_id: r.new_official_tracking_id,
    }));

  const handleDryRunCheck = async () => {
    if (dryRunning || applying || submitCandidateRows.length === 0) return;
    setDryRunning(true);
    setSubmitError("");
    try {
      const res = await shipmentService.bulkUpdateTrackingIds({
        rows: buildPayloadRows(),
        dryRun: true,
        autoSync: false,
      });

      const nextMap: Record<number, DryRunRowOutcome> = {};
      for (const item of res.updated) {
        nextMap[item.rowIndex] = {
          status: item.status === "unchanged" ? "unchanged" : "would_update",
          service: item.service,
          old_official_tracking_id: item.old_official_tracking_id,
        };
      }
      for (const errItem of res.errors) {
        nextMap[errItem.rowIndex] = {
          status: "error",
          old_official_tracking_id: errItem.old_official_tracking_id,
          error: errItem.error,
        };
      }
      setDryRunMap(nextMap);
      setDryRunCompleted(true);

      const readyCount = res.updated.filter((u) => u.status === "would_update").length;
      if (res.skippedCount > 0) {
        toast.warning(
          `Dry run found ${res.skippedCount} conflict(s)/error(s) and ${readyCount} ready update(s).`
        );
      } else {
        toast.success(
          `Dry run passed: ${readyCount} update(s) ready, ${res.unchangedCount} unchanged.`
        );
      }
    } catch (err: unknown) {
      setSubmitError(err instanceof Error ? err.message : "Dry run check failed.");
    } finally {
      setDryRunning(false);
    }
  };

  const handleApplyUpdates = async () => {
    if (applying || dryRunning || submitCandidateRows.length === 0) return;

    const targetRows = dryRunCompleted
      ? previewRows.filter((r) => r.clientValid && r.dryRunOutcome?.status === "would_update")
      : submitCandidateRows;

    if (targetRows.length === 0) {
      toast.info("No changed rows to update.");
      return;
    }

    setApplying(true);
    setSubmitError("");
    try {
      const payloadRows: BulkEditTrackingInputRow[] = targetRows.map((r) => ({
        rowIndex: r.rowIndex,
        ...(r.tracking_id ? { tracking_id: r.tracking_id } : {}),
        ...(r.id ? { id: r.id } : {}),
        new_official_tracking_id: r.new_official_tracking_id,
      }));

      const res = await shipmentService.bulkUpdateTrackingIds({
        rows: payloadRows,
        dryRun: false,
        autoSync,
      });

      setApplyResult(res);

      if (res.updatedCount > 0) {
        toast.success(
          `Updated ${res.updatedCount} official tracking ID${res.updatedCount === 1 ? "" : "s"}${
            res.syncedCount > 0 ? ` (${res.syncedCount} synced)` : ""
          }.`
        );
        try {
          sessionStorage.setItem("ksr_shipments_need_refresh", "true");
          window.dispatchEvent(new CustomEvent("ksr-shipment-updated"));
        } catch {
          // Ignore storage errors
        }
        await onUpdated();
      } else if (res.skippedCount > 0) {
        toast.error("No tracking IDs were updated. Review row errors below.");
      } else {
        toast.info("All submitted rows were unchanged.");
      }
    } catch (err: unknown) {
      setSubmitError(err instanceof Error ? err.message : "Bulk tracking update failed.");
    } finally {
      setApplying(false);
    }
  };

  const handleDownloadResults = () => {
    if (!applyResult) return;
    const wb = XLSX.utils.book_new();

    const updatedRows = applyResult.updated.map((item) => ({
      "Excel Row": item.rowIndex,
      "KSR Tracking ID": item.tracking_id,
      Service: item.service || "",
      "Old Official Tracking ID": item.old_official_tracking_id || "",
      "New Official Tracking ID": item.new_official_tracking_id,
      Status: item.status,
      "Sync Status": item.sync_status || "",
      "Sync Details": item.sync_message || "",
    }));

    const updatedWs = XLSX.utils.json_to_sheet(
      updatedRows.length > 0
        ? updatedRows
        : [
            {
              "Excel Row": "",
              "KSR Tracking ID": "",
              Service: "",
              "Old Official Tracking ID": "",
              "New Official Tracking ID": "",
              Status: "No rows updated",
              "Sync Status": "",
              "Sync Details": "",
            },
          ]
    );
    updatedWs["!cols"] = [
      { wch: 11 },
      { wch: 18 },
      { wch: 16 },
      { wch: 24 },
      { wch: 24 },
      { wch: 14 },
      { wch: 14 },
      { wch: 36 },
    ];
    XLSX.utils.book_append_sheet(wb, updatedWs, "Updated Shipments");

    if (applyResult.errors.length > 0) {
      const errRows = applyResult.errors.map((e) => ({
        "Excel Row": e.rowIndex,
        "KSR Tracking ID": e.tracking_id || "",
        "Old Official Tracking ID": e.old_official_tracking_id || "",
        "New Official Tracking ID": e.new_official_tracking_id || "",
        Error: e.error,
      }));
      const errWs = XLSX.utils.json_to_sheet(errRows);
      errWs["!cols"] = [
        { wch: 11 },
        { wch: 18 },
        { wch: 24 },
        { wch: 24 },
        { wch: 48 },
      ];
      XLSX.utils.book_append_sheet(wb, errWs, "Errors");
    }

    const todayStr = formatDateToYYYYMMDD(new Date());
    XLSX.writeFile(wb, `KSR-Bulk-AWB-Edit-Results-${todayStr}.xlsx`);
  };

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center p-4 sm:p-6 bg-black/50 backdrop-blur-xs animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-edit-tracking-modal-title"
    >
      <div className="bg-white rounded-3xl shadow-2xl border border-orange-100 w-full max-w-5xl max-h-[88vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 sm:px-6 py-4 bg-gradient-to-r from-orange-50/90 via-amber-50/50 to-white border-b border-orange-100 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-orange-500 text-white flex items-center justify-center shrink-0 shadow-xs">
              <FileEdit className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="bulk-edit-tracking-modal-title"
                className="text-base sm:text-lg font-bold text-gray-900 truncate"
              >
                Bulk Edit Official Tracking IDs
              </h2>
              <p className="text-xs text-gray-500 truncate">
                Export active &amp; cancelled shipments, edit AWB numbers in Excel/CSV (max {MAX_BULK_EDIT_TRACKING_ROWS} rows), dry-run check, and apply safely
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
            disabled={applying || dryRunning}
            className="p-2 rounded-xl text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors cursor-pointer disabled:opacity-50"
            aria-label="Close bulk edit AWBs modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
          {/* Step 1: Export Active & Cancelled Shipments */}
          <div className="rounded-2xl border border-orange-100 bg-orange-50/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-gray-900">
                1. Export Active &amp; Cancelled Shipments Mapping Sheet
              </p>
              <p className="text-xs text-gray-600">
                Downloads all non-delivered shipments (including active &amp; cancelled) with{" "}
                <code>tracking_id</code>, <code>current_official_tracking_id</code> (rollback sheet), and editable{" "}
                <code>new_official_tracking_id</code>.
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={handleDownloadActiveShipments}
              disabled={exportingActive}
              className="shrink-0 bg-white border-orange-200 text-orange-700 hover:bg-orange-50 gap-2 h-10 rounded-xl"
            >
              {exportingActive ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              {exportingActive ? "Exporting..." : "Download Active & Cancelled (.xlsx)"}
            </Button>
          </div>

          {/* Step 2: Upload Edited File */}
          {!applyResult && (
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
                className={`rounded-2xl border-2 border-dashed p-6 sm:p-7 text-center cursor-pointer transition-all ${
                  isDragging
                    ? "border-orange-500 bg-orange-50/70"
                    : "border-gray-200 hover:border-orange-300 hover:bg-orange-50/20 bg-gray-50/50"
                }`}
              >
                <Upload className="w-8 h-8 mx-auto text-orange-500 mb-2" />
                <p className="text-sm font-semibold text-gray-900">
                  {fileName
                    ? `Selected: ${fileName}`
                    : "Drop edited Excel / CSV file here, or click to browse"}
                </p>
                <p className="text-xs text-gray-500 mt-1">
                  Matches rows by <strong>tracking_id</strong> (KSR...) · Updates{" "}
                  <strong>official_tracking_id</strong> without creating duplicate shipments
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

          {/* Step 3: Preview & Auto-sync Toggle */}
          {!applyResult && previewRows.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="px-2.5 py-1 rounded-full font-semibold bg-gray-100 text-gray-700">
                    Total: {previewRows.length}
                  </span>
                  <span className="px-2.5 py-1 rounded-full font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    To Update: {readyToApplyRows.length}
                  </span>
                  {unchangedPreviewCount > 0 && (
                    <span className="px-2.5 py-1 rounded-full font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                      Unchanged: {unchangedPreviewCount}
                    </span>
                  )}
                  {errorPreviewCount > 0 && (
                    <span className="px-2.5 py-1 rounded-full font-semibold bg-red-50 text-red-700 border border-red-200">
                      Errors: {errorPreviewCount}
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

              {/* Auto-sync toggle */}
              <label className="flex items-start gap-3 p-3.5 rounded-2xl border border-amber-200/70 bg-amber-50/40 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoSync}
                  onChange={(e) => setAutoSync(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-gray-300 text-orange-500 focus:ring-orange-500"
                />
                <div className="text-xs space-y-0.5">
                  <span className="font-semibold text-gray-900 block">
                    Auto-sync updated Shadowfax &amp; Delhivery shipments
                  </span>
                  <span className="text-gray-600 block">
                    Replays matching pending webhooks and pulls fresh tracking for{" "}
                    <code>shadowfax_direct</code> &amp; <code>delhivery_direct</code>.{" "}
                    <strong>TrackingMore-backed services are strictly excluded</strong> to protect API credits.
                  </span>
                </div>
              </label>

              <div className="border border-gray-200 rounded-2xl overflow-hidden">
                <div className="max-h-72 overflow-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-gray-50 text-gray-600 font-semibold border-b border-gray-200 sticky top-0 z-10">
                      <tr>
                        <th className="px-3 py-2.5">Row</th>
                        <th className="px-3 py-2.5">KSR ID</th>
                        <th className="px-3 py-2.5">Service</th>
                        <th className="px-3 py-2.5">Old AWB → New AWB</th>
                        <th className="px-3 py-2.5">Status / Error</th>
                        <th className="px-2 py-2.5 text-center">Drop</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {previewRows.map((row) => {
                        const oldDisplay =
                          row.dryRunOutcome?.old_official_tracking_id ??
                          (row.current_official_tracking_id || "—");
                        const serviceDisplay =
                          row.dryRunOutcome?.service ?? (row.service || "—");
                        const hasError =
                          !row.clientValid || row.dryRunOutcome?.status === "error";
                        const isUnchanged =
                          row.clientValid &&
                          (row.dryRunOutcome?.status === "unchanged" ||
                            (!row.dryRunOutcome && row.localUnchanged));

                        return (
                          <tr
                            key={row.rowIndex}
                            className={
                              hasError
                                ? "bg-red-50/40"
                                : isUnchanged
                                  ? "bg-slate-50/50"
                                  : "bg-white"
                            }
                          >
                            <td className="px-3 py-2.5 font-mono text-gray-500">
                              {row.rowIndex}
                            </td>
                            <td className="px-3 py-2.5 font-mono font-semibold text-gray-900">
                              {row.tracking_id || row.id || "—"}
                            </td>
                            <td className="px-3 py-2.5 uppercase text-gray-700">
                              {serviceDisplay}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-gray-800">
                              <span className="text-gray-500">{oldDisplay || "—"}</span>
                              <span className="mx-1.5 text-orange-500">→</span>
                              <span className="font-semibold text-gray-900">
                                {row.new_official_tracking_id || "—"}
                              </span>
                            </td>
                            <td className="px-3 py-2.5">
                              {!row.clientValid ? (
                                <span className="inline-flex items-start gap-1 text-[11px] font-medium text-red-700">
                                  <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                  <span>{row.clientErrors.join("; ")}</span>
                                </span>
                              ) : row.dryRunOutcome?.status === "error" ? (
                                <span className="inline-flex items-start gap-1 text-[11px] font-medium text-red-700">
                                  <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                  <span>{row.dryRunOutcome.error}</span>
                                </span>
                              ) : row.dryRunOutcome?.status === "unchanged" ||
                                (!row.dryRunOutcome && row.localUnchanged) ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                                  <MinusCircle className="w-3 h-3" />
                                  Unchanged
                                </span>
                              ) : row.dryRunOutcome?.status === "would_update" ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  <ShieldCheck className="w-3 h-3" />
                                  Verified Ready
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                                  <CheckCircle2 className="w-3 h-3" />
                                  Pending Dry Run
                                </span>
                              )}
                            </td>
                            <td className="px-2 py-2.5 text-center">
                              <button
                                type="button"
                                onClick={() => handleRemoveRow(row.rowIndex)}
                                className="p-1 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                                title="Remove row"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Step 4: Apply Results */}
          {applyResult && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                <div className="rounded-2xl border border-gray-200 bg-gray-50 p-3">
                  <p className="text-[11px] text-gray-500 font-medium">Submitted</p>
                  <p className="text-lg font-bold text-gray-900 mt-0.5">{applyResult.total}</p>
                </div>
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3">
                  <p className="text-[11px] text-emerald-700 font-medium">Updated</p>
                  <p className="text-lg font-bold text-emerald-800 mt-0.5">
                    {applyResult.updatedCount}
                  </p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
                  <p className="text-[11px] text-slate-600 font-medium">Unchanged</p>
                  <p className="text-lg font-bold text-slate-800 mt-0.5">
                    {applyResult.unchangedCount}
                  </p>
                </div>
                <div
                  className={`rounded-2xl border p-3 ${
                    applyResult.skippedCount > 0
                      ? "border-red-200 bg-red-50"
                      : "border-gray-200 bg-gray-50"
                  }`}
                >
                  <p
                    className={`text-[11px] font-medium ${
                      applyResult.skippedCount > 0 ? "text-red-700" : "text-gray-500"
                    }`}
                  >
                    Failed / Skipped
                  </p>
                  <p
                    className={`text-lg font-bold mt-0.5 ${
                      applyResult.skippedCount > 0 ? "text-red-800" : "text-gray-900"
                    }`}
                  >
                    {applyResult.skippedCount}
                  </p>
                </div>
                <div className="rounded-2xl border border-orange-200 bg-orange-50 p-3">
                  <p className="text-[11px] text-orange-700 font-medium">Synced</p>
                  <p className="text-lg font-bold text-orange-800 mt-0.5">
                    {applyResult.syncedCount}
                    {applyResult.syncFailedCount > 0 && (
                      <span className="text-xs font-medium text-amber-700 ml-1">
                        ({applyResult.syncFailedCount} err)
                      </span>
                    )}
                  </p>
                </div>
              </div>

              {applyResult.updated.length > 0 && (
                <div className="border border-gray-200 rounded-2xl overflow-hidden">
                  <div className="px-4 py-2.5 bg-gray-50 border-b border-gray-200 text-xs font-semibold text-gray-700">
                    Processed Rows ({applyResult.updated.length})
                  </div>
                  <div className="max-h-56 overflow-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-white text-gray-500 border-b border-gray-100 sticky top-0">
                        <tr>
                          <th className="px-3 py-2">Row</th>
                          <th className="px-3 py-2">KSR ID</th>
                          <th className="px-3 py-2">Service</th>
                          <th className="px-3 py-2">Old → New AWB</th>
                          <th className="px-3 py-2">Sync / Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {applyResult.updated.map((u) => (
                          <tr key={`${u.rowIndex}-${u.id}`} className="bg-white">
                            <td className="px-3 py-2 font-mono text-gray-500">{u.rowIndex}</td>
                            <td className="px-3 py-2 font-mono font-bold text-orange-600">
                              {u.tracking_id}
                            </td>
                            <td className="px-3 py-2 uppercase text-gray-700">
                              {u.service || "—"}
                            </td>
                            <td className="px-3 py-2 font-mono text-gray-800">
                              <span className="text-gray-500">
                                {u.old_official_tracking_id || "—"}
                              </span>
                              <span className="mx-1.5 text-orange-500">→</span>
                              <span className="font-semibold">{u.new_official_tracking_id}</span>
                            </td>
                            <td className="px-3 py-2">
                              {u.status === "unchanged" ? (
                                <span className="text-slate-500">Unchanged</span>
                              ) : u.sync_status === "synced" ? (
                                <span className="text-emerald-700 font-medium">
                                  {u.sync_message || "Synced"}
                                </span>
                              ) : u.sync_status === "failed" ? (
                                <span className="text-amber-700">
                                  AWB saved · {u.sync_message || "Sync failed"}
                                </span>
                              ) : (
                                <span className="text-gray-600">
                                  {u.sync_message || "AWB updated"}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {applyResult.errors.length > 0 && (
                <div className="border border-red-200 rounded-2xl overflow-hidden">
                  <div className="px-4 py-2.5 bg-red-50 border-b border-red-200 text-xs font-semibold text-red-800">
                    Failed / Skipped Rows ({applyResult.errors.length})
                  </div>
                  <div className="max-h-44 overflow-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-white text-gray-500 border-b border-red-100">
                        <tr>
                          <th className="px-3 py-2">Row</th>
                          <th className="px-3 py-2">KSR ID</th>
                          <th className="px-3 py-2">Attempted New AWB</th>
                          <th className="px-3 py-2">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-red-100">
                        {applyResult.errors.map((errItem, idx) => (
                          <tr key={`${errItem.rowIndex}-${idx}`} className="bg-white">
                            <td className="px-3 py-2 font-mono text-gray-500">
                              {errItem.rowIndex}
                            </td>
                            <td className="px-3 py-2 font-mono text-gray-900">
                              {errItem.tracking_id || errItem.id || "—"}
                            </td>
                            <td className="px-3 py-2 font-mono text-gray-700">
                              {errItem.new_official_tracking_id || "—"}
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
          {applyResult ? (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={resetAll}
                className="rounded-xl bg-white"
              >
                Edit Another File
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
                {previewRows.length === 0
                  ? "Tip: Always run Dry Run Check before applying batch AWB changes."
                  : dryRunCompleted
                    ? "Dry run check completed against live DB."
                    : "Run Dry Run Check to detect DB collisions before applying."}
              </span>
              <div className="flex flex-wrap items-center gap-2 ml-auto">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleClose}
                  disabled={applying || dryRunning}
                  className="rounded-xl bg-white"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleDryRunCheck}
                  disabled={applying || dryRunning || submitCandidateRows.length === 0}
                  className="rounded-xl bg-white border-orange-200 text-orange-700 hover:bg-orange-50 gap-1.5"
                >
                  <ShieldCheck className="w-4 h-4" />
                  {dryRunning ? "Checking..." : "Dry Run Check"}
                </Button>
                <Button
                  type="button"
                  onClick={handleApplyUpdates}
                  disabled={applying || dryRunning || readyToApplyRows.length === 0}
                  className="rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold gap-2"
                >
                  <FileEdit className="w-4 h-4" />
                  {applying
                    ? `Applying ${readyToApplyRows.length}...`
                    : `Apply Updates (${readyToApplyRows.length})`}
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
