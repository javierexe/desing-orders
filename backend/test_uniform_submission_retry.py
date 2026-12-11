import os
import json
from hashlib import sha256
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
            VALUES ('SYN-M', 'Polera', 10000, 0,
                    '{"uniform_pilot_size":"M","uniform_school":"san-francisco",
                      "uniform_garment":"Polera","uniform_sleeve":"","uniform_color":""}',
                    1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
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
        "school": "san-francisco",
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


def test_catalog_load_is_repeatable_and_preserves_legacy_variants(client_and_sessions):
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
        product = session.query(models.Producto).filter_by(codigo="SF-CIERRE-XL").one()
        product.precio_base = 1
        product.especificaciones = {**product.especificaciones, "other": "preserved"}
        session.commit()
    subprocess.run(command, check=True, capture_output=True, text=True)

    variants = client.get("/uniform-pilot/catalog").json()
    assert len(variants) == 94
    assert len({variant["sku"] for variant in variants}) == 94
    assert all(v["size"] != "XXXL" for v in variants)
    with sessions() as session:
        demo = session.query(models.Producto).filter_by(codigo="DEMO-M").one()
        assert demo.activo
        assert demo.especificaciones == {"uniform_pilot_size": "M", "other": "preserved"}
        assert session.query(models.Producto).count() == 95
        assert {product.codigo: product.id for product in session.query(models.Producto)} == original_ids
        assert session.query(models.Producto).filter_by(codigo="SF-CIERRE-XL").one().especificaciones["other"] == "preserved"

    variant = next(v for v in variants if v["garment"] == "Polerón con Cierre" and v["size"] == "XL")
    response = client.post("/uniform-pilot/orders", json={
        "request_id": str(uuid4()),
        "school": "san-francisco",
        "name": "Cliente",
        "phone": "+56911112222",
        "items": [{"sku": variant["sku"], "quantity": 2}],
        "expected_total": 75800,
    })
    assert response.status_code == 201
    assert response.json()["total_price"] == 75800
    with sessions() as session:
        item = session.query(models.OrderItem).one()
        assert item.uniform_variant == {k: v for k, v in variant.items() if k != "unit_price"}
        assert item.description == "Polerón con Cierre · Talla XL"
        assert item.price == 75800
        assert item.quantity == 2


def test_catalog_load_refuses_conflicts_without_partial_changes(client_and_sessions):
    _, sessions = client_and_sessions
    engine = sessions.kw["bind"]
    with engine.begin() as connection:
        connection.execute(text("""
            INSERT INTO productos
                (codigo, nombre, precio_base, requiere_cotizacion, especificaciones, activo, created_at, updated_at)
            VALUES ('DEMO-M', 'Polera Demo', 10000, 0,
                    '{"uniform_pilot_size":"M","other":"preserved"}', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        """))
        connection.execute(text("UPDATE productos SET codigo = 'SF-POL-4' WHERE codigo = 'SYN-M'"))
    with pytest.raises(ValueError):
        with engine.begin() as connection:
            load_catalog(connection)
    with sessions() as session:
        assert session.query(models.Producto).count() == 2
        assert session.query(models.Producto).filter_by(codigo="DEMO-M").one().especificaciones == {
            "uniform_pilot_size": "M", "other": "preserved"
        }


def test_catalog_load_refuses_unmanaged_active_school_variants(client_and_sessions):
    _, sessions = client_and_sessions
    with pytest.raises(ValueError, match="Unexpected active school SKU SYN-M"):
        with sessions.kw["bind"].begin() as connection:
            load_catalog(connection)
    with sessions() as session:
        assert session.query(models.Producto).count() == 1


def test_catalog_load_refuses_reinterpreting_an_existing_sku(client_and_sessions):
    _, sessions = client_and_sessions
    with sessions() as session:
        product = session.query(models.Producto).filter_by(codigo="SYN-M").one()
        product.codigo = "SF-POL-4"
        product.nombre = "Polerón"
        product.especificaciones = {"uniform_pilot_catalog": "san-francisco-v1", "uniform_pilot_size": "M"}
        session.commit()
    with pytest.raises(ValueError, match="conflicting variant metadata"):
        with sessions.kw["bind"].begin() as connection:
            load_catalog(connection)
    with sessions() as session:
        assert session.query(models.Producto).count() == 1
        assert session.query(models.Producto).one().especificaciones["uniform_pilot_size"] == "M"


def test_catalog_combinations_prices_and_dry_run(client_and_sessions):
    client, sessions = client_and_sessions
    engine = sessions.kw["bind"]
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM productos WHERE codigo = 'SYN-M'"))
    with engine.begin() as connection:
        counts = load_catalog(connection, dry_run=True)
        assert counts["created"] == 94
    with sessions() as session:
        assert session.query(models.Producto).count() == 0
    with engine.begin() as connection:
        load_catalog(connection)
    with engine.begin() as connection:
        assert load_catalog(connection) == {"created": 0, "updated": 0, "deactivated": 0}
    variants = client.get("/uniform-pilot/catalog?school=san-francisco").json()
    hoodie = {**dict.fromkeys(("4", "6", "8"), 32900),
              **dict.fromkeys(("10", "12", "14", "16"), 34900),
              **dict.fromkeys(("XS", "S", "M", "L", "XL"), 35900)}
    trousers = {**dict.fromkeys(("4", "6", "8", "10"), 17900),
                **dict.fromkeys(("12", "14", "16", "XS", "S", "M"), 18900),
                **dict.fromkeys(("L", "XL"), 19900)}
    shirts = {**dict.fromkeys(("4", "6", "8", "10"), 17900),
              **dict.fromkeys(("12", "S", "M"), 18900),
              **dict.fromkeys(("L", "XL", "XXL"), 19900)}
    pique = {**dict.fromkeys(("4", "6", "8", "10"), 18900),
             **dict.fromkeys(("12", "S", "M", "L", "XL"), 19000)}
    expected = set()
    for garment, prices, sleeves, colors in (
        ("Polerón", hoodie, [""], [""]),
        ("Polerón con Cierre", {s: p + 2000 for s, p in hoodie.items()}, [""], [""]),
        ("Pantalón Buzo", trousers, [""], [""]),
        ("Polera Deportiva", shirts, ["corta", "larga"], [""]),
        ("Polera Cultura", shirts, ["corta", "larga"], [""]),
        ("Polera Piqué", pique, [""], ["azul", "blanca"]),
    ):
        expected.update((garment, size, sleeve, color, price)
                        for size, price in prices.items() for sleeve in sleeves for color in colors)
    assert {(v["garment"], v["size"], v["sleeve"], v["color"], v["unit_price"]) for v in variants} == expected


def test_school_price_and_duplicate_validation(client_and_sessions):
    client, sessions = client_and_sessions
    with sessions.kw["bind"].begin() as connection:
        connection.execute(text("UPDATE productos SET activo = 0 WHERE codigo = 'SYN-M'"))
        load_catalog(connection)
    with sessions() as session:
        session.add(models.Producto(codigo="OTHER-M", nombre="Polerón", precio_base=32900,
            activo=True, requiere_cotizacion=False,
            especificaciones={"uniform_pilot_size": "M", "uniform_school": "otra",
                              "uniform_garment": "Polerón", "uniform_sleeve": "", "uniform_color": ""}))
        session.commit()
    payload = {"request_id": str(uuid4()), "school": "san-francisco", "name": "Cliente",
               "phone": "+56911112222", "items": [{"sku": "SF-POL-4", "quantity": 1}],
               "expected_total": 32900}
    assert client.post("/uniform-pilot/orders", json={**payload, "expected_total": 1}).status_code == 409
    assert client.post("/uniform-pilot/orders", json={**payload, "school": "otra"}).status_code == 409
    assert client.post("/uniform-pilot/orders", json={**payload, "items": payload["items"] * 2}).status_code == 422
    mixed = [*payload["items"], {"sku": "OTHER-M", "quantity": 1}]
    assert client.post("/uniform-pilot/orders", json={**payload, "items": mixed, "expected_total": 65800}).status_code == 409
    assert [v["sku"] for v in client.get("/uniform-pilot/catalog?school=otra").json()] == ["OTHER-M"]
    assert client.post("/uniform-pilot/orders", json=payload).status_code == 201


def test_update_deactivates_ambiguous_legacy_skus_without_touching_orders(client_and_sessions):
    _, sessions = client_and_sessions
    with sessions() as session:
        session.query(models.Producto).filter_by(codigo="SYN-M").one().activo = False
        for sku, name in (("SF-DEP-M", "Polera Deportiva"), ("SF-PIQUE-M", "Polera Piqué"),
                          ("SF-POL-M", "Polerón"), ("SF-POL-XXXL", "Polerón")):
            session.add(models.Producto(codigo=sku, nombre=name, precio_base=10000, activo=True,
                requiere_cotizacion=False,
                especificaciones={"uniform_pilot_catalog": "san-francisco-v1", "uniform_pilot_size": sku.split("-")[-1]}))
        order = models.Order(code="OT-LEGACY", client_name="Cliente", title="Uniformes",
            status="recibido", delivery_method="retiro",
            items=[models.OrderItem(description="Polera Deportiva · Talla M", quantity=2, price=20000,
                paid_amount=5000, uniform_variant={"sku": "SF-DEP-M", "garment": "Polera Deportiva", "size": "M"})])
        session.add(order)
        session.commit()
        ids = {p.codigo: p.id for p in session.query(models.Producto)}
    with sessions.kw["bind"].begin() as connection:
        load_catalog(connection)
    with sessions() as session:
        products = {p.codigo: p for p in session.query(models.Producto)}
        for sku in ("SF-DEP-M", "SF-PIQUE-M", "SF-POL-XXXL"):
            assert not products[sku].activo
            assert products[sku].id == ids[sku]
            assert "uniform_sleeve" not in products[sku].especificaciones
            assert "uniform_color" not in products[sku].especificaciones
        assert products["SF-POL-M"].id == ids["SF-POL-M"]
        item = session.query(models.OrderItem).one()
        assert (item.price, item.paid_amount, item.uniform_variant) == (
            20000, 5000, {"sku": "SF-DEP-M", "garment": "Polera Deportiva", "size": "M"})


def test_historical_replay_does_not_require_active_catalog(client_and_sessions):
    client, sessions = client_and_sessions
    request_id = str(uuid4())
    payload = {"name": "Cliente", "phone": "+56911112222",
               "items": [{"sku": "OLD", "quantity": 1}], "expected_total": 10000}
    fingerprint = sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
    with sessions() as session:
        session.add(models.Order(code="OT-OLD", client_name="Cliente", title="Uniformes",
                                 status="pre-pedido", delivery_method="retiro"))
        session.add(models.UniformSubmission(request_id=request_id, fingerprint=fingerprint,
                                             order_code="OT-TEST", total_price=10000))
        session.commit()
    response = client.post("/uniform-pilot/orders", json={**payload, "request_id": request_id})
    assert response.status_code == 200
    assert response.json() == {"code": "OT-TEST", "total_price": 10000}


def test_unconfirmed_legacy_payload_is_scoped_to_san_francisco(client_and_sessions):
    client, _ = client_and_sessions
    response = client.post("/uniform-pilot/orders", json={
        "request_id": str(uuid4()), "name": "Cliente", "phone": "+56911112222",
        "items": [{"sku": "SYN-M", "quantity": 1}], "expected_total": 10000,
    })
    assert response.status_code == 201
