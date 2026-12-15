import type {
  DeliveryDocumentPreviewPayload,
  DeliveryDocumentPreviewItem,
  DeliveryDocumentPreviewReturnDocument,
  DeliveryDocumentType,
} from '@/types';
import './WZPrintView.css';

const plDate = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium' });

function formatPlDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return '—';
  return plDate.format(d);
}

const DOC_TYPE_LABEL_PL: Record<DeliveryDocumentType, string> = {
  WZ: 'WZ — Wydanie zewnętrzne',
  MM: 'MM — Przesunięcie międzymagazynowe',
  PZ: 'PZ — Przyjęcie zewnętrzne',
  ZW: 'ZW — Zwrot zewnętrzny',
  RW: 'RW — Rozchód wewnętrzny',
  'PZ-KOR': 'PZ-KOR — Korekta przyjęcia zewnętrznego',
  'WZ-KOR': 'WZ-KOR — Korekta wydania zewnętrznego',
};

function formatQty(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  return String(value);
}

export type WZPrintLineRow = {
  nr: number;
  product_name: string;
  quantity_planned: string;
  quantity_actual: string;
  quantity_returned: string;
  unit: string;
};

function buildRows(items: DeliveryDocumentPreviewItem[]): WZPrintLineRow[] {
  return items.map((it, i) => ({
    nr: i + 1,
    product_name: it.product_name || '—',
    quantity_planned: formatQty(it.quantity_planned),
    quantity_actual: formatQty(it.quantity_actual),
    quantity_returned: parseFloat(it.quantity_returned ?? '') === 0 ? '' : formatQty(it.quantity_returned),
    unit: it.unit || '—',
  }));
}

export type WzPrintSettings = {
  wz_print_copies?: 1 | 2 | 3;
  wz_print_duplicate?: boolean;
  wz_print_show_prices?: boolean;
  wz_print_show_returns?: boolean;
};

/** Data for a single product's food label block printed below the WZ. */
export type FoodLabelData = {
  product_name: string;
  ingredients: string;
  nutritional_info: string;
  storage_conditions: string;
  net_weight: string;
  production_date: string;
  expiry_date: string;
  batch_number: string;
  quantity: string;
  unit: string;
};

export type WZPrintViewProps = {
  preview: DeliveryDocumentPreviewPayload;
  /** Imię i nazwisko / stanowisko osoby wystawiającej (API nie zwraca imienia użytkownika). */
  issuedByName?: string;
  printSettings?: WzPrintSettings;
  /** Food label blocks to print below the WZ — one per product that has label data. */
  foodLabels?: FoodLabelData[];
};

export function WZPrintView({ preview, issuedByName, printSettings, foodLabels }: WZPrintViewProps) {
  const showPrices = printSettings?.wz_print_show_prices ?? false;
  const showReturns = printSettings?.wz_print_show_returns ?? true;
  const { document: doc, company, customer, supplier, from_warehouse, to_warehouse, items, return_documents = [] } = preview;
  const typeLabel = DOC_TYPE_LABEL_PL[doc.document_type] ?? doc.document_type;
  const rows = buildRows(items ?? []);
  const isMM = doc.document_type === 'MM';
  const isPZ = doc.document_type === 'PZ';

  const fromWhText = from_warehouse
    ? `${from_warehouse.name} (${from_warehouse.code})`
    : '—';

  const toWhText = to_warehouse
    ? `${to_warehouse.name} (${to_warehouse.code})`
    : '—';

  const companyLines = company ? [
    company.name || null,
    company.nip ? `NIP: ${company.nip}` : null,
    company.address || null,
  ].filter(Boolean) as string[] : [];

  const customerLines = [
    customer.name ? customer.name : null,
    customer.nip ? `NIP: ${customer.nip}` : null,
    customer.address ? customer.address : null,
  ].filter(Boolean) as string[];

  const supplierLines = supplier ? [
    supplier.name ? supplier.name : null,
    supplier.nip ? `NIP: ${supplier.nip}` : null,
    supplier.address ? supplier.address : null,
  ].filter(Boolean) as string[] : [];

  const wystawil = (issuedByName ?? '').trim() || '\u00a0';
  const kierowca = doc.driver_name?.trim() || '\u00a0';
  const odbiorca = doc.receiver_name?.trim() || '\u00a0';

  return (
    <div className="wz-print-scope" data-testid="wz-print-root">
      <p className="wz-print-generated">Wygenerowano przez MojeSaldoo</p>
      <header className="wz-print-title-block">
        <div className="wz-print-title-row">
          <h1 className="wz-print-title">{typeLabel}</h1>
          <div className="wz-print-doc-box">
            {doc.document_number?.trim() && (
              <p className="wz-print-doc-number">{doc.document_number.trim()}</p>
            )}
            <p className="wz-print-doc-date">Wystawiono: {formatPlDate(doc.issue_date)}</p>
            {doc.delivered_at && (
              <p className="wz-print-doc-date">Data dostawy: {formatPlDate(doc.delivered_at)}</p>
            )}
          </div>
        </div>
      </header>

      <section className="wz-print-parties" aria-label="Magazyn i odbiorca">
        <div className="wz-print-party-col">
          <h2 className="wz-print-party-title">{isPZ ? 'Dostawca' : 'Wystawca'}</h2>
          <div className="wz-print-party-box">
            {isPZ ? (
              supplierLines.length === 0 ? <p className="wz-print-party-body">—</p> : (
                <ul className="wz-print-party-lines">
                  {supplierLines.map((line) => <li key={line}>{line}</li>)}
                </ul>
              )
            ) : (
              <>
                {companyLines.length > 0 ? (
                  <ul className="wz-print-party-lines">
                    {companyLines.map((line) => <li key={line}>{line}</li>)}
                  </ul>
                ) : (
                  <p className="wz-print-party-body">—</p>
                )}
              </>
            )}
          </div>
        </div>
        <div className="wz-print-party-col">
          <h2 className="wz-print-party-title">{isPZ || isMM ? 'Do magazynu' : 'Odbiorca'}</h2>
          <div className="wz-print-party-box">
            {isPZ || isMM ? (
              <p className="wz-print-party-body">{toWhText}</p>
            ) : (
              customerLines.length === 0 ? <p className="wz-print-party-body">—</p> : (
                <ul className="wz-print-party-lines">
                  {customerLines.map((line) => <li key={line}>{line}</li>)}
                </ul>
              )
            )}
          </div>
        </div>
      </section>

      <div className="wz-print-table-wrap">
        <table className="wz-print-table" aria-label="Pozycje dokumentu" style={{ lineHeight: '1.2' }}>
          <thead>
            <tr>
              <th className="narrow center" scope="col" style={{ padding: '1px 4px' }}>Nr</th>
              <th scope="col" style={{ padding: '1px 4px' }}>Produkt</th>
              <th className="num" scope="col" style={{ padding: '1px 4px' }}>Ilość zamówiona</th>
              <th className="num" scope="col" style={{ padding: '1px 4px' }}>{isPZ ? 'Przyjęto' : 'Ilość dostarczona'}</th>
              {!isPZ && <th className="num" scope="col" style={{ padding: '1px 4px' }}>Zwroty</th>}
              <th scope="col" style={{ padding: '1px 4px' }}>J.m.</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.nr}>
                <td className="center" style={{ padding: '1px 4px' }}>{row.nr}</td>
                <td style={{ padding: '1px 4px' }}>{row.product_name}</td>
                <td className="num" style={{ padding: '1px 4px' }}>{row.quantity_planned}</td>
                <td className="num" style={{ padding: '1px 4px' }}>{row.quantity_actual}</td>
                {!isPZ && <td className="num" style={{ padding: '1px 4px' }}>{row.quantity_returned}</td>}
                <td style={{ padding: '1px 4px' }}>{row.unit}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {doc.notes?.trim() ? (
        <section className="wz-print-notes" aria-label="Uwagi">
          <strong>Uwagi:</strong> {doc.notes}
        </section>
      ) : null}

      {/* Return confirmation table — WZ only, not shown for PZ */}
      {!isPZ && showReturns && <div className="wz-print-table-wrap" aria-label="Potwierdzenie zwrotów">
        <p className="wz-print-returns-heading">
          Potwierdzenie przyjęcia zwrotów / opakowań
        </p>
        <table className="wz-print-table" style={{ lineHeight: '1.2' }}>
          <thead>
            <tr>
              <th className="narrow center" scope="col" style={{ padding: '1px 4px' }}>Nr</th>
              <th scope="col" style={{ padding: '1px 4px' }}>Nazwa produktu</th>
              <th className="num" scope="col" style={{ padding: '1px 4px' }}>Ilość</th>
              <th scope="col" style={{ padding: '1px 4px' }}>Powód zwrotu</th>
            </tr>
          </thead>
          <tbody>
            {return_documents && return_documents.length > 0
              ? return_documents.flatMap((zw: DeliveryDocumentPreviewReturnDocument) => zw.items).map((item, i) => (
                  <tr key={i}>
                    <td className="center" style={{ padding: '1px 4px' }}>{i + 1}</td>
                    <td style={{ padding: '1px 4px' }}>{item.product_name}</td>
                    <td className="num" style={{ padding: '1px 4px' }}>{item.quantity_planned} {item.unit}</td>
                    <td style={{ padding: '1px 4px' }}>{item.return_reason || '—'}</td>
                  </tr>
                ))
              : [1, 2].map((n) => (
                  <tr key={n} className="wz-print-empty-row">
                    <td className="center" style={{ padding: '1px 4px' }}>{n}</td>
                    <td style={{ padding: '1px 4px' }}>&nbsp;</td>
                    <td style={{ padding: '1px 4px' }}>&nbsp;</td>
                    <td style={{ padding: '1px 4px' }}>&nbsp;</td>
                  </tr>
                ))
            }
          </tbody>
        </table>
        {return_documents && return_documents.length > 0 && return_documents[0].document_number && (
          <p className="wz-print-notes" style={{ marginTop: '4px' }}>
            Nr dokumentu ZW: {return_documents.map((zw: DeliveryDocumentPreviewReturnDocument) => zw.document_number).join(', ')}
          </p>
        )}
      </div>}

      <section className="wz-print-signatures" aria-label="Podpisy">
        <div className="wz-print-signature">
          <p className="wz-print-sig-label">Wystawił:</p>
          <p className="wz-print-sig-value">{wystawil}</p>
        </div>
        {!isPZ && (
          <div className="wz-print-signature">
            <p className="wz-print-sig-label">Kierowca / Dostarczył:</p>
            <p className="wz-print-sig-value">{kierowca}</p>
          </div>
        )}
        <div className="wz-print-signature">
          <p className="wz-print-sig-label">{isPZ ? 'Przyjął:' : 'Odbiorca:'}</p>
          <p className="wz-print-sig-value">{odbiorca}</p>
        </div>
        {!isPZ && (
          <div className="wz-print-signature">
            <p className="wz-print-sig-label">Data otrzymania:</p>
            <p className="wz-print-sig-value">&nbsp;</p>
          </div>
        )}
      </section>


      {foodLabels && foodLabels.length > 0 && (
        <FoodLabelBlocks foodLabels={foodLabels} />
      )}
    </div>
  );
}

/** Reusable food label blocks — used both inline (after WZ) and standalone (separate page). */
function FoodLabelBlocks({ foodLabels }: { foodLabels: FoodLabelData[] }) {
  return (
    <div className="wz-food-labels">
      {foodLabels.map((label, i) => (
        <div key={i} className="wz-food-label-block">
          <p className="wz-food-label-name">{label.product_name}</p>
          <div className="wz-food-label-body">
            {label.ingredients && (
              <p className="wz-food-label-row">
                <strong>Składniki:</strong> {label.ingredients}
              </p>
            )}
            {label.nutritional_info && (
              <p className="wz-food-label-row">
                <strong>Wartość odżywcza w 100g:</strong> {label.nutritional_info}
              </p>
            )}
            {label.storage_conditions && (
              <p className="wz-food-label-row wz-food-label-storage">
                <strong>{label.storage_conditions}</strong>
              </p>
            )}
            <div className="wz-food-label-meta" style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: '0 14px', marginTop: '2px' }}>
              {label.production_date && (
                <p style={{ margin: 0, whiteSpace: 'nowrap' }}>Prod.: <span className="wz-food-label-dotted">{label.production_date}</span></p>
              )}
              {label.expiry_date && (
                <p style={{ margin: 0, whiteSpace: 'nowrap' }}>Spoż. do: <span className="wz-food-label-dotted">{label.expiry_date}</span></p>
              )}
              {label.batch_number && (
                <p style={{ margin: 0, whiteSpace: 'nowrap' }}>Partia: <span className="wz-food-label-dotted">{label.batch_number}</span></p>
              )}
              {label.net_weight && <p style={{ margin: 0, whiteSpace: 'nowrap' }}>Netto: {label.net_weight}</p>}
              {label.quantity && <p style={{ margin: 0, whiteSpace: 'nowrap' }}>Ilość: <span className="wz-food-label-dotted">{label.quantity} {label.unit}</span></p>}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Standalone food label page — used in multi-copy mode where labels don't fit in strips. */
export function FoodLabelsPage({ foodLabels, wzNumbers }: { foodLabels: FoodLabelData[]; wzNumbers?: string[] }) {
  return (
    <>
      {wzNumbers && wzNumbers.length > 0 && (
        <p className="wz-food-label-page-header">
          Etykiety do: {wzNumbers.join(', ')}
        </p>
      )}
      <FoodLabelBlocks foodLabels={foodLabels} />
    </>
  );
}
