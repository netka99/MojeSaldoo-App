import re
import uuid
from decimal import Decimal

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models, transaction
from django.utils import timezone

from apps.customers.models import Customer
from apps.orders.models import Order, OrderItem
from apps.products.models import Product, Warehouse
from apps.suppliers.models import Supplier


class DeliveryDocument(models.Model):
    """
    Outbound / transfer document (WZ, MM, PZ). WZ is typically linked to an order; MM
    (inter-warehouse) may exist without a sales order (e.g. van loading).
    Document numbers are auto-assigned per company: ``{TYPE}/{year}/{seq:04d}``.
    """

    DOC_TYPE_WZ = "WZ"
    DOC_TYPE_MM = "MM"
    DOC_TYPE_PZ = "PZ"
    DOC_TYPE_ZW = "ZW"
    DOC_TYPE_RW = "RW"
    DOC_TYPE_PW = "PW"
    DOC_TYPE_PZ_KOR = "PZ-KOR"
    DOC_TYPE_WZ_KOR = "WZ-KOR"

    DOC_TYPE_CHOICES = [
        (DOC_TYPE_WZ, "Wydanie Zewnętrzne"),
        (DOC_TYPE_MM, "Przesunięcie Międzymagazynowe"),
        (DOC_TYPE_PZ, "Przyjęcie Zewnętrzne"),
        (DOC_TYPE_ZW, "Zwrot Zewnętrzny"),
        (DOC_TYPE_RW, "Rozchód Wewnętrzny"),
        (DOC_TYPE_PW, "Przyjęcie Wewnętrzne"),
        (DOC_TYPE_PZ_KOR, "Korekta Przyjęcia Zewnętrznego"),
        (DOC_TYPE_WZ_KOR, "Korekta Wydania Zewnętrznego"),
    ]

    STATUS_DRAFT = "draft"
    STATUS_SAVED = "saved"
    STATUS_IN_TRANSIT = "in_transit"
    STATUS_DELIVERED = "delivered"
    STATUS_CANCELLED = "cancelled"
    STATUS_CORRECTED = "corrected"

    STATUS_CHOICES = [
        (STATUS_DRAFT, "Draft"),
        (STATUS_SAVED, "Saved"),
        (STATUS_IN_TRANSIT, "In Transit"),
        (STATUS_DELIVERED, "Delivered"),
        (STATUS_CANCELLED, "Cancelled"),
        (STATUS_CORRECTED, "Corrected"),
    ]

    uuid = models.UUIDField(default=uuid.uuid4, editable=False, unique=True)
    company = models.ForeignKey(
        "users.Company",
        on_delete=models.CASCADE,
        related_name="delivery_documents",
    )
    order = models.ForeignKey(
        Order,
        on_delete=models.CASCADE,
        related_name="delivery_documents",
        null=True,
        blank=True,
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="delivery_documents",
        help_text="User who created or last updated (audit).",
    )
    document_type = models.CharField(max_length=6, choices=DOC_TYPE_CHOICES)
    document_number = models.CharField(
        max_length=32,
        null=True,
        blank=True,
        help_text="Assigned on save, e.g. WZ/2026/0001 (unique per company).",
    )
    issue_date = models.DateField(help_text="Document issue date (year drives numbering).")
    from_warehouse = models.ForeignKey(
        Warehouse,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="delivery_documents_from",
    )
    to_warehouse = models.ForeignKey(
        Warehouse,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="delivery_documents_to",
    )
    to_customer = models.ForeignKey(
        Customer,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="delivery_documents",
    )
    from_supplier = models.ForeignKey(
        Supplier,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="delivery_documents",
        help_text="Dostawca — wypełniany dla dokumentów PZ.",
    )
    linked_wz = models.ForeignKey(
        "self",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="return_documents",
        help_text="For ZW documents: the WZ that triggered this return.",
    )
    van_route = models.ForeignKey(
        "van_routes.VanRoute",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="delivery_documents",
        help_text="Van route (trip) this document belongs to.",
    )
    # Legacy 1:1 FK — kept during transition; superseded by DeliveryDocumentKSeFLink M:M.
    # DO NOT use this field in new code — read ksef_links instead.
    # Will be removed after full M:M migration is deployed and verified.
    ksef_invoice = models.ForeignKey(
        "ksef.ReceivedKSeFInvoice",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="pz_documents",
        help_text="[LEGACY] KSeF invoice this PZ was created from — superseded by M:M ksef_links.",
    )
    source_supplier_order = models.ForeignKey(
        "purchase_orders.SupplierOrder",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="pz_documents",
        help_text="ZD (SupplierOrder) this PZ was created from.",
    )
    corrects_pz = models.ForeignKey(
        "self",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="pz_corrections",
        help_text="For PZ-KOR: the original PZ this document corrects.",
    )
    corrects_wz = models.ForeignKey(
        "self",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="wz_corrections",
        help_text="For WZ-KOR: the original WZ this document corrects.",
    )
    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default=STATUS_DRAFT,
    )
    has_returns = models.BooleanField(default=False)
    returns_notes = models.TextField(blank=True, default="")
    crates_delivered = models.IntegerField(
        default=0,
        help_text="Liczba skrzynek wydanych klientowi przy tej dostawie (WZ).",
    )
    crates_returned = models.IntegerField(
        default=0,
        help_text="Liczba skrzynek odebranych od klienta przy tej dostawie (WZ).",
    )
    driver_name = models.CharField(max_length=255, blank=True, default="")
    receiver_name = models.CharField(max_length=255, blank=True, default="")
    delivered_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True, default="")
    external_document_number = models.CharField(
        max_length=100,
        blank=True,
        default="",
        help_text="Nr dokumentu dostawcy (WZ/list przewozowy) — wypełniany ręcznie przy PZ.",
    )
    order_correction_applied = models.BooleanField(
        default=False,
        help_text="True when this WZ-KOR's quantities have been applied to the linked order (OrderItem.quantity updated).",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    @classmethod
    def _next_document_number(cls, company_id, document_type, issue_date) -> str:
        """
        Next ``{TYPE}/{year}/{seq:04d}`` for this company and document type.
        Must run inside the same transaction.atomic() as a Company row lock.
        """
        y = (issue_date or timezone.localdate()).year
        prefix = f"{document_type}/{y}/"
        pat = re.compile(rf"^{document_type}/{y}/" + r"(\d{4})$")
        max_seq = 0
        for num in (
            cls.objects.filter(
                company_id=company_id,
                document_number__startswith=prefix,
            ).values_list("document_number", flat=True)
        ):
            m = pat.match(num)
            if m:
                max_seq = max(max_seq, int(m.group(1)))
        return f"{document_type}/{y}/{max_seq + 1:04d}"

    def save(self, *args, **kwargs):
        if (
            self._state.adding
            and not self.document_number
            and self.company_id
            and self.document_type
        ):
            with transaction.atomic():
                from apps.users.models import Company

                Company.objects.select_for_update().get(pk=self.company_id)
                issue_date = self.issue_date or timezone.localdate()
                self.document_number = self._next_document_number(
                    self.company_id,
                    self.document_type,
                    issue_date,
                )
        super().save(*args, **kwargs)

    def __str__(self):
        if self.document_number:
            return self.document_number
        return f"Delivery {self.id}"

    def is_locked_by_invoice(self) -> bool:
        """True if any invoice references this document (edits must be blocked)."""
        return self.invoices.exists()

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Delivery document"
        verbose_name_plural = "Delivery documents"
        constraints = [
            models.UniqueConstraint(
                fields=["company", "document_number"],
                name="delivery_document_company_document_number_uniq",
            ),
        ]


class DeliveryDocumentKSeFLink(models.Model):
    """
    M:M link between a PZ DeliveryDocument and a KSeF ReceivedInvoice.

    Replaces the legacy 1:1 FK DeliveryDocument.ksef_invoice, enabling:
      - wiele PZ → 1 faktura KSeF  (zbiorczak: dostawa w partiach)
      - 1 PZ → wiele faktur KSeF   (korekta: osobna faktura na brakujący produkt)
    """

    delivery_document = models.ForeignKey(
        DeliveryDocument,
        on_delete=models.CASCADE,
        related_name="ksef_links",
    )
    ksef_invoice = models.ForeignKey(
        "ksef.ReceivedKSeFInvoice",
        on_delete=models.CASCADE,
        related_name="pz_ksef_links",
    )
    linked_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = [("delivery_document", "ksef_invoice")]
        ordering = ["linked_at"]
        verbose_name = "Powiązanie PZ–KSeF"
        verbose_name_plural = "Powiązania PZ–KSeF"

    def __str__(self):
        return f"{self.delivery_document} ↔ {self.ksef_invoice}"


class DeliveryItem(models.Model):
    """Line on a delivery document: planned vs actual quantities and returns."""

    uuid = models.UUIDField(default=uuid.uuid4, editable=False, unique=True)
    delivery_document = models.ForeignKey(
        DeliveryDocument,
        on_delete=models.CASCADE,
        related_name="items",
    )
    order_item = models.ForeignKey(
        OrderItem,
        on_delete=models.PROTECT,
        related_name="delivery_items",
        null=True,
        blank=True,
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name="delivery_items",
    )
    quantity_planned = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(Decimal("0"))],
    )
    quantity_actual = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(Decimal("0"))],
    )
    quantity_returned = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=Decimal("0"),
        validators=[MinValueValidator(Decimal("0"))],
    )
    unit_cost = models.DecimalField(
        max_digits=10,
        decimal_places=4,
        null=True,
        blank=True,
        help_text="Cena zakupu netto per jednostka — wypełniana przy PZ.",
    )
    expiry_date = models.DateField(
        null=True,
        blank=True,
        help_text="Data ważności partii — przenoszona na StockBatch przy przyjęciu PZ.",
    )
    batch_number = models.CharField(
        max_length=100,
        blank=True,
        default="",
        help_text="Numer partii dostawcy — jeśli podany, zastępuje auto-generowany numer przy przyjęciu PZ.",
    )
    ksef_invoice_line_position = models.PositiveSmallIntegerField(
        null=True,
        blank=True,
        help_text="Position of the source line in the KSeF invoice (0-based).",
    )
    return_reason = models.CharField(max_length=255, blank=True, default="")
    is_damaged = models.BooleanField(default=False)
    notes = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        label = self.product.name if self.product_id else ""
        num = (
            self.delivery_document.document_number
            if self.delivery_document_id and self.delivery_document.document_number
            else str(self.delivery_document_id or "")
        )
        return f"{num} — {label}"

    class Meta:
        ordering = ["created_at"]
        verbose_name = "Delivery item"
        verbose_name_plural = "Delivery items"
