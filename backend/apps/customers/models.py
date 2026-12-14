import uuid

from django.conf import settings
from django.db import models


class Customer(models.Model):
    uuid = models.UUIDField(default=uuid.uuid4, editable=False, unique=True)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="customers",
        blank=True,
        null=True,
    )
    company = models.ForeignKey("users.Company", on_delete=models.CASCADE)
    name = models.CharField(max_length=255)
    company_name = models.CharField(max_length=255, blank=True, null=True)
    nip = models.CharField(max_length=10, blank=True, null=True)
    email = models.EmailField(blank=True, null=True)
    phone = models.CharField(max_length=20, blank=True, null=True)
    street = models.CharField(max_length=255, blank=True, null=True)
    city = models.CharField(max_length=100, blank=True, null=True)
    postal_code = models.CharField(max_length=10, blank=True, null=True)
    country = models.CharField(max_length=2, default="PL")
    distance_km = models.IntegerField(blank=True, null=True)
    delivery_days = models.CharField(max_length=50, blank=True, null=True)
    payment_terms = models.IntegerField(default=14)
    credit_limit = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    is_active = models.BooleanField(default=True)
    is_individual = models.BooleanField(
        default=False,
        help_text=(
            "Zaznacz dla osób fizycznych nieprowadzących działalności (B2C). "
            "Na fakturze w KSeF zamiast NIP pojawi się BrakID=1."
        ),
    )

    # --- KSeF / FA-3 Podmiot2 flags ---
    # JST: 1 = nabywca jest jednostką sektora finansów publicznych (art. 14 uptu).
    # Maps to <JST>1</JST> in FA-3 XML (2 = nie dotyczy).
    is_jst = models.BooleanField(
        default=False,
        help_text="Nabywca jest jednostką sektora finansów publicznych (JST). "
                  "Zaznacz jeśli wystawiasz fakturę dla gminy/powiatu/szkoły itp.",
    )
    # GV: 1 = nabywca jest członkiem grupy VAT.
    # Maps to <GV>1</GV> in FA-3 XML (2 = nie dotyczy).
    is_gv_member = models.BooleanField(
        default=False,
        help_text="Nabywca jest członkiem grupy VAT (GV). Rzadko stosowane.",
    )

    # --- KSeF / FA-3 Podmiot3 (trzecia strona faktury) ---
    PODMIOT3_ROLE_CHOICES = [
        ("1", "Faktor"),
        ("2", "Odbiorca"),
        ("3", "Podmiot pierwotny"),
        ("4", "Dodatkowy nabywca"),
        ("5", "Wystawca faktury"),
        ("6", "Dokonujący płatności"),
        ("7", "JST – wystawca"),
        ("8", "JST – odbiorca"),
        ("9", "Członek GV – wystawca"),
        ("10", "Członek GV – odbiorca"),
        ("11", "Pracownik"),
        ("12", "Rola inna"),
    ]
    podmiot3_role = models.CharField(
        max_length=2,
        blank=True,
        null=True,
        choices=PODMIOT3_ROLE_CHOICES,
        help_text=(
            "Rola trzeciej strony faktury FA-3: "
            "1=Faktor, 2=Odbiorca, 3=Podmiot pierwotny, "
            "4=Dodatkowy nabywca, 5=Wystawca faktury, "
            "6=Dokonujący płatności, 7=JST wystawca, 8=JST odbiorca, "
            "9=GV wystawca, 10=GV odbiorca, 11=Pracownik."
        ),
    )
    podmiot3_name = models.CharField(max_length=255, blank=True, null=True)
    podmiot3_nip = models.CharField(max_length=10, blank=True, null=True)
    podmiot3_id_wew = models.CharField(
        max_length=64,
        blank=True,
        null=True,
        help_text="Wewnętrzny identyfikator Podmiot3 (IDWew w FA-3), np. NIP-numer_sklepu.",
    )
    podmiot3_role_opis = models.CharField(
        max_length=256, blank=True, null=True,
        help_text="Opis roli podmiotu innego (OpisRoli w FA-3). Wymagany gdy podmiot3_role='12' (Rola inna).",
    )
    podmiot3_street = models.CharField(max_length=255, blank=True, null=True)
    podmiot3_city = models.CharField(max_length=100, blank=True, null=True)
    podmiot3_postal_code = models.CharField(max_length=10, blank=True, null=True)
    podmiot3_country = models.CharField(max_length=2, blank=True, null=True, default="PL")

    image = models.ImageField(
        upload_to="customer_thumbs/",
        blank=True,
        null=True,
        help_text="Square JPEG thumbnail (128 × 128 px).",
    )

    crates_balance = models.IntegerField(
        default=0,
        help_text="Saldo skrzynek zwrotnych u klienta. Wartość dodatnia = skrzynki są u klienta.",
    )

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["user"], name="idx_customers_user"),
            models.Index(fields=["company"], name="idx_customers_company"),
            models.Index(fields=["nip"], name="idx_customers_nip"),
            models.Index(fields=["is_active"], name="idx_customers_active"),
        ]

    def __str__(self):
        return self.name