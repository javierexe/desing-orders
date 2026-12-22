import logging
import os
import re
import uuid
from contextlib import contextmanager
from datetime import datetime

from dotenv import load_dotenv
from fastapi import HTTPException
from httpx import Client, HTTPError
from storage3 import SyncStorageClient
from storage3.exceptions import StorageApiError

load_dotenv()
logger = logging.getLogger(__name__)


class SupabaseStorage:
    def __init__(self, access_token: str):
        self.url = os.getenv("SUPABASE_URL", "").rstrip("/")
        self.key = os.getenv("SUPABASE_ANON_KEY")
        self.bucket_name = os.getenv("SUPABASE_BUCKET", "order-receipts")
        if not self.url or not self.key:
            logger.error("Receipt Storage is not configured")
            raise HTTPException(503, "Almacenamiento de comprobantes no configurado")
        self.access_token = access_token

    @contextmanager
    def bucket(self):
        headers = {"apikey": self.key, "Authorization": f"Bearer {self.access_token}"}
        try:
            with Client(timeout=20, headers=headers) as client:
                storage = SyncStorageClient(f"{self.url}/storage/v1", headers=headers, http_client=client)
                yield storage.from_(self.bucket_name)
        except (StorageApiError, HTTPError) as error:
            logger.warning("Receipt Storage operation failed (%s, HTTP %s)",
                           type(error).__name__, getattr(error, "status", None))
            raise HTTPException(502, "No se pudo acceder al almacenamiento de comprobantes") from error

    def upload_file(
        self, file_content: bytes, filename: str, content_type: str,
        order_code: str | None = None, amount: int | None = None,
    ) -> tuple[str, str]:
        extension = filename.rpartition(".")[2].lower()
        if not re.fullmatch(r"[a-z0-9]{1,10}", extension):
            extension = "jpg"
        prefix = order_code if order_code and re.fullmatch(r"[a-zA-Z0-9_-]{1,50}", order_code) else "comprobante"
        if prefix == order_code and amount is not None:
            prefix += f"_{amount}CLP"
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        storage_key = f"comprobantes/{prefix}_{timestamp}_{uuid.uuid4().hex[:8]}.{extension}"
        with self.bucket() as bucket:
            bucket.upload(storage_key, file_content, {"content-type": content_type})
            return bucket.get_public_url(storage_key).removesuffix("?"), storage_key

    def signed_url(self, storage_key: str) -> str:
        with self.bucket() as bucket:
            return bucket.create_signed_url(storage_key, 60)["signedURL"]

    def delete_file(self, storage_key: str) -> bool:
        """True when the object was removed or is confirmed absent."""
        with self.bucket() as bucket:
            if bucket.remove([storage_key]):
                return True
        # RLS hides objects from non-members, so an empty removal only proves
        # absence when the caller is confirmed as receipt staff.
        if self.caller_is_receipt_staff():
            logger.info("Receipt object already absent; removing its database record")
            return True
        return False

    def caller_is_receipt_staff(self) -> bool:
        headers = {"apikey": self.key, "Authorization": f"Bearer {self.access_token}"}
        try:
            with Client(timeout=20, headers=headers) as client:
                response = client.post(f"{self.url}/rest/v1/rpc/receipt_storage_is_staff", json={})
            return response.status_code == 200 and response.json() is True
        except (HTTPError, ValueError):
            logger.warning("Receipt staff membership check failed")
            return False


def get_supabase_storage(access_token: str) -> SupabaseStorage:
    if not access_token:
        raise RuntimeError("Receipt Storage requires an authenticated staff access token")
    return SupabaseStorage(access_token)


def valid_receipt_key(key: str) -> bool:
    directory, _, filename = key.partition("/")
    return directory == "comprobantes" and bool(filename) and filename not in {".", ".."} and "/" not in filename
