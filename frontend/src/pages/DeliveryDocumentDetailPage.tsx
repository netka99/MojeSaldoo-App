import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { DELIVERY_STATUS_LABELS_PL } from '@/constants/deliveryStatusPl';
import { deliveryStatusBadgeClassName } from '@/pages/DeliveryDocumentsPage';
import {
  useAddReturnsMutation,
  useCancelPzMutation,
  useCompleteDeliveryMutation,
  useCompletePzMutation,
  useCreatePzKorMutation,
  useDeliveryQuery,
  useDeliveryPreviewQuery,
  usePatchDeliveryMutation,
  useSaveDeliveryMutation,
  useStartDeliveryMutation,
  useUpdateDeliveryLinesMutation,
} from '@/query/use-delivery';
import { useOrderQuery } from '@/query/use-orders';
import { useAllSuppliersQuery } from '@/query/use-suppliers';
import { useWorkflowSettingsQuery } from '@/query/use-companies';
import { productService } from '@/services/product.service';
import { customerService } from '@/services/customer.service';
import { warehouseService } from '@/services/warehouse.service';
import { deliveryService } from '@/services/delivery.service';
import { authStorage } from '@/services/api';
import { useAuth } from '@/context/AuthContext';
import { resolveCustomerIdFromSearch } from '@/lib/customer-picker-utils';
import { cn } from '@/lib/utils';
import { WzFoodLabelPrintModal } from '@/components/features/WzFoodLabelPrintModal';
import { AuditHistorySection } from '@/components/features/AuditHistorySection';
import type { DeliveryDocument, DeliveryItem, LinkedZWDocument, PendingReturnItem, PzKorPayload } from '@/types';
import type { Customer, Order, Product } from '@/types';

const plDate = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium' });

function formatIssueDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return '—';
  return plDate.format(d);
}

function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  return 'Wystąpił błąd';
}


type LineLabelInput = Pick<DeliveryItem, 'order_item_id' | 'product_id'> & {
  product_name?: string | null;
};

/** Resolve product label: API product_name, then order line, then short id (MM lines have null order_item_id). */
export function productLabelForDeliveryLine(order: Order | undefined, line: LineLabelInput): string {
  if (line.product_name?.trim()) return line.product_name.trim();
  if (line.order_item_id) {
    const oi = order?.items.find((i) => i.id === line.order_item_id);
    if (oi?.product_name) return oi.product_name;
    return line.order_item_id.slice(0, 8);
  }
  if (line.product_id) return `Produkt ${line.product_id.slice(0, 8)}…`;
  return '—';
}

type DeliveryLocationState = { fromVanLoading?: boolean };



/* ── Icons ─────────────────────────────────────────────────────── */
function ChevronLeftIcon() {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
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

function PencilIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" strokeLinecap="round" strokeLinejoin="round" />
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

/* ── WZ / PZ item card ──────────────────────────────────────────── */
interface WZItemCardProps {
  item: DeliveryItem;
  label: string;
  isEditing: boolean;
  editQty: number;
  editExpiry?: string;
  onQtyChange: (id: string, delta: number) => void;
  onExpiryChange?: (id: string, value: string) => void;
  onRemove: (id: string) => void;
  index: number;
  isPZ?: boolean;
}

function WZItemCard({ item, label, isEditing, editQty, editExpiry, onQtyChange, onExpiryChange, onRemove, index, isPZ }: WZItemCardProps) {
  const qtyActual =
    item.quantity_actual !== null && item.quantity_actual !== undefined && item.quantity_actual !== ''
      ? parseFloat(String(item.quantity_actual))
      : null;
  const qtyReturned = parseFloat(String(item.quantity_returned)) || 0;
  const displayQty = isEditing ? editQty : parseFloat(String(item.quantity_planned)) || 0;
  const qtyDisplay = Number.isInteger(displayQty) ? String(displayQty) : displayQty.toFixed(2);
  const unitCost = item.unit_cost != null ? parseFloat(String(item.unit_cost)) : null;

  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.04 }}
      className="rounded-2xl bg-card p-4 shadow-[0_2px_12px_rgba(26,28,31,0.07)]"
    >
      {/* Top row: avatar + name */}
      <div className="flex items-start gap-3">
        <div
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-base font-semibold text-primary"
          aria-hidden
        >
          {label.charAt(0).toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <h4 className="truncate text-[15px] font-medium text-foreground">{label}</h4>
          {!isEditing && (
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {isPZ ? 'Do przyjęcia:' : 'Zaplanowano:'}{' '}
              <span className="font-semibold tabular-nums text-foreground">{qtyDisplay} szt.</span>
            </p>
          )}
        </div>
      </div>

      {/* Bottom row */}
      <div className="mt-3 border-t border-border/50 pt-3">
        {isEditing ? (
          /* Editable: trash + stepper + expiry (PZ only) */
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <motion.button
                whileTap={{ scale: 0.9 }}
                type="button"
                aria-label={`Usuń ${label}`}
                onClick={() => onRemove(item.id)}
                className="flex h-8 w-8 items-center justify-center rounded-lg bg-destructive/10 text-destructive"
              >
                <TrashIcon />
              </motion.button>
              <div className="flex items-center gap-3">
                <motion.button
                  whileTap={{ scale: 0.9 }}
                  type="button"
                  aria-label="Zmniejsz ilość"
                  onClick={() => onQtyChange(item.id, -1)}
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
                  onClick={() => onQtyChange(item.id, 1)}
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground"
                >
                  <PlusIcon />
                </motion.button>
              </div>
            </div>
            {isPZ && onExpiryChange && (
              <div className="flex items-center gap-2">
                <label className="shrink-0 text-[12px] text-muted-foreground">Data ważności:</label>
                <input
                  type="date"
                  value={editExpiry ?? ''}
                  onChange={(e) => onExpiryChange(item.id, e.target.value)}
                  aria-label={`Data ważności — ${label}`}
                  className="h-8 flex-1 rounded-lg border border-border bg-background px-2 text-[13px] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </div>
            )}
          </div>
        ) : (
          /* Read-only: actual + returned + unit_cost if present */
          <div className="flex flex-wrap gap-x-4 gap-y-0.5">
            {qtyActual !== null && (
              <span className="text-[13px] text-muted-foreground">
                {isPZ ? 'Przyjęto:' : 'Faktyczne:'}{' '}
                <span className="font-semibold tabular-nums text-foreground">
                  {Number.isInteger(qtyActual) ? qtyActual : qtyActual.toFixed(2)} szt.
                </span>
              </span>
            )}
            {!isPZ && qtyReturned > 0 && (
              <span className="text-[13px] text-muted-foreground">
                Zwrot:{' '}
                <span className="font-semibold tabular-nums text-foreground">
                  {Number.isInteger(qtyReturned) ? qtyReturned : qtyReturned.toFixed(2)} szt.
                </span>
              </span>
            )}
            {isPZ && unitCost !== null && Number.isFinite(unitCost) && (
              <span className="text-[13px] text-muted-foreground">
                Cena netto:{' '}
                <span className="font-semibold tabular-nums text-foreground">
                  {unitCost.toFixed(2)} zł
                </span>
              </span>
            )}
          </div>
        )}
      </div>
    </motion.div>
  );
}

/* ── PZ items table (read-only) ─────────────────────────────────── */
interface PZItemsTableProps {
  items: DeliveryItem[];
}

function PZItemsTable({ items }: PZItemsTableProps) {
  const totalValue = items.reduce((sum, item) => {
    const cost = item.unit_cost != null ? parseFloat(String(item.unit_cost)) : null;
    const qty = item.quantity_actual != null && item.quantity_actual !== ''
      ? parseFloat(String(item.quantity_actual))
      : parseFloat(String(item.quantity_planned)) || 0;
    if (cost !== null && Number.isFinite(cost)) return sum + qty * cost;
    return sum;
  }, 0);

  const hasActual = items.some(
    (it) => it.quantity_actual != null && it.quantity_actual !== '',
  );
  const hasCost = items.some((it) => it.unit_cost != null && it.unit_cost !== '');
  const hasExpiry = items.some((it) => it.expiry_date != null && it.expiry_date !== '');

  return (
    <div className="rounded-2xl bg-card shadow-[0_2px_12px_rgba(26,28,31,0.07)] overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-b border-border/50 bg-muted/30">
              <th className="px-4 py-2.5 text-left font-medium text-muted-foreground w-8">Lp.</th>
              <th className="px-4 py-2.5 text-left font-medium text-muted-foreground">Produkt</th>
              <th className="px-3 py-2.5 text-center font-medium text-muted-foreground w-14">J.m.</th>
              <th className="px-3 py-2.5 text-right font-medium text-muted-foreground w-20">Ilość</th>
              {hasActual && (
                <th className="px-3 py-2.5 text-right font-medium text-muted-foreground w-24">Przyjęto</th>
              )}
              {hasCost && (
                <>
                  <th className="px-3 py-2.5 text-right font-medium text-muted-foreground w-28">Cena netto</th>
                  <th className="px-4 py-2.5 text-right font-medium text-muted-foreground w-28">Wartość netto</th>
                </>
              )}
              {hasExpiry && (
                <th className="px-3 py-2.5 text-right font-medium text-muted-foreground w-28">Data ważności</th>
              )}
            </tr>
          </thead>
          <tbody>
            {items.map((item, i) => {
              const cost = item.unit_cost != null ? parseFloat(String(item.unit_cost)) : null;
              const qtyPlanned = parseFloat(String(item.quantity_planned)) || 0;
              const qtyActual =
                item.quantity_actual != null && item.quantity_actual !== ''
                  ? parseFloat(String(item.quantity_actual))
                  : null;
              const qtyForValue = qtyActual ?? qtyPlanned;
              const lineValue = cost !== null && Number.isFinite(cost) ? qtyForValue * cost : null;

              const fmtQty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/\.?0+$/, ''));

              return (
                <tr key={item.id} className="border-b border-border/30 last:border-b-0 hover:bg-muted/20">
                  <td className="px-4 py-2.5 text-muted-foreground">{i + 1}</td>
                  <td className="px-4 py-2.5 font-medium text-foreground">
                    {item.product_name?.trim() || `Produkt ${item.product_id.slice(0, 8)}…`}
                  </td>
                  <td className="px-3 py-2.5 text-center text-muted-foreground">
                    {item.product_unit ?? '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-foreground">
                    {fmtQty(qtyPlanned)}
                  </td>
                  {hasActual && (
                    <td className="px-3 py-2.5 text-right tabular-nums text-foreground">
                      {qtyActual !== null ? fmtQty(qtyActual) : '—'}
                    </td>
                  )}
                  {hasCost && (
                    <>
                      <td className="px-3 py-2.5 text-right tabular-nums text-foreground">
                        {cost !== null && Number.isFinite(cost) ? `${cost.toFixed(2)} zł` : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums font-medium text-foreground">
                        {lineValue !== null ? `${lineValue.toFixed(2)} zł` : '—'}
                      </td>
                    </>
                  )}
                  {hasExpiry && (
                    <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                      {item.expiry_date ? item.expiry_date : '—'}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
          {hasCost && (
            <tfoot>
              <tr className="border-t border-border/50 bg-muted/30">
                <td colSpan={(hasActual ? 6 : 5) + (hasExpiry ? 1 : 0)} className="px-4 py-2.5 text-right text-[13px] font-semibold text-foreground">
                  Razem netto
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums text-[14px] font-bold text-foreground">
                  {totalValue.toFixed(2)} zł
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}


/* ── PZ Correction form ─────────────────────────────────────────── */
interface KorLineState {
  id: string;
  productName: string;
  unit: string | null;
  originalQty: string;
  originalCost: string;
  newQty: string;
  newCost: string;
}

interface PZKorFormProps {
  items: DeliveryItem[];
  onSubmit: (payload: PzKorPayload) => Promise<void>;
  onCancel: () => void;
  submitting: boolean;
}

function PZKorForm({ items, onSubmit, onCancel, submitting }: PZKorFormProps) {
  const [lines, setLines] = useState<KorLineState[]>(() =>
    items.map((it) => ({
      id: it.id,
      productName: it.product_name?.trim() || it.product_id.slice(0, 8),
      unit: it.product_unit ?? null,
      originalQty: String(it.quantity_actual ?? it.quantity_planned),
      originalCost: it.unit_cost != null ? String(it.unit_cost) : '',
      newQty: String(it.quantity_actual ?? it.quantity_planned),
      newCost: it.unit_cost != null ? String(it.unit_cost) : '',
    })),
  );
  const [formError, setFormError] = useState<string | null>(null);

  const update = (idx: number, patch: Partial<KorLineState>) =>
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));

  const changedCount = lines.filter((l) => {
    const qtyChanged = Math.abs(parseFloat(l.newQty) - parseFloat(l.originalQty)) > 0.0001;
    const costChanged = l.originalCost !== '' && Math.abs(parseFloat(l.newCost) - parseFloat(l.originalCost)) > 0.0001;
    return qtyChanged || costChanged;
  }).length;

  const handleSubmit = async () => {
    setFormError(null);
    const korItems = lines
      .filter((l) => {
        const qtyChanged = Math.abs(parseFloat(l.newQty) - parseFloat(l.originalQty)) > 0.0001;
        const costChanged = l.originalCost !== '' && Math.abs(parseFloat(l.newCost) - parseFloat(l.originalCost)) > 0.0001;
        return qtyChanged || costChanged;
      })
      .map((l) => {
        const qtyChanged = Math.abs(parseFloat(l.newQty) - parseFloat(l.originalQty)) > 0.0001;
        const costChanged = l.originalCost !== '' && Math.abs(parseFloat(l.newCost) - parseFloat(l.originalCost)) > 0.0001;
        return {
          delivery_item_id: l.id,
          new_quantity_actual: qtyChanged ? parseFloat(l.newQty).toFixed(3) : undefined,
          new_unit_cost: costChanged ? parseFloat(l.newCost).toFixed(4) : undefined,
        };
      });

    if (korItems.length === 0) {
      setFormError('Nie zmieniono żadnej wartości.');
      return;
    }
    await onSubmit({ items: korItems });
  };

  return (
    <div className="rounded-2xl border border-amber-400/50 bg-amber-50/60 dark:bg-amber-950/20 shadow-[0_2px_12px_rgba(26,28,31,0.07)] overflow-hidden">
      <div className="px-4 py-3 border-b border-amber-400/30">
        <p className="text-[14px] font-semibold text-amber-900 dark:text-amber-200">Korekta PZ</p>
        <p className="mt-0.5 text-[12px] text-amber-700 dark:text-amber-400">
          Zmień ceny lub ilości. Tylko zmodyfikowane pozycje trafią do dokumentu PZ-KOR.
        </p>
      </div>
      {formError && (
        <p className="px-4 py-2 text-xs text-destructive bg-destructive/5">{formError}</p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-b border-amber-400/30 bg-amber-100/40 dark:bg-amber-900/20">
              <th className="px-4 py-2 text-left font-medium text-amber-800 dark:text-amber-300">Produkt</th>
              <th className="px-3 py-2 text-center font-medium text-amber-800 dark:text-amber-300 w-12">J.m.</th>
              <th className="px-3 py-2 text-right font-medium text-amber-800 dark:text-amber-300 w-28">Ilość (była)</th>
              <th className="px-3 py-2 text-right font-medium text-amber-800 dark:text-amber-300 w-28">Ilość (korekta)</th>
              <th className="px-3 py-2 text-right font-medium text-amber-800 dark:text-amber-300 w-28">Cena (była)</th>
              <th className="px-4 py-2 text-right font-medium text-amber-800 dark:text-amber-300 w-28">Cena (korekta)</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, i) => {
              const qtyChanged = Math.abs(parseFloat(line.newQty) - parseFloat(line.originalQty)) > 0.0001;
              const costChanged = line.originalCost !== '' && Math.abs(parseFloat(line.newCost) - parseFloat(line.originalCost)) > 0.0001;
              return (
                <tr key={line.id} className={cn(
                  'border-b border-amber-400/20 last:border-b-0',
                  (qtyChanged || costChanged) && 'bg-amber-100/60 dark:bg-amber-900/30',
                )}>
                  <td className="px-4 py-2 font-medium text-foreground">{line.productName}</td>
                  <td className="px-3 py-2 text-center text-muted-foreground">{line.unit ?? '—'}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{line.originalQty}</td>
                  <td className="px-3 py-2">
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={line.newQty}
                      onChange={(e) => update(i, { newQty: e.target.value })}
                      className={cn(
                        'w-full rounded-lg border px-2 py-1 text-right text-[13px] tabular-nums focus:outline-none focus:ring-2 focus:ring-amber-400',
                        qtyChanged ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/40' : 'border-border bg-background',
                      )}
                    />
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                    {line.originalCost ? `${parseFloat(line.originalCost).toFixed(2)} zł` : '—'}
                  </td>
                  <td className="px-4 py-2">
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={line.newCost}
                      onChange={(e) => update(i, { newCost: e.target.value })}
                      placeholder="—"
                      className={cn(
                        'w-full rounded-lg border px-2 py-1 text-right text-[13px] tabular-nums placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-amber-400',
                        costChanged ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/40' : 'border-border bg-background',
                      )}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex gap-2 px-4 py-3 border-t border-amber-400/30">
        <button
          type="button"
          disabled={submitting || changedCount === 0}
          onClick={() => void handleSubmit()}
          title={changedCount === 0 ? 'Zmień co najmniej jedną wartość' : undefined}
          className="rounded-xl bg-amber-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {submitting ? 'Tworzenie korekty…' : changedCount === 0 ? 'Utwórz PZ-KOR (brak zmian)' : `Utwórz PZ-KOR (${changedCount} poz.)`}
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={onCancel}
          className="rounded-xl border border-border px-4 py-2 text-[13px] text-muted-foreground hover:bg-muted/60 disabled:opacity-50"
        >
          Anuluj
        </button>
      </div>
    </div>
  );
}

const RETURN_REASON_OPTIONS = [
  { value: '', label: 'Podaj powód (opcjonalnie)' },
  { value: 'Po terminie', label: 'Po terminie' },
  { value: 'Uszkodzone', label: 'Uszkodzone' },
  { value: 'Błąd zamówienia', label: 'Błąd zamówienia' },
  { value: 'Inne', label: 'Inne' },
];

/* ── Return items section (draft WZ only) ──────────────────────── */
interface ReturnItemsSectionProps {
  items: PendingReturnItem[];
  onChange: (items: PendingReturnItem[]) => void;
}

function ReturnItemsSection({ items, onChange }: ReturnItemsSectionProps) {
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<Product[]>([]);
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState(false);
  const searchRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const doSearch = (q: string) => {
    if (searchRef.current) clearTimeout(searchRef.current);
    if (!q.trim()) { setResults([]); setOpen(false); return; }
    setSearching(true);
    searchRef.current = setTimeout(async () => {
      try {
        const data = await productService.fetchList({ search: q.trim(), page_size: 20, is_active: true });
        setResults(data.results);
        setOpen(true);
      } catch {
        setResults([]);
      } finally {
        setSearching(false);
      }
    }, 300);
  };

  const addProduct = (product: Product) => {
    if (items.some((i) => i.product_id === product.id)) return; // already added
    onChange([...items, { product_id: product.id, product_name: product.name, quantity: '1', return_reason: '' }]);
    setSearch('');
    setResults([]);
    setOpen(false);
  };

  const remove = (productId: string) => onChange(items.filter((i) => i.product_id !== productId));

  const setQty = (productId: string, qty: string) =>
    onChange(items.map((i) => (i.product_id === productId ? { ...i, quantity: qty } : i)));

  const setReason = (productId: string, reason: string) =>
    onChange(items.map((i) => (i.product_id === productId ? { ...i, return_reason: reason } : i)));

  return (
    <div className="rounded-2xl bg-card shadow-[0_2px_12px_rgba(26,28,31,0.07)]">
      <div className="px-4 py-3.5">
        <h3 className="text-[14px] font-semibold text-foreground">Zwrot towaru od klienta</h3>
        <p className="mt-0.5 text-[12px] text-muted-foreground">
          Produkty oddawane przez klienta (np. z poprzedniego dnia). Zostaną zapisane jako dokument ZW przy zapisaniu WZ.
        </p>
      </div>

      {/* Product search */}
      <div className="relative border-t border-border/50 px-4 py-3">
        <input
          type="text"
          value={search}
          onChange={(e) => { setSearch(e.target.value); doSearch(e.target.value); }}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          placeholder="Szukaj produktu do zwrotu…"
          className="w-full rounded-xl border border-input bg-background px-3 py-2 text-[14px] placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        />
        {searching && (
          <span className="absolute right-7 top-1/2 -translate-y-1/2">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent block" />
          </span>
        )}
        {open && results.length > 0 && (
          <ul className="absolute left-4 right-4 z-50 mt-1 max-h-52 overflow-y-auto rounded-xl border border-border bg-card shadow-lg">
            {results.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onMouseDown={() => addProduct(p)}
                  className="w-full px-3 py-2 text-left text-[14px] hover:bg-muted/60"
                >
                  <span className="font-medium text-foreground">{p.name}</span>
                  <span className="ml-2 text-[12px] text-muted-foreground">{p.unit}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Added return lines */}
      {items.length > 0 && (
        <div className="border-t border-border/50 px-4 pb-4 pt-3 space-y-3">
          {items.map((item) => (
            <div key={item.product_id} className="flex flex-col gap-2 rounded-xl bg-muted/30 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex-1 text-[14px] font-medium text-foreground truncate">
                  {item.product_name ?? item.product_id.slice(0, 8)}
                </span>
                <button
                  type="button"
                  onClick={() => remove(item.product_id)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg bg-destructive/10 text-destructive"
                  aria-label="Usuń"
                >
                  <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} aria-hidden>
                    <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </div>
              <div className="flex gap-2">
                <div className="w-24">
                  <input
                    type="number"
                    min="0.01"
                    step="1"
                    value={item.quantity}
                    onChange={(e) => setQty(item.product_id, e.target.value)}
                    className="w-full rounded-lg border border-input bg-background px-2 py-1.5 text-[14px] tabular-nums focus:outline-none focus:ring-2 focus:ring-ring"
                    aria-label="Ilość"
                  />
                </div>
                <select
                  value={item.return_reason ?? ''}
                  onChange={(e) => setReason(item.product_id, e.target.value)}
                  className="flex-1 rounded-lg border border-input bg-background px-2 py-1.5 text-[13px] text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {RETURN_REASON_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── Linked ZW documents section ───────────────────────────────── */
type ZWItemEditState = {
  quantity_planned: string;
  return_reason: string;
};

/** zwItemEdits: zwDocId → itemId → edit state */
type ZWItemEditsMap = Record<string, Record<string, ZWItemEditState>>;

interface LinkedZWSectionProps {
  documents: LinkedZWDocument[];
  isEditing?: boolean;
  zwItemEdits?: ZWItemEditsMap;
  onZwItemChange?: (zwDocId: string, itemId: string, field: keyof ZWItemEditState, value: string) => void;
}

function LinkedZWSection({ documents, isEditing, zwItemEdits, onZwItemChange }: LinkedZWSectionProps) {
  if (documents.length === 0) return null;
  return (
    <div className="rounded-2xl border border-amber-400/50 bg-amber-50/60 dark:bg-amber-950/20 shadow-[0_2px_12px_rgba(26,28,31,0.07)]">
      <div className="px-4 py-3.5 border-b border-amber-400/30">
        <h3 className="text-[14px] font-semibold text-amber-900 dark:text-amber-200">
          Dokumenty zwrotu (ZW)
          {isEditing && <span className="ml-2 text-[12px] font-normal text-amber-600">· tryb edycji</span>}
        </h3>
        <p className="mt-0.5 text-[12px] text-amber-700 dark:text-amber-400">
          Zwroty przyjęte przy zapisywaniu tego WZ.
        </p>
      </div>
      {documents.map((zw) => (
        <div key={zw.id} className="px-4 py-3 border-b border-amber-400/20 last:border-b-0">
          <div className="flex items-center gap-2 mb-2">
            <span className="text-[13px] font-semibold text-amber-900 dark:text-amber-200">
              {zw.document_number?.trim() ? zw.document_number : `ZW ${zw.id.slice(0, 8)}`}
            </span>
            <span className="rounded-full bg-amber-100 dark:bg-amber-900/60 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
              {zw.status}
            </span>
          </div>
          {zw.items.length > 0 && (
            <ul className="space-y-2">
              {zw.items.map((item) => {
                const edit = zwItemEdits?.[zw.id]?.[item.id];
                return (
                  <li key={item.id}>
                    {isEditing && edit && onZwItemChange ? (
                      <div className="flex flex-col gap-1.5 rounded-xl bg-amber-100/60 dark:bg-amber-900/30 p-2.5">
                        <span className="text-[13px] font-medium text-amber-900 dark:text-amber-200 truncate">
                          {item.product_name ?? item.product_id.slice(0, 8)}
                        </span>
                        <div className="flex gap-2">
                          <div className="w-24">
                            <input
                              type="number"
                              min="0.01"
                              step="1"
                              value={edit.quantity_planned}
                              onChange={(e) => onZwItemChange(zw.id, item.id, 'quantity_planned', e.target.value)}
                              className="w-full rounded-lg border border-amber-300 bg-white dark:bg-amber-950/40 px-2 py-1.5 text-[13px] tabular-nums focus:outline-none focus:ring-2 focus:ring-amber-400"
                              aria-label="Ilość zwrotu"
                            />
                          </div>
                          <select
                            value={edit.return_reason}
                            onChange={(e) => onZwItemChange(zw.id, item.id, 'return_reason', e.target.value)}
                            className="flex-1 rounded-lg border border-amber-300 bg-white dark:bg-amber-950/40 px-2 py-1.5 text-[13px] text-muted-foreground focus:outline-none focus:ring-2 focus:ring-amber-400"
                          >
                            {RETURN_REASON_OPTIONS.map((o) => (
                              <option key={o.value} value={o.value}>{o.label}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2 text-[13px]">
                        <span className="text-amber-800 dark:text-amber-300 truncate">
                          {item.product_name ?? item.product_id.slice(0, 8)}
                        </span>
                        <span className="shrink-0 tabular-nums font-medium text-amber-900 dark:text-amber-200">
                          {String(item.quantity_planned)} szt.
                          {item.return_reason ? ` · ${item.return_reason}` : ''}
                        </span>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

/* ── Standalone WZ customer (no order) ─────────────────────────── */

function StandaloneWzCustomerSection({
  doc,
  locked,
}: {
  doc: DeliveryDocument;
  locked: boolean;
}) {
  const { user } = useAuth();
  const companyId = user?.current_company ?? '';
  const { data: workflowSettings } = useWorkflowSettingsQuery(companyId);
  const autoDeliver = workflowSettings?.auto_deliver_wz ?? false;
  const patchM = usePatchDeliveryMutation();
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [assignError, setAssignError] = useState<string | null>(null);

  const showPicker = !locked && doc.status === 'draft' && !doc.customer_name;

  const { data: customerData } = useQuery({
    queryKey: ['customers', 'wz-assign', companyId, customerSearch],
    queryFn: () => customerService.fetchList({ search: customerSearch || undefined, page_size: 50 }),
    enabled: Boolean(companyId) && showPicker,
  });
  const customers: Customer[] = customerData?.results ?? [];

  useEffect(() => {
    if (customerId) return;
    const resolved = resolveCustomerIdFromSearch('', customerSearch, customers);
    if (resolved) setCustomerId(resolved);
  }, [customerSearch, customers, customerId]);

  async function handleAssignCustomer() {
    const resolved = resolveCustomerIdFromSearch(customerId, customerSearch, customers);
    if (!resolved) {
      setAssignError('Wybierz klienta z listy lub wpisz dokładną nazwę.');
      return;
    }
    setAssignError(null);
    try {
      await patchM.mutateAsync({ id: doc.id, data: { to_customer_id: resolved } });
    } catch (e) {
      setAssignError(e instanceof Error ? e.message : 'Nie udało się zapisać klienta');
    }
  }

  if (doc.document_type !== 'WZ' || doc.order_id) return null;

  return (
    <div className="rounded-2xl bg-surface-card px-4 py-3 shadow-soft">
      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Odbiorca</p>
      {doc.customer_name ? (
        <p className="text-base font-semibold text-foreground">{doc.customer_name}</p>
      ) : showPicker ? (
        <div className="mt-2 space-y-2">
          <p className="text-sm text-muted-foreground">Nie przypisano klienta do tego WZ.</p>
          <input
            type="text"
            placeholder="Szukaj klienta…"
            value={customerSearch}
            onChange={(e) => { setCustomerSearch(e.target.value); setCustomerId(''); }}
            className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/25"
          />
          {customerId && (
            <p className="text-sm font-semibold text-primary">
              Wybrany: {customers.find((c) => c.id === customerId)?.name ?? customerSearch}
            </p>
          )}
          {!customerId && customers.length > 0 && (
            <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
              {customers.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => { setCustomerId(c.id); setCustomerSearch(c.name); }}
                  className="rounded-xl border border-border/40 px-3 py-2 text-left text-sm font-medium hover:bg-muted"
                >
                  {c.name}
                </button>
              ))}
            </div>
          )}
          {assignError && (
            <p className="text-xs text-destructive">{assignError}</p>
          )}
          <button
            type="button"
            onClick={() => void handleAssignCustomer()}
            disabled={patchM.isPending}
            className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {patchM.isPending ? 'Zapisywanie…' : 'Przypisz klienta'}
          </button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">—</p>
      )}
    </div>
  );
}

/* ── Page ──────────────────────────────────────────────────────── */
export function DeliveryDocumentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { data: doc, isLoading, isError, error, refetch, isFetching } = useDeliveryQuery(id, Boolean(id));
  const { data: deliveryPreview, isLoading: prevLoading } = useDeliveryPreviewQuery(id, Boolean(id));
  const { data: order } = useOrderQuery(doc?.order_id ?? undefined, Boolean(doc?.order_id));

  const [showVanLoadedBanner, setShowVanLoadedBanner] = useState(
    () => Boolean((location.state as DeliveryLocationState | null)?.fromVanLoading),
  );

  useEffect(() => {
    if (!showVanLoadedBanner) return;
    navigate(location.pathname, { replace: true, state: {} });
  }, [showVanLoadedBanner, location.pathname, navigate]);

  const saveM = useSaveDeliveryMutation();
  const startM = useStartDeliveryMutation();
  const completeM = useCompleteDeliveryMutation();
  const completePzM = useCompletePzMutation();
  const cancelPzM = useCancelPzMutation();
  const createKorM = useCreatePzKorMutation();
  const patchM = usePatchDeliveryMutation();
  const updateLinesM = useUpdateDeliveryLinesMutation();
  const addReturnsM = useAddReturnsMutation();

  const { user } = useAuth();
  const companyId = user?.current_company ?? '';
  const { data: workflowSettings } = useWorkflowSettingsQuery(companyId);
  const autoDeliver = workflowSettings?.auto_deliver_wz ?? false;

  const [actionError, setActionError] = useState<string | null>(null);
  const [showDeliveryCompleteBanner, setShowDeliveryCompleteBanner] = useState(false);
  const [showCancelPzConfirm, setShowCancelPzConfirm] = useState(false);
  const [showKorForm, setShowKorForm] = useState(false);
  const [showCratesEdit, setShowCratesEdit] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);
  const [foodLabelModal, setFoodLabelModal] = useState<{ previews: import('@/types').DeliveryDocumentPreviewPayload[] } | null>(null);

  /* ── Crates (returnable packaging) ─────────────────────────── */
  const trackCrates = workflowSettings?.track_crates ?? false;
  const [cratesDelivered, setCratesDelivered] = useState(0);
  const [cratesReturned, setCratesReturned] = useState(0);

  /* ── Pending returns (collected before saving WZ) ───────────── */
  const [pendingReturns, setPendingReturns] = useState<PendingReturnItem[]>([]);
  const [headerDraft, setHeaderDraft] = useState({ driver_name: '', notes: '', issue_date: '', external_document_number: '', from_warehouse_id: '', from_supplier_id: '' });
  const [headerOpen, setHeaderOpen] = useState(false);

  const { data: warehousesData } = useQuery({
    queryKey: ['warehouses', 'main-active'],
    queryFn: () => warehouseService.fetchList({ warehouse_type: 'main', is_active: true, ordering: 'code' }),
    enabled: doc?.document_type !== 'PZ',
  });

  /* ── Planned-qty edit state ─────────────────────────────────── */
  const [isEditing, setIsEditing] = useState(false);
  const [editQtys, setEditQtys] = useState<Record<string, number>>({});
  const [editExpiries, setEditExpiries] = useState<Record<string, string>>({});
  const [zwItemEdits, setZwItemEdits] = useState<ZWItemEditsMap>({});
  const [editCratesDelivered, setEditCratesDelivered] = useState(0);
  const [editCratesReturned, setEditCratesReturned] = useState(0);

  const enterEditMode = useCallback(() => {
    if (!doc) return;
    const initial: Record<string, number> = {};
    const initialExpiries: Record<string, string> = {};
    for (const it of doc.items) {
      initial[it.id] = parseFloat(String(it.quantity_planned)) || 0;
      initialExpiries[it.id] = it.expiry_date ?? '';
    }
    setEditQtys(initial);
    setEditExpiries(initialExpiries);
    // Populate ZW item edits from linked ZW documents
    const zwEdits: ZWItemEditsMap = {};
    for (const zw of doc.return_documents ?? []) {
      zwEdits[zw.id] = {};
      for (const item of zw.items) {
        zwEdits[zw.id][item.id] = {
          quantity_planned: String(item.quantity_planned),
          return_reason: item.return_reason ?? '',
        };
      }
    }
    setZwItemEdits(zwEdits);
    setEditCratesDelivered(doc.crates_delivered ?? 0);
    setEditCratesReturned(doc.crates_returned ?? 0);
    setIsEditing(true);
    setActionError(null);
  }, [doc]);

  const cancelEdit = () => {
    setIsEditing(false);
    setEditQtys({});
    setEditExpiries({});
    setZwItemEdits({});
  };

  const handleZwItemChange = (zwDocId: string, itemId: string, field: keyof ZWItemEditState, value: string) => {
    setZwItemEdits((prev) => ({
      ...prev,
      [zwDocId]: { ...prev[zwDocId], [itemId]: { ...prev[zwDocId]?.[itemId], [field]: value } },
    }));
  };

  const handleEditQtyChange = (itemId: string, delta: number) => {
    setEditQtys((prev) => ({
      ...prev,
      [itemId]: Math.max(0, (prev[itemId] ?? 0) + delta),
    }));
  };

  const handleEditRemove = (itemId: string) => {
    setEditQtys((prev) => ({ ...prev, [itemId]: 0 }));
  };

  const handleSaveEditedLines = async () => {
    if (!id || !doc) return;
    setActionError(null);
    try {
      await updateLinesM.mutateAsync({
        id,
        data: {
          items: doc.items.map((it) => ({
            id: it.id,
            quantity_planned: String(editQtys[it.id] ?? it.quantity_planned),
            ...(isPZ ? { expiry_date: editExpiries[it.id] || null } : {}),
          })),
        },
      });
      // For WZ: patch crates if changed
      if (doc.document_type === 'WZ' && trackCrates && (
        editCratesDelivered !== (doc.crates_delivered ?? 0) ||
        editCratesReturned !== (doc.crates_returned ?? 0)
      )) {
        await patchM.mutateAsync({ id, data: {
          crates_delivered: editCratesDelivered,
          crates_returned: editCratesReturned,
        }});
      }
      // For PZ: also save notes, external doc number, and supplier if changed
      if (isPZ && (
        headerDraft.notes !== (doc.notes ?? '') ||
        headerDraft.external_document_number !== (doc.external_document_number ?? '') ||
        headerDraft.from_supplier_id !== (doc.from_supplier_id ? String(doc.from_supplier_id) : '')
      )) {
        await patchM.mutateAsync({ id, data: {
          notes: headerDraft.notes.trim() || undefined,
          external_document_number: headerDraft.external_document_number.trim() || undefined,
          from_supplier_id: headerDraft.from_supplier_id || null,
        }});
      }
      // Also save edits for each linked ZW document
      for (const [zwDocId, itemEdits] of Object.entries(zwItemEdits)) {
        const zwItems = Object.entries(itemEdits).map(([itemId, edit]) => ({
          id: itemId,
          quantity_planned: edit.quantity_planned,
          return_reason: edit.return_reason,
        }));
        if (zwItems.length > 0) {
          await updateLinesM.mutateAsync({ id: zwDocId, data: { items: zwItems } });
        }
      }
      setIsEditing(false);
      setEditQtys({});
      setZwItemEdits({});
    } catch (e) {
      setActionError(errMsg(e));
    }
  };

  /* ── Header patch ───────────────────────────────────────────── */
  useEffect(() => {
    if (!doc) return;
    setHeaderDraft({
      driver_name: doc.driver_name ?? '',
      notes: doc.notes ?? '',
      issue_date: doc.issue_date ? doc.issue_date.slice(0, 10) : '',
      external_document_number: doc.external_document_number ?? '',
      from_warehouse_id: doc.from_warehouse_id ? String(doc.from_warehouse_id) : '',
      from_supplier_id: doc.from_supplier_id ? String(doc.from_supplier_id) : '',
    });
    setCratesDelivered(doc.crates_delivered ?? 0);
    setCratesReturned(doc.crates_returned ?? 0);
  }, [doc]);

  if (!authStorage.getAccessToken()) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  if (!id) return <Navigate to="/delivery" replace />;

  /* ── Action handlers ────────────────────────────────────────── */
  const onSave = async () => {
    setActionError(null);
    try {
      await saveM.mutateAsync({
        id,
        returnItems: pendingReturns.length > 0 ? pendingReturns : undefined,
        cratesDelivered: cratesDelivered || undefined,
        cratesReturned: cratesReturned || undefined,
      });
      setPendingReturns([]);
    }
    catch (e) { setActionError(errMsg(e)); }
  };


  const onHeaderSave = async () => {
    if (!id) return;
    setActionError(null);
    try {
      await patchM.mutateAsync({
        id,
        data: {
          driver_name: headerDraft.driver_name.trim() || undefined,
          notes: headerDraft.notes.trim() || undefined,
          issue_date: headerDraft.issue_date || undefined,
          external_document_number: headerDraft.external_document_number.trim() || undefined,
          from_warehouse_id: headerDraft.from_warehouse_id || undefined,
        },
      });
    } catch (e) { setActionError(errMsg(e)); }
  };

  const onPrintWz = () => {
    console.log('[onPrintWz] called, deliveryPreview=', deliveryPreview);
    if (!deliveryPreview) { console.warn('[onPrintWz] no deliveryPreview, aborting'); return; }
    setPrintError(null);
    setFoodLabelModal({ previews: [deliveryPreview] });
    console.log('[onPrintWz] foodLabelModal set');
  };

  const onAddReturns = async () => {
    if (!id || pendingReturns.length === 0) return;
    setActionError(null);
    try {
      await addReturnsM.mutateAsync({ id, returnItems: pendingReturns });
      setPendingReturns([]);
    } catch (e) { setActionError(errMsg(e)); }
  };

  const locked = Boolean(doc?.locked_for_edit);
  const isPZ = doc?.document_type === 'PZ';
  const isRW = doc?.document_type === 'RW';
  const { data: suppliers } = useAllSuppliersQuery(isPZ && isEditing);
  const workflowBusy = saveM.isPending || startM.isPending || completeM.isPending || completePzM.isPending || cancelPzM.isPending || createKorM.isPending || patchM.isPending || updateLinesM.isPending || addReturnsM.isPending;

  /* ── Items to display (filter 0-qty in edit mode) ───────────── */
  const displayItems = doc
    ? isEditing
      ? doc.items.filter((it) => (editQtys[it.id] ?? 0) > 0)
      : doc.items
    : [];

  return (
    <div
      className={cn(
        'flex min-h-screen flex-col bg-background',
        isEditing
          ? 'pb-[calc(83px+14rem+env(safe-area-inset-bottom))] md:pb-60'
          : 'pb-[calc(83px+env(safe-area-inset-bottom))] md:pb-6',
      )}
    >
      {/* Sticky header */}
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/95 backdrop-blur-xl">
        <div className="mx-auto max-w-3xl px-5 pb-4 pt-10">
          <div className="flex items-center gap-4">
            <motion.button
              whileTap={{ scale: 0.94 }}
              type="button"
              onClick={() => navigate(-1)}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-card shadow-[0_2px_8px_rgba(0,0,0,0.08)]"
              aria-label="Wróć"
            >
              <ChevronLeftIcon />
            </motion.button>

            <div className="min-w-0 flex-1">
              <h1 className="truncate text-[17px] font-semibold text-foreground">
                {doc
                  ? `${doc.document_type} ${doc.document_number?.trim() ? doc.document_number : doc.id.slice(0, 8)}`
                  : 'Dokument WZ'}
              </h1>
              {doc && (
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  {!autoDeliver && (
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 text-[11px] font-medium',
                        deliveryStatusBadgeClassName(doc.status),
                      )}
                    >
                      {DELIVERY_STATUS_LABELS_PL[doc.status]}
                    </span>
                  )}
                  <span className="text-[13px] text-muted-foreground">
                    {isPZ
                      ? ((doc.supplier_name ?? doc.customer_name) || '—')
                      : isRW
                        ? (doc.from_warehouse_name || '—')
                        : (doc.customer_name || '—')
                    } · {formatIssueDate(doc.issue_date)}
                  </span>
                  {(doc.corrections ?? []).length > 0 && doc.corrections!.map((kor) => (
                    <Link
                      key={kor.id}
                      to={`/delivery/${kor.id}`}
                      className="rounded-full bg-purple-100 px-2 py-0.5 text-[11px] font-medium text-purple-700 hover:bg-purple-200"
                    >
                      Korekta: {kor.document_number ?? kor.id.slice(0, 8)}
                    </Link>
                  ))}
                  {isFetching && (
                    <span className="text-[12px] text-muted-foreground">Aktualizowanie…</span>
                  )}
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {/* Edit button (not locked, not already editing) */}
              {doc && !locked && !isEditing && !isRW && (
                <motion.button
                  whileTap={{ scale: 0.94 }}
                  type="button"
                  onClick={enterEditMode}
                  className="flex h-10 items-center gap-1.5 rounded-full bg-card px-3 shadow-[0_2px_8px_rgba(0,0,0,0.08)] text-[13px] font-medium text-foreground"
                  aria-label="Edytuj ilości"
                >
                  <PencilIcon />
                  <span>Edytuj</span>
                </motion.button>
              )}
              {/* Print */}
              {doc && (
                <motion.button
                  whileTap={{ scale: 0.94 }}
                  type="button"
                  onClick={onPrintWz}
                  disabled={!deliveryPreview || prevLoading}
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-card shadow-[0_2px_8px_rgba(0,0,0,0.08)] disabled:opacity-40"
                  aria-label="Drukuj WZ"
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

        {doc && !isError && (
          <>
            {/* Van loaded banner (MM) */}
            {showVanLoadedBanner && doc.document_type === 'MM' && (
              <div
                role="status"
                className="flex flex-col gap-3 rounded-2xl border border-primary/30 bg-primary/5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <p className="text-sm text-foreground">
                  Van został załadowany.{' '}
                  <span className="text-muted-foreground">Numer dokumentu MM:</span>{' '}
                  <span className="font-semibold tabular-nums">
                    {doc.document_number?.trim() ? doc.document_number : '—'}
                  </span>
                </p>
                <button
                  type="button"
                  onClick={() => setShowVanLoadedBanner(false)}
                  className="rounded-lg border border-border px-3 py-1.5 text-sm"
                >
                  Zamknij
                </button>
              </div>
            )}

            {/* Delivery complete banner */}
            {showDeliveryCompleteBanner && doc.document_type === 'WZ' && doc.status === 'delivered' && (
              <div
                role="status"
                className="flex flex-col gap-3 rounded-2xl border border-green-400/40 bg-green-50 px-4 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-center gap-2">
                  <svg className="h-5 w-5 shrink-0 text-green-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M22 4L12 14.01l-3-3" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <p className="text-sm font-semibold text-green-800">Dostawa zakończona!</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (id) {
                        deliveryService.fetchPreview(id).then((preview) => {
                          setFoodLabelModal({ previews: [preview] });
                        }).catch(() => {});
                      }
                    }}
                    className="rounded-xl border border-green-400/60 bg-white px-3 py-1.5 text-sm font-medium text-green-800 hover:bg-green-100"
                  >
                    Drukuj WZ
                  </button>
                  {doc.order_id && (
                    <button
                      type="button"
                      onClick={() => navigate(`/orders/${doc.order_id}`)}
                      className="rounded-xl border border-green-400/60 bg-white px-3 py-1.5 text-sm font-medium text-green-800 hover:bg-green-100"
                    >
                      Wróć do zamówienia
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => navigate('/delivery')}
                    className="rounded-xl border border-green-400/60 bg-white px-3 py-1.5 text-sm font-medium text-green-800 hover:bg-green-100"
                  >
                    Lista dokumentów
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDeliveryCompleteBanner(false)}
                    className="rounded-xl border border-green-400/60 bg-white px-3 py-1.5 text-sm font-medium text-slate-500 hover:bg-green-100"
                    aria-label="Zamknij"
                  >
                    ✕
                  </button>
                </div>
              </div>
            )}

            {/* Locked banner */}
            {locked && (
              <div
                role="status"
                className="rounded-2xl border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-sm text-foreground"
              >
                <p className="font-medium">Dokument powiązany z fakturą — edycja jest zablokowana.</p>
                {(doc.linked_invoices ?? []).length > 0 && (
                  <ul className="mt-2 list-inside list-disc space-y-1">
                    {(doc.linked_invoices ?? []).map((inv) => (
                      <li key={inv.id}>
                        <Link to={`/invoices/${inv.id}`} className="font-medium text-primary hover:underline">
                          Faktura {inv.invoice_number?.trim() ? inv.invoice_number : inv.id.slice(0, 8)}
                        </Link>
                        {inv.has_correction && (
                          <span className="ml-1.5 text-xs font-medium text-amber-600">(wystawiono korektę)</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Order link */}
            {doc.order_id && (
              <p className="px-1 text-[13px] text-muted-foreground">
                Zamówienie:{' '}
                <Link to={`/orders/${doc.order_id}`} className="font-medium text-primary hover:underline">
                  {doc.order_number ?? doc.order_id.slice(0, 8)}
                </Link>
                {doc.driver_name?.trim() && ` · Kierowca: ${doc.driver_name}`}
              </p>
            )}

            <StandaloneWzCustomerSection doc={doc} locked={locked} />

            {doc.van_route_id && (
              <p className="px-1 text-[13px] text-muted-foreground">
                Trasa vana:{' '}
                <Link
                  to={`/van-routes/${doc.van_route_id}`}
                  className="font-medium text-primary hover:underline"
                >
                  {doc.van_route_date
                    ? new Date(`${doc.van_route_date}T12:00:00`).toLocaleDateString('pl-PL')
                    : doc.van_route_id.slice(0, 8)}
                </Link>
              </p>
            )}

            {/* MM: show source → destination warehouse */}
            {doc.document_type === 'MM' && (doc.from_warehouse_name || doc.to_warehouse_name) && (
              <p className="px-1 text-[13px] text-muted-foreground">
                <span className="font-medium text-foreground">{doc.from_warehouse_name ?? '—'}</span>
                {' → '}
                <span className="font-medium text-foreground">{doc.to_warehouse_name ?? '—'}</span>
              </p>
            )}

            {/* PZ-KOR: show which PZ this corrects */}
            {doc.document_type === 'PZ-KOR' && doc.corrects_pz_id && (
              <p className="px-1 text-[13px] text-muted-foreground">
                Koryguje:{' '}
                <Link to={`/delivery/${doc.corrects_pz_id}`} className="font-medium text-primary hover:underline">
                  {doc.corrects_pz_number ?? doc.corrects_pz_id.slice(0, 8)}
                </Link>
              </p>
            )}

            {/* WZ-KOR: show which WZ this corrects */}
            {doc.document_type === 'WZ-KOR' && doc.corrects_wz_id && (
              <p className="px-1 text-[13px] text-muted-foreground">
                Koryguje:{' '}
                <Link to={`/delivery/${doc.corrects_wz_id}`} className="font-medium text-primary hover:underline">
                  {doc.corrects_wz_number ?? doc.corrects_wz_id.slice(0, 8)}
                </Link>
              </p>
            )}

            {/* PZ: supplier + warehouse + KSeF reference */}
            {isPZ && (
              <div className="rounded-2xl bg-card shadow-[0_2px_12px_rgba(26,28,31,0.07)] overflow-hidden">
                <div className="px-4 py-3 border-b border-border/50 bg-muted/30">
                  <p className="text-[13px] font-semibold text-foreground">Przyjęcie zewnętrzne (PZ)</p>
                </div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 px-4 py-3 text-[13px]">
                  {(doc.supplier_name || doc.supplier_nip) && (
                    <>
                      <dt className="text-muted-foreground whitespace-nowrap">Dostawca</dt>
                      <dd className="text-foreground">
                        <span className="font-medium">{doc.supplier_name ?? '—'}</span>
                        {doc.supplier_nip && (
                          <span className="ml-2 text-muted-foreground">NIP: {doc.supplier_nip}</span>
                        )}
                      </dd>
                    </>
                  )}
                  {doc.to_warehouse_name && (
                    <>
                      <dt className="text-muted-foreground whitespace-nowrap">Magazyn</dt>
                      <dd className="font-medium text-foreground">{doc.to_warehouse_name}</dd>
                    </>
                  )}
                  {((doc.ksef_invoice_refs?.length ?? 0) > 0 || doc.ksef_invoice_ref) && (
                    <>
                      <dt className="text-muted-foreground whitespace-nowrap">
                        {((doc.ksef_invoice_refs?.length ?? 0) > 1) ? 'Faktury KSeF' : 'Faktura'}
                      </dt>
                      <dd className="flex flex-col gap-0.5">
                        {(doc.ksef_invoice_refs?.length
                          ? doc.ksef_invoice_refs
                          : doc.ksef_invoice_ref ? [doc.ksef_invoice_ref] : []
                        ).map((ref) => (
                          <Link
                            key={ref.id}
                            to={`/ksef/inbox`}
                            className="font-medium text-primary hover:underline"
                            title={ref.ksef_number}
                          >
                            {ref.invoice_number || ref.ksef_number}
                          </Link>
                        ))}
                      </dd>
                    </>
                  )}
                  {doc.delivered_at && (
                    <>
                      <dt className="text-muted-foreground whitespace-nowrap">Zaksięgowano</dt>
                      <dd className="text-foreground">{formatIssueDate(doc.delivered_at)}</dd>
                    </>
                  )}
                  {doc.external_document_number?.trim() && (
                    <>
                      <dt className="text-muted-foreground whitespace-nowrap">Nr dok. dostawcy</dt>
                      <dd className="font-medium text-foreground">{doc.external_document_number}</dd>
                    </>
                  )}
                  {doc.notes?.trim() && (
                    <>
                      <dt className="text-muted-foreground whitespace-nowrap">Uwagi</dt>
                      <dd className="text-foreground">{doc.notes}</dd>
                    </>
                  )}
                </dl>
                {(doc.corrections ?? []).length > 0 && (
                  <div className="border-t border-amber-400/30 px-4 py-2.5 bg-amber-50/40 dark:bg-amber-950/20">
                    <p className="text-[12px] font-medium text-amber-800 dark:text-amber-300 mb-1">Korekty:</p>
                    <div className="flex flex-wrap gap-1.5">
                      {(doc.corrections ?? []).map((kor) => (
                        <Link
                          key={kor.id}
                          to={`/delivery/${kor.id}`}
                          className="inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200 hover:underline"
                        >
                          {kor.document_number || kor.id.slice(0, 8)}
                        </Link>
                      ))}
                    </div>
                  </div>
                )}
                {doc.status !== 'delivered' && doc.status !== 'cancelled' && (
                  <div className="border-t border-border/50 px-4 py-2.5 bg-blue-50/60 dark:bg-blue-950/20">
                    <p className="text-[12px] text-blue-700 dark:text-blue-300">
                      Kliknij „Zaksięguj PZ" aby przyjąć towar na magazyn.
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* RW: warehouse + reason + notes */}
            {isRW && (
              <div className="rounded-2xl bg-card shadow-[0_2px_12px_rgba(26,28,31,0.07)] overflow-hidden">
                <div className="px-4 py-3 border-b border-border/50 bg-muted/30">
                  <p className="text-[13px] font-semibold text-foreground">Rozchód wewnętrzny (RW)</p>
                </div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 px-4 py-3 text-[13px]">
                  {doc.from_warehouse_name && (
                    <>
                      <dt className="text-muted-foreground whitespace-nowrap">Magazyn</dt>
                      <dd className="font-medium text-foreground">{doc.from_warehouse_name}</dd>
                    </>
                  )}
                  {doc.notes?.trim() && (
                    <>
                      <dt className="text-muted-foreground whitespace-nowrap">Powód / uwagi</dt>
                      <dd className="text-foreground">{doc.notes}</dd>
                    </>
                  )}
                  {doc.delivered_at && (
                    <>
                      <dt className="text-muted-foreground whitespace-nowrap">Zaksięgowano</dt>
                      <dd className="text-foreground">{formatIssueDate(doc.delivered_at)}</dd>
                    </>
                  )}
                </dl>
              </div>
            )}

            {/* Linked WZ (for ZW documents) */}
            {doc.document_type === 'ZW' && doc.linked_wz_id && (
              <p className="px-1 text-[13px] text-muted-foreground">
                Powiązany WZ:{' '}
                <Link to={`/delivery/${doc.linked_wz_id}`} className="font-medium text-primary hover:underline">
                  {doc.linked_wz_number ?? doc.linked_wz_id.slice(0, 8)}
                </Link>
              </p>
            )}

            {/* Items label */}
            <p className="px-1 text-[13px] text-muted-foreground">
              {displayItems.length === 1
                ? '1 pozycja'
                : displayItems.length >= 2 && displayItems.length <= 4
                  ? `${displayItems.length} pozycje`
                  : `${displayItems.length} pozycji`}
              {isEditing && (
                <span className="ml-2 text-amber-600">· tryb edycji</span>
              )}
            </p>

            {/* PZ: proper items table */}
            {isPZ && !isEditing && (
              <PZItemsTable items={displayItems} />
            )}

            {/* WZ/MM/ZW: item cards (or editing mode for PZ) */}
            {(!isPZ || isEditing) && (
              <>
                {displayItems.map((it, i) => (
                  <WZItemCard
                    key={it.id}
                    item={it}
                    label={productLabelForDeliveryLine(order, it)}
                    isEditing={isEditing}
                    editQty={editQtys[it.id] ?? (parseFloat(String(it.quantity_planned)) || 0)}
                    editExpiry={editExpiries[it.id]}
                    onQtyChange={handleEditQtyChange}
                    onExpiryChange={(id, val) => setEditExpiries((prev) => ({ ...prev, [id]: val }))}
                    onRemove={handleEditRemove}
                    index={i}
                    isPZ={isPZ}
                  />
                ))}
                {displayItems.length === 0 && (
                  <p className="py-10 text-center text-sm text-muted-foreground">
                    {isEditing ? 'Wszystkie pozycje zostały usunięte.' : 'Brak pozycji na tym dokumencie.'}
                  </p>
                )}
              </>
            )}

            {/* Linked ZW return documents */}
            {(doc.return_documents ?? []).length > 0 && (
              <LinkedZWSection
                documents={doc.return_documents!}
                isEditing={isEditing}
                zwItemEdits={zwItemEdits}
                onZwItemChange={handleZwItemChange}
              />
            )}

            {/* WZ corrections (WZ-KOR) — show what was corrected */}
            {(doc.corrections ?? []).filter(c => c.items && c.items.length > 0).map((kor) => (
              <div key={kor.id} className="overflow-hidden rounded-2xl bg-card shadow-soft">
                <div className="flex items-center justify-between border-b border-border/50 bg-purple-50/60 px-4 py-3">
                  <div>
                    <p className="text-[13px] font-semibold text-purple-800">
                      Korekta: {kor.document_number ?? kor.id.slice(0, 8)}
                    </p>
                    <p className="text-[12px] text-purple-600">{formatIssueDate(kor.issue_date)}</p>
                  </div>
                  <Link
                    to={`/delivery/${kor.id}`}
                    className="rounded-full bg-purple-100 px-3 py-1 text-[12px] font-medium text-purple-700 hover:bg-purple-200"
                  >
                    Otwórz →
                  </Link>
                </div>
                <div className="divide-y divide-border/40">
                  {kor.items!.map((item, i) => (
                    <div key={i} className="flex items-center justify-between px-4 py-2.5">
                      <span className="text-[13px] text-foreground">{item.product_name || '—'}</span>
                      <span className="text-[13px] font-medium text-rose-700 tabular-nums">
                        {item.quantity_actual ?? item.quantity_planned ?? '?'} {item.product_unit}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}

            {/* PZ: extra fields (shown when editing, read-only otherwise in the info card above) */}
            {isPZ && isEditing && (
              <div className="rounded-2xl bg-card shadow-[0_2px_12px_rgba(26,28,31,0.07)] px-4 py-3 space-y-3">
                <div>
                  <label className="mb-1 block text-[13px] font-medium text-foreground">
                    Dostawca
                  </label>
                  <select
                    value={headerDraft.from_supplier_id}
                    onChange={(e) => setHeaderDraft((s) => ({ ...s, from_supplier_id: e.target.value }))}
                    className="w-full rounded-xl border border-input bg-background px-3 py-2 text-[13px] focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    <option value="">— brak dostawcy —</option>
                    {(suppliers ?? []).map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                  <Link
                    to="/suppliers/new"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 inline-block text-[12px] font-medium text-primary hover:underline"
                  >
                    + Dodaj nowego dostawcę
                  </Link>
                </div>
                <div>
                  <label className="mb-1 block text-[13px] font-medium text-foreground">
                    Nr dokumentu dostawcy
                  </label>
                  <input
                    type="text"
                    value={headerDraft.external_document_number}
                    onChange={(e) => setHeaderDraft((s) => ({ ...s, external_document_number: e.target.value }))}
                    placeholder="Np. WZ/2026/0123, list przewozowy…"
                    className="w-full rounded-xl border border-input bg-background px-3 py-2 text-[13px] placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[13px] font-medium text-foreground">
                    Uwagi
                  </label>
                  <textarea
                    rows={2}
                    value={headerDraft.notes}
                    onChange={(e) => setHeaderDraft((s) => ({ ...s, notes: e.target.value }))}
                    placeholder="Uwagi do dostawy…"
                    className="w-full resize-none rounded-xl border border-input bg-background px-3 py-2 text-[13px] placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
              </div>
            )}

            {/* Header metadata — collapsible (not shown for PZ or RW) */}
            {!locked && !isPZ && !isRW && (
              <div className="rounded-2xl bg-card shadow-[0_2px_12px_rgba(26,28,31,0.07)]">
                <button
                  type="button"
                  onClick={() => setHeaderOpen((o) => !o)}
                  className="flex w-full items-center justify-between px-4 py-3.5"
                >
                  <span className="text-[14px] font-medium text-foreground">Dane dokumentu</span>
                  <svg
                    className={cn('h-4 w-4 text-muted-foreground transition-transform', headerOpen && 'rotate-180')}
                    viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden
                  >
                    <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                {headerOpen && (
                  <div className="border-t border-border/50 px-4 pb-4 pt-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Input
                        label="Data wystawienia"
                        type="date"
                        value={headerDraft.issue_date}
                        onChange={(e) => setHeaderDraft((s) => ({ ...s, issue_date: e.target.value }))}
                        id="delivery-header-issue-date"
                      />
                      {!isPZ && (
                        <Input
                          label="Kierowca"
                          value={headerDraft.driver_name}
                          onChange={(e) => setHeaderDraft((s) => ({ ...s, driver_name: e.target.value }))}
                          id="delivery-header-driver"
                        />
                      )}
                      {!isPZ && warehousesData?.results && warehousesData.results.length > 0 && (
                        <div className="space-y-1 sm:col-span-2">
                          <label className="text-sm font-medium leading-none text-foreground" htmlFor="delivery-header-warehouse">
                            Magazyn źródłowy
                          </label>
                          <select
                            id="delivery-header-warehouse"
                            value={headerDraft.from_warehouse_id}
                            onChange={(e) => setHeaderDraft((s) => ({ ...s, from_warehouse_id: e.target.value }))}
                            className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <option value="">— brak —</option>
                            {warehousesData.results.map((wh) => (
                              <option key={wh.id} value={wh.id}>{wh.name} ({wh.code})</option>
                            ))}
                          </select>
                        </div>
                      )}
                      <div className="sm:col-span-2">
                        <Input
                          label="Uwagi"
                          value={headerDraft.notes}
                          onChange={(e) => setHeaderDraft((s) => ({ ...s, notes: e.target.value }))}
                          id="delivery-header-notes"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <Button
                          type="button"
                          onClick={() => void onHeaderSave()}
                          disabled={workflowBusy}
                          id="delivery-header-save"
                        >
                          {patchM.isPending ? 'Zapisywanie…' : 'Zapisz dane dokumentu'}
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Return items — available for any non-locked, non-cancelled WZ (not PZ) */}
            {!isEditing && doc.document_type === 'WZ' && !locked && doc.status !== 'cancelled' && (
              <>
                <ReturnItemsSection
                  items={pendingReturns}
                  onChange={setPendingReturns}
                />
                {/* For non-draft: separate submit button (draft submits via "Zapisz WZ") */}
                {doc.status !== 'draft' && pendingReturns.length > 0 && (
                  <Button
                    type="button"
                    onClick={() => void onAddReturns()}
                    disabled={workflowBusy}
                  >
                    {addReturnsM.isPending ? 'Zapisywanie zwrotu…' : 'Dodaj zwrot'}
                  </Button>
                )}
              </>
            )}

            {/* Workflow buttons */}
            {!isEditing && (
              <div className="flex flex-wrap gap-2 pt-1">
                {/* ── PZ workflow ── */}
                {isPZ && doc.status !== 'delivered' && doc.status !== 'cancelled' && (
                  <Button
                    type="button"
                    onClick={async () => {
                      setActionError(null);
                      try {
                        await completePzM.mutateAsync({ id });
                      } catch (e) { setActionError(errMsg(e)); }
                    }}
                    disabled={workflowBusy || locked}
                    id="delivery-action-complete-pz"
                  >
                    {completePzM.isPending ? 'Księgowanie…' : 'Zaksięguj PZ'}
                  </Button>
                )}

                {/* ── Correction PZ-KOR ── */}
                {isPZ && doc.status === 'delivered' && !showKorForm && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => { setShowKorForm(true); setActionError(null); }}
                    disabled={workflowBusy}
                    className="border-amber-400/60 text-amber-700 hover:bg-amber-50 dark:text-amber-400"
                  >
                    Utwórz korektę PZ
                  </Button>
                )}

                {/* ── Cancel PZ ── */}
                {isPZ && doc.status !== 'cancelled' && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => { setShowCancelPzConfirm(true); setActionError(null); }}
                    disabled={workflowBusy}
                    className="border-destructive/40 text-destructive hover:bg-destructive/5"
                  >
                    Anuluj PZ
                  </Button>
                )}

                {/* ── Opakowania zwrotne — read-only dla WZ w toku, edytowalne przy "Zakończ" ── */}
                {trackCrates && doc.document_type === 'WZ' && (doc.status === 'draft' || doc.status === 'saved' || doc.status === 'in_transit') && (
                  <div className="w-full rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-semibold text-slate-900">Opakowania zwrotne</p>
                      <div className="flex items-center gap-2">
                        {showCratesEdit && (doc.status === 'saved' || doc.status === 'in_transit') && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setCratesDelivered(doc.crates_delivered ?? 0);
                                setCratesReturned(doc.crates_returned ?? 0);
                                setShowCratesEdit(false);
                              }}
                              className="text-xs font-medium text-slate-500 hover:text-slate-700"
                            >
                              Anuluj
                            </button>
                            <button
                              type="button"
                              disabled={patchM.isPending}
                              onClick={async () => {
                                try {
                                  await patchM.mutateAsync({
                                    id,
                                    data: {
                                      crates_delivered: cratesDelivered,
                                      crates_returned: cratesReturned,
                                    },
                                  });
                                  setShowCratesEdit(false);
                                } catch (e) { setActionError(errMsg(e)); }
                              }}
                              className="rounded-lg bg-primary px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
                            >
                              {patchM.isPending ? 'Zapisywanie…' : 'Zapisz'}
                            </button>
                          </>
                        )}
                        {!showCratesEdit && (doc.status === 'saved' || doc.status === 'in_transit') && (
                          <button
                            type="button"
                            onClick={() => setShowCratesEdit(true)}
                            className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-100 text-slate-500 hover:bg-primary/10 hover:text-primary transition-colors"
                            title="Edytuj skrzynki"
                          >
                            <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" strokeLinecap="round" strokeLinejoin="round"/>
                              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" strokeLinecap="round" strokeLinejoin="round"/>
                            </svg>
                          </button>
                        )}
                      </div>
                    </div>
                    {showCratesEdit || doc.status === 'draft' ? (
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="mb-1.5 block text-sm font-medium text-slate-800">Wydano skrzynek</label>
                          <input
                            type="number"
                            min={0}
                            value={cratesDelivered || ''}
                            onChange={(e) => setCratesDelivered(Math.max(0, parseInt(e.target.value) || 0))}
                            placeholder="0"
                            className="field-ios w-full"
                            autoFocus={showCratesEdit}
                          />
                        </div>
                        <div>
                          <label className="mb-1.5 block text-sm font-medium text-slate-800">Odebrano skrzynek</label>
                          <input
                            type="number"
                            min={0}
                            value={cratesReturned || ''}
                            onChange={(e) => setCratesReturned(Math.max(0, parseInt(e.target.value) || 0))}
                            placeholder="0"
                            className="field-ios w-full"
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <p className="mb-1 text-xs text-slate-500">Wydano skrzynek</p>
                          <p className="text-sm font-semibold text-slate-900">{cratesDelivered} szt.</p>
                        </div>
                        <div>
                          <p className="mb-1 text-xs text-slate-500">Odebrano skrzynek</p>
                          <p className="text-sm font-semibold text-slate-900">{cratesReturned} szt.</p>
                        </div>
                      </div>
                    )}
                    {(cratesDelivered > 0 || cratesReturned > 0) && (
                      <p className="text-xs text-slate-500">
                        Zmiana salda:{' '}
                        <span className={cn('font-semibold', (cratesDelivered - cratesReturned) >= 0 ? 'text-amber-600' : 'text-emerald-600')}>
                          {cratesDelivered - cratesReturned >= 0 ? '+' : ''}{cratesDelivered - cratesReturned} szt.
                        </span>
                      </p>
                    )}
                  </div>
                )}

                {/* ── WZ/MM/ZW workflow ── */}
                {!isPZ && doc.status === 'draft' && (
                  <Button
                    type="button"
                    onClick={() => void onSave()}
                    disabled={workflowBusy || locked}
                    id="delivery-action-save"
                  >
                    {saveM.isPending ? 'Zapisywanie…' : 'Zapisz WZ'}
                  </Button>
                )}
                {!isPZ && !autoDeliver && (doc.status === 'saved' || doc.status === 'in_transit') && (
                  <Button
                    type="button"
                    onClick={async () => {
                      setShowCratesEdit(false);
                      setActionError(null);
                      try {
                        if (doc.status === 'saved') await startM.mutateAsync(id);
                        await completeM.mutateAsync({ id, data: {
                          crates_delivered: cratesDelivered || undefined,
                          crates_returned: cratesReturned || undefined,
                        } });
                        setShowDeliveryCompleteBanner(true);
                      } catch (e) { setActionError(errMsg(e)); }
                    }}
                    disabled={workflowBusy || locked}
                    id="delivery-action-complete-toggle"
                  >
                    {(startM.isPending || completeM.isPending) ? 'Zapisywanie…' : 'Zakończ dostawę'}
                  </Button>
                )}

                {/* ── WZ-KOR correction ── */}
                {doc.document_type === 'WZ' && doc.status === 'delivered' && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => navigate(`/delivery/${id}/wz-correction/new`)}
                    disabled={workflowBusy}
                    className="border-amber-400/60 text-amber-700 hover:bg-amber-50 dark:text-amber-400"
                  >
                    Utwórz korektę WZ
                  </Button>
                )}
              </div>
            )}

            {/* ── Opakowania zwrotne (skrzynki) — WZ only ── */}
            {trackCrates && doc.document_type === 'WZ' && (
              <>
                {/* Editable in edit mode */}
                {isEditing && (
                  <div className="w-full rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                    <p className="text-sm font-semibold text-slate-900">Opakowania zwrotne</p>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="mb-1.5 block text-sm font-medium text-slate-800">Wydano skrzynek</label>
                        <input
                          type="number"
                          min={0}
                          value={editCratesDelivered || ''}
                          onChange={(e) => setEditCratesDelivered(Math.max(0, parseInt(e.target.value) || 0))}
                          placeholder="0"
                          className="field-ios w-full"
                        />
                      </div>
                      <div>
                        <label className="mb-1.5 block text-sm font-medium text-slate-800">Odebrano skrzynek</label>
                        <input
                          type="number"
                          min={0}
                          value={editCratesReturned || ''}
                          onChange={(e) => setEditCratesReturned(Math.max(0, parseInt(e.target.value) || 0))}
                          placeholder="0"
                          className="field-ios w-full"
                        />
                      </div>
                    </div>
                  </div>
                )}
                {/* Read-only when delivered and not editing */}
                {!isEditing && doc.status === 'delivered' && (
                  <div className="w-full rounded-xl border border-slate-200 bg-white p-4">
                    <p className="mb-3 text-sm font-semibold text-slate-900">Opakowania zwrotne</p>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <p className="mb-1 text-xs text-slate-500">Wydano skrzynek</p>
                        <p className="text-sm font-semibold text-slate-900">{doc.crates_delivered ?? 0} szt.</p>
                      </div>
                      <div>
                        <p className="mb-1 text-xs text-slate-500">Odebrano skrzynek</p>
                        <p className="text-sm font-semibold text-slate-900">{doc.crates_returned ?? 0} szt.</p>
                      </div>
                    </div>
                    {((doc.crates_delivered ?? 0) !== 0 || (doc.crates_returned ?? 0) !== 0) && (
                      <p className="mt-2 text-xs text-slate-500">
                        Zmiana salda:{' '}
                        <span className={cn('font-semibold', ((doc.crates_delivered ?? 0) - (doc.crates_returned ?? 0)) >= 0 ? 'text-amber-600' : 'text-emerald-600')}>
                          {(doc.crates_delivered ?? 0) - (doc.crates_returned ?? 0) >= 0 ? '+' : ''}{(doc.crates_delivered ?? 0) - (doc.crates_returned ?? 0)} szt.
                        </span>
                      </p>
                    )}
                  </div>
                )}
              </>
            )}

            {/* ── PZ-KOR correction form ── */}
            {isPZ && showKorForm && doc.status === 'delivered' && doc.items.length > 0 && (
              <PZKorForm
                items={doc.items}
                submitting={createKorM.isPending}
                onCancel={() => setShowKorForm(false)}
                onSubmit={async (payload) => {
                  setActionError(null);
                  try {
                    const kor = await createKorM.mutateAsync({ id: id!, data: payload });
                    setShowKorForm(false);
                    navigate(`/delivery/${kor.id}`);
                  } catch (e) { setActionError(errMsg(e)); }
                }}
              />
            )}

            {/* ── Cancel PZ confirmation panel ── */}
            {isPZ && showCancelPzConfirm && doc && doc.status !== 'cancelled' && (
              <div className="mt-4 rounded-xl border border-destructive/40 bg-destructive/5 p-4 space-y-3">
                <p className="text-sm font-semibold text-destructive">Anulowanie dokumentu PZ</p>
                <div className="text-sm text-foreground space-y-1">
                  {doc.status === 'delivered' ? (
                    <>
                      <p>Dokument jest zaksięgowany. Anulowanie spowoduje:</p>
                      <ul className="ml-4 list-disc text-sm text-muted-foreground space-y-0.5">
                        <li>Cofnięcie stanu magazynowego o przyjęte ilości (tylko to, co nie zostało jeszcze rozchodowane).</li>
                        <li>Usunięcie partii FIFO stworzonych przez ten PZ.</li>
                        <li>Zapis ruchu korekcyjnego w historii magazynu.</li>
                        <li>Dokument pozostanie w systemie ze statusem <strong>Anulowany</strong> — ślad księgowy zostaje.</li>
                      </ul>
                    </>
                  ) : (
                    <p>Dokument jest szkicem — anulowanie tylko zmieni jego status. Żaden stan magazynowy nie zostanie zmieniony.</p>
                  )}
                </div>
                {doc.items && doc.items.length > 0 && doc.status === 'delivered' && (
                  <div className="rounded-lg bg-background border border-border p-3">
                    <p className="text-xs font-medium text-muted-foreground mb-1.5">Pozycje do cofnięcia:</p>
                    <ul className="space-y-0.5">
                      {doc.items.map((item) => (
                        <li key={item.id} className="text-xs text-foreground flex justify-between gap-4">
                          <span>{item.product_name ?? item.product_id}</span>
                          <span className="tabular-nums text-muted-foreground">
                            {item.quantity_actual ?? item.quantity_planned} {item.product_unit}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="flex gap-2 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    className="border-destructive/50 text-destructive hover:bg-destructive/10"
                    disabled={cancelPzM.isPending}
                    onClick={async () => {
                      setActionError(null);
                      try {
                        await cancelPzM.mutateAsync(id);
                        setShowCancelPzConfirm(false);
                      } catch (e) { setActionError(errMsg(e)); }
                    }}
                  >
                    {cancelPzM.isPending ? 'Anulowanie…' : 'Tak, anuluj PZ'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={cancelPzM.isPending}
                    onClick={() => setShowCancelPzConfirm(false)}
                  >
                    Wróć
                  </Button>
                </div>
              </div>
            )}
          </>
        )}

        {/* Audit history */}
        {doc && !isError && (
          <div className="mt-3 px-4 pb-6 md:px-0">
            <AuditHistorySection objectType="DeliveryDocument" objectId={String(doc.id)} />
          </div>
        )}
      </main>

      {/* Fixed bottom panel — shown only in edit mode */}
      {doc && !isError && isEditing && (
        <motion.div
          initial={{ y: 80, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          className={cn(
            'fixed left-0 right-0 z-40 px-5 md:left-64',
            'bottom-[calc(83px+env(safe-area-inset-bottom))] md:bottom-0 md:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
          )}
        >
          <div className="mx-auto max-w-3xl rounded-2xl bg-card p-5 shadow-[0_-4px_32px_rgba(0,0,0,0.10)]">
            <p className="mb-4 text-center text-[13px] text-muted-foreground">
              {isPZ ? 'Zmień ilości i dane na tym dokumencie PZ.' : 'Zmień ilości zaplanowane na tym dokumencie WZ.'}
            </p>
            <div className="flex flex-col gap-2">
              <motion.button
                whileTap={{ scale: 0.98 }}
                type="button"
                onClick={() => void handleSaveEditedLines()}
                disabled={updateLinesM.isPending}
                className="w-full rounded-xl bg-primary py-3.5 text-[15px] font-semibold text-primary-foreground disabled:opacity-60"
              >
                {updateLinesM.isPending ? 'Zapisywanie…' : 'Zapisz zmiany'}
              </motion.button>
              <motion.button
                whileTap={{ scale: 0.98 }}
                type="button"
                onClick={cancelEdit}
                disabled={updateLinesM.isPending}
                className="w-full rounded-xl border border-border py-3 text-[14px] font-medium text-muted-foreground disabled:opacity-60"
              >
                Anuluj
              </motion.button>
            </div>
          </div>
        </motion.div>
      )}

      {foodLabelModal && (
        <WzFoodLabelPrintModal
          previews={foodLabelModal.previews}
          workflowSettings={workflowSettings ?? {} as import('@/types').CompanyWorkflowSettings}
          onClose={() => setFoodLabelModal(null)}
        />
      )}
    </div>
  );
}
