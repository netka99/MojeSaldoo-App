import { api } from './api';
import type { Customer, CustomerProductPrice, CustomerProductPriceUpdate, CustomerProductPriceWrite, CustomerWrite } from '../types';

export type NipLookupResult = {
  name: string;
  company_name: string;
  nip: string;
  regon?: string;
  street?: string;
  postal_code?: string;
  city?: string;
  source: 'mf' | 'krs';
};

interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

/** Query params aligned with `CustomerViewSet` filters, search, ordering, and pagination. */
export type CustomerListParams = {
  page?: number;
  page_size?: number;
  search?: string;
  ordering?: string;
  name?: string;
  nip?: string;
  country?: string;
  is_active?: boolean;
  city?: string;
  distance_km?: number;
};

export const customerService = {
  fetchList: (params?: CustomerListParams) =>
    api.get<PaginatedResponse<Customer>>('/customers/', { params }),

  fetchById: (id: string) => api.get<Customer>(`/customers/${id}/`),

  createItem: (body: CustomerWrite) => api.post<Customer>('/customers/', body),

  updateItem: (id: string, body: CustomerWrite) => api.put<Customer>(`/customers/${id}/`, body),

  deleteItem: (id: string) => api.delete<Record<string, never>>(`/customers/${id}/`),

  partialUpdateItem: (id: string, body: Partial<CustomerWrite>) =>
    api.patch<Customer>(`/customers/${id}/`, body),

  fetchCratesReport: (nonzero?: boolean) =>
    api.get<{ results: { id: string; name: string; crates_balance: number }[] }>(
      '/customers/crates-report/',
      { params: nonzero ? { nonzero: '1' } : undefined },
    ),

  fetchCratesMovements: (customerId: string) =>
    api.get<{ results: { id: string; document_number: string | null; issue_date: string; crates_delivered: number; crates_returned: number; delta: number }[] }>(
      `/customers/${customerId}/crates-movements/`,
    ),

  uploadImage: (id: string, file: File) => {
    const form = new FormData();
    form.append('image', file);
    return api.postForm<Customer>(`/customers/${id}/image/`, form);
  },

  deleteImage: (id: string) => api.delete<Customer>(`/customers/${id}/image/`),

  downloadImportTemplate: async (): Promise<void> => {
    const blob = await api.get<Blob>('/customers/import-template/', { responseType: 'blob' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'szablon_klienci.xlsx';
    a.click();
    URL.revokeObjectURL(url);
  },

  lookupNip: (nip: string) =>
    api.get<NipLookupResult>('/customers/lookup-nip/', { params: { nip } }),

  importCustomers: async (file: File, dryRun: boolean): Promise<ImportCustomersResult> => {
    const form = new FormData();
    form.append('file', file);
    form.append('dry_run', dryRun ? 'true' : 'false');
    return api.post<ImportCustomersResult>('/customers/import/', form, {
      headers: { 'Content-Type': undefined },
    });
  },
};

export type ImportCustomerError = { row: number; field: string; message: string };

export type ImportCustomersResult = {
  dry_run: boolean;
  valid_count?: number;
  to_create?: number;
  to_update?: number;
  to_skip?: number;
  created?: number;
  updated?: number;
  skipped?: number;
  error_count: number;
  errors: ImportCustomerError[];
};

export const customerPriceService = {
  fetchByCustomer: (customerId: string) =>
    api.get<CustomerProductPrice[]>('/customer-prices/', { params: { customer_id: customerId } }),

  create: (body: CustomerProductPriceWrite) =>
    api.post<CustomerProductPrice>('/customer-prices/', body),

  update: (id: string, body: CustomerProductPriceUpdate) =>
    api.patch<CustomerProductPrice>(`/customer-prices/${id}/`, body),

  delete: (id: string) =>
    api.delete<Record<string, never>>(`/customer-prices/${id}/`),
};
