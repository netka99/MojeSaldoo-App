"""Tests for crates (returnable packaging) balance logic."""

from datetime import date
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from apps.customers.models import Customer
from apps.delivery.models import DeliveryDocument, DeliveryItem
from apps.delivery.services import _apply_crates_balance
from apps.orders.models import Order
from apps.products.models import Product, ProductStock, Warehouse
from apps.users.models import Company, CompanyMembership, CompanyModule


def _setup_company_and_user():
    User = get_user_model()
    user = User.objects.create_user(
        username="crates-test-user",
        email="crates@test.com",
        password="test12345",
    )
    company = Company.objects.create(name="Crates Test Co")
    CompanyMembership.objects.create(
        user=user, company=company, role="admin", is_active=True
    )
    CompanyModule.objects.create(company=company, module="delivery", is_enabled=True)
    CompanyModule.objects.create(company=company, module="orders", is_enabled=True)
    CompanyModule.objects.create(company=company, module="warehouses", is_enabled=True)
    user.current_company = company
    user.save(update_fields=["current_company"])
    return user, company


def _make_wz(company, user, customer, crates_delivered=0, crates_returned=0):
    """Create a saved (not yet delivered) WZ document."""
    warehouse = Warehouse.objects.create(
        user=user,
        company=company,
        code="MG-WZ",
        name="MG",
        warehouse_type=Warehouse.WarehouseType.MAIN,
    )
    doc = DeliveryDocument.objects.create(
        company=company,
        document_type=DeliveryDocument.DOC_TYPE_WZ,
        issue_date=date(2026, 1, 15),
        to_customer=customer,
        from_warehouse=warehouse,
        status=DeliveryDocument.STATUS_SAVED,
        crates_delivered=crates_delivered,
        crates_returned=crates_returned,
    )
    return doc


class ApplyCratesBalanceServiceTests(TestCase):
    """Unit tests for _apply_crates_balance() service function."""

    def setUp(self):
        self.user, self.company = _setup_company_and_user()
        self.customer = Customer.objects.create(
            name="Test Customer", company=self.company, crates_balance=10
        )

    def test_increases_balance_on_delivery(self):
        doc = _make_wz(self.company, self.user, self.customer, crates_delivered=5, crates_returned=2)
        _apply_crates_balance(doc)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.crates_balance, 13)  # 10 + (5-2)

    def test_decreases_balance_when_more_returned(self):
        doc = _make_wz(self.company, self.user, self.customer, crates_delivered=1, crates_returned=4)
        _apply_crates_balance(doc)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.crates_balance, 7)  # 10 + (1-4)

    def test_no_change_when_delta_is_zero(self):
        doc = _make_wz(self.company, self.user, self.customer, crates_delivered=3, crates_returned=3)
        _apply_crates_balance(doc)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.crates_balance, 10)

    def test_no_change_when_both_zero(self):
        doc = _make_wz(self.company, self.user, self.customer, crates_delivered=0, crates_returned=0)
        _apply_crates_balance(doc)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.crates_balance, 10)

    def test_reverse_undoes_previous_change(self):
        doc = _make_wz(self.company, self.user, self.customer, crates_delivered=5, crates_returned=2)
        _apply_crates_balance(doc)
        _apply_crates_balance(doc, reverse=True)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.crates_balance, 10)

    def test_no_change_for_mm_document(self):
        """MM documents must NOT affect crates balance."""
        warehouse_a = Warehouse.objects.create(
            user=self.user, company=self.company, code="MG-A",
            name="MG-A", warehouse_type=Warehouse.WarehouseType.MAIN
        )
        warehouse_b = Warehouse.objects.create(
            user=self.user, company=self.company, code="MG-B",
            name="MG-B", warehouse_type=Warehouse.WarehouseType.MAIN
        )
        mm = DeliveryDocument.objects.create(
            company=self.company,
            document_type=DeliveryDocument.DOC_TYPE_MM,
            issue_date=date(2026, 1, 15),
            from_warehouse=warehouse_a,
            to_warehouse=warehouse_b,
            status=DeliveryDocument.STATUS_SAVED,
            crates_delivered=5,
            crates_returned=0,
        )
        _apply_crates_balance(mm)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.crates_balance, 10)

    def test_no_change_for_pz_document(self):
        """PZ documents must NOT affect crates balance."""
        warehouse = Warehouse.objects.create(
            user=self.user, company=self.company, code="MG-PZ",
            name="MG-PZ", warehouse_type=Warehouse.WarehouseType.MAIN
        )
        pz = DeliveryDocument.objects.create(
            company=self.company,
            document_type=DeliveryDocument.DOC_TYPE_PZ,
            issue_date=date(2026, 1, 15),
            to_warehouse=warehouse,
            status=DeliveryDocument.STATUS_SAVED,
            crates_delivered=5,
        )
        _apply_crates_balance(pz)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.crates_balance, 10)


class CompleteActionCratesTests(TestCase):
    """Integration tests: POST /{uuid}/complete/ updates crates_balance."""

    def setUp(self):
        self.user, self.company = _setup_company_and_user()
        self.customer = Customer.objects.create(
            name="Baker Shop", company=self.company, crates_balance=5
        )
        self.warehouse = Warehouse.objects.create(
            user=self.user, company=self.company, code="MG",
            name="MG", warehouse_type=Warehouse.WarehouseType.MAIN
        )
        self.product = Product.objects.create(
            name="Chleb", company=self.company,
            price_net=Decimal("4.00"), price_gross=Decimal("4.32"),
        )
        ProductStock.objects.create(
            company=self.company,
            product=self.product,
            warehouse=self.warehouse,
            quantity_available=Decimal("100.00"),
            quantity_reserved=Decimal("0.00"),
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def _make_in_transit_wz(self):
        doc = DeliveryDocument.objects.create(
            company=self.company,
            document_type=DeliveryDocument.DOC_TYPE_WZ,
            issue_date=date(2026, 1, 15),
            to_customer=self.customer,
            from_warehouse=self.warehouse,
            status=DeliveryDocument.STATUS_IN_TRANSIT,
        )
        DeliveryItem.objects.create(
            delivery_document=doc,
            product=self.product,
            quantity_planned=10,
        )
        return doc

    def test_complete_updates_crates_balance(self):
        doc = self._make_in_transit_wz()
        url = reverse("delivery-document-complete", kwargs={"uuid": str(doc.uuid)})
        resp = self.client.post(url, {
            "items": [{"id": str(doc.items.first().uuid), "quantity_actual": "10"}],
            "crates_delivered": 3,
            "crates_returned": 1,
        }, format="json")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.crates_balance, 7)  # 5 + (3-1)

    def test_complete_without_crates_leaves_balance_unchanged(self):
        doc = self._make_in_transit_wz()
        url = reverse("delivery-document-complete", kwargs={"uuid": str(doc.uuid)})
        resp = self.client.post(url, {
            "items": [{"id": str(doc.items.first().uuid), "quantity_actual": "10"}],
        }, format="json")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.crates_balance, 5)  # unchanged

    def test_complete_stores_crates_on_document(self):
        doc = self._make_in_transit_wz()
        url = reverse("delivery-document-complete", kwargs={"uuid": str(doc.uuid)})
        self.client.post(url, {
            "items": [{"id": str(doc.items.first().uuid), "quantity_actual": "10"}],
            "crates_delivered": 4,
            "crates_returned": 2,
        }, format="json")
        doc.refresh_from_db()
        self.assertEqual(doc.crates_delivered, 4)
        self.assertEqual(doc.crates_returned, 2)


class AdjustCratesEndpointTests(TestCase):
    """Tests for POST /api/customers/{uuid}/adjust-crates/."""

    def setUp(self):
        self.user, self.company = _setup_company_and_user()
        self.customer = Customer.objects.create(
            name="Adjust Test", company=self.company, crates_balance=10
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def _url(self):
        return reverse("customer-adjust-crates", kwargs={"uuid": str(self.customer.uuid)})  # basename="customer"

    def test_positive_delta_increases_balance(self):
        resp = self.client.post(self._url(), {"delta": 5}, format="json")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.crates_balance, 15)

    def test_negative_delta_decreases_balance(self):
        resp = self.client.post(self._url(), {"delta": -3, "note": "Korekta"}, format="json")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.crates_balance, 7)

    def test_zero_delta_returns_400(self):
        resp = self.client.post(self._url(), {"delta": 0}, format="json")
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)

    def test_missing_delta_returns_400(self):
        resp = self.client.post(self._url(), {}, format="json")
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)

    def test_response_contains_updated_balance(self):
        resp = self.client.post(self._url(), {"delta": 2}, format="json")
        self.assertEqual(resp.data["crates_balance"], 12)
