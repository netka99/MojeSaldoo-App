import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { openMultiWZPrintWindow } from '@/lib/openMultiWZPrintWindow';
import { useAllProductsQuery } from '@/query/use-products';
import type { FoodLabelData } from '@/components/print/WZPrintView';
import type { DeliveryDocumentPreviewPayload } from '@/types';
import type { CompanyWorkflowSettings } from '@/types';
import type { Product } from '@/types';

function todayDDMMYYYY(): string {
  const d = new Date();
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
}

function addDays(ddmmyyyy: string, days: number): string {
  const [dd, mm, yyyy] = ddmmyyyy.split('.').map(Number);
  if (!dd || !mm || !yyyy) return '';
  const d = new Date(yyyy, mm - 1, dd);
  d.setDate(d.getDate() + days);
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
}

function resolveBatchNumber(
  product: Product,
  preview: DeliveryDocumentPreviewPayload,
  workflowSettings: CompanyWorkflowSettings,
  productionDate: string,
): string {
  const format = product.batch_number_format ?? workflowSettings.wz_food_label_batch_format ?? 'production_date';
  switch (format) {
    case 'wz_number':
      return preview.document.document_number?.trim() ?? '';
    case 'sku_date':
      return product.sku ? `${product.sku}/${productionDate}` : productionDate;
    case 'manual':
      return '';
    default:
      return productionDate;
  }
}

type LabelRow = FoodLabelData & { _product_id: string; _shelf_life_days: number | null };

function buildRows(
  previews: DeliveryDocumentPreviewPayload[],
  allProducts: Product[],
  workflowSettings: CompanyWorkflowSettings,
): LabelRow[] {
  const productionDate = todayDDMMYYYY();
  const result: LabelRow[] = [];
  const seen = new Set<string>();

  for (const preview of previews) {
    for (const item of preview.items ?? []) {
      const key = item.product_name.trim().toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      const product = allProducts.find(
        (p) => p.name.trim().toLowerCase() === key,
      );
      if (!product?.ingredients) continue;

      const shelfDays = product.shelf_life_days;
      const expiryDate = shelfDays != null ? addDays(productionDate, shelfDays) : '';
      const batchNumber = resolveBatchNumber(product, preview, workflowSettings, productionDate);

      result.push({
        _product_id: product.id,
        _shelf_life_days: shelfDays,
        product_name: product.name,
        ingredients: product.ingredients ?? '',
        nutritional_info: product.nutritional_info ?? '',
        storage_conditions: product.storage_conditions ?? '',
        net_weight: product.net_weight ?? '',
        production_date: productionDate,
        expiry_date: expiryDate,
        batch_number: batchNumber,
        quantity: item.quantity_actual ?? item.quantity_planned ?? '',
        unit: item.unit ?? '',
      });
    }
  }

  return result;
}

type Props = {
  previews: DeliveryDocumentPreviewPayload[];
  workflowSettings: CompanyWorkflowSettings;
  onClose: () => void;
};

export function WzFoodLabelPrintModal({ previews, workflowSettings, onClose }: Props) {
  const { data: productsData, isPending } = useAllProductsQuery();
  const allProducts = productsData?.results ?? [];

  const [rows, setRows] = useState<LabelRow[]>([]);
  const [initialized, setInitialized] = useState(false);

  // Build rows once products are loaded
  useEffect(() => {
    if (isPending || initialized) return;
    const built = buildRows(previews, allProducts, workflowSettings);
    setRows(built);
    setInitialized(true);
  }, [isPending, allProducts, previews, workflowSettings, initialized]);

  // If loaded but no products have labels — print directly and close
  useEffect(() => {
    if (!initialized) return;
    if (rows.length === 0) {
      openMultiWZPrintWindow(previews, workflowSettings);
      onClose();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialized]);

  function updateRow(idx: number, field: keyof FoodLabelData, value: string) {
    setRows((prev) => prev.map((r, i) => {
      if (i !== idx) return r;
      const updated = { ...r, [field]: value };
      // Auto-update expiry when production date changes
      if (field === 'production_date' && r._shelf_life_days != null) {
        updated.expiry_date = addDays(value, r._shelf_life_days);
      }
      return updated;
    }));
  }

  function handlePrint() {
    const foodLabels: FoodLabelData[] = rows.map(
      ({ _product_id: _, _shelf_life_days: __, ...label }) => label,
    );
    openMultiWZPrintWindow(previews, workflowSettings, foodLabels);
    onClose();
  }

  if (isPending || !initialized) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center">
        <div className="absolute inset-0 bg-black/40" />
        <p className="relative z-10 rounded-xl bg-white px-6 py-4 text-sm text-slate-700">Ładowanie etykiet…</p>
      </div>
    );
  }

  if (rows.length === 0) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal aria-label="Edytuj etykiety przed drukiem">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative z-10 w-full max-w-lg rounded-t-2xl bg-white shadow-apple-float sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Etykiety spożywcze przed drukiem</h2>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100"
            aria-label="Zamknij"
          >
            <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4" aria-hidden>
              <path d="M18 6L6 18M6 6l12 12" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto px-4 py-3 space-y-5">
          {rows.map((row, idx) => (
            <div key={row._product_id} className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{row.product_name}</p>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Data produkcji</label>
                  <input
                    type="text"
                    value={row.production_date}
                    onChange={(e) => updateRow(idx, 'production_date', e.target.value)}
                    className="field-ios"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Termin ważności</label>
                  <input
                    type="text"
                    value={row.expiry_date}
                    onChange={(e) => updateRow(idx, 'expiry_date', e.target.value)}
                    className="field-ios"
                    placeholder="DD.MM.YYYY"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Nr partii</label>
                <input
                  type="text"
                  value={row.batch_number}
                  onChange={(e) => updateRow(idx, 'batch_number', e.target.value)}
                  className="field-ios"
                  placeholder="opcjonalnie"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Skład (ad-hoc)</label>
                <textarea
                  value={row.ingredients}
                  onChange={(e) => updateRow(idx, 'ingredients', e.target.value)}
                  className="field-ios-tall min-h-[3rem] resize-y text-xs"
                />
              </div>
              {idx < rows.length - 1 && <div className="border-b border-slate-100" />}
            </div>
          ))}
        </div>

        <div className="flex gap-2 border-t border-slate-100 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700"
          >
            Anuluj
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className={cn('flex-1 rounded-2xl bg-primary px-4 py-2.5 text-sm font-semibold text-white')}
          >
            Drukuj
          </button>
        </div>
      </div>
    </div>
  );
}
