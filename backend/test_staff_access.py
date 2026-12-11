import os
import subprocess
import sys
from uuid import uuid4

original_database_url = os.environ.get("DATABASE_URL")
original_pilot_flag = os.environ.get("UNIFORM_PILOT_ENABLED")
# Never initialize the test app with the configured development database.
os.environ["DATABASE_URL"] = "sqlite://"
os.environ["UNIFORM_PILOT_ENABLED"] = "1"

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app import abono_image, abono_receipts, auth, models
from backend.app.db import get_db
from backend.app.main import app
from backend.test_uniform_submission_retry import client_and_sessions

if original_database_url is None:
    os.environ.pop("DATABASE_URL", None)
else:
    os.environ["DATABASE_URL"] = original_database_url
if original_pilot_flag is None:
    os.environ.pop("UNIFORM_PILOT_ENABLED", None)
else:
    os.environ["UNIFORM_PILOT_ENABLED"] = original_pilot_flag

STAFF_ID = "11111111-1111-4111-8111-111111111111"
OTHER_ID = "22222222-2222-4222-8222-222222222222"
STAFF = {"Authorization": "Bearer staff-token"}


@pytest.fixture
def internal_client(client_and_sessions, monkeypatch):
    _, sessions = client_and_sessions
    engine = sessions.kw["bind"]
    models.Categoria.__table__.create(engine)
    models.Cliente.__table__.create(engine)
    monkeypatch.setenv("SUPABASE_URL", "https://auth.example.test")
    monkeypatch.setenv("SUPABASE_ANON_KEY", "test-anon-key")
    monkeypatch.setenv("STAFF_USER_IDS", STAFF_ID)

    def fake_supabase(request):
        assert str(request.url) == "https://auth.example.test/auth/v1/user"
        assert request.headers["apikey"] == "test-anon-key"
        token = request.headers["Authorization"]
        if token == "Bearer staff-token":
            return httpx.Response(200, json={"id": STAFF_ID})
        if token == "Bearer other-token":
            return httpx.Response(200, json={"id": OTHER_ID})
        return httpx.Response(401)

    async_client = httpx.AsyncClient
    monkeypatch.setattr(
        auth.httpx, "AsyncClient",
        lambda **kwargs: async_client(transport=httpx.MockTransport(fake_supabase), **kwargs),
    )

    def override_db():
        with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[abono_receipts.get_db] = override_db
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.clear()


def test_all_internal_route_methods_reject_anonymous(internal_client):
    for route in app.routes:
        if not hasattr(route, "methods") or route.path in {
            "/health", "/uniform-pilot/catalog", "/uniform-pilot/orders",
            "/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc",
        }:
            continue
        path = route.path.replace("{code}", "OT-TEST").replace("{receipt_id}", "1").replace(
            "{cliente_id}", "1"
        ).replace("{producto_id}", "1")
        for method in route.methods:
            response = internal_client.request(method, path)
            assert response.status_code == 401, (method, path, response.text)


def test_session_validation_and_allowlist(internal_client, monkeypatch):
    assert internal_client.get("/orders", headers={"Authorization": "Bearer invalid"}).status_code == 401
    assert internal_client.get("/orders", headers={"Authorization": "Bearer other-token"}).status_code == 403
    assert internal_client.get("/auth/me", headers=STAFF).json() == {"id": STAFF_ID}
    monkeypatch.setenv("STAFF_USER_IDS", "not-a-uuid")
    assert internal_client.get("/orders", headers=STAFF).status_code == 503


def test_pilot_routes_are_absent_when_disabled():
    env = {**os.environ, "DATABASE_URL": "sqlite://", "UNIFORM_PILOT_ENABLED": "0"}
    subprocess.run(
        [sys.executable, "-c", (
            "from backend.app.main import app; "
            "assert not any(r.path.startswith('/uniform-pilot/') for r in app.routes); "
            "assert any(r.path == '/uniform-catalog' for r in app.routes)"
        )],
        env=env, check=True, capture_output=True, text=True,
    )


def test_staff_workflows_and_anonymous_pilot(internal_client, monkeypatch):
    class FakeStorage:
        bucket_name = "test"

        def upload_file(self, **kwargs):
            assert kwargs["file_content"] == b"test-image"
            return "https://storage.example.test/public/test.png", "test.png"

        def delete_file(self, key):
            assert key == "test.png"

    storage = FakeStorage()
    monkeypatch.setattr(abono_image, "get_supabase_storage", lambda: storage)
    monkeypatch.setattr(abono_receipts, "get_supabase_storage", lambda: storage)
    assert internal_client.get("/health").status_code == 200
    assert internal_client.get("/uniform-catalog", headers=STAFF).json()[0]["sku"] == "SYN-M"
    assert internal_client.get("/uniform-pilot/catalog").json()[0]["sku"] == "SYN-M"
    pilot = internal_client.post("/uniform-pilot/orders", json={
        "request_id": str(uuid4()), "name": "Cliente Demo", "phone": "+56911112222",
        "items": [{"sku": "SYN-M", "quantity": 2}], "expected_total": 20000,
    })
    assert pilot.status_code == 201
    code = pilot.json()["code"]
    staff_order = internal_client.get("/orders", headers=STAFF).json()[0]
    assert staff_order["code"] == code
    assert internal_client.patch(f"/orders/{code}", headers=STAFF, json={
        "status": "diseño", "uniform_revision": staff_order["uniform_revision"],
    }).status_code == 200
    assert internal_client.post("/clientes", headers=STAFF, json={"nombre": "Cliente Demo"}).status_code == 201
    assert internal_client.get("/clientes", headers=STAFF).status_code == 200
    assert internal_client.post("/categorias", headers=STAFF, json={"nombre": "Demo"}).status_code == 201
    assert internal_client.get("/categorias", headers=STAFF).status_code == 200
    product = internal_client.post("/productos", headers=STAFF, json={"nombre": "Producto Demo", "tags": None})
    assert product.status_code == 201
    assert internal_client.put(f"/productos/{product.json()['id']}", headers=STAFF, json={"nombre": "Producto editado"}).status_code == 200
    assert internal_client.get("/productos", headers=STAFF).status_code == 200
    assert internal_client.get("/ocr/ocr-status", headers=STAFF).status_code == 200
    upload = internal_client.post("/upload-abono-image", headers=STAFF, files={
        "file": ("test.png", b"test-image", "image/png"),
    })
    assert upload.status_code == 200
    receipt = internal_client.post(f"/orders/{code}/receipts", headers=STAFF, json={
        "url": upload.json()["url"], "storage_key": upload.json()["storage_key"],
    })
    assert receipt.status_code == 201
    assert len(internal_client.get(f"/orders/{code}/receipts", headers=STAFF).json()) == 1
    assert internal_client.delete(f"/orders/{code}/receipts/{receipt.json()['id']}", headers=STAFF).status_code == 204
