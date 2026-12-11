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

from backend.app import abono_receipts, auth, models, supabase_storage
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
    requests = []
    delete_result = "denied"
    rpc_staff = False
    upload_allowed = False

    def fake_storage(request):
        requests.append(request)
        assert request.url.host == "auth.example.test"
        assert request.headers["apikey"] == "test-anon-key"
        assert request.headers["Authorization"] in {"Bearer staff-token", "Bearer other-token"}
        if request.url.path == "/rest/v1/rpc/receipt_storage_is_staff":
            return httpx.Response(200, json=rpc_staff)
        path = request.url.path.removeprefix("/storage/v1")
        if path.startswith("/object/sign/receipts/comprobantes/"):
            return httpx.Response(200, json={"signedURL": f"{path}?token=synthetic-preview"})
        if request.method == "POST":
            assert path.startswith("/object/receipts/comprobantes/")
            assert b"test-image" in request.content
            if not upload_allowed:
                return httpx.Response(403, json={"statusCode": "403", "error": "Unauthorized", "message": "synthetic policy denial"})
            return httpx.Response(200, json={"Key": path.removeprefix("/object/")})
        assert request.method == "DELETE" and path == "/object/receipts"
        if delete_result == "denied":
            return httpx.Response(403, json={"statusCode": "403", "error": "Unauthorized", "message": "synthetic policy denial"})
        # Storage returns an empty list for objects that are absent or hidden by RLS.
        return httpx.Response(200, json=[{"name": "comprobantes/test.png"}] if delete_result == "removed" else [])

    def storage_client(**kwargs):
        return httpx.Client(transport=httpx.MockTransport(fake_storage), **kwargs)

    monkeypatch.setattr(supabase_storage, "Client", storage_client)
    monkeypatch.setenv("SUPABASE_BUCKET", "receipts")
    assert internal_client.get("/health").status_code == 200
    assert internal_client.get("/uniform-catalog", headers=STAFF).json()[0]["sku"] == "SYN-M"
    assert internal_client.get("/uniform-pilot/catalog").json()[0]["sku"] == "SYN-M"
    pilot = internal_client.post("/uniform-pilot/orders", json={
        "request_id": str(uuid4()), "school": "san-francisco", "name": "Cliente Demo", "phone": "+56911112222",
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
    files = {"file": ("test.png", b"test-image", "image/png")}
    assert internal_client.post("/upload-abono-image", headers=STAFF, files=files).status_code == 502
    upload_allowed = True
    upload = internal_client.post("/upload-abono-image", headers=STAFF, files=files)
    assert upload.status_code == 200, upload.text
    upload_data = {
        "url": upload.json()["url"], "storage_key": upload.json()["storage_key"],
    }
    receipt = internal_client.post(f"/orders/{code}/receipts", headers=STAFF, json=upload_data)
    assert receipt.status_code == 201
    assert internal_client.post(f"/orders/{code}/receipts", headers=STAFF, json=upload_data).json() == receipt.json()
    reopened = internal_client.get("/orders", headers=STAFF).json()[0]
    assert reopened["receipts"] == [receipt.json()]
    preview = "/receipt-image"
    params = {"storage_key": upload_data["storage_key"]}
    assert internal_client.get(preview, params=params).status_code == 401
    other = {"Authorization": "Bearer other-token"}
    assert internal_client.get(preview, headers=other, params=params).status_code == 403
    assert len(requests) == 2
    monkeypatch.setenv("STAFF_USER_IDS", f"{STAFF_ID},{OTHER_ID}")
    response = internal_client.get(preview, headers=other, params=params)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert upload_data["storage_key"] in response.json()["url"]
    assert internal_client.get(preview, headers=other, params={"storage_key": "other/test.png"}).status_code == 400
    delete = f"/orders/{code}/receipts/{receipt.json()['id']}"
    assert internal_client.delete(delete, headers=STAFF).status_code == 502
    assert len(internal_client.get(f"/orders/{code}/receipts", headers=STAFF).json()) == 1
    delete_result = "hidden"
    assert internal_client.delete(delete, headers=STAFF).status_code == 502
    assert len(internal_client.get(f"/orders/{code}/receipts", headers=STAFF).json()) == 1
    rpc_staff = True
    assert internal_client.delete(delete, headers=STAFF).status_code == 204
    assert internal_client.get(f"/orders/{code}/receipts", headers=STAFF).json() == []
    assert internal_client.delete(delete, headers=STAFF).status_code == 404

    second = internal_client.post(f"/orders/{code}/receipts", headers=STAFF, json=upload_data)
    rpc_staff = False
    delete_result = "removed"
    assert internal_client.delete(f"/orders/{code}/receipts/{second.json()['id']}", headers=STAFF).status_code == 204
    assert [r.headers["Authorization"] for r in requests] == [
        "Bearer staff-token", "Bearer staff-token", "Bearer other-token",
        *["Bearer staff-token"] * 6,
    ]
    assert [r.url.path for r in requests if "/rpc/" in r.url.path] == ["/rest/v1/rpc/receipt_storage_is_staff"] * 2
