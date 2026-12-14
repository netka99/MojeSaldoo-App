from decimal import Decimal

from rest_framework import serializers

from apps.common.serializers import UUIDModelSerializer, UUIDRelatedField
from rest_framework.exceptions import ValidationError

from apps.customers.models import Customer
from apps.ksef.models import ReceivedKSeFInvoice
from apps.orders.models import Order
from apps.products.models import Warehouse
from apps.suppliers.models import Supplier
from apps.van_routes.models import VanRoute
from apps.van_routes.services import validate_wz_van_route_link

from .models import DeliveryDocument, DeliveryItem


class VanLoadingItemSerializer(serializers.Serializer):
    product_id = serializers.UUIDField()
    # Match frontend (toFixed(3)) and WZ line precision; service layer uses Decimals
    quantity = serializers.DecimalField(
        max_digits=10, decimal_places=3, min_value=Decimal("0.01")
    )


class VanLoadingSerializer(serializers.Serializer):
    from_warehouse_id = serializers.UUIDField()
    to_warehouse_id = serializers.UUIDField()
    issue_date = serializers.DateField(required=False)
    driver_name = serializers.CharField(required=False, allow_blank=True, max_length=255)
    notes = serializers.CharField(required=False, allow_blank=True)
    items = VanLoadingItemSerializer(many=True)

    def validate(self, data):
        if not data.get("items"):
            raise serializers.ValidationError(
                {"items": "At least one line is required."}
            )
        return data


class VanReconciliationItemSerializer(serializers.Serializer):
    product_id = serializers.UUIDField()
    quantity_actual_remaining = serializers.DecimalField(
        max_digits=10,
        decimal_places=3,
        min_value=Decimal("0"),
    )
    # Optional explicit write-off quantity (pre-load carry-over handling).
    # When provided (even as 0), activates "explicit split" mode:
    #   P (quantity_actual_remaining) → MM-P return to MG
    #   W (quantity_writeoff)         → DAMAGE write-off
    #   T - P - W                     → stays in van
    # When absent (None), falls back to legacy delta-based discrepancy logic
    # (used by end-of-route VanReconciliationPage).
    quantity_writeoff = serializers.DecimalField(
        max_digits=10,
        decimal_places=3,
        min_value=Decimal("0"),
        required=False,
        allow_null=True,
        default=None,
    )


class VanReconciliationSerializer(serializers.Serializer):
    items = VanReconciliationItemSerializer(many=True, allow_empty=True)


class DeliveryItemSerializer(UUIDModelSerializer):
    product_id = serializers.UUIDField(source="product.uuid", read_only=True)
    product_name = serializers.CharField(source="product.name", read_only=True)
    product_unit = serializers.CharField(source="product.unit", read_only=True)

    class Meta:
        model = DeliveryItem
        fields = [
            "id",
            "order_item_id",
            "product_id",
            "product_name",
            "product_unit",
            "quantity_planned",
            "quantity_actual",
            "quantity_returned",
            "unit_cost",
            "expiry_date",
            "return_reason",
            "is_damaged",
            "notes",
            "created_at",
        ]
        read_only_fields = fields


class DeliveryItemCompleteRowSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    quantity_actual = serializers.DecimalField(
        max_digits=10,
        decimal_places=2,
        required=False,
        allow_null=True,
    )
    quantity_returned = serializers.DecimalField(
        max_digits=10,
        decimal_places=2,
        required=False,
        default=Decimal("0"),
    )
    return_reason = serializers.CharField(
        required=False,
        allow_blank=True,
        max_length=255,
    )
    is_damaged = serializers.BooleanField(required=False, default=False)
    notes = serializers.CharField(required=False, allow_blank=True)


class DeliveryCompleteSerializer(serializers.Serializer):
    items = DeliveryItemCompleteRowSerializer(
        many=True,
        required=False,
        allow_empty=True,
    )
    receiver_name = serializers.CharField(
        required=False,
        allow_blank=True,
        max_length=255,
    )
    has_returns = serializers.BooleanField(required=False)
    returns_notes = serializers.CharField(required=False, allow_blank=True)
    crates_delivered = serializers.IntegerField(required=False, default=0, min_value=0)
    crates_returned = serializers.IntegerField(required=False, default=0, min_value=0)


class DeliveryLineMutationSerializer(serializers.Serializer):
    """Subset of editable fields per line for ``POST .../update-lines/``."""

    id = serializers.UUIDField()
    quantity_planned = serializers.DecimalField(
        max_digits=10,
        decimal_places=2,
        required=False,
    )
    quantity_actual = serializers.DecimalField(
        max_digits=10,
        decimal_places=2,
        required=False,
        allow_null=True,
    )
    quantity_returned = serializers.DecimalField(
        max_digits=10,
        decimal_places=2,
        required=False,
    )
    return_reason = serializers.CharField(required=False, allow_blank=True, max_length=255)
    is_damaged = serializers.BooleanField(required=False)
    notes = serializers.CharField(required=False, allow_blank=True)
    expiry_date = serializers.DateField(required=False, allow_null=True)


class DeliveryUpdateLinesSerializer(serializers.Serializer):
    items = DeliveryLineMutationSerializer(many=True, allow_empty=False)


class PzKorItemSerializer(serializers.Serializer):
    delivery_item_id = serializers.UUIDField()
    new_unit_cost = serializers.DecimalField(
        max_digits=12, decimal_places=4, required=False, allow_null=True, min_value=Decimal("0")
    )
    new_quantity_actual = serializers.DecimalField(
        max_digits=10, decimal_places=3, required=False, allow_null=True, min_value=Decimal("0")
    )


class PzKorSerializer(serializers.Serializer):
    items = PzKorItemSerializer(many=True, allow_empty=False)
    notes = serializers.CharField(required=False, allow_blank=True)


class WzKorItemSerializer(serializers.Serializer):
    delivery_item_id = serializers.UUIDField()
    quantity_returned = serializers.DecimalField(
        max_digits=10, decimal_places=3, min_value=Decimal("0.001")
    )
    return_reason = serializers.CharField(required=False, allow_blank=True, max_length=255)


class WzKorSerializer(serializers.Serializer):
    items = WzKorItemSerializer(many=True, allow_empty=False)
    correction_reason = serializers.CharField(required=False, allow_blank=True)
    issue_date = serializers.DateField(required=False)


class LinkedZWItemSerializer(UUIDModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)

    class Meta:
        model = DeliveryItem
        fields = ["id", "product_id", "product_name", "quantity_planned", "return_reason"]
        read_only_fields = fields


class LinkedZWSerializer(UUIDModelSerializer):
    """Minimal nested representation of ZW documents attached to a WZ."""
    items = LinkedZWItemSerializer(many=True, read_only=True)

    class Meta:
        model = DeliveryDocument
        fields = ["id", "document_number", "issue_date", "status", "items"]
        read_only_fields = fields


class PendingReturnItemSerializer(serializers.Serializer):
    """One line in the ``return_items`` payload sent to ``POST .../save/``."""

    product_id = serializers.UUIDField()
    quantity = serializers.DecimalField(
        max_digits=10,
        decimal_places=2,
        min_value=Decimal("0.01"),
    )
    return_reason = serializers.CharField(
        required=False,
        allow_blank=True,
        max_length=255,
        default="",
    )


class SaveWithReturnsSerializer(serializers.Serializer):
    """Optional body for ``POST .../save/`` when the driver is also collecting returns."""

    return_items = PendingReturnItemSerializer(many=True, required=False, allow_empty=True)
    crates_delivered = serializers.IntegerField(required=False, default=0, min_value=0)
    crates_returned = serializers.IntegerField(required=False, default=0, min_value=0)


def _linked_purchase_docs(obj):
    return [
        {
            "id": str(link.purchase_document.uuid),
            "invoice_number": link.purchase_document.document_number or "",
            "doc_type": link.purchase_document.doc_type,
            "issue_date": (
                link.purchase_document.issue_date.isoformat()
                if link.purchase_document.issue_date else None
            ),
        }
        for link in obj.purchase_doc_links.all()
    ]


class DeliveryDocumentListSerializer(UUIDModelSerializer):
    """Slim serializer for list endpoints — no items, return_documents, or invoice data.

    Used when ``?include_items`` is not set, so the list endpoint stays fast even
    for large page sizes (e.g. the "Wg sklepu" date-range fetch).
    """

    order_id = UUIDRelatedField(source="order", read_only=True)
    to_customer_id = UUIDRelatedField(source="to_customer", read_only=True)
    from_warehouse_id = UUIDRelatedField(source="from_warehouse", slug_field="id", read_only=True)
    to_warehouse_id = UUIDRelatedField(source="to_warehouse", slug_field="id", read_only=True)
    linked_wz_id = UUIDRelatedField(source="linked_wz", read_only=True)
    van_route_id = UUIDRelatedField(source="van_route", read_only=True)
    from_supplier_id = UUIDRelatedField(source="from_supplier", read_only=True)
    corrects_wz_id = UUIDRelatedField(source="corrects_wz", read_only=True)
    order_number = serializers.SerializerMethodField()
    customer_name = serializers.SerializerMethodField()
    supplier_name = serializers.SerializerMethodField()
    from_warehouse_name = serializers.SerializerMethodField()
    to_warehouse_name = serializers.SerializerMethodField()
    van_route_date = serializers.SerializerMethodField()
    corrects_wz_number = serializers.SerializerMethodField()
    corrections = serializers.SerializerMethodField()
    corrects_wz_items = serializers.SerializerMethodField()
    linked_purchase_documents = serializers.SerializerMethodField()
    ksef_invoice_refs = serializers.SerializerMethodField()

    class Meta:
        model = DeliveryDocument
        fields = [
            "id",
            "company",
            "order_id",
            "order_number",
            "customer_name",
            "user",
            "document_type",
            "document_number",
            "issue_date",
            "from_warehouse_id",
            "from_warehouse_name",
            "to_warehouse_id",
            "to_warehouse_name",
            "to_customer_id",
            "from_supplier_id",
            "supplier_name",
            "linked_wz_id",
            "van_route_id",
            "van_route_date",
            "status",
            "has_returns",
            "returns_notes",
            "crates_delivered",
            "crates_returned",
            "driver_name",
            "receiver_name",
            "delivered_at",
            "notes",
            "external_document_number",
            "created_at",
            "updated_at",
            "corrects_wz_id",
            "corrects_wz_number",
            "corrections",
            "corrects_wz_items",
            "linked_purchase_documents",
            "ksef_invoice_refs",
        ]
        read_only_fields = fields

    def get_supplier_name(self, obj):
        if obj.from_supplier_id:
            return obj.from_supplier.name
        return None

    def get_order_number(self, obj):
        if obj.order_id:
            return obj.order.order_number
        return None

    def get_customer_name(self, obj):
        if obj.order_id and obj.order.customer_id:
            return obj.order.customer.name
        if obj.to_customer_id:
            return obj.to_customer.name
        return None

    def get_from_warehouse_name(self, obj):
        if obj.from_warehouse_id:
            return obj.from_warehouse.name
        return None

    def get_to_warehouse_name(self, obj):
        if obj.to_warehouse_id:
            return obj.to_warehouse.name
        return None

    def get_van_route_date(self, obj):
        if obj.van_route_id:
            return obj.van_route.date.isoformat()
        return None

    def get_corrects_wz_number(self, obj):
        if obj.corrects_wz_id:
            return obj.corrects_wz.document_number or None
        return None

    def get_corrections(self, obj):
        wz_kor = list(
            obj.wz_corrections.only("id", "uuid", "document_number", "issue_date", "order_correction_applied").order_by("created_at")
        )
        return [
            {
                "id": str(c.uuid),
                "document_number": c.document_number,
                "issue_date": str(c.issue_date),
                "order_correction_applied": c.order_correction_applied,
            }
            for c in wz_kor
        ]

    def get_corrects_wz_items(self, obj):
        if not obj.corrects_wz_id:
            return None
        return [
            {
                "product_name": it.product.name if it.product_id else "",
                "product_unit": it.product.unit if it.product_id else "",
                "quantity_planned": str(it.quantity_planned) if it.quantity_planned is not None else None,
                "quantity_actual": str(it.quantity_actual) if it.quantity_actual is not None else None,
            }
            for it in obj.corrects_wz.items.select_related("product").all()
        ]

    def get_linked_purchase_documents(self, obj):
        return _linked_purchase_docs(obj)

    def get_ksef_invoice_refs(self, obj):
        """All linked KSeF invoices (new M:M API). Requires ksef_links prefetch."""
        links = obj.ksef_links.all()
        return [
            {
                "id": str(link.ksef_invoice.uuid),
                "ksef_number": link.ksef_invoice.ksef_number,
                "invoice_number": link.ksef_invoice.invoice_number,
            }
            for link in links
        ]


class DeliveryDocumentSerializer(UUIDModelSerializer):
    order_id = UUIDRelatedField(
        queryset=Order.objects.all(),
        source="order",
        required=False,
        allow_null=True,
    )
    from_warehouse_id = UUIDRelatedField(
        queryset=Warehouse.objects.all(),
        source="from_warehouse",
        slug_field="id",
        required=False,
        allow_null=True,
    )
    to_warehouse_id = UUIDRelatedField(
        queryset=Warehouse.objects.all(),
        source="to_warehouse",
        slug_field="id",
        required=False,
        allow_null=True,
    )
    to_customer_id = UUIDRelatedField(
        queryset=Customer.objects.all(),
        source="to_customer",
        required=False,
        allow_null=True,
    )
    from_supplier_id = UUIDRelatedField(
        queryset=Supplier.objects.all(),
        source="from_supplier",
        required=False,
        allow_null=True,
    )
    items = DeliveryItemSerializer(many=True, read_only=True)
    return_documents = LinkedZWSerializer(many=True, read_only=True)
    order_number = serializers.SerializerMethodField()
    customer_name = serializers.SerializerMethodField()
    supplier_name = serializers.SerializerMethodField()
    from_warehouse_name = serializers.SerializerMethodField()
    to_warehouse_name = serializers.SerializerMethodField()
    locked_for_edit = serializers.SerializerMethodField()
    linked_invoices = serializers.SerializerMethodField()
    linked_purchase_documents = serializers.SerializerMethodField()
    linked_wz_id = UUIDRelatedField(
        source="linked_wz",
        read_only=True,
    )
    van_route_id = UUIDRelatedField(
        queryset=VanRoute.objects.all(),
        source="van_route",
        required=False,
        allow_null=True,
    )
    linked_wz_number = serializers.SerializerMethodField()
    van_route_date = serializers.SerializerMethodField()
    supplier_nip = serializers.SerializerMethodField()
    # New M:M read field
    ksef_invoice_refs = serializers.SerializerMethodField()
    # Backward-compat: first linked KSeF invoice (or None)
    ksef_invoice_ref = serializers.SerializerMethodField()

    corrects_pz_id = UUIDRelatedField(source="corrects_pz", read_only=True)
    corrects_pz_number = serializers.SerializerMethodField()
    corrects_wz_id = UUIDRelatedField(source="corrects_wz", read_only=True)
    corrects_wz_number = serializers.SerializerMethodField()
    corrections = serializers.SerializerMethodField()
    corrects_wz_items = serializers.SerializerMethodField()

    # Legacy write field — still accepted for backward compat; creates a ksef_link.
    # New code should use ksef_invoice_ids (list) via the patch endpoint.
    ksef_invoice_id = UUIDRelatedField(
        queryset=ReceivedKSeFInvoice.objects.all(),
        source="ksef_invoice",
        required=False,
        allow_null=True,
    )

    class Meta:
        model = DeliveryDocument
        fields = [
            "id",
            "company",
            "order_id",
            "order_number",
            "customer_name",
            "user",
            "document_type",
            "document_number",
            "issue_date",
            "from_warehouse_id",
            "from_warehouse_name",
            "to_warehouse_id",
            "to_warehouse_name",
            "to_customer_id",
            "from_supplier_id",
            "supplier_name",
            "supplier_nip",
            "linked_wz_id",
            "linked_wz_number",
            "van_route_id",
            "van_route_date",
            "status",
            "has_returns",
            "returns_notes",
            "crates_delivered",
            "crates_returned",
            "driver_name",
            "receiver_name",
            "delivered_at",
            "notes",
            "external_document_number",
            "created_at",
            "updated_at",
            "locked_for_edit",
            "linked_invoices",
            "linked_purchase_documents",
            "ksef_invoice_id",
            "ksef_invoice_refs",
            "ksef_invoice_ref",
            "corrects_pz_id",
            "corrects_pz_number",
            "corrects_wz_id",
            "corrects_wz_number",
            "corrections",
            "corrects_wz_items",
            "items",
            "return_documents",
        ]
        read_only_fields = ["document_number", "company", "user", "status", "linked_wz_id", "created_at", "updated_at", "items", "return_documents", "order_number", "customer_name", "supplier_name", "supplier_nip", "from_warehouse_name", "to_warehouse_name", "locked_for_edit", "linked_invoices", "linked_purchase_documents", "ksef_invoice_refs", "ksef_invoice_ref", "corrects_pz_id", "corrects_pz_number", "corrects_wz_id", "corrects_wz_number", "corrections", "corrects_wz_items"]

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        request = self.context.get("request")
        cc_id = (
            getattr(request.user, "current_company_id", None)
            if request and request.user.is_authenticated
            else None
        )
        if cc_id:
            self.fields["order_id"].queryset = Order.objects.filter(company_id=cc_id)
            self.fields["from_warehouse_id"].queryset = Warehouse.objects.filter(
                company_id=cc_id
            )
            self.fields["to_warehouse_id"].queryset = Warehouse.objects.filter(
                company_id=cc_id
            )
            self.fields["to_customer_id"].queryset = Customer.objects.filter(
                company_id=cc_id
            )
            self.fields["from_supplier_id"].queryset = Supplier.objects.filter(
                company_id=cc_id
            )
            self.fields["van_route_id"].queryset = VanRoute.objects.filter(
                company_id=cc_id
            )
            self.fields["ksef_invoice_id"].queryset = ReceivedKSeFInvoice.objects.filter(
                company_id=cc_id
            )

    def get_supplier_name(self, obj):
        if obj.from_supplier_id:
            return obj.from_supplier.name
        return None

    def get_linked_wz_number(self, obj):
        if obj.linked_wz_id:
            return obj.linked_wz.document_number or None
        return None

    def get_van_route_date(self, obj):
        if obj.van_route_id:
            return obj.van_route.date.isoformat()
        return None

    def get_order_number(self, obj):
        if obj.order_id:
            return obj.order.order_number
        return None

    def get_customer_name(self, obj):
        if obj.order_id and obj.order.customer_id:
            return obj.order.customer.name
        if obj.to_customer_id:
            return obj.to_customer.name
        return None

    def get_from_warehouse_name(self, obj):
        if obj.from_warehouse_id:
            return obj.from_warehouse.name
        return None

    def get_to_warehouse_name(self, obj):
        if obj.to_warehouse_id:
            return obj.to_warehouse.name
        return None

    def get_locked_for_edit(self, obj):
        return obj.is_locked_by_invoice()

    def get_linked_invoices(self, obj):
        return [
            {
                "id": str(inv.uuid),
                "invoice_number": inv.invoice_number or "",
                "has_correction": len(inv.corrections.all()) > 0,
            }
            for inv in obj.invoices.all().order_by("created_at")
        ]

    def get_linked_purchase_documents(self, obj):
        return _linked_purchase_docs(obj)

    def get_supplier_nip(self, obj):
        if obj.from_supplier_id:
            return obj.from_supplier.nip or None
        return None

    def get_corrects_pz_number(self, obj):
        if obj.corrects_pz_id:
            return obj.corrects_pz.document_number or None
        return None

    def get_corrects_wz_number(self, obj):
        if obj.corrects_wz_id:
            return obj.corrects_wz.document_number or None
        return None

    def get_corrections(self, obj):
        """List of PZ-KOR / WZ-KOR documents that correct this document, with their items."""
        pz_kor = list(
            obj.pz_corrections.prefetch_related("items__product").order_by("created_at")
        )
        wz_kor = list(
            obj.wz_corrections.prefetch_related("items__product").order_by("created_at")
        )
        result = []
        for c in pz_kor + wz_kor:
            result.append({
                "id": str(c.uuid),
                "document_number": c.document_number,
                "issue_date": str(c.issue_date),
                "order_correction_applied": c.order_correction_applied,
                "items": [
                    {
                        "product_name": it.product.name if it.product_id else "",
                        "product_unit": it.product.unit if it.product_id else "",
                        "quantity_planned": str(it.quantity_planned) if it.quantity_planned is not None else None,
                        "quantity_actual": str(it.quantity_actual) if it.quantity_actual is not None else None,
                    }
                    for it in c.items.all()
                ],
            })
        return result

    def get_corrects_wz_items(self, obj):
        if not obj.corrects_wz_id:
            return None
        return [
            {
                "product_name": it.product.name if it.product_id else "",
                "product_unit": it.product.unit if it.product_id else "",
                "quantity_planned": str(it.quantity_planned) if it.quantity_planned is not None else None,
                "quantity_actual": str(it.quantity_actual) if it.quantity_actual is not None else None,
            }
            for it in obj.corrects_wz.items.select_related("product").all()
        ]

    def get_ksef_invoice_refs(self, obj):
        """All linked KSeF invoices (new M:M API). Requires ksef_links prefetch."""
        links = obj.ksef_links.all()
        return [
            {
                "id": str(link.ksef_invoice.uuid),
                "ksef_number": link.ksef_invoice.ksef_number,
                "invoice_number": link.ksef_invoice.invoice_number,
            }
            for link in links
        ]

    def get_ksef_invoice_ref(self, obj):
        """Backward-compat: first linked KSeF invoice (or None)."""
        # Prefer M:M links; fall back to legacy FK for documents not yet migrated
        link = obj.ksef_links.first()
        if link:
            inv = link.ksef_invoice
            return {
                "id": str(inv.uuid),
                "ksef_number": inv.ksef_number,
                "invoice_number": inv.invoice_number,
            }
        # Fallback to legacy FK (during transition period)
        if obj.ksef_invoice_id:
            inv = obj.ksef_invoice
            return {
                "id": str(inv.uuid),
                "ksef_number": inv.ksef_number,
                "invoice_number": inv.invoice_number,
            }
        return None

    def validate(self, data):
        doc_type = data.get("document_type")
        if self.instance and doc_type is None:
            doc_type = self.instance.document_type
        order = data.get("order")
        if order is None and self.instance:
            order = self.instance.order
        # MM, ZW, and PZ documents are not tied to a sales order
        order_not_required = doc_type in (
            DeliveryDocument.DOC_TYPE_MM,
            DeliveryDocument.DOC_TYPE_ZW,
            DeliveryDocument.DOC_TYPE_PZ,
            DeliveryDocument.DOC_TYPE_PZ_KOR,
        )
        if not self.instance and not order_not_required and not order:
            raise serializers.ValidationError(
                {"order_id": "This field is required for this document type."}
            )

        van_route = data.get("van_route")
        if van_route is None and self.instance and "van_route" not in data:
            van_route = self.instance.van_route
        if van_route and doc_type == DeliveryDocument.DOC_TYPE_WZ:
            issue_date = data.get("issue_date")
            if issue_date is None and self.instance:
                issue_date = self.instance.issue_date
            from_warehouse = data.get("from_warehouse")
            if from_warehouse is None and self.instance:
                from_warehouse = self.instance.from_warehouse
            try:
                validate_wz_van_route_link(
                    van_route,
                    order=order,
                    issue_date=issue_date,
                    from_warehouse=from_warehouse,
                )
            except ValidationError as exc:
                raise serializers.ValidationError(exc.detail) from exc
        return data

    def validate_order(self, order: Order):
        request = self.context.get("request")
        if not request or not request.user.is_authenticated:
            return order
        cc_id = getattr(request.user, "current_company_id", None)
        if cc_id and order.company_id != cc_id:
            raise serializers.ValidationError("Order does not belong to your company.")
        return order

    def _ensure_fk_company(self, value, label: str):
        if value is None:
            return value
        request = self.context.get("request")
        cc_id = (
            getattr(request.user, "current_company_id", None)
            if request and request.user.is_authenticated
            else None
        )
        if cc_id and value.company_id != cc_id:
            raise serializers.ValidationError(f"{label} does not belong to your company.")
        return value

    def validate_from_warehouse(self, wh):
        return self._ensure_fk_company(wh, "From warehouse")

    def validate_to_warehouse(self, wh):
        return self._ensure_fk_company(wh, "To warehouse")

    def validate_to_customer(self, customer):
        return self._ensure_fk_company(customer, "Customer")

    def validate_van_route(self, route):
        return self._ensure_fk_company(route, "Van route")

    def update(self, instance, validated_data):
        from django.db import IntegrityError
        from .models import DeliveryDocumentKSeFLink

        if instance.is_locked_by_invoice():
            raise serializers.ValidationError(
                {
                    "detail": (
                        "Delivery document is linked to an invoice and cannot be changed."
                    )
                }
            )
        request = self.context.get("request")
        if request and request.user.is_authenticated:
            instance.user = request.user

        # Intercept legacy ksef_invoice write field — create M:M link instead of
        # writing FK directly. Still update the legacy FK for backward compat.
        ksef_invoice = validated_data.get("ksef_invoice", None)
        if ksef_invoice is not None:
            try:
                DeliveryDocumentKSeFLink.objects.create(
                    delivery_document=instance,
                    ksef_invoice=ksef_invoice,
                )
            except IntegrityError:
                pass  # Already linked — idempotent

        return super().update(instance, validated_data)
