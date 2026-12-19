import { formatDate } from './format';
import {
  CarriersDestinationsReportData,
  FinancialMonthDetailData,
  formatProfitDecisionLabel,
  formatServiceThroughDisplayName,
} from './financial-reports';
import type {
  CustomerListItem,
  CustomerProfileData,
} from '@/components/reports/CustomerShared';

export type ExcelColumnType = 'string' | 'number' | 'currency' | 'kgs' | 'percent';

export interface ExcelColumn {
  header: string;
  key: string;
  type?: ExcelColumnType;
  width?: number;
}

export interface ExcelSheet {
  name: string;
  columns: ExcelColumn[];
  rows: Array<Record<string, string | number | null | undefined>>;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeSheetName(name: string): string {
  const cleaned = name.replace(/[\\/?*[\]:]/g, ' ').trim();
  return (cleaned || 'Sheet1').slice(0, 31);
}

function getStyleForType(type?: ExcelColumnType): string {
  switch (type) {
    case 'currency':
      return 'CurrencyCell';
    case 'kgs':
      return 'KgsCell';
    case 'percent':
      return 'PercentCell';
    case 'number':
      return 'NumberCell';
    default:
      return 'TextCell';
  }
}

export function buildExcelWorkbookXml(sheets: ExcelSheet[]): string {
  const worksheetXml = sheets
    .map((sheet) => {
      const sheetName = escapeXml(sanitizeSheetName(sheet.name));

      const colXml = sheet.columns
        .map((col) => {
          const autoWidth = Math.max(
            col.width ?? 0,
            col.header.length + 5,
            12
          );
          return `<Column ss:AutoFitWidth="1" ss:Width="${Math.min(48, autoWidth * 6.5)}"/>`;
        })
        .join('');

      const headerRow = `<Row ss:Height="24">${sheet.columns
        .map(
          (col) =>
            `<Cell ss:StyleID="HeaderCell"><Data ss:Type="String">${escapeXml(col.header)}</Data></Cell>`
        )
        .join('')}</Row>`;

      const dataRows = sheet.rows
        .map((row) => {
          const cells = sheet.columns
            .map((col) => {
              const raw = row[col.key];
              const style = getStyleForType(col.type);

              if (
                col.type === 'number' ||
                col.type === 'currency' ||
                col.type === 'kgs' ||
                col.type === 'percent'
              ) {
                const num = Number(raw);
                if (raw !== null && raw !== undefined && raw !== '' && !Number.isNaN(num)) {
                  const val = col.type === 'percent' ? num / 100 : num;
                  return `<Cell ss:StyleID="${style}"><Data ss:Type="Number">${val}</Data></Cell>`;
                }
                return `<Cell ss:StyleID="TextCell"><Data ss:Type="String"></Data></Cell>`;
              }

              const text = raw === null || raw === undefined ? '' : String(raw);
              return `<Cell ss:StyleID="TextCell"><Data ss:Type="String">${escapeXml(text)}</Data></Cell>`;
            })
            .join('');
          return `<Row>${cells}</Row>`;
        })
        .join('\n');

      return `<Worksheet ss:Name="${sheetName}">
<Table>
${colXml}
${headerRow}
${dataRows}
</Table>
</Worksheet>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Default" ss:Name="Normal">
   <Alignment ss:Vertical="Center"/>
   <Font ss:FontName="Calibri" ss:Size="10" ss:Color="#1F2937"/>
  </Style>
  <Style ss:ID="HeaderCell">
   <Alignment ss:Horizontal="Left" ss:Vertical="Center"/>
   <Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/>
   <Interior ss:Color="#F97316" ss:Pattern="Solid"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#EA580C"/>
   </Borders>
  </Style>
  <Style ss:ID="TextCell">
   <Alignment ss:Vertical="Center"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#F3F4F6"/>
   </Borders>
  </Style>
  <Style ss:ID="NumberCell">
   <Alignment ss:Horizontal="Right" ss:Vertical="Center"/>
   <NumberFormat ss:Format="#,##0.##"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#F3F4F6"/>
   </Borders>
  </Style>
  <Style ss:ID="CurrencyCell">
   <Alignment ss:Horizontal="Right" ss:Vertical="Center"/>
   <NumberFormat ss:Format="&quot;₹&quot;#,##0.00"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#F3F4F6"/>
   </Borders>
  </Style>
  <Style ss:ID="KgsCell">
   <Alignment ss:Horizontal="Right" ss:Vertical="Center"/>
   <NumberFormat ss:Format="0.00&quot; kg&quot;"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#F3F4F6"/>
   </Borders>
  </Style>
  <Style ss:ID="PercentCell">
   <Alignment ss:Horizontal="Right" ss:Vertical="Center"/>
   <NumberFormat ss:Format="0.0%"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#F3F4F6"/>
   </Borders>
  </Style>
 </Styles>
${worksheetXml}
</Workbook>`;
}

export function downloadExcelWorkbook(filenameBase: string, sheets: ExcelSheet[]): void {
  const xml = buildExcelWorkbookXml(sheets);
  const blob = new Blob(['\uFEFF', xml], {
    type: 'application/vnd.ms-excel;charset=utf-8;',
  });
  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const safeName = filenameBase.replace(/[^a-zA-Z0-9_-]+/g, '_');
  anchor.href = url;
  anchor.download = `${safeName}.xls`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.URL.revokeObjectURL(url);
}

export function exportCustomersExcel(
  customers: CustomerListItem[],
  filenameLabel = 'ksr_customers'
): void {
  downloadExcelWorkbook(filenameLabel, [
    {
      name: 'Customers',
      columns: [
        { header: 'Name', key: 'name', type: 'string', width: 24 },
        { header: 'Mobile', key: 'mobile', type: 'string', width: 16 },
        { header: 'City', key: 'city', type: 'string', width: 16 },
        { header: 'Tag', key: 'tag', type: 'string', width: 12 },
        { header: 'Shipments', key: 'shipment_count', type: 'number', width: 12 },
        { header: 'Lifetime Shipments', key: 'lifetime_shipment_count', type: 'number', width: 16 },
        { header: 'Total KGS (kg)', key: 'total_kgs', type: 'kgs', width: 15 },
        { header: 'Total Revenue (INR)', key: 'total_revenue', type: 'currency', width: 18 },
        { header: 'Total Profit (INR)', key: 'total_profit', type: 'currency', width: 18 },
        { header: 'Last Shipment Date (IST)', key: 'last_shipment_date', type: 'string', width: 18 },
        { header: 'Countries', key: 'countries', type: 'string', width: 24 },
      ],
      rows: customers.map((c) => ({
        name: c.name,
        mobile: c.mobile,
        city: c.city || '—',
        tag: c.tag,
        shipment_count: c.shipment_count,
        lifetime_shipment_count: c.lifetime_shipment_count,
        total_kgs: c.total_kgs,
        total_revenue: c.total_revenue,
        total_profit: c.total_profit,
        last_shipment_date: c.last_shipment_date ? formatDate(c.last_shipment_date) : '—',
        countries: c.countries.map((co) => `${co.country} (${co.count})`).join(', ') || '—',
      })),
    },
  ]);
}

export function exportFinancialMonthExcel(detail: FinancialMonthDetailData): void {
  downloadExcelWorkbook(`ksr_financials_${detail.month}`, [
    {
      name: `Summary ${detail.month}`,
      columns: [
        { header: 'Metric', key: 'metric', type: 'string', width: 26 },
        { header: 'Value', key: 'value', type: 'string', width: 22 },
      ],
      rows: [
        { metric: 'Period (IST)', value: `${detail.label} (${detail.month})` },
        { metric: 'Shipments', value: String(detail.metrics.shipments) },
        { metric: 'Total KGS', value: `${detail.metrics.totalKgs} kg` },
        { metric: 'Revenue (INR)', value: String(detail.metrics.revenue) },
        { metric: 'Cost (INR)', value: String(detail.metrics.cost) },
        { metric: 'Net Profit (INR)', value: String(detail.metrics.profit) },
        { metric: 'Margin %', value: `${detail.metrics.marginPct}%` },
        {
          metric: 'Profit per kg',
          value:
            detail.metrics.profitPerKg !== null ? `${detail.metrics.profitPerKg}` : '—',
        },
        {
          metric: 'YoY Profit Change',
          value: detail.yoy.hasPriorYear
            ? `${detail.yoy.profitGrowthPct ?? 0}% (prev: ${detail.yoy.prevYearProfit})`
            : 'No data for last year',
        },
      ],
    },
    {
      name: 'Shipments',
      columns: [
        { header: 'Booked Date (IST)', key: 'booked_date', type: 'string', width: 16 },
        { header: 'Tracking ID', key: 'tracking_id', type: 'string', width: 16 },
        { header: 'Official AWB', key: 'official_tracking_id', type: 'string', width: 20 },
        { header: 'Type', key: 'shipment_type', type: 'string', width: 14 },
        { header: 'Carrier/Service', key: 'service', type: 'string', width: 18 },
        { header: 'Service Through', key: 'service_through', type: 'string', width: 22 },
        { header: 'Sender', key: 'sender_name', type: 'string', width: 22 },
        { header: 'Sender Mobile', key: 'sender_phone', type: 'string', width: 16 },
        { header: 'Origin City', key: 'sender_city', type: 'string', width: 16 },
        { header: 'Receiver', key: 'receiver_name', type: 'string', width: 22 },
        { header: 'Receiver Mobile', key: 'receiver_phone', type: 'string', width: 16 },
        { header: 'Destination City', key: 'receiver_city', type: 'string', width: 22 },
        { header: 'Country', key: 'country', type: 'string', width: 14 },
        { header: 'Weight (kg)', key: 'weight', type: 'kgs', width: 13 },
        { header: 'Revenue (INR)', key: 'revenue', type: 'currency', width: 16 },
        { header: 'Cost (INR)', key: 'cost', type: 'currency', width: 16 },
        { header: 'Profit (INR)', key: 'profit', type: 'currency', width: 16 },
        { header: 'Profit Decision', key: 'profit_decision', type: 'string', width: 18 },
        { header: 'Status', key: 'current_status', type: 'string', width: 18 },
      ],
      rows: detail.shipments.map((s) => ({
        booked_date: formatDate(s.booked_date),
        tracking_id: s.tracking_id,
        official_tracking_id: s.official_tracking_id || '—',
        shipment_type: s.shipment_type,
        service: s.service,
        service_through: s.service_through
          ? formatServiceThroughDisplayName(s.service_through)
          : '—',
        sender_name: s.sender_name,
        sender_phone: s.sender_phone,
        sender_city: s.sender_city,
        receiver_name: s.receiver_name,
        receiver_phone: s.receiver_phone,
        receiver_city: s.receiver_city !== '—' ? s.receiver_city : s.destination,
        country: s.country,
        weight: s.weight,
        revenue: s.revenue,
        cost: s.cost,
        profit: s.profit,
        profit_decision: formatProfitDecisionLabel(s.profit_decision),
        current_status: s.current_status,
      })),
    },
    {
      name: 'By Carrier',
      columns: [
        { header: 'Carrier / Service', key: 'service', type: 'string', width: 20 },
        { header: 'Shipments', key: 'shipments', type: 'number', width: 12 },
        { header: 'Total KGS', key: 'totalKgs', type: 'kgs', width: 14 },
        { header: 'Revenue (INR)', key: 'revenue', type: 'currency', width: 16 },
        { header: 'Cost (INR)', key: 'cost', type: 'currency', width: 16 },
        { header: 'Profit (INR)', key: 'profit', type: 'currency', width: 16 },
        { header: 'Margin %', key: 'marginPct', type: 'percent', width: 12 },
      ],
      rows: detail.byCarrier.map((c) => ({
        service: c.service,
        shipments: c.shipments,
        totalKgs: c.totalKgs,
        revenue: c.revenue,
        cost: c.cost,
        profit: c.profit,
        marginPct: c.marginPct,
      })),
    },
    ...(detail.byServiceThrough && detail.byServiceThrough.length > 0
      ? [
          {
            name: 'By Service Through',
            columns: [
              { header: 'Vendor', key: 'vendor', type: 'string' as const, width: 24 },
              { header: 'Shipments', key: 'shipments', type: 'number' as const, width: 12 },
              { header: 'Total KGS', key: 'totalKgs', type: 'kgs' as const, width: 14 },
              { header: 'Revenue (INR)', key: 'revenue', type: 'currency' as const, width: 16 },
              { header: 'Cost (INR)', key: 'cost', type: 'currency' as const, width: 16 },
              { header: 'Profit (INR)', key: 'profit', type: 'currency' as const, width: 16 },
              { header: 'Margin %', key: 'marginPct', type: 'percent' as const, width: 12 },
              { header: 'Profit/kg (INR)', key: 'profitPerKg', type: 'currency' as const, width: 16 },
            ],
            rows: detail.byServiceThrough.map((v) => ({
              vendor: formatServiceThroughDisplayName(v.vendor),
              shipments: v.shipments,
              totalKgs: v.totalKgs,
              revenue: v.revenue,
              cost: v.cost,
              profit: v.profit,
              marginPct: v.marginPct,
              profitPerKg: v.profitPerKg ?? '—',
            })),
          },
        ]
      : []),
  ]);
}

export function exportCarriersReportExcel(
  report: CarriersDestinationsReportData
): void {
  const yearSlug =
    report.selectedYear !== 'all' && /^\d{4}$/.test(report.selectedYear)
      ? `fy${report.selectedYear}-${String((Number(report.selectedYear) + 1) % 100).padStart(2, '0')}`
      : report.selectedYear;
  const label = `ksr_carriers_destinations_${yearSlug}_${report.dateFilter}`;
  downloadExcelWorkbook(label, [
    {
      name: 'Carriers',
      columns: [
        { header: 'Carrier / Service', key: 'service', type: 'string', width: 22 },
        { header: 'Shipments', key: 'shipments', type: 'number', width: 12 },
        { header: 'Total KGS', key: 'totalKgs', type: 'kgs', width: 14 },
        { header: 'Avg KGS', key: 'avgKgsPerShipment', type: 'kgs', width: 13 },
        { header: 'Revenue (INR)', key: 'revenue', type: 'currency', width: 16 },
        { header: 'Cost (INR)', key: 'cost', type: 'currency', width: 16 },
        { header: 'Profit (INR)', key: 'profit', type: 'currency', width: 16 },
        { header: 'Margin %', key: 'marginPct', type: 'percent', width: 12 },
        { header: 'Profit/kg (INR)', key: 'profitPerKg', type: 'currency', width: 15 },
        { header: 'Rev Share %', key: 'revenueSharePct', type: 'percent', width: 13 },
      ],
      rows: report.carriers.map((c) => ({
        ...c,
        profitPerKg: c.profitPerKg ?? 0,
      })),
    },
    {
      name: 'By Service Through',
      columns: [
        { header: 'Vendor', key: 'vendor', type: 'string', width: 26 },
        { header: 'Shipments', key: 'shipments', type: 'number', width: 12 },
        { header: 'Total KGS', key: 'totalKgs', type: 'kgs', width: 14 },
        { header: 'Avg KGS', key: 'avgKgs', type: 'kgs', width: 13 },
        { header: 'Revenue (INR)', key: 'revenue', type: 'currency', width: 16 },
        { header: 'Cost (INR)', key: 'cost', type: 'currency', width: 16 },
        { header: 'Profit (INR)', key: 'profit', type: 'currency', width: 16 },
        { header: 'Margin %', key: 'marginPct', type: 'percent', width: 12 },
        { header: 'Profit/kg (INR)', key: 'profitPerKg', type: 'currency', width: 15 },
        { header: 'Rev Share %', key: 'revSharePct', type: 'percent', width: 13 },
      ],
      rows: (report.byServiceThrough || []).map((v) => ({
        ...v,
        vendor: formatServiceThroughDisplayName(v.vendor),
        profitPerKg: v.profitPerKg ?? 0,
      })),
    },
    {
      name: 'Domestic vs Intl',
      columns: [
        { header: 'Type', key: 'shipmentType', type: 'string', width: 16 },
        { header: 'Shipments', key: 'shipments', type: 'number', width: 12 },
        { header: 'Shipments %', key: 'shipmentSharePct', type: 'percent', width: 13 },
        { header: 'Total KGS', key: 'totalKgs', type: 'kgs', width: 14 },
        { header: 'KGS %', key: 'kgsSharePct', type: 'percent', width: 12 },
        { header: 'Revenue (INR)', key: 'revenue', type: 'currency', width: 16 },
        { header: 'Profit (INR)', key: 'profit', type: 'currency', width: 16 },
        { header: 'Margin %', key: 'marginPct', type: 'percent', width: 12 },
      ],
      rows: report.shipmentTypeSplit.map((t) => ({ ...t })),
    },
    {
      name: 'Countries',
      columns: [
        { header: 'Country', key: 'country', type: 'string', width: 18 },
        { header: 'Shipments', key: 'shipments', type: 'number', width: 12 },
        { header: 'Share %', key: 'sharePct', type: 'percent', width: 12 },
        { header: 'Total KGS', key: 'totalKgs', type: 'kgs', width: 14 },
        { header: 'Revenue (INR)', key: 'revenue', type: 'currency', width: 16 },
        { header: 'Profit (INR)', key: 'profit', type: 'currency', width: 16 },
        { header: 'Profit/kg (INR)', key: 'profitPerKg', type: 'currency', width: 15 },
      ],
      rows: report.countries.map((c) => ({
        ...c,
        profitPerKg: c.profitPerKg ?? 0,
      })),
    },
    {
      name: 'Top Routes',
      columns: [
        { header: 'Route', key: 'route', type: 'string', width: 32 },
        { header: 'Country', key: 'country', type: 'string', width: 16 },
        { header: 'Shipments', key: 'shipments', type: 'number', width: 12 },
        { header: 'Total KGS', key: 'totalKgs', type: 'kgs', width: 14 },
        { header: 'Revenue (INR)', key: 'revenue', type: 'currency', width: 16 },
        { header: 'Profit (INR)', key: 'profit', type: 'currency', width: 16 },
        { header: 'Profit/kg (INR)', key: 'profitPerKg', type: 'currency', width: 15 },
      ],
      rows: report.routes.map((r) => ({
        ...r,
        profitPerKg: r.profitPerKg ?? 0,
      })),
    },
  ]);
}

export function exportCustomerStatementExcel(profile: CustomerProfileData): void {
  const safeCustomer = profile.customer.name || 'customer';
  downloadExcelWorkbook(`ksr_statement_${safeCustomer}`, [
    {
      name: 'Customer Summary',
      columns: [
        { header: 'Field', key: 'field', type: 'string', width: 24 },
        { header: 'Value', key: 'value', type: 'string', width: 32 },
      ],
      rows: [
        { field: 'Customer Name', value: profile.customer.name },
        { field: 'Mobile', value: profile.customer.mobile },
        { field: 'Tag', value: profile.tag },
        { field: 'City', value: profile.customer.city || '—' },
        { field: 'Email', value: profile.customer.email || '—' },
        {
          field: 'First Shipment (IST)',
          value: profile.stats.first_shipment_date
            ? formatDate(profile.stats.first_shipment_date)
            : '—',
        },
        {
          field: 'Last Shipment (IST)',
          value: profile.stats.last_shipment_date
            ? formatDate(profile.stats.last_shipment_date)
            : '—',
        },
        { field: 'Total Shipments', value: String(profile.stats.shipment_count) },
        { field: 'Total KGS', value: `${profile.stats.total_kgs} kg` },
        { field: 'Total Revenue (INR)', value: String(profile.stats.total_revenue) },
        { field: 'Total Profit (INR)', value: String(profile.stats.total_profit) },
      ],
    },
    {
      name: 'Shipment History',
      columns: [
        { header: 'Date (IST)', key: 'booked_date', type: 'string', width: 16 },
        { header: 'Tracking ID', key: 'tracking_id', type: 'string', width: 16 },
        { header: 'From City', key: 'sender_city', type: 'string', width: 16 },
        { header: 'To Destination', key: 'receiver_city', type: 'string', width: 22 },
        { header: 'Country', key: 'country', type: 'string', width: 14 },
        { header: 'Recipient', key: 'receiver_name', type: 'string', width: 22 },
        { header: 'Carrier', key: 'service', type: 'string', width: 18 },
        { header: 'KGS', key: 'weight', type: 'kgs', width: 13 },
        { header: 'Revenue (INR)', key: 'received_amount', type: 'currency', width: 16 },
        { header: 'Profit (INR)', key: 'profit', type: 'currency', width: 16 },
        { header: 'Status', key: 'current_status', type: 'string', width: 18 },
      ],
      rows: profile.shipments.map((s) => ({
        booked_date: formatDate(s.booked_date),
        tracking_id: s.tracking_id,
        sender_city: s.sender_city || '—',
        receiver_city: s.receiver_city || s.destination || '—',
        country: s.country,
        receiver_name: s.receiver_name || '—',
        service: s.service,
        weight: Number(s.weight) || 0,
        received_amount: Number(s.received_amount) || 0,
        profit: Number(s.profit) || 0,
        current_status: s.current_status,
      })),
    },
  ]);
}
