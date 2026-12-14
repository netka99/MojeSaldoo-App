/**
 * Delivery documents / WZ lines — match `apps.delivery.serializers` + models (DRF JSON, snake_case).
 */

/** `DeliveryDocument.document_type`. */
export type DeliveryDocumentType = 'WZ' | 'MM' | 'PZ' | 'ZW' | 'RW' | 'PZ-KOR' | 'WZ-KOR';

/** `DeliveryDocument.status`. */
export type DeliveryDocumentStatus =
  | 'draft'
  | 'saved'
  | 'in_transit'
  | 'delivered'
  | 'cancelled'
  | 'corrected';

/** One line on a delivery document (read shape from API). */
export interface DeliveryItem {
  id: string;
  order_item_id: string | null;
  product_id: string;
  /** From linked product (API); present for MM/PZ lines without order_item. */
  product_name?: string | null;
  /** Unit of measure from linked product (e.g. "szt.", "kg"). */
  product_unit?: string | null;
  quantity_planned: string | number;
  quantity_actual: string | number | null;
  quantity_returned: string | number;
  /** Purchase cost per unit — populated on PZ lines. */
  unit_cost?: string | number | null;
  /** Expiry date for the received batch — PZ lines only. */
  expiry_date?: string | null;
  return_reason: string;
  is_damaged: boolean;
  notes: string;
  created_at: string;
}

/** Linked invoice preview on delivery detail (WZ locked). */
export interface LinkedInvoiceRef {
  id: string;
  invoice_number: string;
  has_correction?: boolean;
}

/** One item in a linked ZW document (shown on the parent WZ page). */
export interface LinkedZWItem {
  id: string;
  product_id: string;
  product_name: string | null;
  quantity_planned: string | number;
  return_reason: string;
}

/** A ZW document linked to a WZ (shown as a read-only block on the WZ detail page). */
export interface LinkedZWDocument {
  id: string;
  document_number: string | null;
  issue_date: string;
  status: DeliveryDocumentStatus;
  items: LinkedZWItem[];
}

/** One return line sent to `POST /api/delivery/{id}/save/` when collecting returns. */
export interface PendingReturnItem {
  product_id: string;
  product_name?: string;  // UI-only — not sent to API
  quantity: string;       // decimal string, e.g. "2.00"
  return_reason?: string;
}

/** Optional body for `POST /api/delivery/{id}/save/` */
export interface SaveDeliveryPayload {
  return_items?: PendingReturnItem[];
}

/** Full document as returned from GET (includes nested `items`). */
export interface DeliveryDocument {
  id: string;
  company: string;
  order_id: string | null;
  /** From linked order (read-only API). */
  order_number: string | null;
  /** From linked order's customer (read-only API). */
  customer_name: string;
  user: number | null;
  document_type: DeliveryDocumentType;
  document_number: string | null;
  issue_date: string;
  from_warehouse_id: string | null;
  /** Human-readable name of the source warehouse (read-only, from API). */
  from_warehouse_name?: string | null;
  to_warehouse_id: string | null;
  /** Human-readable name of the destination warehouse (read-only, from API). */
  to_warehouse_name?: string | null;
  to_customer_id: string | null;
  /** Van route this document belongs to. */
  van_route_id?: string | null;
  /** Route delivery date (read-only, from API). */
  van_route_date?: string | null;
  /** Supplier FK — populated on PZ documents. */
  from_supplier_id?: string | null;
  /** Supplier name (read-only, from API). */
  supplier_name?: string | null;
  /** Supplier NIP (read-only, from API). */
  supplier_nip?: string | null;
  /** KSeF invoice this PZ was created from (read-only, backward-compat — first M:M link). */
  ksef_invoice_ref?: { id: string; ksef_number: string; invoice_number: string } | null;
  /** M:M list of all linked KSeF invoices (read-only). */
  ksef_invoice_refs?: Array<{ id: string; ksef_number: string; invoice_number: string }>;
  /** Writable: link/unlink a KSeF invoice to this PZ after the fact. */
  ksef_invoice_id?: string | null;
  /** Purchase documents (FZ/KSeF) linked to this PZ via M:M (read-only). */
  linked_purchase_documents?: Array<{ id: string; invoice_number: string; doc_type: string; issue_date: string | null }>;
  status: DeliveryDocumentStatus;
  has_returns: boolean;
  returns_notes: string;
  crates_delivered: number;
  crates_returned: number;
  driver_name: string;
  receiver_name: string;
  delivered_at: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
  /** Supplier's own WZ / delivery note number — typed in manually on PZ. */
  external_document_number?: string;
  /** For PZ-KOR: UUID of the original PZ being corrected. */
  corrects_pz_id?: string | null;
  /** For PZ-KOR: document number of the original PZ (read-only). */
  corrects_pz_number?: string | null;
  /** For WZ-KOR: UUID of the original WZ being corrected. */
  corrects_wz_id?: string | null;
  /** For WZ-KOR: document number of the original WZ (read-only). */
  corrects_wz_number?: string | null;
  /** For WZ/PZ: list of WZ-KOR / PZ-KOR correction documents (read-only). */
  corrections?: Array<{
    id: string;
    document_number: string | null;
    issue_date: string;
    order_correction_applied: boolean;
    items?: Array<{
      product_name: string;
      product_unit: string;
      quantity_planned: string | null;
      quantity_actual: string | null;
    }>;
  }>;
  /** For WZ-KOR: items of the original WZ being corrected (read-only). */
  corrects_wz_items?: Array<{
    product_name: string;
    product_unit: string;
    quantity_planned: string | null;
    quantity_actual: string | null;
  }> | null;
  /** True when an invoice references this delivery document (editing blocked server-side). */
  locked_for_edit?: boolean;
  linked_invoices?: LinkedInvoiceRef[];
  /** For ZW documents: the WZ that triggered this return. */
  linked_wz_id?: string | null;
  /** Document number of the linked WZ (read-only, from API). */
  linked_wz_number?: string | null;
  /** ZW return documents linked to this WZ. */
  return_documents?: LinkedZWDocument[];
  items: DeliveryItem[];
}

/** `POST /api/delivery/create-standalone/` — create a draft WZ without an order. */
export interface StandaloneWzCreate {
  /** Omit when the customer is not yet known (e.g. additional products WZ on a van route). */
  to_customer_id?: string;
  /** Link WZ to the active van route (from route dashboard). */
  van_route_id?: string;
  /** Pin the source warehouse to a specific van; defaults to the first active mobile warehouse. */
  from_warehouse_id?: string;
  issue_date?: string;
  items: Array<{ product_id: string; quantity_planned: string }>;
}

/** `POST /api/delivery/` — writable fields on `DeliveryDocumentSerializer` (status is server-controlled). */
export interface DeliveryDocumentCreate {
  order_id?: string | null;
  document_type: DeliveryDocumentType;
  issue_date: string;
  from_warehouse_id?: string | null;
  to_warehouse_id?: string | null;
  to_customer_id?: string | null;
  van_route_id?: string | null;
  from_supplier_id?: string | null;
  has_returns?: boolean;
  returns_notes?: string;
  driver_name?: string;
  receiver_name?: string;
  notes?: string;
}

/** `POST /api/delivery/create-pz/` — create a draft PZ with items in one call. */
export interface PzCreateItem {
  product_id: string;
  quantity_planned: string;  // decimal string, e.g. "10.00"
  unit_cost?: string | null; // decimal string, e.g. "5.5000"
  ksef_line_position?: number | null;
  expiry_date?: string | null;  // "YYYY-MM-DD"
  batch_number?: string;        // dostawcy numer partii (opcjonalnie)
}

export interface PzCreatePayload {
  to_warehouse_id: string;
  from_supplier_id?: string | null;
  issue_date?: string;  // "YYYY-MM-DD", defaults to today
  delivered_at?: string;  // "YYYY-MM-DD", data faktycznego przyjęcia towaru
  external_document_number?: string;  // nr dokumentu dostawcy (WZ/FV)
  notes?: string;
  ksef_number?: string;
  items: PzCreateItem[];
}

/** `POST /api/delivery/:id/complete/` for PZ — optionally update quantity_actual per line. */
export interface PzCompleteItemRow {
  id: string;
  quantity_actual?: string | number | null;
  notes?: string;
}

/** `PATCH /api/delivery/:id/` — partial update (same writable fields as create where applicable). */
export type DeliveryDocumentPatch = Partial<Omit<DeliveryDocumentCreate, 'order_id' | 'document_type'>> & {
  order_id?: string;
  document_type?: DeliveryDocumentType;
  issue_date?: string;
  notes?: string;
  external_document_number?: string;
  /** Link/unlink a KSeF invoice to an existing PZ. */
  ksef_invoice_id?: string | null;
  crates_delivered?: number;
  crates_returned?: number;
};

export type RwReason = 'Strata' | 'Próbka' | 'Uszkodzenie' | 'Inne';

/** `POST /api/delivery/create-rw/` */
export interface RwCreateItem {
  product_id: string;
  quantity: string; // decimal string e.g. "1.000"
}

export interface RwCreatePayload {
  from_warehouse_id: string;
  reason: RwReason | string;
  issue_date?: string;
  notes?: string;
  items: RwCreateItem[];
}

/** `POST /api/delivery/create-mm/` */
export interface MmCreatePayload {
  from_warehouse_id: string;
  to_warehouse_id: string;
  issue_date?: string;
  notes?: string;
  items: RwCreateItem[]; // same shape: { product_id, quantity }
}

/** `POST /api/delivery/:id/complete/` body. */
export interface DeliveryCompleteItemRow {
  id: string;
  quantity_actual?: string | number | null;
  quantity_returned?: string | number;
  return_reason?: string;
  is_damaged?: boolean;
  notes?: string;
}

export interface DeliveryCompletePayload {
  items?: DeliveryCompleteItemRow[];
  receiver_name?: string;
  has_returns?: boolean;
  returns_notes?: string;
  crates_delivered?: number;
  crates_returned?: number;
}

/** POST `/api/delivery/:id/update-lines/` body. */
export interface DeliveryUpdateLinesPayload {
  items: Array<{
    id: string;
    quantity_planned?: string | number;
    quantity_actual?: string | number | null;
    quantity_returned?: string | number;
    return_reason?: string;
    is_damaged?: boolean;
    notes?: string;
    expiry_date?: string | null;
  }>;
}

/** POST `/api/delivery/:id/create-kor/` body. */
export interface PzKorItemPayload {
  delivery_item_id: string;
  new_unit_cost?: string | null;      // decimal string, e.g. "9.5000"
  new_quantity_actual?: string | null; // decimal string, e.g. "98.000"
}

export interface PzKorPayload {
  items: PzKorItemPayload[];
  notes?: string;
}

/** POST `/api/delivery/:id/create-wz-correction/` — WZ-KOR payload. */
export interface WzKorItemPayload {
  delivery_item_id: string;
  quantity_returned: string;  // decimal string, e.g. "3.000"
  return_reason?: string;
}

export interface WzKorPayload {
  items: WzKorItemPayload[];
  correction_reason?: string;
  issue_date?: string;
}

export interface PaginatedDeliveryDocuments {
  count: number;
  next: string | null;
  previous: string | null;
  results: DeliveryDocument[];
}

export interface VanLoadingItemPayload {
  product_id: string;
  quantity: string; // decimal string, e.g. "10.000"
}

export interface VanLoadingPayload {
  from_warehouse_id: string;
  to_warehouse_id: string;
  issue_date: string; // "YYYY-MM-DD"
  driver_name?: string;
  notes?: string;
  items: VanLoadingItemPayload[];
}

// Van reconciliation types (POST /api/delivery/van-reconciliation/:id/)

export interface VanReconciliationItemPayload {
  product_id: string;
  /** Decimal string — quantity returned to MG via MM-P. */
  quantity_actual_remaining: string;
  /**
   * Optional explicit write-off (DAMAGE). When provided, activates "split mode":
   * P → MM-P return, W → DAMAGE, remainder stays in van.
   * When absent, falls back to legacy delta-based discrepancy logic.
   */
  quantity_writeoff?: string;
}

export interface VanReconciliationPayload {
  /** Backend `VanReconciliationSerializer` only validates `items`. */
  items: VanReconciliationItemPayload[];
}

export interface VanReconciliationDiscrepancy {
  product_id: string;
  product_name: string;
  quantity_expected: string;
  quantity_actual: string;
  quantity_delta: string;
  discrepancy_type: 'damage' | 'adjustment';
}

/** Response from `apply_van_reconciliation()` / POST van-reconciliation. */
export interface VanReconciliationResult {
  van_warehouse_id: string;
  reconciliation_id: string | null;
  reconciled_at: string;
  items_processed: number;
  discrepancies: VanReconciliationDiscrepancy[];
  mm_return_number: string | null;
  rw_writeoff_number: string | null;
}

/** `GET /api/delivery/:id/preview/` — print-oriented payload. */
export interface DeliveryDocumentPreviewDocument {
  id: string;
  company: string;
  order: string | null;
  user: string | null;
  document_type: DeliveryDocumentType;
  document_number: string;
  issue_date: string;
  from_warehouse: string | null;
  to_warehouse: string | null;
  to_customer: string | null;
  status: DeliveryDocumentStatus;
  has_returns: boolean;
  returns_notes: string;
  driver_name: string;
  receiver_name: string;
  delivered_at: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface DeliveryDocumentPreviewCompany {
  name: string;
  nip: string;
  address: string;
}

export interface DeliveryDocumentPreviewCustomer {
  name: string;
  nip: string;
  address: string;
}

export interface DeliveryDocumentPreviewWarehouse {
  name: string;
  code: string;
}

export interface DeliveryDocumentPreviewItem {
  product_name: string;
  quantity_planned: string;
  quantity_actual: string | null;
  quantity_returned: string;
  unit: string;
}

export interface DeliveryDocumentPreviewReturnItem {
  product_name: string;
  quantity_planned: string;
  return_reason: string;
  unit: string;
}

export interface DeliveryDocumentPreviewReturnDocument {
  id: string;
  document_number: string;
  issue_date: string;
  items: DeliveryDocumentPreviewReturnItem[];
}

export interface DeliveryDocumentPreviewPayload {
  document: DeliveryDocumentPreviewDocument;
  company: DeliveryDocumentPreviewCompany;
  customer: DeliveryDocumentPreviewCustomer;
  /** Populated for PZ documents when a supplier is linked. */
  supplier?: { name: string; nip: string; address: string } | null;
  from_warehouse: DeliveryDocumentPreviewWarehouse | null;
  to_warehouse: DeliveryDocumentPreviewWarehouse | null;
  items: DeliveryDocumentPreviewItem[];
  return_documents?: DeliveryDocumentPreviewReturnDocument[];
}
