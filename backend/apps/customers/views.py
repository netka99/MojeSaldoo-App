import csv
import io
import re
from datetime import date

import requests as http_requests
from django.db import transaction
from django.db.models import F, Q, QuerySet
from django.http import HttpResponse
from django_filters.rest_framework import DjangoFilterBackend
from openpyxl import Workbook, load_workbook
from rest_framework import filters, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .filters import CustomerFilter
from .models import Customer
from .serializers import CustomerSerializer
from apps.activity.log import log_activity
from apps.activity.models import ActivityLog
from apps.products.images import ProductImageError, build_product_thumbnail
from apps.users.permissions import HasCompanyPermission, IsCompanyMember
from apps.users.tenant import filter_queryset_for_current_company


class CustomerViewSet(viewsets.ModelViewSet):
    """Full CRUD for customers in the user's active company."""
    lookup_field = "uuid"

    serializer_class = CustomerSerializer
    required_permission = 'can_manage_customers'
    read_permission = None  # any company member may list/read customers (needed for orders)
    permission_classes = [IsAuthenticated, IsCompanyMember, HasCompanyPermission]
    filter_backends = [
        DjangoFilterBackend,
        filters.SearchFilter,
        filters.OrderingFilter,
    ]
    filterset_class = CustomerFilter
    search_fields = ["name", "company_name", "nip", "city"]
    ordering_fields = [
        "name",
        "company_name",
        "city",
        "distance_km",
        "payment_terms",
        "credit_limit",
        "created_at",
        "updated_at",
        "is_active",
    ]
    ordering = ["-created_at"]

    def get_queryset(self) -> QuerySet:
        qs = Customer.objects.all().order_by("-created_at")
        return filter_queryset_for_current_company(qs, self.request.user)

    def perform_create(self, serializer):
        instance = serializer.save(
            company=self.request.user.current_company,
            user=self.request.user,
        )
        log_activity(
            user=self.request.user,
            action="customer.create",
            status=ActivityLog.STATUS_SUCCESS,
            object_type="customer",
            object_id=instance.name,
        )

    def perform_update(self, serializer):
        instance = serializer.save(
            company=self.request.user.current_company,
            user=self.request.user,
        )
        log_activity(
            user=self.request.user,
            action="customer.update",
            status=ActivityLog.STATUS_SUCCESS,
            object_type="customer",
            object_id=instance.name,
        )

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        name = instance.name
        instance.delete()
        log_activity(
            user=request.user,
            action="customer.delete",
            status=ActivityLog.STATUS_SUCCESS,
            object_type="customer",
            object_id=name,
        )
        from rest_framework import status
        from rest_framework.response import Response
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(
        detail=True,
        methods=["post", "delete"],
        url_path="image",
        parser_classes=[MultiPartParser, FormParser, JSONParser],
    )
    def image(self, request, uuid=None):
        """Store only a 128px JPEG thumbnail. The original upload is discarded."""
        customer = self.get_object()
        if request.method == "DELETE":
            if customer.image:
                customer.image.delete(save=False)
                customer.image = None
                customer.save(update_fields=["image"])
            return Response(CustomerSerializer(customer, context={"request": request}).data)

        uploaded = request.FILES.get("image")
        if not uploaded:
            return Response({"detail": "Brak pliku zdjęcia."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            thumb = build_product_thumbnail(uploaded)
        except ProductImageError as exc:
            return Response({"detail": exc.message}, status=status.HTTP_400_BAD_REQUEST)

        old_name = customer.image.name if customer.image else None
        customer.image.save(thumb.name, thumb, save=True)
        if old_name and old_name != customer.image.name:
            customer.image.storage.delete(old_name)
        return Response(CustomerSerializer(customer, context={"request": request}).data)

    @action(
        detail=False, methods=["get"], url_path="lookup-nip",
        permission_classes=[IsAuthenticated, IsCompanyMember],
    )
    def lookup_nip(self, request):
        """GET /api/customers/lookup-nip/?nip=1234567890
        Searches MF Biała Lista first, then KRS, and returns pre-fill data.
        """
        nip = request.query_params.get("nip", "").strip().replace("-", "").replace(" ", "")
        if not nip or not re.match(r"^\d{10}$", nip):
            return Response(
                {"detail": "Podaj poprawny 10-cyfrowy NIP."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        result = self._fetch_from_mf(nip)
        if result:
            return Response({**result, "source": "mf"})

        result = self._fetch_from_krs(nip)
        if result:
            return Response({**result, "source": "krs"})

        return Response(
            {"detail": "Nie znaleziono firmy o podanym NIP w rejestrach publicznych."},
            status=status.HTTP_404_NOT_FOUND,
        )

    def _fetch_from_mf(self, nip: str) -> dict | None:
        """Query MF Biała Lista (Wykaz Podatników VAT)."""
        today = date.today().isoformat()
        url = f"https://wl-api.mf.gov.pl/api/search/nip/{nip}?date={today}"
        try:
            resp = http_requests.get(url, timeout=5, headers={"User-Agent": "MojeSaldoo/1.0"})
            if resp.status_code != 200:
                return None
            data = resp.json()
            subject = data.get("result", {}).get("subject")
            if not subject:
                return None
            address_raw = subject.get("workingAddress") or subject.get("residenceAddress") or ""
            street, postal_code, city = self._parse_pl_address(address_raw)
            name = subject.get("name", "")
            return {
                "name": name,
                "company_name": name,
                "nip": nip,
                "regon": subject.get("regon", ""),
                "street": street,
                "postal_code": postal_code,
                "city": city,
            }
        except Exception:
            return None

    def _fetch_from_krs(self, nip: str) -> dict | None:
        """Query KRS API (Ministerstwo Sprawiedliwości) as fallback."""
        url = f"https://api-krs.ms.gov.pl/api/krs/podmiotPrawny?nip={nip}&rejestr=P&format=json"
        try:
            resp = http_requests.get(url, timeout=5, headers={"User-Agent": "MojeSaldoo/1.0"})
            if resp.status_code != 200:
                return None
            data = resp.json()
            wyniki = data.get("wyniki", [])
            if not wyniki:
                return None
            first = wyniki[0]
            name = first.get("nazwa") or first.get("nazwaSkrocona") or ""
            address_raw = first.get("adres") or ""
            street, postal_code, city = self._parse_pl_address(address_raw)
            return {
                "name": name,
                "company_name": name,
                "nip": nip,
                "regon": first.get("regon", ""),
                "street": street,
                "postal_code": postal_code,
                "city": city,
            }
        except Exception:
            return None

    @staticmethod
    def _parse_pl_address(address: str) -> tuple[str, str, str]:
        """Parse 'ul. Przykładowa 1, 00-001 Warszawa' → (street, postal_code, city)."""
        m = re.match(r"^(.*),\s*(\d{2}-\d{3})\s+(.+)$", address.strip())
        if m:
            return m.group(1).strip(), m.group(2).strip(), m.group(3).strip()
        return address.strip(), "", ""

    _IMPORT_HEADERS = [
        "Nazwa", "Nazwa firmy", "NIP", "Telefon", "Email",
        "Ulica", "Miasto", "Kod pocztowy", "Termin płatności (dni)",
        "Podmiot3 rola", "Podmiot3 nazwa", "Podmiot3 NIP lub IDWew",
        "Podmiot3 ulica", "Podmiot3 miasto", "Podmiot3 kod pocztowy",
    ]

    @action(detail=False, methods=["get"], url_path="import-template")
    def import_template(self, request):
        """GET /api/customers/import-template/ — download a blank XLSX template."""
        from openpyxl.styles import Font, PatternFill, Alignment
        from openpyxl.utils import get_column_letter

        wb = Workbook()
        ws = wb.active
        ws.title = "Klienci"

        # --- Row 1: headers ---
        ws.append(self._IMPORT_HEADERS)
        header_font = Font(bold=True)
        header_fill = PatternFill("solid", fgColor="D9E1F2")
        podmiot3_fill = PatternFill("solid", fgColor="E2EFDA")
        for col_idx, _ in enumerate(self._IMPORT_HEADERS, start=1):
            cell = ws.cell(row=1, column=col_idx)
            cell.font = header_font
            cell.fill = podmiot3_fill if col_idx >= 10 else header_fill
            cell.alignment = Alignment(wrap_text=True)

        # --- Row 2: hint row — explains format, marked so import skips it ---
        hint_values = [
            "→ PODPOWIEDŹ (usuń przed importem)", "Opcjonalnie pełna nazwa firmy",
            "10 cyfr bez myślników", "Telefon", "Email",
            "Ulica i numer", "Miejscowość", "XX-XXX", "Liczba dni np. 14",
            "Odbiorca / Faktor / Dokonujący płatności / Pracownik lub (puste)", "Nazwa sklepu/oddziału",
            "NIP (10 cyfr) lub NIP-numer np. 1234567890-001",
            "Ulica oddziału", "Miejscowość oddziału", "XX-XXX",
        ]
        ws.append(hint_values)
        hint_font = Font(italic=True, color="808080")
        hint_fill = PatternFill("solid", fgColor="FFF2CC")
        for col_idx in range(1, len(self._IMPORT_HEADERS) + 1):
            ws.cell(row=2, column=col_idx).font = hint_font
            ws.cell(row=2, column=col_idx).fill = hint_fill

        # --- Row 3 & 4: example rows — grey + italic, comment on A3 ---
        from openpyxl.comments import Comment
        example_rows = [
            [
                "Firma Testowa", "Firma Testowa Sp. z o.o.", "1234563218", "600000000",
                "kontakt@firma-testowa.pl", "ul. Przykładowa 1", "Warszawa", "00-001", 14,
                "", "", "", "", "", "",
            ],
            [
                "Sklep Przykładowy", "Sklep Przykładowy Sp. j.", "5550000458", "",
                "", "ul. Kwiatowa 12", "Kraków", "30-001", 14,
                "Odbiorca", "Oddział nr 1", "5550000458-001", "ul. Różana 5", "Kraków", "30-002",
            ],
        ]
        example_fill = PatternFill("solid", fgColor="D9D9D9")
        example_font = Font(italic=True, color="555555")
        for row_data in example_rows:
            ws.append(row_data)
            for col_idx in range(1, len(self._IMPORT_HEADERS) + 1):
                ws.cell(row=ws.max_row, column=col_idx).fill = example_fill
                ws.cell(row=ws.max_row, column=col_idx).font = example_font

        comment = Comment("To jest wiersz przykładowy — usuń go przed importem.", "MojeSaldoo")
        comment.width = 260
        comment.height = 50
        ws["A3"].comment = comment

        col_widths = [30, 30, 14, 16, 30, 30, 20, 12, 22, 18, 25, 30, 30, 20, 12]
        for col_idx, width in enumerate(col_widths, start=1):
            ws.column_dimensions[get_column_letter(col_idx)].width = width

        ws.row_dimensions[1].height = 30

        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)

        resp = HttpResponse(
            buf.read(),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        resp["Content-Disposition"] = 'attachment; filename="szablon_klienci.xlsx"'
        return resp

    @action(detail=False, methods=["post"], url_path="import", parser_classes=[MultiPartParser])
    def import_customers(self, request):
        """POST /api/customers/import/ — import customers from CSV or XLSX.

        Dedup by name (case-insensitive): update if exists, create if not.
        """
        file_obj = request.FILES.get("file")
        if not file_obj:
            return Response({"detail": "Brak pliku."}, status=status.HTTP_400_BAD_REQUEST)

        dry_run = request.data.get("dry_run", "true").lower() != "false"
        filename = file_obj.name.lower()

        try:
            rows = self._parse_import_file(file_obj, filename)
        except Exception as exc:
            return Response({"detail": f"Nie udało się odczytać pliku: {exc}"}, status=status.HTTP_400_BAD_REQUEST)

        errors = []
        valid_customers = []

        for i, raw in enumerate(rows, start=2):
            row_errors, customer_data = self._validate_import_row(raw, i)
            if row_errors:
                errors.extend(row_errors)
            else:
                valid_customers.append(customer_data)

        company = request.user.current_company
        name_index = {
            c.name.lower(): c
            for c in Customer.objects.filter(company=company)
        }

        if dry_run or errors:
            to_create = [d for d in valid_customers if d["name"].lower() not in name_index]
            to_update = [d for d in valid_customers if d["name"].lower() in name_index]
            return Response({
                "dry_run": True,
                "to_create": len(to_create),
                "to_update": len(to_update),
                "to_skip": 0,
                "valid_count": len(valid_customers),
                "error_count": len(errors),
                "errors": errors,
            })

        _UPDATE_FIELDS = [
            "name", "company_name", "nip", "phone", "email",
            "street", "city", "postal_code", "payment_terms",
            "podmiot3_role", "podmiot3_name", "podmiot3_id_wew",
            "podmiot3_street", "podmiot3_city", "podmiot3_postal_code",
        ]
        created = updated = 0

        with transaction.atomic():
            for data in valid_customers:
                existing = name_index.get(data["name"].lower())
                if existing:
                    for field in _UPDATE_FIELDS:
                        setattr(existing, field, data[field])
                    existing.save(update_fields=_UPDATE_FIELDS)
                    updated += 1
                else:
                    Customer.objects.create(
                        company=company,
                        user=request.user,
                        **data,
                    )
                    created += 1

        log_activity(
            user=request.user,
            action="customer.import",
            status=ActivityLog.STATUS_SUCCESS,
            object_type="customer",
            object_id=f"created={created} updated={updated}",
        )
        return Response({
            "dry_run": False,
            "created": created,
            "updated": updated,
            "skipped": 0,
            "error_count": 0,
            "errors": [],
        }, status=status.HTTP_201_CREATED)

    def _parse_import_file(self, file_obj, filename: str) -> list[dict]:
        if filename.endswith(".xlsx") or filename.endswith(".xls"):
            wb = load_workbook(file_obj, read_only=True, data_only=True)
            ws = wb.active
            rows_iter = ws.iter_rows(values_only=True)
            headers = [str(h).strip() if h is not None else "" for h in next(rows_iter)]
            result = []
            for row in rows_iter:
                if all(v is None or str(v).strip() == "" for v in row):
                    continue
                first = str(row[0]).strip() if row[0] is not None else ""
                if first.startswith("→"):
                    continue  # skip hint row
                result.append({headers[j]: (str(row[j]).strip() if row[j] is not None else "") for j in range(len(headers))})
            return result
        else:
            raw_bytes = file_obj.read()
            text = raw_bytes.decode("utf-8-sig")
            dialect = "excel" if "," in text.splitlines()[0] and ";" not in text.splitlines()[0] else None
            reader = csv.DictReader(io.StringIO(text), delimiter=";" if dialect is None else ",")
            return [{k.strip(): (v or "").strip() for k, v in row.items() if k is not None} for row in reader]

    def _validate_import_row(self, raw: dict, row_num: int) -> tuple[list[dict], dict | None]:
        norm = {k.strip().lower(): v.strip() for k, v in raw.items() if k}

        def get(*keys):
            for k in keys:
                if k.lower() in norm:
                    return norm[k.lower()]
            return ""

        errors = []

        name = get("nazwa")
        if not name:
            errors.append({"row": row_num, "field": "Nazwa", "message": "Pole wymagane."})

        payment_terms_raw = get("termin płatności (dni)", "termin platnosci (dni)", "termin")
        payment_terms = 14
        if payment_terms_raw:
            try:
                payment_terms = int(float(payment_terms_raw))
                if payment_terms < 0:
                    raise ValueError
            except ValueError:
                errors.append({"row": row_num, "field": "Termin płatności (dni)", "message": f"Nieprawidłowa wartość: '{payment_terms_raw}'."})

        if errors:
            return errors, None

        _ROLE_MAP = {
            "1": "1", "faktor": "1",
            "2": "2", "odbiorca": "2",
            "6": "6", "dokonujący płatności": "6", "dokonujacy platnosci": "6",
            "11": "11", "pracownik": "11",
        }
        p3_role = _ROLE_MAP.get(get("podmiot3 rola").strip().lower())

        return [], {
            "name": name,
            "company_name": get("nazwa firmy") or None,
            "nip": get("nip") or None,
            "phone": get("telefon") or None,
            "email": get("email") or None,
            "street": get("ulica") or None,
            "city": get("miasto") or None,
            "postal_code": get("kod pocztowy") or None,
            "payment_terms": payment_terms,
            "podmiot3_role": p3_role,
            "podmiot3_name": get("podmiot3 nazwa") or None,
            "podmiot3_id_wew": get("podmiot3 nip lub idwew") or None,
            "podmiot3_street": get("podmiot3 ulica") or None,
            "podmiot3_city": get("podmiot3 miasto") or None,
            "podmiot3_postal_code": get("podmiot3 kod pocztowy") or None,
        }

    @action(
        detail=True,
        methods=["get"],
        url_path="crates-movements",
        permission_classes=[IsAuthenticated, IsCompanyMember, HasCompanyPermission],
    )
    def crates_movements(self, request, uuid=None):
        """GET /api/customers/{uuid}/crates-movements/

        Returns all delivered WZ documents for this customer that have
        crates_delivered > 0 or crates_returned > 0, ordered by issue_date desc.
        """
        customer = self.get_object()
        from apps.delivery.models import DeliveryDocument
        docs = (
            DeliveryDocument.objects.filter(
                company=request.user.current_company,
                document_type=DeliveryDocument.DOC_TYPE_WZ,
                status=DeliveryDocument.STATUS_DELIVERED,
            )
            .filter(
                Q(to_customer=customer) | Q(order__customer=customer)
            )
            .exclude(crates_delivered=0, crates_returned=0)
            .order_by("-issue_date")
            .only("uuid", "document_number", "issue_date", "crates_delivered", "crates_returned")
        )
        data = [
            {
                "id": str(d.uuid),
                "document_number": d.document_number,
                "issue_date": str(d.issue_date),
                "crates_delivered": d.crates_delivered,
                "crates_returned": d.crates_returned,
                "delta": d.crates_delivered - d.crates_returned,
            }
            for d in docs
        ]
        return Response({"results": data})

    @action(
        detail=False,
        methods=["get"],
        url_path="crates-report",
        permission_classes=[IsAuthenticated, IsCompanyMember, HasCompanyPermission],
    )
    def crates_report(self, request):
        """GET /api/customers/crates-report/

        Returns all active customers with crates_balance, ordered by name.
        Pass ?nonzero=1 to return only customers with non-zero balance.
        """
        qs = filter_queryset_for_current_company(
            Customer.objects.filter(is_active=True).order_by("name"),
            request.user,
        )
        if request.query_params.get("nonzero") in ("1", "true"):
            qs = qs.exclude(crates_balance=0)
        data = [
            {
                "id": str(c.uuid),
                "name": c.name,
                "crates_balance": c.crates_balance,
            }
            for c in qs.only("uuid", "name", "crates_balance")
        ]
        return Response({"results": data})

    @action(
        detail=True,
        methods=["post"],
        url_path="adjust-crates",
        permission_classes=[IsAuthenticated, IsCompanyMember, HasCompanyPermission],
    )
    def adjust_crates(self, request, uuid=None):
        """POST /api/customers/{uuid}/adjust-crates/

        Manually adjust a customer's crates balance (correction).

        Body:
          {
            "delta": -3,          # required — positive = more crates at customer, negative = returned
            "note": "Korekta po WZ/2026/0012"  # optional, for activity log
          }

        Returns the updated customer.
        """
        customer = self.get_object()

        delta_raw = request.data.get("delta")
        if delta_raw is None:
            raise ValidationError({"delta": "To pole jest wymagane."})
        try:
            delta = int(delta_raw)
        except (TypeError, ValueError):
            raise ValidationError({"delta": "Musi być liczbą całkowitą."})
        if delta == 0:
            raise ValidationError({"delta": "Delta nie może wynosić 0."})

        note = (request.data.get("note") or "").strip()

        with transaction.atomic():
            Customer.objects.filter(pk=customer.pk).update(
                crates_balance=F("crates_balance") + delta
            )

        customer.refresh_from_db()
        note_suffix = f" — {note}" if note else ""
        log_activity(
            user=request.user,
            action="customer.crates_adjust",
            status=ActivityLog.STATUS_SUCCESS,
            object_type="customer",
            object_id=f"{customer.name} delta={delta:+d} saldo={customer.crates_balance}{note_suffix}",
        )
        return Response(CustomerSerializer(customer, context={"request": request}).data)
