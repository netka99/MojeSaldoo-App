import { useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { CustomerList } from '@/components/features/customers/CustomerList';
import { CustomerImportDialog } from '@/components/features/customers/CustomerImportDialog';
import { authStorage } from '@/services/api';
import { useCustomerListQuery } from '@/query/use-customers';
import { usePermission } from '@/hooks/usePermission';

function ChevronLeftIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M15 6l-6 6 6 6"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PlusIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
    </svg>
  );
}

function contractorCountLabel(count: number): string {
  if (count === 1) return '1 kontrahent';
  return `${count} kontrahentów`;
}

export function CustomersPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const canManageCustomers = usePermission('can_manage_customers');
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 350);
    return () => window.clearTimeout(handle);
  }, [searchInput]);

  const { data, isFetching, isError, error, refetch } = useCustomerListQuery(page, search);

  if (!authStorage.getAccessToken()) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  const totalCount = data?.count ?? 0;

  return (
    <div className="safe-area-pt safe-area-pb mx-auto flex w-full max-w-3xl flex-col gap-4 px-5 py-4">
      {canManageCustomers && (
        <div className="flex items-center justify-end gap-3">
          <button
            type="button"
            className="px-1 py-1 text-sm font-medium text-slate-700 hover:underline"
            onClick={() => setImportOpen(true)}
          >
            Importuj
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 px-1 py-1 text-sm font-medium text-primary hover:underline"
            onClick={() => navigate('/customers/new')}
          >
            <PlusIcon className="h-4 w-4" />
            Nowy klient
          </button>
        </div>
      )}
      <header className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 md:h-10 md:w-10"
          aria-label="Wstecz"
        >
          <ChevronLeftIcon className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold tracking-tight text-slate-900">Klienci</h1>
          <p className="mt-1 text-xs text-slate-500">
            {isFetching && totalCount === 0 ? 'Ładowanie…' : contractorCountLabel(totalCount)}
          </p>
        </div>
      </header>

      {importOpen && <CustomerImportDialog onClose={() => setImportOpen(false)} />}
      <CustomerList
        customers={data?.results ?? []}
        totalCount={totalCount}
        page={page}
        onPageChange={setPage}
        searchInput={searchInput}
        onSearchInputChange={setSearchInput}
        isFetching={isFetching}
        isError={isError}
        error={error}
        onRetry={() => void refetch()}
        onRowClick={(c) => navigate(`/customers/${c.id}?date=${new Date().toISOString().slice(0, 10)}`)}
      />
    </div>
  );
}
