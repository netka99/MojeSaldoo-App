import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/context/AuthContext';
import { customerPriceService, customerService } from '@/services/customer.service';
import type { ImportCustomersResult, NipLookupResult } from '@/services/customer.service';
import type { CustomerProductPriceUpdate, CustomerProductPriceWrite, CustomerWrite } from '@/types';
import { customerKeys, customerPriceKeys } from './keys';

export function useCustomerListQuery(page: number, search: string) {
  const { user } = useAuth();
  const companyId = user?.current_company ?? '';

  return useQuery({
    queryKey: customerKeys.list({ page, search, companyId }),
    queryFn: () =>
      customerService.fetchList({
        page,
        search: search || undefined,
        ordering: '-created_at',
      }),
  });
}

/** Fetches all active customers in a single request (up to 500). Used on the orders page. */
export function useAllActiveCustomersQuery(search: string) {
  const { user } = useAuth();
  const companyId = user?.current_company ?? '';

  return useQuery({
    queryKey: [...customerKeys.all, 'all-active', companyId, search] as const,
    queryFn: () =>
      customerService.fetchList({
        is_active: true,
        page_size: 500,
        search: search || undefined,
        ordering: 'name',
      }),
  });
}

export function useCustomerQuery(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: id ? customerKeys.detail(id) : [...customerKeys.details(), 'pending'],
    queryFn: () => customerService.fetchById(id!),
    enabled: Boolean(id) && enabled,
  });
}

export function useCreateCustomerMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CustomerWrite) => customerService.createItem(body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: customerKeys.all });
    },
  });
}

export function useUpdateCustomerMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: CustomerWrite }) => customerService.updateItem(id, body),
    onSuccess: (_data, { id }) => {
      void queryClient.invalidateQueries({ queryKey: customerKeys.all });
      void queryClient.invalidateQueries({ queryKey: customerKeys.detail(id) });
    },
  });
}

export function usePatchCustomerMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<CustomerWrite> }) =>
      customerService.partialUpdateItem(id, body),
    onSuccess: (_data, { id }) => {
      void queryClient.invalidateQueries({ queryKey: customerKeys.all });
      void queryClient.invalidateQueries({ queryKey: customerKeys.detail(id) });
    },
  });
}

export function useDeleteCustomerMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => customerService.deleteItem(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: customerKeys.all });
    },
  });
}

export function useCustomerPricesQuery(customerId: string | undefined) {
  return useQuery({
    queryKey: customerId ? customerPriceKeys.byCustomer(customerId) : [...customerPriceKeys.all, 'pending'],
    queryFn: () => customerPriceService.fetchByCustomer(customerId!),
    enabled: Boolean(customerId),
  });
}

export function useCreateCustomerPriceMutation(customerId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CustomerProductPriceWrite) => customerPriceService.create(body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: customerPriceKeys.byCustomer(customerId) });
    },
  });
}

export function useUpdateCustomerPriceMutation(customerId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string } & CustomerProductPriceUpdate) =>
      customerPriceService.update(id, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: customerPriceKeys.byCustomer(customerId) });
    },
  });
}

export function useNipLookupMutation() {
  return useMutation<NipLookupResult, Error, string>({
    mutationFn: (nip: string) => customerService.lookupNip(nip),
  });
}

export function useImportCustomersMutation() {
  const queryClient = useQueryClient();
  return useMutation<ImportCustomersResult, Error, { file: File; dryRun: boolean }>({
    mutationFn: ({ file, dryRun }) => customerService.importCustomers(file, dryRun),
    onSuccess: (_data, { dryRun }) => {
      if (!dryRun) {
        void queryClient.invalidateQueries({ queryKey: customerKeys.all });
      }
    },
  });
}

export function useDeleteCustomerPriceMutation(customerId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => customerPriceService.delete(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: customerPriceKeys.byCustomer(customerId) });
    },
  });
}

export function useCratesMovementsQuery(customerId: string | null) {
  return useQuery({
    queryKey: ['customers', 'crates-movements', customerId],
    queryFn: () => customerService.fetchCratesMovements(customerId!),
    enabled: Boolean(customerId),
  });
}

export function useCratesReportQuery(nonzero = false) {
  const { user } = useAuth();
  const companyId = user?.current_company ?? '';
  return useQuery({
    queryKey: ['customers', 'crates-report', companyId, nonzero],
    queryFn: () => customerService.fetchCratesReport(nonzero),
    enabled: Boolean(companyId),
  });
}
