import { createElement } from 'react';
import { WZPrintView, type WzPrintSettings, type FoodLabelData } from '@/components/print/WZPrintView';
import { openPrintFrame } from '@/lib/printFrame';
import type { DeliveryDocumentPreviewPayload } from '@/types';

const ROOT_ID = 'wz-multi-print-root';

function buildExtraStyles(copies: 1 | 2 | 3): string {
  const base = `.wz-print-scope { position: relative !important; left: auto !important; top: auto !important; width: 100% !important; }`;

  if (copies === 3) {
    return `
      @page { size: A4 portrait; margin: 0; }
      @media print {
        ${base}
        html, body { width: 210mm; margin: 0; padding: 0; }
        .wz-copies-grid { display: flex; flex-direction: column; width: 210mm; }
        .wz-copies-grid > div { padding: 3mm 6mm; box-sizing: border-box; border-bottom: 1px dashed #bbb; page-break-inside: avoid; break-inside: avoid; }
        .wz-copies-grid > div:last-child { border-bottom: none; }
        .wz-print-scope { font-size: 7.5px; padding: 0 !important; }
        .wz-print-title { font-size: 10px !important; margin-bottom: 2px !important; }
        .wz-print-title-block { margin-bottom: 4px !important; padding-bottom: 3px !important; }
        .wz-print-doc-box { padding: 2px 5px !important; min-width: 90px !important; }
        .wz-print-doc-number { font-size: 8px !important; }
        .wz-print-doc-date { font-size: 7px !important; }
        .wz-print-parties { margin-bottom: 4px !important; gap: 4px 8px !important; }
        .wz-print-party-box { padding: 2px 5px !important; }
        .wz-print-party-box p { margin: 0 !important; line-height: 1.3 !important; }
        .wz-print-table-wrap { margin-bottom: 4px !important; }
        .wz-print-table th, .wz-print-table td { padding: 1px 3px !important; line-height: 1.3 !important; }
        .wz-print-signatures { margin-top: 5px !important; gap: 6px !important; }
        .wz-print-signatures > div { padding: 3px 5px !important; }
        .wz-print-footer { display: none !important; }
        .wz-food-label-cut { display: none !important; }
        .wz-food-labels { margin-top: 2mm !important; }
        .wz-food-label-block { font-size: 6px !important; padding: 2px 4px !important; margin-bottom: 2px !important; display: flex !important; gap: 6px !important; align-items: flex-start !important; }
        .wz-food-label-name { font-size: 7px !important; margin: 0 0 0 !important; white-space: nowrap; min-width: 30mm; }
        .wz-food-label-body { flex: 1; display: flex; flex-direction: column; gap: 1px !important; }
        .wz-food-label-row { font-size: 6px !important; margin: 0 !important; }
        .wz-food-label-meta { flex-direction: row !important; flex-wrap: wrap; gap: 0 8px !important; margin-top: 1px !important; }
        .wz-food-label-meta p { font-size: 6px !important; white-space: nowrap; }
        .wz-food-label-meta-row { gap: 8px !important; }
        .wz-multi-page-break { page-break-after: always; break-after: page; }
      }
    `;
  }

  if (copies === 2) {
    return `
      @page { size: A4 portrait; margin: 0; }
      @media print {
        ${base}
        html, body { width: 210mm; margin: 0; padding: 0; }
        .wz-copies-grid { display: flex; flex-direction: column; width: 210mm; }
        .wz-copies-grid > div { padding: 4mm 8mm; box-sizing: border-box; border-bottom: 1px dashed #bbb; page-break-inside: avoid; break-inside: avoid; }
        .wz-copies-grid > div:last-child { border-bottom: none; }
        .wz-print-scope { font-size: 9px; padding: 0 !important; }
        .wz-print-title { font-size: 13px !important; }
        .wz-print-title-block { margin-bottom: 5px !important; padding-bottom: 4px !important; }
        .wz-print-doc-number { font-size: 10px !important; }
        .wz-print-doc-date { font-size: 8px !important; }
        .wz-print-parties { margin-bottom: 6px !important; gap: 6px 10px !important; }
        .wz-print-party-box { padding: 3px 6px !important; }
        .wz-print-table-wrap { margin-bottom: 6px !important; }
        .wz-print-table th, .wz-print-table td { padding: 2px 4px !important; }
        .wz-print-signatures { margin-top: 6px !important; }
        .wz-print-footer { margin-top: 4px !important; padding-top: 3px !important; font-size: 7px !important; }
        .wz-food-label-cut { display: none !important; }
        .wz-food-labels { margin-top: 3mm !important; }
        .wz-food-label-block { font-size: 7.5px !important; padding: 2px 5px !important; margin-bottom: 2px !important; display: flex !important; gap: 8px !important; align-items: flex-start !important; }
        .wz-food-label-name { font-size: 8px !important; margin: 0 !important; white-space: nowrap; min-width: 28mm; }
        .wz-food-label-body { flex: 1; display: flex; flex-direction: column; gap: 1px !important; }
        .wz-food-label-row { font-size: 7.5px !important; margin: 0 !important; }
        .wz-food-label-meta { flex-direction: row !important; flex-wrap: wrap; gap: 0 10px !important; margin-top: 1px !important; }
        .wz-food-label-meta p { font-size: 7px !important; white-space: nowrap; }
        .wz-food-label-meta-row { gap: 10px !important; }
        .wz-multi-page-break { page-break-after: always; break-after: page; }
      }
    `;
  }

  return `
    @page { size: A4 portrait; }
    @media print {
      ${base}
      .wz-multi-page-break { page-break-after: always; break-after: page; }
    }
  `;
}

export function openMultiWZPrintWindow(previews: DeliveryDocumentPreviewPayload[], printSettings?: WzPrintSettings, foodLabels?: FoodLabelData[]): boolean {
  if (previews.length === 0) return false;

  const copies: 1 | 2 | 3 = (printSettings?.wz_print_copies === 3) ? 3 : (printSettings?.wz_print_copies === 2) ? 2 : 1;

  const title =
    previews.length === 1
      ? `WZ ${previews[0]!.document.document_number?.trim() || previews[0]!.document.id.slice(0, 8)}`
      : `WZ — ${previews.length} dokumentów`;

  const duplicate = printSettings?.wz_print_duplicate ?? false;
  const labelsForPrint = foodLabels ?? [];

  function foodLabelsForPreview(preview: DeliveryDocumentPreviewPayload): FoodLabelData[] {
    if (labelsForPrint.length === 0) return [];
    if (previews.length === 1) return labelsForPrint;
    const names = new Set((preview.items ?? []).map((it) => it.product_name.trim().toLowerCase()));
    return labelsForPrint.filter((l) => names.has(l.product_name.trim().toLowerCase()));
  }

  let element;
  if (copies > 1) {
    // Each WZ strip has its own labels underneath — compact horizontal layout via CSS
    const strips = duplicate ? previews.flatMap(p => [p, p]) : previews;
    const pages: DeliveryDocumentPreviewPayload[][] = [];
    for (let i = 0; i < strips.length; i += copies) {
      pages.push(strips.slice(i, i + copies));
    }
    element = createElement(
      'div',
      null,
      ...pages.map((page, pi) =>
        createElement(
          'div',
          {
            key: pi,
            className: pi < pages.length - 1 ? 'wz-multi-page-break' : undefined,
          },
          createElement(
            'div',
            { className: 'wz-copies-grid' },
            ...page.map((preview, ci) =>
              createElement('div', { key: `${preview.document.id}-${ci}` },
                createElement(WZPrintView, { preview, printSettings, foodLabels: foodLabelsForPreview(preview) }),
              ),
            ),
          ),
        ),
      ),
    );
  } else {
    const strips = duplicate ? previews.flatMap(p => [p, p]) : previews;
    element = createElement(
      'div',
      null,
      ...strips.map((preview, i) =>
        createElement(
          'div',
          {
            key: `${preview.document.id}-${i}`,
            className: i < strips.length - 1 ? 'wz-multi-page-break' : undefined,
          },
          createElement(WZPrintView, { preview, printSettings, foodLabels: foodLabelsForPreview(preview) }),
        ),
      ),
    );
  }

  return openPrintFrame({ title, rootId: ROOT_ID, element, extraStyles: buildExtraStyles(copies) });
}
