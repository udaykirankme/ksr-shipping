import { apiFetch, API_HOST } from './api-client';
import type { BulkShipmentInputRow, BulkUploadResult } from './bulk-shipments';
import type { BulkEditTrackingInputRow, BulkEditTrackingResult } from './bulk-tracking-edit';
const API_BASE = `${API_HOST}/api/admin`;

export const shipmentService = {
  async getShipments(params: Record<string, string | number | boolean> = {}) {
    const searchParams = new URLSearchParams();
    Object.keys(params).forEach(key => searchParams.append(key, String(params[key])));
    
    return apiFetch(`${API_BASE}/shipments?${searchParams.toString()}`, { credentials: 'include' });
  },

  async exportShipments(params: Record<string, string | number | boolean> = {}, exportType: string = 'current_month') {
    const searchParams = new URLSearchParams();
    Object.keys(params).forEach(key => searchParams.append(key, String(params[key])));
    
    const res = await fetch(`${API_BASE}/shipments/export?${searchParams.toString()}`, { credentials: 'include' });
    if (!res.ok) throw new Error('Failed to export');
    
    const blob = await res.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = downloadUrl;

    const date = new Date();
    if (exportType === 'last_month') {
      date.setMonth(date.getMonth() - 1);
    }
    const monthName = date.toLocaleString('default', { month: 'long' });
    const year = date.getFullYear();
    const filename = `shipments_${exportType}_${monthName}_${year}.csv`;

    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(downloadUrl);
  },

  async getShipment(id: string) {
    return apiFetch(`${API_BASE}/shipments/${id}`, { credentials: 'include' });
  },

  async createShipment(data: Record<string, unknown>) {
    return apiFetch(`${API_BASE}/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(data)
    });
  },

  async updateShipment(id: string, data: Record<string, unknown>) {
    return apiFetch(`${API_BASE}/shipments/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(data)
    });
  },

  async updateCustomerUpdate(id: string, data: { customer_update: string; version: number }) {
    return apiFetch(`${API_BASE}/shipments/${id}/customer-update`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(data)
    });
  },

  async updateFinancials(id: string, data: {
    received_amount: number;
    paid_amount: number;
    miscellaneous_charges?: number;
    version: number;
  }) {
    return apiFetch(`${API_BASE}/shipments/${id}/financials`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(data)
    });
  },

  async decideProfit(id: string, profit_decision: 'zero' | 'keep', version?: number) {
    return apiFetch(`${API_BASE}/shipments/${id}/profit-decision`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ profit_decision, ...(version !== undefined ? { version } : {}) })
    });
  },

  async updateStatus(id: string, data: { status: string, location?: string, occurred_at?: string, note?: string, version: number, profit_decision?: 'zero' | 'keep' }) {
    return apiFetch(`${API_BASE}/shipments/${id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      credentials: 'include'
    });
  },

  async editStatus(id: string, historyId: string, data: { status: string, location?: string, occurred_at?: string, note?: string, version?: number, profit_decision?: 'zero' | 'keep' }) {
    return apiFetch(`${API_BASE}/shipments/${id}/status/${historyId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      credentials: 'include'
    });
  },

  async undoStatus(id: string, profit_decision?: 'zero' | 'keep') {
    return apiFetch(`${API_BASE}/shipments/${id}/status/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profit_decision ? { profit_decision } : {}),
      credentials: 'include'
    });
  },

  async deleteStatusHistory(id: string, historyId: string, profit_decision?: 'zero' | 'keep') {
    return apiFetch(`${API_BASE}/shipments/${id}/status/${historyId}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profit_decision ? { profit_decision } : {}),
      credentials: 'include'
    });
  },

  async archiveShipment(id: string, is_active: boolean) {
    return apiFetch(`${API_BASE}/shipments/${id}/archive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active }),
      credentials: 'include'
    });
  },

  async deleteShipment(id: string) {
    return apiFetch(`${API_BASE}/shipments/${id}`, {
      method: 'DELETE',
      credentials: 'include'
    });
  },

  async deleteBulk(ids: string[]) {
    return apiFetch(`${API_BASE}/shipments/delete-bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
      credentials: 'include'
    });
  },

  async syncTracking(id: string) {
    return apiFetch(`${API_BASE}/shipments/${id}/sync`, {
      method: 'POST',
      credentials: 'include'
    });
  },

  async detectCarrier(trackingNumber: string, service?: string): Promise<{
    trackingNumber: string;
    matches: Array<{
      courier_code: string;
      courier_name: string;
      service_slug: string;
      service_name: string;
    }>;
  }> {
    const res = await apiFetch(`${API_BASE}/tracking/detect-carrier`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ trackingNumber, ...(service ? { service } : {}) })
    });
    return res as {
      trackingNumber: string;
      matches: Array<{
        courier_code: string;
        courier_name: string;
        service_slug: string;
        service_name: string;
      }>;
    };
  },

  async bulkCreateShipments(rows: BulkShipmentInputRow[]): Promise<BulkUploadResult> {
    const res = await apiFetch(`${API_BASE}/shipments/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ rows }),
    });
    return res as BulkUploadResult;
  },

  async bulkUpdateTrackingIds(payload: {
    rows: BulkEditTrackingInputRow[];
    dryRun?: boolean;
    autoSync?: boolean;
  }): Promise<BulkEditTrackingResult> {
    const res = await apiFetch(`${API_BASE}/shipments/bulk-update-tracking`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    return res as BulkEditTrackingResult;
  },

  async getTrackingAlerts(): Promise<{
    thresholds: {
      domesticNoDataDays: number;
      internationalNoDataDays: number;
      stalledTransitDays: number;
    };
    alerts: any[];
  }> {
    const res = await apiFetch(`${API_BASE}/tracking/alerts`, {
      credentials: 'include'
    });
    return res as {
      thresholds: {
        domesticNoDataDays: number;
        internationalNoDataDays: number;
        stalledTransitDays: number;
      };
      alerts: any[];
    };
  }
};
