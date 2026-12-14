import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ORDER_STATUS_LABELS_PL } from '@/constants/orderStatusPl';
import { isOrderCancellableStatus } from '@/lib/order-status-history';
import { orderStatusBadgeClassName } from '@/lib/order-utils';
import { useDeliveryByOrderQuery, useGenerateDeliveryForOrderMutation, usePatchDeliveryMutation, useSyncWzFromOrderMutation } from '@/query/use-delivery';
import {
  useApplyWzCorrectionMutation,
  useCancelOrderMutation,
  useConfirmOrderMutation,
  useDeleteOrderMutation,
  useOrderChangelogQuery,
  useOrderQuery,
  useUnblockOrderMutation,
  useUpdateOrderMutation,
} from '@/query/use-orders';
import { useWorkflowSettingsQuery } from '@/query/use-companies';
import { useAuth } from '@/context/AuthContext';
import { authStorage } from '@/services/api';
import { useModuleGuard } from '@/hooks/useModuleGuard';
import { usePermission } from '@/hooks/usePermission';
import { cn } from '@/lib/utils';
import { openOrderPrintWindow } from '@/lib/openOrderPrintWindow';
import type { DeliveryDocument, OrderItem } from '@/types';

const pln = new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'PLN' });
const plDate = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium' });

function money(value: string | number | null | undefined): string {
  const n = typeof value === 'string' ? parseFloat(value) : (value ?? 0);
  return Number.isFinite(n) ? pln.format(n as number) : '—';
}

function formatDate(s: string | null | undefined): string {
  if (!s) return '—';
  const d = new Date(s);
  return isNaN(d.getTime()) ? '—' : plDate.format(d);
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : 'Wystąpił błąd';
}

function itemCountLabel(n: number): string {
  if (n === 1) return '1 pozycja';
  if (n >= 2 && n <= 4) return `${n} pozycje`;
  return `${n} pozycji`;
}

/* ── Local editable line ────────────────────────────────────────── */
type EditLine = { item: OrderItem; quantity: number };

function buildEditLines(items: OrderItem[]): EditLine[] {
  return items.map((item) => ({
    item,
    quantity: parseFloat(String(item.quantity)) || 0,
  }));
}

/* ── Icons ─────────────────────────────────────────────────────── */
function PencilIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PrintIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path d="M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 14h12v8H6z" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ChevronLeftIcon() {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} aria-hidden>
      <path d="M5 12h14" strokeLinecap="round" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg className="h-[18px] w-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} aria-hidden>
      <path d="M12 5v14M5 12h14" strokeLinecap="round" />
    </svg>
  );
}

/* ── Item card ─────────────────────────────────────────────────── */
interface ItemCardProps {
  line: EditLine;
  isDraft: boolean;
  index: number;
  onQtyChange: (productId: string, delta: number) => void;
  onRemove: (productId: string) => void;
}

function ItemCard({ line, isDraft, index, onQtyChange, onRemove }: ItemCardProps) {
  const { item, quantity } = line;
  const unit = item.product_unit || 'szt.';
  const grossPerUnit = parseFloat(String(item.unit_price_gross)) || 0;
  const lineGross = grossPerUnit * quantity;
  const disc = parseFloat(String(item.discount_percent)) || 0;
  const hasDiscount = disc > 0;
  const lineGrossNoDisc = lineGross;
  const lineGrossAfterDisc = hasDiscount ? lineGross * (1 - disc / 100) : lineGross;
  const qtyDisplay = Number.isInteger(quantity) ? String(quantity) : quantity.toFixed(2);

  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.04 }}
      className="rounded-2xl bg-card p-4 shadow-[0_2px_12px_rgba(26,28,31,0.07)]"
    >
      {/* Top row: avatar + name + total */}
      <div className="flex items-start gap-3">
        <div
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-base font-semibold text-primary"
          aria-hidden
        >
          {(item.product_name ?? '?').charAt(0).toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <h4 className="truncate text-[15px] font-medium text-foreground">{item.product_name}</h4>
          <p className="text-[13px] text-muted-foreground">
            {money(item.unit_price_gross)} / {unit}
          </p>
          {hasDiscount && (
            <p className="mt-0.5 text-[12px] text-primary">Rabat: {disc}%</p>
          )}
        </div>
        <div className="shrink-0 text-right">
          <p className="text-[15px] font-semibold text-foreground">
            {money(hasDiscount ? lineGrossAfterDisc : lineGrossNoDisc)}
          </p>
          {hasDiscount && (
            <p className="text-[12px] text-muted-foreground line-through">{money(lineGrossNoDisc)}</p>
          )}
        </div>
      </div>

      {/* Bottom row */}
      <div className="mt-3 flex items-center justify-between border-t border-border/50 pt-3">
        {isDraft ? (
          /* Editable: trash + stepper */
          <>
            <motion.button
              whileTap={{ scale: 0.9 }}
              type="button"
              aria-label={`Usuń ${item.product_name}`}
              onClick={() => onRemove(item.product_id)}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-destructive/10 text-destructive"
            >
              <TrashIcon />
            </motion.button>
            <div className="flex items-center gap-3">
              <motion.button
                whileTap={{ scale: 0.9 }}
                type="button"
                aria-label="Zmniejsz ilość"
                onClick={() => onQtyChange(item.product_id, -1)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-secondary text-secondary-foreground"
              >
                <MinusIcon />
              </motion.button>
              <span className="min-w-[2.5rem] text-center text-[15px] font-semibold tabular-nums text-foreground">
                {qtyDisplay}
              </span>
              <motion.button
                whileTap={{ scale: 0.9 }}
                type="button"
                aria-label="Zwiększ ilość"
                onClick={() => onQtyChange(item.product_id, 1)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground"
              >
                <PlusIcon />
              </motion.button>
            </div>
          </>
        ) : (
          /* Read-only: just quantity */
          <span className="ml-auto text-[13px] text-muted-foreground">
            Ilość:{' '}
            <span className="font-semibold tabular-nums text-foreground">
              {qtyDisplay} {unit}
            </span>
          </span>
        )}
      </div>
    </motion.div>
  );
}

/* ── Delivery docs section ─────────────────────────────────────── */

const DELIVERY_STATUS_PL: Record<string, string> = {
  draft: 'Szkic',
  saved: 'Zapisano',
  in_transit: 'W drodze',
  delivered: 'Dostarczono',
  cancelled: 'Anulowano',
};

function deliveryStatusBadgeClass(status: string): string {
  switch (status) {
    case 'draft':     return 'bg-amber-100 text-amber-700';
    case 'saved':     return 'bg-emerald-50 text-emerald-700';
    case 'in_transit':return 'bg-blue-50 text-blue-700';
    case 'delivered': return 'bg-green-100 text-green-700';
    case 'cancelled': return 'bg-red-50 text-red-600';
    default:          return 'bg-muted text-muted-foreground';
  }
}

function TruckIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path d="M1 3h15v13H1zM16 8h4l3 3v5h-7V8z" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="5.5" cy="18.5" r="2.5" />
      <circle cx="18.5" cy="18.5" r="2.5" />
    </svg>
  );
}

function ReturnIcon() {
  return (
    <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path d="M9 14l-4-4 4-4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 10h11a4 4 0 010 8h-1" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ChevronRightSmall() {
  return (
    <svg className="h-4 w-4 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path d="M9 18l6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const plDateShort = new Intl.DateTimeFormat('pl-PL', { day: 'numeric', month: 'short' });
function shortDate(s: string | null | undefined): string {
  if (!s) return '—';
  const d = new Date(s);
  return isNaN(d.getTime()) ? '—' : plDateShort.format(d);
}

/* ── Change history ─────────────────────────────────────────────── */
const CHANGE_LABELS: Record<string, string> = {
  added: 'Dodano',
  removed: 'Usunięto',
  qty_changed: 'Zmiana ilości',
  price_changed: 'Zmiana ceny',
};

const plDateTime = new Intl.DateTimeFormat('pl-PL', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

function formatChangeLine(entry: { change_type: string; product_name: string; product_unit: string; quantity_before: string | null; quantity_after: string | null; unit_price_gross_before: string | null; unit_price_gross_after: string | null }): string {
  const unit = entry.product_unit ? ` ${entry.product_unit}` : '';
  switch (entry.change_type) {
    case 'added':    return `${entry.product_name}: dodano ${entry.quantity_after}${unit}`;
    case 'removed':  return `${entry.product_name}: usunięto (było ${entry.quantity_before}${unit})`;
    case 'qty_changed': return `${entry.product_name}: ${entry.quantity_before} → ${entry.quantity_after}${unit}`;
    case 'price_changed': return `${entry.product_name}: cena ${entry.unit_price_gross_before} → ${entry.unit_price_gross_after} zł`;
    default: return entry.product_name;
  }
}

function ChevronDownSmall() {
  return (
    <svg className="h-4 w-4 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ChevronUpSmall() {
  return (
    <svg className="h-4 w-4 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path d="M18 15l-6-6-6 6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ChangeHistorySection({ orderId }: { orderId: string }) {
  const [open, setOpen] = useState(false);
  const { data: entries, isLoading } = useOrderChangelogQuery(open ? orderId : undefined);

  return (
    <div className="overflow-hidden rounded-2xl bg-card shadow-[0_2px_12px_rgba(26,28,31,0.07)]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-5 py-4 text-[14px] font-medium text-foreground"
        aria-expanded={open}
      >
        <span>Historia zmian</span>
        {open ? <ChevronUpSmall /> : <ChevronDownSmall />}
      </button>

      {open && (
        <div className="border-t border-border/40 px-5 pb-4 pt-3">
          {isLoading && (
            <p className="text-[13px] text-muted-foreground">Ładowanie…</p>
          )}
          {!isLoading && (!entries || entries.length === 0) && (
            <p className="text-[13px] text-muted-foreground">Brak zapisanych zmian.</p>
          )}
          {entries && entries.length > 0 && (
            <ul className="space-y-3">
              {entries.map((entry) => (
                <li key={entry.id} className="border-b border-border/40 pb-3 last:border-0 last:pb-0">
                  <p className="text-[11px] text-muted-foreground">
                    {plDateTime.format(new Date(entry.changed_at))}
                    {entry.changed_by_name ? ` · ${entry.changed_by_name}` : ''}
                    {entry.change_type !== 'qty_changed' && (
                      <span className="ml-1 font-medium text-primary/80">
                        [{CHANGE_LABELS[entry.change_type] ?? entry.change_type}]
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-[13px] text-foreground">{formatChangeLine(entry)}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function OrderDeliveryDocs({ orderId, items }: { orderId: string; items?: OrderItem[] }) {
  const navigate = useNavigate();
  const { data: docs, isLoading } = useDeliveryByOrderQuery(orderId);
  const applyKorM = useApplyWzCorrectionMutation();

  const [korModal, setKorModal] = useState<{
    wzKorId: string;
    wzKorNumber: string;
    diff: Array<{ productName: string; productUnit: string; qtyBefore: number; qtyAfter: number }>;
    allZero: boolean;
  } | null>(null);
  const [korError, setKorError] = useState<string | null>(null);

  const wzDocs = docs?.filter((d) => d.document_type === 'WZ') ?? [];
  const totalZwCount = wzDocs.reduce((sum, wz) => sum + (wz.return_documents?.length ?? 0), 0);

  // Collect all WZ-KOR that haven't been applied to this order yet
  const pendingKors = wzDocs.flatMap((wz) =>
    (wz.corrections ?? []).filter((c) => !c.order_correction_applied && c.items && c.items.length > 0)
      .map((c) => ({ wz, kor: c }))
  );

  function openKorModal(wz: DeliveryDocument, kor: NonNullable<DeliveryDocument['corrections']>[number]) {
    const orderItems = items ?? [];
    const diff = (kor.items ?? []).map((korItem) => {
      const oi = orderItems.find((o) => o.product_name === korItem.product_name);
      const qtyBefore = oi ? parseFloat(String(oi.quantity)) : 0;
      const korQty = parseFloat(String(korItem.quantity_actual ?? korItem.quantity_planned ?? '0'));
      const qtyAfter = Math.max(qtyBefore - korQty, 0);
      return {
        productName: korItem.product_name,
        productUnit: korItem.product_unit,
        qtyBefore,
        qtyAfter,
      };
    });
    const allZero = diff.every((r) => r.qtyAfter === 0);
    setKorModal({
      wzKorId: kor.id,
      wzKorNumber: kor.document_number ?? kor.id.slice(0, 8),
      diff,
      allZero,
    });
    setKorError(null);
  }

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 px-1 py-3 text-[13px] text-muted-foreground">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-hidden />
        Ładowanie dokumentów…
      </div>
    );
  }

  return (
    <section aria-label="Dokumenty dostawy">
      <div className="mb-2 flex items-center gap-2 px-1">
        <TruckIcon />
        <h3 className="text-[13px] font-semibold uppercase tracking-wider text-muted-foreground">
          Dokumenty dostawy
        </h3>
        {wzDocs.length > 0 && (
          <span className="ml-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground">
            {wzDocs.length} WZ{totalZwCount > 0 ? ` · ${totalZwCount} ZW` : ''}
          </span>
        )}
      </div>

      {wzDocs.length === 0 ? (
        <p className="rounded-2xl bg-surface-card px-4 py-3 text-[13px] text-muted-foreground">
          Brak dokumentów WZ dla tego zamówienia.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {wzDocs.map((wz) => (
            <WzDocRow key={wz.id} wz={wz} onNavigate={() => navigate(`/delivery/${wz.id}`)} />
          ))}
        </div>
      )}

      {/* Pending WZ-KOR banners */}
      {pendingKors.map(({ wz, kor }) => (
        <div key={kor.id} className="mt-2 flex items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-amber-500" aria-hidden>⚠</span>
            <p className="text-[13px] text-amber-800">
              Korekta <span className="font-semibold">{kor.document_number ?? kor.id.slice(0, 8)}</span> nie została zastosowana do zamówienia.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openKorModal(wz, kor)}
            className="shrink-0 rounded-xl bg-amber-100 px-3 py-1.5 text-[12px] font-semibold text-amber-800 hover:bg-amber-200"
          >
            Zastosuj korektę
          </button>
        </div>
      ))}

      {/* Modal */}
      {korModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-apple-float">
            <h2 className="mb-1 text-base font-semibold text-slate-900">
              {korModal.allZero ? 'Anulować zamówienie?' : 'Zaktualizować zamówienie?'}
            </h2>
            <p className="mb-4 text-[13px] text-slate-500">
              {korModal.allZero
                ? `Korekta ${korModal.wzKorNumber} zeruje wszystkie pozycje. Zamówienie zostanie anulowane.`
                : `Korekta ${korModal.wzKorNumber} zmienia ilości na zamówieniu:`}
            </p>

            <div className="mb-4 overflow-hidden rounded-lg border border-slate-200">
              <div className="grid grid-cols-[1fr_72px_72px] bg-slate-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                <span>Produkt</span>
                <span className="text-right">Było</span>
                <span className="text-right text-rose-500">Będzie</span>
              </div>
              <div className="divide-y divide-slate-100">
                {korModal.diff.map((row, i) => (
                  <div key={i} className="grid grid-cols-[1fr_72px_72px] items-center px-3 py-2 text-[13px]">
                    <span className="truncate text-slate-700">{row.productName}</span>
                    <span className="text-right tabular-nums text-slate-400 line-through">
                      {row.qtyBefore} {row.productUnit}
                    </span>
                    <span className="text-right tabular-nums font-medium text-rose-700">
                      {row.qtyAfter} {row.productUnit}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {korError && <p className="mb-3 text-[13px] text-destructive">{korError}</p>}

            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={applyKorM.isPending}
                onClick={async () => {
                  setKorError(null);
                  try {
                    await applyKorM.mutateAsync({ orderId, wzKorId: korModal.wzKorId });
                    setKorModal(null);
                  } catch (e) {
                    setKorError(e instanceof Error ? e.message : 'Wystąpił błąd');
                  }
                }}
                className="rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-white hover:bg-primary/90 disabled:opacity-50"
              >
                {applyKorM.isPending
                  ? 'Zapisywanie…'
                  : korModal.allZero ? 'Tak, anuluj zamówienie' : 'Tak, zaktualizuj zamówienie'}
              </button>
              <button
                type="button"
                disabled={applyKorM.isPending}
                onClick={() => setKorModal(null)}
                className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Nie, zostaw bez zmian
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function WzDocRow({ wz, onNavigate }: { wz: DeliveryDocument; onNavigate: () => void }) {
  const zwDocs = wz.return_documents ?? [];
  const itemCount = wz.items.length;

  return (
    <div className="overflow-hidden rounded-2xl bg-surface-card shadow-soft">
      {/* WZ row */}
      <button
        type="button"
        onClick={onNavigate}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-low/40 active:bg-surface-low/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14px] font-semibold text-foreground">
              {wz.document_number ?? '—'}
            </span>
            <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', deliveryStatusBadgeClass(wz.status))}>
              {DELIVERY_STATUS_PL[wz.status] ?? wz.status}
            </span>
            {wz.locked_for_edit && (
              <span className="rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-700">
                Zafakturowane
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            {shortDate(wz.issue_date)} · {itemCount} {itemCount === 1 ? 'pozycja' : itemCount <= 4 ? 'pozycje' : 'pozycji'}
            {wz.driver_name ? ` · ${wz.driver_name}` : ''}
          </p>
        </div>
        <ChevronRightSmall />
      </button>

      {/* WZ-KOR sub-rows */}
      {(wz.corrections ?? []).map((kor) => (
        <Link
          key={kor.id}
          to={`/delivery/${kor.id}`}
          className="flex items-center gap-2 border-t border-border/40 bg-purple-50/60 px-4 py-2 hover:bg-purple-50 transition-colors"
        >
          <span className="text-[11px] font-bold text-purple-400">KOR</span>
          <span className="flex-1 text-[12px] font-medium text-purple-700">
            {kor.document_number ?? 'WZ-KOR'} · {shortDate(kor.issue_date)}
          </span>
          <ChevronRightSmall />
        </Link>
      ))}

      {/* ZW sub-rows */}
      {zwDocs.map((zw) => (
        <div
          key={zw.id}
          className="flex items-center gap-2 border-t border-border/40 bg-amber-50/60 px-4 py-2"
        >
          <ReturnIcon />
          <span className="flex-1 text-[12px] text-amber-800">
            {zw.document_number ?? 'ZW'} · {shortDate(zw.issue_date)}
          </span>
          <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', deliveryStatusBadgeClass(zw.status))}>
            {DELIVERY_STATUS_PL[zw.status] ?? zw.status}
          </span>
        </div>
      ))}
    </div>
  );
}

/* ── Page ──────────────────────────────────────────────────────── */
export function OrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const companyId = user?.current_company ?? '';
  const { data: workflowSettings } = useWorkflowSettingsQuery(companyId || undefined);
  const orderDatesEnabled = workflowSettings?.order_dates_enabled ?? false;
  const trackCrates = workflowSettings?.track_crates ?? false;
  const { data: order, isLoading, isError, error, refetch } = useOrderQuery(id, Boolean(id));
  const confirmM = useConfirmOrderMutation();
  const cancelM = useCancelOrderMutation();
  const deleteM = useDeleteOrderMutation();
  const unblockM = useUnblockOrderMutation();
  const generateWzM = useGenerateDeliveryForOrderMutation();
  const patchDeliveryM = usePatchDeliveryMutation();
  const syncWzM = useSyncWzFromOrderMutation();
  const updateM = useUpdateOrderMutation();
  const [actionError, setActionError] = useState<string | null>(null);
  const [printError, setPrintError] = useState<string | null>(null);
  const [wzDatePicker, setWzDatePicker] = useState<string | null>(null);
  const [showCancelDialog, setShowCancelDialog] = useState(false);
  const [showWzConfirmDialog, setShowWzConfirmDialog] = useState(false);
  const [wzCreated, setWzCreated] = useState<{ number: string; id: string } | null>(null);
  const [wzCratesDelivered, setWzCratesDelivered] = useState(0);
  const [wzCratesReturned, setWzCratesReturned] = useState(0);

  const isDraft = order?.status === 'draft';
  const canEdit =
    order?.status !== 'invoiced' && order?.status !== 'cancelled';

  // Order is invoiced but all invoices are corrected/cancelled — can be unblocked
  const canUnblock =
    order?.status === 'invoiced' && !order?.has_active_invoice;

  /* isEditing: draft is always in edit mode; other statuses toggle via button */
  const [isEditing, setIsEditing] = useState(false);

  /* ── WZ availability logic (B+C) ──────────────────────────────── */
  const { data: wzDocs } = useDeliveryByOrderQuery(id, order?.status === 'confirmed');
  const deliveryModuleEnabled = useModuleGuard('delivery');
  const canManageDelivery = usePermission('can_manage_delivery');

  const canGenerateWz = (() => {
    if (!deliveryModuleEnabled || !canManageDelivery) return false;
    if (order?.status !== 'confirmed') return false;
    if (isEditing) return false;
    const docs = wzDocs ?? [];

    // C: block if any WZ is currently active (draft or in_transit)
    const hasActiveWz = docs.some(
      (d) => d.document_type === 'WZ' && (d.status === 'draft' || d.status === 'in_transit'),
    );
    if (hasActiveWz) return false;

    // B: show if any order item has remaining undelivered quantity
    const coveredQty = new Map<string, number>();
    for (const doc of docs) {
      if (doc.document_type !== 'WZ' || doc.status === 'cancelled') continue;
      for (const item of doc.items) {
        const prev = coveredQty.get(item.product_id) ?? 0;
        coveredQty.set(item.product_id, prev + (parseFloat(String(item.quantity_planned)) || 0));
      }
    }
    const items = order?.items ?? [];
    if (items.length === 0) return false;
    return items.some((item) => {
      const ordered = parseFloat(String(item.quantity)) || 0;
      const covered = coveredQty.get(item.product_id) ?? 0;
      return ordered > covered;
    });
  })();

  /* Local editable lines */
  const [editLines, setEditLines] = useState<EditLine[]>([]);
  const [editDate, setEditDate] = useState('');
  const [editProductionDate, setEditProductionDate] = useState('');
  const [isDirty, setIsDirty] = useState(false);

  /* Sync edit lines when order loads / changes */
  useEffect(() => {
    if (order?.items) {
      setEditLines(buildEditLines(order.items));
      setIsDirty(false);
      /* stay in editing mode if user had it open */
    }
  }, [order?.items]);

  /* Sync editDate when order loads */
  useEffect(() => {
    if (order?.delivery_date) setEditDate(order.delivery_date);
    setEditProductionDate(order?.production_date ?? '');
  }, [order?.delivery_date, order?.production_date]);

  if (!authStorage.getAccessToken()) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  if (!id) return <Navigate to="/orders" replace />;

  const fromState = (location.state as { from?: string } | null)?.from;
  const backUrl = fromState ?? (order?.delivery_date ? `/orders?date=${order.delivery_date}` : '/orders');

  /* ── Edit handlers ───────────────────────────────────────────── */
  const handleQtyChange = (productId: string, delta: number) => {
    setEditLines((prev) =>
      prev.map((l) =>
        l.item.product_id === productId
          ? { ...l, quantity: Math.max(0, l.quantity + delta) }
          : l,
      ).filter((l) => l.quantity > 0),
    );
    setIsDirty(true);
  };

  const handleRemove = (productId: string) => {
    setEditLines((prev) => prev.filter((l) => l.item.product_id !== productId));
    setIsDirty(true);
  };

  const handleSaveChanges = async () => {
    if (!order) return;
    setActionError(null);
    try {
      await updateM.mutateAsync({
        id,
        body: {
          customer_id: order.customer_id,
          delivery_date: editDate || order.delivery_date,
          production_date: editProductionDate || null,
          shipment_date: null,
          items: editLines.map((l) => ({
            product_id: l.item.product_id,
            quantity: String(l.quantity),
            unit_price_net: String(l.item.unit_price_net),
            unit_price_gross: String(l.item.unit_price_gross),
            vat_rate: String(l.item.vat_rate),
            discount_percent: String(l.item.discount_percent),
          })),
        },
      });

      // Auto-sync any draft/saved WZ linked to this order
      const activeDraftWz = (wzDocs ?? []).filter(
        (d) => d.document_type === 'WZ' && (d.status === 'draft' || d.status === 'saved'),
      );
      for (const wz of activeDraftWz) {
        await syncWzM.mutateAsync(wz.id);
      }

      setIsDirty(false);
      setIsEditing(false);
    } catch (e) {
      setActionError(errMsg(e));
    }
  };

  /* ── Actions ─────────────────────────────────────────────────── */
  const onConfirm = async () => {
    setActionError(null);
    try { await confirmM.mutateAsync(id); }
    catch (e) { setActionError(errMsg(e)); }
  };

  const onCancel = async () => {
    setActionError(null);
    try {
      if (isDraft) {
        await deleteM.mutateAsync(id);
        const d = order?.delivery_date;
        navigate(d ? `/orders?date=${encodeURIComponent(d)}` : '/orders');
      } else {
        await cancelM.mutateAsync(id);
      }
    } catch (e) { setActionError(errMsg(e)); }
    finally { setShowCancelDialog(false); }
  };

  const onCreateWz = async (issueDate: string) => {
    setActionError(null);
    setShowWzConfirmDialog(false);
    try {
      const doc = await generateWzM.mutateAsync({ orderId: id!, issueDate });
      if (trackCrates && (wzCratesDelivered > 0 || wzCratesReturned > 0)) {
        await patchDeliveryM.mutateAsync({
          id: doc.id,
          data: { crates_delivered: wzCratesDelivered, crates_returned: wzCratesReturned },
        });
      }
      setWzCratesDelivered(0);
      setWzCratesReturned(0);
      setWzDatePicker(null);
      setWzCreated({ number: doc.document_number ?? 'WZ', id: doc.id });
    } catch (e) { setActionError(errMsg(e)); }
  };

  /* ── Totals (from local edit lines when editing, else from API) ── */
  const useLocalLines = isDraft || isEditing;
  const displayLines = useLocalLines
    ? editLines
    : (order?.items ?? []).map((item) => ({
        item,
        quantity: parseFloat(String(item.quantity)) || 0,
      }));

  const computedTotal = displayLines.reduce((sum, l) => {
    const gross = parseFloat(String(l.item.unit_price_gross)) || 0;
    const disc = parseFloat(String(l.item.discount_percent)) || 0;
    return sum + gross * l.quantity * (1 - disc / 100);
  }, 0);

  const computedSubtotal = displayLines.reduce((sum, l) => {
    const gross = parseFloat(String(l.item.unit_price_gross)) || 0;
    return sum + gross * l.quantity;
  }, 0);

  const totalGross = useLocalLines ? computedTotal : (parseFloat(String(order?.total_gross ?? 0)) || 0);
  const subtotalGross = useLocalLines ? computedSubtotal : (parseFloat(String(order?.subtotal_gross ?? 0)) || 0);
  const totalDiscount = subtotalGross - totalGross;

  return (
    <div className={cn(
      'flex min-h-screen flex-col bg-background',
      'pb-[calc(83px+7rem+env(safe-area-inset-bottom))] md:pb-36',
    )}>
      {/* Sticky header */}
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/95 backdrop-blur-xl">
        <div className="mx-auto max-w-3xl px-5 pb-4 pt-10">
          <div className="flex items-center gap-4">
            <motion.button
              whileTap={{ scale: 0.94 }}
              type="button"
              onClick={() => navigate(backUrl)}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-card shadow-[0_2px_8px_rgba(0,0,0,0.08)]"
              aria-label="Wróć"
            >
              <ChevronLeftIcon />
            </motion.button>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-[17px] font-semibold text-foreground">
                {order ? `Zamówienie — ${order.customer_name}` : 'Zamówienie'}
              </h1>
              {order && (
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', orderStatusBadgeClassName(order.status))}>
                    {ORDER_STATUS_LABELS_PL[order.status]}
                  </span>
                  <span className="text-[13px] text-muted-foreground">
                    {order.order_number} · zam. {formatDate(order.order_date)}
                  </span>
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {/* Anuluj zamówienie — next to Edytuj when cancellable */}
              {order && isOrderCancellableStatus(order.status) && !isEditing && (
                <motion.button
                  whileTap={{ scale: 0.94 }}
                  type="button"
                  onClick={() => setShowCancelDialog(true)}
                  disabled={cancelM.isPending}
                  className="flex h-10 items-center gap-1.5 rounded-full border border-destructive/40 bg-card px-3 text-[13px] font-medium text-destructive shadow-[0_2px_8px_rgba(0,0,0,0.08)] disabled:opacity-60"
                  aria-label="Anuluj zamówienie"
                >
                  <span>{cancelM.isPending ? '…' : 'Anuluj'}</span>
                </motion.button>
              )}
              {/* Edytuj button — non-draft editable orders only */}
              {order && canEdit && !isDraft && !isEditing && (
                <motion.button
                  whileTap={{ scale: 0.94 }}
                  type="button"
                  onClick={() => { setIsEditing(true); setActionError(null); }}
                  className="flex h-10 items-center gap-1.5 rounded-full bg-card px-3 shadow-[0_2px_8px_rgba(0,0,0,0.08)] text-[13px] font-medium text-foreground"
                  aria-label="Edytuj zamówienie"
                >
                  <PencilIcon />
                  <span>Edytuj</span>
                </motion.button>
              )}
              {/* Print */}
              {order && (
                <motion.button
                  whileTap={{ scale: 0.94 }}
                  type="button"
                  onClick={() => {
                    setPrintError(null);
                    const ok = openOrderPrintWindow(order);
                    if (!ok) setPrintError('Nie udało się otworzyć widoku drukowania.');
                  }}
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-card shadow-[0_2px_8px_rgba(0,0,0,0.08)]"
                  aria-label="Drukuj zamówienie"
                >
                  <PrintIcon />
                </motion.button>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Content */}
      <main className="mx-auto w-full max-w-3xl space-y-3 px-5 py-4">
        {isLoading && (
          <div className="flex justify-center py-16" aria-busy="true" role="status">
            <span className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-hidden />
          </div>
        )}

        {canUnblock && (
          <div className="flex items-start justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3" role="alert">
            <div>
              <p className="text-sm font-semibold text-amber-900">Faktura do tego zamówienia została w całości skorygowana</p>
              <p className="mt-0.5 text-xs text-amber-700">
                Możesz odblokować zamówienie i wystawić nową fakturę, anulować zamówienie lub zostawić jak jest.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void unblockM.mutateAsync(id)}
              disabled={unblockM.isPending}
              className="shrink-0 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-sm font-medium text-amber-900 hover:bg-amber-50 disabled:opacity-50"
            >
              {unblockM.isPending ? '…' : 'Odblokuj zamówienie'}
            </button>
          </div>
        )}

        {isError && !isLoading && (
          <div className="flex flex-col gap-2 rounded-2xl border border-destructive/40 bg-destructive/5 p-4" role="alert">
            <p className="text-sm text-destructive">{errMsg(error)}</p>
            <button type="button" onClick={() => void refetch()} className="self-start rounded-lg border border-border px-3 py-1.5 text-sm">
              Spróbuj ponownie
            </button>
          </div>
        )}

        {actionError && (
          <p className="rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive" role="alert">
            {actionError}
          </p>
        )}

        {printError && (
          <p className="rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive" role="alert">
            {printError}
          </p>
        )}

        {order && !isError && (
          <>
            <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100">
              {orderDatesEnabled && (
                <div className="flex items-center justify-between px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <svg className="h-4 w-4 shrink-0 text-violet-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                    </svg>
                    <span className="text-sm text-slate-600">Produkcja</span>
                  </div>
                  {(isDraft || isEditing) ? (
                    <input
                      type="date"
                      value={editProductionDate}
                      onChange={(e) => { setEditProductionDate(e.target.value); setIsDirty(true); }}
                      className="date-pill w-40 border-solid border-violet-200 bg-white"
                    />
                  ) : (
                    <span className="text-sm font-semibold text-violet-700">
                      {order?.production_date ? formatDate(order.production_date) : <span className="font-normal text-slate-300">—</span>}
                    </span>
                  )}
                </div>
              )}
              <div className="flex items-center justify-between px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <svg className="h-4 w-4 shrink-0 text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                  <span className="text-sm text-slate-600">Dostawa</span>
                </div>
                {(isDraft || isEditing) ? (
                  <input
                    type="date"
                    value={editDate}
                    onChange={(e) => { setEditDate(e.target.value); setIsDirty(true); }}
                    className="date-pill w-40 border-solid border-blue-200 bg-white"
                  />
                ) : (
                  <span className="text-sm font-semibold text-blue-700">
                    {order?.delivery_date ? formatDate(order.delivery_date) : <span className="font-normal text-slate-300">—</span>}
                  </span>
                )}
              </div>
            </div>

            <p className="px-1 text-[13px] text-muted-foreground">
              {itemCountLabel(displayLines.length)}
              {(isDraft || isEditing) && isDirty && (
                <span className="ml-2 text-amber-600">· niezapisane zmiany</span>
              )}
              {isEditing && !isDirty && (
                <span className="ml-2 text-amber-600">· tryb edycji</span>
              )}
            </p>

            {displayLines.map((l, i) => (
              <ItemCard
                key={l.item.product_id}
                line={l}
                isDraft={isDraft || isEditing}
                index={i}
                onQtyChange={handleQtyChange}
                onRemove={handleRemove}
              />
            ))}

            {displayLines.length === 0 && (
              <p className="py-10 text-center text-sm text-muted-foreground">Brak pozycji.</p>
            )}

            {/* Totals card — inline below items */}
            <div className="rounded-2xl bg-card px-5 py-4 shadow-[0_2px_12px_rgba(26,28,31,0.07)]">
              <div className="space-y-2">
                <div className="flex justify-between text-[14px]">
                  <span className="text-muted-foreground">Suma pozycji</span>
                  <span className="tabular-nums text-foreground">{money(subtotalGross)}</span>
                </div>
                {totalDiscount > 0.001 && (
                  <div className="flex justify-between text-[14px]">
                    <span className="text-primary">Rabaty</span>
                    <span className="tabular-nums text-primary">−{money(totalDiscount)}</span>
                  </div>
                )}
                <div className="flex items-baseline justify-between border-t border-border/60 pt-2">
                  <span className="text-[17px] font-semibold text-foreground">Razem brutto</span>
                  <span className="text-[22px] font-bold tabular-nums text-foreground">{money(totalGross)}</span>
                </div>
              </div>
            </div>
          </>
        )}

        {/* Delivery documents — WZ + ZW linked to this order */}
        {order && !isError && id && (
          <OrderDeliveryDocs orderId={id} items={order.items} />
        )}

        {/* Change history */}
        {order && !isError && id && (
          <ChangeHistorySection orderId={id} />
        )}
      </main>

      {/* Fixed bottom panel — actions only, no totals */}
      {order && !isError && (
        <motion.div
          initial={{ y: 80, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          className={cn(
            'fixed left-0 right-0 z-40 md:left-64',
            'bottom-[calc(96px+env(safe-area-inset-bottom))] md:bottom-4 md:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
          )}
        >
          <div className="mx-auto max-w-3xl px-5">
          <div className="rounded-2xl bg-card p-4 shadow-[0_-4px_32px_rgba(0,0,0,0.10)]">
            <div className="flex flex-col gap-2">

              {/* Save changes (editing + dirty) */}
              {((isDraft && isDirty) || (isEditing && isDirty)) && (
                <motion.button
                  whileTap={{ scale: 0.98 }}
                  type="button"
                  onClick={() => void handleSaveChanges()}
                  disabled={updateM.isPending || syncWzM.isPending}
                  className="w-full rounded-xl bg-primary py-3 text-[15px] font-semibold text-primary-foreground disabled:opacity-60"
                >
                  {syncWzM.isPending ? 'Aktualizacja WZ…' : updateM.isPending ? 'Zapisywanie…' : 'Zapisz zmiany'}
                </motion.button>
              )}

              {/* Done editing (non-dirty) */}
              {isEditing && !isDirty && (
                <motion.button
                  whileTap={{ scale: 0.98 }}
                  type="button"
                  onClick={() => setIsEditing(false)}
                  className="w-full rounded-xl bg-primary py-3 text-[15px] font-semibold text-primary-foreground"
                >
                  Gotowe
                </motion.button>
              )}

              {/* Discard edit changes */}
              {isEditing && isDirty && (
                <motion.button
                  whileTap={{ scale: 0.98 }}
                  type="button"
                  onClick={() => { setEditLines(buildEditLines(order.items)); setIsDirty(false); setIsEditing(false); }}
                  disabled={updateM.isPending}
                  className="w-full rounded-xl border border-border py-2.5 text-[14px] font-medium text-muted-foreground disabled:opacity-60"
                >
                  Anuluj zmiany
                </motion.button>
              )}

              {/* Confirm draft */}
              {isDraft && !isDirty && (
                <motion.button
                  whileTap={{ scale: 0.98 }}
                  type="button"
                  onClick={() => void onConfirm()}
                  disabled={confirmM.isPending || displayLines.length === 0}
                  className="w-full rounded-xl bg-primary py-3 text-[15px] font-semibold text-primary-foreground disabled:opacity-60"
                >
                  {confirmM.isPending ? 'Potwierdzanie…' : 'Potwierdź zamówienie'}
                </motion.button>
              )}

              {/* Generuj WZ */}
              {!isEditing && !isDraft && (
                <div className="flex flex-col gap-2">
                  {canGenerateWz && (
                    <label className="block rounded-xl border border-primary/20 bg-primary/5 px-3 py-2.5">
                      <span className="mb-1.5 block text-sm font-medium text-slate-800">Data WZ</span>
                      <input
                        type="date"
                        value={wzDatePicker ?? (order?.delivery_date ?? new Date().toISOString().slice(0, 10))}
                        onChange={(e) => setWzDatePicker(e.target.value)}
                        className="date-pill w-full border-solid border-slate-300 bg-white"
                      />
                    </label>
                  )}
                  <div className="flex gap-2">
                    {canGenerateWz && (
                      <motion.button
                        whileTap={{ scale: 0.98 }}
                        type="button"
                        onClick={() => { setWzCratesDelivered(0); setWzCratesReturned(0); setShowWzConfirmDialog(true); }}
                        disabled={generateWzM.isPending}
                        className="w-1/3 shrink-0 rounded-xl bg-primary py-3 text-[13px] font-semibold text-primary-foreground disabled:opacity-60"
                      >
                        {generateWzM.isPending ? 'WZ…' : 'Generuj WZ'}
                      </motion.button>
                    )}
                    <motion.button
                      whileTap={{ scale: 0.98 }}
                      type="button"
                      onClick={() => navigate(backUrl)}
                      className={cn(
                        'rounded-xl border border-border py-3 text-[14px] font-medium text-foreground',
                        canGenerateWz ? 'flex-1' : 'w-full',
                      )}
                    >
                      Wróć do zamówień
                    </motion.button>
                  </div>
                </div>
              )}

            </div>
          </div>
          </div>
        </motion.div>
      )}

      {/* FAB — nowe zamówienie dla tego samego klienta */}
      {order?.customer_id && (
        <button
          type="button"
          aria-label="Nowe zamówienie dla tego klienta"
          onClick={() => navigate(`/orders/new?date=${encodeURIComponent(order.delivery_date)}&customer_id=${order.customer_id}`)}
          className="fixed bottom-[calc(83px+1.25rem+env(safe-area-inset-bottom))] right-5 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-[0_4px_16px_rgba(88,86,214,0.4)] hover:bg-primary/90 active:scale-95 transition-transform md:bottom-8"
        >
          <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} aria-hidden>
            <path d="M12 5v14M5 12h14" strokeLinecap="round" />
          </svg>
        </button>
      )}

      {/* Cancel confirmation dialog */}
      {showCancelDialog && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="fixed inset-0 z-[200] bg-foreground/30 backdrop-blur-sm"
            onClick={() => setShowCancelDialog(false)}
            aria-hidden
          />
          <motion.div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="cancel-dialog-title"
            initial={{ opacity: 0, scale: 0.95, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ type: 'spring', damping: 28, stiffness: 320 }}
            className="fixed left-1/2 top-1/2 z-[210] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl bg-card shadow-[0_8px_32px_rgba(0,0,0,0.18)]"
          >
            <div className="px-5 pb-2 pt-5">
              <h2 id="cancel-dialog-title" className="text-[17px] font-semibold text-foreground">
                {isDraft ? 'Usunąć szkic?' : 'Anulować zamówienie?'}
              </h2>
              <p className="mt-1.5 text-[14px] leading-snug text-muted-foreground">
                {isDraft
                  ? 'Szkic zostanie trwale usunięty.'
                  : 'Zamówienie zostanie oznaczone jako anulowane. Tej operacji nie można cofnąć.'}
              </p>
            </div>
            <div className="flex flex-col gap-1 p-3">
              <button
                type="button"
                onClick={() => void onCancel()}
                disabled={cancelM.isPending || deleteM.isPending}
                className="w-full rounded-xl bg-destructive/10 py-3 text-[15px] font-semibold text-destructive disabled:opacity-60"
              >
                {(cancelM.isPending || deleteM.isPending)
                  ? '…'
                  : isDraft ? 'Usuń szkic' : 'Tak, anuluj zamówienie'}
              </button>
              <button
                type="button"
                onClick={() => setShowCancelDialog(false)}
                disabled={cancelM.isPending || deleteM.isPending}
                className="w-full rounded-xl py-3 text-[15px] font-semibold text-primary"
              >
                Zostań
              </button>
            </div>
          </motion.div>
        </>
      )}

      {/* WZ generate — confirm dialog */}
      {showWzConfirmDialog && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="fixed inset-0 z-[200] bg-foreground/30 backdrop-blur-sm"
            onClick={() => setShowWzConfirmDialog(false)}
            aria-hidden
          />
          <motion.div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="wz-confirm-title"
            initial={{ opacity: 0, scale: 0.95, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ type: 'spring', damping: 28, stiffness: 320 }}
            className="fixed left-1/2 top-1/2 z-[210] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl bg-card shadow-[0_8px_32px_rgba(0,0,0,0.18)]"
          >
            <div className="px-5 pb-2 pt-5">
              <h2 id="wz-confirm-title" className="text-[17px] font-semibold text-foreground">
                Generuj WZ?
              </h2>
              <p className="mt-1.5 text-[14px] leading-snug text-muted-foreground">
                Zostanie wygenerowany dokument WZ dla zamówienia{' '}
                <span className="font-medium text-foreground">{order?.order_number}</span>
                {' '}na datę{' '}
                <span className="font-medium text-foreground">
                  {formatDate(wzDatePicker ?? (order?.delivery_date ?? new Date().toISOString().slice(0, 10)))}
                </span>
                {displayLines.length > 0 && (
                  <> ({itemCountLabel(displayLines.length)})</>
                )}
                .
              </p>
              {trackCrates && (
                <div className="mt-4 grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-800">Wydano skrzynek</label>
                    <input
                      type="number"
                      min={0}
                      value={wzCratesDelivered || ''}
                      onChange={(e) => setWzCratesDelivered(Math.max(0, parseInt(e.target.value) || 0))}
                      placeholder="0"
                      className="field-ios w-full"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-800">Odebrano skrzynek</label>
                    <input
                      type="number"
                      min={0}
                      value={wzCratesReturned || ''}
                      onChange={(e) => setWzCratesReturned(Math.max(0, parseInt(e.target.value) || 0))}
                      placeholder="0"
                      className="field-ios w-full"
                    />
                  </div>
                </div>
              )}
            </div>
            <div className="flex flex-col gap-1 p-3">
              <button
                type="button"
                onClick={() => void onCreateWz(wzDatePicker ?? (order?.delivery_date ?? new Date().toISOString().slice(0, 10)))}
                disabled={generateWzM.isPending}
                className="w-full rounded-xl bg-primary py-3 text-[15px] font-semibold text-primary-foreground disabled:opacity-60"
              >
                {generateWzM.isPending ? 'Generowanie…' : 'Tak, generuj WZ'}
              </button>
              <button
                type="button"
                onClick={() => setShowWzConfirmDialog(false)}
                disabled={generateWzM.isPending}
                className="w-full rounded-xl py-3 text-[15px] font-semibold text-primary"
              >
                Anuluj
              </button>
            </div>
          </motion.div>
        </>
      )}

      {/* WZ generate — success dialog */}
      {wzCreated && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="fixed inset-0 z-[200] bg-foreground/30 backdrop-blur-sm"
            aria-hidden
          />
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="wz-success-title"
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
              <h2 id="wz-success-title" className="text-[17px] font-semibold text-foreground">
                WZ wygenerowany
              </h2>
              <p className="mt-1 text-[14px] text-muted-foreground">
                Dokument{' '}
                <span className="font-semibold text-foreground">{wzCreated.number}</span>
                {' '}został pomyślnie utworzony.
              </p>
            </div>
            <div className="flex flex-col gap-1 p-3 pt-4">
              <button
                type="button"
                onClick={() => navigate(`/delivery/${wzCreated.id}`)}
                className="w-full rounded-xl bg-primary py-3 text-[15px] font-semibold text-primary-foreground"
              >
                Otwórz {wzCreated.number}
              </button>
              <button
                type="button"
                onClick={() => { setWzCreated(null); navigate(backUrl); }}
                className="w-full rounded-xl py-3 text-[15px] font-semibold text-primary"
              >
                Wróć do zamówień
              </button>
            </div>
          </motion.div>
        </>
      )}
    </div>
  );
}
