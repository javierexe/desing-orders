import json
from hashlib import sha256
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, UUID4
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .db import get_db
from .models import Order, OrderItem, Producto, UniformSubmission

router = APIRouter(prefix="/uniform-pilot")
SCHOOL_NAMES = {"san-francisco": "San Francisco"}

Sku = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20)]


class CatalogVariant(BaseModel):
    sku: str
    garment: str
    size: str
    unit_price: int
    school: str | None = None
    sleeve: str | None = None
    color: str | None = None


class RequestedItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sku: Sku
    quantity: int = Field(gt=0, le=99, strict=True)


class OrderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    request_id: UUID4
    school: str | None = Field(default=None, min_length=1, max_length=80)
    name: str = Field(min_length=2, max_length=200)
    phone: str = Field(min_length=7, max_length=30, pattern=r"^\+?[0-9][0-9 ()-]+$")
    items: list[RequestedItem] = Field(min_length=1, max_length=20)
    expected_total: int = Field(gt=0, strict=True)


class OrderConfirmation(BaseModel):
    code: str
    total_price: int


def available_variants(db: Session, lock: bool = False, skus: set[str] | None = None,
                       school: str | None = None) -> dict[str, CatalogVariant]:
    query = db.query(Producto).filter(
        Producto.activo.is_(True),
        Producto.requiere_cotizacion.is_(False),
        Producto.precio_base > 0,
        Producto.codigo.is_not(None),
    ).order_by(Producto.nombre, Producto.codigo)
    if skus is not None:
        query = query.filter(Producto.codigo.in_(skus))
    products = (query.with_for_update() if lock else query).all()

    variants = {}
    for product in products:
        specs = product.especificaciones or {}
        if not isinstance(specs, dict):
            continue
        size = specs.get("uniform_pilot_size")
        product_school = specs.get("uniform_school")
        if school is not None:
            if product_school != school or not all(
                isinstance(specs.get(key), str)
                for key in ("uniform_garment", "uniform_sleeve", "uniform_color")
            ):
                continue
        if isinstance(size, str) and size.strip():
            variants[product.codigo] = CatalogVariant(
                sku=product.codigo,
                garment=specs.get("uniform_garment", product.nombre),
                size=size.strip(),
                unit_price=product.precio_base,
                school=product_school,
                sleeve=specs.get("uniform_sleeve"),
                color=specs.get("uniform_color"),
            )
    return variants


def uniform_revision(order: Order) -> str | None:
    if not any(item.uniform_variant is not None for item in order.items):
        return None
    snapshot = {
        "status": order.status,
        "client_name": order.client_name,
        "title": order.title,
        "description": order.description,
        "delivery_method": order.delivery_method,
        "due_date": order.due_date.isoformat() if order.due_date else None,
        "delivered_date": order.delivered_date.isoformat() if order.delivered_date else None,
        "ready_date": order.ready_date.isoformat() if order.ready_date else None,
        "abono_image_url": order.abono_image_url,
        "items": [
            {
                "id": item.id,
                "description": item.description,
                "quantity": item.quantity,
                "price": item.price,
                "paid_amount": item.paid_amount,
                "due_date": item.due_date.isoformat() if item.due_date else None,
                "uniform_variant": item.uniform_variant,
            }
            for item in sorted(order.items, key=lambda item: item.id)
        ],
    }
    return sha256(json.dumps(snapshot, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def variant_snapshot(variant: CatalogVariant) -> dict[str, str]:
    return variant.model_dump(exclude={"unit_price"}, exclude_none=True)


def variant_description(variant: CatalogVariant) -> str:
    parts = [variant.garment]
    if variant.sleeve:
        parts.append(f"Manga {variant.sleeve}")
    if variant.color:
        parts.append(variant.color.capitalize())
    parts.append(f"Talla {variant.size}")
    return " · ".join(parts)[:255]


@router.get("/catalog", response_model=list[CatalogVariant])
def list_catalog(school: str = "san-francisco", db: Session = Depends(get_db)):
    return list(available_variants(db, school=school).values())


def confirm_replay(prior: UniformSubmission, fingerprint: str, response: Response, db: Session):
    if prior.fingerprint != fingerprint:
        raise HTTPException(409, "Este identificador ya se usó con otro pedido.")
    if not db.query(Order.id).filter(Order.code == prior.order_code).first():
        raise HTTPException(409, "El pedido original ya no existe. Contacta a 3D World antes de volver a enviar.")
    response.status_code = 200
    return OrderConfirmation(code=prior.order_code, total_price=prior.total_price)


@router.post("/orders", status_code=201, response_model=OrderConfirmation)
def submit_order(payload: OrderRequest, response: Response, db: Session = Depends(get_db)):
    request_id = str(payload.request_id)
    ordered_items = sorted(payload.items, key=lambda item: item.sku)
    fingerprint_data = payload.model_dump(mode="json", exclude={"items", "request_id"}, exclude_unset=True)
    fingerprint_data["items"] = [item.model_dump() for item in ordered_items]
    fingerprint = sha256(json.dumps(fingerprint_data, sort_keys=True).encode()).hexdigest()

    prior = db.get(UniformSubmission, request_id)
    if prior:
        return confirm_replay(prior, fingerprint, response, db)

    school = payload.school or "san-francisco"
    variants = available_variants(db, lock=True, skus={item.sku for item in ordered_items}, school=school)
    order_items = []
    used_skus = set()
    for item in ordered_items:
        if item.sku in used_skus:
            raise HTTPException(422, "Agrupa las unidades de una misma talla en una línea.")
        variant = variants.get(item.sku)
        if variant is None:
            raise HTTPException(409, "Una de las prendas seleccionadas ya no está disponible.")
        used_skus.add(item.sku)
        order_items.append(OrderItem(
            description=variant_description(variant),
            quantity=item.quantity,
            price=variant.unit_price * item.quantity,
            paid_amount=0,
            uniform_variant=variant_snapshot(variant),
        ))

    total = sum(item.price for item in order_items)
    if total != payload.expected_total:
        raise HTTPException(409, "El precio cambió. Revisa el total actualizado antes de enviar.")

    order = Order(
        client_name=payload.name,
        title=f"Uniformes · {SCHOOL_NAMES.get(school, school)}",
        description=f"Teléfono de contacto: {payload.phone}",
        delivery_method="retiro",
        status="pre-pedido",
        items=order_items,
    )
    try:
        db.add(order)
        db.flush()
        confirmation = OrderConfirmation(code=order.code, total_price=total)
        db.add(UniformSubmission(
            request_id=request_id,
            fingerprint=fingerprint,
            order_code=confirmation.code,
            total_price=total,
        ))
        db.commit()
    except IntegrityError:
        db.rollback()
        prior = db.get(UniformSubmission, request_id)
        if prior is None:
            raise
        return confirm_replay(prior, fingerprint, response, db)
    return confirmation
