import { apiFetch, API_HOST } from './api-client';
import type {
  CarriersDestinationsReportData,
  DataQualityDiagnosticsData,
  FinancialMonthDetailData,
  FinancialsListData,
  ReportsOverviewData,
} from './financial-reports';
const API_BASE = `${API_HOST}/api/admin`;

export interface ReportFilters {
  dateFilter?: string;
  startDate?: string;
  endDate?: string;
}

export const reportsService = {
  async getAnalytics(filters?: ReportFilters) {
    const params = new URLSearchParams();
    if (filters) {
      Object.entries(filters).forEach(([key, value]) => {
        if (value) params.append(key, value);
      });
    }

    try {
      return await apiFetch(`${API_BASE}/reports/analytics?${params.toString()}`, {
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include'
      });
    } catch {
      return null;
    }
  },

  async getFinancialsOverview(year: string = 'all'): Promise<FinancialsListData> {
    const qs = year && year !== 'all' ? `?year=${encodeURIComponent(year)}` : '';
    return (await apiFetch(`${API_BASE}/reports/financials${qs}`, {
      credentials: 'include',
    })) as FinancialsListData;
  },

  async getFinancialMonthDetail(month: string): Promise<FinancialMonthDetailData> {
    return (await apiFetch(`${API_BASE}/reports/financials/${encodeURIComponent(month)}`, {
      credentials: 'include',
    })) as FinancialMonthDetailData;
  },

  async getReportsOverview(dateFilter: string = 'this-month'): Promise<ReportsOverviewData> {
    const qs = dateFilter ? `?dateFilter=${encodeURIComponent(dateFilter)}` : '';
    return (await apiFetch(`${API_BASE}/reports/overview${qs}`, {
      credentials: 'include',
    })) as ReportsOverviewData;
  },

  async getCarriersReport(params: {
    dateFilter?: string;
    year?: string;
    startDate?: string;
    endDate?: string;
  } = {}): Promise<CarriersDestinationsReportData> {
    const sp = new URLSearchParams();
    if (params.dateFilter) sp.set('dateFilter', params.dateFilter);
    if (params.year) sp.set('year', params.year);
    if (params.startDate) sp.set('startDate', params.startDate);
    if (params.endDate) sp.set('endDate', params.endDate);
    const qs = sp.toString();
    return (await apiFetch(`${API_BASE}/reports/carriers${qs ? `?${qs}` : ''}`, {
      credentials: 'include',
    })) as CarriersDestinationsReportData;
  },

  async getDataQualityReport(): Promise<DataQualityDiagnosticsData> {
    return (await apiFetch(`${API_BASE}/reports/data-quality`, {
      credentials: 'include',
    })) as DataQualityDiagnosticsData;
  },

  async mergeCustomers(primaryCustomerId: string, secondaryCustomerId: string): Promise<{
    message?: string;
    reassignedShipmentsCount: number;
  }> {
    return (await apiFetch(`${API_BASE}/customers/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ primaryCustomerId, secondaryCustomerId }),
    })) as { message?: string; reassignedShipmentsCount: number };
  },

  exportReport(entity: string, filters?: ReportFilters) {
    const params = new URLSearchParams();
    params.append('entity', entity);
    if (filters) {
      Object.entries(filters).forEach(([key, value]) => {
        if (value) params.append(key, value);
      });
    }
    
    // We navigate to the export URL to trigger download, passing auth cookies automatically
    window.location.href = `${API_BASE}/reports/export?${params.toString()}`;
  }
};
