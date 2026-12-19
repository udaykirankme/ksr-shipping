"use client";

import { formatCurrency, formatDate, formatDateTime } from "@/lib/format";
import {
  FinancialMonthDetailData,
  formatProfitDecisionLabel,
  formatServiceThroughDisplayName,
} from "@/lib/financial-reports";
import { CustomerProfileData, formatKgs } from "@/components/reports/CustomerShared";

function escapeHtml(text: string | number | null | undefined): string {
  const s = text === null || text === undefined ? "" : String(text);
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const PRINT_BASE_CSS = `
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #111827;
    margin: 0;
    padding: 0;
    font-size: 11px;
    line-height: 1.45;
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    border-bottom: 2px solid #F97316;
    padding-bottom: 12px;
    margin-bottom: 16px;
  }
  .brand { font-size: 18px; font-weight: 800; color: #111827; }
  .brand span { color: #F97316; }
  .subtitle { color: #6B7280; font-size: 11px; margin-top: 2px; }
  .meta-right { text-align: right; color: #4B5563; font-size: 10px; }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 10px;
    margin-bottom: 16px;
  }
  .kpi-box {
    border: 1px solid #E5E7EB;
    border-radius: 8px;
    padding: 8px 10px;
    background: #FFFBF7;
  }
  .kpi-label { font-size: 9px; text-transform: uppercase; letter-spacing: 0.04em; color: #6B7280; font-weight: 700; }
  .kpi-val { font-size: 14px; font-weight: 800; color: #111827; margin-top: 3px; }
  .kpi-val.green { color: #059669; }
  .kpi-val.red { color: #DC2626; }
  h3 {
    font-size: 12px;
    font-weight: 700;
    margin: 16px 0 6px;
    color: #111827;
    border-left: 3px solid #F97316;
    padding-left: 8px;
  }
  .yoy-box {
    border: 1px solid #E5E7EB;
    border-radius: 8px;
    padding: 10px 12px;
    background: #F9FAFB;
    margin-bottom: 14px;
    font-size: 11px;
  }
  .two-col {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px;
    margin-bottom: 14px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin-top: 6px;
    font-size: 10px;
  }
  th {
    background: #F3F4F6;
    color: #374151;
    font-weight: 700;
    text-align: left;
    padding: 6px 7px;
    border-bottom: 1px solid #D1D5DB;
    text-transform: uppercase;
    font-size: 9px;
  }
  td {
    padding: 5px 7px;
    border-bottom: 1px solid #F3F4F6;
    vertical-align: top;
  }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .pos { color: #059669; font-weight: 700; }
  .neg { color: #DC2626; font-weight: 700; }
  .tfoot td {
    font-weight: 800;
    background: #F9FAFB;
    border-top: 1.5px solid #D1D5DB;
  }
`;

export function buildMonthEndSummaryHtml(detail: FinancialMonthDetailData): string {
  const generatedIst = formatDateTime(new Date());
  const yoyText = detail.yoy.hasPriorYear
    ? `Compared to ${escapeHtml(detail.yoy.priorYearLabel || "last year")}: Shipments ${detail.yoy.shipmentsGrowthPct !== null ? `${detail.yoy.shipmentsGrowthPct >= 0 ? "+" : ""}${detail.yoy.shipmentsGrowthPct}%` : "N/A"} | KGS ${detail.yoy.kgsGrowthPct !== null ? `${detail.yoy.kgsGrowthPct >= 0 ? "+" : ""}${detail.yoy.kgsGrowthPct}%` : "N/A"} | Revenue ${detail.yoy.revenueGrowthPct !== null ? `${detail.yoy.revenueGrowthPct >= 0 ? "+" : ""}${detail.yoy.revenueGrowthPct}%` : "N/A"} | Profit ${detail.yoy.profitGrowthPct !== null ? `${detail.yoy.profitGrowthPct >= 0 ? "+" : ""}${detail.yoy.profitGrowthPct}%` : "N/A"}`
    : "No data for last year.";

  const carrierRows = detail.byCarrier
    .map(
      (c) => `<tr>
        <td><strong>${escapeHtml(c.service)}</strong></td>
        <td class="num">${c.shipments}</td>
        <td class="num">${escapeHtml(formatKgs(c.totalKgs))}</td>
        <td class="num">${escapeHtml(formatCurrency(c.revenue))}</td>
        <td class="num ${c.profit < 0 ? "neg" : "pos"}">${escapeHtml(formatCurrency(c.profit))}</td>
        <td class="num">${c.marginPct}%</td>
      </tr>`
    )
    .join("");

  const serviceThroughRows = (detail.byServiceThrough || [])
    .map(
      (v) => `<tr>
        <td><strong>${escapeHtml(formatServiceThroughDisplayName(v.vendor))}</strong></td>
        <td class="num">${v.shipments}</td>
        <td class="num">${escapeHtml(formatKgs(v.totalKgs))}</td>
        <td class="num">${escapeHtml(formatCurrency(v.revenue))}</td>
        <td class="num">${escapeHtml(formatCurrency(v.cost))}</td>
        <td class="num ${v.profit < 0 ? "neg" : "pos"}">${escapeHtml(formatCurrency(v.profit))}</td>
        <td class="num">${v.marginPct}%</td>
        <td class="num">${v.profitPerKg !== null ? `${escapeHtml(formatCurrency(v.profitPerKg))}/kg` : "—"}</td>
      </tr>`
    )
    .join("");

  const topCustRows = detail.topCustomers
    .map(
      (c, i) => `<tr>
        <td>${i + 1}. <strong>${escapeHtml(c.name)}</strong><br/><span class="mono">${escapeHtml(c.mobile)}</span></td>
        <td class="num">${c.shipments}</td>
        <td class="num">${escapeHtml(formatKgs(c.totalKgs))}</td>
        <td class="num">${escapeHtml(formatCurrency(c.revenue))}</td>
        <td class="num ${c.profit < 0 ? "neg" : "pos"}">${escapeHtml(formatCurrency(c.profit))}</td>
      </tr>`
    )
    .join("");

  const shipmentRows = detail.shipments
    .map(
      (s) => `<tr>
        <td>${escapeHtml(formatDate(s.booked_date))}</td>
        <td class="mono">${escapeHtml(s.tracking_id)}</td>
        <td><strong>${escapeHtml(s.sender_name)}</strong><br/><span class="mono">${escapeHtml(s.sender_phone)}</span></td>
        <td><strong>${escapeHtml(s.receiver_name)}</strong><br/><span class="mono">${escapeHtml(s.receiver_phone)}</span><br/>${escapeHtml(s.receiver_city !== "—" ? s.receiver_city : s.destination)} (${escapeHtml(s.country)})</td>
        <td>${escapeHtml(s.service)}</td>
        <td>${escapeHtml(s.service_through ? formatServiceThroughDisplayName(s.service_through) : "—")}</td>
        <td class="num">${escapeHtml(formatKgs(s.weight))}</td>
        <td class="num">${escapeHtml(formatCurrency(s.revenue))}</td>
        <td class="num">${escapeHtml(formatCurrency(s.cost))}</td>
        <td class="num ${s.profit < 0 ? "neg" : "pos"}">${escapeHtml(formatCurrency(s.profit))}</td>
        <td>${escapeHtml(formatProfitDecisionLabel(s.profit_decision))}</td>
        <td>${escapeHtml(s.current_status)}</td>
      </tr>`
    )
    .join("");

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>KSR Month-End Summary - ${escapeHtml(detail.label)}</title>
  <style>${PRINT_BASE_CSS}</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand">KSR <span>Shipping Services</span></div>
      <div class="subtitle">Month-End Financial &amp; Operations Summary — <strong>${escapeHtml(detail.label)} (${escapeHtml(detail.month)})</strong></div>
    </div>
    <div class="meta-right">
      <div>Timezone: IST (Asia/Kolkata)</div>
      <div>Generated: ${escapeHtml(generatedIst)}</div>
    </div>
  </div>

  <div class="kpi-grid">
    <div class="kpi-box"><div class="kpi-label">Shipments</div><div class="kpi-val">${detail.metrics.shipments}</div></div>
    <div class="kpi-box"><div class="kpi-label">Total KGS</div><div class="kpi-val">${escapeHtml(formatKgs(detail.metrics.totalKgs))}</div></div>
    <div class="kpi-box"><div class="kpi-label">Total Revenue</div><div class="kpi-val">${escapeHtml(formatCurrency(detail.metrics.revenue))}</div></div>
    <div class="kpi-box"><div class="kpi-label">Net Profit (${detail.metrics.marginPct}%)</div><div class="kpi-val ${detail.metrics.profit < 0 ? "red" : "green"}">${escapeHtml(formatCurrency(detail.metrics.profit))}</div></div>
  </div>

  <div class="yoy-box">
    <strong>Year-over-Year Comparison:</strong> ${yoyText}
  </div>

  <div class="two-col">
    <div>
      <h3>By Carrier / Service</h3>
      <table>
        <thead><tr><th>Carrier</th><th class="num">Shipments</th><th class="num">KGS</th><th class="num">Revenue</th><th class="num">Profit</th><th class="num">Margin</th></tr></thead>
        <tbody>${carrierRows || '<tr><td colspan="6">No carrier records</td></tr>'}</tbody>
      </table>
    </div>
    <div>
      <h3>Top 5 Customers by Profit</h3>
      <table>
        <thead><tr><th>Customer</th><th class="num">Shipments</th><th class="num">KGS</th><th class="num">Revenue</th><th class="num">Profit</th></tr></thead>
        <tbody>${topCustRows || '<tr><td colspan="5">No customer records</td></tr>'}</tbody>
      </table>
    </div>
  </div>

  ${
    serviceThroughRows
      ? `<h3>By Service Through (${detail.byServiceThrough.length} ${detail.byServiceThrough.length === 1 ? "vendor" : "vendors"})</h3>
  <table>
    <thead><tr><th>Vendor</th><th class="num">Shipments</th><th class="num">KGS</th><th class="num">Revenue</th><th class="num">Cost</th><th class="num">Profit</th><th class="num">Margin</th><th class="num">Profit/kg</th></tr></thead>
    <tbody>${serviceThroughRows}</tbody>
  </table>`
      : ""
  }

  <h3>Monthly Shipment Ledger (${detail.shipments.length})</h3>
  <table>
    <thead>
      <tr>
        <th>Date (IST)</th><th>Tracking ID</th><th>Sender &amp; Mobile</th><th>Receiver &amp; Destination</th><th>Carrier</th><th>Service Through</th>
        <th class="num">KGS</th><th class="num">Revenue</th><th class="num">Cost</th><th class="num">Profit</th><th>Profit Decision</th><th>Status</th>
      </tr>
    </thead>
    <tbody>${shipmentRows || '<tr><td colspan="12">No shipments recorded</td></tr>'}</tbody>
    <tfoot>
      <tr class="tfoot">
        <td colspan="6">Monthly Total (${detail.metrics.shipments} shipments)</td>
        <td class="num">${escapeHtml(formatKgs(detail.metrics.totalKgs))}</td>
        <td class="num">${escapeHtml(formatCurrency(detail.metrics.revenue))}</td>
        <td class="num">${escapeHtml(formatCurrency(detail.metrics.cost))}</td>
        <td class="num ${detail.metrics.profit < 0 ? "neg" : "pos"}">${escapeHtml(formatCurrency(detail.metrics.profit))}</td>
        <td>—</td>
        <td>Margin ${detail.metrics.marginPct}%</td>
      </tr>
    </tfoot>
  </table>
</body>
</html>`;
}

export function buildCustomerStatementHtml(profile: CustomerProfileData): string {
  const { customer, tag, stats, destinations, shipments } = profile;
  const generatedIst = formatDateTime(new Date());
  const avgKgs = stats.shipment_count > 0 ? stats.total_kgs / stats.shipment_count : 0;
  const profitPerKg = stats.total_kgs > 0 ? stats.total_profit / stats.total_kgs : null;

  const destSummary = destinations
    .map((d) => `${escapeHtml(d.country)} (${d.shipment_count} · ${escapeHtml(formatKgs(d.total_kgs))})`)
    .join(" | ");

  const rowsHtml = shipments
    .map(
      (s) => `<tr>
        <td>${escapeHtml(formatDate(s.booked_date))}</td>
        <td class="mono">${escapeHtml(s.tracking_id)}</td>
        <td>${escapeHtml(s.sender_city || "—")} → ${escapeHtml(s.receiver_city || s.destination || s.country)}</td>
        <td>${escapeHtml(s.receiver_name || "—")}</td>
        <td>${escapeHtml(s.service)}</td>
        <td class="num">${escapeHtml(formatKgs(s.weight))}</td>
        <td class="num">${escapeHtml(formatCurrency(Number(s.received_amount) || 0))}</td>
        <td class="num ${(Number(s.profit) || 0) < 0 ? "neg" : "pos"}">${escapeHtml(formatCurrency(Number(s.profit) || 0))}</td>
        <td>${escapeHtml(s.current_status)}</td>
      </tr>`
    )
    .join("");

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>KSR Customer Statement - ${escapeHtml(customer.name)}</title>
  <style>${PRINT_BASE_CSS}</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand">KSR <span>Shipping Services</span></div>
      <div class="subtitle">Customer Statement — <strong>${escapeHtml(customer.name)}</strong> (${escapeHtml(tag)})</div>
      <div class="subtitle">Mobile: <span class="mono">${escapeHtml(customer.mobile)}</span>${customer.city ? ` | City: ${escapeHtml(customer.city)}` : ""}${customer.email ? ` | Email: ${escapeHtml(customer.email)}` : ""}</div>
    </div>
    <div class="meta-right">
      <div>First Shipment: ${escapeHtml(stats.first_shipment_date ? formatDate(stats.first_shipment_date) : "—")}</div>
      <div>Last Shipment: ${escapeHtml(stats.last_shipment_date ? formatDate(stats.last_shipment_date) : "—")}</div>
      <div>Generated: ${escapeHtml(generatedIst)}</div>
    </div>
  </div>

  <div class="kpi-grid">
    <div class="kpi-box"><div class="kpi-label">Total Shipments</div><div class="kpi-val">${stats.shipment_count}</div></div>
    <div class="kpi-box"><div class="kpi-label">Total Weight</div><div class="kpi-val">${escapeHtml(formatKgs(stats.total_kgs))} (Avg ${escapeHtml(formatKgs(avgKgs))})</div></div>
    <div class="kpi-box"><div class="kpi-label">Total Revenue</div><div class="kpi-val">${escapeHtml(formatCurrency(stats.total_revenue))}</div></div>
    <div class="kpi-box"><div class="kpi-label">Total Profit</div><div class="kpi-val ${stats.total_profit < 0 ? "red" : "green"}">${escapeHtml(formatCurrency(stats.total_profit))}${profitPerKg !== null ? ` (${escapeHtml(formatCurrency(profitPerKg))}/kg)` : ""}</div></div>
  </div>

  ${destSummary ? `<div class="yoy-box"><strong>Destinations Served:</strong> ${destSummary}</div>` : ""}

  <h3>Shipment History (${shipments.length})</h3>
  <table>
    <thead>
      <tr>
        <th>Date (IST)</th><th>Tracking ID</th><th>Route</th><th>Recipient</th><th>Carrier</th>
        <th class="num">KGS</th><th class="num">Revenue</th><th class="num">Profit</th><th>Status</th>
      </tr>
    </thead>
    <tbody>${rowsHtml || '<tr><td colspan="9">No shipment history</td></tr>'}</tbody>
    <tfoot>
      <tr class="tfoot">
        <td colspan="5">Total (${stats.shipment_count} shipments)</td>
        <td class="num">${escapeHtml(formatKgs(stats.total_kgs))}</td>
        <td class="num">${escapeHtml(formatCurrency(stats.total_revenue))}</td>
        <td class="num ${stats.total_profit < 0 ? "neg" : "pos"}">${escapeHtml(formatCurrency(stats.total_profit))}</td>
        <td>Avg Order: ${escapeHtml(formatCurrency(stats.avg_order_value))}</td>
      </tr>
    </tfoot>
  </table>
</body>
</html>`;
}

export function printHtmlDocument(html: string): void {
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    iframe.remove();
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const cleanup = () => {
    setTimeout(() => {
      if (iframe.parentNode) iframe.remove();
    }, 1000);
  };

  setTimeout(() => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    cleanup();
  }, 150);
}

export function printMonthEndSummaryPdf(detail: FinancialMonthDetailData): void {
  printHtmlDocument(buildMonthEndSummaryHtml(detail));
}

export function printCustomerStatementPdf(profile: CustomerProfileData): void {
  printHtmlDocument(buildCustomerStatementHtml(profile));
}
