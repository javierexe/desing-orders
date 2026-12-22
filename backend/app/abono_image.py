from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile

from .auth import staff_access_token
from .supabase_storage import get_supabase_storage, valid_receipt_key

router = APIRouter()
MAX_RECEIPT_BYTES = 5 * 1024 * 1024


@router.post("/upload-abono-image")
def upload_abono_image(
    file: UploadFile = File(...),
    order_code: str | None = Form(None),
    amount: int | None = Form(None),
    access_token: str = Depends(staff_access_token),
):
    if not (file.content_type and file.content_type.startswith("image/")):
        raise HTTPException(400, "Solo se permiten imágenes")

    contents = file.file.read(MAX_RECEIPT_BYTES + 1)
    if len(contents) > MAX_RECEIPT_BYTES:
        raise HTTPException(400, "Imagen demasiado grande (máx 5MB)")

    url, storage_key = get_supabase_storage(access_token).upload_file(
        file_content=contents,
        filename=file.filename or "receipt.jpg",
        content_type=file.content_type,
        order_code=order_code,
        amount=amount,
    )
    return {"url": url, "storage_key": storage_key, "storage_provider": "supabase"}


@router.get("/receipt-image")
def receipt_image(storage_key: str, response: Response, access_token: str = Depends(staff_access_token)):
    if not valid_receipt_key(storage_key):
        raise HTTPException(400, "Ruta de comprobante inválida")
    response.headers["Cache-Control"] = "no-store"
    return {"url": get_supabase_storage(access_token).signed_url(storage_key)}
