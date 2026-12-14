from datetime import date, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from apps.orders.models import Order, OrderItem
from apps.products.models import Product, ProductStock, StockBatch, Warehouse
from apps.users.models import Company, CompanyMembership

from .models import ProductionOrder, ProductionOrderSource, Recipe, RecipeItem


def _company_with_user(user, name_suffix="org"):
    co = Company.objects.create(name=f"{user.username} {name_suffix}")
    CompanyMembership.objects.create(user=user, company=co, role="admin", is_active=True)
    return co


def _product(company, user, name, unit="szt", avg_cost=None):
    return Product.objects.create(
        company=company,
        user=user,
        name=name,
        unit=unit,
        price_net=Decimal("10.00"),
        price_gross=Decimal("10.00"),
        vat_rate=Decimal("23.00"),
        avg_cost=avg_cost,
    )


def _warehouse(company, user, code="MG"):
    return Warehouse.objects.create(
        company=company,
        user=user,
        code=code,
        name="Magazyn Główny",
        warehouse_type="main",
    )


def _stock(company, product, warehouse, qty):
    ps, _ = ProductStock.objects.get_or_create(
        company=company,
        product=product,
        warehouse=warehouse,
        defaults={"quantity_available": qty, "quantity_total": qty},
    )
    if not _:
        ps.quantity_available = qty
        ps.quantity_total = qty
        ps.save()
    return ps


def _order(company, user, customer, status_val, delivery_date, items):
    """Create an order with given items list of (product, qty)."""
    order = Order.objects.create(
        company=company,
        user=user,
        customer=customer,
        order_number=f"ZAM/{Order.objects.count():04d}",
        order_date=delivery_date,
        delivery_date=delivery_date,
        status=status_val,
    )
    for product, qty in items:
        OrderItem.objects.create(
            order=order,
            product=product,
            product_name=product.name,
            product_unit=product.unit,
            quantity=Decimal(str(qty)),
            unit_price_net=Decimal("10.00"),
            unit_price_gross=Decimal("10.00"),
            vat_rate=Decimal("23.00"),
            line_total_net=Decimal("10.00") * qty,
            line_total_gross=Decimal("10.00") * qty,
        )
    return order


class RecipeItemSerializerEnrichmentTest(TestCase):
    """RecipeItem returned by the API must include ingredient_avg_cost and ingredient_stock_total."""

    def setUp(self):
        User = get_user_model()
        self.user = User.objects.create_user(username="baker", password="pass")
        self.company = _company_with_user(self.user)
        self.user.current_company = self.company
        self.user.save()

        self.wh = _warehouse(self.company, self.user)
        self.flour = _product(self.company, self.user, "Mąka", unit="kg", avg_cost=Decimal("2.50"))
        self.bread = _product(self.company, self.user, "Chleb", unit="szt")
        _stock(self.company, self.flour, self.wh, Decimal("100"))

        self.recipe = Recipe.objects.create(
            company=self.company,
            product=self.bread,
            yield_quantity=Decimal("10"),
        )
        RecipeItem.objects.create(
            recipe=self.recipe,
            ingredient=self.flour,
            quantity=Decimal("1.5"),
            unit="kg",
        )

        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_recipe_item_includes_avg_cost_and_stock(self):
        resp = self.client.get("/api/production/recipes/")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        recipes = resp.json()
        self.assertEqual(len(recipes), 1)
        items = recipes[0]["items"]
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertEqual(item["ingredient_avg_cost"], "2.5000")
        self.assertEqual(float(item["ingredient_stock_total"]), 100.0)


class ProductionPlanningEndpointTest(TestCase):
    """GET /api/production/orders/planning/ returns aggregated demand for products with recipes."""

    def setUp(self):
        User = get_user_model()
        self.user = User.objects.create_user(username="plan_user", password="pass")
        self.company = _company_with_user(self.user)
        self.user.current_company = self.company
        self.user.save()

        from apps.customers.models import Customer
        self.customer = Customer.objects.create(
            company=self.company,
            user=self.user,
            name="Sklep A",
        )

        self.wh = _warehouse(self.company, self.user)
        self.flour = _product(self.company, self.user, "Mąka", unit="kg", avg_cost=Decimal("3.00"))
        self.bread = _product(self.company, self.user, "Chleb", unit="szt", avg_cost=None)

        # Recipe: 1 kg flour → 5 loaves
        self.recipe = Recipe.objects.create(
            company=self.company,
            product=self.bread,
            yield_quantity=Decimal("5"),
        )
        RecipeItem.objects.create(
            recipe=self.recipe,
            ingredient=self.flour,
            quantity=Decimal("1"),
            unit="kg",
        )

        # Stock: 10 loaves already in stock
        _stock(self.company, self.bread, self.wh, Decimal("10"))
        # Flour stock: 20 kg
        _stock(self.company, self.flour, self.wh, Decimal("20"))

        self.delivery_date = date.today() + timedelta(days=2)

        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_planning_returns_demand_for_product_with_recipe(self):
        # Order 30 loaves → shortfall = 30 - 10 = 20
        _order(
            self.company, self.user, self.customer,
            Order.STATUS_CONFIRMED, self.delivery_date,
            [(self.bread, 30)],
        )
        resp = self.client.get("/api/production/orders/planning/")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        data = resp.json()
        self.assertEqual(len(data), 1)
        item = data[0]
        self.assertEqual(item["product_id"], str(self.bread.uuid))
        self.assertEqual(Decimal(str(item["total_ordered"])), Decimal("30"))
        self.assertEqual(Decimal(str(item["stock_available"])), Decimal("10"))
        self.assertEqual(Decimal(str(item["shortfall"])), Decimal("20"))
        self.assertEqual(len(item["orders"]), 1)
        self.assertEqual(len(item["ingredients"]), 1)
        # Flour needed = 20 / 5 × 1 = 4 kg; stock = 20 kg → has_enough_stock=True
        ing = item["ingredients"][0]
        self.assertEqual(ing["ingredient_name"], "Mąka")
        self.assertEqual(Decimal(str(ing["quantity_needed"])), Decimal("4"))
        self.assertTrue(ing["has_enough_stock"])

    def test_planning_respects_date_filter(self):
        far_date = date.today() + timedelta(days=30)
        _order(
            self.company, self.user, self.customer,
            Order.STATUS_CONFIRMED, far_date,
            [(self.bread, 50)],
        )
        # Filter to next 7 days — order should not appear
        resp = self.client.get(
            "/api/production/orders/planning/",
            {"date_from": str(date.today()), "date_to": str(date.today() + timedelta(days=7))},
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertEqual(resp.json(), [])

    def test_planning_excludes_cancelled_orders(self):
        _order(
            self.company, self.user, self.customer,
            Order.STATUS_CANCELLED, self.delivery_date,
            [(self.bread, 50)],
        )
        resp = self.client.get("/api/production/orders/planning/")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertEqual(resp.json(), [])

    def test_planning_excludes_products_without_recipe(self):
        other = _product(self.company, self.user, "Bułka", unit="szt")
        _order(
            self.company, self.user, self.customer,
            Order.STATUS_CONFIRMED, self.delivery_date,
            [(other, 20)],
        )
        resp = self.client.get("/api/production/orders/planning/")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        # Only bread (which has a recipe) appears
        product_ids = [i["product_id"] for i in resp.json()]
        self.assertNotIn(str(other.uuid), product_ids)

    def test_planning_no_shortfall_when_stock_covers_demand(self):
        # Stock is 10, order is also 10 → shortfall = 0
        _order(
            self.company, self.user, self.customer,
            Order.STATUS_CONFIRMED, self.delivery_date,
            [(self.bread, 10)],
        )
        resp = self.client.get("/api/production/orders/planning/")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        data = resp.json()
        self.assertEqual(len(data), 1)
        self.assertEqual(Decimal(str(data[0]["shortfall"])), Decimal("0"))

    def test_planning_estimated_cost(self):
        # flour avg_cost=3.00, recipe: 1 kg flour → 5 loaves → cost/loaf = 3.00/5 = 0.60
        _order(
            self.company, self.user, self.customer,
            Order.STATUS_CONFIRMED, self.delivery_date,
            [(self.bread, 30)],
        )
        resp = self.client.get("/api/production/orders/planning/")
        data = resp.json()
        self.assertEqual(len(data), 1)
        unit_cost = Decimal(str(data[0]["estimated_unit_cost"]))
        self.assertAlmostEqual(float(unit_cost), 0.60, places=4)
        # shortfall=20, total_cost = 0.60 × 20 = 12.00
        total_cost = Decimal(str(data[0]["estimated_total_cost"]))
        self.assertAlmostEqual(float(total_cost), 12.00, places=2)


# ── Helpers shared by production mode tests ───────────────────────────────────

def _setup_production_base(test_case):
    """
    Sets up company, user, warehouse, materials, finished product, recipe, and stock.
    Returns namespace object with all references.
    """
    from types import SimpleNamespace
    User = get_user_model()
    ns = SimpleNamespace()
    ns.user = User.objects.create_user(username=f"prod_{User.objects.count()}", password="pass")
    ns.company = Company.objects.create(name=f"Firma {ns.user.username}")
    CompanyMembership.objects.create(user=ns.user, company=ns.company, role="admin", is_active=True)
    ns.user.current_company = ns.company
    ns.user.save()

    from apps.customers.models import Customer
    ns.customer = Customer.objects.create(company=ns.company, user=ns.user, name="Klient testowy")

    ns.wh = _warehouse(ns.company, ns.user)
    ns.flour = _product(ns.company, ns.user, "Mąka", unit="kg", avg_cost=Decimal("2.00"))
    ns.bread = _product(ns.company, ns.user, "Chleb", unit="szt", avg_cost=None)

    ns.recipe = Recipe.objects.create(
        company=ns.company,
        product=ns.bread,
        yield_quantity=Decimal("10"),
    )
    RecipeItem.objects.create(
        recipe=ns.recipe,
        ingredient=ns.flour,
        quantity=Decimal("1"),
        unit="kg",
    )

    # Flour in stock (enough for tests)
    _stock(ns.company, ns.flour, ns.wh, Decimal("100"))
    # Add a StockBatch so FIFO consumption works
    StockBatch.objects.create(
        company=ns.company,
        product=ns.flour,
        warehouse=ns.wh,
        batch_number="BATCH-1",
        received_date=date.today(),
        quantity_initial=Decimal("100"),
        quantity_remaining=Decimal("100"),
        unit_cost=Decimal("2.00"),
    )
    ns.flour.track_batches = True
    ns.flour.save(update_fields=["track_batches"])

    ns.client = APIClient()
    ns.client.force_authenticate(user=ns.user)
    return ns


class ProductionOrderLinkedModeTest(TestCase):
    """
    Tests for 'linked' production mode:
    - PRD linked to source orders via ProductionOrderSource
    - Per-order qty allocation respected
    - Validation: sum of linked qtys must not exceed qty_produced
    - Completion: OrderItem.quantity_produced updated per link.quantity
    - Surplus (qty_produced > sum_linked) is recorded as is_stock_production=True
    """

    def setUp(self):
        self.ns = _setup_production_base(self)
        ns = self.ns
        self.order1 = _order(
            ns.company, ns.user, ns.customer,
            Order.STATUS_CONFIRMED, date.today() + timedelta(days=1),
            [(ns.bread, 50)],
        )
        self.order2 = _order(
            ns.company, ns.user, ns.customer,
            Order.STATUS_CONFIRMED, date.today() + timedelta(days=2),
            [(ns.bread, 90)],
        )

    def _create_prd(self, qty_produced, source_orders=None, is_stock=False):
        payload = {
            "recipe": str(self.ns.recipe.uuid),
            "date": str(date.today()),
            "mode": "simple",
            "quantity_produced": qty_produced,
            "is_stock_production": is_stock,
        }
        if source_orders:
            payload["source_orders"] = source_orders
        return self.ns.client.post("/api/production/orders/", payload, format="json")

    def test_create_linked_to_one_order_full_qty(self):
        """PRD linked to one order with exact qty — no surplus."""
        resp = self._create_prd(
            qty_produced=50,
            source_orders=[{"order": str(self.order1.uuid), "quantity": 50}],
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.json())
        prd_id = resp.json()["id"]
        links = ProductionOrderSource.objects.filter(production_order__uuid=prd_id)
        self.assertEqual(links.count(), 1)
        self.assertEqual(links.first().quantity, Decimal("50"))

    def test_create_linked_to_two_orders_with_surplus(self):
        """PRD 180 szt., 2 orders (50+90=140), surplus=40 goes to stock."""
        resp = self._create_prd(
            qty_produced=180,
            source_orders=[
                {"order": str(self.order1.uuid), "quantity": 50},
                {"order": str(self.order2.uuid), "quantity": 90},
            ],
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.json())
        data = resp.json()
        prd_uuid = data["id"]
        links = ProductionOrderSource.objects.filter(production_order__uuid=prd_uuid)
        self.assertEqual(links.count(), 2)
        total_linked = sum(lnk.quantity for lnk in links)
        self.assertEqual(total_linked, Decimal("140"))
        # qty_produced=180, sum_linked=140 → surplus=40
        prd = ProductionOrder.objects.get(uuid=prd_uuid)
        # is_stock_production should be True (frontend sets it, we just trust the flag)
        # Backend doesn't auto-set it — it comes from the payload. Here we check links only.
        self.assertEqual(prd.quantity_produced, Decimal("180"))

    def test_validation_rejects_sum_exceeding_qty_produced(self):
        """sum(linked_qtys) > qty_produced → validation error."""
        resp = self._create_prd(
            qty_produced=100,
            source_orders=[
                {"order": str(self.order1.uuid), "quantity": 60},
                {"order": str(self.order2.uuid), "quantity": 60},  # 120 > 100
            ],
        )
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("source_orders", resp.json())

    def test_completion_updates_quantity_produced_per_order_link(self):
        """
        On PRD completion, each linked OrderItem.quantity_produced should be
        incremented by the link's quantity, NOT by the full PRD qty_produced.
        """
        # PRD: 180 szt., order1 gets 50, order2 gets 90
        resp = self._create_prd(
            qty_produced=180,
            source_orders=[
                {"order": str(self.order1.uuid), "quantity": 50},
                {"order": str(self.order2.uuid), "quantity": 90},
            ],
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED)
        prd_uuid = resp.json()["id"]

        # Complete the PRD
        complete_resp = self.ns.client.post(f"/api/production/orders/{prd_uuid}/complete/")
        self.assertEqual(complete_resp.status_code, status.HTTP_200_OK, complete_resp.json())

        # Check OrderItem.quantity_produced for order1 (should be 50, not 180)
        item1 = OrderItem.objects.get(order=self.order1, product=self.ns.bread)
        self.assertEqual(item1.quantity_produced, Decimal("50"))

        # Check OrderItem.quantity_produced for order2 (should be 90, not 180)
        item2 = OrderItem.objects.get(order=self.order2, product=self.ns.bread)
        self.assertEqual(item2.quantity_produced, Decimal("90"))

    def test_completion_creates_rw_and_pw(self):
        """PRD completion creates RW and PW documents."""
        resp = self._create_prd(
            qty_produced=50,
            source_orders=[{"order": str(self.order1.uuid), "quantity": 50}],
        )
        prd_uuid = resp.json()["id"]
        complete_resp = self.ns.client.post(f"/api/production/orders/{prd_uuid}/complete/")
        self.assertEqual(complete_resp.status_code, status.HTTP_200_OK)
        data = complete_resp.json()
        self.assertIsNotNone(data["rw_document"])
        self.assertIsNotNone(data["pw_document"])

    def test_completion_rw_linked_to_order_when_single_source(self):
        """When exactly 1 source order, RW and PW get FK to that order."""
        from apps.delivery.models import DeliveryDocument
        resp = self._create_prd(
            qty_produced=50,
            source_orders=[{"order": str(self.order1.uuid), "quantity": 50}],
        )
        prd_uuid = resp.json()["id"]
        self.ns.client.post(f"/api/production/orders/{prd_uuid}/complete/")
        prd = ProductionOrder.objects.get(uuid=prd_uuid)
        self.assertEqual(prd.rw_document.order_id, self.order1.id)

    def test_completion_rw_not_linked_when_multiple_sources(self):
        """When 2+ source orders, RW/PW have no FK to order."""
        from apps.delivery.models import DeliveryDocument
        resp = self._create_prd(
            qty_produced=140,
            source_orders=[
                {"order": str(self.order1.uuid), "quantity": 50},
                {"order": str(self.order2.uuid), "quantity": 90},
            ],
        )
        prd_uuid = resp.json()["id"]
        self.ns.client.post(f"/api/production/orders/{prd_uuid}/complete/")
        prd = ProductionOrder.objects.get(uuid=prd_uuid)
        self.assertIsNone(prd.rw_document.order_id)


class ProductionOrderStockModeTest(TestCase):
    """
    Tests for 'stock' production mode:
    - PRD created without source_orders (source_orders=[])
    - is_stock_production=True
    - Completion does NOT touch OrderItem.quantity_produced
    - PW adds finished goods to warehouse stock
    """

    def setUp(self):
        self.ns = _setup_production_base(self)
        ns = self.ns
        self.order = _order(
            ns.company, ns.user, ns.customer,
            Order.STATUS_CONFIRMED, date.today() + timedelta(days=1),
            [(ns.bread, 100)],
        )

    def test_create_stock_production_no_links(self):
        """Stock PRD — no source_orders, is_stock_production=True."""
        resp = self.ns.client.post("/api/production/orders/", {
            "recipe": str(self.ns.recipe.uuid),
            "date": str(date.today()),
            "mode": "simple",
            "quantity_produced": 50,
            "is_stock_production": True,
        }, format="json")
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.json())
        prd_uuid = resp.json()["id"]
        prd = ProductionOrder.objects.get(uuid=prd_uuid)
        self.assertTrue(prd.is_stock_production)
        self.assertEqual(ProductionOrderSource.objects.filter(production_order=prd).count(), 0)

    def test_completion_does_not_update_order_item_qty_produced(self):
        """Stock PRD completion should NOT increment OrderItem.quantity_produced."""
        resp = self.ns.client.post("/api/production/orders/", {
            "recipe": str(self.ns.recipe.uuid),
            "date": str(date.today()),
            "mode": "simple",
            "quantity_produced": 50,
            "is_stock_production": True,
        }, format="json")
        prd_uuid = resp.json()["id"]
        complete_resp = self.ns.client.post(f"/api/production/orders/{prd_uuid}/complete/")
        self.assertEqual(complete_resp.status_code, status.HTTP_200_OK)

        # quantity_produced on the order's OrderItem must remain 0
        item = OrderItem.objects.get(order=self.order, product=self.ns.bread)
        self.assertEqual(item.quantity_produced, Decimal("0"))

    def test_completion_adds_to_warehouse_stock(self):
        """Stock PRD completion adds finished goods to warehouse ProductStock."""
        resp = self.ns.client.post("/api/production/orders/", {
            "recipe": str(self.ns.recipe.uuid),
            "date": str(date.today()),
            "mode": "simple",
            "quantity_produced": 50,
            "is_stock_production": True,
        }, format="json")
        prd_uuid = resp.json()["id"]
        self.ns.client.post(f"/api/production/orders/{prd_uuid}/complete/")

        stock = ProductStock.objects.filter(
            company=self.ns.company,
            product=self.ns.bread,
            warehouse=self.ns.wh,
        ).first()
        self.assertIsNotNone(stock)
        self.assertEqual(stock.quantity_available, Decimal("50"))

    def test_completion_rw_has_no_order_fk(self):
        """Stock PRD completion — RW document should have no FK to any order."""
        resp = self.ns.client.post("/api/production/orders/", {
            "recipe": str(self.ns.recipe.uuid),
            "date": str(date.today()),
            "mode": "simple",
            "quantity_produced": 50,
            "is_stock_production": True,
        }, format="json")
        prd_uuid = resp.json()["id"]
        self.ns.client.post(f"/api/production/orders/{prd_uuid}/complete/")
        prd = ProductionOrder.objects.get(uuid=prd_uuid)
        self.assertIsNone(prd.rw_document.order_id)
        self.assertIsNone(prd.pw_document.order_id)
