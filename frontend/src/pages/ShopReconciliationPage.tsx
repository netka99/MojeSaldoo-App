import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { cn } from '@/lib/utils';
import { reportingService } from '@/services/reporting.service';
import { userPreferenceService } from '@/services/user-preference.service';
import { useAuth } from '@/context/AuthContext';
import {
  ReportShell,
  reportTitleClass,
  reportSubtitleClass,
  reportLabelClass,
  reportPresetClass,
  reportThClass,
  reportRowClass,
  reportTableClass,
  reportTdClass,
  reportTdMoneyClass,
  ReportExpandIcon,
} from '@/lib/reportSurface';
import type { ShopReconCustomer, ShopReconDay, ShopReconProduct } from '@/types/reporting.types';
import { useAllActiveCustomersQuery } from '@/query/use-customers';

/* ── helpers ── */
function toIso(d: Date) { return d.toISOString().slice(0, 10); }
function today() { return toIso(new Date()); }
function daysAgo(n: number) { const d = new Date(); d.setDate(d.getDate() - n); return toIso(d); }
function startOfMonth() { const d = new Date(); return toIso(new Date(d.getFullYear(), d.getMonth(), 1)); }
function endOfMonth() { const d = new Date(); return toIso(new Date(d.getFullYear(), d.getMonth() + 1, 0)); }
function prevMonthStart() { const d = new Date(); return toIso(new Date(d.getFullYear(), d.getMonth() - 1, 1)); }
function prevMonthEnd() { const d = new Date(); return toIso(new Date(d.getFullYear(), d.getMonth(), 0)); }

const PRESETS = [
  { label: 'Ostatnie 2 tygodnie', from: daysAgo(13), to: today() },
  { label: 'Ten miesiąc',          from: startOfMonth(),    to: endOfMonth() },
  { label: 'Poprzedni miesiąc',    from: prevMonthStart(),  to: prevMonthEnd() },
];

function fmt(iso: string) {
  const d = new Date(iso + 'T00:00:00');
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('pl-PL', opts);
}
function fmtMoney(v: string) {
  const n = parseFloat(v);
  if (n === 0) return '—';
  return n.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' zł';
}
function fmtQty(v: string, unit: string) {
  const n = parseFloat(v);
  if (n === 0) return '—';
  return `${n % 1 === 0 ? n.toFixed(0) : n.toFixed(2)} ${unit}`;
}

/* ── column config ── */
type ColGroup = 'order' | 'wz' | 'return' | 'net' | 'invoiced' | 'invoices';
type PriceMode = 'gross' | 'net';

const ALL_GROUPS: { key: ColGroup; label: string }[] = [
  { key: 'order',    label: 'Zamówienie' },
  { key: 'wz',       label: 'Wydano' },
  { key: 'return',   label: 'Zwrot' },
  { key: 'invoiced', label: 'Zafakturowano' },
  { key: 'invoices', label: 'Faktura' },
];

const DEFAULT_GROUPS: ColGroup[] = ['order', 'wz', 'return', 'invoiced', 'invoices'];

function valueKey(group: ColGroup, mode: PriceMode): string {
  const suffix = mode === 'net' ? '_net' : '_gross';
  if (group === 'order')    return `order${suffix}`;
  if (group === 'wz')       return `wz${suffix}`;
  if (group === 'return')   return `return${suffix}`;
  if (group === 'net')      return `net${suffix}`;
  if (group === 'invoiced') return `inv${suffix}`;
  return '';
}

function qtyKey(group: ColGroup): string {
  if (group === 'order')    return 'order_qty';
  if (group === 'wz')       return 'wz_qty';
  if (group === 'return')   return 'return_qty';
  if (group === 'net')      return 'net_qty';
  if (group === 'invoiced') return 'inv_qty';
  return '';
}

function groupCell(row: Record<string, string>, group: ColGroup, unit: string, mode: PriceMode, bold = false) {
  if (group === 'invoices') return null; // handled separately
  const qty  = parseFloat(row[qtyKey(group)]   ?? '0');
  const val  = parseFloat(row[valueKey(group, mode)] ?? '0');
  const qtyStr  = qty  === 0 ? '—' : `${qty % 1 === 0 ? qty.toFixed(0) : qty.toFixed(2)} ${unit}`;
  const valStr  = val  === 0 ? '—' : val.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' zł';
  return (
    <span className="flex flex-col items-end leading-tight">
      <span className={cn('tabular-nums', bold ? 'text-slate-900' : 'text-slate-700')}>{qtyStr}</span>
      <span className={cn('tabular-nums', bold ? 'text-slate-500' : 'text-slate-400')}>{valStr}</span>
    </span>
  );
}

/* ── subcomponents ── */

function ColToggle({ cols, onChange, canSeePrices }: { cols: ColGroup[]; onChange: (c: ColGroup[]) => void; canSeePrices: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    if (open) document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, [open]);

  const checkedCount = cols.length;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 rounded-lg border border-slate-300 bg-[#F2F2F7] px-3 py-2 text-sm text-slate-700 hover:bg-slate-100"
      >
        <span>Dostosuj widok</span>
        {checkedCount < ALL_GROUPS.length && (
          <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-xs font-semibold text-primary">
            {checkedCount}/{ALL_GROUPS.length}
          </span>
        )}
        <svg className={cn('h-4 w-4 text-slate-400 transition-transform', open && 'rotate-180')} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 min-w-[200px] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-apple-md">
          {ALL_GROUPS.map((g) => {
            const on = cols.includes(g.key);
            const blocked = !canSeePrices && VALUE_GROUPS.includes(g.key);
            return (
              <label
                key={g.key}
                className={cn('flex items-center gap-3 px-4 py-2.5', blocked ? 'cursor-not-allowed opacity-40' : 'cursor-pointer hover:bg-slate-50')}
              >
                <input
                  type="checkbox"
                  checked={on && !blocked}
                  disabled={blocked}
                  onChange={() => !blocked && onChange(on ? cols.filter((k) => k !== g.key) : [...cols, g.key])}
                  className="h-4 w-4 rounded accent-primary"
                />
                <span className="text-sm text-slate-700">{g.label}</span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

function InvoiceLinks({ numbers, uuids }: { numbers: string[]; uuids: Record<string, string> }) {
  if (!numbers.length) return <span>—</span>;
  return (
    <span className="flex flex-col items-end gap-0.5">
      {numbers.map((n) => {
        const uuid = uuids[n];
        return uuid
          ? <a key={n} href={`/invoices/${uuid}`} className="hover:underline" onClick={(e) => e.stopPropagation()}>{n}</a>
          : <span key={n}>{n}</span>;
      })}
    </span>
  );
}

function DayRow({ day, cols, unit, mode, colSpan }: { day: ShopReconDay; cols: ColGroup[]; unit: string; mode: PriceMode; colSpan: number }) {
  const [open, setOpen] = useState(false);
  const row = day as unknown as Record<string, string>;
  const orderCount = Object.keys(day.order_docs ?? {}).length;
  const wzCount = Object.keys(day.wz_docs ?? {}).length;
  const invCount = Object.keys(day.inv_docs ?? {}).length;
  const hasDocs = orderCount > 0 || wzCount > 0 || invCount > 0;
  const showAmounts = orderCount > 1 || wzCount > 1 || invCount > 1;

  return (
    <>
      <tr className={cn('border-b border-slate-200 bg-white transition-colors', hasDocs && 'cursor-pointer hover:bg-slate-50/80')} onClick={() => hasDocs && setOpen((v) => !v)}>
        <td className={cn('py-2 pr-3 text-xs text-slate-600', open ? 'border-l-[3px] border-primary pl-7' : 'pl-8')}>
          <span className="flex items-center gap-1.5">
            {hasDocs && (
              <svg viewBox="0 0 24 24" fill="none" className={cn('h-3 w-3 shrink-0 text-slate-400 transition-transform', open && 'rotate-90')} stroke="currentColor" strokeWidth={2.5}>
                <path d="M9 18l6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
            {fmt(day.date)}
          </span>
        </td>
        {cols.map((g) => (
          <td key={g} className={cn('py-2 pr-3 text-xs', g === 'invoices' ? 'text-right text-primary' : 'text-right')}>
            {g === 'invoices'
              ? <InvoiceLinks numbers={day.invoice_numbers ?? []} uuids={day.invoice_uuids ?? {}} />
              : groupCell(row, g, unit, mode)}
          </td>
        ))}
      </tr>
      {open && hasDocs && (() => {
        const orderEntries = Object.entries(day.order_docs ?? {});
        const wzEntries = Object.entries(day.wz_docs ?? {});
        const invEntries = Object.entries(day.inv_docs ?? {});
        const maxRows = Math.max(orderEntries.length, wzEntries.length, invEntries.length);
        const qtyStr = (d: { qty: string }) => {
          const n = parseFloat(d.qty);
          return n % 1 === 0 ? n.toFixed(0) : n.toFixed(2);
        };
        const valStr = (d: { gross: string; net: string }) => {
          const v = parseFloat(mode === 'net' ? d.net : d.gross);
          return v === 0 ? '—' : v.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' zł';
        };
        return Array.from({ length: maxRows }).map((_, i) => {
          const [oNum, oDoc] = orderEntries[i] ?? [null, null];
          const [wNum, wDoc] = wzEntries[i] ?? [null, null];
          const [iNum, iDoc] = invEntries[i] ?? [null, null];
          const isLast = i === maxRows - 1;
          return (
            <tr key={i} className={cn('bg-slate-50/80', isLast ? 'border-b-2 border-slate-200' : 'border-b border-slate-100')}>
              <td className="border-l-[3px] border-primary py-2 pl-11 pr-3 text-xs text-slate-400 align-top">{i === 0 ? 'dok.' : ''}</td>
              {cols.map((g) => (
                <td key={g} className="py-2 pr-3 align-top text-right">
                  {g === 'order' && oDoc && (
                    <div className="flex flex-col items-end leading-snug">
                      <a href={`/orders/${oDoc.uuid}`} onClick={(e) => e.stopPropagation()} className="text-xs font-medium text-primary hover:underline">{oNum}</a>
                      {showAmounts && <span className="text-xs tabular-nums text-slate-500">{qtyStr(oDoc)} {unit}</span>}
                      {showAmounts && <span className="text-xs tabular-nums text-slate-400">{valStr(oDoc)}</span>}
                    </div>
                  )}
                  {g === 'wz' && wDoc && (
                    <div className="flex flex-col items-end leading-snug">
                      <a href={`/delivery/${wDoc.uuid}`} onClick={(e) => e.stopPropagation()} className="text-xs font-medium text-primary hover:underline">{wNum}</a>
                      {showAmounts && <span className="text-xs tabular-nums text-slate-500">{qtyStr(wDoc)} {unit}</span>}
                      {showAmounts && <span className="text-xs tabular-nums text-slate-400">{valStr(wDoc)}</span>}
                    </div>
                  )}
                  {g === 'invoices' && iDoc && (
                    <div className="flex flex-col items-end leading-snug">
                      <a href={`/invoices/${iDoc.uuid}`} onClick={(e) => e.stopPropagation()} className="text-xs font-medium text-primary hover:underline">{iNum}</a>
                      {showAmounts && <span className="text-xs tabular-nums text-slate-500">{qtyStr(iDoc)} {unit}</span>}
                      {showAmounts && <span className="text-xs tabular-nums text-slate-400">{valStr(iDoc)}</span>}
                    </div>
                  )}
                </td>
              ))}
            </tr>
          );
        });
      })()}
    </>
  );
}

function TotalsRow({ totals, cols, unit, mode }: { totals: ShopReconProduct['totals']; cols: ColGroup[]; unit: string; mode: PriceMode }) {
  const row = totals as unknown as Record<string, string>;
  return (
    <tr className="border-t border-slate-200 bg-slate-50">
      <td className="py-2 pl-8 pr-3 text-xs font-semibold text-slate-700">Suma</td>
      {cols.map((g) => (
        <td key={g} className={cn('py-2 pr-3 text-xs font-semibold', g === 'invoices' ? 'text-right text-primary' : 'text-right')}>
          {g === 'invoices'
            ? <InvoiceLinks numbers={totals.invoice_numbers} uuids={(totals as unknown as ShopReconDay).invoice_uuids ?? {}} />
            : groupCell(row, g, unit, mode, true)}
        </td>
      ))}
    </tr>
  );
}

/** Returns true if the product has any WZ activity or invoices (order-only rows are hidden) */
function productHasData(product: ShopReconProduct): boolean {
  const t = product.totals;
  return (
    parseFloat(t.wz_qty) !== 0 ||
    parseFloat(t.return_qty) !== 0 ||
    parseFloat(t.net_qty) !== 0 ||
    t.invoice_numbers.length > 0
  );
}

function ProductAccordion({ product, cols, mode }: { product: ShopReconProduct; cols: ColGroup[]; mode: PriceMode }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <tr
        className="cursor-pointer border-b border-slate-200 bg-slate-50 hover:bg-slate-100/60"
        onClick={() => setOpen((v) => !v)}
      >
        <td className="py-2.5 pl-4 pr-3">
          <div className="flex items-center gap-2">
            <ReportExpandIcon open={open} />
            <span className="text-sm font-medium text-slate-800">{product.product_name}</span>
            <span className="text-xs text-slate-400">{product.unit}</span>
          </div>
        </td>
        {cols.map((g) => (
          <td key={g} className={cn('py-2.5 pr-3 text-xs font-semibold', g === 'invoices' ? 'text-right text-primary' : 'text-right')}>
            {g === 'invoices'
              ? <InvoiceLinks numbers={product.totals.invoice_numbers} uuids={(product.totals as unknown as ShopReconDay).invoice_uuids ?? {}} />
              : groupCell(product.totals as unknown as Record<string, string>, g, product.unit, mode)}
          </td>
        ))}
      </tr>
      {open && product.days.map((day) => (
        <DayRow key={day.date} day={day} cols={cols} unit={product.unit} mode={mode} colSpan={cols.length + 1} />
      ))}
    </>
  );
}

function CustomerAccordion({ customer, cols, mode }: { customer: ShopReconCustomer; cols: ColGroup[]; mode: PriceMode }) {
  const [open, setOpen] = useState(true);
  const activeProducts = customer.products.filter(productHasData);
  if (activeProducts.length === 0) return null;

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white md:rounded-3xl">
      {/* customer header */}
      <button
        type="button"
        className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left hover:bg-slate-50/60"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="text-sm font-semibold text-slate-900">{customer.customer_name}</span>
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-400">{activeProducts.length} prod.</span>
          <ReportExpandIcon open={open} />
        </div>
      </button>

      {open && (
        <div className="overflow-x-auto border-t border-slate-200">
          <table className={reportTableClass}>
            <thead>
              <tr>
                <th className={cn(reportThClass, 'min-w-[140px]')}>Produkt / dzień</th>
                {cols.filter((g) => ALL_GROUPS.some((x) => x.key === g)).map((g) => {
                  const def = ALL_GROUPS.find((x) => x.key === g)!;
                  return (
                    <th key={g} className={cn(reportThClass, 'text-right')}>
                      {g === 'invoices' ? def.label : (
                        <span className="flex flex-col items-end leading-tight">
                          <span>{def.label}</span>
                          <span className="font-normal text-slate-400">il. / kwota ({mode === 'gross' ? 'B' : 'N'})</span>
                        </span>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {activeProducts.map((product) => (
                <ProductAccordion key={product.product_id} product={product} cols={cols} mode={mode} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ── Aggregate view (all customers summed, product x day) ── */
type AggDayCustomer = {
  customer_name: string;
  day: ShopReconDay;
};

type AggDay = {
  totals: ShopReconDay;
  customers: AggDayCustomer[];
};

type AggProduct = {
  product_id: string;
  product_name: string;
  unit: string;
  days: Record<string, AggDay>;
};

function aggregateByProduct(customers: ShopReconCustomer[]): AggProduct[] {
  const add = (a: string, b: string) => String((parseFloat(a) + parseFloat(b)).toFixed(2));
  const map = new Map<string, AggProduct>();

  for (const c of customers) {
    for (const p of c.products) {
      if (!map.has(p.product_id)) {
        map.set(p.product_id, { product_id: p.product_id, product_name: p.product_name, unit: p.unit, days: {} });
      }
      const agg = map.get(p.product_id)!;
      for (const day of p.days) {
        if (!agg.days[day.date]) {
          agg.days[day.date] = { totals: { ...day }, customers: [] };
        } else {
          const t = agg.days[day.date].totals;
          t.order_qty = add(t.order_qty, day.order_qty);
          t.order_gross = add(t.order_gross, day.order_gross);
          t.order_net = add(t.order_net, day.order_net);
          t.wz_qty = add(t.wz_qty, day.wz_qty);
          t.wz_gross = add(t.wz_gross, day.wz_gross);
          t.wz_net = add(t.wz_net, day.wz_net);
          t.return_qty = add(t.return_qty, day.return_qty);
          t.return_gross = add(t.return_gross, day.return_gross);
          t.return_net = add(t.return_net, day.return_net);
          t.net_qty = add(t.net_qty, day.net_qty);
          t.net_gross = add(t.net_gross, day.net_gross);
          t.net_net = add(t.net_net, day.net_net);
          t.inv_qty = add(t.inv_qty, day.inv_qty);
          t.inv_gross = add(t.inv_gross, day.inv_gross);
          t.inv_net = add(t.inv_net, day.inv_net);
          t.invoice_numbers = [...new Set([...t.invoice_numbers, ...day.invoice_numbers])];
        }
        agg.days[day.date].customers.push({ customer_name: c.customer_name, day });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => a.product_name.localeCompare(b.product_name, 'pl'));
}

function AggDayRow({ date, aggDay, unit, cols, mode }: { date: string; aggDay: AggDay; unit: string; cols: ColGroup[]; mode: PriceMode }) {
  const [open, setOpen] = useState(false);
  const totals = aggDay.totals as unknown as Record<string, string>;
  const hasMultiple = aggDay.customers.length > 0;

  return (
    <>
      <tr className={cn(reportRowClass, hasMultiple && 'cursor-pointer hover:bg-slate-50')} onClick={() => hasMultiple && setOpen((v) => !v)}>
        <td className={cn('py-2 pr-3 text-xs text-slate-500', open ? 'border-l-2 border-primary/30 pl-7' : 'pl-8')}>
          <span className="flex items-center gap-1.5">
            {hasMultiple && (
              <svg viewBox="0 0 24 24" fill="none" className={cn('h-3 w-3 shrink-0 text-slate-400 transition-transform', open && 'rotate-90')} stroke="currentColor" strokeWidth={2.5}>
                <path d="M9 18l6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
            {fmt(date)}
          </span>
        </td>
        {cols.map((g) => (
          <td key={g} className={cn('py-2 pr-3 text-xs', g === 'invoices' ? 'text-right text-primary' : 'text-right')}>
            {g === 'invoices'
              ? <InvoiceLinks numbers={aggDay.totals.invoice_numbers ?? []} uuids={{}} />
              : groupCell(totals, g, unit, mode)}
          </td>
        ))}
      </tr>
      {open && aggDay.customers.map(({ customer_name, day }, i) => {
        const d = day as unknown as Record<string, string>;
        const orderEntries = Object.entries(day.order_docs ?? {});
        const wzEntries = Object.entries(day.wz_docs ?? {});
        const invEntries = Object.entries(day.inv_docs ?? {});
        return (
          <tr key={i} className="bg-slate-50">
            <td className="border-l-2 border-primary/30 py-1.5 pl-9 pr-3 text-xs font-medium text-slate-700">{customer_name}</td>
            {cols.map((g) => (
              <td key={g} className="py-1.5 pr-3 text-right">
                {g === 'order' ? (
                  <div className="flex flex-col items-end gap-0.5">
                    {groupCell(d, g, unit, mode)}
                    {orderEntries.map(([num, doc]) => (
                      <a key={num} href={`/orders/${doc.uuid}`} onClick={(e) => e.stopPropagation()} className="text-xs font-medium text-primary hover:underline">{num}</a>
                    ))}
                  </div>
                ) : g === 'wz' ? (
                  <div className="flex flex-col items-end gap-0.5">
                    {groupCell(d, g, unit, mode)}
                    {wzEntries.map(([num, doc]) => (
                      <a key={num} href={`/delivery/${doc.uuid}`} onClick={(e) => e.stopPropagation()} className="text-xs font-medium text-primary hover:underline">{num}</a>
                    ))}
                  </div>
                ) : g === 'invoices' ? (
                  <InvoiceLinks numbers={day.invoice_numbers ?? []} uuids={day.invoice_uuids ?? {}} />
                ) : (
                  <span className="text-xs">{groupCell(d, g, unit, mode)}</span>
                )}
              </td>
            ))}
          </tr>
        );
      })}
    </>
  );
}

function AggProductRow({ product, cols, mode }: { product: AggProduct; cols: ColGroup[]; mode: PriceMode }) {
  const [open, setOpen] = useState(false);
  const days = Object.entries(product.days).sort(([a], [b]) => a.localeCompare(b));

  // Grand totals across all days
  const totals: Record<string, number> = {};
  for (const [, aggDay] of days) {
    const t = aggDay.totals as unknown as Record<string, string>;
    for (const g of ['order', 'wz', 'return', 'invoiced'] as ColGroup[]) {
      const vk = valueKey(g, mode);
      const qk = qtyKey(g);
      totals[vk] = (totals[vk] ?? 0) + parseFloat(t[vk] ?? '0');
      totals[qk] = (totals[qk] ?? 0) + parseFloat(t[qk] ?? '0');
    }
    totals['inv_qty'] = (totals['inv_qty'] ?? 0) + parseFloat(aggDay.totals.inv_qty ?? '0');
    totals['inv_gross'] = (totals['inv_gross'] ?? 0) + parseFloat(aggDay.totals.inv_gross ?? '0');
    totals['inv_net'] = (totals['inv_net'] ?? 0) + parseFloat(aggDay.totals.inv_net ?? '0');
  }

  const fmtTotals = (g: ColGroup) => {
    if (g === 'invoices') return null;
    const qty = totals[qtyKey(g)] ?? 0;
    const val = totals[valueKey(g, mode)] ?? 0;
    const qtyStr = qty === 0 ? '—' : `${qty % 1 === 0 ? qty.toFixed(0) : qty.toFixed(2)} ${product.unit}`;
    const valStr = val === 0 ? '—' : val.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' zł';
    return (
      <span className="flex flex-col items-end leading-tight">
        <span className="font-semibold tabular-nums text-slate-900">{qtyStr}</span>
        <span className="tabular-nums text-slate-500">{valStr}</span>
      </span>
    );
  };

  return (
    <>
      <tr className="cursor-pointer border-b border-slate-100 bg-slate-50/60 hover:bg-slate-100/60" onClick={() => setOpen((v) => !v)}>
        <td className="py-2.5 pl-4 pr-3">
          <div className="flex items-center gap-2">
            <ReportExpandIcon open={open} />
            <span className="text-sm font-medium text-slate-800">{product.product_name}</span>
            <span className="text-xs text-slate-400">{product.unit}</span>
          </div>
        </td>
        {cols.map((g) => (
          <td key={g} className={cn('py-2.5 pr-3 text-xs', g === 'invoices' ? 'text-right text-primary' : 'text-right')}>
            {fmtTotals(g)}
          </td>
        ))}
      </tr>
      {open && days.map(([date, aggDay]) => (
        <AggDayRow key={date} date={date} aggDay={aggDay} unit={product.unit} cols={cols} mode={mode} />
      ))}
    </>
  );
}

function AggView({ data, cols, mode }: { data: ShopReconCustomer[]; cols: ColGroup[]; mode: PriceMode }) {
  const products = aggregateByProduct(data);
  if (products.length === 0) return <p className="text-sm text-slate-500">Brak danych.</p>;
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white md:rounded-3xl">
      <table className={reportTableClass}>
        <thead>
          <tr>
            <th className={cn(reportThClass, 'min-w-[140px]')}>Produkt / dzień</th>
            {cols.filter((g) => ALL_GROUPS.some((x) => x.key === g)).map((g) => {
              const def = ALL_GROUPS.find((x) => x.key === g)!;
              return (
                <th key={g} className={cn(reportThClass, 'text-right')}>
                  {g === 'invoices' ? def.label : (
                    <span className="flex flex-col items-end leading-tight">
                      <span>{def.label}</span>
                      <span className="font-normal text-slate-400">il. / kwota ({mode === 'gross' ? 'B' : 'N'})</span>
                    </span>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {products.map((p) => (
            <AggProductRow key={p.product_id} product={p} cols={cols} mode={mode} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── Summary accordion ── */
function SummaryAccordion({ data, cols, mode }: { data: ShopReconCustomer[]; cols: ColGroup[]; mode: PriceMode }) {
  const [open, setOpen] = useState(false);

  // Aggregate per product across all customers and all days
  const products = useMemo(() => {
    const map = new Map<string, { product_id: string; product_name: string; unit: string; totals: Record<string, number> }>();
    const add = (key: string, v: string, map2: Record<string, number>) => {
      map2[key] = (map2[key] ?? 0) + parseFloat(v || '0');
    };
    for (const c of data) {
      for (const p of c.products) {
        if (!map.has(p.product_id)) {
          map.set(p.product_id, { product_id: p.product_id, product_name: p.product_name, unit: p.unit, totals: {} });
        }
        const entry = map.get(p.product_id)!;
        for (const day of p.days) {
          add('order_qty', day.order_qty, entry.totals);
          add('order_gross', day.order_gross, entry.totals);
          add('order_net', day.order_net, entry.totals);
          add('wz_qty', day.wz_qty, entry.totals);
          add('wz_gross', day.wz_gross, entry.totals);
          add('wz_net', day.wz_net, entry.totals);
          add('return_qty', day.return_qty, entry.totals);
          add('return_gross', day.return_gross, entry.totals);
          add('return_net', day.return_net, entry.totals);
          add('inv_qty', day.inv_qty, entry.totals);
          add('inv_gross', day.inv_gross, entry.totals);
          add('inv_net', day.inv_net, entry.totals);
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => a.product_name.localeCompare(b.product_name, 'pl'));
  }, [data]);

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white md:rounded-3xl">
      <button type="button" onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50/60">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10">
            <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4 text-primary" stroke="currentColor" strokeWidth={2} aria-hidden>
              <path d="M9 17H7A5 5 0 017 7h2M15 7h2a5 5 0 010 10h-2M8 12h8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <span className="text-sm font-semibold text-slate-900">Podsumowanie okresu</span>
          <span className="text-xs text-slate-400">{products.length} produktów</span>
        </div>
        <svg viewBox="0 0 24 24" fill="none" className={cn('h-4 w-4 shrink-0 text-slate-400 transition-transform', open && 'rotate-180')} stroke="currentColor" strokeWidth={2.5}>
          <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div className="border-t border-slate-200">
          <table className={reportTableClass}>
            <thead>
              <tr>
                <th className={cn(reportThClass, 'min-w-[160px]')}>Produkt</th>
                {cols.filter((g) => ALL_GROUPS.some((x) => x.key === g) && g !== 'invoices').map((g) => {
                  const def = ALL_GROUPS.find((x) => x.key === g)!;
                  return (
                    <th key={g} className={cn(reportThClass, 'text-right')}>
                      <span className="flex flex-col items-end leading-tight">
                        <span>{def.label}</span>
                        <span className="font-normal text-slate-400">il. / kwota ({mode === 'gross' ? 'B' : 'N'})</span>
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {products.map((p) => {
                const t = p.totals as Record<string, number>;
                return (
                  <tr key={p.product_id} className="border-b border-slate-100 hover:bg-slate-50/60">
                    <td className="py-2.5 pl-4 pr-3 text-sm font-medium text-slate-800">
                      {p.product_name}
                      <span className="ml-1.5 text-xs font-normal text-slate-400">{p.unit}</span>
                    </td>
                    {cols.filter((g) => g !== 'invoices').map((g) => {
                      const qty = t[qtyKey(g)] ?? 0;
                      const val = t[valueKey(g, mode)] ?? 0;
                      const qtyStr = qty === 0 ? '—' : `${qty % 1 === 0 ? qty.toFixed(0) : qty.toFixed(2)} ${p.unit}`;
                      const valStr = val === 0 ? '' : val.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' zł';
                      return (
                        <td key={g} className="py-2.5 pr-3 text-right">
                          <span className="flex flex-col items-end leading-tight">
                            <span className="text-sm font-semibold tabular-nums text-slate-900">{qtyStr}</span>
                            {valStr && <span className="text-xs tabular-nums text-slate-400">{valStr}</span>}
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const PREF_KEY = 'shop_reconciliation';

/* Grupy zawierające kwoty — ukrywane gdy user nie ma can_see_prices */
const VALUE_GROUPS: ColGroup[] = ['order', 'wz', 'return', 'invoiced'];

/* ── main page ── */
export function ShopReconciliationPage() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canSeePrices = user?.permissions?.can_see_prices !== false;
  const [dateFrom, setDateFrom] = useState(daysAgo(13));
  const [dateTo, setDateTo] = useState(today());
  const [customerId, setCustomerId] = useState('');
  /* load preferences */
  const { data: prefData, isSuccess: prefsReady } = useQuery({
    queryKey: ['user-preferences'],
    queryFn: () => userPreferenceService.getPreferences(),
    staleTime: Infinity,
  });

  const savedPref = prefsReady
    ? (prefData[PREF_KEY] as { cols?: ColGroup[]; priceMode?: PriceMode } | undefined)
    : undefined;

  const [cols, setCols] = useState<ColGroup[]>(DEFAULT_GROUPS);
  const [priceMode, setPriceMode] = useState<PriceMode>('gross');
  const [viewMode, setViewMode] = useState<'per-customer' | 'aggregate'>('per-customer');
  const prefsApplied = useRef(false);

  useEffect(() => {
    if (prefsApplied.current || !prefsReady) return;
    prefsApplied.current = true;
    const validGroups = ALL_GROUPS.map((g) => g.key);
    const savedCols = (savedPref?.cols ?? []).filter((c) => validGroups.includes(c as ColGroup));
    if (savedCols.length) setCols(savedCols as ColGroup[]);
    if (savedPref?.priceMode) setPriceMode(savedPref.priceMode);
  }, [prefsReady, savedPref]);

  /* save preferences (debounced 800 ms) */
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { mutate: savePrefs } = useMutation({
    mutationFn: (patch: { cols: ColGroup[]; priceMode: PriceMode }) =>
      userPreferenceService.patchPreferences({ [PREF_KEY]: patch }),
    onSuccess: (data) => queryClient.setQueryData(['user-preferences'], data),
  });

  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

  const scheduleSave = useCallback((nextCols: ColGroup[], nextMode: PriceMode) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => savePrefs({ cols: nextCols, priceMode: nextMode }), 800);
  }, [savePrefs]);

  const handleColsChange = (next: ColGroup[]) => { setCols(next); scheduleSave(next, priceMode); };
  const handleModeChange = (next: PriceMode) => { setPriceMode(next); scheduleSave(cols, next); };

  /* jeśli user nie ma prawa do cen — ukryj grupy zawierające kwoty */
  const visibleCols = canSeePrices ? cols : cols.filter((g) => !VALUE_GROUPS.includes(g));

  const { data, isLoading, isError } = useQuery({
    queryKey: ['shop-reconciliation', dateFrom, dateTo, customerId],
    queryFn: () =>
      reportingService.fetchShopReconciliation({
        date_from: dateFrom,
        date_to: dateTo,
        ...(customerId ? { customer_id: customerId } : {}),
      }),
    enabled: Boolean(dateFrom && dateTo),
  });

  const navigate = useNavigate();
  const { data: customersData } = useAllActiveCustomersQuery('');
  const customers = customersData?.results ?? [];

  return (
    <ReportShell>
      {/* Header */}
      <header className="flex items-center gap-3">
        <button type="button" onClick={() => navigate(-1)}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200 md:h-10 md:w-10"
          aria-label="Wróć">
          <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5" stroke="currentColor" strokeWidth={2.5} aria-hidden>
            <path d="M15 19l-7-7 7-7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <div className="min-w-0">
          <h1 className={reportTitleClass}>Raport dzienny</h1>
          <p className={reportSubtitleClass}>Zamówienia, WZ, zwroty i faktury per klient, produkt i dzień</p>
        </div>
      </header>

      {/* Filtry */}
      <section className="rounded-2xl border border-slate-200 bg-white px-4 py-4 md:rounded-3xl md:px-5">
        {/* Presety */}
        <div className="mb-3 flex flex-wrap gap-2">
          {PRESETS.map((p) => {
            const active = dateFrom === p.from && dateTo === p.to;
            return (
              <button key={p.label} type="button"
                onClick={() => { setDateFrom(p.from); setDateTo(p.to); }}
                className={cn(reportPresetClass,
                  active ? 'border-primary bg-primary text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                )}
                aria-pressed={active}>
                {p.label}
              </button>
            );
          })}
        </div>

        {/* Daty + klient */}
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className={reportLabelClass} htmlFor="sr-from">Od</label>
            <input id="sr-from" type="date" className="date-pill w-full bg-white" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
          </div>
          <div>
            <label className={reportLabelClass} htmlFor="sr-to">Do</label>
            <input id="sr-to" type="date" className="date-pill w-full bg-white" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
          </div>
          <div>
            <label className={reportLabelClass} htmlFor="sr-customer">Klient</label>
            <div className="relative">
              <select id="sr-customer" className="select-pill w-full bg-white" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                <option value="">Wszyscy klienci</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <svg className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
                <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
          </div>
        </div>

        {/* Kwoty + widok */}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {canSeePrices && (
            <div className="flex overflow-hidden rounded-xl border border-slate-200">
              {(['gross', 'net'] as PriceMode[]).map((m) => (
                <button key={m} type="button" onClick={() => handleModeChange(m)}
                  className={cn('px-4 py-2 text-sm font-medium transition-colors',
                    priceMode === m ? 'bg-primary text-white' : 'bg-white text-slate-700 hover:bg-slate-50')}>
                  {m === 'gross' ? 'Brutto' : 'Netto'}
                </button>
              ))}
            </div>
          )}
          <div className="flex overflow-hidden rounded-xl border border-slate-200">
            {(['per-customer', 'aggregate'] as const).map((v) => (
              <button key={v} type="button" onClick={() => setViewMode(v)}
                className={cn('px-4 py-2 text-sm font-medium transition-colors',
                  viewMode === v ? 'bg-primary text-white' : 'bg-white text-slate-700 hover:bg-slate-50')}>
                {v === 'per-customer' ? 'Per klient' : 'Łącznie'}
              </button>
            ))}
          </div>
          <ColToggle cols={cols} onChange={handleColsChange} canSeePrices={canSeePrices} />
        </div>
      </section>

      {/* Summary accordion */}
      {data && data.length > 0 && <SummaryAccordion data={data} cols={visibleCols} mode={priceMode} />}

      {/* results */}
      {isLoading && (
        <p className="text-sm text-slate-500">Ładowanie…</p>
      )}
      {isError && (
        <p className="text-sm text-red-600">Nie udało się pobrać danych.</p>
      )}
      {!isLoading && !isError && data?.length === 0 && (
        <p className="text-sm text-slate-500">Brak danych dla wybranego okresu.</p>
      )}
      {viewMode === 'aggregate'
        ? <AggView data={data ?? []} cols={visibleCols} mode={priceMode} />
        : (data ?? []).map((customer) => (
            <CustomerAccordion key={customer.customer_id} customer={customer} cols={visibleCols} mode={priceMode} />
          ))
      }
    </ReportShell>
  );
}
