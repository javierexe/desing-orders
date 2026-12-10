import os
from copy import deepcopy

had_database_url = "DATABASE_URL" in os.environ
os.environ.setdefault("DATABASE_URL", "sqlite://")

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.app import models
from backend.app.db import get_db
from backend.app.main import app
from backend.app.auth import require_staff

if not had_database_url:
    os.environ.pop("DATABASE_URL")


@pytest.fixture
def client():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    with engine.begin() as connection:
        connection.execute(text("""
            CREATE TABLE orders (
                id INTEGER PRIMARY KEY, code VARCHAR NOT NULL UNIQUE,
                client_name VARCHAR NOT NULL, title VARCHAR NOT NULL,
                description TEXT, status VARCHAR NOT NULL, delivery_method VARCHAR NOT NULL,
                due_date DATE, delivered_date DATE, ready_date DATE, abono_image_url VARCHAR
            )
        """))
    models.OrderItem.__table__.create(engine)
    models.OrderReceipt.__table__.create(engine)
    session_factory = sessionmaker(bind=engine, expire_on_commit=False)
    with session_factory() as session:
        session.add_all([
            models.Order(
                code="OT-PILOT", client_name="Cliente", title="Uniformes",
                status="pre-pedido", delivery_method="retiro",
                items=[
                    models.OrderItem(description="Polerón · Talla M", quantity=2, price=20000,
                                     paid_amount=0, uniform_variant={"sku": "M", "garment": "Polerón", "size": "M"}),
                    models.OrderItem(description="Polera · Talla S", quantity=1, price=5000,
                                     paid_amount=0, uniform_variant={"sku": "S", "garment": "Polera", "size": "S"}),
                ],
            ),
            models.Order(
                code="OT-STANDARD", client_name="Cliente", title="Estándar",
                status="recibido", delivery_method="retiro",
                items=[models.OrderItem(description="Producto", quantity=1, price=1000, paid_amount=0)],
            ),
        ])
        session.commit()

    def override_db():
        with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[require_staff] = lambda: "test-staff"
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.pop(get_db, None)
    app.dependency_overrides.pop(require_staff, None)
    engine.dispose()


def order(client, code):
    return next(item for item in client.get("/orders").json() if item["code"] == code)


def test_uniform_payment_and_status_preserve_line_identity(client):
    original = order(client, "OT-PILOT")
    items = original["items"]
    items[0]["paid_amount"] = 2000
    response = client.patch("/orders/OT-PILOT", json={"items": items})
    assert response.status_code == 200
    updated = response.json()
    assert updated["status"] == "recibido"
    assert updated["total_paid"] == 2000
    assert {i["id"]: i["uniform_variant"] for i in updated["items"]} == {
        i["id"]: i["uniform_variant"] for i in items
    }
    assert client.patch("/orders/OT-PILOT", json={"status": "listo"}).status_code == 200
    assert order(client, "OT-PILOT")["status"] == "listo"


def test_uniform_partial_line_update_preserves_omitted_fields(client):
    original = order(client, "OT-PILOT")
    response = client.patch("/orders/OT-PILOT", json={"items": [
        {"id": item["id"], "description": item["description"], "paid_amount": 100}
        for item in original["items"]
    ]})
    assert response.status_code == 200
    before = {item["id"]: item for item in original["items"]}
    for item in response.json()["items"]:
        assert item["quantity"] == before[item["id"]]["quantity"]
        assert item["price"] == before[item["id"]]["price"]
        assert item["uniform_variant"] == before[item["id"]]["uniform_variant"]
        assert item["paid_amount"] == 100


@pytest.mark.parametrize("change", ["description", "quantity", "price", "variant", "add", "remove", "clone", "duplicate_id", "missing_id"])
def test_uniform_line_changes_are_rejected_atomically(client, change):
    before = order(client, "OT-PILOT")
    items = deepcopy(before["items"])
    if change == "description":
        items[0]["description"] = "Otra prenda"
    elif change == "quantity":
        items[0]["quantity"] += 1
    elif change == "price":
        items[0]["price"] += 1
    elif change == "variant":
        items[0]["uniform_variant"]["size"] = "XL"
    elif change == "add":
        items.append({"description": "Nueva", "quantity": 1, "price": 1000})
    elif change == "remove":
        items.pop()
    elif change == "clone":
        items.append({**items[0], "id": None})
    elif change == "duplicate_id":
        items[1]["id"] = items[0]["id"]
    else:
        items[0].pop("id")
    response = client.patch("/orders/OT-PILOT", json={"status": "listo", "items": items})
    assert response.status_code == 422
    after = order(client, "OT-PILOT")
    assert after["status"] == "pre-pedido"
    assert {i["id"]: i for i in after["items"]} == {i["id"]: i for i in before["items"]}


def test_standard_order_lines_remain_editable(client):
    response = client.patch("/orders/OT-STANDARD", json={"items": [
        {"description": "Producto modificado", "quantity": 3, "price": 3000, "paid_amount": 500},
        {"description": "Nuevo", "quantity": 1, "price": 2000, "paid_amount": 0},
    ]})
    assert response.status_code == 200
    assert [(item["description"], item["quantity"], item["price"]) for item in response.json()["items"]] == [
        ("Producto modificado", 3, 3000), ("Nuevo", 1, 2000)
    ]
