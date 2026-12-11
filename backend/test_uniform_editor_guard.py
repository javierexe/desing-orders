import os
from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
from threading import Event, get_ident
from time import monotonic, sleep
from uuid import uuid4

had_database_url = "DATABASE_URL" in os.environ
os.environ.setdefault("DATABASE_URL", "sqlite://")

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import make_url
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
        connection.execute(text("""
            CREATE TABLE productos (
                id INTEGER PRIMARY KEY, codigo VARCHAR, nombre VARCHAR NOT NULL,
                categoria_id INTEGER, descripcion TEXT, presentacion VARCHAR, precio_base INTEGER,
                requiere_cotizacion BOOLEAN NOT NULL, unidad_medida VARCHAR, tags TEXT,
                especificaciones JSON, activo BOOLEAN NOT NULL, created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL
            )
        """))
        connection.execute(text("""
            INSERT INTO productos
                (codigo, nombre, precio_base, requiere_cotizacion, especificaciones, activo, created_at, updated_at)
            VALUES
                ('M', 'Polerón', 13000, 0, '{"uniform_pilot_size":"M"}', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
                ('S', 'Polera', 5000, 0, '{"uniform_pilot_size":"S"}', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
                ('XL', 'Polerón con Cierre', 15000, 0, '{"uniform_pilot_size":"XL"}', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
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
            models.Order(
                code="OT-MIXED", client_name="Cliente", title="Mixto",
                status="recibido", delivery_method="retiro",
                items=[
                    models.OrderItem(description="Polerón · Talla M", quantity=2, price=20000,
                                     paid_amount=0, uniform_variant={"sku": "M", "garment": "Polerón", "size": "M"}),
                    models.OrderItem(description="Producto", quantity=1, price=1000, paid_amount=500),
                ],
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
    result = next(item for item in client.get("/orders").json() if item["code"] == code)
    result["items"].sort(key=lambda item: item["id"])
    return result


def set_uniform_status(client, status):
    revision = order(client, "OT-PILOT")["uniform_revision"]
    return client.patch("/orders/OT-PILOT", json={"status": status, "uniform_revision": revision})


def test_uniform_payment_and_status_preserve_line_identity(client):
    original = order(client, "OT-PILOT")
    items = original["items"]
    items[0]["paid_amount"] = 2000
    response = client.patch("/orders/OT-PILOT", json={"items": items, "uniform_revision": original["uniform_revision"]})
    assert response.status_code == 200
    updated = response.json()
    assert updated["status"] == "recibido"
    assert updated["total_paid"] == 2000
    assert {i["id"]: i["uniform_variant"] for i in updated["items"]} == {
        i["id"]: i["uniform_variant"] for i in items
    }
    assert set_uniform_status(client, "listo").status_code == 200
    assert order(client, "OT-PILOT")["status"] == "listo"


def test_uniform_partial_line_update_preserves_omitted_fields(client):
    original = order(client, "OT-PILOT")
    response = client.patch("/orders/OT-PILOT", json={"items": [
        {"id": item["id"], "description": item["description"], "paid_amount": 100}
        for item in original["items"]
    ], "uniform_revision": original["uniform_revision"]})
    assert response.status_code == 200
    before = {item["id"]: item for item in original["items"]}
    for item in response.json()["items"]:
        assert item["quantity"] == before[item["id"]]["quantity"]
        assert item["price"] == before[item["id"]]["price"]
        assert item["uniform_variant"] == before[item["id"]]["uniform_variant"]
        assert item["paid_amount"] == 100


@pytest.mark.parametrize("change", ["description", "price", "variant", "add", "clone", "duplicate_id", "missing_id"])
def test_uniform_line_changes_are_rejected_atomically(client, change):
    before = order(client, "OT-PILOT")
    items = deepcopy(before["items"])
    if change == "description":
        items[0]["description"] = "Otra prenda"
    elif change == "price":
        items[0]["price"] += 1
    elif change == "variant":
        items[0]["uniform_variant"]["size"] = "XL"
    elif change == "add":
        items.append({"description": "Nueva", "quantity": 1, "price": 1000})
    elif change == "clone":
        items.append({**items[0], "id": None})
    elif change == "duplicate_id":
        items[1]["id"] = items[0]["id"]
    else:
        items[0].pop("id")
    response = client.patch("/orders/OT-PILOT", json={
        "status": "listo", "items": items, "uniform_revision": before["uniform_revision"],
    })
    assert response.status_code in (409, 422)
    after = order(client, "OT-PILOT")
    assert after["status"] == "pre-pedido"
    assert {i["id"]: i for i in after["items"]} == {i["id"]: i for i in before["items"]}


def test_catalog_is_available_to_staff_without_public_pilot_flag(client):
    response = client.get("/uniform-catalog")
    assert response.status_code == 200
    assert {item["sku"] for item in response.json()} == {"M", "S", "XL"}


def test_editor_rejects_replacing_entire_order_with_another_school(client):
    dependency = app.dependency_overrides[get_db]()
    session = next(dependency)
    try:
        session.add(models.Producto(
            codigo="OTHER-M", nombre="Polerón", precio_base=12000, activo=True,
            requiere_cotizacion=False,
            especificaciones={"uniform_pilot_size": "M", "uniform_school": "otra",
                              "uniform_garment": "Polerón", "uniform_sleeve": "", "uniform_color": ""},
        ))
        session.commit()
    finally:
        dependency.close()
    before = order(client, "OT-PILOT")
    response = client.patch("/orders/OT-PILOT", json={
        "uniform_revision": before["uniform_revision"],
        "items": [{"description": "Polerón · Talla M", "quantity": 1, "price": 12000,
                   "paid_amount": 0, "uniform_variant": {
                       "sku": "OTHER-M", "school": "otra", "garment": "Polerón",
                       "sleeve": "", "color": "", "size": "M"}}],
    })
    assert response.status_code == 422
    assert order(client, "OT-PILOT")["items"] == before["items"]


def test_uniform_quantity_preserves_original_price_and_addition_uses_catalog(client):
    before = order(client, "OT-PILOT")
    items = deepcopy(before["items"])
    items[0]["quantity"] = 3
    items[0]["price"] = 30000
    items.append({
        "description": "Polerón con Cierre · Talla XL", "quantity": 2, "price": 30000,
        "paid_amount": 0, "uniform_variant": {"sku": "XL", "garment": "Polerón con Cierre", "size": "XL"},
    })
    response = client.patch("/orders/OT-PILOT", json={"items": items, "uniform_revision": before["uniform_revision"]})
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["total_price"] == 65000
    assert next(item for item in updated["items"] if item["id"] == items[0]["id"])["price"] == 30000
    assert updated["uniform_revision"] != before["uniform_revision"]


def test_size_change_uses_new_price_and_preserves_payment(client):
    before = order(client, "OT-PILOT")
    items = before["items"]
    items[0]["paid_amount"] = 12000
    paid = client.patch("/orders/OT-PILOT", json={"items": items, "uniform_revision": before["uniform_revision"]}).json()
    paid["items"].sort(key=lambda item: item["id"])
    items = paid["items"]
    items[0].update(description="Polerón con Cierre · Talla XL", price=30000,
                    uniform_variant={"sku": "XL", "garment": "Polerón con Cierre", "size": "XL"})
    response = client.patch("/orders/OT-PILOT", json={"items": items, "uniform_revision": paid["uniform_revision"]})
    assert response.status_code == 200, response.text
    line = next(item for item in response.json()["items"] if item["id"] == items[0]["id"])
    assert (line["price"], line["paid_amount"], line["uniform_variant"]["sku"]) == (30000, 12000, "XL")


def test_new_variant_description_is_derived_from_catalog(client):
    before = order(client, "OT-PILOT")
    items = deepcopy(before["items"])
    items.append({
        "description": "Descripción incorrecta", "quantity": 1, "price": 15000,
        "uniform_variant": {"sku": "XL", "garment": "Polerón con Cierre", "size": "XL"},
    })
    response = client.patch("/orders/OT-PILOT", json={"items": items, "uniform_revision": before["uniform_revision"]})
    assert response.status_code == 200
    line = next(item for item in response.json()["items"] if item["uniform_variant"]["sku"] == "XL")
    assert line["description"] == "Polerón con Cierre · Talla XL"


@pytest.mark.parametrize("change", ["remove_paid", "below_paid", "empty", "duplicate_sku", "invalid_sku", "stale_price", "foreign_id"])
def test_invalid_uniform_edits_are_atomic(client, change):
    before = order(client, "OT-PILOT")
    items = before["items"]
    items[0]["paid_amount"] = 12000
    before = client.patch("/orders/OT-PILOT", json={"items": items, "uniform_revision": before["uniform_revision"]}).json()
    before["items"].sort(key=lambda item: item["id"])
    items = deepcopy(before["items"])
    if change == "remove_paid":
        items.pop(0)
    elif change == "below_paid":
        items[0]["quantity"] = 1
        items[0]["price"] = 10000
        items[0]["paid_amount"] = 0
    elif change == "empty":
        items = []
    elif change == "duplicate_sku":
        items.append({**items[1], "id": None})
    elif change == "invalid_sku":
        items[1]["uniform_variant"] = {"sku": "BAD", "garment": "Falsa", "size": "M"}
        items[1]["description"] = "Falsa · Talla M"
    elif change == "stale_price":
        items.append({"description": "Polerón con Cierre · Talla XL", "quantity": 1, "price": 1,
                      "uniform_variant": {"sku": "XL", "garment": "Polerón con Cierre", "size": "XL"}})
    else:
        items[0]["id"] = 99999
    response = client.patch("/orders/OT-PILOT", json={
        "status": "listo", "items": items, "uniform_revision": before["uniform_revision"],
    })
    assert response.status_code in (409, 422)
    after = order(client, "OT-PILOT")
    assert after["status"] == before["status"]
    assert after["items"] == before["items"]


@pytest.mark.parametrize("status,confirmed,expected", [
    ("pre-pedido", False, 200), ("recibido", False, 200),
    ("diseño", False, 422), ("producción", False, 422),
    ("diseño", True, 200), ("producción", True, 200),
    ("listo", True, 422), ("entregado", True, 422),
])
def test_uniform_status_policy(client, status, confirmed, expected):
    assert set_uniform_status(client, status).status_code == 200
    before = order(client, "OT-PILOT")
    items = before["items"]
    items.pop()
    response = client.patch("/orders/OT-PILOT", json={
        "items": items, "uniform_revision": before["uniform_revision"], "uniform_edit_confirmed": confirmed,
    })
    assert response.status_code == expected, response.text


def test_stale_edit_cannot_overwrite_payment_or_status(client):
    before = order(client, "OT-PILOT")
    stale = deepcopy(before["items"])
    stale[0]["quantity"] = 3
    stale[0]["price"] = 30000
    other = deepcopy(before["items"])
    other[0]["paid_amount"] = 1000
    assert client.patch("/orders/OT-PILOT", json={"items": other, "uniform_revision": before["uniform_revision"]}).status_code == 200
    response = client.patch("/orders/OT-PILOT", json={"items": stale, "uniform_revision": before["uniform_revision"]})
    assert response.status_code == 409
    assert order(client, "OT-PILOT")["total_paid"] == 1000
    assert client.patch("/orders/OT-PILOT", json={"items": stale}).status_code == 409


@pytest.mark.parametrize("quantity", [True, 1.5, "2", 0, 100])
def test_uniform_quantity_must_be_a_valid_integer(client, quantity):
    before = order(client, "OT-PILOT")
    items = deepcopy(before["items"])
    items[0]["quantity"] = quantity
    response = client.patch("/orders/OT-PILOT", json={"items": items, "uniform_revision": before["uniform_revision"]})
    assert response.status_code == 422
    assert order(client, "OT-PILOT")["items"] == before["items"]


def test_payment_only_still_works_after_delivery(client):
    assert set_uniform_status(client, "entregado").status_code == 200
    before = order(client, "OT-PILOT")
    items = deepcopy(before["items"])
    items[0]["paid_amount"] = 1000
    response = client.patch("/orders/OT-PILOT", json={"items": items, "uniform_revision": before["uniform_revision"]})
    assert response.status_code == 200
    assert response.json()["total_paid"] == 1000


@pytest.mark.parametrize("status,confirmed,expected", [
    ("diseño", False, 422), ("producción", True, 200), ("listo", True, 422),
])
def test_uniform_item_date_follows_status_policy(client, status, confirmed, expected):
    assert set_uniform_status(client, status).status_code == 200
    before = order(client, "OT-PILOT")
    items = deepcopy(before["items"])
    items[0]["due_date"] = "2099-12-10"
    response = client.patch("/orders/OT-PILOT", json={
        "items": items, "uniform_revision": before["uniform_revision"], "uniform_edit_confirmed": confirmed,
    })
    assert response.status_code == expected


def test_uniform_order_cannot_be_emptied_without_payments(client):
    before = order(client, "OT-PILOT")
    response = client.patch("/orders/OT-PILOT", json={
        "items": [], "uniform_revision": before["uniform_revision"],
    })
    assert response.status_code == 422
    assert order(client, "OT-PILOT")["items"] == before["items"]


def test_mixed_order_structural_edits_cannot_reduce_other_line_payments(client):
    before = order(client, "OT-MIXED")
    items = deepcopy(before["items"])
    items[0].update(quantity=3, price=30000)
    items[1]["paid_amount"] = 0
    result = client.patch("/orders/OT-MIXED", json={
        "items": items, "uniform_revision": before["uniform_revision"],
    })
    assert result.status_code == 422
    assert order(client, "OT-MIXED")["items"] == before["items"]
    items[0] = before["items"][0]
    result = client.patch("/orders/OT-MIXED", json={
        "items": items, "uniform_revision": before["uniform_revision"],
    })
    assert result.status_code == 200
    assert result.json()["total_paid"] == 0


@pytest.mark.parametrize("change", [{"status": "listo"}, {"title": "Otro"}, {"abono_image_url": ""}])
def test_uniform_metadata_and_status_require_current_revision(client, change):
    before = order(client, "OT-PILOT")
    assert client.patch("/orders/OT-PILOT", json=change).status_code == 409
    assert client.patch("/orders/OT-PILOT", json={
        "title": "Actualizado", "uniform_revision": before["uniform_revision"],
    }).status_code == 200
    assert client.patch("/orders/OT-PILOT", json={
        **change, "uniform_revision": before["uniform_revision"],
    }).status_code == 409
    assert order(client, "OT-PILOT")["title"] == "Actualizado"


def test_uniform_auto_settle_requires_revision_and_chains_to_delivery(client):
    before = order(client, "OT-PILOT")
    assert client.post("/orders/OT-PILOT/auto-settle").status_code == 409
    assert client.patch("/orders/OT-PILOT", json={
        "title": "Nuevo", "uniform_revision": before["uniform_revision"],
    }).status_code == 200
    assert client.post("/orders/OT-PILOT/auto-settle", json={
        "uniform_revision": before["uniform_revision"],
    }).status_code == 409
    current = order(client, "OT-PILOT")
    settled = client.post("/orders/OT-PILOT/auto-settle", json={
        "uniform_revision": current["uniform_revision"],
    })
    assert settled.status_code == 200
    assert settled.json()["total_paid"] == settled.json()["total_price"]
    delivered = client.patch("/orders/OT-PILOT", json={
        "status": "entregado", "uniform_revision": settled.json()["uniform_revision"],
    })
    assert delivered.status_code == 200
    assert delivered.json()["status"] == "entregado"
    assert delivered.json()["total_paid"] == settled.json()["total_paid"]
    assert client.post("/orders/OT-STANDARD/auto-settle").status_code == 200


@pytest.mark.skipif(not os.getenv("UNIFORM_TEST_POSTGRES_URL"), reason="requires disposable local PostgreSQL")
def test_postgres_serializes_and_rejects_concurrent_uniform_edits():
    url = make_url(os.environ["UNIFORM_TEST_POSTGRES_URL"])
    assert url.host in ("127.0.0.1", "localhost") and url.database == "uniform_test"
    suffix = uuid4().hex
    schema = f"uniform_test_{suffix}"
    app_name = f"uniform-test-{suffix}"
    bootstrap = create_engine(url)
    with bootstrap.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_engine(url, connect_args={
        "options": f"-csearch_path={schema}", "application_name": app_name,
    })
    try:
        with engine.begin() as connection:
            connection.execute(text("CREATE SEQUENCE order_code_seq"))
            connection.execute(text("""
                CREATE TABLE productos (
                    id SERIAL PRIMARY KEY, codigo VARCHAR, nombre VARCHAR NOT NULL,
                    categoria_id INTEGER, descripcion TEXT, presentacion VARCHAR, precio_base INTEGER,
                    requiere_cotizacion BOOLEAN NOT NULL, unidad_medida VARCHAR, tags TEXT[],
                    especificaciones JSON, activo BOOLEAN NOT NULL, created_at TIMESTAMP NOT NULL,
                    updated_at TIMESTAMP NOT NULL
                )
            """))
            connection.execute(text("""
                INSERT INTO productos
                    (codigo, nombre, precio_base, requiere_cotizacion, especificaciones, activo, created_at, updated_at)
                VALUES ('XL', 'Polerón', 15000, false, '{"uniform_pilot_size":"XL"}', true, now(), now())
            """))
        models.Order.__table__.create(engine)
        models.OrderItem.__table__.create(engine)
        models.OrderReceipt.__table__.create(engine)
        sessions = sessionmaker(bind=engine, expire_on_commit=False)
        with sessions() as session:
            session.add(models.Order(
                code="OT-CONCURRENT", client_name="Cliente", title="Uniformes",
                status="pre-pedido", delivery_method="retiro",
                items=[models.OrderItem(description="Polerón · Talla M", quantity=2, price=20000,
                                        paid_amount=0, uniform_variant={"sku": "M", "garment": "Polerón", "size": "M"})],
            ))
            session.commit()

        def override_db():
            with sessions() as session:
                try:
                    yield session
                finally:
                    callback = session.info.pop("test_on_close", None)
                    if callback:
                        callback()

        app.dependency_overrides[get_db] = override_db
        app.dependency_overrides[require_staff] = lambda: "test-staff"
        with TestClient(app) as test_client:
            before = order(test_client, "OT-CONCURRENT")
            items = deepcopy(before["items"])
            items[0]["quantity"] = 3
            items[0]["price"] = 30000
            with sessions() as locked, ThreadPoolExecutor(max_workers=1) as executor:
                current = locked.query(models.Order).filter_by(code="OT-CONCURRENT").with_for_update().one()
                future = executor.submit(test_client.patch, "/orders/OT-CONCURRENT", json={
                    "items": items, "uniform_revision": before["uniform_revision"],
                })
                observed_wait = False
                try:
                    deadline = monotonic() + 5
                    while monotonic() < deadline:
                        with engine.connect() as connection:
                            observed_wait = connection.execute(text("""
                                SELECT EXISTS (
                                    SELECT 1 FROM pg_stat_activity
                                    WHERE application_name = :name AND wait_event_type = 'Lock'
                                )
                            """), {"name": app_name}).scalar_one()
                        if observed_wait:
                            break
                        sleep(0.05)
                    current.items[0].paid_amount = 1000
                    current.status = "recibido"
                    locked.commit()
                finally:
                    locked.rollback()
                response = future.result(timeout=10)
            assert observed_wait
            assert response.status_code == 409
            assert order(test_client, "OT-CONCURRENT")["total_paid"] == 1000
            latest = order(test_client, "OT-CONCURRENT")
            latest["items"].append({
                "description": "Polerón · Talla XL", "quantity": 1, "price": 15000,
                "uniform_variant": {"sku": "XL", "garment": "Polerón", "size": "XL"},
            })
            added = test_client.patch("/orders/OT-CONCURRENT", json={
                "items": latest["items"], "uniform_revision": latest["uniform_revision"],
            })
            assert added.status_code == 200, added.text
            assert added.json()["total_paid"] == 1000

            committed, release = Event(), Event()

            def mark_first_update(session, _context, _instances):
                if any(isinstance(obj, models.Order) and obj.title == "Pausado" for obj in session.dirty):
                    session.info["pause_after_commit"] = True

            def pause_first_update(session):
                if session.info.pop("pause_after_commit", False):
                    committed.set()
                    assert release.wait(10)

            event.listen(sessions.class_, "before_flush", mark_first_update)
            event.listen(sessions.class_, "after_commit", pause_first_update)
            try:
                before = order(test_client, "OT-CONCURRENT")
                with ThreadPoolExecutor(max_workers=1) as executor:
                    future = executor.submit(test_client.patch, "/orders/OT-CONCURRENT", json={
                        "title": "Pausado", "uniform_revision": before["uniform_revision"],
                    })
                    try:
                        assert committed.wait(10)
                        latest = order(test_client, "OT-CONCURRENT")
                        latest["items"][0]["paid_amount"] = 2000
                        concurrent = test_client.patch("/orders/OT-CONCURRENT", json={
                            "title": "Otro", "status": "listo", "items": latest["items"],
                            "uniform_revision": latest["uniform_revision"],
                        })
                        assert concurrent.status_code == 200, concurrent.text
                    finally:
                        release.set()
                    first = future.result(timeout=10)
                assert first.status_code == 200
                assert first.json()["title"] == "Pausado"
                assert first.json()["status"] == "recibido"
                assert first.json()["total_paid"] == 1000
                final = order(test_client, "OT-CONCURRENT")
                assert final["status"] == "listo"
                assert final["title"] == "Otro"
                assert final["total_paid"] == 2000
            finally:
                event.remove(sessions.class_, "before_flush", mark_first_update)
                event.remove(sessions.class_, "after_commit", pause_first_update)

            with sessions() as session:
                session.add(models.Order(
                    code="OT-RACE", client_name="Cliente", title="Original",
                    status="pre-pedido", delivery_method="retiro",
                    items=[models.OrderItem(description="Polerón · Talla M", quantity=2, price=20000,
                                            paid_amount=0, uniform_variant={"sku": "M", "garment": "Polerón", "size": "M"})],
                ))
                session.commit()
            committed, stale_select, release = Event(), Event(), Event()
            first_thread = {}

            def mark_race_update(session, _context, _instances):
                if any(isinstance(obj, models.Order) and obj.title == "Carrera" for obj in session.dirty):
                    session.info["race_update"] = True

            def mark_committed(session):
                if session.info.pop("race_update", False):
                    first_thread["id"] = get_ident()
                    session.info["test_on_close"] = first_thread.clear
                    committed.set()

            def pause_post_commit_select(_conn, _cursor, statement, _params, _context, _many):
                if (first_thread.get("id") == get_ident()
                        and statement.lstrip().lower().startswith("select orders.")):
                    stale_select.set()
                    assert release.wait(10)

            event.listen(sessions.class_, "before_flush", mark_race_update)
            event.listen(sessions.class_, "after_commit", mark_committed)
            event.listen(engine, "after_cursor_execute", pause_post_commit_select)
            try:
                before = order(test_client, "OT-RACE")
                with ThreadPoolExecutor(max_workers=1) as executor:
                    future = executor.submit(test_client.patch, "/orders/OT-RACE", json={
                        "title": "Carrera", "uniform_revision": before["uniform_revision"],
                    })
                    try:
                        assert committed.wait(10)
                        stale_select.wait(0.5)
                        latest = order(test_client, "OT-RACE")
                        latest["items"][0]["paid_amount"] = 2000
                        concurrent = test_client.patch("/orders/OT-RACE", json={
                            "status": "listo", "items": latest["items"],
                            "uniform_revision": latest["uniform_revision"],
                        })
                        assert concurrent.status_code == 200, concurrent.text
                    finally:
                        release.set()
                    first = future.result(timeout=10)
                assert first.status_code == 200
                assert not stale_select.is_set()
                final = order(test_client, "OT-RACE")
                assert (final["status"], final["total_paid"]) == ("listo", 2000)
            finally:
                event.remove(sessions.class_, "before_flush", mark_race_update)
                event.remove(sessions.class_, "after_commit", mark_committed)
                event.remove(engine, "after_cursor_execute", pause_post_commit_select)
    finally:
        app.dependency_overrides.pop(get_db, None)
        app.dependency_overrides.pop(require_staff, None)
        engine.dispose()
        with bootstrap.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        bootstrap.dispose()


def test_standard_order_lines_remain_editable(client):
    response = client.patch("/orders/OT-STANDARD", json={"items": [
        {"description": "Producto modificado", "quantity": 3, "price": 3000, "paid_amount": 500},
        {"description": "Nuevo", "quantity": 1, "price": 2000, "paid_amount": 0},
    ]})
    assert response.status_code == 200
    assert [(item["description"], item["quantity"], item["price"]) for item in response.json()["items"]] == [
        ("Producto modificado", 3, 3000), ("Nuevo", 1, 2000)
    ]
