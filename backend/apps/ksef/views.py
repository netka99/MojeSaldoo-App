"""
KSeF session management endpoints.
These proxy authentication to the SSAPI backend.
"""

import json
import logging
import os
import re
import urllib.request
import xml.etree.ElementTree as ET

from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.users.permissions import HasCompanyPermission, IsCompanyMember, ModuleRequired

from django.db.models import Prefetch
from django.http import HttpResponse
from django.utils import timezone

from apps.products.models import Product
from apps.suppliers.models import Supplier
from apps.activity.log import log_activity, log_error, log_success
from apps.activity.models import ActivityLog
from .models import KSeFSession, KSeFProductMapping, ReceivedKSeFInvoice, ReceivedKSeFInvoiceLine
from apps.cash_flow.models import OPEX_CATEGORY_CHOICES
from . import ssapi_client

FA3_NS = "http://crd.gov.pl/wzor/2025/06/25/13775/"

# NIP → legal registered name for major Polish retail chains.
# Trade names on receipts (e.g. "BIEDRONKA") are replaced with the proper KRS name.
# All NIPs verified against KRS unless noted.
_KNOWN_SUPPLIER_NAMES: dict[str, str] = {
    "7791011327": "JERONIMO MARTINS POLSKA S.A.",                    # Biedronka
    "8992367273": "KAUFLAND POLSKA MARKETY SP. Z O.O. SP. J.",       # Kaufland
    "1070002973": "ALDI SP. Z O.O.",                                 # Aldi
    "9370008168": "CARREFOUR POLSKA SP. Z O.O.",                     # Carrefour
    "5223071241": "ŻABKA POLSKA SP. Z O.O.",                         # Żabka
    "6211766191": "DINO POLSKA S.A.",                                # Dino — z KRS, zweryfikuj z paragonem
    # Lidl: wielokrotnie reorganizował strukturę spółek — do weryfikacji z faktury
}


def _annotation_status(inv: "ReceivedKSeFInvoice") -> str | None:
    """Return the accounting_status from InvoiceAnnotation if it exists, else None."""
    try:
        return inv.annotation.accounting_status
    except Exception:
        return None


def _get_pz_docs_for_invoice(inv: "ReceivedKSeFInvoice") -> list:
    """
    Return all PZ DeliveryDocuments linked to a KSeF invoice.

    Merges results from both sources:
      1. New M:M: DeliveryDocumentKSeFLink.pz_ksef_links (new data)
      2. Legacy FK: inv.pz_documents (old data not yet migrated or set via legacy path)

    De-duplicates by document ID so documents linked via both paths appear once.
    """
    from apps.delivery.models import DeliveryDocument

    seen_ids: set = set()
    result: list = []

    # M:M path (new)
    for link in inv.pz_ksef_links.select_related("delivery_document").only(
        "delivery_document__id",
        "delivery_document__uuid",
        "delivery_document__document_number",
        "delivery_document__status",
    ):
        doc = link.delivery_document
        if doc.id not in seen_ids:
            seen_ids.add(doc.id)
            result.append(doc)

    # Legacy FK path (backward compat — covers data not yet in M:M table)
    for doc in inv.pz_documents.only("id", "uuid", "document_number", "status").all():
        if doc.id not in seen_ids:
            seen_ids.add(doc.id)
            result.append(doc)

    return result


def _invoice_to_dict(inv: "ReceivedKSeFInvoice", pz_docs=None) -> dict:
    """Serialize a ReceivedKSeFInvoice to the same shape the KSeF API returns.

    pz_docs: pre-fetched list of linked DeliveryDocument objects (avoids N+1 queries).
    When None, fetches via _get_pz_docs_for_invoice() (single invoice use).
    """
    if pz_docs is None:
        pz_docs = _get_pz_docs_for_invoice(inv)

    return {
        "id": str(inv.uuid),
        "ksefNumber": inv.ksef_number,
        "invoiceNumber": inv.invoice_number,
        "issueDate": inv.issue_date.isoformat() if inv.issue_date else None,
        "invoicingDate": inv.invoicing_date.isoformat() if inv.invoicing_date else None,
        "seller": {"nip": inv.seller_nip, "name": inv.seller_name},
        "buyer": {"nip": inv.buyer_nip, "name": inv.buyer_name},
        "netAmount": float(inv.net_amount) if inv.net_amount is not None else None,
        "grossAmount": float(inv.gross_amount) if inv.gross_amount is not None else None,
        "vatAmount": float(inv.vat_amount) if inv.vat_amount is not None else None,
        "currency": inv.currency,
        "invoiceType": inv.invoice_type,
        "originalKsefNumber": inv.original_ksef_number or None,
        "firstSeenAt": inv.first_seen_at.isoformat(),
        "annotationStatus": _annotation_status(inv),
        "opex_category": inv.opex_category,
        "opex_tagged_at": inv.opex_tagged_at.isoformat() if inv.opex_tagged_at else None,
        "vatDeduction": inv.vat_deduction,
        "isPrivate": inv.is_private,
        "isPaid": inv.is_paid,
        "dueDate": inv.due_date.isoformat() if inv.due_date else None,
        "pzDocuments": [
            {"id": str(d.uuid), "documentNumber": d.document_number, "status": d.status}
            for d in pz_docs
        ],
    }

logger = logging.getLogger(__name__)


class KSeFModuleMixin:
    """Mixin that enforces the 'ksef' module is enabled for all KSeF views."""
    module_required = "ksef"
    permission_classes = [IsAuthenticated, IsCompanyMember, ModuleRequired, HasCompanyPermission]


class KSeFSessionView(KSeFModuleMixin, APIView):
    """
    GET  /api/ksef/session/       — check active session for current company
    POST /api/ksef/session/       — authenticate (NIP + passphrase), store session
    DELETE /api/ksef/session/     — clear stored session
    """

    required_permission = 'can_manage_invoices'

    def get(self, request):
        company = request.user.current_company
        if not company:
            return Response({"detail": "No active company."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            ksef_sess = KSeFSession.objects.get(company=company)
        except KSeFSession.DoesNotExist:
            return Response({"active": False, "tokens": []})

        if not ksef_sess.is_active():
            return Response({"active": False, "tokens": []})

        tokens = ssapi_client.check_session(str(company.id))
        return Response({
            "active": len(tokens) > 0,
            "tokens": tokens,
            "access_valid_until": (
                ksef_sess.access_valid_until.isoformat() if ksef_sess.access_valid_until else None
            ),
        })

    def post(self, request):
        """Authenticate with KSeF via SSAPI. Body: {nip, passphrase}"""
        company = request.user.current_company
        if not company:
            return Response({"detail": "No active company."}, status=status.HTTP_400_BAD_REQUEST)

        passphrase = request.data.get("passphrase", "").strip()
        if not passphrase:
            return Response(
                {"detail": "'passphrase' is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # NIP comes from the company record, not from the request body
        nip = (company.nip or "").strip()
        if not nip:
            log_activity(
                user=request.user, action="ksef.auth",
                status=ActivityLog.STATUS_ERROR, error_code="KSEF_NO_NIP_COMPANY",
                request=request,
            )
            return Response(
                {"detail": "Uzupełnij NIP firmy przed uwierzytelnieniem KSeF."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            tokens, _cookies = ssapi_client.authenticate(nip, passphrase, str(company.id))
        except ValueError as exc:
            if "ksef_auth_in_progress" in str(exc):
                log_activity(
                    user=request.user, action="ksef.auth",
                    status=ActivityLog.STATUS_WARNING, error_code="KSEF_AUTH_IN_PROGRESS",
                    error_detail=str(exc), request=request,
                )
                return Response(
                    {"detail": "Uwierzytelnianie KSeF w trakcie, spróbuj ponownie za chwilę."},
                    status=status.HTTP_422_UNPROCESSABLE_ENTITY,
                )
            log_activity(
                user=request.user, action="ksef.auth",
                status=ActivityLog.STATUS_ERROR, error_code="KSEF_AUTH_FAILED",
                error_detail=str(exc), request=request,
            )
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as exc:
            logger.error("KSeF authenticate error: %s", exc)
            log_activity(
                user=request.user, action="ksef.auth",
                status=ActivityLog.STATUS_ERROR, error_code="KSEF_AUTH_FAILED",
                error_detail=str(exc), request=request,
            )
            return Response(
                {"detail": f"Błąd uwierzytelnienia KSeF: {exc}"},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        log_activity(user=request.user, action="ksef.auth", status=ActivityLog.STATUS_SUCCESS)
        ksef_sess = KSeFSession.objects.get(company=company)
        return Response({
            "active": True,
            "tokens": tokens,
            "access_valid_until": (
                ksef_sess.access_valid_until.isoformat() if ksef_sess.access_valid_until else None
            ),
        })

    def delete(self, request):
        company = request.user.current_company
        if not company:
            return Response({"detail": "No active company."}, status=status.HTTP_400_BAD_REQUEST)
        KSeFSession.objects.filter(company=company).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class ReceivedInvoicesView(KSeFModuleMixin, APIView):
    """
    GET /api/ksef/inbox/
    Sync new invoices from KSeF into local DB, then return from DB.
    Params: date_from, date_to (YYYY-MM-DD or ISO 8601), page, page_size
    """

    required_permission = 'can_access_ksef_inbox'

    def get(self, request):
        company = request.user.current_company
        if not company:
            return Response({"detail": "No active company."}, status=status.HTTP_400_BAD_REQUEST)

        nip = (company.nip or "").strip()

        date_from = request.query_params.get("date_from", "").strip()
        date_to = request.query_params.get("date_to", "").strip()

        try:
            page = max(1, int(request.query_params.get("page", 1)))
            page_size = min(int(request.query_params.get("page_size", 20)), 100)
        except ValueError:
            page, page_size = 1, 50

        # Serve from DB instantly — dates are optional filters
        from datetime import date as date_type
        df, dt = None, None
        if date_from:
            try:
                df = date_type.fromisoformat(date_from[:10])
            except ValueError:
                pass
        if date_to:
            try:
                dt = date_type.fromisoformat(date_to[:10])
            except ValueError:
                pass

        is_paid_param = request.query_params.get("is_paid", "").strip().lower()

        qs = ReceivedKSeFInvoice.objects.filter(company=company).select_related("annotation")
        if df:
            qs = qs.filter(issue_date__gte=df)
        if dt:
            qs = qs.filter(issue_date__lte=dt)
        if is_paid_param == "false":
            qs = qs.filter(is_paid=False)
        elif is_paid_param == "true":
            qs = qs.filter(is_paid=True)
        qs = qs.order_by("-issue_date", "-first_seen_at")

        total = qs.count()
        offset = (page - 1) * page_size
        # Prefetch both M:M links (new) and legacy FK back-refs (old) to avoid N+1
        from apps.delivery.models import DeliveryDocumentKSeFLink
        page_qs = list(
            qs.prefetch_related(
                "pz_documents",  # legacy FK back-ref
                Prefetch(
                    "pz_ksef_links",
                    queryset=DeliveryDocumentKSeFLink.objects.select_related("delivery_document"),
                ),
            )[offset: offset + page_size]
        )

        # Build pz_docs map per invoice using merged M:M + legacy paths
        pz_map: dict = {}
        for inv in page_qs:
            pz_map[inv.pk] = _get_pz_docs_for_invoice(inv)

        invoices = [_invoice_to_dict(inv, pz_docs=pz_map.get(inv.pk, [])) for inv in page_qs]

        return Response({
            "invoices": invoices,
            "total": total,
            "page": page,
            "page_size": page_size,
            "has_more": offset + page_size < total,
            "new_count": 0,
            "sync_error": None,
        })

    @staticmethod
    def _sync_from_ksef(company, nip, date_from, date_to) -> int:
        """Pull all pages from KSeF for the given date range and upsert into DB.
        Downloads XML for newly seen invoices so they're available without a session.
        Returns new count."""
        company_id = str(company.id)
        page_offset = 0
        page_size = 100
        total_new = 0
        while True:
            result = ssapi_client.query_received_invoices(
                nip=nip,
                date_from=date_from,
                date_to=date_to,
                company_id=company_id,
                page_offset=page_offset,
                page_size=page_size,
            )
            invoices = result.get("invoices", [])
            if not invoices:
                break
            new_count, new_objects = ReceivedKSeFInvoice.upsert_from_ksef(company, invoices)
            total_new += new_count

            # Download and store XML for newly seen invoices
            for obj in new_objects:
                try:
                    xml_bytes = ssapi_client.download_received_invoice(
                        nip=nip,
                        ksef_reference_number=obj.ksef_number,
                        company_id=company_id,
                    )
                    _store_invoice_xml(obj, xml_bytes, company)
                except Exception as exc:
                    logger.warning("Sync: failed to download XML for %s: %s", obj.ksef_number, exc)

            if not result.get("hasMore", False):
                break
            page_offset += page_size
        return total_new


class ReceivedInvoicesSyncView(KSeFModuleMixin, APIView):
    """
    POST /api/ksef/inbox/sync/
    Sync new invoices from KSeF into local DB for the given date range.
    Body: { date_from: "YYYY-MM-DD", date_to: "YYYY-MM-DD" }
    Returns: { new_count, total }
    """

    required_permission = 'can_access_ksef_inbox'

    def post(self, request):
        company = request.user.current_company
        if not company:
            log_error(
                user=request.user, action="ksef.sync", error_code="KSEF_SYNC_FAILED",
                error_detail="Brak aktywnej firmy.", request=request,
            )
            return Response({"detail": "No active company."}, status=status.HTTP_400_BAD_REQUEST)

        nip = (company.nip or "").strip()
        if not nip:
            log_error(
                user=request.user, action="ksef.sync", error_code="KSEF_NO_NIP_COMPANY",
                request=request,
            )
            return Response({"detail": "Uzupełnij NIP firmy."}, status=status.HTTP_400_BAD_REQUEST)

        date_from = request.data.get("date_from", "").strip()
        date_to = request.data.get("date_to", "").strip()
        if not date_from or not date_to:
            log_error(
                user=request.user, action="ksef.sync", error_code="KSEF_SYNC_FAILED",
                error_detail="Wymagane: date_from, date_to.", request=request,
            )
            return Response({"detail": "Wymagane: date_from, date_to."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            ksef_sess = KSeFSession.objects.get(company=company)
        except KSeFSession.DoesNotExist:
            log_error(
                user=request.user, action="ksef.sync", error_code="KSEF_NO_SESSION", request=request,
            )
            return Response({"detail": "Brak aktywnej sesji KSeF."}, status=status.HTTP_401_UNAUTHORIZED)

        if not ksef_sess.is_active():
            log_error(
                user=request.user, action="ksef.sync", error_code="KSEF_SESSION_EXPIRED", request=request,
            )
            return Response({"detail": "Sesja KSeF wygasła."}, status=status.HTTP_401_UNAUTHORIZED)

        try:
            new_count = ReceivedInvoicesView._sync_from_ksef(company, nip, date_from, date_to)
        except Exception as exc:
            logger.error("KSeF sync failed: %s", exc)
            log_error(
                user=request.user, action="ksef.sync", error_code="KSEF_SYNC_FAILED",
                error_detail=str(exc), request=request,
            )
            return Response({"detail": f"Błąd synchronizacji: {exc}"}, status=status.HTTP_502_BAD_GATEWAY)

        total = ReceivedKSeFInvoice.objects.filter(company=company).count()
        log_success(
            user=request.user, action="ksef.sync", object_type="ksef_inbox",
            object_id=f"{date_from}–{date_to}",
        )
        return Response({"new_count": new_count, "total": total})


class ReceivedInvoiceDownloadView(KSeFModuleMixin, APIView):
    """
    GET /api/ksef/inbox/<ksef_reference_number>/xml/
    Download a received invoice XML — serves from DB cache first, falls back to KSeF API.
    """

    required_permission = 'can_access_ksef_inbox'

    def get(self, request, ksef_reference_number: str):
        company = request.user.current_company
        if not company:
            return Response({"detail": "No active company."}, status=status.HTTP_400_BAD_REQUEST)

        # Step 1: serve from DB cache if available (works for demo data too)
        db_invoice = ReceivedKSeFInvoice.objects.filter(
            company=company, ksef_number=ksef_reference_number
        ).first()
        if db_invoice and db_invoice.xml_content:
            xml_bytes = db_invoice.xml_content.encode("utf-8")
            http_resp = HttpResponse(xml_bytes, content_type="application/xml; charset=utf-8")
            http_resp["Content-Disposition"] = f'attachment; filename="{ksef_reference_number}.xml"'
            return http_resp

        # Step 2: fall back to live KSeF API
        nip = (company.nip or "").strip()
        try:
            ksef_sess = KSeFSession.objects.get(company=company)
        except KSeFSession.DoesNotExist:
            log_error(
                user=request.user, action="ksef.download", error_code="KSEF_NO_SESSION",
                object_type="ksef_invoice", object_id=ksef_reference_number, request=request,
            )
            return Response({"detail": "Brak aktywnej sesji KSeF."}, status=status.HTTP_401_UNAUTHORIZED)

        if not ksef_sess.is_active():
            log_error(
                user=request.user, action="ksef.download", error_code="KSEF_SESSION_EXPIRED",
                object_type="ksef_invoice", object_id=ksef_reference_number, request=request,
            )
            return Response({"detail": "Sesja KSeF wygasła."}, status=status.HTTP_401_UNAUTHORIZED)

        try:
            xml_bytes = ssapi_client.download_received_invoice(
                nip=nip,
                ksef_reference_number=ksef_reference_number,
                company_id=str(company.id),
            )
        except Exception as exc:
            logger.error("KSeF download received invoice failed (ref: %s): %s", ksef_reference_number, exc)
            log_error(
                user=request.user, action="ksef.download", error_code="KSEF_DOWNLOAD_FAILED",
                error_detail=str(exc), object_type="ksef_invoice",
                object_id=ksef_reference_number, request=request,
            )
            return Response({"detail": f"Błąd pobierania: {exc}"}, status=status.HTTP_502_BAD_GATEWAY)

        if db_invoice:
            _store_invoice_xml(db_invoice, xml_bytes, company)

        http_resp = HttpResponse(xml_bytes, content_type="application/xml; charset=utf-8")
        http_resp["Content-Disposition"] = f'attachment; filename="{ksef_reference_number}.xml"'
        return http_resp


class ReceivedInvoiceHtmlView(KSeFModuleMixin, APIView):
    """
    GET /api/ksef/inbox/<ksef_reference_number>/html/
    Render a KSeF-style HTML preview of a received invoice.
    Serves from DB cache; falls back to live KSeF API if xml_content is missing.
    """

    required_permission = 'can_access_ksef_inbox'

    def get(self, request, ksef_reference_number: str):
        company = request.user.current_company
        if not company:
            return Response({"detail": "No active company."}, status=status.HTTP_400_BAD_REQUEST)

        db_invoice = ReceivedKSeFInvoice.objects.filter(
            company=company, ksef_number=ksef_reference_number
        ).prefetch_related("lines").first()

        xml_str: str | None = None

        if db_invoice and db_invoice.xml_content:
            xml_str = db_invoice.xml_content
        else:
            nip = (company.nip or "").strip()
            try:
                ksef_sess = KSeFSession.objects.get(company=company)
                if ksef_sess.is_active():
                    xml_bytes = ssapi_client.download_received_invoice(
                        nip=nip,
                        ksef_reference_number=ksef_reference_number,
                        company_id=str(company.id),
                    )
                    xml_str = xml_bytes.decode("utf-8", errors="replace")
                    if db_invoice:
                        _store_invoice_xml(db_invoice, xml_bytes, company)
            except Exception:
                pass

        if not xml_str:
            if db_invoice:
                html = _render_invoice_html_from_db(db_invoice)
                return HttpResponse(html, content_type="text/html; charset=utf-8")
            return Response({"detail": "Brak XML faktury."}, status=status.HTTP_404_NOT_FOUND)

        try:
            html = _render_invoice_html_from_xml(xml_str, ksef_reference_number)
        except Exception as exc:
            logger.error("HTML render failed for %s: %s", ksef_reference_number, exc)
            if db_invoice:
                html = _render_invoice_html_from_db(db_invoice)
            else:
                return Response({"detail": f"Błąd renderowania: {exc}"}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        return HttpResponse(html, content_type="text/html; charset=utf-8")


class ReceivedInvoiceParseView(KSeFModuleMixin, APIView):
    """
    GET /api/ksef/inbox/<ksef_reference_number>/parse/
    Download invoice XML from KSeF, parse FA-3 line items, and attempt product/supplier auto-match.
    """

    required_permission = 'can_access_ksef_inbox'

    def get(self, request, ksef_reference_number: str):
        company = request.user.current_company
        if not company:
            return Response({"detail": "No active company."}, status=status.HTTP_400_BAD_REQUEST)

        db_invoice = ReceivedKSeFInvoice.objects.filter(
            company=company, ksef_number=ksef_reference_number
        ).prefetch_related("lines").first()

        # Step 1: lines already cached in DB — instant, no session needed
        if db_invoice and db_invoice.lines_cached:
            return Response(_invoice_parsed_from_db(db_invoice, company))

        # Step 2: XML stored in DB — parse it, no session needed
        if db_invoice and db_invoice.xml_content:
            try:
                result = _parse_fa3_invoice(db_invoice.xml_content.encode("utf-8"), company)
                # Update address + correction fields if not yet stored
                update_fields = []
                if not db_invoice.seller_address_l1 and result.get("seller_address_l1"):
                    db_invoice.seller_address_l1 = result["seller_address_l1"][:512]
                    db_invoice.seller_address_l2 = result.get("seller_address_l2", "")[:512]
                    db_invoice.seller_country = result.get("seller_country", "")[:10]
                    update_fields += ["seller_address_l1", "seller_address_l2", "seller_country"]
                if result.get("invoice_type") and not db_invoice.invoice_type:
                    db_invoice.invoice_type = result["invoice_type"][:50]
                    update_fields.append("invoice_type")
                if result.get("original_ksef_number") and not db_invoice.original_ksef_number:
                    db_invoice.original_ksef_number = result["original_ksef_number"][:255]
                    update_fields.append("original_ksef_number")
                if update_fields:
                    db_invoice.save(update_fields=update_fields)
                _cache_invoice_lines(db_invoice, ksef_reference_number, company, result)
                _enrich_result_with_pz(result, db_invoice)
                return Response(result)
            except Exception as exc:
                logger.warning("Parse from stored XML failed for %s: %s — falling back to KSeF", ksef_reference_number, exc)

        # Step 3: download from KSeF (requires active session)
        nip = (company.nip or "").strip()
        try:
            ksef_sess = KSeFSession.objects.get(company=company)
        except KSeFSession.DoesNotExist:
            log_error(
                user=request.user, action="ksef.parse", error_code="KSEF_NO_SESSION",
                object_type="ksef_invoice", object_id=ksef_reference_number, request=request,
            )
            return Response({"detail": "Brak aktywnej sesji KSeF."}, status=status.HTTP_401_UNAUTHORIZED)

        if not ksef_sess.is_active():
            log_error(
                user=request.user, action="ksef.parse", error_code="KSEF_SESSION_EXPIRED",
                object_type="ksef_invoice", object_id=ksef_reference_number, request=request,
            )
            return Response({"detail": "Sesja KSeF wygasła."}, status=status.HTTP_401_UNAUTHORIZED)

        try:
            xml_bytes = ssapi_client.download_received_invoice(
                nip=nip,
                ksef_reference_number=ksef_reference_number,
                company_id=str(company.id),
            )
        except Exception as exc:
            logger.error("KSeF parse: download failed (ref: %s): %s", ksef_reference_number, exc)
            log_error(
                user=request.user, action="ksef.parse", error_code="KSEF_DOWNLOAD_FAILED",
                error_detail=str(exc), object_type="ksef_invoice",
                object_id=ksef_reference_number, request=request,
            )
            return Response({"detail": f"Błąd pobierania XML: {exc}"}, status=status.HTTP_502_BAD_GATEWAY)

        try:
            result = _parse_fa3_invoice(xml_bytes, company)
        except Exception as exc:
            logger.error("KSeF parse: XML parsing failed (ref: %s): %s", ksef_reference_number, exc)
            log_error(
                user=request.user, action="ksef.parse", error_code="KSEF_DOWNLOAD_FAILED",
                error_detail=str(exc), object_type="ksef_invoice",
                object_id=ksef_reference_number, request=request,
            )
            return Response({"detail": f"Błąd parsowania XML: {exc}"}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        # Store XML + address + lines for future requests (no session needed next time)
        if db_invoice:
            _store_invoice_xml(db_invoice, xml_bytes, company)
            _enrich_result_with_pz(result, db_invoice)
        else:
            _cache_invoice_lines(None, ksef_reference_number, company, result)

        return Response(result)


def _enrich_result_with_pz(result: dict, db_invoice: "ReceivedKSeFInvoice") -> None:
    """Mutates a parsed-invoice result dict to add PZ tracking fields."""
    pz_docs = _get_pz_docs_for_invoice(db_invoice)
    result["pz_documents"] = [
        {"id": str(d.uuid), "documentNumber": d.document_number, "status": d.status}
        for d in pz_docs
    ]
    if pz_docs:
        pz_by_pos = _pz_info_by_line_position(db_invoice)
        for i, line in enumerate(result.get("lines", [])):
            line["existing_pz_documents"] = pz_by_pos.get(line.get("position", i), [])


def _pz_info_by_line_position(db_invoice: "ReceivedKSeFInvoice") -> dict:
    """
    Returns a dict mapping invoice line position → list of {id, documentNumber, status}
    for all PZ documents that took items from that line.

    Queries via both M:M (ksef_links) and legacy FK (ksef_invoice) to cover
    all documents during the transition period.
    """
    from django.db.models import Q
    from apps.delivery.models import DeliveryItem

    # Match DeliveryItems belonging to PZs linked to this invoice via either path
    pz_items = (
        DeliveryItem.objects.filter(
            Q(delivery_document__ksef_links__ksef_invoice=db_invoice)
            | Q(delivery_document__ksef_invoice=db_invoice),
            ksef_invoice_line_position__isnull=False,
        )
        .select_related("delivery_document")
        .only(
            "ksef_invoice_line_position",
            "delivery_document__id",
            "delivery_document__uuid",
            "delivery_document__document_number",
            "delivery_document__status",
        )
        .distinct()
    )

    by_pos: dict = {}
    seen: set = set()
    for item in pz_items:
        pos = item.ksef_invoice_line_position
        doc = item.delivery_document
        key = (pos, str(doc.id))
        if key in seen:
            continue
        seen.add(key)
        by_pos.setdefault(pos, []).append(
            {"id": str(doc.uuid), "documentNumber": doc.document_number, "status": doc.status}
        )
    return by_pos


def _invoice_parsed_from_db(db_invoice: "ReceivedKSeFInvoice", company) -> dict:
    """Serve parsed invoice data from DB cache — no KSeF call needed."""
    suggested_supplier_id = None
    suggested_supplier_name = None
    if db_invoice.seller_nip:
        supplier = Supplier.objects.filter(nip=db_invoice.seller_nip, company=company).first()
        if supplier:
            suggested_supplier_id = str(supplier.uuid)
            suggested_supplier_name = supplier.name

    # Pre-load all mappings for this seller in one query
    mappings = {}
    if db_invoice.seller_nip:
        for m in KSeFProductMapping.objects.filter(
            company=company, seller_nip=db_invoice.seller_nip
        ).select_related("product"):
            mappings[m.invoice_line_name.lower()] = m.product

    # Per-line PZ info (which PZ documents already took this line)
    pz_by_pos = _pz_info_by_line_position(db_invoice)

    lines = []
    for ln in db_invoice.lines.all():
        # Mapping table takes priority over name-based match
        product = mappings.get(ln.name.lower())
        if product is None:
            product = Product.objects.filter(name__iexact=ln.name, company=company).first()
        lines.append({
            "position": ln.position,
            "name": ln.name,
            "unit": ln.unit,
            "quantity": float(ln.quantity),
            "unit_net_price": float(ln.unit_net_price),
            "vat_rate": ln.vat_rate,
            "line_net": float(ln.line_net),
            "suggested_product_id": str(product.id) if product else None,
            "suggested_product_name": product.name if product else None,
            "existing_pz_documents": pz_by_pos.get(ln.position, []),
        })

    return {
        "invoice_number": db_invoice.invoice_number,
        "issue_date": db_invoice.issue_date.isoformat() if db_invoice.issue_date else "",
        "seller_nip": db_invoice.seller_nip,
        "seller_name": db_invoice.seller_name,
        "seller_country": db_invoice.seller_country,
        "seller_address_l1": db_invoice.seller_address_l1,
        "seller_address_l2": db_invoice.seller_address_l2,
        "suggested_supplier_id": suggested_supplier_id,
        "suggested_supplier_name": suggested_supplier_name,
        "lines": lines,
        "pz_documents": [
            {"id": str(d.uuid), "documentNumber": d.document_number, "status": d.status}
            for d in _get_pz_docs_for_invoice(db_invoice)
        ],
    }


def _store_invoice_xml(db_invoice: "ReceivedKSeFInvoice", xml_bytes: bytes, company) -> None:
    """
    Store raw XML and parse address + lines into DB.
    Called after first download — makes subsequent expands session-free.
    """
    xml_str = xml_bytes.decode("utf-8", errors="replace")
    update_fields = ["xml_content"]
    db_invoice.xml_content = xml_str
    try:
        parsed = _parse_fa3_invoice(xml_bytes, company)
        db_invoice.seller_address_l1 = parsed.get("seller_address_l1", "")[:512]
        db_invoice.seller_address_l2 = parsed.get("seller_address_l2", "")[:512]
        db_invoice.seller_country = parsed.get("seller_country", "")[:10]
        update_fields += ["seller_address_l1", "seller_address_l2", "seller_country"]
        # Persist invoice type + correction reference extracted from XML
        if parsed.get("invoice_type"):
            db_invoice.invoice_type = parsed["invoice_type"][:50]
            update_fields.append("invoice_type")
        if parsed.get("original_ksef_number"):
            db_invoice.original_ksef_number = parsed["original_ksef_number"][:255]
            update_fields.append("original_ksef_number")
        # Save due_date only if not already set manually
        if not db_invoice.due_date:
            if parsed.get("due_date"):
                db_invoice.due_date = parsed["due_date"]
            elif db_invoice.issue_date:
                # No TerminyPlatnosci in XML — default to 30 days per PL payment terms law
                import datetime as _dt
                db_invoice.due_date = db_invoice.issue_date + _dt.timedelta(days=30)
            update_fields.append("due_date")
        db_invoice.save(update_fields=update_fields)
        if not db_invoice.lines_cached:
            _cache_invoice_lines(db_invoice, db_invoice.ksef_number, company, parsed)
    except Exception as exc:
        logger.warning("_store_invoice_xml: parse failed for %s: %s", db_invoice.ksef_number, exc)
        db_invoice.save(update_fields=update_fields)


def _cache_invoice_lines(db_invoice, ksef_number: str, company, parsed: dict) -> None:
    """Save parsed line items to DB so future calls are served from cache."""
    if db_invoice is None:
        # Invoice not in DB yet (e.g. manually downloaded without prior sync)
        db_invoice = ReceivedKSeFInvoice.objects.filter(
            company=company, ksef_number=ksef_number
        ).first()
    if db_invoice is None:
        return
    if db_invoice.lines_cached:
        return
    ReceivedKSeFInvoiceLine.objects.bulk_create([
        ReceivedKSeFInvoiceLine(
            invoice=db_invoice,
            position=ln.get("position", i),
            name=ln["name"],
            unit=ln["unit"],
            quantity=ln["quantity"],
            unit_net_price=ln["unit_net_price"],
            vat_rate=ln["vat_rate"],
            line_net=ln["line_net"],
        )
        for i, ln in enumerate(parsed.get("lines", []))
    ])


def _parse_fa3_invoice(xml_bytes: bytes, company) -> dict:
    """Parse FA-3 XML and return structured invoice data with product/supplier suggestions."""
    ns = FA3_NS
    root = ET.fromstring(xml_bytes)

    def find(node, tag):
        return node.find(f"{{{ns}}}{tag}")

    def text(node, tag, default=""):
        el = find(node, tag)
        return (el.text or "").strip() if el is not None else default

    # Header: Fa element
    fa = find(root, "Fa")
    if fa is None:
        raise ValueError("Brak elementu Fa w dokumencie XML")

    invoice_number = text(fa, "P_2")
    issue_date = text(fa, "P_1")

    # Invoice type (RodzajFaktury): VAT | KOR | ZAL | ROZ | UPR | KOR_ZAL | KOR_ROZ
    invoice_type = text(fa, "RodzajFaktury") or "VAT"

    # For correction invoices: reference to the original invoice (DaneFaKorygowanej)
    # An invoice can correct multiple originals (up to 50 000), we only need the first KSeF ref.
    original_ksef_number = ""
    kor_ref_el = find(fa, "DaneFaKorygowanej")
    if kor_ref_el is not None:
        # Only populated when NrKSeF == "1" (original was in KSeF)
        nr_ksef_flag = (kor_ref_el.find(f"{{{ns}}}NrKSeF") or None)
        if nr_ksef_flag is not None and (nr_ksef_flag.text or "").strip() == "1":
            original_ksef_number = text(kor_ref_el, "NrKSeFFaKorygowanej")

    # Seller: Podmiot1 > DaneIdentyfikacyjne + Adres
    seller_node = find(root, "Podmiot1")
    seller_nip = ""
    seller_name = ""
    seller_country = ""
    seller_address_l1 = ""
    seller_address_l2 = ""
    if seller_node is not None:
        dane = find(seller_node, "DaneIdentyfikacyjne")
        if dane is not None:
            seller_nip = text(dane, "NIP")
            seller_name = text(dane, "PelnaNazwa") or text(dane, "Nazwa")
        adres = find(seller_node, "Adres")
        if adres is not None:
            seller_country = text(adres, "KodKraju")
            seller_address_l1 = text(adres, "AdresL1")
            seller_address_l2 = text(adres, "AdresL2")

    # Try to find matching supplier by NIP
    suggested_supplier_id = None
    suggested_supplier_name = None
    if seller_nip:
        supplier = Supplier.objects.filter(nip=seller_nip, company=company).first()
        if supplier:
            suggested_supplier_id = str(supplier.uuid)
            suggested_supplier_name = supplier.name

    # Pre-load product mappings for this seller in one query
    mappings = {}
    if seller_nip:
        for m in KSeFProductMapping.objects.filter(
            company=company, seller_nip=seller_nip
        ).select_related("product"):
            mappings[m.invoice_line_name.lower()] = m.product

    # Payment due date: Platnosci > TerminyPlatnosci > Termin (last / latest date wins)
    due_date_parsed = None
    platnosci_el = find(fa, "Platnosci")
    if platnosci_el is not None:
        terminy = platnosci_el.findall(f"{{{ns}}}TerminyPlatnosci")
        dates = []
        for t_el in terminy:
            termin_text = (t_el.find(f"{{{ns}}}Termin") or None)
            if termin_text is not None and termin_text.text:
                try:
                    from datetime import date as _date
                    dates.append(_date.fromisoformat(termin_text.text.strip()[:10]))
                except ValueError:
                    pass
        if dates:
            due_date_parsed = max(dates)  # latest term is the binding one

    # Line items: FaWiersz elements
    lines = []
    for line_idx, row in enumerate(fa.findall(f"{{{ns}}}FaWiersz")):
        def t(tag):
            el = row.find(f"{{{ns}}}{tag}")
            return (el.text or "").strip() if el is not None else ""

        name = t("P_7")
        unit = t("P_8A")
        try:
            quantity = float(t("P_8B") or 0)
        except ValueError:
            quantity = 0.0
        try:
            unit_net_price = float(t("P_9A") or 0)
        except ValueError:
            unit_net_price = 0.0
        vat_rate = t("P_12")
        try:
            line_net = float(t("P_11") or 0) or round(quantity * unit_net_price, 2)
        except ValueError:
            line_net = round(quantity * unit_net_price, 2)

        # Mapping table takes priority over name-based match
        suggested_product_id = None
        suggested_product_name = None
        if name:
            product = mappings.get(name.lower())
            if product is None:
                product = Product.objects.filter(name__iexact=name, company=company).first()
            if product:
                suggested_product_id = str(product.id)
                suggested_product_name = product.name

        lines.append({
            "position": line_idx,
            "name": name,
            "unit": unit,
            "quantity": quantity,
            "unit_net_price": unit_net_price,
            "vat_rate": vat_rate,
            "line_net": line_net,
            "suggested_product_id": suggested_product_id,
            "suggested_product_name": suggested_product_name,
            "existing_pz_documents": [],
        })

    return {
        "invoice_number": invoice_number,
        "issue_date": issue_date,
        "invoice_type": invoice_type,
        "original_ksef_number": original_ksef_number,
        "seller_nip": seller_nip,
        "seller_name": seller_name,
        "seller_country": seller_country,
        "seller_address_l1": seller_address_l1,
        "seller_address_l2": seller_address_l2,
        "due_date": due_date_parsed,
        "suggested_supplier_id": suggested_supplier_id,
        "suggested_supplier_name": suggested_supplier_name,
        "lines": lines,
        "pz_documents": [],  # populated by caller once db_invoice is known
    }


def _html_escape(text: str) -> str:
    return (text or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _render_invoice_html_from_xml(xml_str: str, ksef_reference_number: str = "") -> str:
    """Parse FA-3 XML and render a KSeF-style HTML invoice preview."""
    import xml.etree.ElementTree as ET
    from decimal import Decimal

    ns = FA3_NS
    root = ET.fromstring(xml_str.encode("utf-8"))

    def find(node, tag):
        return node.find(f"{{{ns}}}{tag}")

    def text(node, tag, default=""):
        el = find(node, tag)
        return (el.text or "").strip() if el is not None else default

    fa = find(root, "Fa")
    podmiot1 = find(root, "Podmiot1")
    podmiot2 = find(root, "Podmiot2")

    invoice_number = text(fa, "P_2") if fa is not None else ""
    issue_date = text(fa, "P_1") if fa is not None else ""
    currency = text(fa, "KodWaluty") if fa is not None else "PLN"
    invoice_type = text(fa, "RodzajFaktury") if fa is not None else "VAT"
    gross_total_str = text(fa, "P_15") if fa is not None else "0.00"

    seller_nip = seller_name = seller_addr = ""
    if podmiot1:
        dane1 = find(podmiot1, "DaneIdentyfikacyjne")
        adres1 = find(podmiot1, "Adres")
        seller_nip = text(dane1, "NIP") if dane1 else ""
        seller_name = text(dane1, "PelnaNazwa") if dane1 else ""
        seller_addr = text(adres1, "AdresL1") if adres1 else ""
        addr_l2 = text(adres1, "AdresL2") if adres1 else ""
        if addr_l2:
            seller_addr = f"{seller_addr}, {addr_l2}"

    buyer_nip = buyer_name = buyer_addr = ""
    if podmiot2:
        dane2 = find(podmiot2, "DaneIdentyfikacyjne")
        adres2 = find(podmiot2, "Adres")
        buyer_nip = text(dane2, "NIP") if dane2 else ""
        buyer_name = text(dane2, "PelnaNazwa") if dane2 else ""
        buyer_addr = text(adres2, "AdresL1") if adres2 else ""

    due_date = ""
    if fa is not None:
        platnosci = find(fa, "Platnosci")
        if platnosci:
            terminy = find(platnosci, "TerminyPlatnosci")
            if terminy:
                due_date = text(terminy, "Termin")

    # Line items
    lines = []
    if fa is not None:
        for wiersz in fa.findall(f"{{{ns}}}FaWiersz"):
            lines.append({
                "nr": text(wiersz, "NrWierszaFa"),
                "name": text(wiersz, "P_7"),
                "unit": text(wiersz, "P_8A"),
                "qty": text(wiersz, "P_8B"),
                "unit_net": text(wiersz, "P_9A"),
                "line_net": text(wiersz, "P_11"),
                "vat_rate": text(wiersz, "P_12"),
            })

    # VAT summary rows from P_13_X / P_14_X
    vat_rows = []
    RATE_LABELS = {1: "23%", 2: "8%", 3: "5%", 4: "0%", 5: "zw", 6: "np"}
    if fa is not None:
        for idx, label in RATE_LABELS.items():
            net_el = fa.find(f"{{{ns}}}P_13_{idx}")
            vat_el = fa.find(f"{{{ns}}}P_14_{idx}")
            if net_el is not None and vat_el is not None:
                net_v = (net_el.text or "0").strip()
                vat_v = (vat_el.text or "0").strip()
                try:
                    gross_v = f"{Decimal(net_v) + Decimal(vat_v):.2f}"
                except Exception:
                    gross_v = "?"
                vat_rows.append({"rate": label, "net": net_v, "vat": vat_v, "gross": gross_v})

    lines_html = ""
    for ln in lines:
        lines_html += f"""
        <tr>
          <td>{_html_escape(ln['nr'])}</td>
          <td>{_html_escape(ln['name'])}</td>
          <td class="num">{_html_escape(ln['unit'])}</td>
          <td class="num">{_html_escape(ln['qty'])}</td>
          <td class="num">{_html_escape(ln['unit_net'])}</td>
          <td class="num">{_html_escape(ln['line_net'])}</td>
          <td class="num">{_html_escape(ln['vat_rate'])}%</td>
        </tr>"""

    vat_rows_html = ""
    for vr in vat_rows:
        vat_rows_html += f"""
        <tr>
          <td>{_html_escape(vr['rate'])}</td>
          <td class="num">{_html_escape(vr['net'])}</td>
          <td class="num">{_html_escape(vr['vat'])}</td>
          <td class="num">{_html_escape(vr['gross'])}</td>
        </tr>"""

    due_row = f"<p><strong>Termin płatności:</strong> {_html_escape(due_date)}</p>" if due_date else ""
    ksef_row = f"<p class='ksef-num'>Numer KSeF: {_html_escape(ksef_reference_number)}</p>" if ksef_reference_number else ""

    return f"""<!DOCTYPE html>
<html lang="pl">
<head>
<meta charset="UTF-8">
<title>Faktura {_html_escape(invoice_number)}</title>
<style>
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{ font-family: Arial, sans-serif; font-size: 12px; color: #1a1a1a; padding: 32px; max-width: 900px; margin: 0 auto; }}
  .header {{ background: #c0392b; color: white; padding: 12px 20px; border-radius: 4px; margin-bottom: 24px; display: flex; justify-content: space-between; align-items: center; }}
  .header h1 {{ font-size: 16px; font-weight: bold; letter-spacing: 1px; }}
  .header .inv-num {{ font-size: 13px; opacity: 0.9; }}
  .parties {{ display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-bottom: 24px; }}
  .party {{ border: 1px solid #ddd; border-radius: 4px; padding: 14px; }}
  .party h2 {{ font-size: 11px; text-transform: uppercase; color: #888; margin-bottom: 8px; letter-spacing: 0.5px; }}
  .party .name {{ font-size: 13px; font-weight: bold; margin-bottom: 4px; }}
  .party .nip {{ color: #555; margin-bottom: 2px; }}
  .meta {{ display: flex; gap: 32px; margin-bottom: 24px; padding: 12px; background: #f9f9f9; border-radius: 4px; }}
  .meta div {{ display: flex; flex-direction: column; gap: 2px; }}
  .meta span.label {{ font-size: 10px; text-transform: uppercase; color: #888; }}
  .meta span.val {{ font-size: 12px; font-weight: bold; }}
  table {{ width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 11px; }}
  th {{ background: #f0f0f0; text-align: left; padding: 7px 8px; border-bottom: 2px solid #ddd; font-size: 10px; text-transform: uppercase; color: #555; }}
  td {{ padding: 6px 8px; border-bottom: 1px solid #eee; vertical-align: top; }}
  tr:last-child td {{ border-bottom: none; }}
  .num {{ text-align: right; }}
  .total-row {{ background: #fef3f3; font-weight: bold; font-size: 14px; }}
  .ksef-num {{ color: #aaa; font-size: 10px; margin-top: 24px; }}
  .print-btn {{
    position: fixed; top: 16px; right: 16px;
    background: #c0392b; color: white; border: none; border-radius: 6px;
    padding: 8px 18px; font-size: 13px; font-weight: bold; cursor: pointer;
    box-shadow: 0 2px 8px rgba(0,0,0,0.2); z-index: 999;
  }}
  .print-btn:hover {{ background: #a93226; }}
  @media print {{
    body {{ padding: 16px; }}
    .header {{ -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
    .total-row {{ -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
    .print-btn {{ display: none; }}
  }}
</style>
</head>
<body>

<button class="print-btn" onclick="window.print()">Drukuj / PDF</button>

<div class="header">
  <h1>Krajowy System e-Faktur</h1>
  <span class="inv-num">Faktura {_html_escape(invoice_type)} &mdash; {_html_escape(invoice_number)}</span>
</div>

<div class="parties">
  <div class="party">
    <h2>Sprzedawca</h2>
    <div class="name">{_html_escape(seller_name)}</div>
    <div class="nip">NIP: {_html_escape(seller_nip)}</div>
    <div>{_html_escape(seller_addr)}</div>
  </div>
  <div class="party">
    <h2>Nabywca</h2>
    <div class="name">{_html_escape(buyer_name)}</div>
    <div class="nip">NIP: {_html_escape(buyer_nip)}</div>
    <div>{_html_escape(buyer_addr)}</div>
  </div>
</div>

<div class="meta">
  <div><span class="label">Data wystawienia</span><span class="val">{_html_escape(issue_date)}</span></div>
  <div><span class="label">Waluta</span><span class="val">{_html_escape(currency)}</span></div>
  {"<div><span class='label'>Termin płatności</span><span class='val'>" + _html_escape(due_date) + "</span></div>" if due_date else ""}
</div>

<table>
  <thead>
    <tr>
      <th>Lp.</th><th>Nazwa towaru/usługi</th><th class="num">J.m.</th>
      <th class="num">Ilość</th><th class="num">Cena netto</th>
      <th class="num">Wartość netto</th><th class="num">VAT</th>
    </tr>
  </thead>
  <tbody>{lines_html}</tbody>
</table>

<table style="width:50%; margin-left: auto;">
  <thead>
    <tr><th>Stawka VAT</th><th class="num">Netto</th><th class="num">VAT</th><th class="num">Brutto</th></tr>
  </thead>
  <tbody>{vat_rows_html}
    <tr class="total-row">
      <td colspan="3" style="text-align:right; padding-right: 12px;">Do zapłaty ({_html_escape(currency)})</td>
      <td class="num">{_html_escape(gross_total_str)}</td>
    </tr>
  </tbody>
</table>

{ksef_row}

</body>
</html>"""


def _render_invoice_html_from_db(db_invoice: "ReceivedKSeFInvoice") -> str:
    """Fallback HTML render using DB fields + cached line items (no XML required)."""
    from decimal import Decimal

    lines = list(db_invoice.lines.order_by("position"))

    lines_html = ""
    for i, ln in enumerate(lines, 1):
        lines_html += f"""
        <tr>
          <td>{ln.position or i}</td>
          <td>{_html_escape(ln.name or '')}</td>
          <td class="num">{_html_escape(ln.unit or 'szt.')}</td>
          <td class="num">{_html_escape(str(ln.quantity or ''))}</td>
          <td class="num">{_html_escape(str(ln.unit_net_price or ''))}</td>
          <td class="num">{_html_escape(str(ln.line_net or ''))}</td>
          <td class="num">{_html_escape(str(ln.vat_rate or '23'))}%</td>
        </tr>"""

    gross = db_invoice.gross_amount or (
        (db_invoice.net_amount or 0) + (db_invoice.vat_amount or 0)
    )
    due_date = db_invoice.due_date.isoformat() if db_invoice.due_date else ""
    ksef_num = db_invoice.ksef_number or ""

    due_html = f"<div><span class='label'>Termin płatności</span><span class='val'>{_html_escape(due_date)}</span></div>" if due_date else ""
    ksef_row = f"<p class='ksef-num'>Numer KSeF: {_html_escape(ksef_num)}</p>" if ksef_num else ""

    return f"""<!DOCTYPE html>
<html lang="pl">
<head>
<meta charset="UTF-8">
<title>Faktura {_html_escape(db_invoice.invoice_number or '')}</title>
<style>
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{ font-family: Arial, sans-serif; font-size: 12px; color: #1a1a1a; padding: 32px; max-width: 900px; margin: 0 auto; }}
  .header {{ background: #c0392b; color: white; padding: 12px 20px; border-radius: 4px; margin-bottom: 24px; display: flex; justify-content: space-between; align-items: center; }}
  .header h1 {{ font-size: 16px; font-weight: bold; letter-spacing: 1px; }}
  .header .inv-num {{ font-size: 13px; opacity: 0.9; }}
  .parties {{ display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-bottom: 24px; }}
  .party {{ border: 1px solid #ddd; border-radius: 4px; padding: 14px; }}
  .party h2 {{ font-size: 11px; text-transform: uppercase; color: #888; margin-bottom: 8px; letter-spacing: 0.5px; }}
  .party .name {{ font-size: 13px; font-weight: bold; margin-bottom: 4px; }}
  .party .nip {{ color: #555; margin-bottom: 2px; }}
  .meta {{ display: flex; gap: 32px; margin-bottom: 24px; padding: 12px; background: #f9f9f9; border-radius: 4px; }}
  .meta div {{ display: flex; flex-direction: column; gap: 2px; }}
  .meta span.label {{ font-size: 10px; text-transform: uppercase; color: #888; }}
  .meta span.val {{ font-size: 12px; font-weight: bold; }}
  table {{ width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 11px; }}
  th {{ background: #f0f0f0; text-align: left; padding: 7px 8px; border-bottom: 2px solid #ddd; font-size: 10px; text-transform: uppercase; color: #555; }}
  td {{ padding: 6px 8px; border-bottom: 1px solid #eee; vertical-align: top; }}
  tr:last-child td {{ border-bottom: none; }}
  .num {{ text-align: right; }}
  .total-row {{ background: #fef3f3; font-weight: bold; font-size: 14px; }}
  .ksef-num {{ color: #aaa; font-size: 10px; margin-top: 24px; }}
  .print-btn {{
    position: fixed; top: 16px; right: 16px;
    background: #c0392b; color: white; border: none; border-radius: 6px;
    padding: 8px 18px; font-size: 13px; font-weight: bold; cursor: pointer;
    box-shadow: 0 2px 8px rgba(0,0,0,0.2); z-index: 999;
  }}
  .print-btn:hover {{ background: #a93226; }}
  @media print {{
    body {{ padding: 16px; }}
    .header {{ -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
    .total-row {{ -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
    .print-btn {{ display: none; }}
  }}
</style>
</head>
<body>

<button class="print-btn" onclick="window.print()">Drukuj / PDF</button>

<div class="header">
  <h1>Krajowy System e-Faktur</h1>
  <span class="inv-num">Faktura {_html_escape(db_invoice.invoice_type or 'VAT')} &mdash; {_html_escape(db_invoice.invoice_number or '')}</span>
</div>

<div class="parties">
  <div class="party">
    <h2>Sprzedawca</h2>
    <div class="name">{_html_escape(db_invoice.seller_name or '')}</div>
    <div class="nip">NIP: {_html_escape(db_invoice.seller_nip or '')}</div>
    <div>{_html_escape(db_invoice.seller_address_l1 or '')}</div>
  </div>
  <div class="party">
    <h2>Nabywca</h2>
    <div class="name">{_html_escape(db_invoice.buyer_name or '')}</div>
    <div class="nip">NIP: {_html_escape(db_invoice.buyer_nip or '')}</div>
    <div></div>
  </div>
</div>

<div class="meta">
  <div><span class="label">Data wystawienia</span><span class="val">{_html_escape(str(db_invoice.issue_date or ''))}</span></div>
  <div><span class="label">Waluta</span><span class="val">{_html_escape(db_invoice.currency or 'PLN')}</span></div>
  {due_html}
</div>

<table>
  <thead>
    <tr>
      <th>Lp.</th><th>Nazwa towaru/usługi</th><th class="num">J.m.</th>
      <th class="num">Ilość</th><th class="num">Cena netto</th>
      <th class="num">Wartość netto</th><th class="num">VAT</th>
    </tr>
  </thead>
  <tbody>{lines_html}</tbody>
</table>

<table style="width:50%; margin-left: auto;">
  <thead>
    <tr><th colspan="3">Podsumowanie</th><th class="num">Kwota</th></tr>
  </thead>
  <tbody>
    <tr><td colspan="3">Wartość netto</td><td class="num">{_html_escape(str(db_invoice.net_amount or ''))}</td></tr>
    <tr><td colspan="3">VAT</td><td class="num">{_html_escape(str(db_invoice.vat_amount or ''))}</td></tr>
    <tr class="total-row">
      <td colspan="3" style="text-align:right; padding-right: 12px;">Do zapłaty ({_html_escape(db_invoice.currency or 'PLN')})</td>
      <td class="num">{_html_escape(str(gross))}</td>
    </tr>
  </tbody>
</table>

{ksef_row}

</body>
</html>"""


class KSeFProductMappingView(KSeFModuleMixin, APIView):
    """
    POST /api/ksef/product-mappings/
    Save product mappings for a seller so future imports auto-fill them.
    Body: { seller_nip: str, mappings: [{invoice_line_name: str, product_id: str}] }
    Idempotent — upserts on (company, seller_nip, invoice_line_name).
    """

    required_permission = 'can_access_ksef_inbox'

    def post(self, request):
        company = request.user.current_company
        if not company:
            return Response({"detail": "No active company."}, status=status.HTTP_400_BAD_REQUEST)

        seller_nip = (request.data.get("seller_nip") or "").strip()[:20]
        mappings = request.data.get("mappings") or []

        if not seller_nip:
            return Response({"detail": "seller_nip required."}, status=status.HTTP_400_BAD_REQUEST)
        if not isinstance(mappings, list):
            return Response({"detail": "mappings must be a list."}, status=status.HTTP_400_BAD_REQUEST)

        saved = 0
        for item in mappings:
            name = (item.get("invoice_line_name") or "").strip()
            product_id = (item.get("product_id") or "").strip()
            if not name or not product_id:
                continue
            try:
                product = Product.objects.get(id=product_id, company=company)
            except (Product.DoesNotExist, Exception):
                continue
            KSeFProductMapping.objects.update_or_create(
                company=company,
                seller_nip=seller_nip,
                invoice_line_name=name,
                defaults={"product": product},
            )
            saved += 1

        return Response({"saved": saved})


class InvoiceOpexTagView(KSeFModuleMixin, APIView):
    """
    GET  /api/ksef/inbox/<ksef_reference_number>/opex/
         Returns invoice-level opex_category + per-line opex categories.
         { opex_category, line_categories: { "0": "fuel"|null, ... } }

    PATCH /api/ksef/inbox/<ksef_reference_number>/opex/
         Body: {
           opex_category?: "fuel"|...|null,   # invoice-level
           line_categories?: { "0": "fuel", "1": null }  # per-line
         }
         No cost_allocation module required — available to all companies.
    """

    required_permission = 'can_access_ksef_inbox'

    def _get_invoice(self, company, ksef_reference_number):
        try:
            return ReceivedKSeFInvoice.objects.get(
                company=company, ksef_number=ksef_reference_number
            )
        except ReceivedKSeFInvoice.DoesNotExist:
            return None

    def get(self, request, ksef_reference_number: str):
        company = request.user.current_company
        invoice = self._get_invoice(company, ksef_reference_number)
        if not invoice:
            return Response({"detail": "Invoice not found."}, status=status.HTTP_404_NOT_FOUND)

        from apps.cost_allocation.models import InvoiceLineAnnotation
        line_anns = InvoiceLineAnnotation.objects.filter(
            line__invoice=invoice,
        ).select_related("line")
        line_categories = {
            str(ann.line.position): ann.opex_category
            for ann in line_anns
            if ann.opex_category is not None
        }
        return Response({
            "ksef_number": invoice.ksef_number,
            "opex_category": invoice.opex_category,
            "line_categories": line_categories,
        })

    def patch(self, request, ksef_reference_number: str):
        from django.utils import timezone as _tz

        company = request.user.current_company
        if not company:
            return Response({"detail": "No active company."}, status=status.HTTP_400_BAD_REQUEST)

        invoice = self._get_invoice(company, ksef_reference_number)
        if not invoice:
            return Response({"detail": "Invoice not found."}, status=status.HTTP_404_NOT_FOUND)

        from apps.cash_flow.models import CompanyOpexCategory
        valid_categories = {c[0] for c in OPEX_CATEGORY_CHOICES} | set(
            CompanyOpexCategory.objects.filter(company=company)
            .exclude(slug='')
            .values_list('slug', flat=True)
        )

        # --- Invoice-level opex_category ---
        if "opex_category" in request.data:
            category = request.data.get("opex_category")
            if category is None:
                invoice.opex_category = None
                invoice.opex_tagged_at = None
            elif category in valid_categories:
                invoice.opex_category = category
                invoice.opex_tagged_at = _tz.now()
            else:
                return Response(
                    {"opex_category": f"Must be one of: {', '.join(sorted(valid_categories))} or null."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            invoice.save(update_fields=["opex_category", "opex_tagged_at"])

        from apps.common.vat import VAT_DEDUCTION_FULL, VAT_DEDUCTION_HALF, VAT_DEDUCTION_NONE
        vat_fields = []
        if "vat_deduction" in request.data:
            deduction = request.data.get("vat_deduction")
            if deduction not in (VAT_DEDUCTION_FULL, VAT_DEDUCTION_HALF, VAT_DEDUCTION_NONE):
                return Response(
                    {"vat_deduction": "Must be one of: full, half, none."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            invoice.vat_deduction = deduction
            vat_fields.append("vat_deduction")
        if "is_private" in request.data:
            invoice.is_private = bool(request.data.get("is_private"))
            vat_fields.append("is_private")
        if vat_fields:
            invoice.save(update_fields=vat_fields)

        # --- Per-line opex categories ---
        line_categories = request.data.get("line_categories")
        if line_categories and isinstance(line_categories, dict):
            from apps.cost_allocation.models import InvoiceLineAnnotation
            lines_by_position = {
                line.position: line
                for line in invoice.lines.all()
            }
            for pos_str, cat_value in line_categories.items():
                try:
                    pos = int(pos_str)
                except (ValueError, TypeError):
                    continue
                line = lines_by_position.get(pos)
                if not line:
                    continue
                if cat_value is None:
                    InvoiceLineAnnotation.objects.filter(line=line).update(opex_category=None)
                elif cat_value in valid_categories:
                    InvoiceLineAnnotation.objects.update_or_create(
                        line=line,
                        defaults={"opex_category": cat_value},
                    )

        return Response({
            "ksef_number": invoice.ksef_number,
            "opex_category": invoice.opex_category,
            "vat_deduction": invoice.vat_deduction,
            "is_private": invoice.is_private,
        })


# ---------------------------------------------------------------------------
# Mark invoice as paid / unpaid
# ---------------------------------------------------------------------------

class MarkInvoicePaidView(KSeFModuleMixin, APIView):
    """
    PATCH /api/ksef/inbox/<ksef_reference_number>/mark-paid/
    Body: { is_paid: bool, due_date?: "YYYY-MM-DD" }
    Marks the invoice as paid/unpaid and optionally sets/clears the due date.
    """

    required_permission = 'can_access_ksef_inbox'

    def patch(self, request, ksef_reference_number):
        company = request.user.current_company
        if not company:
            return Response({"detail": "No active company."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            inv = ReceivedKSeFInvoice.objects.get(company=company, ksef_number=ksef_reference_number)
        except ReceivedKSeFInvoice.DoesNotExist:
            return Response({"detail": "Nie znaleziono faktury."}, status=status.HTTP_404_NOT_FOUND)

        is_paid = request.data.get("is_paid")
        update_fields = []

        if is_paid is not None:
            inv.is_paid = bool(is_paid)
            inv.paid_at = timezone.now() if inv.is_paid else None
            update_fields += ["is_paid", "paid_at"]

        if "due_date" in request.data:
            raw_due = request.data["due_date"]
            if raw_due:
                from datetime import date as _date
                try:
                    inv.due_date = _date.fromisoformat(raw_due[:10])
                except ValueError:
                    return Response({"detail": "Nieprawidłowy format daty (YYYY-MM-DD)."}, status=status.HTTP_400_BAD_REQUEST)
            else:
                inv.due_date = None
            update_fields.append("due_date")

        if update_fields:
            inv.save(update_fields=update_fields)

        return Response({
            "isPaid": inv.is_paid,
            "paidAt": inv.paid_at.isoformat() if inv.paid_at else None,
            "dueDate": inv.due_date.isoformat() if inv.due_date else None,
        })


# KOR match helper — finds the original PZ for a correction invoice
# ---------------------------------------------------------------------------

class KorMatchView(KSeFModuleMixin, APIView):
    """
    GET /api/ksef/inbox/<ksef_reference_number>/kor-match/

    For a KOR invoice, returns the linked original ReceivedKSeFInvoice and any
    active PZ documents attached to it — ready to pre-fill a PZ-KOR flow.

    Response shape:
    {
        "original_ksef_number": "...",
        "original_invoice": { ksefNumber, invoiceNumber, issueDate, seller },
        "pz_documents": [{ id, documentNumber, status, items: [...] }],
        "matched": true|false   // false when original not found or has no PZ
    }
    """

    required_permission = 'can_access_ksef_inbox'

    def get(self, request, ksef_reference_number: str):
        from apps.delivery.serializers import DeliveryDocumentSerializer

        company = request.user.current_company
        if not company:
            return Response({"detail": "No active company."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            kor_invoice = ReceivedKSeFInvoice.objects.get(
                company=company, ksef_number=ksef_reference_number
            )
        except ReceivedKSeFInvoice.DoesNotExist:
            return Response({"detail": "Invoice not found."}, status=status.HTTP_404_NOT_FOUND)

        if not kor_invoice.original_ksef_number:
            return Response(
                {"detail": "This invoice has no original KSeF reference. Download and parse XML first."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        from apps.delivery.models import DeliveryDocumentKSeFLink
        original = ReceivedKSeFInvoice.objects.filter(
            company=company, ksef_number=kor_invoice.original_ksef_number
        ).prefetch_related(
            # M:M path (new)
            Prefetch(
                "pz_ksef_links",
                queryset=DeliveryDocumentKSeFLink.objects.select_related(
                    "delivery_document"
                ).prefetch_related("delivery_document__items__product"),
            ),
            # Legacy FK path (old)
            "pz_documents__items__product",
        ).first()

        if not original:
            return Response({
                "original_ksef_number": kor_invoice.original_ksef_number,
                "original_invoice": None,
                "pz_documents": [],
                "matched": False,
            })

        # Merge M:M + legacy FK, filter active only
        all_pz_docs = _get_pz_docs_for_invoice(original)
        active_pzs = [d for d in all_pz_docs if d.status not in ("cancelled",)]

        pz_list = []
        for pz in active_pzs:
            items = []
            for item in pz.items.select_related("product").all():
                items.append({
                    "id": str(item.uuid),
                    "productId": str(item.product_id) if item.product_id else None,
                    "productName": item.product.name if item.product else item.product_name or "",
                    "quantity": float(item.quantity_actual or item.quantity_ordered or 0),
                    "unitCost": float(item.unit_cost or 0),
                    "unit": item.unit or "",
                })
            pz_list.append({
                "id": str(pz.uuid),
                "documentNumber": pz.document_number,
                "status": pz.status,
                "issueDate": pz.issue_date.isoformat() if pz.issue_date else None,
                "items": items,
            })

        return Response({
            "original_ksef_number": kor_invoice.original_ksef_number,
            "original_invoice": {
                "ksefNumber": original.ksef_number,
                "invoiceNumber": original.invoice_number,
                "issueDate": original.issue_date.isoformat() if original.issue_date else None,
                "seller": {"nip": original.seller_nip, "name": original.seller_name},
            },
            "pz_documents": pz_list,
            "matched": len(pz_list) > 0,
        })


# ---------------------------------------------------------------------------
# Paper invoice scanner (OCR)
# ---------------------------------------------------------------------------

def _azure_client():
    from azure.ai.documentintelligence import DocumentIntelligenceClient  # noqa: PLC0415
    from azure.core.credentials import AzureKeyCredential  # noqa: PLC0415
    endpoint = os.environ.get("AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT", "")
    key = os.environ.get("AZURE_DOCUMENT_INTELLIGENCE_KEY", "")
    if not endpoint or not key:
        raise RuntimeError("Azure Document Intelligence credentials not configured.")
    return DocumentIntelligenceClient(endpoint, AzureKeyCredential(key))


def _field_str(field) -> str:
    if field is None:
        return ""
    return (field.value_string or field.content or "").strip()


def _field_num(field):
    if field is None:
        return None
    v = field.value_number
    if v is None and field.content:
        try:
            return float(field.content.replace(",", ".").replace(" ", ""))
        except ValueError:
            return None
    return v


def _field_date(field) -> str:
    if field is None:
        return ""
    if field.value_date:
        return field.value_date.isoformat()
    return (field.content or "").strip()


# TODO: File storage disabled — re-enable when Azure Blob Storage (or S3) is configured.
# At that point replace local disk save with a blob upload and store the blob URL/key.
# def _save_scan_file(image_file) -> str:
#     """Save an uploaded scan to MEDIA_ROOT/purchase_documents/YYYY/MM/ and return the relative path."""
#     import os
#     import re
#     import uuid as _uuid
#     from datetime import date
#     from django.conf import settings
#
#     today = date.today()
#     rel_dir = os.path.join("purchase_documents", str(today.year), f"{today.month:02d}")
#     abs_dir = os.path.join(settings.MEDIA_ROOT, rel_dir)
#     os.makedirs(abs_dir, exist_ok=True)
#
#     original = getattr(image_file, "name", "scan") or "scan"
#     name_part, _, ext = original.rpartition(".")
#     safe_name = re.sub(r"[^\w\-]", "_", name_part or "scan")[:40]
#     filename = f"{_uuid.uuid4().hex[:8]}_{safe_name}.{ext}" if ext else f"{_uuid.uuid4().hex[:8]}_{safe_name}"
#     abs_path = os.path.join(abs_dir, filename)
#
#     image_file.seek(0)
#     with open(abs_path, "wb") as fh:
#         for chunk in image_file.chunks():
#             fh.write(chunk)
#
#     return os.path.join(rel_dir, filename).replace("\\", "/")


def _ocr_image(image_file) -> str:
    """Extract raw text using Azure prebuilt-layout (used as fallback for regex parsing)."""
    try:
        client = _azure_client()
        content = image_file.read()
        content_type = getattr(image_file, "content_type", "image/jpeg")
        poller = client.begin_analyze_document("prebuilt-layout", body=content, content_type=content_type)
        result = poller.result()
        text = result.content or ""
        logging.info("Azure layout OCR: %d chars", len(text))
        return text
    except Exception as exc:  # noqa: BLE001
        logging.warning("Azure OCR failed: %s", exc, exc_info=True)
        return ""


def _analyze_invoice(image_file) -> dict | None:
    """Use Azure prebuilt-invoice model — trained on millions of invoices/receipts.

    Returns structured fields directly: vendor, date, total, lines[].
    Falls back to None on failure so caller can use regex on raw text.
    """
    try:
        client = _azure_client()
        content = image_file.read()
        content_type = getattr(image_file, "content_type", "image/jpeg")
        poller = client.begin_analyze_document("prebuilt-invoice", body=content, content_type=content_type)
        result = poller.result()

        if not result.documents:
            logging.info("Azure invoice model: no documents found")
            return None

        doc = result.documents[0]
        f = doc.fields or {}

        # --- header fields ---
        # Clean seller name: collapse newlines and extra spaces
        seller_name = re.sub(r"\s+", " ", _field_str(f.get("VendorName"))).strip()
        # Clean NIP: strip prefix "NIP:", spaces, dashes — keep only digits, max 10
        raw_nip = re.sub(r"[^0-9]", "", _field_str(f.get("VendorTaxId")))
        seller_nip = raw_nip[:10]
        invoice_number = _field_str(f.get("InvoiceId"))

        # Azure sometimes strips the document-type prefix (e.g. "2163//SUW" instead of "WZ 2163//SUW").
        # If the raw text contains the Azure number preceded by a known Polish doc prefix, restore it.
        raw_content = result.content or ""
        if invoice_number and raw_content:
            _PREFIX_RE = re.compile(
                r"\b(WZ|FV|FA|FP|FS|NN|NNFV|NNZO|NNWZ|KOR|PAR|RK|ZAM|PZ|MM|RW|PW)\s*"
                + re.escape(invoice_number),
                re.IGNORECASE,
            )
            pm = _PREFIX_RE.search(raw_content)
            if pm:
                invoice_number = pm.group(0).strip()

        issue_date = _field_date(f.get("InvoiceDate")) or _field_date(f.get("ServiceDate")) or _field_date(f.get("ServiceStartDate"))
        # Fallback: parse date from raw OCR text if Azure model missed it
        if not issue_date and raw_content:
            _dm = re.search(r"\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b", raw_content)
            if _dm:
                issue_date = f"{_dm.group(1)}-{_dm.group(2)}-{_dm.group(3)}"
            else:
                _dm = re.search(r"\b(\d{2})[.](\d{2})[.](20\d{2})\b", raw_content)
                if _dm:
                    issue_date = f"{_dm.group(3)}-{_dm.group(2)}-{_dm.group(1)}"
        total_num = _field_num(f.get("InvoiceTotal")) or _field_num(f.get("AmountDue"))
        total_gross = f"{total_num:.2f}" if total_num else ""
        raw_buyer = re.sub(r"[^0-9]", "", _field_str(f.get("CustomerTaxId")))
        buyer_nip = raw_buyer[:10]
        subtotal_num = _field_num(f.get("SubTotal"))
        tax_num = _field_num(f.get("TotalTax"))
        total_net = f"{subtotal_num:.2f}" if subtotal_num else ""
        total_vat = f"{tax_num:.2f}" if tax_num else ""

        # --- line items ---
        lines = []
        items_field = f.get("Items")
        if items_field and items_field.value_array:
            for item in items_field.value_array:
                obj = item.value_object or {}
                # Clean name: collapse newlines and extra spaces
                name = re.sub(r"\s+", " ", _field_str(obj.get("Description"))).strip()
                qty_num = _field_num(obj.get("Quantity")) or 1.0
                # Prefer brutto unit price: Amount (line total brutto) / qty
                # UnitPrice from Azure is typically netto — not useful for PZ cost tracking
                amt = _field_num(obj.get("Amount"))
                if amt and qty_num:
                    price_num = round(amt / qty_num, 4)
                else:
                    price_num = _field_num(obj.get("UnitPrice"))
                unit = _field_str(obj.get("Unit")) or "szt"
                if name and price_num and price_num > 0:
                    lines.append({
                        "name": name,
                        "quantity": str(qty_num),
                        "unit": unit.lower(),
                        "unit_price": str(price_num),
                    })

        logging.info(
            "Azure invoice model: vendor=%r nip=%r inv=%r date=%r total=%r lines=%d",
            seller_name, seller_nip, invoice_number, issue_date, total_gross, len(lines),
        )
        return {
            "seller_name": seller_name,
            "seller_nip": seller_nip,
            "invoice_number": invoice_number,
            "issue_date": issue_date,
            "total_gross": total_gross,
            "total_net": total_net,
            "total_vat": total_vat,
            "buyer_nip": buyer_nip,
            "lines": lines,
        }
    except Exception as exc:  # noqa: BLE001
        logging.warning("Azure invoice model failed: %s", exc, exc_info=True)
        return None


def _normalize_pln(raw: str) -> str:
    cleaned = (raw or "").replace(" ", "").replace(",", ".")
    try:
        return f"{float(cleaned):.2f}"
    except ValueError:
        return ""


def _nip_digits(value: str | None) -> str:
    return re.sub(r"[^0-9]", "", value or "")[:10]


def _parse_buyer_nip(text: str) -> str:
    """NIP of the buyer printed on the document (NIP NABYWCY / Nabywca block)."""
    m = re.search(
        r"NIP\s+NABYWCY\s*:?\s*[\n\s]*(\d[\d\s\-]{7,11}\d)",
        text,
        re.IGNORECASE,
    )
    if m:
        return _nip_digits(m.group(1))
    m = re.search(
        r"Nabywca[\s\S]{0,240}?NIP\s*:?\s*(\d[\d\s\-]{7,11}\d)",
        text,
        re.IGNORECASE,
    )
    if m:
        return _nip_digits(m.group(1))
    return ""


def _parse_vat_totals(text: str) -> tuple[str, str]:
    """Return (total_net, total_vat) from PTU / VAT summary lines. Never invents a rate."""
    total_vat = ""
    total_net = ""

    # Format 1: "SUMA PTU=7,67" or "SUMA PTU: 7,67" (Biedronka, Lidl, etc.)
    m = re.search(r"SUMA\s+PTU\s*[=:\s]+([ \d]+[,.]\s?\d{2})", text, re.IGNORECASE)
    if m:
        total_vat = _normalize_pln(m.group(1))

    # Format 2: "Kwota VAT / Suma VAT / VAT razem: X"
    if not total_vat:
        m = re.search(
            r"(?:Kwota\s*VAT|Suma\s*VAT|VAT\s*razem)\s*[:\s]*([\d\s]+[,.]\s?\d{2})",
            text,
            re.IGNORECASE,
        )
        if m:
            total_vat = _normalize_pln(m.group(1))

    # Format 3: Biedronka inline: "PTU: C5%=7,67" or "PTU C5%=7,67"
    if not total_vat:
        ptu_inline_re = re.compile(
            r"PTU\s*[:\s]*[A-Z]\s*[\d,.]+\s*%\s*=\s*([\d\s]+[,.]\d{2})",
            re.IGNORECASE,
        )
        vat_sum = 0.0
        found = False
        for pm in ptu_inline_re.finditer(text):
            try:
                vat_sum += float(_normalize_pln(pm.group(1)).replace(",", "."))
                found = True
            except ValueError:
                pass
        if found:
            total_vat = f"{vat_sum:.2f}"

    # Format 4: "PTU A 23% netto vat brutto" table (Zabka, Carrefour)
    # Always scan for total_net from this table; only use the VAT sum when no
    # earlier format already found it (e.g. SUMA PTU line may appear alongside
    # the PTU breakdown table, giving us the correct net but redundant VAT).
    ptu_re = re.compile(
        r"PTU\s+[A-Z]\s+[\d,.]+\s*%\s+([\d\s]+[,.]\d{2})\s+([\d\s]+[,.]\d{2})\s+([\d\s]+[,.]\d{2})",
        re.IGNORECASE,
    )
    net_sum = vat_sum = 0.0
    found = False
    for pm in ptu_re.finditer(text):
        try:
            net_sum += float(pm.group(1).replace(" ", "").replace(",", "."))
            vat_sum += float(pm.group(2).replace(" ", "").replace(",", "."))
            found = True
        except ValueError:
            pass
    if found:
        if not total_net:
            total_net = f"{net_sum:.2f}"
        if not total_vat:
            total_vat = f"{vat_sum:.2f}"

    # Net amount
    if not total_net:
        m = re.search(
            r"(?:Razem\s*netto|Suma\s*netto|Netto\s*razem|Wartość\s*netto)\s*[:\s]*([\d\s]+[,.]\d{2})",
            text,
            re.IGNORECASE,
        )
        if m:
            total_net = _normalize_pln(m.group(1))

    return total_net, total_vat


def _enrich_scan_response(payload: dict, company, raw_text: str) -> dict:
    """Add buyer NIP match vs current company and fill net/VAT when OCR found them."""
    buyer = payload.get("buyer_nip") or _parse_buyer_nip(raw_text)
    payload["buyer_nip"] = buyer
    company_nip = _nip_digits(getattr(company, "nip", None) if company is not None else "")

    # Normalize seller name for known retail chains (receipt may show trade name, not legal name)
    seller_nip = _nip_digits(payload.get("seller_nip") or "")
    if seller_nip and seller_nip in _KNOWN_SUPPLIER_NAMES:
        payload["seller_name"] = _KNOWN_SUPPLIER_NAMES[seller_nip]
        payload["seller_name_normalized"] = True
    payload["buyer_nip_matches_company"] = bool(buyer and company_nip and buyer == company_nip)

    net = payload.get("total_net") or ""
    vat = payload.get("total_vat") or ""
    if not net or not vat:
        parsed_net, parsed_vat = _parse_vat_totals(raw_text)
        net = net or parsed_net
        vat = vat or parsed_vat
    gross = payload.get("total_gross") or ""
    if gross and vat and not net:
        try:
            net = f"{float(gross) - float(vat):.2f}"
        except ValueError:
            pass
    if gross and net and not vat:
        try:
            vat = f"{float(gross) - float(net):.2f}"
        except ValueError:
            pass
    payload["total_net"] = net
    payload["total_vat"] = vat
    payload.setdefault("raw_text", "")

    # Duplicate detection: check if a doc with same seller_nip + invoice_number exists
    if company is not None:
        from apps.purchase_documents.models import PurchaseDocument as _PD
        inv_num = (payload.get("invoice_number") or "").strip()
        seller_nip = (payload.get("seller_nip") or "").strip()
        if inv_num and seller_nip:
            existing = _PD.objects.filter(
                company=company,
                supplier_nip=seller_nip,
                document_number=inv_num,
            ).values("uuid", "document_number", "doc_type", "issue_date", "supplier_name").first()
            if existing:
                payload["possible_duplicate"] = {
                    "uuid": str(existing["uuid"]),
                    "document_number": existing["document_number"],
                    "doc_type": existing["doc_type"],
                    "issue_date": str(existing["issue_date"]) if existing["issue_date"] else None,
                    "supplier_name": existing["supplier_name"],
                }

    return payload


def _parse_invoice_fields(text: str) -> dict:
    """Best-effort extraction of Polish invoice/receipt header fields from OCR text.

    Handles both VAT invoices (faktury) and fiscal receipts (paragony).
    """
    # --- Seller NIP ---
    # "NIP NABYWCY" is the buyer NIP — skip it and take the seller NIP that appears first.
    seller_nip = ""
    seller_nip_match = re.search(
        r"NIP\s*:?\s*(?!NABYWCY)(\d[\d\s\-]{7,11}\d)",
        text,
        re.IGNORECASE,
    )
    if seller_nip_match:
        seller_nip = re.sub(r"[\s\-]", "", seller_nip_match.group(1))[:10]
    else:
        # Fallback: first bare 10-digit sequence
        nip_match = re.search(r"\b(\d{10})\b", text)
        if nip_match:
            seller_nip = nip_match.group(1)

    # --- Document number ---
    # Try patterns in order of specificity (most specific first):
    # 0. "Numer faktury uproszczonej:\n<number>" — Biedronka simplified VAT invoice (at bottom)
    # 1. "Nr faktury: XXX" or "Faktura VAT: XXX" — explicit label
    # 2. "nr: 2868F00781/0726" — Biedronka thermal (alphanumeric with slashes)
    # 3. Classic Polish: FV/2026/001, FA/2026/001, NNFV/01/00327/05/26
    # 4. Paragon/receipt: "nr:480130" — digits only
    invoice_number = ""

    # Priority 0: Biedronka "Numer faktury uproszczonej" — always wins over generic "nr:"
    m = re.search(r"Numer\s+faktury\s+uproszczonej\s*[:\n]\s*(\S+)", text, re.IGNORECASE)
    if m:
        invoice_number = m.group(1).strip()

    # Priority 1: "Faktura VAT: NNFV/01/..." — direct colon-number (BJANEX format)
    if not invoice_number:
        m = re.search(r"Faktura\s+VAT\s*:\s*([A-Z0-9][A-Z0-9/\-]{3,30})", text, re.IGNORECASE)
        if m:
            candidate = m.group(1).strip().rstrip("-/")
            if not re.match(r"^\d{10}$", candidate):
                invoice_number = candidate

    if not invoice_number:
        # Words that look like "nr X" but are NOT invoice numbers
        _FALSE_NR = re.compile(r"^(konta|zam|wz|nip|bdo|tel|fax|regon|krs|vat|pesel)$", re.IGNORECASE)
        patterns = [
            r"(?:Nr\s*faktury|Faktura\s*VAT\s*[:\s]*nr|Faktura\s*nr)\s*[:\s]+([A-Z0-9][A-Z0-9/\-]{3,30})",
            r"\bnr\s*[:\.]?\s*([A-Z]{2,}[A-Z0-9/\-]{3,30})\b",
            r"\b([A-Z]{1,4}[/\-]\d{4}[/\-][\d/\-]+)\b",
            r"\bnr\s*[:\.]?\s*(\d{4,8})\b",
        ]
        for pat in patterns:
            m = re.search(pat, text, re.IGNORECASE)
            if m:
                candidate = m.group(1).strip().rstrip("-/")
                if (not re.match(r"^\d{10}$", candidate)
                        and not re.match(r"^\d{4}-\d{2}-\d{2}$", candidate)
                        and not _FALSE_NR.match(candidate)):
                    invoice_number = candidate
                    break

    # Fallback: "Faktury VAT nr\n<number>" — number on next line (Gobarto format)
    if not invoice_number:
        m = re.search(r"Faktury\s+VAT\s+nr\s*\n\s*(\S+)", text, re.IGNORECASE)
        if m:
            invoice_number = m.group(1).strip()

    # --- Issue date ---
    # DD.MM.YYYY (invoices) — take priority
    date_match = re.search(r"\b(\d{2})[.](\d{2})[.](\d{4})\b", text)
    if date_match:
        issue_date = f"{date_match.group(3)}-{date_match.group(2)}-{date_match.group(1)}"
    else:
        # ISO YYYY-MM-DD (paragony show date like "2026-06-10 18:47")
        # Require year 20xx and valid month/day ranges to avoid barcode false-positives.
        iso_match = re.search(
            r"\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b", text
        )
        issue_date = f"{iso_match.group(1)}-{iso_match.group(2)}-{iso_match.group(3)}" if iso_match else ""

    # --- Total gross ---
    # Invoices: "Do zapłaty", "Razem brutto", "Łącznie"
    # Receipts: "SUMA PLN" — value may be on the same line or the next non-empty line
    total_match = re.search(
        r"(?:Do\s*zap[łl]aty|Razem\s*brutto|[ŁL][ąa]cznie|Suma\s*brutto|SUMA\s+PLN|Suma\s+PLN|Kwota\s+do\s+zap[łl]aty)"
        r"[\s\n]*[:\s]?\s*([\d\s]+[,.]\s?\d{2})",
        text,
        re.IGNORECASE | re.MULTILINE,
    )
    if total_match:
        raw = total_match.group(1).replace(" ", "").replace(",", ".")
        try:
            float(raw)
            total_gross = raw
        except ValueError:
            total_gross = ""
    else:
        total_gross = ""

    # Fallback: if SUMA PLN found but value missing (OCR failure),
    # sum up individual line totals — the last number on each product price line.
    # e.g. "2,144kg. x18,99  40,71C" → 40.71
    if not total_gross and re.search(r"SUMA\s+PLN", text, re.IGNORECASE):
        line_total_re = re.compile(
            r"\d+[,.]\d*\s*(?:kg|szt|l|g)?[.,]?\s*[xX]\s*[\d,.]+\s+([\d,.\s]+)[A-Za-z]?$",
            re.IGNORECASE,
        )
        running = 0.0
        for ln in text.splitlines():
            m = line_total_re.search(ln.strip())
            if m:
                try:
                    running += float(m.group(1).replace(" ", "").replace(",", "."))
                except ValueError:
                    pass
        if running > 0:
            total_gross = f"{running:.2f}"

    # --- Seller name ---
    # Priority: explicit "Sprzedawca: NAME" label (BJANEX and similar formats)
    seller_name = ""
    m = re.search(
        r"Sprzedawca\s*:\s*(.+?)(?:\s+ul\.|\s+NIP\b|\s+BDO\b|\s+tel\.?|\s+\d{2}-\d{3}|\n|$)",
        text,
        re.IGNORECASE,
    )
    if m:
        seller_name = m.group(1).strip()

    # Fallback: look for lines containing common Polish company legal-form keywords.
    if not seller_name:
        name_match = re.search(
            r"^(.{3,120}(?:Sp\.?\s*z\s*o\.?o\.?|\bS\.?\s*A\.?\b|S-ka\s+jawna|spółka\s+jawna|partnerska|komandytowa|\bLtd\.?\b|\bGmbH\b|S-ka).{0,60})$",
            text,
            re.MULTILINE,
        )
        if name_match:
            raw_name = name_match.group(1).strip()
            # Trim trailing address parts (ul., NIP, BDO, tel.)
            raw_name = re.sub(r"\s+(?:ul\.|NIP|BDO|tel\.?|biuro@).+$", "", raw_name, flags=re.IGNORECASE)
            seller_name = raw_name.strip()

    buyer_nip = _parse_buyer_nip(text)
    total_net, total_vat = _parse_vat_totals(text)

    return {
        "seller_name": seller_name,
        "seller_nip": seller_nip,
        "invoice_number": invoice_number,
        "issue_date": issue_date,
        "total_gross": total_gross,
        "total_net": total_net,
        "total_vat": total_vat,
        "buyer_nip": buyer_nip,
    }


def _parse_receipt_lines(text: str) -> list:
    """Extract product lines from a Polish fiscal receipt (paragon) OCR text.

    Handles:
      1. Name on own line, qty+price on next (As Bylak format):
            FILETY ŚLEDZIOWE ALA MATJAS KGC
                            2,144kg. x18,99  40,71C
      2. Name + qty+price on same line (Biedronka inline format):
            Ogórek grunt luz   C   2,690 x9,99  26,87C
      3. Discounts (OPUST) — effective price = after-discount amount / qty:
            Zestaw do kiszenia  C   2 x4,99  9,98C
            OPUST                          -3,00C
                                            6,98      ← actual paid
    Returns list of dicts: [{name, quantity, unit, unit_price}]
    """
    raw_lines = [ln.strip() for ln in text.splitlines()]

    # Core price segment: qty [unit] x unit_price  line_total[VAT_letter]
    # Multiply sign may be x, X, ×, «, ¥, * (OCR variants)
    price_seg = re.compile(
        r"([\d,]+)\s*(kg|szt|l|g|ml|op)?[.,]?\s*[xX×«¥\*]\s*([\d,]+)\s+([\d,.\s]+)[A-Za-z]?\s*$",
        re.IGNORECASE,
    )
    # After-discount amount line: may have noise prefix like ": " or "ee " or "j "
    # We just need a decimal number somewhere on the line, nothing else substantial
    amount_re = re.compile(r"^[^0-9]*([\d]+[,.][\d]{2})\s*[A-Za-z]?\s*$")
    # Opust/rabat line
    opust_re = re.compile(r"^OPUST|^RABAT", re.IGNORECASE)
    # Lines to skip entirely
    skip_re = re.compile(
        r"OPUST|RABAT|SUMA|PTU|SPRZEDA|RAZEM|KARTA|PARAGON|NIP|FISKALN|ROZLICZ"
        r"|Udzielono|Numer|BDO|EAO|Nr\s|transakcj|Promoc|Sp:|łącznie",
        re.IGNORECASE,
    )
    # VAT category suffix: trailing " C", " A", " KGC", " KG.C" etc.
    vat_suffix = re.compile(r"\s+[A-Z]{0,2}\.?([A-Z])\s*$")
    # Polish fiscal VAT class → rate (%)
    VAT_CLASS_RATE = {"A": "23", "B": "8", "C": "5", "D": "0", "E": "0", "F": "0", "G": "0"}

    # --- Pass 1: collect raw parsed entries with lookahead for OPUST ---
    # Each entry: {name, qty, unit, list_price, line_total}
    entries = []
    pending_name: str | None = None
    i = 0

    non_empty = [(idx, ln) for idx, ln in enumerate(raw_lines) if ln.strip()]

    j = 0
    while j < len(non_empty):
        _idx, line = non_empty[j]

        if skip_re.search(line) and not opust_re.match(line):
            pending_name = None
            j += 1
            continue

        m = price_seg.search(line)
        if m:
            qty_raw = m.group(1).replace(",", ".")
            unit = (m.group(2) or "").lower().strip(".") or "szt"
            price_raw = m.group(3).replace(",", ".")
            total_raw = m.group(4).replace(" ", "").replace(",", ".")

            # Extract VAT class letter from end of line (e.g. "C" from "5,99 C")
            vs = vat_suffix.search(line)
            vat_class = vs.group(1).upper() if vs else None
            vat_rate = VAT_CLASS_RATE.get(vat_class, "") if vat_class else ""

            prefix = vat_suffix.sub("", line[:m.start()]).strip()
            name = prefix if len(prefix) > 2 else pending_name

            try:
                qty = float(qty_raw)
                price = float(price_raw)
                total = float(total_raw)
                if qty > 0 and price > 0:
                    if not name:
                        name = f"Pozycja {len(entries) + 1}"
                    # Look ahead: is the next non-empty line an OPUST?
                    after_discount = total  # default = no discount
                    if j + 1 < len(non_empty):
                        _, next_line = non_empty[j + 1]
                        if opust_re.match(next_line):
                            # Skip OPUST line, then read the actual paid amount
                            if j + 2 < len(non_empty):
                                _, amt_line = non_empty[j + 2]
                                am = amount_re.match(amt_line)
                                if am:
                                    try:
                                        after_discount = float(am.group(1).replace(",", "."))
                                        j += 2  # skip OPUST + amount lines
                                    except ValueError:
                                        pass
                    # Effective unit price = actual paid / qty
                    eff_price = round(after_discount / qty, 4) if qty > 0 else price
                    entry = {
                        "name": name,
                        "quantity": str(qty),
                        "unit": unit,
                        "unit_price": str(eff_price),
                    }
                    if vat_rate:
                        entry["vat_rate"] = vat_rate
                    entries.append(entry)
            except ValueError:
                pass
            pending_name = None

        elif re.search(r"[A-Za-ząćęłńóśźżĄĆĘŁŃÓŚŹŻ]{3,}", line) and not re.search(r"\d{4,}", line):
            pending_name = vat_suffix.sub("", line).strip()
        # else: keep pending_name (may be noise between name and price line)

        j += 1

    return entries


# ---------------------------------------------------------------------------
# Multi-format document parser
# ---------------------------------------------------------------------------

# Common skip patterns shared by all parsers
_SKIP_WORDS_RE = re.compile(
    r"RAZEM|SUMA|PTU|SPRZEDA|PARAGON|FISKALN|NIP|NABYWCA|SPRZEDAWCA|FAKTURA"
    r"|DATA\b|TERMIN|DOKUMENT|STRONA|WYDRUK|WAPRO|KARTA|ROZLICZ|BDO|EAO"
    r"|\bLp\.?\b|\bNazwa\b|\bIlo[sś][cć]\b|\bCena\b|\bWarto[sś][cć]\b"
    r"|\bSymbol\b|\bRabat\b|\bNumer\b|transakcj|Sp\.?:|[łl][aą]cznie"
    r"|NOTA\s+ODSETKOW|Kasa\s+Winien|ZAMÓWIENIE\s+NR\s+ZO",
    re.IGNORECASE,
)
_PKWIU_RE = re.compile(r"\(\s*PKWIU[\s\d.]+\)", re.IGNORECASE)
_LOT_RE = re.compile(r"\[L:\d+\]", re.IGNORECASE)
_UNIT_MAP = {
    "kg": "kg", "kgs": "kg",
    "szt": "szt", "szt.": "szt", "sztuk": "szt",
    "op": "op", "op.": "op",
    "l": "l", "litr": "l", "litry": "l",
    "g": "g", "ml": "ml", "m2": "m2", "m²": "m2", "jm": "szt",
}


def _norm_unit(raw: str) -> str:
    s = raw.lower().strip(" .,")
    return _UNIT_MAP.get(s, s or "szt")


def _to_float(s: str) -> float:
    return float(s.strip().replace(" ", "").replace(",", "."))


def _detect_doc_type(text: str) -> str:
    """Detect document type from OCR text structure — NOT by supplier name.

    Detection is based on document keywords and table structure only,
    so it works regardless of which company issued the document.

    Returns: "paragon", "faktura_thermal", "faktura_a4", "wz_delivery_spec",
             "wz_tabular", "wz_multiline", "wz_insert", "zamowienie", or "other".
    """
    # Documents with no product lines — skip immediately
    if re.search(r"NOTA\s+ODSETKOW|Kasa\s+Winien|ZAMÓWIENIE\s+NR", text, re.IGNORECASE):
        return "other"

    # --- WZ / Delivery documents ---

    # "Specyfikacja dostawy do Faktury VAT" — combined WZ+FV delivery spec
    # Structural signal: Lp blocks with qty+unit on separate line, price below
    if re.search(r"Specyfikacja\s+dostawy\s+do\s+Faktury\s+VAT", text, re.IGNORECASE):
        return "wz_delivery_spec"

    # WAPRO Mag / similar — full table on one line per product
    # Signal: "Zadysponowano" column header OR "WAPRO Mag" footer
    if re.search(r"Zadysponowano|WAPRO\s+Mag|Wydrukowano\s+z\s+programu", text, re.IGNORECASE):
        return "wz_tabular"

    # Generic WZ — "Dokument WZ" or "Wydanie zewnętrzne" or "Dokument wydania"
    # with tabular structure (Lp + columns on one line)
    if re.search(r"Dokument\s+WZ|DOKUMENT\s+WYDANIA|Wydanie\s+zewn[eę]trzne", text, re.IGNORECASE):
        # InsERT GT specific: "Wydanie zewnętrzne z VAT" with j.m. column
        if re.search(r"Wydanie\s+zewn[eę]trzne\s+z\s+VAT|InsERT", text, re.IGNORECASE):
            return "wz_insert"
        return "wz_tabular"

    # --- Receipts and invoices ---

    # Fiscal receipt — always has "PARAGON FISKALNY"
    if re.search(r"PARAGON\s+FISKALNY", text):
        return "paragon"

    # Thermal invoice (Biedronka-style): FAKTURA on thermal paper
    # Structural signal: "Nazwa towaru i stawka" header + "CC"/"C" VAT class markers
    if re.search(r"FAKTURA", text, re.IGNORECASE) and re.search(
        r"Nazwa\s+towaru\s+i\s+stawka|C\s*C\b", text, re.IGNORECASE
    ):
        return "faktura_thermal"

    # A4 VAT invoice with tabular product lines
    # Structural signal: "Faktura VAT" + standard column headers
    if re.search(r"Faktura\s+VAT|FAKTURA\s+VAT", text, re.IGNORECASE) and re.search(
        r"Cena\s+netto|Warto[sś][cć]\s+netto|Warto[sś][cć]\s+brutto", text, re.IGNORECASE
    ):
        # Check if it's multi-column tabular (one row per product) or multi-line blocks
        # Tabular: Lp + product code + name + unit + numbers all on same line
        if re.search(r"^\d+\s+\d{4,6}\s+\S.+?(KG|SZT|OP)\s+[\d,]+", text, re.IGNORECASE | re.MULTILINE):
            return "faktura_a4"
        return "faktura_a4"  # default for A4 invoices

    return "other"


def _parse_paragon_lines(text: str) -> list:
    """Parse product lines from PARAGON FISKALNY (Biedronka, Carrefour, AS Bylak).

    Two OPUST formats exist on Biedronka receipts:
      Format A — OPUST after price line:
          ProductName C
          2,056 x14,99 30,82C
          OPUST
          -14,39C          ← discount value (skip)
          16,43            ← final price after discount

      Format B — OPUST before price line:
          ProductName C
          OPUST
          1,123 x14,99 16,83C
          8.97             ← final price after discount
    """
    price_seg = re.compile(
        r"([\d,.]+)\s*(kg|szt|l|g|ml|op)?[.,]?\s*[xX×«¥*]\s*([\d,.]+)\s*=?\s+([\d,.\s]+)[A-Za-z]?\s*$",
        re.IGNORECASE,
    )
    amount_re = re.compile(r"^[^0-9]*([\d]+[,.][\d]{2})\s*[A-Za-z]?\s*$")
    opust_re = re.compile(r"^OPUST\s*$|^RABAT\s*$", re.IGNORECASE)
    neg_re = re.compile(r"^\s*-+\s*[\d,.]+\s*[A-Za-z]?\s*$")
    vat_suffix = re.compile(r"\s+[A-Z]{0,2}\.?([A-Z])\s*$")
    VAT_CLASS_RATE = {"A": "23", "B": "8", "C": "5", "D": "0", "E": "0", "F": "0", "G": "0"}
    # Inline discount suffix at end of price line: " -6,00C" or " -6,00"
    inline_discount_re = re.compile(r"\s+-[\d,.]+[A-Za-z]?\s*$")
    skip_re = re.compile(
        r"SUMA|PTU|SPRZEDA|RAZEM|KARTA|PARAGON|NIP|FISKALN|ROZLICZ"
        r"|Udzielono|Numer|BDO|EAO|Nr[\s:]|transakcj|Promoc|Sp:|[łl][aą]cznie",
        re.IGNORECASE,
    )

    raw_lines = [ln.strip() for ln in text.splitlines()]
    non_empty = [(idx, ln) for idx, ln in enumerate(raw_lines) if ln.strip()]
    entries = []
    pending_name: str | None = None
    pending_vat_class: str | None = None  # VAT class from the name line e.g. "C" from "SkroZiemPlonNat1kg C"
    j = 0

    while j < len(non_empty):
        _idx, line = non_empty[j]

        # Skip summary/footer lines — reset name context
        if skip_re.search(line):
            pending_name = None
            pending_vat_class = None
            j += 1
            continue

        # OPUST/RABAT is a discount marker — skip it, preserve pending_name
        if opust_re.match(line):
            j += 1
            continue

        # Skip standalone negative numbers (discount values like "-14,39C")
        if neg_re.match(line):
            j += 1
            continue

        # Strip inline discount suffix before price matching: "4 x5,99 23,96C -6,00C" → "4 x5,99 23,96C"
        line_for_price = inline_discount_re.sub("", line)
        m = price_seg.search(line_for_price)
        if m:
            qty_raw = m.group(1).replace(",", ".")
            unit = _norm_unit(m.group(2) or "szt")
            price_raw = m.group(3).replace(",", ".")
            total_raw = m.group(4).replace(" ", "").replace(",", ".")

            # VAT class: prefer from name line (pending_vat_class), fall back to price line suffix
            vat_class = pending_vat_class
            if not vat_class:
                vs = vat_suffix.search(line)
                vat_class = vs.group(1).upper() if vs else None
            vat_rate = VAT_CLASS_RATE.get(vat_class, "") if vat_class else ""

            prefix = vat_suffix.sub("", line_for_price[:m.start()]).strip()
            name = prefix if len(prefix) > 2 else pending_name
            try:
                qty = float(qty_raw)
                price = float(price_raw)
                total = float(total_raw)
                if qty > 0 and price > 0:
                    if not name:
                        name = f"Pozycja {len(entries) + 1}"
                    after_discount = total
                    look = j + 1
                    while look < len(non_empty):
                        _, candidate = non_empty[look]
                        if opust_re.match(candidate) or neg_re.match(candidate):
                            look += 1
                            continue
                        am = amount_re.match(candidate)
                        if am:
                            try:
                                candidate_val = _to_float(am.group(1))
                                if 0 < candidate_val < total:
                                    after_discount = candidate_val
                                    j = look
                            except ValueError:
                                pass
                        break
                    eff_price = round(after_discount / qty, 4) if qty > 0 else price
                    entry = {
                        "name": name, "quantity": str(qty),
                        "unit": unit, "unit_price": str(eff_price),
                    }
                    if vat_rate:
                        entry["vat_rate"] = vat_rate
                    entries.append(entry)
            except ValueError:
                pass
            pending_name = None
            pending_vat_class = None
        elif re.search(r"[A-Za-ząćęłńóśźżĄĆĘŁŃÓŚŹŻ]{3,}", line) and not re.search(r"\d{5,}", line):
            vs = vat_suffix.search(line)
            pending_vat_class = vs.group(1).upper() if vs else None
            pending_name = vat_suffix.sub("", line).strip()
        j += 1

    return entries


def _parse_faktura_thermal_lines(text: str) -> list:
    """Parse product lines from Biedronka thermal VAT invoice (multi-line block format).

    Two OCR layouts:

    Format A — VAT class appended to name on same line:
        MakaT450PlonNat1kg CC
        20,000 KG
        5,70  0,29  5  5,99        ← last positive = wartość brutto

    Format B — name on own line, VAT class on separate line (this receipt):
        Olej Wyborny 1l            ← plain text line
        OPUST                      ← optional
        C C                        ← standalone VAT class line
        2,000 SZT
        -5,99                      ← opust (negative, skip)
        5,99  5,70  0,29  5  5,99  ← last positive = wartość brutto

    Strategy: pending_name tracks text-only lines; a block starts either when
    a line ends with a VAT class (Format A) or when a standalone VAT class line
    follows a pending_name (Format B).
    """
    # Format A: name + VAT class on same line e.g. "MakaT450 CC"
    block_start_re = re.compile(r"^(.+?)\s+(C\s*C?|[AB])\s*$", re.IGNORECASE)
    # Format B: standalone VAT class line e.g. "C C" or "CC" or "C" or "A"
    standalone_vat_re = re.compile(r"^(C\s*C?|[AB])\s*$", re.IGNORECASE)
    # qty + unit: "2,000 SZT"
    qty_unit_re = re.compile(
        r"^([\d,]+)\s+(KG|SZT|L|G|ML|OP|OPA|szt\.?|kg)\s*$",
        re.IGNORECASE,
    )
    # Standalone number (possibly negative)
    number_re = re.compile(r"^-?([\d]+[,.][\d]+)\s*$")
    # Table bounds
    table_start_re = re.compile(r"Nazwa\s+towaru", re.IGNORECASE)
    table_end_re = re.compile(r"RAZEM|Do\s+zap[łl]aty|VAT%\s+Warto", re.IGNORECASE)
    # Lines to skip entirely
    skip_re = re.compile(
        r"RAZEM|Do\s+zap[łl]aty|S[łl]ownie|FAKTURA|NIP|Podpis|DZIEKUJEMY|BDO"
        r"|Nabywca|Sprzedawca|Termin|Forma\s+p|Warto[sś][cć]|Ilość|Cena|Kwota",
        re.IGNORECASE,
    )

    all_lines = [ln.strip() for ln in text.splitlines() if ln.strip()]

    start_idx = 0
    for i, ln in enumerate(all_lines):
        if table_start_re.search(ln):
            start_idx = i + 1
            break
    end_idx = len(all_lines)
    for i, ln in enumerate(all_lines[start_idx:], start=start_idx):
        if table_end_re.search(ln):
            end_idx = i
            break

    lines = all_lines[start_idx:end_idx]

    # Collect (name, block_lines) pairs
    blocks: list[tuple[str, list[str]]] = []
    current_name: str | None = None
    current_block: list[str] = []
    pending_name: str | None = None

    for line in lines:
        if skip_re.search(line):
            continue

        # OPUST — preserve context, skip line
        if re.match(r"^OPUST\s*$", line, re.IGNORECASE):
            continue

        # Format B: standalone VAT class line — check BEFORE block_start_re
        # so "C C" is treated as standalone VAT, not as name="C" + class="C"
        if standalone_vat_re.match(line):
            if pending_name:
                if current_name:
                    blocks.append((current_name, current_block))
                current_name = pending_name
                current_block = []
                pending_name = None
            continue

        # Format A: "ProductName CC" — name must be ≥3 chars to avoid false matches
        ma = block_start_re.match(line)
        if ma and len(ma.group(1).strip()) >= 3:
            if current_name:
                blocks.append((current_name, current_block))
            current_name = ma.group(1).strip()
            current_block = []
            pending_name = None
            continue

        # Product name candidate: starts with a letter and has 3+ consecutive letters
        # (allows names like "Olej Wyborny 1l" which contain digits)
        if re.match(r"^[A-Za-ząćęłńóśźżĄĆĘŁŃÓŚŹŻ]", line) and re.search(r"[A-Za-ząćęłńóśźżĄĆĘŁŃÓŚŹŻ]{3,}", line):
            pending_name = line.strip()
            continue

        # Numeric/qty line → belongs to current block
        if current_name is not None:
            current_block.append(line)

    if current_name:
        blocks.append((current_name, current_block))

    entries = []
    for name, block_lines in blocks:
        if len(name) < 3:
            continue

        qty: float | None = None
        unit = "szt"
        positive_numbers: list[float] = []

        for bline in block_lines:
            qm = qty_unit_re.match(bline)
            if qm and qty is None:
                try:
                    qty = _to_float(qm.group(1))
                    unit = _norm_unit(qm.group(2))
                except ValueError:
                    pass
                continue
            nm = number_re.match(bline)
            if nm:
                try:
                    val = _to_float(nm.group(1))
                    if val > 0:
                        positive_numbers.append(val)
                except ValueError:
                    pass

        if qty and qty > 0 and positive_numbers:
            wartość_brutto = positive_numbers[-1]
            eff_price = round(wartość_brutto / qty, 4)
            entries.append({
                "name": name, "quantity": str(qty),
                "unit": unit, "unit_price": str(eff_price),
            })

    return entries


def _parse_faktura_a4_lines(text: str) -> list:
    """Parse product lines from an A4 VAT invoice (BJANEX format) or BJANEX WZ.

    Handles two OCR layouts:
    1. Single-line: Lp [Symbol] Nazwa JM Ilość Cena_netto Wartość_netto ...  (Google Vision style)
    2. Multi-line: each column on a separate line                             (Azure OCR style)
    """
    # --- Layout 1: single-line tabular ---
    row_re = re.compile(
        r"^\d+\s+"
        r"(?:\d{4,6}\s+)?"
        r"(.+?)\s+"
        r"(KG|SZT|OP|L|G|ML|M2|JM|[A-Z]{1,4})\s+"
        r"([\d,]+)\s+"
        r"([\d,]+)\s+"
        r"([\d,]+)\s+"
        r"([\d,]+)\s+"
        r"([\d,]+)",
        re.IGNORECASE,
    )
    entries = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or _SKIP_WORDS_RE.search(line):
            continue
        line = _PKWIU_RE.sub("", _LOT_RE.sub("", line))
        line = re.sub(r"\s{2,}", " ", line).strip()
        m = row_re.match(line)
        if not m:
            continue
        name = m.group(1).strip()
        if re.search(r"\bNazwa\b|\bSymbol\b|\bLp\b", name, re.IGNORECASE):
            continue
        try:
            qty = _to_float(m.group(3))
            price = _to_float(m.group(4))
            if qty > 0 and price > 0 and len(name) > 1:
                entries.append({
                    "name": name, "quantity": str(qty),
                    "unit": _norm_unit(m.group(2)), "unit_price": str(price),
                })
        except ValueError:
            pass

    if entries:
        return entries

    # --- Layout 2: Azure OCR multi-line (each column = separate line) ---
    # Structure per product:
    #   {Lp} {Symbol} [{Nazwa}]   ← Nazwa may be on this line or the next
    #   {Nazwa}                    ← if not on previous line
    #   {Kaucja}                   ← deposit number, skip
    #   [{Rabat%}]                 ← optional discount number, skip
    #   {JM}                       ← unit (KG/SZT/OP...)
    #   {Ilość}                    ← quantity
    #   {Cena_netto}               ← unit price net ← WE WANT THIS
    #   {Wartość_netto}            ← skip
    #   {VAT%}                     ← skip (e.g. "5%")
    #   {Wartość_VAT}              ← skip
    #   {Wartość_brutto}           ← skip
    all_lines = [ln.strip() for ln in text.splitlines()]
    lp_sym_re = re.compile(r"^(\d+)\s+(\d{4,6})\s*(.*)")
    unit_re = re.compile(r"^(KG|SZT|OP|L|G|ML|M2|SZT\.)\.?$", re.IGNORECASE)
    number_re = re.compile(r"^[\d,.]+$")
    vat_pct_re = re.compile(r"^\d+%$")

    i = 0
    while i < len(all_lines):
        line = all_lines[i]
        m = lp_sym_re.match(line)
        if not m:
            i += 1
            continue

        name_inline = _PKWIU_RE.sub("", m.group(3)).strip()
        i += 1

        # Name on next line if not inline
        if not name_inline and i < len(all_lines):
            candidate = all_lines[i]
            if not lp_sym_re.match(candidate) and not number_re.match(candidate):
                name_inline = _PKWIU_RE.sub("", candidate).strip()
                i += 1

        if not name_inline or _SKIP_WORDS_RE.search(name_inline):
            continue

        # State machine: kaucja → [rabat] → JM → ilość → cena_netto → done
        unit = "szt"
        quantity: float | None = None
        unit_price: float | None = None
        state = 0  # 0=kaucja, 1=jm_or_rabat, 2=jm, 3=ilosc, 4=cena

        while i < len(all_lines) and state < 5:
            nxt = all_lines[i]
            if lp_sym_re.match(nxt) or re.search(r"RAZEM|SUMA|Do\s+zap", nxt, re.IGNORECASE):
                break
            if state == 0:
                if number_re.match(nxt):
                    state = 1
                    i += 1
                else:
                    break
            elif state == 1:
                if unit_re.match(nxt):
                    unit = _norm_unit(nxt)
                    state = 3
                    i += 1
                elif number_re.match(nxt):
                    state = 2  # was rabat%, expect JM next
                    i += 1
                else:
                    break
            elif state == 2:
                if unit_re.match(nxt):
                    unit = _norm_unit(nxt)
                    state = 3
                    i += 1
                else:
                    break
            elif state == 3:
                try:
                    quantity = _to_float(nxt)
                    state = 4
                    i += 1
                except ValueError:
                    break
            elif state == 4:
                try:
                    unit_price = _to_float(nxt)
                    state = 5
                    i += 1
                except ValueError:
                    break

        # Skip remaining trailing fields for this product
        while i < len(all_lines):
            nxt = all_lines[i]
            if lp_sym_re.match(nxt) or re.search(r"RAZEM|SUMA|Do\s+zap", nxt, re.IGNORECASE):
                break
            if number_re.match(nxt) or vat_pct_re.match(nxt):
                i += 1
            else:
                break

        if quantity and unit_price and quantity > 0 and unit_price > 0:
            entries.append({
                "name": name_inline,
                "quantity": str(quantity),
                "unit": unit,
                "unit_price": str(unit_price),
            })

    return entries


def _parse_wz_wapro_lines(text: str) -> list:
    """Parse WAPRO Mag DOKUMENT WYDANIA WZ.

    WAPRO prints landscape A4. OCR reads column-by-column, producing:
        - Product names first (numbered lines)
        - Then column headers (fragmented)
        - Then all units, quantities, prices in separate blocks

    Also handles pipe-delimited dot-matrix variant (single-line rows).
    """
    all_lines = [ln.strip() for ln in text.splitlines() if ln.strip()]

    # --- Try single-line tabular first (pipe-delimited or landscape with good OCR) ---
    row_re = re.compile(
        r"^\d+\s+(?:[A-Z0-9]{4,}\s+)?(.+?)\s+"
        r"(OP|SZT\.?|KG|L|G|M2)\s+([\d,]+)\s+[\d,]+\s+\d+\s+([\d,]+)",
        re.IGNORECASE,
    )
    tabular_entries = []
    for raw_line in all_lines:
        line = raw_line.replace("|", " ")
        line = re.sub(r"\s{2,}", " ", line).strip()
        m = row_re.match(line)
        if not m:
            continue
        name = m.group(1).strip()
        if re.search(r"\bNazwa\b|\bLp\b", name, re.IGNORECASE) or len(name) < 2:
            continue
        try:
            qty = _to_float(m.group(3))
            price = _to_float(m.group(4))
            if qty > 0 and price > 0:
                tabular_entries.append({
                    "name": name, "quantity": str(qty),
                    "unit": _norm_unit(m.group(2)), "unit_price": str(price),
                })
        except ValueError:
            pass
    if tabular_entries:
        return tabular_entries

    # --- Column-by-column fallback (landscape OCR) ---
    # Step 1: extract names from numbered lines (before column header block)
    # In WAPRO landscape OCR, names appear BETWEEN "Nazwa artykułu" and "Symbol sww/ku"
    # Find those boundary lines first
    names_start = 0
    names_end = len(all_lines)
    for i, line in enumerate(all_lines):
        if re.search(r"Nazwa\s+artyku", line, re.IGNORECASE):
            names_start = i + 1
        if names_start > 0 and re.search(r"Symbol\s+sww|Zadyspo|Data:\s+\d", line, re.IGNORECASE):
            names_end = i
            break

    name_re = re.compile(r"^(\d+)\s+(.+)$")
    skip_name_re = re.compile(
        r"^LP$|Wystawił|Zatwierdził|Wydał|Odebrał|Wydrukowano|Odbiorca|Sprzedawca"
        r"|Uwagi|NIP:|ul\.|Numer|Magazyn|faktury|telefon",
        re.IGNORECASE,
    )

    names: list[str] = []
    pending_name: str | None = None

    for line in all_lines[names_start:names_end]:
        if skip_name_re.search(line):
            continue
        m = name_re.match(line)
        if m:
            if pending_name:
                names.append(pending_name)
            pending_name = m.group(2).strip()
        elif pending_name:
            # continuation line (e.g. "POLSKA 15KG" after "ZIEMNIAK...")
            pending_name += " " + line.strip()

    if pending_name:
        names.append(pending_name)

    if not names:
        return []

    # Step 2: collect data tokens after "PLN" markers
    pln_count = 0
    data_start = len(all_lines)
    for i, line in enumerate(all_lines):
        if re.match(r"^PLN\s*$", line):
            pln_count += 1
            if pln_count >= 2:
                data_start = i + 1
                break

    data_lines = all_lines[data_start:]

    # Step 3: split into per-product clusters by unit markers
    unit_re = re.compile(r"^(OP|SZT\.?|KG|L|G|M2)\s*$", re.IGNORECASE)
    number_re = re.compile(r"^-?[\d]+[,.][\d]+$")
    int_re = re.compile(r"^\d+$")
    noise_re = re.compile(r"^(X{3,}|\d{4}-\d{2}-\d{2}|Wystawił|Zatwierdził|Wydał|Odebrał|WZ\s)", re.IGNORECASE)

    clusters: list[dict] = []
    current: dict | None = None

    for line in data_lines:
        if noise_re.search(line):
            continue
        if unit_re.match(line):
            if current is not None:
                clusters.append(current)
            current = {"unit": _norm_unit(line), "numbers": [], "ints": []}
        elif current is not None:
            if number_re.match(line):
                try:
                    current["numbers"].append(_to_float(line))
                except ValueError:
                    pass
            elif int_re.match(line):
                v = int(line)
                if v < 1000:
                    current["ints"].append(v)
            # "0,00 5" style lines (rabat + VAT%) — skip

    if current is not None:
        clusters.append(current)

    # Step 4: match names[i] → clusters[i]
    entries = []
    for i, name in enumerate(names):
        if i >= len(clusters):
            break
        c = clusters[i]
        numbers = c["numbers"]
        ints = c["ints"]

        qty: float | None = None
        for v in ints:
            if v not in (5, 8, 23):  # skip VAT rates
                qty = float(v)
                break
        if qty is None and ints:
            qty = float(ints[0])

        price = numbers[0] if numbers else None

        if qty and price and qty > 0 and price > 0 and len(name) > 1:
            entries.append({
                "name": name.strip(),
                "quantity": str(qty),
                "unit": c["unit"],
                "unit_price": str(price),
            })

    return entries


def _parse_wz_gobarto_lines(text: str) -> list:
    """Parse product lines from Gobarto Specyfikacja dostawy (multi-line block format).

    OCR splits each product across multiple lines:
        1                          ← Lp (block start)
        601-6122 PODGARDLE WP B/S  ← Kod + Nazwa
        / PKWIU                    ← noise
        02031959                   ← PCN code (skip)
        7,12 KG                    ← Ilość + j.m.
        6,99                       ← Cena jedn. netto
        49,77                      ← Wartość netto
        5%                         ← VAT%
        (L: 2620300000)            ← lot number (skip)

    Strategy: block starts with standalone Lp digit(s).
    Extract: Kod+Nazwa from next text line, qty+unit from "N,NN KG" line, price = first standalone number.
    """
    all_lines = [ln.strip() for ln in text.splitlines() if ln.strip()]

    # Find product table: between column header and summary
    start_idx = 0
    for i, ln in enumerate(all_lines):
        if re.search(r"Nazwa\s+towaru|Lp\s+Kod", ln, re.IGNORECASE):
            start_idx = i + 1
            break
    end_idx = len(all_lines)
    for i, ln in enumerate(all_lines[start_idx:], start=start_idx):
        if re.search(r"Razem\s+j\.m\.|Forma\s+p[łl]atn|Razem\s+do\s+zap", ln, re.IGNORECASE):
            end_idx = i
            break

    lines = all_lines[start_idx:end_idx]

    # Qty+unit pattern: "7,12 KG"
    qty_unit_re = re.compile(r"^([\d,]+)\s+(KG|SZT|OP|L|G|M2|[A-Z]{1,4})\s*$", re.IGNORECASE)
    # Standalone number (price): "6,99" or "49,77"
    number_re = re.compile(r"^([\d]+[,.][\d]+)\s*$")
    # Lp line: just digits
    lp_re = re.compile(r"^\d+$")
    # Kod + Nazwa: starts with product code like "601-6122"
    kod_nazwa_re = re.compile(r"^([\w-]{5,})\s+(.+)$")
    # Skip patterns
    skip_re = re.compile(r"^[/\\]|PKWIU|PCN|\(L:|^\d{6,}$|^%$", re.IGNORECASE)

    # Build blocks
    blocks: list[dict] = []
    current: dict | None = None

    for line in lines:
        if skip_re.search(line):
            continue
        if lp_re.match(line):
            if current:
                blocks.append(current)
            current = {"name": "", "qty": None, "unit": "kg", "numbers": []}
            continue
        if current is None:
            continue

        # Try qty+unit
        qm = qty_unit_re.match(line)
        if qm and current["qty"] is None:
            try:
                current["qty"] = _to_float(qm.group(1))
                current["unit"] = _norm_unit(qm.group(2))
            except ValueError:
                pass
            continue

        # Try name (Kod + Nazwa)
        if not current["name"]:
            km = kod_nazwa_re.match(line)
            if km:
                current["name"] = _LOT_RE.sub("", km.group(2)).strip()
                continue
            # Plain name line
            if re.search(r"[A-Za-ząćęłńóśźżĄĆĘŁŃÓŚŹŻ]{3,}", line) and not number_re.match(line):
                current["name"] = _LOT_RE.sub("", line).strip()
                continue

        # Collect standalone numbers
        nm = number_re.match(line)
        if nm:
            try:
                current["numbers"].append(_to_float(nm.group(1)))
            except ValueError:
                pass

    if current:
        blocks.append(current)

    # Extract entries from blocks
    entries = []
    for b in blocks:
        name = b["name"]
        qty = b["qty"]
        numbers = b["numbers"]
        if not name or not qty or not numbers or qty <= 0:
            continue
        price = numbers[0]  # first number = cena jedn. netto
        if price > 0 and len(name) > 1:
            entries.append({
                "name": name, "quantity": str(qty),
                "unit": b["unit"], "unit_price": str(price),
            })
    return entries


def _parse_wz_insert_lines(text: str) -> list:
    """Parse product lines from Subiekt GT / InsERT GT 'Wydanie zewnętrzne'.

    Column order: Lp | Nazwa | Ilość | j.m. | Cena | Wartość netto | Koszt
    Numbers use comma decimal separator.

    Special: 'Rozbicie kompletu' sub-rows appear indented under the main item —
    skip these (they are components, not separate products).

    Example:
        1  Zestaw kosmetyków    1,000  szt.  272,50  272,50  299,93
        Rozbicie kompletu:Symbol towaru  Nazwa towaru  Ilość  J.m.   ← skip header
            BAREG200  Balsam do ciała...  1,000  szt.                ← skip sub-row
        2  Puder w kamieniu 07  1,000  szt.   35,00   35,00   63,00
    """
    row_re = re.compile(
        r"^(\d+)\s+"                        # Lp
        r"(.+?)\s+"                         # Nazwa
        r"([\d,]+)\s+"                      # Ilość
        r"(szt\.?|kg\.?|op\.?|l|g|m2?)\s+"  # j.m.
        r"([\d,]+)\s+"                      # Cena
        r"([\d,]+)",                        # Wartość netto
        re.IGNORECASE,
    )
    skip_re = re.compile(
        r"Rozbicie\s+kompletu|Symbol\s+towaru|Nazwa\s+towaru|Razem|Słownie"
        r"|Wystawił|Odebrał|Podpis|Sprzedawca|Odbiorca|NIP|Wydanie\s+zewn",
        re.IGNORECASE,
    )

    entries = []
    seen: set[str] = set()
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or skip_re.search(line):
            continue
        m = row_re.match(line)
        if not m:
            continue
        name = m.group(2).strip()
        if name in seen or len(name) < 2:
            continue
        try:
            qty = _to_float(m.group(3))
            price = _to_float(m.group(5))
            if qty > 0 and price > 0:
                seen.add(name)
                entries.append({
                    "name": name, "quantity": str(qty),
                    "unit": _norm_unit(m.group(4)), "unit_price": str(price),
                })
        except ValueError:
            pass
    return entries


_GEMINI_API_KEY = os.environ.get("GEMINI_KEY", "")
_GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent"

_GEMINI_PROMPT = """Masz tekst polskiego paragonu lub faktury. Wyciągnij pozycje i zwróć TYLKO JSON (bez markdown, bez komentarzy):
{
  "lines": [
    {"name": "nazwa produktu", "quantity": 1.0, "unit": "szt", "unit_price": "0.00", "vat_rate": 23}
  ]
}
Zasady:
- vat_rate: liczba (0, 5, 8, 23) — odczytaj z litery VAT (A=23, B=8, C=5, D/E/F/G=0) lub z treści
- quantity: liczba dziesiętna
- unit_price: cena jednostkowa brutto jako string "0.00"
- Pomiń linie rabatowe (OPUST, RABAT) — uwzględnij je w cenie jednostkowej
- Jeśli nie możesz odczytać danego pola, użyj wartości domyślnej (quantity=1, unit="szt", vat_rate=23)

Tekst dokumentu:
"""


def _anonymize_for_llm(text: str) -> tuple[str, dict]:
    """Replace PII with tokens before sending to external LLM.

    Anonymized:
    - Buyer block (Nabywca/Odbiorca/Kupujący) — always personal data
    - Seller block (Sprzedawca/Wystawca/Sprzedający) — may be JDG (personal data)
    - Person names near NIP/address — JDG sellers without explicit label
    - NIP numbers
    - Dates

    Returns (anonymized_text, token_map) where token_map maps token → original value.
    GDPR: no personal identifiers leave the system.
    """
    token_map: dict[str, str] = {}
    result = text

    # Labeled buyer/seller blocks — replace everything after the label until next section
    _SECTION_STOP = r'(?=\n\n|\n(?:Gotówka|Przelew|P[łl]atno[śs][ćc]|Nazwa|VAT%|RAZEM|Do zap[łl]aty|Imi[eę]|Sprzedawca|Nabywca|Odbiorca)|\Z)'
    _BUYER_RE = re.compile(
        r'(Nabywca|Odbiorca|Kupuj[aą]cy)\s*[:\-]?\s*(.+?)' + _SECTION_STOP,
        re.IGNORECASE | re.DOTALL,
    )
    _SELLER_RE = re.compile(
        r'(Sprzedawca|Wystawca|Sprzedaj[aą]cy)\s*[:\-]?\s*(.+?)' + _SECTION_STOP,
        re.IGNORECASE | re.DOTALL,
    )

    def _replace_buyer(m):
        token = "[NABYWCA]"
        token_map[token] = m.group(0)
        return f"{m.group(1)} {token}"

    def _replace_seller(m):
        token = "[SPRZEDAWCA]"
        token_map[token] = m.group(0)
        return f"{m.group(1)} {token}"

    result = _BUYER_RE.sub(_replace_buyer, result)
    result = _SELLER_RE.sub(_replace_seller, result)

    # JDG person name: "Imię Nazwisko" pattern (two capitalized Polish words, 2–20 chars each)
    # Only when followed by address keywords or NIP — avoids replacing product names.
    # Polish chars: ąćęłńóśźżĄĆĘŁŃÓŚŹŻ
    _PL = r'[A-ZĄĆĘŁŃÓŚŹŻ][a-ząćęłńóśźż]{1,19}'
    _PERSON_NAME_RE = re.compile(
        r'\b(' + _PL + r'\s+' + _PL + r')(?=\s*[\n,]?\s*(?:ul\.|al\.|os\.|pl\.|NIP|ul |al ))',
    )
    seen_names: dict[str, str] = {}
    name_counter = 0

    def _replace_person(m):
        nonlocal name_counter
        val = m.group(1)
        if val not in seen_names:
            token = f"[OSOBA_{name_counter}]"
            seen_names[val] = token
            token_map[token] = val
            name_counter += 1
        return seen_names[val]

    result = _PERSON_NAME_RE.sub(_replace_person, result)

    # NIP: 10-digit sequences (with or without dashes) — replace all occurrences
    _NIP_RE = re.compile(r'\b\d{3}[-\s]?\d{3}[-\s]?\d{2}[-\s]?\d{2}\b|\b\d{10}\b')
    seen_nips: dict[str, str] = {}  # original → token (deduplicate same NIP appearing twice)
    counter = 0
    def _replace_nip(m):
        nonlocal counter
        val = m.group()
        if val not in seen_nips:
            token = f"[NIP_{counter}]"
            seen_nips[val] = token
            token_map[token] = val
            counter += 1
        return seen_nips[val]
    result = _NIP_RE.sub(_replace_nip, result)

    # Dates: DD.MM.YYYY or YYYY-MM-DD
    seen_dates: dict[str, str] = {}
    date_counter = 0
    def _replace_date(m):
        nonlocal date_counter
        val = m.group()
        if val not in seen_dates:
            token = f"[DATA_{date_counter}]"
            seen_dates[val] = token
            token_map[token] = val
            date_counter += 1
        return seen_dates[val]
    result = re.sub(r'\b\d{2}[.\-]\d{2}[.\-]\d{4}\b|\b\d{4}[-]\d{2}[-]\d{2}\b', _replace_date, result)

    return result, token_map


def _call_gemini_for_lines(raw_text: str) -> list:
    """Send anonymized OCR text to Gemini and parse product lines.

    Returns list of line dicts or [] on any failure.
    GDPR: NIP numbers and dates are replaced with tokens before sending.
    """
    if not _GEMINI_API_KEY:
        logging.warning("GEMINI_KEY not set — skipping LLM fallback")
        return []

    anon_text, token_map = _anonymize_for_llm(raw_text)

    logging.info("=== GEMINI DEBUG: anonymized text sent ===\n%s", anon_text)
    logging.info("=== GEMINI DEBUG: token map (anonymized→original) %s", token_map)

    payload = json.dumps({
        "contents": [{"parts": [{"text": _GEMINI_PROMPT + anon_text}]}],
        "generationConfig": {
            "temperature": 0.1,
            "maxOutputTokens": 8192,
        },
    }).encode()

    req = urllib.request.Request(
        f"{_GEMINI_URL}?key={_GEMINI_API_KEY}",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            body = json.loads(resp.read())
        candidate = body["candidates"][0]
        finish_reason = candidate.get("finishReason", "?")
        usage = body.get("usageMetadata", {})
        parts = candidate["content"]["parts"]
        logging.info(
            "=== GEMINI DEBUG: finish_reason=%s parts=%d thinking_tokens=%s output_tokens=%s",
            finish_reason, len(parts),
            usage.get("thoughtsTokenCount", "n/a"),
            usage.get("candidatesTokenCount", "n/a"),
        )
        for i, p in enumerate(parts):
            logging.info("=== GEMINI DEBUG: parts[%d] thought=%s len=%d", i, p.get("thought", False), len(p.get("text", "")))
        # Pick the actual output part (skip thinking parts)
        text_out = next(
            (p["text"] for p in parts if not p.get("thought", False)),
            parts[-1]["text"],
        ).strip()
        logging.info("=== GEMINI DEBUG: raw response ===\n%s", text_out)
        # Strip markdown code fences if present
        text_out = re.sub(r'^```(?:json)?\s*|\s*```$', '', text_out, flags=re.MULTILINE).strip()
        data = json.loads(text_out)
        lines = data.get("lines", [])
        # Normalise fields
        result = []
        for ln in lines:
            name = str(ln.get("name", "")).strip()
            if not name:
                continue
            result.append({
                "name": name,
                "quantity": float(ln.get("quantity", 1)),
                "unit": str(ln.get("unit", "szt")),
                "unit_price": str(ln.get("unit_price", "0.00")),
                "vat_rate": int(ln.get("vat_rate", 23)),
            })
        logging.info("Gemini returned %d lines", len(result))
        return result
    except Exception as exc:
        logging.warning("Gemini fallback failed: %s", exc)
        return []


def _parse_lines(text: str) -> tuple[list, bool]:
    """Detect document type and parse product lines.

    Strategy:
    1. Regex parser (fast, no external calls)
    2. If regex returns 0 lines AND doc_type is paragon/faktura_thermal → Gemini fallback
       (text is anonymized before sending — NIP and dates replaced with tokens)

    Returns (lines, used_gemini).
    """
    doc_type = _detect_doc_type(text)

    if doc_type == "paragon":
        result = _parse_paragon_lines(text)
    elif doc_type == "faktura_thermal":
        result = _parse_faktura_thermal_lines(text)
    elif doc_type in ("faktura_a4", "wz_tabular"):
        result = _parse_faktura_a4_lines(text)
    elif doc_type == "wz_delivery_spec":
        result = _parse_wz_gobarto_lines(text)
    elif doc_type == "wz_insert":
        result = _parse_wz_insert_lines(text)
    else:
        result = []

    _GEMINI_FORCE_TEST = os.environ.get("GEMINI_FORCE_TEST", "").lower() == "true"

    if result and not _GEMINI_FORCE_TEST:
        return result, False

    # Regex found nothing (or forced for testing) — try Gemini for receipt/thermal formats
    if doc_type in ("paragon", "faktura_thermal") and _GEMINI_API_KEY:
        logging.info("Regex returned 0 lines for doc_type=%s — trying Gemini fallback", doc_type)
        gemini_lines = _call_gemini_for_lines(text)
        if gemini_lines:
            return gemini_lines, True

    logging.info("No lines found for doc_type=%s", doc_type)
    return [], False


# Aliases for backward compatibility
def _parse_receipt_lines(text: str) -> list:
    lines, _ = _parse_lines(text)
    return lines


def _parse_invoice_lines(text: str) -> list:
    lines, _ = _parse_lines(text)
    return lines


class PaperScanView(KSeFModuleMixin, APIView):
    """Accept an image upload, run OCR, return extracted invoice fields.

    POST /api/ksef/scan-paper/
    Content-Type: multipart/form-data
    Body: image (file)

    Security:
    - Max file size: 10 MB
    - Allowed MIME types: JPEG, PNG, PDF, TIFF, BMP, HEIF
    - Magic-byte validation (not just Content-Type header)
    - Rate limit: 20 scans per user per hour (in-memory, resets on restart)
    - raw_text stripped from response (no customer data leaked in API response)
    """

    required_permission = 'can_manage_invoices'

    _MAX_FILE_SIZE = 10 * 1024 * 1024  # 10 MB
    _ALLOWED_MIME = {
        "image/jpeg", "image/png", "image/tiff",
        "image/bmp", "image/heif", "image/heic",
        "application/pdf",
    }
    # Magic bytes for allowed formats
    _MAGIC = [
        (b"\xff\xd8\xff", "image/jpeg"),
        (b"\x89PNG\r\n\x1a\n", "image/png"),
        (b"%PDF", "application/pdf"),
        (b"II*\x00", "image/tiff"),   # TIFF little-endian
        (b"MM\x00*", "image/tiff"),   # TIFF big-endian
        (b"BM", "image/bmp"),
    ]
    # Simple in-memory rate limiter: {user_id: [timestamps]}
    _rate_store: dict = {}
    _RATE_LIMIT = 20      # max scans
    _RATE_WINDOW = 3600   # per second window (1 hour)

    def _check_rate_limit(self, user_id) -> bool:
        """Returns True if request is allowed, False if rate limit exceeded."""
        import time
        now = time.time()
        window_start = now - self._RATE_WINDOW
        timestamps = [t for t in self._rate_store.get(user_id, []) if t > window_start]
        if len(timestamps) >= self._RATE_LIMIT:
            return False
        timestamps.append(now)
        self._rate_store[user_id] = timestamps
        return True

    def _validate_magic(self, header: bytes) -> bool:
        """Check file magic bytes — prevents disguised files."""
        for magic, _ in self._MAGIC:
            if header.startswith(magic):
                return True
        # HEIF/HEIC: ftyp box at offset 4
        if len(header) >= 12 and header[4:8] == b"ftyp":
            return True
        return False

    def post(self, request):
        # --- rate limit ---
        if not self._check_rate_limit(request.user.id):
            logging.warning("OCR rate limit exceeded for user=%s", request.user)
            log_error(
                user=request.user, action="ksef.scan_paper", error_code="KSEF_OCR_FAILED",
                error_detail="Przekroczono limit skanów (20/godz.).", request=request,
            )
            return Response(
                {"detail": "Przekroczono limit skanów (20/godz.). Spróbuj ponownie za jakiś czas."},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )

        # --- file present ---
        image_file = request.FILES.get("image")
        if not image_file:
            log_error(
                user=request.user, action="ksef.scan_paper", error_code="KSEF_OCR_FAILED",
                error_detail="Nie przesłano obrazu.", request=request,
            )
            return Response({"detail": "No image provided."}, status=status.HTTP_400_BAD_REQUEST)

        # --- file size ---
        if image_file.size > self._MAX_FILE_SIZE:
            log_error(
                user=request.user, action="ksef.scan_paper", error_code="KSEF_OCR_FAILED",
                error_detail=f"Plik za duży ({image_file.size} B).", request=request,
            )
            return Response(
                {"detail": f"Plik za duży. Maksymalny rozmiar: {self._MAX_FILE_SIZE // 1024 // 1024} MB."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # --- MIME type (header claim) ---
        if image_file.content_type not in self._ALLOWED_MIME:
            log_error(
                user=request.user, action="ksef.scan_paper", error_code="KSEF_OCR_FAILED",
                error_detail=f"Nieobsługiwany format: {image_file.content_type}.", request=request,
            )
            return Response(
                {"detail": f"Nieobsługiwany format: {image_file.content_type}. Dozwolone: JPEG, PNG, PDF, TIFF, BMP."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # --- magic byte validation (actual file content) ---
        header = image_file.read(16)
        image_file.seek(0)
        if not self._validate_magic(header):
            logging.warning("OCR magic byte mismatch user=%s claimed=%s", request.user, image_file.content_type)
            log_error(
                user=request.user, action="ksef.scan_paper", error_code="KSEF_OCR_FAILED",
                error_detail="Plik nie jest prawidłowym obrazem lub PDF.", request=request,
            )
            return Response(
                {"detail": "Plik nie jest prawidłowym obrazem lub PDF."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        logging.info("OCR scan started user=%s size=%d mime=%s", request.user, image_file.size, image_file.content_type)

        # TODO: When blob storage is configured, call _save_scan_file(image_file) here
        # and store the returned path in the PurchaseDocument.ocr_raw_filename field.
        stored_filename = ""
        company = getattr(request.user, "current_company", None)

        # Step 1: Azure prebuilt-layout — get raw text (used for doc_type detection and regex parsing)
        image_file.seek(0)
        raw_text = _ocr_image(image_file)
        doc_type = _detect_doc_type(raw_text)


        # Step 2: Azure prebuilt-invoice — structured header fields
        image_file.seek(0)
        structured = _analyze_invoice(image_file)

        if structured and (structured.get("seller_name") or structured.get("invoice_number") or structured.get("total_gross")):
            structured.pop("raw_text", "")
            structured["doc_type"] = doc_type

            # For receipts (paragon) and Biedronka thermal invoices (faktura_thermal):
            # Azure invoice model often misses lines with OPUST/rabat and gets NIP/invoice_number
            # wrong on thermal paper. Always use our regex parsers for these formats.
            if doc_type in ("paragon", "faktura_thermal"):
                regex_fields = _parse_invoice_fields(raw_text)

                # NIP: prefer regex (Azure often drops a digit on thermal receipts)
                regex_nip = regex_fields.get("seller_nip", "")
                if len(regex_nip) == 10:
                    structured["seller_nip"] = regex_nip

                # Invoice number: regex handles "Numer faktury uproszczonej" correctly
                regex_inv = regex_fields.get("invoice_number", "")
                if regex_inv:
                    structured["invoice_number"] = regex_inv

                # Lines: our parser handles OPUST/rabat and thermal block format correctly
                regex_lines, used_gemini = _parse_lines(raw_text)

                # Extra trigger: even if regex found lines, validate against invoice total.
                # If sum is off by >2% and Gemini wasn't used yet → try Gemini anyway.
                if regex_lines and not used_gemini and _GEMINI_API_KEY:
                    try:
                        expected = float(structured.get("total_gross") or 0)
                        if expected > 0:
                            parsed_total = sum(
                                float(ln.get("quantity", 1)) * float(ln.get("unit_price", 0))
                                for ln in regex_lines
                            )
                            rel_err = abs(parsed_total - expected) / expected
                            if rel_err > 0.02:
                                logging.info(
                                    "OCR %s: regex total=%.2f vs invoice total=%.2f (err=%.1f%%) — retrying with Gemini",
                                    doc_type, parsed_total, expected, rel_err * 100,
                                )
                                gemini_lines = _call_gemini_for_lines(raw_text)
                                if gemini_lines:
                                    regex_lines = gemini_lines
                                    used_gemini = True
                    except Exception:
                        pass  # total validation is best-effort

                if regex_lines:
                    structured["lines"] = regex_lines
                    logging.info("OCR %s: regex lines=%d (overriding Azure)", doc_type, len(regex_lines))
                else:
                    logging.info("OCR %s: regex found 0 lines, keeping Azure lines=%d", doc_type, len(structured.get("lines", [])))
            else:
                # For A4 invoices/WZ: if Azure returned 0 lines, try our regex parsers
                if not structured.get("lines"):
                    regex_lines, _ = _parse_lines(raw_text)
                    if regex_lines:
                        structured["lines"] = regex_lines
                        logging.info("OCR invoice: regex lines=%d (Azure had 0)", len(regex_lines))

            logging.info("OCR done (invoice model) user=%s doc_type=%s lines=%d", request.user, doc_type, len(structured.get("lines", [])))
            structured["stored_filename"] = stored_filename
            return Response(_enrich_scan_response(structured, company, raw_text))

        # Step 3: Azure returned nothing useful — use regex only
        logging.info("Azure invoice model returned no useful data, using regex only")
        parsed = _parse_invoice_fields(raw_text)
        parsed["doc_type"] = doc_type
        lines, _ = _parse_lines(raw_text)
        parsed["lines"] = lines
        logging.info("OCR done (regex fallback) user=%s doc_type=%s lines=%d", request.user, doc_type, len(lines))

        parsed["stored_filename"] = stored_filename
        return Response(_enrich_scan_response(parsed, company, raw_text))
