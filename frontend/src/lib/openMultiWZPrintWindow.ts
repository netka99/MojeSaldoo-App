import { createElement } from 'react';
import { WZPrintView, FoodLabelsPage, type WzPrintSettings, type FoodLabelData } from '@/components/print/WZPrintView';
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
        html, body { width: 210mm; height: 297mm; margin: 0; padding: 0; }
        .wz-copies-grid { display: grid; grid-template-rows: 1fr 1fr 1fr; height: 297mm; width: 210mm; }
        .wz-copies-grid > div { padding: 3mm 6mm; box-sizing: border-box; overflow: hidden; border-bottom: 1px dashed #bbb; }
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
        .wz-multi-page-break { page-break-after: always; break-after: page; }
      }
    `;
  }

  if (copies === 2) {
    return `
      @page { size: A4 portrait; margin: 0; }
      @media print {
        ${base}
        html, body { width: 210mm; height: 297mm; margin: 0; padding: 0; }
        .wz-copies-grid { display: grid; grid-template-rows: 1fr 1fr; height: 297mm; width: 210mm; }
        .wz-copies-grid > div { padding: 5mm 8mm; box-sizing: border-box; overflow: hidden; border-bottom: 1px dashed #bbb; }
        .wz-copies-grid > div:last-child { border-bottom: none; }
        .wz-print-scope { font-size: 9px; padding: 0 !important; }
        .wz-print-title { font-size: 13px !important; }
        .wz-print-title-block { margin-bottom: 6px !important; padding-bottom: 5px !important; }
        .wz-print-doc-number { font-size: 10px !important; }
        .wz-print-doc-date { font-size: 8px !important; }
        .wz-print-parties { margin-bottom: 8px !important; gap: 8px 12px !important; }
        .wz-print-party-box { padding: 5px 8px !important; }
        .wz-print-table-wrap { margin-bottom: 8px !important; }
        .wz-print-table th, .wz-print-table td { padding: 3px 5px !important; }
        .wz-print-signatures { margin-top: 10px !important; }
        .wz-print-footer { margin-top: 6px !important; padding-top: 4px !important; font-size: 7px !important; }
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

  // `copies` = strip size only (how many WZ fit per A4 page).
  // If duplicate is on, each WZ appears twice (oryginał + kopia).
  // All strips are grouped into pages of `copies`.
  const duplicate = printSettings?.wz_print_duplicate ?? false;
  // Food labels are always printed — on a separate page after the WZ strips when copies > 1
  const labelsForPrint = foodLabels ?? [];

  function foodLabelsForPreview(preview: DeliveryDocumentPreviewPayload): FoodLabelData[] {
    if (labelsForPrint.length === 0) return [];
    // If only one WZ — pass all labels directly (modal already filtered for this WZ)
    if (previews.length === 1) return labelsForPrint;
    // Multiple WZ — match by product name
    const names = new Set((preview.items ?? []).map((it) => it.product_name.trim().toLowerCase()));
    return labelsForPrint.filter((l) => names.has(l.product_name.trim().toLowerCase()));
  }

  // Collect all unique labels across all previews for separate-page printing
  const allUniqueLabels: FoodLabelData[] = [];
  if (labelsForPrint.length > 0) {
    const seen = new Set<string>();
    for (const preview of previews) {
      for (const label of foodLabelsForPreview(preview)) {
        const k = label.product_name.trim().toLowerCase();
        if (!seen.has(k)) { seen.add(k); allUniqueLabels.push(label); }
      }
    }
  }

  let element;
  if (copies > 1) {
    const strips = duplicate ? previews.flatMap(p => [p, p]) : previews;
    const pages: DeliveryDocumentPreviewPayload[][] = [];
    for (let i = 0; i < strips.length; i += copies) {
      pages.push(strips.slice(i, i + copies));
    }
    // For multi-copy mode: WZ strips first, then labels on a separate full page
    const hasLabelsPage = allUniqueLabels.length > 0;
    element = createElement(
      'div',
      null,
      ...pages.map((page, pi) =>
        createElement(
          'div',
          {
            key: pi,
            // page-break after every page except the last WZ page (labels page adds its own break)
            className: (pi < pages.length - 1 || hasLabelsPage) ? 'wz-multi-page-break' : undefined,
          },
          createElement(
            'div',
            { className: 'wz-copies-grid' },
            ...page.map((preview, ci) =>
              createElement('div', { key: `${preview.document.id}-${ci}` },
                createElement(WZPrintView, { preview, printSettings }),
              ),
            ),
          ),
        ),
      ),
      // Labels on a separate page (full A4, no WZ content)
      ...(allUniqueLabels.length > 0 ? [
        createElement(
          'div',
          { key: 'labels-page', className: 'wz-print-scope' },
          createElement(FoodLabelsPage, {
            foodLabels: allUniqueLabels,
            wzNumbers: previews.map(p => p.document.document_number?.trim()).filter(Boolean) as string[],
          }),
        ),
      ] : []),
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
