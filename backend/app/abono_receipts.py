from datetime import date, datetime

from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy.orm import Session

from . import models, schemas
from .auth import staff_access_token
from .db import SessionLocal
from .supabase_storage import get_supabase_storage, valid_receipt_key

router = APIRouter()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def receipt_out(receipt: models.OrderReceipt) -> schemas.OrderReceiptOut:
    return schemas.OrderReceiptOut(
        id=receipt.id,
        url=receipt.url,
        filename=receipt.filename,
        storage_key=receipt.storage_key,
        uploaded_at=datetime.combine(receipt.uploaded_at, datetime.min.time()),
    )


@router.get("/orders/{code}/receipts", response_model=list[schemas.OrderReceiptOut])
def list_receipts(code: str, db: Session = Depends(get_db)):
    order = db.query(models.Order).filter(models.Order.code == code).first()
    if not order:
        raise HTTPException(404, "Pedido no encontrado")
    return [receipt_out(receipt) for receipt in order.receipts]


@router.post("/orders/{code}/receipts", response_model=schemas.OrderReceiptOut, status_code=201)
def create_receipt(code: str, payload: schemas.OrderReceiptCreate = Body(...), db: Session = Depends(get_db)):
    if payload.storage_key and not valid_receipt_key(payload.storage_key):
        raise HTTPException(400, "Ruta de comprobante inválida")

    # Serialize retries for the same order, including a retry after a lost response.
    order = db.query(models.Order).filter(models.Order.code == code).with_for_update().first()
    if not order:
        raise HTTPException(404, "Pedido no encontrado")
    if payload.storage_key:
        existing = next((receipt for receipt in order.receipts if receipt.storage_key == payload.storage_key), None)
        if existing:
            return receipt_out(existing)

    receipt = models.OrderReceipt(
        order_id=order.id,
        url=payload.url,
        filename=payload.filename,
        storage_key=payload.storage_key,
        uploaded_at=date.today(),
    )
    db.add(receipt)
    db.commit()
    db.refresh(receipt)
    return receipt_out(receipt)


@router.delete("/orders/{code}/receipts/{receipt_id}", status_code=204)
def delete_receipt(
    code: str, receipt_id: int, db: Session = Depends(get_db),
    access_token: str = Depends(staff_access_token),
):
    order = db.query(models.Order).filter(models.Order.code == code).first()
    if not order:
        raise HTTPException(404, "Pedido no encontrado")
    receipt = db.query(models.OrderReceipt).filter_by(id=receipt_id, order_id=order.id).first()
    if not receipt:
        raise HTTPException(404, "Comprobante no encontrado")

    if receipt.storage_key:
        if not valid_receipt_key(receipt.storage_key):
            raise HTTPException(400, "Ruta de comprobante inválida")
        if not get_supabase_storage(access_token).delete_file(receipt.storage_key):
            raise HTTPException(502, "No se pudo eliminar el archivo del comprobante")

    db.delete(receipt)
    db.commit()
