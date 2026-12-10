import os
from pathlib import Path
import subprocess
import sys
from uuid import uuid4

os.environ.setdefault("DATABASE_URL", "sqlite://")

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.app import models
from backend.app.db import get_db
from backend.app.uniform_pilot import router
from backend.load_uniform_pilot_catalog import load_catalog


@pytest.fixture
def client_and_sessions(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'pilot.db'}",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    with engine.begin() as conn:
        conn.execute(text("""
            CREATE TABLE orders (
                id INTEGER PRIMARY KEY, code VARCHAR NOT NULL UNIQUE,
                client_name VARCHAR NOT NULL, title VARCHAR NOT NULL,
                description TEXT, status VARCHAR NOT NULL, delivery_method VARCHAR NOT NULL,
                due_date DATE, delivered_date DATE, ready_date DATE, abono_image_url VARCHAR
            )
        """))
        conn.execute(text("""
            CREATE TABLE productos (
                id INTEGER PRIMARY KEY, codigo VARCHAR, nombre VARCHAR NOT NULL,
                categoria_id INTEGER, descripcion TEXT, presentacion VARCHAR, precio_base INTEGER,
                requiere_cotizacion BOOLEAN NOT NULL, unidad_medida VARCHAR, tags TEXT,
                especificaciones JSON, activo BOOLEAN NOT NULL, created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL
            )
        """))
        conn.execute(text("""
            INSERT INTO productos
                (codigo, nombre, precio_base, requiere_cotizacion, especificaciones, activo, created_at, updated_at)
            VALUES ('SYN-M', 'Polera', 10000, 0, '{"uniform_pilot_size":"M"}', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        """))
    models.OrderItem.__table__.create(engine)
    models.OrderReceipt.__table__.create(engine)
    models.UniformSubmission.__table__.create(engine)
    sessions = sessionmaker(bind=engine)

    def assign_code(_mapper, _connection, order):
        order.code = "OT-TEST"

    event.listen(models.Order, "before_insert", assign_code)
    app = FastAPI()
    app.include_router(router)

    def override_db():
        with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    try:
        with TestClient(app) as client:
            yield client, sessions
    finally:
        event.remove(models.Order, "before_insert", assign_code)
        engine.dispose()


def test_deleted_order_cannot_be_replayed_or_recreated(client_and_sessions):
    client, sessions = client_and_sessions
    payload = {
        "request_id": str(uuid4()),
        "name": "Cliente Demo",
        "phone": "+56911112222",
        "items": [{"sku": "SYN-M", "quantity": 2}],
        "expected_total": 20000,
    }
    created = client.post("/uniform-pilot/orders", json=payload)
    assert created.status_code == 201
    assert client.post("/uniform-pilot/orders", json=payload).json() == created.json()

    with sessions() as session:
        order = session.query(models.Order).filter_by(code=created.json()["code"]).one()
        session.delete(order)
        session.commit()

    replay = client.post("/uniform-pilot/orders", json=payload)
    assert replay.status_code == 409
    assert "pedido original ya no existe" in replay.json()["detail"]
    conflict = client.post("/uniform-pilot/orders", json={**payload, "name": "Otra persona"})
    assert conflict.status_code == 409
    assert "identificador ya se usó con otro pedido" in conflict.json()["detail"]
    with sessions() as session:
        assert session.query(models.Order).count() == 0
        assert session.query(models.UniformSubmission).count() == 1


def test_catalog_load_is_repeatable_and_order_preserves_xxxl(client_and_sessions):
    client, sessions = client_and_sessions
    engine = sessions.kw["bind"]
    with engine.begin() as connection:
        connection.execute(text("""
            UPDATE productos SET codigo = 'DEMO-M', nombre = 'Polera Demo',
                especificaciones = '{"uniform_pilot_size":"M","other":"preserved"}'
            WHERE codigo = 'SYN-M'
        """))
    command = [
        sys.executable, str(Path(__file__).with_name("load_uniform_pilot_catalog.py")),
        "--database-url", engine.url.render_as_string(hide_password=False),
    ]
    subprocess.run(command, check=True, capture_output=True, text=True)
    with sessions() as session:
        original_ids = {product.codigo: product.id for product in session.query(models.Producto)}
        product = session.query(models.Producto).filter_by(codigo="SF-CIERRE-XXXL").one()
        product.precio_base = 1
        product.especificaciones = {**product.especificaciones, "other": "preserved"}
        session.commit()
    subprocess.run(command, check=True, capture_output=True, text=True)

    variants = client.get("/uniform-pilot/catalog").json()
    sizes = {"4", "6", "8", "10", "12", "14", "16", "XS", "S", "M", "L", "XL", "XXL", "XXXL"}
    prices = {
        "Polerón": 35900,
        "Pantalón Buzo": 18900,
        "Polera Piqué": 18900,
        "Polera Deportiva": 18900,
        "Polera Cultura ML": 17900,
        "Polera Cultura MC": 16900,
        "Polerón con Cierre": 36900,
    }
    assert len(variants) == 98
    assert len({variant["sku"] for variant in variants}) == 98
    assert {(v["garment"], v["size"], v["unit_price"]) for v in variants} == {
        (name, size, price) for name, price in prices.items() for size in sizes
    }
    with sessions() as session:
        demo = session.query(models.Producto).filter_by(codigo="DEMO-M").one()
        assert demo.activo
        assert demo.especificaciones == {"other": "preserved"}
        assert session.query(models.Producto).count() == 99
        assert {product.codigo: product.id for product in session.query(models.Producto)} == original_ids
        assert session.query(models.Producto).filter_by(codigo="SF-CIERRE-XXXL").one().especificaciones["other"] == "preserved"

    variant = next(v for v in variants if v["garment"] == "Polerón con Cierre" and v["size"] == "XXXL")
    response = client.post("/uniform-pilot/orders", json={
        "request_id": str(uuid4()),
        "name": "Cliente",
        "phone": "+56911112222",
        "items": [{"sku": variant["sku"], "quantity": 2}],
        "expected_total": 73800,
    })
    assert response.status_code == 201
    assert response.json()["total_price"] == 73800
    with sessions() as session:
        item = session.query(models.OrderItem).one()
        assert item.uniform_variant == {"sku": variant["sku"], "garment": "Polerón con Cierre", "size": "XXXL"}
        assert item.description == "Polerón con Cierre · Talla XXXL"
        assert item.price == 73800
        assert item.quantity == 2


@pytest.mark.parametrize("collision", [True, False])
def test_catalog_load_refuses_conflicts_without_partial_changes(client_and_sessions, collision):
    _, sessions = client_and_sessions
    engine = sessions.kw["bind"]
    with engine.begin() as connection:
        connection.execute(text("""
            INSERT INTO productos
                (codigo, nombre, precio_base, requiere_cotizacion, especificaciones, activo, created_at, updated_at)
            VALUES ('DEMO-M', 'Polera Demo', 10000, 0,
                    '{"uniform_pilot_size":"M","other":"preserved"}', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        """))
        if collision:
            connection.execute(text("UPDATE productos SET codigo = 'SF-POL-4' WHERE codigo = 'SYN-M'"))
    with pytest.raises(ValueError):
        with engine.begin() as connection:
            load_catalog(connection)
    with sessions() as session:
        assert session.query(models.Producto).count() == 2
        assert session.query(models.Producto).filter_by(codigo="DEMO-M").one().especificaciones == {
            "uniform_pilot_size": "M", "other": "preserved"
        }
