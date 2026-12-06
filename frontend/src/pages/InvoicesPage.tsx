import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { AnchoredMenu } from '@/components/ui/AnchoredMenu';
import {
  INVOICE_KSEF_STATUS_LABELS_PL,
  invoiceKsefStatusFilterOptions,
} from '@/constants/invoiceKsefStatusPl';
import {
  INVOICE_STATUS_LABELS_PL,
  invoiceStatusFilterOptions,
} from '@/constants/invoiceStatusPl';
import { useCustomerListQuery } from '@/query/use-customers';
import { useInvoiceListQuery, useMarkPaidInvoiceMutation, type InvoiceListFilters } from '@/query/use-invoices';
import { MarkPaidDialog } from '@/components/ui/MarkPaidDialog';
import { authStorage } from '@/services/api';
import { cn } from '@/lib/utils';
import type { Invoice, InvoiceKsefStatus, InvoiceStatus } from '@/types';

const PAGE_SIZE = 20;
const CUSTOMER_SEARCH_DEBOUNCE_MS = 350;

const plDate = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium' });
const plMoney = new Intl.NumberFormat('pl-PL', {
  style: 'currency',
  currency: 'PLN',
});

function formatIssueDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return '—';
  return plDate.format(d);
}

function formatGross(value: string | number): string {
  const n = typeof value === 'string' ? Number.parseFloat(value) : value;
  if (Number.isNaN(n)) return '—';
  return plMoney.format(n);
}

function queryErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return 'Nie udało się załadować faktur';
}

const dateFieldClass =
  'cursor-pointer rounded-2xl border border-slate-200 bg-white px-3 py-1.5 text-sm font-normal text-slate-900 shadow-none [color-scheme:light] focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30';

const filterSelectClass =
  'cursor-pointer appearance-none rounded-2xl border border-slate-200 bg-white py-1.5 pl-3 pr-8 text-sm font-normal text-slate-900 shadow-none focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-50';

function invoiceCountPhrase(count: number): string {
  if (count === 1) return '1 faktura';
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} faktury`;
  return `${count} faktur`;
}

function PlusIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M11 19a8 8 0 100-16 8 8 0 000 16zm10 2l-4-4" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function invoiceStatusBadgeClassName(status: InvoiceStatus): string {
  switch (status) {
    case 'draft':
      return 'bg-surface-container text-on-surface';
    case 'issued':
      return 'bg-blue-100 text-blue-800';
    case 'sent':
      return 'bg-indigo-100 text-indigo-900';
    case 'paid':
      return 'bg-green-100 text-green-800';
    case 'overdue':
      return 'bg-amber-100 text-amber-900';
    case 'cancelled':
      return 'bg-red-100 text-red-800';
    default:
      return 'bg-surface-container text-on-surface';
  }
}

export function invoiceKsefStatusBadgeClassName(status: InvoiceKsefStatus): string {
  switch (status) {
    case 'not_sent':
      return 'bg-surface-container text-on-surface-variant';
    case 'pending':
      return 'bg-amber-100 text-amber-900';
    case 'sent':
      return 'bg-blue-100 text-blue-800';
    case 'accepted':
      return 'bg-green-100 text-green-800';
    case 'rejected':
      return 'bg-red-100 text-red-800';
    default:
      return 'bg-surface-container text-on-surface-variant';
  }
}

export function buildInvoiceListFilters(
  status: '' | InvoiceStatus,
  ksefStatus: '' | InvoiceKsefStatus,
  customerId: string,
  dateFrom: string,
  dateTo: string,
): InvoiceListFilters {
  const filters: InvoiceListFilters = {};
  if (status) filters.status = status;
  if (ksefStatus) filters.ksef_status = ksefStatus;
  if (customerId) filters.customer = customerId;
  if (dateFrom) filters.issue_date_after = dateFrom;
  if (dateTo) filters.issue_date_before = dateTo;
  return filters;
}

export function InvoicesPage() {
  const location = useLocation();
  if (!authStorage.getAccessToken()) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  return <InvoicesPageContent />;
}

function InvoicesPageContent() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<'' | InvoiceStatus>('');
  const [ksefStatus, setKsefStatus] = useState<'' | InvoiceKsefStatus>('');
  const [customerId, setCustomerId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [markPaidId, setMarkPaidId] = useState<string | null>(null);
  const markPaidM = useMarkPaidInvoiceMutation();

  const [customerSearchInput, setCustomerSearchInput] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [pickedCustomerLabel, setPickedCustomerLabel] = useState('');
  const [customerOpen, setCustomerOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const statusButtonRef = useRef<HTMLButtonElement>(null);
  const customerInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const handle = window.setTimeout(() => {
      setCustomerSearch(customerSearchInput.trim());
    }, CUSTOMER_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [customerSearchInput]);

  const { data: customersData, isFetching: customersLoading } = useCustomerListQuery(1, customerSearch);
  const customerOptions = customersData?.results ?? [];

  const listFilters = buildInvoiceListFilters(status, ksefStatus, customerId, dateFrom, dateTo);
  const { data, isFetching, isError, error, refetch } = useInvoiceListQuery(page, listFilters);
  const items = data?.results ?? [];
  const count = data?.count ?? 0;

  const totalPages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  const hasPrev = page > 1;
  const hasNext = page < totalPages;

  const resetPage = () => setPage(1);
  const statusChoices: { value: '' | InvoiceStatus; label: string }[] = [
    { value: '', label: 'Wszystkie' },
    ...invoiceStatusFilterOptions,
  ];
  const selectedStatusLabel = statusChoices.find((choice) => choice.value === status)?.label ?? 'Wszystkie';

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-5 py-4 lg:max-w-6xl">
      <div className="flex items-center justify-end">
        <Link
          to="/invoices/new"
          className="inline-flex items-center gap-1.5 px-1 py-1 text-sm font-medium text-primary hover:underline"
        >
          <PlusIcon />
          Nowa faktura
        </Link>
      </div>

      <header>
        <h1 className="text-xl font-bold tracking-tight text-slate-900">Faktury</h1>
        <p className="mt-1 text-xs text-slate-500">
          {isFetching && count === 0 ? 'Ładowanie…' : invoiceCountPhrase(count)}
        </p>
      </header>

      <section className={cn('relative rounded-2xl border border-slate-200 bg-white md:rounded-3xl', statusOpen && 'z-30')}>
        <div className="p-4 md:p-5">
          <div className="hidden flex-wrap items-center gap-2 md:flex">
            {statusChoices.map((choice) => {
              const active = status === choice.value;
              return (
                <button
                  key={choice.value || 'all'}
                  type="button"
                  onClick={() => {
                    setStatus(choice.value);
                    resetPage();
                  }}
                  className={cn(
                    'shrink-0 whitespace-nowrap rounded-2xl border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
                    active
                      ? 'border-primary bg-primary text-white'
                      : 'border-slate-200 bg-white text-slate-700',
                  )}
                >
                  {choice.label}
                </button>
              );
            })}
          </div>

          <div className="md:hidden">
            <label htmlFor="invoice-status-filter" className="mb-1.5 block text-sm font-medium text-slate-800">
              Pokaż
            </label>
            <button
              id="invoice-status-filter"
              ref={statusButtonRef}
              type="button"
              aria-haspopup="listbox"
              aria-expanded={statusOpen}
              aria-label="Filtruj po statusie faktury"
              onClick={() => setStatusOpen((open) => !open)}
              className="select-pill flex w-full items-center justify-between text-left"
            >
              <span>{selectedStatusLabel}</span>
              <svg className={cn('h-4 w-4 text-slate-500 transition-transform', statusOpen && 'rotate-180')} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <AnchoredMenu open={statusOpen} anchorRef={statusButtonRef} label="Pokaż">
              {statusChoices.map((choice) => {
                const active = status === choice.value;
                return (
                  <li key={choice.value || 'all'} role="option" aria-selected={active}>
                    <button
                      type="button"
                      onClick={() => {
                        setStatus(choice.value);
                        setStatusOpen(false);
                        resetPage();
                      }}
                      className={cn(
                        'flex w-full items-center px-3 py-2.5 text-left text-sm text-slate-900',
                        active ? 'bg-primary/10 font-medium' : 'hover:bg-slate-50',
                      )}
                    >
                      {choice.label}
                    </button>
                  </li>
                );
              })}
            </AnchoredMenu>
          </div>

          <div className="mt-4 border-t border-slate-200 pt-3">
            <div className="flex items-center gap-2">
              <p className="hidden whitespace-nowrap text-sm font-medium text-slate-800 md:block">Szukaj</p>
              <div className="relative min-w-0 flex-1">
                <SearchIcon />
                <input
                  id="invoice-customer-search"
                  ref={customerInputRef}
                  type="search"
                  value={customerId ? pickedCustomerLabel : customerSearchInput}
                  onChange={(e) => {
                    setCustomerId('');
                    setPickedCustomerLabel('');
                    setCustomerSearchInput(e.target.value);
                    setCustomerOpen(true);
                    resetPage();
                  }}
                  onFocus={() => setCustomerOpen(true)}
                  onBlur={() => window.setTimeout(() => setCustomerOpen(false), 150)}
                  placeholder="Nazwa lub NIP…"
                  autoComplete="off"
                  aria-label="Szukaj klienta"
                  aria-expanded={customerOpen}
                  aria-haspopup="listbox"
                  className="field-ios w-full pl-9 pr-9"
                />
                {customerId && (
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 px-1 text-sm text-slate-500 hover:text-slate-800"
                    aria-label="Wszyscy klienci"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setCustomerId('');
                      setPickedCustomerLabel('');
                      setCustomerSearchInput('');
                      setCustomerOpen(false);
                      resetPage();
                    }}
                  >
                    ×
                  </button>
                )}
                <AnchoredMenu open={customerOpen && customerOptions.length > 0} anchorRef={customerInputRef} label="Klient">
                  {customerOptions.map((c) => {
                    const label = c.company_name || c.name;
                    return (
                      <li key={c.id} role="option" aria-selected={customerId === c.id}>
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setCustomerId(c.id);
                            setPickedCustomerLabel(c.nip ? `${label} · NIP ${c.nip}` : label);
                            setCustomerSearchInput('');
                            setCustomerOpen(false);
                            resetPage();
                          }}
                          className="flex w-full items-center px-3 py-2.5 text-left text-sm text-slate-900 hover:bg-slate-50"
                        >
                          {label}
                          {c.nip ? <span className="ml-2 text-xs text-slate-500">NIP {c.nip}</span> : null}
                        </button>
                      </li>
                    );
                  })}
                </AnchoredMenu>
              </div>
            </div>
            {customersLoading && customerOpen && (
              <p className="mt-1 text-xs text-slate-500">Szukam klientów…</p>
            )}
          </div>

          <div className="mt-4 flex flex-col gap-3 border-t border-slate-200 pt-3 lg:flex-row lg:flex-wrap lg:items-center">
            <label className="flex items-center gap-2">
              <span className="whitespace-nowrap text-sm font-medium text-slate-800">KSeF</span>
              <select
                id="invoice-ksef-filter"
                className={cn(filterSelectClass, 'w-full lg:w-44')}
                value={ksefStatus}
                onChange={(e) => {
                  setKsefStatus((e.target.value as InvoiceKsefStatus | '') || '');
                  resetPage();
                }}
                aria-label="Filtruj po statusie KSeF"
              >
                <option value="">Wszystkie</option>
                {invoiceKsefStatusFilterOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-slate-500">Od</span>
                <input
                  id="invoice-issue-from"
                  type="date"
                  value={dateFrom}
                  onChange={(e) => {
                    setDateFrom(e.target.value);
                    resetPage();
                  }}
                  className={cn(dateFieldClass, 'w-40')}
                  aria-label="Data wystawienia od"
                />
              </label>
              <label className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-slate-500">Do</span>
                <input
                  id="invoice-issue-to"
                  type="date"
                  value={dateTo}
                  onChange={(e) => {
                    setDateTo(e.target.value);
                    resetPage();
                  }}
                  className={cn(dateFieldClass, 'w-40')}
                  aria-label="Data wystawienia do"
                />
              </label>
            </div>
          </div>
        </div>
      </section>

      <div>
          {isError && (
            <div
              className="mb-4 flex flex-col gap-3 rounded-2xl border border-destructive/40 bg-destructive/5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              role="alert"
            >
              <p className="text-sm text-destructive">{queryErrorMessage(error)}</p>
              <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
                Spróbuj ponownie
              </Button>
            </div>
          )}

          <div className="bg-surface-card rounded-2xl overflow-hidden md:hidden">
            <ul className="flex flex-col gap-1">
              {items.map((row: Invoice) => (
                <li key={row.id} className={row.status === 'overdue' ? 'border-l-4 border-amber-400' : ''}>
                  <div className={cn('flex flex-col gap-2 px-4 py-4 transition-colors active:bg-surface-low hover:bg-surface-low/60', row.status === 'overdue' && 'bg-amber-50/60')}>
                    <div className="flex items-start justify-between gap-3">
                      <Link
                        to={`/invoices/${row.id}`}
                        className="min-w-0 font-medium text-primary hover:underline"
                      >
                        {row.invoice_number ?? row.id.slice(0, 8)}
                      </Link>
                      {['issued', 'sent', 'overdue', 'refund_due'].includes(row.status) ? (
                        <button
                          type="button"
                          onClick={() => setMarkPaidId(row.id)}
                          title="Kliknij aby oznaczyć jako opłaconą"
                          className={cn(
                            'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium cursor-pointer hover:opacity-75 transition-opacity',
                            invoiceStatusBadgeClassName(row.status),
                          )}
                        >
                          {INVOICE_STATUS_LABELS_PL[row.status]}
                        </button>
                      ) : (
                        <span
                          className={cn(
                            'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
                            invoiceStatusBadgeClassName(row.status),
                          )}
                        >
                          {INVOICE_STATUS_LABELS_PL[row.status]}
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-muted-foreground">{row.order?.customer_name || row.customer_name || '—'}</p>
                    <p className="text-xs text-muted-foreground">
                      Wyst.: {formatIssueDate(row.issue_date)} · Płatność: {formatIssueDate(row.due_date)}
                    </p>
                    <p className="text-sm font-medium">{formatGross(row.total_gross)}</p>
                    <span
                      className={cn(
                        'w-fit rounded-full px-2 py-0.5 text-xs font-medium',
                        invoiceKsefStatusBadgeClassName(row.ksef_status),
                      )}
                    >
                      {INVOICE_KSEF_STATUS_LABELS_PL[row.ksef_status]}
                    </span>
                    <div className="flex items-center gap-3">
                      {row.order && (
                        <Link
                          to={`/orders/${row.order.id}`}
                          className="text-xs font-medium text-primary hover:underline"
                        >
                          Zamówienie
                        </Link>
                      )}
                      {['issued', 'sent', 'overdue', 'refund_due'].includes(row.status) && (
                        <button
                          type="button"
                          onClick={() => setMarkPaidId(row.id)}
                          className="text-xs font-medium text-emerald-600 hover:underline"
                        >
                          Oznacz jako opłaconą
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          <div className="hidden md:block">
            <div className="overflow-x-auto rounded-2xl bg-surface-card">
              <table className="min-w-full text-sm" aria-label="Lista faktur">
                <thead className="bg-surface-low/80">
                  <tr>
                    <th scope="col" className="px-4 py-4 text-left font-medium text-muted-foreground">
                      Nr faktury
                    </th>
                    <th scope="col" className="px-4 py-4 text-left font-medium text-muted-foreground">
                      Klient
                    </th>
                    <th scope="col" className="px-4 py-4 text-left font-medium text-muted-foreground">
                      Data wystawienia
                    </th>
                    <th scope="col" className="px-4 py-4 text-left font-medium text-muted-foreground">
                      Termin płatności
                    </th>
                    <th scope="col" className="px-4 py-4 text-right font-medium text-muted-foreground">
                      Wartość brutto
                    </th>
                    <th scope="col" className="px-4 py-4 text-left font-medium text-muted-foreground">
                      Status
                    </th>
                    <th scope="col" className="px-4 py-4 text-left font-medium text-muted-foreground">
                      Status KSeF
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((row: Invoice) => (
                    <tr key={row.id} className={cn('transition-colors hover:bg-surface-low/50 active:bg-surface-low', row.status === 'overdue' && 'bg-amber-50/60 border-l-4 border-amber-400')}>
                      <td className="whitespace-nowrap px-4 py-4 font-medium">
                        <div className="flex flex-col">
                          <Link to={`/invoices/${row.id}`} className="text-primary hover:underline">
                            {row.invoice_number ?? row.id.slice(0, 8)}
                          </Link>
                          {row.order && (
                            <Link
                              to={`/orders/${row.order.id}`}
                              className="text-xs font-normal text-primary hover:underline"
                            >
                              Zamówienie
                            </Link>
                          )}
                        </div>
                      </td>
                      <td
                        className="max-w-[220px] truncate px-4 py-4 text-muted-foreground"
                        title={row.order?.customer_name ?? row.customer_name ?? ''}
                      >
                        {row.order?.customer_name || row.customer_name || '—'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-4 text-muted-foreground">
                        {formatIssueDate(row.issue_date)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-4 text-muted-foreground">
                        {formatIssueDate(row.due_date)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-4 text-right font-medium tabular-nums">
                        {formatGross(row.total_gross)}
                      </td>
                      <td className="px-4 py-4">
                        {['issued', 'sent', 'overdue', 'refund_due'].includes(row.status) ? (
                          <button
                            type="button"
                            onClick={() => setMarkPaidId(row.id)}
                            title="Kliknij aby oznaczyć jako opłaconą"
                            className={cn(
                              'inline-block rounded-full px-2 py-0.5 text-xs font-medium cursor-pointer hover:opacity-75 transition-opacity',
                              invoiceStatusBadgeClassName(row.status),
                            )}
                          >
                            {INVOICE_STATUS_LABELS_PL[row.status]}
                          </button>
                        ) : (
                          <span
                            className={cn(
                              'inline-block rounded-full px-2 py-0.5 text-xs font-medium',
                              invoiceStatusBadgeClassName(row.status),
                            )}
                          >
                            {INVOICE_STATUS_LABELS_PL[row.status]}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-4">
                        <span
                          className={cn(
                            'inline-block rounded-full px-2 py-0.5 text-xs font-medium',
                            invoiceKsefStatusBadgeClassName(row.ksef_status),
                          )}
                        >
                          {INVOICE_KSEF_STATUS_LABELS_PL[row.ksef_status]}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {!isFetching && items.length === 0 && !isError && (
            <p className="py-12 text-center text-sm text-muted-foreground">
              Brak faktur spełniających kryteria.
            </p>
          )}

          {totalPages > 1 && (
            <nav
              className="mt-6 flex flex-col items-stretch justify-between gap-3 pt-4 sm:flex-row sm:items-center"
              aria-label="Stronicowanie listy faktur"
            >
              <p className="text-center text-sm text-muted-foreground sm:text-left">
                Strona <span className="font-medium text-foreground">{page}</span> z{' '}
                <span className="font-medium text-foreground">{totalPages}</span>
              </p>
              <div className="flex justify-center gap-2 sm:justify-end">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!hasPrev}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Poprzednia
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!hasNext}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Następna
                </Button>
              </div>
            </nav>
          )}
      </div>
      <MarkPaidDialog
        open={markPaidId !== null}
        defaultDate={new Date().toISOString().slice(0, 10)}
        onConfirm={(paidAt) => {
          if (!markPaidId) return;
          markPaidM.mutate({ id: markPaidId, paidAt }, {
            onSuccess: () => setMarkPaidId(null),
          });
        }}
        onCancel={() => setMarkPaidId(null)}
        isPending={markPaidM.isPending}
      />
    </div>
  );
}
