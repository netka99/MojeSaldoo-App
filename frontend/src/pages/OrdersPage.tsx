import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { OrderDayDateNav } from '@/components/features/orders/OrderDayDateNav';
import { AnchoredMenu } from '@/components/ui/AnchoredMenu';

import { OrdersDaySummary } from '@/components/features/orders/OrdersDaySummary';
import { Button } from '@/components/ui/Button';
import { useModuleGuard } from '@/hooks/useModuleGuard';
import { usePermission } from '@/hooks/usePermission';
import { formatOrderLineQuantityWithUnit } from '@/lib/order-utils';
import { cn } from '@/lib/utils';
import { useGenerateDeliveryForOrderMutation, useDeliveryByOrdersQuery } from '@/query/use-delivery';
import { useAllActiveCustomersQuery } from '@/query/use-customers';
import { useOrdersByDateQuery, useOpenOrdersQuery } from '@/query/use-orders';
import { useAuth } from '@/context/AuthContext';
import { useWorkflowSettingsQuery } from '@/query/use-companies';
import { authStorage } from '@/services/api';
import { deliveryService } from '@/services/delivery.service';
import { openMultiWZPrintWindow } from '@/lib/openMultiWZPrintWindow';
import type { Customer, Order, OrderItem, DeliveryDocument } from '@/types';

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function firstLetter(name: string): string {
  const t = name.trim();
  if (!t) return '#';
  return t.charAt(0).toUpperCase();
}

type FilterPill = 'all' | 'has_order' | 'confirmed' | 'no_order' | 'has_wz' | 'no_wz';

const PILLS: { key: FilterPill; label: string }[] = [
  { key: 'all', label: 'Wszystkie' },
  { key: 'has_order', label: 'Z zamówieniem' },
  { key: 'confirmed', label: 'Potwierdzone' },
  { key: 'no_order', label: 'Bez zamówienia' },
  { key: 'has_wz', label: 'Z WZ' },
  { key: 'no_wz', label: 'Bez WZ' },
];

function customerMatchesDayPill(
  customer: Customer,
  key: FilterPill,
  ordersByCustomerId: Map<string, Order[]>,
  wzByOrderId: Map<string, DeliveryDocument[]>,
): boolean {
  const list = ordersByCustomerId.get(customer.id) ?? [];
  if (key === 'has_order') return list.length > 0;
  if (key === 'no_order') return list.length === 0;
  if (key === 'confirmed') return list.some((o) => o.status === 'confirmed');
  if (key === 'has_wz') return list.some((o) => (wzByOrderId.get(o.id) ?? []).length > 0);
  if (key === 'no_wz') {
    return list.some(
      (o) => o.status !== 'draft' && o.status !== 'cancelled' && (wzByOrderId.get(o.id) ?? []).length === 0,
    );
  }
  return true;
}

const actionBtn = 'h-auto shrink-0 rounded-2xl px-4 py-2.5 text-sm font-semibold shadow-none';
const actionBtnSecondary = cn(actionBtn, 'border border-slate-200 bg-white text-slate-800 hover:bg-slate-50');

function SearchIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M11 19a8 8 0 100-16 8 8 0 000 16zm10 2l-4-4"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const rowVariants = {
  hidden: { opacity: 0, y: 8 },
  show: { opacity: 1, y: 0, transition: { type: 'spring' as const, stiffness: 380, damping: 28 } },
};
const listVariants = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { staggerChildren: 0.04, delayChildren: 0.02 } },
};


export function OrdersPage() {
  const location = useLocation();
  if (!authStorage.getAccessToken()) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  return <OrdersPageContent />;
}

type ViewMode = 'day' | 'all';

/** false przywraca poprzedni nagłówek widoku „Wszystkie otwarte”. */
const COMPACT_ALL_ORDERS_HEADER = true;

function OrdersPageContent() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { data: workflowSettings } = useWorkflowSettingsQuery(user?.current_company ?? '');
  const canOrders = usePermission('can_manage_orders');
  const [searchParams, setSearchParams] = useSearchParams();
  const date = searchParams.get('date') ?? todayIso();
  const viewMode: ViewMode = (searchParams.get('view') as ViewMode | null) ?? 'day';
  const setViewMode = (mode: ViewMode) => {
    setSearchParams((prev) => { const p = new URLSearchParams(prev); if (mode === 'day') p.delete('view'); else p.set('view', mode); return p; }, { replace: true });
  };

  const [search, setSearch] = useState('');
  const [pill, setPill] = useState<FilterPill>('all');
  const [allSummaryOpen, setAllSummaryOpen] = useState(false);
  const [daySummaryOpen, setDaySummaryOpen] = useState(false);
  const [dayScopeInfoOpen, setDayScopeInfoOpen] = useState(false);
  const [dayFilterOpen, setDayFilterOpen] = useState(false);
  const dayFilterButtonRef = useRef<HTMLButtonElement>(null);

  const [wzCreatedDocs, setWzCreatedDocs] = useState<{ id: string; number: string }[]>([]);
  const [isPrintingWz, setIsPrintingWz] = useState(false);

  const [wzSelectionMode, setWzSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [generatingIds, setGeneratingIds] = useState<Set<string>>(() => new Set());
  const [wzProgress, setWzProgress] = useState<{ current: number; total: number } | null>(null);
  const [wzError, setWzError] = useState<string | null>(null);

  const deliveryEnabled = useModuleGuard('delivery');
  const vanRoutesEnabled = useModuleGuard('van_routes');
  const productionEnabled = useModuleGuard('production');
  const canManageDelivery = usePermission('can_manage_delivery');
  const generateWzM = useGenerateDeliveryForOrderMutation();

  const handleDateChange = useCallback(
    (d: string) => setSearchParams({ date: d }, { replace: true }),
    [setSearchParams],
  );

  // All active customers — base list (independent of date)
  const {
    data: customerData,
    isPending: customersPending,
    isError: customersError,
    refetch: customersRefetch,
  } = useAllActiveCustomersQuery(search);
  const customers = customerData?.results ?? [];

  // Orders for the selected date — overlay on the customer list
  const { data: orderData, isPending: ordersPending, refetch: ordersRefetch } = useOrdersByDateQuery(date);
  const orders = orderData?.results ?? [];

  // All open orders (cross-day view)
  const { data: openOrders = [], isPending: openOrdersPending, refetch: openOrdersRefetch } = useOpenOrdersQuery();


  const showLoading = customersPending || (ordersPending && orderData === undefined);

  // Index orders by customer id — supports multiple orders per customer per day
  const ordersByCustomerId = useMemo(() => {
    const map = new Map<string, Order[]>();
    orders.forEach((o) => {
      if (o.customer_id) {
        const list = map.get(o.customer_id) ?? [];
        list.push(o);
        map.set(o.customer_id, list);
      }
    });
    return map;
  }, [orders]);

  // Delivery docs for all orders on this date — one request for WZ badges
  const orderIds = useMemo(() => orders.map((o) => o.id), [orders]);
  const { data: deliveryDocs = [] } = useDeliveryByOrdersQuery(orderIds, orderIds.length > 0);
  // Index WZ docs by order_id (all non-cancelled)
  const wzByOrderId = useMemo(() => {
    const map = new Map<string, DeliveryDocument[]>();
    for (const doc of deliveryDocs) {
      if (doc.document_type !== 'WZ' || doc.status === 'cancelled' || !doc.order_id) continue;
      const list = map.get(doc.order_id) ?? [];
      list.push(doc);
      map.set(doc.order_id, list);
    }
    return map;
  }, [deliveryDocs]);

  // Orders that already have an active WZ (draft/saved/in_transit) — no new WZ should be created
  const activeWzByOrderId = useMemo(() => {
    const map = new Map<string, DeliveryDocument[]>();
    for (const doc of deliveryDocs) {
      if (doc.document_type !== 'WZ' || !doc.order_id) continue;
      if (!['draft', 'saved', 'in_transit'].includes(doc.status)) continue;
      const list = map.get(doc.order_id) ?? [];
      list.push(doc);
      map.set(doc.order_id, list);
    }
    return map;
  }, [deliveryDocs]);

  // Index ZW docs by the order_id of their parent WZ
  const zwByOrderId = useMemo(() => {
    // Build wzId → orderId lookup from WZ docs
    const wzIdToOrderId = new Map<string, string>();
    for (const doc of deliveryDocs) {
      if (doc.document_type === 'WZ' && doc.order_id) wzIdToOrderId.set(doc.id, doc.order_id);
    }
    const map = new Map<string, DeliveryDocument[]>();
    for (const doc of deliveryDocs) {
      if (doc.document_type !== 'ZW' || doc.status === 'cancelled' || !doc.linked_wz_id) continue;
      const orderId = wzIdToOrderId.get(doc.linked_wz_id);
      if (!orderId) continue;
      const list = map.get(orderId) ?? [];
      list.push(doc);
      map.set(orderId, list);
    }
    return map;
  }, [deliveryDocs]);

  const confirmedOrders = useMemo(() => orders.filter((o) => o.status === 'confirmed'), [orders]);

  // WZ-eligible: confirmed orders that have no active (draft/saved/in_transit) WZ yet
  const wzEligibleOrders = useMemo(
    () => confirmedOrders.filter((o) => !activeWzByOrderId.has(o.id)),
    [confirmedOrders, activeWzByOrderId],
  );
  const wzEligibleIdSet = useMemo(() => new Set(wzEligibleOrders.map((o) => o.id)), [wzEligibleOrders]);

  // Merged + filtered customer list
  const filtered = useMemo(
    () => customers.filter((c) => customerMatchesDayPill(c, pill, ordersByCustomerId, wzByOrderId)),
    [customers, pill, ordersByCustomerId, wzByOrderId],
  );

  const grouped = useMemo(() => {
    const sorted = [...filtered].sort((a, b) =>
      a.name.localeCompare(b.name, 'pl', { sensitivity: 'base' }),
    );
    const groups: Record<string, Customer[]> = {};
    sorted.forEach((c) => {
      const letter = firstLetter(c.name);
      if (!groups[letter]) groups[letter] = [];
      groups[letter]!.push(c);
    });
    return Object.keys(groups)
      .sort((a, b) => a.localeCompare(b, 'pl', { sensitivity: 'base' }))
      .map((letter) => [letter, groups[letter]!] as const);
  }, [filtered]);

  // WZ selection — operates on orders, not customers
  const toggleSelect = useCallback(
    (id: string) => {
      if (!wzEligibleIdSet.has(id)) return;
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [wzEligibleIdSet],
  );

  const onEnterWzSelection = useCallback(() => {
    setWzError(null);
    setWzSelectionMode(true);
    setSelectedIds(new Set(wzEligibleOrders.map((o) => o.id)));
  }, [wzEligibleOrders]);

  const onCancelWzSelection = useCallback(() => {
    setWzSelectionMode(false);
    setSelectedIds(new Set());
    setWzError(null);
    setWzProgress(null);
    setGeneratingIds(new Set());
  }, []);

  const onConfirmWzSelection = useCallback(async () => {
    setWzError(null);
    const idsToRun = [...selectedIds].filter((id) => wzEligibleIdSet.has(id));
    if (idsToRun.length === 0) return;

    setGeneratingIds(new Set(idsToRun));
    const errors: string[] = [];
    const created: { id: string; number: string }[] = [];

    for (let i = 0; i < idsToRun.length; i += 1) {
      const id = idsToRun[i]!;
      setWzProgress({ current: i + 1, total: idsToRun.length });
      try {
        const doc = await generateWzM.mutateAsync({ orderId: id });
        created.push({ id: doc.id, number: doc.document_number ?? 'WZ' });
      } catch (e) {
        errors.push(e instanceof Error ? e.message : 'Nieznany błąd');
      }
      setGeneratingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }

    setWzProgress(null);
    setGeneratingIds(new Set());
    setWzSelectionMode(false);
    setSelectedIds(new Set());

    if (created.length > 0) {
      setWzCreatedDocs(created);
      if (errors.length > 0) setWzError(errors.join(' · '));
      return;
    }
    setWzError(errors.join(' · ') || 'Nie udało się wygenerować WZ');
  }, [selectedIds, wzEligibleIdSet, generateWzM]);

  const handleCardClick = useCallback(
    (customer: Customer) => {
      const customerOrders = ordersByCustomerId.get(customer.id) ?? [];
      // In WZ mode toggle all eligible orders for this customer
      if (wzSelectionMode && customerOrders.length > 0) {
        customerOrders.forEach((o) => { if (wzEligibleIdSet.has(o.id)) toggleSelect(o.id); });
        return;
      }
      // Single order → go directly to it; multiple or none → go to customer page
      if (customerOrders.length === 1) {
        navigate(`/orders/${customerOrders[0]!.id}`, { state: { from: location.pathname + location.search } });
      } else if (customerOrders.length > 1) {
        navigate(`/customers/${customer.id}?date=${encodeURIComponent(date)}`);
      } else if (canOrders) {
        navigate(`/orders/new?date=${encodeURIComponent(date)}&customer_id=${customer.id}`);
      }
    },
    [wzSelectionMode, ordersByCustomerId, wzEligibleIdSet, toggleSelect, navigate, date],
  );

  return (
    <>
    <div
      className={cn(
        'mx-auto flex w-full max-w-3xl lg:max-w-6xl flex-col gap-4 px-5 py-4',
        viewMode === 'all'
          ? allSummaryOpen
            ? 'pb-[calc(83px+min(55vh,24rem)+9rem+env(safe-area-inset-bottom))] md:pb-[calc(min(55vh,24rem)+9rem+env(safe-area-inset-bottom))]'
            : 'pb-[calc(83px+9rem+env(safe-area-inset-bottom))] md:pb-[calc(9rem+env(safe-area-inset-bottom))]'
          : daySummaryOpen
            ? 'pb-[calc(83px+min(55vh,24rem)+9rem+env(safe-area-inset-bottom))] md:pb-[calc(min(55vh,24rem)+9rem+env(safe-area-inset-bottom))]'
            : 'pb-[calc(83px+9rem+env(safe-area-inset-bottom))] md:pb-[calc(9rem+env(safe-area-inset-bottom))]',
      )}
    >
      {/* View mode toggle. Na telefonie na całą szerokość, żeby od razu było widać, który widok jest włączony. */}
      <div className={cn(
        'gap-1 rounded-2xl border border-slate-200 bg-white p-1',
        COMPACT_ALL_ORDERS_HEADER
          ? 'flex w-full p-1.5 max-md:mb-2 md:inline-flex md:w-auto md:self-start md:p-1'
          : 'inline-flex self-start',
      )}>
        <button
          type="button"
          aria-pressed={viewMode === 'day'}
          onClick={() => setViewMode('day')}
          className={cn(
            'rounded-xl px-4 text-sm font-medium transition-colors',
            COMPACT_ALL_ORDERS_HEADER ? 'flex-1 py-2.5 md:flex-none md:py-1.5' : 'py-1.5',
            viewMode === 'day'
              ? 'bg-primary text-white'
              : 'text-slate-600 hover:bg-slate-50',
          )}
        >
          Widok dzienny
        </button>
        <button
          type="button"
          aria-pressed={viewMode === 'all'}
          onClick={() => setViewMode('all')}
          className={cn(
            'rounded-xl px-4 text-sm font-medium transition-colors',
            COMPACT_ALL_ORDERS_HEADER ? 'flex-1 py-2.5 md:flex-none md:py-1.5' : 'py-1.5',
            viewMode === 'all'
              ? 'bg-primary text-white'
              : 'text-slate-600 hover:bg-slate-50',
          )}
        >
          Wszystkie otwarte
        </button>
      </div>
      {viewMode === 'all' && !COMPACT_ALL_ORDERS_HEADER && (
        <p className="px-1 text-xs text-slate-500">
          Szkice, potwierdzone i w realizacji — ostatnie 60 dni i przyszłe. Bez anulowanych i zafakturowanych. Grupowane według daty dostawy.
        </p>
      )}

      {viewMode === 'all' && (
        <AllOrdersView
          orders={openOrders}
          isPending={openOrdersPending}
          onRefetch={() => void openOrdersRefetch()}
          onOrderClick={(id) => navigate(`/orders/${id}`, { state: { from: location.pathname + location.search } })}
          canOrders={canOrders ?? false}
          onNewOrder={() => navigate(`/orders/new?date=${encodeURIComponent(todayIso())}`)}
          summaryOpen={allSummaryOpen}
          onSummaryOpenChange={setAllSummaryOpen}
        />
      )}

      {viewMode === 'day' && (
        <>
          <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
            {deliveryEnabled && wzSelectionMode ? (
              <>
                {wzProgress && generatingIds.size > 0 ? (
                  <span className="text-xs text-slate-500" role="status" aria-live="polite">
                    WZ ({wzProgress.current}/{wzProgress.total})…
                  </span>
                ) : null}
                <button
                  type="button"
                  className="px-1 py-1 text-sm font-medium text-slate-600 hover:underline disabled:opacity-40"
                  disabled={generatingIds.size > 0}
                  onClick={onCancelWzSelection}
                >
                  Anuluj
                </button>
                <Button
                  type="button"
                  size="sm"
                  className={actionBtn}
                  disabled={selectedIds.size === 0 || generatingIds.size > 0}
                  loading={generatingIds.size > 0 && !wzProgress}
                  onClick={() => void onConfirmWzSelection()}
                >
                  Utwórz WZ ({selectedIds.size})
                </Button>
              </>
            ) : (
              <>
                {deliveryEnabled && vanRoutesEnabled && (
                  <button
                    type="button"
                    className="inline-flex items-center px-1 py-1 text-sm font-medium text-slate-700 hover:underline"
                    onClick={() => navigate('/van-routes')}
                  >
                    <span className="lg:hidden">Trasy</span>
                    <span className="hidden lg:inline">Trasy Vana</span>
                  </button>
                )}
                {deliveryEnabled && productionEnabled && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 px-1 py-1 text-sm font-medium text-orange-800 hover:underline"
                    onClick={() => navigate(`/production/orders?date_from=${date}&date_to=${date}`)}
                  >
                    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
                      <path d="M3 21h18M6 21V10l4 2V10l4 2V9l5 2v10" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span className="lg:hidden">Produkcja</span>
                    <span className="hidden lg:inline">Produkcja dnia</span>
                  </button>
                )}
                {deliveryEnabled && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 px-1 py-1 text-sm font-medium text-slate-700 hover:underline disabled:opacity-40"
                    disabled={wzEligibleOrders.length === 0}
                    onClick={onEnterWzSelection}
                  >
                    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
                      <path d="M7 3h8l5 5v13a1 1 0 01-1 1H7a1 1 0 01-1-1V4a1 1 0 011-1z" strokeLinejoin="round" />
                      <path d="M15 3v6h6M8 13h8M8 17h5" strokeLinecap="round" />
                    </svg>
                    Generuj WZ
                  </button>
                )}
                {canOrders && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 px-1 py-1 text-sm font-medium text-primary hover:underline"
                    onClick={() => navigate(`/orders/new?date=${encodeURIComponent(date)}`)}
                  >
                    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                      <path d="M12 5v14M5 12h14" strokeLinecap="round" />
                    </svg>
                    Nowe zamówienie
                  </button>
                )}
              </>
            )}
          </div>

          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-bold tracking-tight text-slate-900">Wybierz sklep</h1>
                <button
                  type="button"
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-300 text-xs font-semibold text-slate-500 md:hidden"
                  aria-expanded={dayScopeInfoOpen}
                  aria-label="Zamówienia według daty dostawy"
                  onClick={() => setDayScopeInfoOpen((open) => !open)}
                >
                  i
                </button>
              </div>
              <p className="mt-1 hidden text-xs text-slate-500 md:block">Zamówienia według daty dostawy</p>
              {dayScopeInfoOpen && (
                <p className="mt-1 text-xs text-slate-500 md:hidden">Zamówienia według daty dostawy.</p>
              )}
            </div>
          </div>

          <section className={cn('relative rounded-2xl border border-slate-200 bg-white md:rounded-3xl', dayFilterOpen && 'z-30')}>
            <div className="overflow-hidden rounded-t-2xl border-b border-primary/15 bg-primary/5 px-4 py-3 md:rounded-t-3xl md:px-5">
              <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary" aria-hidden>
                    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
                      <rect x="4" y="5" width="16" height="15" rx="2" />
                      <path d="M8 3v4M16 3v4M4 10h16" strokeLinecap="round" />
                    </svg>
                  </span>
                  <p className="text-sm font-semibold text-slate-900">Data dostawy:</p>
                </div>
                <div className="rounded-full border-2 border-primary bg-white px-1">
                  <OrderDayDateNav date={date} onChange={handleDateChange} />
                </div>
              </div>
            </div>

            <div className="p-4 md:p-5">
              <div className="hidden flex-wrap items-center gap-2 md:flex">
                {PILLS.filter((p) => !(['has_wz', 'no_wz'] as FilterPill[]).includes(p.key) || (deliveryEnabled && canManageDelivery)).map((p) => {
                  const count = customers.filter((c) => customerMatchesDayPill(c, p.key, ordersByCustomerId, wzByOrderId)).length;
                  const active = pill === p.key;
                  return (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => setPill(p.key)}
                      className={cn(
                        'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-2xl border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
                        active
                          ? 'border-primary bg-primary text-white'
                          : 'border-slate-200 bg-white text-slate-700',
                      )}
                    >
                      {p.label}
                      <span className={cn('rounded-full px-1.5 py-0.5 text-xs font-semibold tabular-nums', active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600')}>
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="relative md:hidden">
                <label htmlFor="day-orders-status" className="mb-1.5 block text-sm font-medium text-slate-800">Pokaż</label>
                <button
                  id="day-orders-status"
                  ref={dayFilterButtonRef}
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={dayFilterOpen}
                  onClick={() => setDayFilterOpen((open) => !open)}
                  className="select-pill flex w-full items-center justify-between text-left"
                >
                  <span className="flex items-center gap-1.5">
                    <span>{PILLS.find((p) => p.key === pill)?.label}</span>
                    <span className="font-semibold tabular-nums text-primary">
                      {customers.filter((c) => customerMatchesDayPill(c, pill, ordersByCustomerId, wzByOrderId)).length}
                    </span>
                  </span>
                  <svg className={cn('h-4 w-4 text-slate-500 transition-transform', dayFilterOpen && 'rotate-180')} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                    <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                <AnchoredMenu open={dayFilterOpen} anchorRef={dayFilterButtonRef} label="Pokaż">
                    {PILLS.filter((p) => !(['has_wz', 'no_wz'] as FilterPill[]).includes(p.key) || (deliveryEnabled && canManageDelivery)).map((p) => {
                      const count = customers.filter((c) => customerMatchesDayPill(c, p.key, ordersByCustomerId, wzByOrderId)).length;
                      const active = pill === p.key;
                      return (
                        <li key={p.key} role="option" aria-selected={active}>
                          <button
                            type="button"
                            onClick={() => { setPill(p.key); setDayFilterOpen(false); }}
                            className={cn(
                              'flex w-full items-center justify-between px-3 py-2.5 text-left text-sm text-slate-900',
                              active ? 'bg-primary/10 font-medium' : 'hover:bg-slate-50',
                            )}
                          >
                            <span>{p.label}</span>
                            <span className="font-semibold tabular-nums text-primary">{count}</span>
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
                    <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                    <input
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Szukaj sklepu…"
                      aria-label="Szukaj sklepu po nazwie"
                      className="field-ios w-full pl-9"
                    />
                  </div>
                </div>
              </div>
            </div>
          </section>

          {wzError && (
            <div className="rounded-2xl border border-destructive/35 bg-destructive/5 px-4 py-3 text-sm text-destructive" role="alert">
              {wzError}
            </div>
          )}

          {customersError && (
            <div className="flex flex-col gap-3 rounded-2xl bg-destructive/5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between" role="alert">
              <p className="text-sm text-destructive">Nie udało się załadować listy sklepów</p>
              <Button type="button" variant="outline" size="sm" onClick={() => { void customersRefetch(); void ordersRefetch(); }}>
                Spróbuj ponownie
              </Button>
            </div>
          )}

          {showLoading && (
            <div className="flex flex-col items-center gap-3 py-10" aria-busy="true" role="status">
              <span className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-hidden />
              <span className="text-sm text-muted-foreground">Ładowanie…</span>
            </div>
          )}

          {!showLoading && !customersError && customers.length === 0 && (
            <p className="py-10 text-center text-sm text-muted-foreground">Brak aktywnych sklepów.</p>
          )}

          {!showLoading && !customersError && customers.length > 0 && filtered.length === 0 && (
            <p className="py-10 text-center text-sm text-muted-foreground">Brak sklepów dla wybranego filtra.</p>
          )}

          {!showLoading && !customersError && grouped.length > 0 && (
            <motion.div
              className="space-y-5"
              variants={listVariants}
              initial="hidden"
              animate="show"
              key={`${date}-${pill}-${search}`}
            >
              {grouped.map(([letter, rows]) => (
                <section key={letter} aria-label={`Sklepy — ${letter}`}>
                  <h2 className="mb-2 px-1 text-sm font-semibold text-slate-500">
                    {letter}
                  </h2>
                  <ul className="flex flex-col gap-2">
                    {rows.map((customer) => {
                      const customerOrders = ordersByCustomerId.get(customer.id) ?? [];
                      const primaryOrder = customerOrders[0] ?? null;
                      const isSelected = customerOrders.some((o) => selectedIds.has(o.id));
                      const isGenerating = customerOrders.some((o) => generatingIds.has(o.id));
                      return (
                        <motion.li key={customer.id} variants={rowVariants}>
                          <CustomerShopRow
                            customer={customer}
                            orders={customerOrders}
                            primaryOrder={primaryOrder}
                            wzByOrderId={wzByOrderId}
                            zwByOrderId={zwByOrderId}
                            wzSelectionMode={wzSelectionMode}
                            wzEligibleIdSet={wzEligibleIdSet}
                            isSelected={isSelected}
                            isGenerating={isGenerating}
                            onSelect={primaryOrder ? () => customerOrders.forEach((o) => { if (wzEligibleIdSet.has(o.id)) toggleSelect(o.id); }) : undefined}
                            onClick={() => handleCardClick(customer)}
                            onAddOrder={canOrders ? () => navigate(`/orders/new?date=${encodeURIComponent(date)}&customer_id=${customer.id}`) : undefined}
                          />
                        </motion.li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </motion.div>
          )}

          <OrdersDaySummary orders={orders} onExpandedChange={setDaySummaryOpen} />
        </>
      )}

    </div>

    {wzCreatedDocs.length > 0 && createPortal(
      <>
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="fixed inset-0 z-[200] bg-foreground/30 backdrop-blur-sm"
          onClick={() => setWzCreatedDocs([])}
          aria-hidden
        />
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-labelledby="wz-bulk-success-title"
          initial={{ opacity: 0, scale: 0.95, y: 12 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ type: 'spring', damping: 28, stiffness: 320 }}
          className="fixed left-1/2 top-1/2 z-[210] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl bg-card shadow-[0_8px_32px_rgba(0,0,0,0.18)]"
        >
          <div className="px-5 pb-2 pt-6 text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100">
              <svg className="h-6 w-6 text-emerald-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} aria-hidden>
                <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <h2 id="wz-bulk-success-title" className="text-[17px] font-semibold text-foreground">
              {wzCreatedDocs.length === 1 ? 'Wygenerowano WZ' : `Wygenerowano ${wzCreatedDocs.length} WZ`}
            </h2>
          </div>
          <ul className="mx-5 mb-1 mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {wzCreatedDocs.map((doc) => (
              <li key={doc.id} className="flex items-center justify-between px-3 py-2.5">
                <span className="text-[14px] font-semibold text-primary">{doc.number}</span>
                <button
                  type="button"
                  onClick={() => navigate(`/delivery/${doc.id}`)}
                  className="text-[13px] font-medium text-slate-500 hover:text-primary hover:underline"
                >
                  Otwórz →
                </button>
              </li>
            ))}
          </ul>
          <div className="flex flex-col gap-1 p-3 pt-2">
            <button
              type="button"
              disabled={isPrintingWz}
              onClick={async () => {
                setIsPrintingWz(true);
                try {
                  const previews = await Promise.all(wzCreatedDocs.map((d) => deliveryService.fetchPreview(d.id)));
                  openMultiWZPrintWindow(previews, workflowSettings);
                } finally {
                  setIsPrintingWz(false);
                }
              }}
              className="w-full rounded-xl bg-primary py-3 text-[15px] font-semibold text-primary-foreground disabled:opacity-60"
            >
              {isPrintingWz ? 'Pobieranie…' : 'Drukuj WZ'}
            </button>
            <button
              type="button"
              onClick={() => { navigate('/documents/wz', { state: { newWzIds: wzCreatedDocs.map((d) => d.id) } }); setWzCreatedDocs([]); }}
              className="w-full rounded-xl border border-primary/30 py-3 text-[15px] font-semibold text-primary"
            >
              Przejdź do dokumentów WZ
            </button>
            <button
              type="button"
              onClick={() => setWzCreatedDocs([])}
              className="w-full rounded-xl py-3 text-[15px] font-medium text-slate-500"
            >
              Zostań na zamówieniach
            </button>
          </div>
        </motion.div>
      </>,
      document.body,
    )}
    </>
  );
}

/* ─── Shared item row ───────────────────────────────────────────── */

function ItemRow({ item }: { item: OrderItem }) {
  const unit = (item.product_unit || 'szt.').trim();
  return (
    <li
      className={cn(
        'min-w-0 py-1 text-sm flex flex-nowrap items-baseline gap-2',
        'sm:grid sm:grid-cols-[minmax(0,1fr)_5.5rem_8rem] sm:gap-x-4',
      )}
    >
      <span className="min-w-0 flex-1 truncate text-slate-600">{item.product_name}</span>
      <div className="flex shrink-0 items-baseline justify-end gap-2 sm:contents">
        <span className="w-[4rem] shrink-0 text-right tabular-nums text-slate-600 sm:w-auto">
          {formatOrderLineQuantityWithUnit(item.quantity, unit)}
        </span>
        <span className="min-w-[4.875rem] shrink-0 text-right font-semibold tabular-nums text-slate-900 sm:min-w-0">
          {formatMoneyGrossLocal(item.line_total_gross)}
        </span>
      </div>
    </li>
  );
}

/* ─── Multi-order product list with per-order groups + totals ───── */

function MultiOrderItemList({
  orders,
  wzByOrderId,
}: {
  orders: Order[];
  wzByOrderId: Map<string, DeliveryDocument[]>;
}) {
  // Aggregate all items across orders by product_id for the totals row
  const totalsMap = new Map<string, { name: string; unit: string; qty: number; gross: number }>();
  for (const order of orders) {
    for (const item of order.items) {
      const existing = totalsMap.get(item.product_id);
      const qty = parseFloat(String(item.quantity)) || 0;
      const gross = parseFloat(String(item.line_total_gross)) || 0;
      if (existing) {
        existing.qty += qty;
        existing.gross += gross;
      } else {
        totalsMap.set(item.product_id, {
          name: item.product_name,
          unit: (item.product_unit || 'szt.').trim(),
          qty,
          gross,
        });
      }
    }
  }
  const totals = [...totalsMap.values()];
  const grandTotal = totals.reduce((s, t) => s + t.gross, 0);

  return (
    <div className="flex flex-col gap-3">
      {orders.map((order, idx) => (
        <Link
          key={order.id}
          to={`/orders/${order.id}`}
          className="block rounded-xl bg-[#F2F2F7] px-3 py-2.5 transition-colors hover:bg-slate-200/60 active:bg-slate-200"
          onClick={(e) => e.stopPropagation()}
        >
          <p className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-sm font-semibold text-primary">
              {order.order_number ?? `Zamówienie ${idx + 1}`}
            </span>
            {(wzByOrderId.get(order.id) ?? []).map((wz) => (
              <span key={wz.id} className="text-xs font-medium text-emerald-700">
                {wz.document_number ?? 'WZ'}
              </span>
            ))}
            {order.status === 'cancelled' && (
              <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-600">
                Anulowane
              </span>
            )}
          </p>
          <ul className="space-y-1">
            {order.items.map((item, i) => (
              <ItemRow key={item.id ?? `${item.product_id}-${i}`} item={item} />
            ))}
          </ul>
        </Link>
      ))}

      <section className="border-t border-slate-200 pt-3">
        <p className="mb-1 text-sm font-semibold text-slate-800">Razem</p>
        <ul className="space-y-1">
          {totals.map((t) => (
            <li
              key={t.name}
              className={cn(
                'flex min-w-0 flex-nowrap items-baseline gap-2 py-0.5 text-sm',
                'sm:grid sm:grid-cols-[minmax(0,1fr)_5.5rem_8rem] sm:gap-x-4',
              )}
            >
              <span className="min-w-0 flex-1 truncate text-slate-600">{t.name}</span>
              <div className="flex shrink-0 items-baseline justify-end gap-2 sm:contents">
                <span className="w-[4rem] shrink-0 text-right tabular-nums text-slate-600 sm:w-auto">
                  {Number.isInteger(t.qty) ? t.qty : t.qty.toFixed(2)} {t.unit}
                </span>
                <span className="min-w-[4.875rem] shrink-0 text-right font-semibold tabular-nums text-slate-900 sm:min-w-0">
                  {formatMoneyGrossLocal(t.gross)}
                </span>
              </div>
            </li>
          ))}
        </ul>
        <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 border-t border-slate-200 pt-2.5 sm:grid-cols-[minmax(0,1fr)_5.5rem_8rem] sm:gap-x-4">
          <span className="text-sm font-semibold text-slate-900">Suma</span>
          <span className="hidden sm:block" aria-hidden />
          <span className="text-right text-base font-bold tabular-nums text-primary">{formatMoneyGrossLocal(grandTotal)}</span>
        </div>
      </section>
    </div>
  );
}

/* ─── Customer row card ─────────────────────────────────────────── */

import { ORDER_STATUS_LABELS_PL } from '@/constants/orderStatusPl';
import { orderStatusBadgeClassName } from '@/lib/order-utils';

function BuildingIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M4 21V8l8-4 8 4v13M9 21v-6h6v6M9 9h.01M15 9h.01M9 13h.01M15 13h.01"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CustomerShopRow({
  customer,
  orders,
  primaryOrder,
  wzByOrderId,
  zwByOrderId,
  wzSelectionMode,
  wzEligibleIdSet,
  isSelected,
  isGenerating,
  onSelect,
  onClick,
  onAddOrder,
}: CustomerShopRowProps) {
  const [expanded, setExpanded] = useState(false);
  const deliveryEnabled = useModuleGuard('delivery');
  const productionEnabled = useModuleGuard('production');
  const canManageDelivery = usePermission('can_manage_delivery');
  const hasOrder = orders.length > 0;
  const multipleOrders = orders.length > 1;
  const items = primaryOrder?.items ?? [];
  const isCompany = Boolean(customer.company_name?.trim() || customer.nip?.trim());
  const selectable = wzSelectionMode && hasOrder && orders.some((o) => wzEligibleIdSet.has(o.id));

  // WZ + ZW badge data
  const wzBadges = useMemo(() => {
    if (!hasOrder) return null;
    if (!multipleOrders && primaryOrder) {
      const wzDocs = wzByOrderId.get(primaryOrder.id) ?? [];
      const zwDocs = zwByOrderId.get(primaryOrder.id) ?? [];
      const showMissing = wzDocs.length === 0 && primaryOrder.status !== 'draft' && primaryOrder.status !== 'cancelled';
      return { type: 'single' as const, wzDocs, zwDocs, showMissing };
    }
    // Multiple orders — aggregate
    let totalWz = 0;
    let totalZw = 0;
    let missingWz = 0;
    for (const o of orders) {
      const wzDocs = wzByOrderId.get(o.id) ?? [];
      const zwDocs = zwByOrderId.get(o.id) ?? [];
      if (wzDocs.length > 0) totalWz += wzDocs.length;
      else if (o.status !== 'draft' && o.status !== 'cancelled') missingWz += 1;
      totalZw += zwDocs.length;
    }
    return { type: 'multi' as const, totalWz, totalZw, missingWz };
  }, [hasOrder, multipleOrders, primaryOrder, orders, wzByOrderId, zwByOrderId]);

  const orderTotalLabel = hasOrder
    ? formatMoneyGrossLocal(
        multipleOrders
          ? orders.reduce((sum, o) => sum + (parseFloat(String(o.total_gross)) || 0), 0)
          : primaryOrder!.total_gross,
      )
    : null;

  const toggleExpand = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation();
    if (items.length > 0) setExpanded((v) => !v);
  };

  return (
    <div
      className={cn(
        'w-full overflow-hidden rounded-2xl border border-slate-200 bg-white text-left transition-colors md:rounded-3xl',
        hasOrder && 'border-l-4',
        hasOrder && orderStatusLeftBorderClass(primaryOrder!.status),
      )}
    >
      {/* Main clickable row */}
      <div
        role="button"
        tabIndex={0}
        aria-label={`${customer.name}${hasOrder ? `, ${orders.length === 1 ? `zamówienie ${primaryOrder!.order_number}` : `${orders.length} zamówienia`}` : ', brak zamówienia'}`}
        className="flex w-full cursor-pointer gap-3 p-3.5 transition-colors hover:bg-surface-low/40 active:bg-surface-low/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
        onClick={onClick}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } }}
      >
        {/* Icon */}
        <div
          className={cn(
            'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl overflow-hidden',
            !customer.image_url && (isCompany ? 'bg-primary/10 text-primary' : 'bg-surface-low text-on-surface-variant'),
          )}
          aria-hidden
        >
          {customer.image_url ? (
            <img src={customer.image_url} alt="" className="h-full w-full object-cover" />
          ) : (
            <BuildingIcon className="h-4 w-4" />
          )}
        </div>

        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="text-sm font-medium text-slate-800">{customer.name}</p>
              {hasOrder && !multipleOrders && (
                <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', orderStatusBadgeClassName(primaryOrder!.status))}>
                  {ORDER_STATUS_LABELS_PL[primaryOrder!.status]}
                </span>
              )}
              {multipleOrders && (
                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                  {orders.length} zam.
                </span>
              )}
              {hasOrder && productionEnabled && (() => {
                const prodStatus = orders.some((o) => o.production_status === 'partial') ? 'partial'
                  : orders.some((o) => o.production_status === 'completed') ? 'completed'
                  : orders.some((o) => o.production_status === 'in_progress') ? 'in_progress' : null;
                if (!prodStatus) return null;
                return prodStatus === 'completed'
                  ? <span className="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-semibold text-green-700">Wyprodukowano</span>
                  : prodStatus === 'partial'
                  ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-700">Częściowo w prod.</span>
                  : <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-semibold text-blue-700">W produkcji</span>;
              })()}
            </div>

            {hasOrder && (
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                {!multipleOrders && primaryOrder?.order_number && (
                  <span>{primaryOrder.order_number}</span>
                )}
                {!multipleOrders && (
                  <span>· {items.length} poz.</span>
                )}
                {wzBadges && deliveryEnabled && canManageDelivery && (
                  <>
                    {wzBadges.type === 'single' && (
                      <>
                        {wzBadges.showMissing && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-700">Brak WZ</span>}
                        {wzBadges.wzDocs.map((wz) => <span key={wz.id} className={wz.status === 'draft' ? 'rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-700' : 'rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700'}>{wz.document_number ?? 'WZ'}{wz.status === 'draft' ? ' ⚠' : ''}</span>)}
                        {wzBadges.zwDocs.map((zw) => <span key={zw.id} className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">{zw.document_number ?? 'ZW'}</span>)}
                      </>
                    )}
                    {wzBadges.type === 'multi' && (
                      <>
                        {wzBadges.missingWz > 0 && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-700">{wzBadges.missingWz} bez WZ</span>}
                        {wzBadges.totalWz > 0 && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">{wzBadges.totalWz} WZ</span>}
                        {wzBadges.totalZw > 0 && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">{wzBadges.totalZw} ZW</span>}
                      </>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
          {orderTotalLabel && (
            <p className="shrink-0 pt-0.5 text-sm font-semibold tabular-nums text-slate-900">{orderTotalLabel}</p>
          )}
        </div>

        {/* Right: checkbox / spinner / add / expand toggle */}
        <div className="flex shrink-0 items-start gap-1 pt-0.5">
          {selectable ? (
            <span className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center">
              <input
                type="checkbox"
                className="h-5 w-5 shrink-0 rounded border-input text-primary accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                checked={isSelected}
                aria-checked={isSelected}
                aria-label={`Zaznacz zamówienie ${primaryOrder?.order_number ?? ''}`}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => { e.stopPropagation(); onSelect?.(); }}
              />
            </span>
          ) : isGenerating ? (
            <span
              className="mt-1 inline-flex h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-primary border-t-transparent"
              role="status"
              aria-label="Generowanie WZ…"
            />
          ) : (
            <>
              {orders.some((o) => o.items.length > 0) ? (
            <button
              type="button"
              aria-label={expanded ? 'Zwiń produkty' : 'Rozwiń produkty'}
              aria-expanded={expanded}
              onClick={toggleExpand}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') toggleExpand(e); }}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
            >
              <svg
                className={cn('h-4 w-4 transition-transform', expanded && 'rotate-180')}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                aria-hidden
              >
                <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
              ) : null}
            </>
          )}
        </div>
      </div>

      {/* Expandable product list */}
      <div
        className={cn(
          'overflow-hidden transition-[max-height] duration-300 ease-in-out',
          expanded ? 'max-h-[48rem]' : 'max-h-0',
        )}
        aria-hidden={!expanded}
      >
        <div className="border-t border-border/40 pb-3 pt-2 pl-2 pr-2 min-[425px]:pl-5 sm:px-3.5">
          <div className="flex gap-2 min-[425px]:gap-3 sm:gap-3">
            <div className="hidden w-11 shrink-0 self-stretch sm:block" aria-hidden />
            <div className="min-w-0 flex-1">
              {multipleOrders ? (
                <MultiOrderItemList orders={orders} wzByOrderId={wzByOrderId} />
              ) : (
                <ul className="space-y-1">
                  {items.map((item, i) => (
                    <ItemRow key={item.id ?? `${item.product_id}-${i}`} item={item} />
                  ))}
                </ul>
              )}
            </div>
            <div className="hidden w-11 shrink-0 self-stretch sm:block" aria-hidden />
          </div>
        </div>
      </div>

      {/* Dodaj zamówienie — dół karty po prawej */}
      {onAddOrder && hasOrder && !wzSelectionMode && (
        <div className="flex justify-end border-t border-border/30 px-3.5 py-2">
          <div className="relative group">
            <button
              type="button"
              aria-label="Dodaj zamówienie dla tego klienta"
              onClick={(e) => { e.stopPropagation(); onAddOrder(); }}
              className="flex items-center gap-1.5 rounded-full bg-primary/8 px-3 py-1 text-[12px] font-medium text-primary transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} aria-hidden>
                <path d="M12 5v14M5 12h14" strokeLinecap="round" />
              </svg>
              Nowe zamówienie
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface CustomerShopRowProps {
  customer: Customer;
  orders: Order[];
  primaryOrder: Order | null;
  wzByOrderId: Map<string, DeliveryDocument[]>;
  zwByOrderId: Map<string, DeliveryDocument[]>;
  wzSelectionMode: boolean;
  wzEligibleIdSet: Set<string>;
  isSelected: boolean;
  isGenerating: boolean;
  onSelect?: () => void;
  onClick: () => void;
  onAddOrder?: () => void;
}

function orderStatusLeftBorderClass(status: Order['status']): string {
  switch (status) {
    case 'confirmed':
    case 'delivered': return 'border-l-emerald-500';
    case 'draft': return 'border-l-amber-500';
    case 'in_preparation':
    case 'loaded':
    case 'in_delivery': return 'border-l-amber-500';
    case 'invoiced': return 'border-l-violet-500';
    case 'cancelled': return 'border-l-red-500';
    default: return 'border-l-muted-foreground/35';
  }
}

/** Single semantic badge for AllOrdersView cards — merges order status + production status into one pill. */
function orderSemanticBadge(order: Order, productionEnabled: boolean): { label: string; className: string } {
  const s = order.status;
  const ps = order.production_status;

  if (s === 'draft') return { label: 'Szkic', className: 'bg-slate-100 text-slate-500' };
  if (s === 'invoiced') return { label: 'Zafakturowane', className: 'bg-violet-100 text-violet-700' };
  if (s === 'cancelled') return { label: 'Anulowane', className: 'bg-red-100 text-red-600' };
  if (s === 'delivered') return { label: 'Dostarczone', className: 'bg-emerald-100 text-emerald-700' };

  // confirmed — differentiate by production stage (only when module enabled)
  if (s === 'confirmed') {
    if (productionEnabled) {
      if (ps === 'completed') return { label: 'Wyprodukowane', className: 'bg-green-100 text-green-700' };
      if (ps === 'partial') return { label: 'Częściowo', className: 'bg-amber-100 text-amber-700' };
      if (ps === 'in_progress') return { label: 'W produkcji', className: 'bg-blue-100 text-blue-700' };
    }
    return { label: 'Potwierdzone', className: 'bg-indigo-100 text-indigo-700' };
  }

  return { label: s, className: 'bg-slate-100 text-slate-500' };
}

const plnFmt = new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'PLN' });
function formatMoneyGrossLocal(value: string | number | null | undefined): string {
  const n = typeof value === 'string' ? parseFloat(value) : (value ?? 0);
  return Number.isFinite(n) ? plnFmt.format(n) : '—';
}

/* ─── All open orders view ──────────────────────────────────────── */

const dateFmt = new Intl.DateTimeFormat('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });
function formatDeliveryDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00');
  return dateFmt.format(d);
}

const shortDateFmt = new Intl.DateTimeFormat('pl-PL', { day: 'numeric', month: 'short' });
function formatShortDate(iso: string): string {
  return shortDateFmt.format(new Date(iso + 'T00:00:00'));
}

function isToday(iso: string): boolean {
  return iso === todayIso();
}

function orderCountPhrase(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  const noun =
    count === 1
      ? 'zamówienie'
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? 'zamówienia'
        : 'zamówień';
  return `${count} ${noun}`;
}

function formatActiveDateChip(groupBy: 'delivery' | 'production', from: string, to: string): string {
  const kind = groupBy === 'production' ? 'Produkcja' : 'Dostawa';
  if (from && to) return `${kind} ${formatShortDate(from)}–${formatShortDate(to)}`;
  if (from) return `${kind} od ${formatShortDate(from)}`;
  return `${kind} do ${formatShortDate(to)}`;
}

interface AllOrdersViewProps {
  orders: Order[];
  isPending: boolean;
  onRefetch: () => void;
  onOrderClick: (id: string) => void;
  canOrders: boolean;
  onNewOrder: () => void;
  summaryOpen: boolean;
  onSummaryOpenChange: (open: boolean) => void;
}

type OrderTabFilter = 'all' | 'production' | 'in_production' | 'delivery' | 'invoice';

const ORDER_TAB_FILTERS: { id: OrderTabFilter; label: string }[] = [
  { id: 'all', label: 'Wszystkie' },
  { id: 'production', label: 'Do produkcji' },
  { id: 'in_production', label: 'W produkcji' },
  { id: 'delivery', label: 'Do dostarczenia' },
  { id: 'invoice', label: 'Do zafakturowania' },
];

function countOrdersForTab(orders: Order[], tab: OrderTabFilter): number {
  if (tab === 'all') return orders.length;
  if (tab === 'production') return orders.filter((o) => o.status === 'confirmed' && !o.production_status).length;
  if (tab === 'in_production') return orders.filter((o) => o.status === 'confirmed' && (o.production_status === 'in_progress' || o.production_status === 'partial')).length;
  if (tab === 'delivery') return orders.filter((o) => o.status === 'confirmed' && o.production_status === 'completed' && !o.has_wz).length;
  return orders.filter((o) => o.status === 'delivered' && !o.has_active_invoice).length;
}

interface AllOrdersCompactHeaderProps {
  orderCount: number;
  productionEnabled: boolean;
  canOrders: boolean;
  onNewOrder: () => void;
  onOpenProduction: () => void;
  search: string;
  onSearchChange: (value: string) => void;
  dateChip: string | null;
  onClearDates: () => void;
  groupBy: 'delivery' | 'production';
  onGroupByChange: (value: 'delivery' | 'production') => void;
  tabFilter: OrderTabFilter;
  onTabFilterChange: (value: OrderTabFilter) => void;
  dateFiltered: Order[];
  dateRangeOpen: boolean;
  onDateRangeOpenChange: (open: boolean) => void;
  dateFrom: string;
  dateTo: string;
  onDateFromChange: (value: string) => void;
  onDateToChange: (value: string) => void;
}

function AllOrdersCompactHeader({
  orderCount,
  productionEnabled,
  canOrders,
  onNewOrder,
  onOpenProduction,
  search,
  onSearchChange,
  dateChip,
  onClearDates,
  groupBy,
  onGroupByChange,
  tabFilter,
  onTabFilterChange,
  dateFiltered,
  dateRangeOpen,
  onDateRangeOpenChange,
  dateFrom,
  dateTo,
  onDateFromChange,
  onDateToChange,
}: AllOrdersCompactHeaderProps) {
  const [searchOpen, setSearchOpen] = useState(search.trim().length > 0);
  const [scopeInfoOpen, setScopeInfoOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const statusButtonRef = useRef<HTMLButtonElement>(null);
  const dateKind = groupBy === 'production' ? 'Data produkcji' : 'Data dostawy';
  const searchVisible = searchOpen || search.trim().length > 0;
  const selectedTab = ORDER_TAB_FILTERS.find((tab) => tab.id === tabFilter) ?? ORDER_TAB_FILTERS[0];
  const selectedCount = countOrdersForTab(dateFiltered, selectedTab.id);
  const dateFieldClass = 'cursor-pointer rounded-2xl border border-slate-200 bg-white px-3 py-1.5 text-sm font-normal text-slate-900 shadow-none [color-scheme:light] focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30';
  return (
    <div className="flex flex-col gap-4">
      {(productionEnabled || canOrders) && (
        <div className="flex items-center justify-end gap-2">
          {productionEnabled && (
            <button
              type="button"
              onClick={onOpenProduction}
              className="inline-flex items-center gap-1.5 px-1 py-1 text-sm font-medium text-orange-800 hover:underline"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
                <path d="M3 21h18M6 21V10l4 2V10l4 2V9l5 2v10" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="lg:hidden">Produkcja</span>
              <span className="hidden lg:inline">Zleć produkcję</span>
            </button>
          )}
          {canOrders && (
            <button
              type="button"
              onClick={onNewOrder}
              className="inline-flex items-center gap-1.5 px-1 py-1 text-sm font-medium text-primary hover:underline"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                <path d="M12 5v14M5 12h14" strokeLinecap="round" />
              </svg>
              Nowe zamówienie
            </button>
          )}
        </div>
      )}

      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">Otwarte zamówienia</h1>
            <button
              type="button"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-300 text-xs font-semibold text-slate-500 md:hidden"
              aria-expanded={scopeInfoOpen}
              aria-label="Ostatnie 60 dni, bez anulowanych i zafakturowanych"
              onClick={() => setScopeInfoOpen((open) => !open)}
            >
              i
            </button>
          </div>
          <p className="mt-1 hidden text-xs text-slate-500 md:block">
            {orderCount > 0
              ? `${orderCountPhrase(orderCount)} · ostatnie 60 dni, bez anulowanych i zafakturowanych`
              : 'Brak otwartych zamówień · ostatnie 60 dni, bez anulowanych i zafakturowanych'}
          </p>
          {scopeInfoOpen && (
            <p className="mt-1 text-xs text-slate-500 md:hidden">Ostatnie 60 dni, bez anulowanych i zafakturowanych.</p>
          )}
        </div>
        <button
          type="button"
          aria-expanded={searchVisible}
          aria-label={searchVisible ? 'Zamknij szukanie' : 'Szukaj zamówień'}
          onClick={() => {
            if (searchVisible) {
              onSearchChange('');
              setSearchOpen(false);
              return;
            }
            setSearchOpen(true);
          }}
          className={cn(
            'flex h-9 w-9 shrink-0 items-center justify-center rounded-full',
            searchVisible ? 'bg-primary/10 text-primary' : 'bg-slate-100 text-slate-700',
          )}
        >
          <SearchIcon className="h-4 w-4" />
        </button>
      </div>

      {searchVisible && (
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="search"
            value={search}
            autoFocus
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Szukaj po kliencie lub numerze…"
            aria-label="Szukaj zamówień"
            className="field-ios w-full pl-9"
          />
        </div>
      )}

      <section className={cn('relative rounded-2xl border border-slate-200 bg-white md:rounded-3xl', statusOpen && 'z-30')}>
        <div className="overflow-hidden rounded-t-2xl border-b border-primary/15 bg-primary/5 px-4 py-3 md:rounded-t-3xl md:px-5">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-2.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary" aria-hidden>
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
                  <rect x="4" y="4" width="7" height="7" rx="1.5" />
                  <rect x="13" y="4" width="7" height="7" rx="1.5" />
                  <rect x="4" y="13" width="7" height="7" rx="1.5" />
                  <rect x="13" y="13" width="7" height="7" rx="1.5" />
                </svg>
              </span>
              <p className="text-sm font-semibold text-slate-900">Grupuj po dacie:</p>
            </div>
            <div className="grid grid-cols-2 gap-1 rounded-full border-2 border-primary bg-slate-200 p-1 md:inline-grid md:w-auto">
              <button
                type="button"
                aria-pressed={groupBy === 'delivery'}
                onClick={() => onGroupByChange('delivery')}
                className={cn(
                  'rounded-full px-3 py-2 text-sm font-medium transition-colors',
                  groupBy === 'delivery' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-700 hover:text-slate-900',
                )}
              >
                Dostawy
              </button>
              <button
                type="button"
                aria-pressed={groupBy === 'production'}
                onClick={() => onGroupByChange('production')}
                className={cn(
                  'rounded-full px-3 py-2 text-sm font-medium transition-colors',
                  groupBy === 'production' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-700 hover:text-slate-900',
                )}
              >
                Produkcji
              </button>
            </div>
          </div>
        </div>

        <div className="p-4 md:p-5">
        <div className="hidden flex-wrap items-center gap-2 md:flex">
          {ORDER_TAB_FILTERS.map((tab) => {
            const count = countOrdersForTab(dateFiltered, tab.id);
            const active = tabFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabFilterChange(tab.id)}
                className={cn(
                  'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-2xl border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
                  active
                    ? 'border-primary bg-primary text-white'
                    : 'border-slate-200 bg-white text-slate-700',
                )}
              >
                {tab.label}
                <span className={cn('rounded-full px-1.5 py-0.5 text-xs font-semibold tabular-nums', active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600')}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative md:hidden">
          <label htmlFor="all-orders-status" className="mb-1.5 block text-sm font-medium text-slate-800">Pokaż</label>
          <button
            id="all-orders-status"
            ref={statusButtonRef}
            type="button"
            aria-haspopup="listbox"
            aria-expanded={statusOpen}
            onClick={() => setStatusOpen((open) => !open)}
            className="select-pill flex w-full items-center justify-between text-left"
          >
            <span className="flex items-center gap-1.5">
              <span>{selectedTab.label}</span>
              <span className="font-semibold tabular-nums text-primary">{selectedCount}</span>
            </span>
            <svg className={cn('h-4 w-4 text-slate-500 transition-transform', statusOpen && 'rotate-180')} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
              <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <AnchoredMenu open={statusOpen} anchorRef={statusButtonRef} label="Pokaż">
              {ORDER_TAB_FILTERS.map((tab) => {
                const count = countOrdersForTab(dateFiltered, tab.id);
                const active = tabFilter === tab.id;
                return (
                  <li key={tab.id} role="option" aria-selected={active}>
                    <button
                      type="button"
                      onClick={() => { onTabFilterChange(tab.id); setStatusOpen(false); }}
                      className={cn(
                        'flex w-full items-center justify-between px-3 py-2.5 text-left text-sm text-slate-900',
                        active ? 'bg-primary/10 font-medium' : 'hover:bg-slate-50',
                      )}
                    >
                      <span>{tab.label}</span>
                      <span className="font-semibold tabular-nums text-primary">{count}</span>
                    </button>
                  </li>
                );
              })}
          </AnchoredMenu>
        </div>

        <div className="mt-4 hidden items-center gap-2 border-t border-slate-200 pt-3 lg:flex">
          <p className="whitespace-nowrap text-sm font-medium text-slate-800">
            Zakres dat
            <span className="ml-2 text-xs font-normal text-slate-500">{dateKind}</span>
          </p>
          <label htmlFor="all-orders-date-from-lg" className="text-sm font-medium text-slate-800">Od</label>
          <input
            id="all-orders-date-from-lg"
            type="date"
            value={dateFrom}
            onChange={(e) => onDateFromChange(e.target.value)}
            className={cn(dateFieldClass, 'w-40')}
          />
          <label htmlFor="all-orders-date-to-lg" className="text-sm font-medium text-slate-800">Do</label>
          <input
            id="all-orders-date-to-lg"
            type="date"
            value={dateTo}
            onChange={(e) => onDateToChange(e.target.value)}
            className={cn(dateFieldClass, 'w-40')}
          />
          {(dateFrom || dateTo) && (
            <button type="button" onClick={onClearDates} className="text-sm font-medium text-primary hover:underline">
              Wyczyść
            </button>
          )}
        </div>

        <div className="mt-4 border-t border-slate-100 pt-3 lg:hidden">
          <button
            type="button"
            aria-expanded={dateRangeOpen}
            aria-controls="all-orders-date-range"
            onClick={() => onDateRangeOpenChange(!dateRangeOpen)}
            className="flex w-full items-center justify-between text-sm font-medium text-slate-800"
          >
            Zakres dat
            <svg className={cn('h-4 w-4 shrink-0 text-slate-400 transition-transform', dateRangeOpen && 'rotate-180')} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
              <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          {dateChip && !dateRangeOpen && (
            <button
              type="button"
              onClick={onClearDates}
              className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1 text-sm font-medium text-slate-700"
              aria-label={`Wyczyść zakres: ${dateChip}`}
            >
              {dateChip}
              <svg className="h-3.5 w-3.5 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
              </svg>
            </button>
          )}
          {dateRangeOpen && (
            <div id="all-orders-date-range" className="mt-3">
              <p className="mb-3 text-xs text-slate-500">{dateKind}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="all-orders-date-from" className="mb-1.5 block text-sm font-medium text-slate-800">Od</label>
                  <input
                    id="all-orders-date-from"
                    type="date"
                    value={dateFrom}
                    onChange={(e) => onDateFromChange(e.target.value)}
                    className={cn(dateFieldClass, 'w-full')}
                  />
                </div>
                <div>
                  <label htmlFor="all-orders-date-to" className="mb-1.5 block text-sm font-medium text-slate-800">Do</label>
                  <input
                    id="all-orders-date-to"
                    type="date"
                    value={dateTo}
                    onChange={(e) => onDateToChange(e.target.value)}
                    className={cn(dateFieldClass, 'w-full')}
                  />
                </div>
              </div>
              {(dateFrom || dateTo) && (
                <button type="button" onClick={onClearDates} className="mt-3 text-sm font-medium text-primary hover:underline">
                  Wyczyść
                </button>
              )}
            </div>
          )}
        </div>
        </div>
      </section>
    </div>
  );
}

function AllOrderCard({
  order,
  groupBy,
  productionEnabled,
  expanded,
  onToggleExpand,
  onOrderClick,
}: {
  order: Order;
  groupBy: 'delivery' | 'production';
  productionEnabled: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onOrderClick: () => void;
}) {
  const badge = orderSemanticBadge(order, productionEnabled);

  // "Second date" — the date NOT used for grouping, shown only when different
  const secondDate = groupBy === 'delivery'
    ? (order.production_date && order.production_date !== order.delivery_date ? { label: 'prod.', date: order.production_date, cls: 'text-violet-600' } : null)
    : (order.delivery_date && order.delivery_date !== (order.production_date ?? order.delivery_date) ? { label: 'dost.', date: order.delivery_date, cls: 'text-blue-600' } : null);

  const hasWzOrInvoice = (order.wz_numbers?.length ?? 0) > 0 || (order.invoice_numbers?.length ?? 0) > 0;

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white md:rounded-3xl">
      <div className="flex items-center gap-2 px-4 py-3">
        {/* Main clickable area */}
        <button
          type="button"
          className="min-w-0 flex-1 text-left"
          onClick={onOrderClick}
        >
          {/* Line 1: customer name + semantic badge + draft-WZ warning */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-medium text-slate-900">{order.customer_name}</span>
            <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', badge.className)}>
              {badge.label}
            </span>
            {order.wz_numbers?.some((d) => d.status === 'draft') && (
              <svg className="h-4 w-4 text-amber-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} aria-label="Szkic WZ — wymaga uwagi">
                <path d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </div>
          {/* Line 2: production/delivery date — always visible */}
          {secondDate && (
            <div className="mt-0.5 text-[11px]">
              <span className={secondDate.cls}>· {secondDate.label} {formatShortDate(secondDate.date)}</span>
            </div>
          )}
        </button>

        {/* Right: amount + item count */}
        <div className="shrink-0 text-right">
          <p className="text-sm font-semibold tabular-nums text-slate-900">
            {formatMoneyGrossLocal(order.total_gross)}
          </p>
          <p className="text-[11px] tabular-nums text-muted-foreground">
            {order.items.length} poz.
          </p>
        </div>

        {/* Expand toggle — chevron down, rotates when open */}
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onToggleExpand(); }}
          aria-expanded={expanded}
          aria-label={expanded ? 'Zwiń szczegóły' : 'Rozwiń szczegóły'}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
        >
          <svg
            className={cn('h-4 w-4 transition-transform', expanded && 'rotate-180')}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden
          >
            <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      {/* Expandable details: meta row + product list */}
      {expanded && (
        <div className="border-t border-slate-100 px-4 py-2">
          {/* Meta: order number · second date · WZ · invoices */}
          <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11px]">
            {order.order_number && (
              <span className="text-muted-foreground">{order.order_number}</span>
            )}
            {order.wz_numbers?.map((d) => (
              <span key={d.id} className="contents">
                <Link
                  to={`/delivery/${d.id}`}
                  onClick={(e) => e.stopPropagation()}
                  className={d.status === 'draft'
                    ? 'rounded-full bg-amber-100 px-1.5 py-0.5 font-medium text-amber-700 hover:bg-amber-200'
                    : 'rounded-full bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 hover:bg-slate-200'}
                >
                  {d.number}
                  {d.status === 'draft' && (
                    <svg className="ml-0.5 inline h-3 w-3 text-amber-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} aria-label="szkic WZ">
                      <path d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                </Link>
                {d.corrections?.map((kor) => (
                  <Link key={kor.id} to={`/delivery/${kor.id}`} onClick={(e) => e.stopPropagation()} className="rounded-full bg-purple-100 px-1.5 py-0.5 font-medium text-purple-700 hover:bg-purple-200">{kor.number}</Link>
                ))}
              </span>
            ))}
            {order.invoice_numbers?.map((d) => (
              <Link key={d.id} to={`/invoices/${d.id}`} onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-0.5 rounded-full bg-violet-100 px-1.5 py-0.5 font-medium text-violet-700 hover:bg-violet-200">
                {d.number}
                {d.has_correction && <span className="ml-0.5 text-amber-500">KOR</span>}
              </Link>
            ))}
          </div>
          {order.items.length > 0 && (
            <ul className="flex flex-col divide-y divide-slate-50">
              {order.items.map((item) => (
                <ItemRow key={item.id} item={item} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function AllOrdersView({ orders, isPending, onRefetch, onOrderClick, canOrders, onNewOrder, summaryOpen, onSummaryOpenChange }: AllOrdersViewProps) {
  const productionEnabled = useModuleGuard('production');
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [tabFilter, setTabFilter] = useState<OrderTabFilter>('all');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [dateRangeOpen, setDateRangeOpen] = useState(false);
  const [groupBy, setGroupBy] = useState<'delivery' | 'production'>('delivery');
  const toggleExpanded = (id: string) =>
    setExpandedIds((prev) => { const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s; });

  const dateFiltered = useMemo(() => {
    if (!dateFrom && !dateTo) return orders;
    return orders.filter((o) => {
      const d = groupBy === 'production' ? (o.production_date ?? o.delivery_date) : o.delivery_date;
      if (dateFrom && d < dateFrom) return false;
      if (dateTo && d > dateTo) return false;
      return true;
    });
  }, [orders, dateFrom, dateTo, groupBy]);

  const tabFiltered = useMemo(() => {
    if (tabFilter === 'production') return dateFiltered.filter((o) => o.status === 'confirmed' && !o.production_status);
    if (tabFilter === 'in_production') return dateFiltered.filter((o) => o.status === 'confirmed' && (o.production_status === 'in_progress' || o.production_status === 'partial'));
    if (tabFilter === 'delivery') return dateFiltered.filter((o) =>
      o.status === 'confirmed' && o.production_status === 'completed' && !o.has_wz
    );
    if (tabFilter === 'invoice') return dateFiltered.filter((o) => o.status === 'delivered' && !o.has_active_invoice);
    return dateFiltered;
  }, [dateFiltered, tabFilter]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tabFiltered;
    return tabFiltered.filter(
      (o) =>
        o.customer_name.toLowerCase().includes(q) ||
        (o.order_number ?? '').toLowerCase().includes(q),
    );
  }, [tabFiltered, search]);

  // Client-side product summary — matches exactly what's shown in the list
  const summary = useMemo(() => {
    const map = new Map<string, { product_name: string; unit: string; total_quantity: number; total_gross: number }>();
    for (const order of filtered) {
      for (const item of order.items) {
        const key = item.product_id;
        const existing = map.get(key);
        const qty = parseFloat(String(item.quantity)) || 0;
        const gross = parseFloat(String(item.line_total_gross)) || 0;
        if (existing) {
          existing.total_quantity += qty;
          existing.total_gross += gross;
        } else {
          map.set(key, {
            product_name: item.product_name,
            unit: (item.product_unit || 'szt.').trim(),
            total_quantity: qty,
            total_gross: gross,
          });
        }
      }
    }
    return [...map.values()].sort((a, b) => a.product_name.localeCompare(b.product_name, 'pl'));
  }, [filtered]);

  // Group by delivery_date or production_date
  const groups = useMemo(() => {
    const map = new Map<string, Order[]>();
    for (const o of filtered) {
      const key = groupBy === 'production' ? (o.production_date ?? o.delivery_date) : o.delivery_date;
      const list = map.get(key) ?? [];
      list.push(o);
      map.set(key, list);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [filtered, groupBy]);

  if (isPending) {
    return (
      <div className="flex flex-col items-center gap-3 py-10" aria-busy="true" role="status">
        <span className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-hidden />
        <span className="text-sm text-muted-foreground">Ładowanie zamówień…</span>
      </div>
    );
  }

  return (
    <>
    <div className="flex flex-col gap-4">
      {COMPACT_ALL_ORDERS_HEADER ? (
        <AllOrdersCompactHeader
          orderCount={orders.length}
          productionEnabled={productionEnabled}
          canOrders={canOrders}
          onNewOrder={onNewOrder}
          onOpenProduction={() => {
            const from = dateFrom || todayIso();
            const to = dateTo || dateFrom || todayIso();
            navigate(`/production/orders?date_from=${from}&date_to=${to}`);
          }}
          search={search}
          onSearchChange={setSearch}
          dateChip={dateFrom || dateTo ? formatActiveDateChip(groupBy, dateFrom, dateTo) : null}
          onClearDates={() => { setDateFrom(''); setDateTo(''); }}
          groupBy={groupBy}
          onGroupByChange={setGroupBy}
          tabFilter={tabFilter}
          onTabFilterChange={setTabFilter}
          dateFiltered={dateFiltered}
          dateRangeOpen={dateRangeOpen}
          onDateRangeOpenChange={setDateRangeOpen}
          dateFrom={dateFrom}
          dateTo={dateTo}
          onDateFromChange={setDateFrom}
          onDateToChange={setDateTo}
        />
      ) : (
        <>
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold tracking-tight text-slate-900">Otwarte zamówienia</h1>
          <p className="mt-1 text-xs text-slate-500">
            {orders.length > 0 ? `${orders.length} zamówień ze wszystkich dni` : 'Brak otwartych zamówień'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {productionEnabled && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={actionBtnSecondary}
              onClick={() => {
                const from = dateFrom || todayIso();
                const to = dateTo || dateFrom || todayIso();
                navigate(`/production/orders?date_from=${from}&date_to=${to}`);
              }}
            >
              Produkcja
            </Button>
          )}
          {canOrders && (
            <Button type="button" size="sm" className={actionBtn} onClick={onNewOrder}>
              + Nowe zamówienie
            </Button>
          )}
        </div>
      </div>

      {/* Group-by toggle */}
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-slate-500">Grupuj po:</span>
        <div className="inline-flex gap-0.5 rounded-xl border border-slate-200 bg-slate-100 p-0.5">
          <button
            type="button"
            onClick={() => setGroupBy('delivery')}
            className={cn(
              'rounded-lg px-3 py-1 text-xs font-medium transition-colors',
              groupBy === 'delivery' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700',
            )}
          >
            Dacie dostawy
          </button>
          <button
            type="button"
            onClick={() => setGroupBy('production')}
            className={cn(
              'rounded-lg px-3 py-1 text-xs font-medium transition-colors',
              groupBy === 'production' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700',
            )}
          >
            Dacie produkcji
          </button>
        </div>
      </div>

      {/* Search */}
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Szukaj po kliencie lub numerze…"
          aria-label="Szukaj zamówień"
          className="field-ios w-full pl-9"
        />
      </div>

      {/* Date range filter */}
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs font-medium text-slate-500 whitespace-nowrap">
          {groupBy === 'production' ? 'Produkcja' : 'Dostawa'}:
        </span>
        <div className="flex items-center gap-1.5">
          <label className="text-xs font-medium text-slate-500 whitespace-nowrap">Od</label>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="date-pill"
            aria-label="Data dostawy od"
          />
        </div>
        <div className="flex items-center gap-1.5">
          <label className="text-xs font-medium text-slate-500 whitespace-nowrap">Do</label>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="date-pill"
            aria-label="Data dostawy do"
          />
        </div>
        {(dateFrom || dateTo) && (
          <button
            type="button"
            onClick={() => { setDateFrom(''); setDateTo(''); }}
            className="text-xs font-medium text-primary hover:underline"
          >
            Wyczyść
          </button>
        )}
      </div>

      {/* Tab filters */}
      <div className="flex flex-wrap gap-1.5">
        {ORDER_TAB_FILTERS.map((tab) => {
          const count = tab.id === 'all' ? dateFiltered.length
            : tab.id === 'production' ? dateFiltered.filter((o) => o.status === 'confirmed' && !o.production_status).length
            : tab.id === 'in_production' ? dateFiltered.filter((o) => o.status === 'confirmed' && (o.production_status === 'in_progress' || o.production_status === 'partial')).length
            : tab.id === 'delivery' ? dateFiltered.filter((o) => o.status === 'confirmed' && o.production_status === 'completed' && !o.has_wz).length
            : dateFiltered.filter((o) => o.status === 'delivered' && !o.has_active_invoice).length;
          const active = tabFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setTabFilter(tab.id)}
              className={cn(
                'flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                active
                  ? 'border-primary bg-primary text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50',
              )}
            >
              {tab.label}
              <span className={cn('rounded-full px-1.5 py-0.5 text-xs font-semibold', active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600')}>
                {count}
              </span>
            </button>
          );
        })}
      </div>
        </>
      )}

      {orders.length === 0 && (
        <div className="flex flex-col items-center gap-3 py-12 text-center">
          <p className="text-sm text-muted-foreground">Brak otwartych zamówień.</p>
          <Button type="button" variant="outline" size="sm" onClick={onRefetch}>
            Odśwież
          </Button>
        </div>
      )}

      {orders.length > 0 && filtered.length === 0 && (
        <p className="py-10 text-center text-sm text-muted-foreground">Brak wyników dla podanej frazy.</p>
      )}

      {groups.map(([dateIso, dateOrders]) => (
        <section key={dateIso}>
          <h2 className={cn(
            'mb-2 px-1 text-[13px] font-semibold capitalize flex items-center gap-2',
            isToday(dateIso) ? 'text-primary' : 'text-muted-foreground',
          )}>
            {formatDeliveryDate(dateIso)}
            {isToday(dateIso) && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] text-primary">dziś</span>}
            <span className={cn(
              'rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide',
              groupBy === 'production'
                ? 'bg-violet-50 text-violet-500'
                : 'bg-blue-50 text-blue-500',
            )}>
              {groupBy === 'production' ? 'produkcja' : 'dostawa'}
            </span>
          </h2>
          <ul className="flex flex-col gap-2">
            {dateOrders.map((order) => (
              <li key={order.id}>
                <AllOrderCard
                  order={order}
                  groupBy={groupBy}
                  productionEnabled={!!productionEnabled}
                  expanded={expandedIds.has(order.id)}
                  onToggleExpand={() => toggleExpanded(order.id)}
                  onOrderClick={() => onOrderClick(order.id)}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}

    </div>

    {/* Sticky summary — fixed above nav, mirrors OrdersDaySummary */}
    {orders.length > 0 && createPortal(
      <div className={cn('fixed bottom-[calc(83px+env(safe-area-inset-bottom))] left-0 right-0 z-40', 'md:bottom-0 md:left-64')}>
        <div className="overflow-hidden border-t border-slate-200 bg-white">

          {/* Toggle */}
          <button
            type="button"
            onClick={() => onSummaryOpenChange(!summaryOpen)}
            aria-expanded={summaryOpen}
            className="w-full text-left text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
          >
            <span className="mx-auto flex w-full max-w-3xl lg:max-w-6xl items-center justify-between gap-2 px-5 py-2.5">
              {dateFrom || dateTo ? `Zestawienie · data ${groupBy === 'production' ? 'produkcji' : 'dostawy'}` : 'Zestawienie produktów'}
              <svg className={cn('h-4 w-4 shrink-0 text-slate-400 transition-transform', summaryOpen && 'rotate-180')} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
          </button>

          {/* Expandable table — grows upward */}
          <div className={cn('overflow-hidden transition-[max-height] duration-300 ease-in-out', summaryOpen ? 'max-h-[min(55vh,24rem)]' : 'max-h-0')}>
            <div className="mx-auto max-h-[min(55vh,24rem)] w-full max-w-3xl lg:max-w-6xl overflow-auto border-t border-slate-200 px-5 pb-2 pt-3">
              {summary.length === 0 && <p className="py-2 text-center text-sm text-slate-500">Brak danych.</p>}
              {summary.length > 0 && (
                <>
                  <table className="w-full table-fixed border-separate border-spacing-0 text-sm">
                    <caption className="sr-only">Zestawienie produktów</caption>
                    <colgroup><col /><col className="w-[5rem]" /><col className="w-[36%]" /></colgroup>
                    <thead className="sr-only"><tr><th>Produkt</th><th>Ilość</th><th>Wartość</th></tr></thead>
                    <tbody className="divide-y divide-slate-100">
                      {summary.map((row) => (
                        <tr key={row.product_name}>
                          <td className="max-w-[1px] py-1.5 pr-2 text-left text-foreground">
                            <span className="block truncate" title={row.product_name}>{row.product_name}</span>
                          </td>
                          <td className="px-1.5 py-1.5 text-right tabular-nums text-foreground align-baseline">
                            {Number.isInteger(Number(row.total_quantity)) ? Number(row.total_quantity) : Number(row.total_quantity).toFixed(2)} {row.unit}
                          </td>
                          <td className="py-1.5 pl-1.5 text-right tabular-nums font-medium text-foreground align-baseline">
                            {formatMoneyGrossLocal(row.total_gross)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </div>
          </div>

          {/* Always-visible total */}
          <div className="border-t border-slate-200 bg-primary/5">
            <div className="mx-auto flex w-full max-w-3xl lg:max-w-6xl items-baseline justify-between gap-3 px-5 py-3">
              <span className="text-sm font-semibold text-slate-800">Suma</span>
              <span className="text-2xl font-bold tabular-nums tracking-tight text-primary">
                {formatMoneyGrossLocal(filtered.reduce((s, o) => s + (parseFloat(String(o.total_gross)) || 0), 0))}
              </span>
            </div>
          </div>

        </div>
      </div>,
      document.body,
    )}
    </>
  );
}
