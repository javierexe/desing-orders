import logging
import os
from uuid import UUID

import httpx
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

logger = logging.getLogger(__name__)
bearer = HTTPBearer(auto_error=False)


async def require_staff(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
) -> str:
    if not credentials or credentials.scheme.lower() != "bearer":
        raise HTTPException(401, "Se requiere una sesión válida", headers={"WWW-Authenticate": "Bearer"})

    url = os.getenv("SUPABASE_URL", "").rstrip("/")
    key = os.getenv("SUPABASE_ANON_KEY", "")
    allowlist = os.getenv("STAFF_USER_IDS", "")
    if not url or not key or not allowlist:
        logger.error("Staff authentication is not configured")
        raise HTTPException(503, "Autenticación no configurada")

    try:
        async with httpx.AsyncClient(timeout=10) as client:
            response = await client.get(
                f"{url}/auth/v1/user",
                headers={"apikey": key, "Authorization": f"Bearer {credentials.credentials}"},
            )
    except httpx.RequestError:
        logger.exception("Supabase authentication service unavailable")
        raise HTTPException(503, "Servicio de autenticación no disponible")

    if response.status_code in (400, 401, 403):
        raise HTTPException(401, "Sesión inválida", headers={"WWW-Authenticate": "Bearer"})
    if not response.is_success:
        logger.error("Supabase authentication returned HTTP %s", response.status_code)
        raise HTTPException(503, "Servicio de autenticación no disponible")
    try:
        user_id = str(UUID(response.json()["id"]))
        allowed = {str(UUID(value.strip())) for value in allowlist.split(",") if value.strip()}
    except (ValueError, KeyError, TypeError):
        logger.error("Invalid authentication response or staff allowlist")
        raise HTTPException(503, "Configuración de autenticación inválida")
    if user_id not in allowed:
        raise HTTPException(403, "Usuario sin acceso")
    return user_id


def staff_access_token(
    _: str = Depends(require_staff),
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
) -> str:
    if not credentials:
        raise HTTPException(401, "Se requiere una sesión válida", headers={"WWW-Authenticate": "Bearer"})
    return credentials.credentials
