/** Legacy role string — kept for backwards compat; prefer UserPermissions */
export type CompanyRole = 'admin' | 'manager' | 'driver' | 'viewer' | string

export interface UserPermissions {
  can_manage_team: boolean
  can_manage_settings: boolean
  can_see_prices: boolean
  can_manage_products: boolean
  can_manage_warehouses: boolean
  can_manage_inventory: boolean
  can_manage_customers: boolean
  can_manage_orders: boolean
  can_manage_delivery: boolean
  can_access_routes: boolean
  can_manage_invoices: boolean
  can_manage_purchasing: boolean
  can_manage_purchase_orders: boolean
  can_manage_production: boolean
  can_view_reports: boolean
  can_access_ksef_inbox: boolean
  can_manage_stock_moves: boolean
  can_manage_accounting: boolean
}

export const EMPTY_PERMISSIONS: UserPermissions = {
  can_manage_team: false,
  can_manage_settings: false,
  can_see_prices: false,
  can_manage_products: false,
  can_manage_warehouses: false,
  can_manage_inventory: false,
  can_manage_customers: false,
  can_manage_orders: false,
  can_manage_delivery: false,
  can_access_routes: false,
  can_manage_invoices: false,
  can_manage_purchasing: false,
  can_manage_purchase_orders: false,
  can_manage_production: false,
  can_view_reports: false,
  can_access_ksef_inbox: false,
  can_manage_stock_moves: false,
  can_manage_accounting: false,
}

export interface CompanyRoleDefinition {
  id: string
  name: string
  is_admin: boolean
  permissions: UserPermissions
  member_count: number
  created_at: string
  // flat permission fields also returned by the API
  can_manage_team: boolean
  can_manage_settings: boolean
  can_see_prices: boolean
  can_manage_products: boolean
  can_manage_warehouses: boolean
  can_manage_inventory: boolean
  can_manage_customers: boolean
  can_manage_orders: boolean
  can_manage_delivery: boolean
  can_access_routes: boolean
  can_manage_invoices: boolean
  can_manage_purchasing: boolean
  can_manage_purchase_orders: boolean
  can_manage_production: boolean
  can_view_reports: boolean
  can_access_ksef_inbox: boolean
  can_manage_stock_moves: boolean
  can_manage_accounting: boolean
}

export interface TeamMemberUser {
  id: number
  username: string
  email: string
  first_name: string
  last_name: string
  is_active: boolean
}

export interface TeamMember {
  id: string
  user: TeamMemberUser
  company_role: CompanyRoleDefinition | null
  role: string
  is_active: boolean
  joined_at: string
}

export type ModuleName =
  | 'products'
  | 'customers'
  | 'warehouses'
  | 'orders'
  | 'delivery'
  | 'invoicing'
  | 'ksef'
  | 'ksef_inbox'
  | 'reporting'
  | 'cost_allocation'
  | 'purchasing'
  | 'purchase_orders'
  | 'production'
  | 'van_routes'

export interface Company {
  id: string
  name: string
  nip: string
  address: string
  city: string
  postalCode: string
  phone: string
  email: string
  isActive: boolean
  is_demo: boolean
  createdAt: string
  // KSeF / invoice defaults
  bank_account_iban?: string
  bank_swift?: string
  bank_name?: string
  regon?: string
  krs?: string
  bdo?: string
  // Invoice returns mode
  invoice_returns_mode?: 'fv_kor' | 'net_qty' | 'lines'
  // Quick return button on WZ list
  wz_quick_returns?: boolean
  // Invoice numbering
  invoice_number_prefix?: string
  invoice_number_period?: 'yearly' | 'monthly'
  invoice_number_padding?: number
  invoice_number_start?: number
  // Logo
  logo_url?: string | null
}

export interface CompanyMembership {
  id: string
  company: Company
  role: CompanyRole
  isActive: boolean
  joinedAt: string
}

export interface CompanyModule {
  module: ModuleName
  isEnabled: boolean
  enabledAt: string | null
  disabledAt: string | null
}

export interface CompanyWorkflowSettings {
  orders_required: boolean;
  orders_required_changed_at: string | null;
  wz_required_before_invoice: boolean;
  wz_required_before_invoice_changed_at: string | null;
  auto_wz_on_order: boolean;
  auto_wz_on_order_changed_at: string | null;
  auto_deliver_wz: boolean;
  auto_deliver_wz_changed_at: string | null;
  production_complete_immediately: boolean;
  production_complete_immediately_changed_at: string | null;
  order_dates_enabled: boolean;
  order_dates_enabled_changed_at: string | null;
  wz_print_copies: 1 | 2 | 3;
  wz_print_duplicate: boolean;
  wz_print_show_prices: boolean;
  wz_print_show_returns: boolean;
  track_crates: boolean;
  production_mode: 'linked' | 'stock';
  wz_food_label_batch_format: 'production_date' | 'wz_number' | 'sku_date' | 'manual';
}

export interface CompanyWrite {
  name: string
  nip?: string
  address?: string
  city?: string
  postalCode?: string
  phone?: string
  email?: string
  taxation_form?: string
  ryczalt_category?: string | null
  // KSeF / invoice defaults
  bank_account_iban?: string
  bank_swift?: string
  bank_name?: string
  regon?: string
  krs?: string
  bdo?: string
  is_vat_payer?: boolean
  ksef_usage?: 'mandatory' | 'voluntary' | 'exempt' | 'none'
  ksef_environment?: 'test' | 'demo' | 'production'
  invoice_returns_mode?: 'fv_kor' | 'net_qty' | 'lines'
  wz_quick_returns?: boolean
  price_input_mode?: 'net' | 'gross'
  invoice_number_prefix?: string
  invoice_number_period?: 'yearly' | 'monthly'
  invoice_number_padding?: number
  invoice_number_start?: number
}

