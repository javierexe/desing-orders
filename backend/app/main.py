from fastapi import FastAPI, APIRouter, Depends, HTTPException, Body, Response
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session
from typing import List, Optional
from datetime import date
from .db import get_db
from . import models, schemas
from .abono_image import router as abono_image_router
from .abono_receipts import router as abono_receipts_router
from .ocr_router import router as ocr_router
from .uniform_pilot import available_variants, uniform_revision, variant_description, variant_snapshot, router as uniform_pilot_router
from .auth import require_staff
import logging
import os


# Configurar logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI()
internal = APIRouter(dependencies=[Depends(require_staff)])
app.include_router(abono_image_router, dependencies=[Depends(require_staff)])
app.include_router(abono_receipts_router, dependencies=[Depends(require_staff)])
app.include_router(ocr_router, prefix="/ocr", tags=["OCR"], dependencies=[Depends(require_staff)])
if os.getenv("UNIFORM_PILOT_ENABLED") == "1":
    app.include_router(uniform_pilot_router)

# CORS: ajusta dominios según tu front (localhost:5173, Vercel, etc.)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://192.168.1.98:5173",
        "https://desing-orders3d-world.vercel.app",  # tu dominio de prod
    ],
    allow_origin_regex=r"https://.*\.vercel\.app$",  # habilita todos los previews de Vercel
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

def calculate_order_totals(order: models.Order):
    """Calcula los totales de precio, abonos y pendiente para una orden"""
    if not order.items:
        return {
            "total_price": 0,
            "total_paid": 0, 
            "pending_amount": 0
        }
    
    total_price = sum(item.price or 0 for item in order.items)
    total_paid = sum(item.paid_amount or 0 for item in order.items)
    pending_amount = total_price - total_paid
    
    return {
        "total_price": total_price,
        "total_paid": total_paid,
        "pending_amount": pending_amount
    }

@app.get("/health")
def health():
    return {"ok": True}

@internal.get("/auth/me")
def staff_me(user_id: str = Depends(require_staff)):
    return {"id": user_id}

@internal.get("/uniform-catalog")
def staff_uniform_catalog(db: Session = Depends(get_db)):
    return list(available_variants(db).values())

@internal.get("/orders", response_model=List[schemas.OrderOut])
def list_orders(db: Session = Depends(get_db)):
    from sqlalchemy.orm import joinedload
    orders = db.query(models.Order).options(
        joinedload(models.Order.items),
        joinedload(models.Order.receipts)
    ).order_by(models.Order.id.desc()).all()
    
    logger.info(f"📊 Listando {len(orders)} órdenes")
    
    # Agregar totales calculados a cada orden
    result = []
    for order in orders:
        totals = calculate_order_totals(order)
        # Map receipts if exist (convertir date a datetime)
        from datetime import datetime
        receipts = [schemas.OrderReceiptOut(
            id=r.id, 
            url=r.url, 
            filename=r.filename, 
            storage_key=r.storage_key, 
            uploaded_at=datetime.combine(r.uploaded_at, datetime.min.time()) if r.uploaded_at else datetime.now()
        ) for r in getattr(order, "receipts", [])]
        
        logger.info(f"🧾 Orden {order.code}: {len(receipts)} receipts, {len(order.items)} items")
        if receipts:
            logger.info(f"📄 Receipts para {order.code}: {[r.filename for r in receipts]}")
        
        result.append(schemas.OrderOut(
            id=order.id,
            code=order.code,
            client_name=order.client_name,
            title=order.title,
            description=order.description,
            status=order.status,
            delivery_method=order.delivery_method,
            due_date=order.due_date,
            delivered_date=order.delivered_date,
            ready_date=order.ready_date,
            abono_image_url=order.abono_image_url,
            items=[schemas.OrderItemOut(
                id=item.id,
                description=item.description,
                quantity=item.quantity,
                due_date=item.due_date,
                price=item.price,
                paid_amount=item.paid_amount,
                uniform_variant=item.uniform_variant,
            ) for item in order.items],
            receipts=receipts,
            uniform_revision=uniform_revision(order),
            **totals
        ))
    
    return result

@internal.post("/orders", response_model=schemas.OrderOut, status_code=201)
def create_order(payload: schemas.OrderCreate, db: Session = Depends(get_db)):
    # ⚠️ Ya no revisamos code, la BD lo maneja.
    # Creamos el objeto sin 'code'
    items_data = payload.items if hasattr(payload, "items") else []
    # Ajustar due_date a la fecha menor de los ítems si existe
    min_due = None
    if items_data:
        fechas = [item.due_date for item in items_data if item.due_date]
        if fechas:
            min_due = min(fechas)
    order_kwargs = payload.model_dump(exclude={"code", "items"})
    # Normalizar abono_image_url: guardar NULL en DB si viene vacío
    if "abono_image_url" in order_kwargs and not order_kwargs.get("abono_image_url"):
        order_kwargs["abono_image_url"] = None
    if min_due:
        order_kwargs["due_date"] = min_due
    order = models.Order(**order_kwargs)
    db.add(order)
    db.commit()
    db.refresh(order)

    # Crear los ítems asociados
    for item in items_data:
        order_item = models.OrderItem(
            order_id=order.id,
            description=item.description,
            quantity=item.quantity,
            due_date=item.due_date,
            price=item.price,
            paid_amount=item.paid_amount
        )
        db.add(order_item)
    db.commit()
    # Después de crear los ítems, comprobar si necesitamos auto-cambiar el status
    # Si la orden está en 'pre-pedido' y ya tiene algún abono, pasar a 'recibido'
    db.refresh(order)
    # Recargar con items para calcular totales
    from sqlalchemy.orm import joinedload
    order = db.query(models.Order).options(
        joinedload(models.Order.items),
        joinedload(models.Order.receipts)
    ).filter(models.Order.id == order.id).first()
    totals_after_create = calculate_order_totals(order)
    auto_status_changed = False
    if order.status == 'pre-pedido' and totals_after_create.get('total_paid', 0) > 0:
        logger.info(f"[POST /orders] Auto-cambiando status de 'pre-pedido' a 'recibido' al crear orden (total_paid={totals_after_create.get('total_paid')})")
        order.status = 'recibido'
        auto_status_changed = True
        db.commit()
        db.refresh(order)
    
    # Recargar la orden completa con sus items y receipts
    from sqlalchemy.orm import joinedload
    order = db.query(models.Order).options(
        joinedload(models.Order.items),
        joinedload(models.Order.receipts)
    ).filter(models.Order.id == order.id).first()
    
    # Calcular totales
    totals = calculate_order_totals(order)
    
    # Map receipts
    receipts = [schemas.OrderReceiptOut(id=r.id, url=r.url, filename=r.filename, storage_key=r.storage_key, uploaded_at=r.uploaded_at) for r in getattr(order, "receipts", [])]
    # Construir response manualmente
    return schemas.OrderOut(
        id=order.id,
        code=order.code,
        client_name=order.client_name,
        title=order.title,
        description=order.description,
        status=order.status,
        delivery_method=order.delivery_method,
        due_date=order.due_date,
        delivered_date=order.delivered_date,
        abono_image_url=order.abono_image_url,
        items=[schemas.OrderItemOut(
            id=item.id,
            description=item.description,
            quantity=item.quantity,
            due_date=item.due_date,
            price=item.price,
            paid_amount=item.paid_amount,
            uniform_variant=item.uniform_variant,
        ) for item in order.items],
        receipts=receipts,
        auto_status_changed=auto_status_changed,
        **totals
    )


def validate_uniform_update(db, order, items, confirmed):
    existing = {item.id: item for item in order.items}
    ids = [item["id"] for item in items if item.get("id") is not None]
    if len(ids) != len(set(ids)) or any(item_id not in existing for item_id in ids):
        raise HTTPException(422, "Los identificadores de los ítems no son válidos.")

    structural = set(ids) != set(existing)
    date_changed = False
    for item in items:
        original = existing.get(item.get("id"))
        if original is None:
            structural = True
            continue
        variant = item.get("uniform_variant", original.uniform_variant)
        if variant != original.uniform_variant or item.get("quantity", original.quantity) != original.quantity:
            structural = True
        if item.get("due_date", original.due_date) != original.due_date:
            date_changed = True

    if structural or date_changed:
        if order.status not in ("pre-pedido", "recibido", "diseño", "producción"):
            raise HTTPException(422, "No se pueden modificar prendas en este estado.")
        if order.status in ("diseño", "producción") and not confirmed:
            raise HTTPException(422, "Confirma la modificación de un pedido en producción.")

    changes = []
    for item_id, original in existing.items():
        if item_id not in ids:
            if original.paid_amount:
                raise HTTPException(422, "No se puede eliminar una prenda con abonos.")
            changes.append((original, None))

    catalog = None
    order_schools = {
        item.uniform_variant.get("school", "san-francisco")
        for item in order.items if item.uniform_variant
    }
    requested_skus = {
        item["uniform_variant"].get("sku")
        for item in items
        if item.get("uniform_variant") and (
            item.get("id") not in existing
            or not existing[item["id"]].uniform_variant
            or item["uniform_variant"].get("sku") != existing[item["id"]].uniform_variant.get("sku")
        )
    }
    skus = set()
    schools = set()
    uniform_count = 0
    for item in items:
        original = existing.get(item.get("id"))
        variant = item.get("uniform_variant", original.uniform_variant if original else None)
        quantity = item.get("quantity", original.quantity if original else 1)
        if variant is None:
            if original is None:
                raise HTTPException(422, "Selecciona una prenda del catálogo.")
            if any(field in item and item[field] != getattr(original, field)
                   for field in ("description", "quantity", "price", "uniform_variant")):
                raise HTTPException(422, "No se puede modificar un ítem que no es uniforme.")
            paid = item.get("paid_amount", original.paid_amount)
            if structural and (paid < 0 or paid > original.price or paid < original.paid_amount):
                raise HTTPException(422, "La modificación no puede reducir ni exceder los abonos registrados.")
            changes.append((original, {field: item[field] for field in ("paid_amount", "due_date") if field in item}))
            continue
        sku = variant.get("sku")
        if not sku or sku in skus:
            raise HTTPException(422, "Cada prenda y talla debe aparecer una sola vez.")
        if original is None and any(
            old.id not in ids and old.uniform_variant and old.uniform_variant.get("sku") == sku
            for old in existing.values()
        ):
            raise HTTPException(422, "Conserva el identificador de la prenda existente.")
        skus.add(sku)
        schools.add(variant.get("school", "san-francisco"))
        if structural and len(schools) > 1:
            raise HTTPException(422, "No se pueden mezclar prendas de distintos colegios.")
        uniform_count += 1
        if structural and (not isinstance(quantity, int) or quantity < 1 or quantity > 99):
            raise HTTPException(422, "La cantidad debe estar entre 1 y 99.")

        same_sku = original is not None and original.uniform_variant is not None and sku == original.uniform_variant.get("sku")
        if same_sku:
            if variant != original.uniform_variant:
                raise HTTPException(422, "Los datos de la prenda no son válidos.")
            description = original.description
            if quantity == original.quantity:
                price = original.price
            else:
                if original.quantity <= 0 or original.price % original.quantity:
                    raise HTTPException(422, "No se puede determinar el precio unitario original.")
                price = (original.price // original.quantity) * quantity
        else:
            if catalog is None:
                catalog = available_variants(db, lock=True, skus=requested_skus)
            selected = catalog.get(sku)
            if selected is None:
                raise HTTPException(409, "Una prenda seleccionada ya no está disponible.")
            if len(order_schools) != 1 or (selected.school or "san-francisco") not in order_schools:
                raise HTTPException(422, "La prenda no pertenece al colegio del pedido.")
            expected_variant = variant_snapshot(selected)
            if variant != expected_variant:
                raise HTTPException(409, "El catálogo cambió. Actualízalo antes de guardar.")
            variant = expected_variant
            description = variant_description(selected)
            price = selected.unit_price * quantity
        if same_sku and item.get("description", description) != description:
            raise HTTPException(422, "La descripción debe corresponder a la prenda seleccionada.")
        if item.get("price", price) != price or ((original is None or not same_sku) and "price" not in item):
            raise HTTPException(409, "El precio cambió. Actualiza el catálogo antes de guardar.")
        paid = item.get("paid_amount", original.paid_amount if original else 0)
        if structural and (paid < 0 or paid > price or (original and (paid < original.paid_amount or price < original.paid_amount))):
            raise HTTPException(422, "La modificación no puede reducir ni exceder los abonos registrados.")
        values = {
            "description": description,
            "quantity": quantity,
            "price": price,
            "uniform_variant": variant,
            "paid_amount": paid,
        }
        if "due_date" in item:
            values["due_date"] = item["due_date"]
        changes.append((original, values))
    if not uniform_count:
        raise HTTPException(422, "El pedido debe conservar al menos una prenda de uniforme.")
    return changes


def order_update_response(order, auto_status_changed=None):
    receipts = [schemas.OrderReceiptOut(id=r.id, url=r.url, filename=r.filename, storage_key=r.storage_key, uploaded_at=r.uploaded_at)
                for r in order.receipts]
    return schemas.OrderOut(
        id=order.id,
        code=order.code,
        client_name=order.client_name,
        title=order.title,
        description=order.description,
        status=order.status,
        delivery_method=order.delivery_method,
        due_date=order.due_date,
        delivered_date=order.delivered_date,
        ready_date=order.ready_date,
        abono_image_url=order.abono_image_url,
        items=[schemas.OrderItemOut(
            id=item.id,
            description=item.description,
            quantity=item.quantity,
            due_date=item.due_date,
            price=item.price,
            paid_amount=item.paid_amount,
            uniform_variant=item.uniform_variant,
        ) for item in order.items],
        receipts=receipts,
        auto_status_changed=auto_status_changed,
        uniform_revision=uniform_revision(order),
        **calculate_order_totals(order),
    )


@internal.patch("/orders/{code}", response_model=schemas.OrderOut)
def update_order(
    code: str,
    payload: schemas.OrderUpdate = Body(None),
    db: Session = Depends(get_db)
):
    order = db.query(models.Order).filter(models.Order.code == code).with_for_update().first()
    if not order:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")

    data = payload.model_dump(exclude_unset=True) if payload else {}
    revision = data.pop("uniform_revision", None)
    confirmed = data.pop("uniform_edit_confirmed", False)

    # Normalizar abono_image_url en actualizaciones: convertir "" a None
    if "abono_image_url" in data and not data.get("abono_image_url"):
        data["abono_image_url"] = None

    if not data:
        return order

    uniform_order = any(item.uniform_variant is not None for item in order.items)
    if uniform_order and revision != uniform_revision(order):
        raise HTTPException(409, "El pedido cambió. Recárgalo antes de guardar.")
    if uniform_order and data.get("items") is not None:
        uniform_changes = validate_uniform_update(db, order, data["items"], confirmed)

    # Lógica especial: si el status cambia a "entregado" y no se especifica delivered_date
    if "status" in data:
        if data["status"] == "entregado":
            if "delivered_date" not in data or data["delivered_date"] is None:
                data["delivered_date"] = date.today()
                logger.info(f"[PATCH /orders/{code}] Auto-estableciendo delivered_date: {data['delivered_date']}")
            # Limpiar ready_date si pasa a entregado
            data["ready_date"] = None
        elif data["status"] == "listo":
            # Si pasa a 'listo', registrar ready_date si no existe
            if not order.ready_date:
                data["ready_date"] = date.today()
                logger.info(f"[PATCH /orders/{code}] Auto-estableciendo ready_date: {data['ready_date']}")
        else:
            # Si el status cambia a algo diferente de "entregado" o "listo", limpiar delivered_date y ready_date
            data["delivered_date"] = None
            data["ready_date"] = None
            logger.info(f"[PATCH /orders/{code}] Limpiando delivered_date y ready_date porque status != 'entregado' ni 'listo'")
        # Los estados pre-pedido, recibido, diseño, producción no requieren lógica especial de fechas

    # Actualizar campos simples
    for field, value in data.items():
        if field != "items":
            setattr(order, field, value)
    
    if data.get("items") is not None:
        new_items = data["items"]
        if uniform_order:
            for original, values in uniform_changes:
                if original is None:
                    order.items.append(models.OrderItem(**values))
                elif values is None:
                    order.items.remove(original)
                else:
                    for field, value in values.items():
                        setattr(original, field, value)
        else:
            variants_by_item = {item.id: item.uniform_variant for item in order.items}
            db.query(models.OrderItem).filter(models.OrderItem.order_id == order.id).delete()
            for item in new_items:
                item_id = item.pop("id", None)
                item.pop("uniform_variant", None)
                db.add(models.OrderItem(
                    order_id=order.id,
                    uniform_variant=variants_by_item.pop(item_id, None),
                    **item,
                ))
    auto_status_changed = False
    if uniform_order:
        if order.status == "pre-pedido" and calculate_order_totals(order)["total_paid"] > 0:
            order.status = "recibido"
            auto_status_changed = True
        db.flush()
        result = order_update_response(order, auto_status_changed)
        db.commit()
        return result
    db.commit()
    db.refresh(order)
    
    # Calcular totales
    totals = calculate_order_totals(order)
    
    # Lógica automática: si está en pre-pedido y tiene cualquier abono, cambiar a recibido

    total_paid = totals.get("total_paid", 0)
    
    if order.status == "pre-pedido" and total_paid > 0:
        logger.info(f"[PATCH /orders/{code}] Auto-cambiando status de 'pre-pedido' a 'recibido' (total_paid={total_paid})")
        order.status = "recibido"
        auto_status_changed = True
        db.commit()
        db.refresh(order)
    
    # Construir response manualmente
    receipts = [schemas.OrderReceiptOut(id=r.id, url=r.url, filename=r.filename, storage_key=r.storage_key, uploaded_at=r.uploaded_at) for r in getattr(order, "receipts", [])]
    return schemas.OrderOut(
        id=order.id,
        code=order.code,
        client_name=order.client_name,
        title=order.title,
        description=order.description,
        status=order.status,
        delivery_method=order.delivery_method,
        due_date=order.due_date,
        delivered_date=order.delivered_date,
        abono_image_url=order.abono_image_url,
        items=[schemas.OrderItemOut(
            id=item.id,
            description=item.description,
            quantity=item.quantity,
            due_date=item.due_date,
            price=item.price,
            paid_amount=item.paid_amount,
            uniform_variant=item.uniform_variant,
        ) for item in order.items],
        receipts=receipts,
        auto_status_changed=auto_status_changed,
        uniform_revision=uniform_revision(order),
        **totals
    )


@internal.post("/orders/{code}/auto-settle", response_model=schemas.OrderOut)
def auto_settle_order(code: str, payload: Optional[schemas.UniformRevision] = Body(None), db: Session = Depends(get_db)):
    """
    Auto-liquida la deuda pendiente de un pedido al momento de entregarlo.
    Actualiza todos los items para que paid_amount = price.
    """
    logger.info(f"[POST /orders/{code}/auto-settle] Auto-liquidando deuda pendiente")
    
    order = db.query(models.Order).filter(models.Order.code == code).with_for_update().first()
    if not order:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")
    uniform_order = any(item.uniform_variant is not None for item in order.items)
    if uniform_order and (payload is None or payload.uniform_revision != uniform_revision(order)):
        raise HTTPException(409, "El pedido cambió. Recárgalo antes de liquidar.")
    
    # Actualizar cada item para liquidar la deuda
    for item in order.items:
        if item.paid_amount < item.price:
            logger.info(f"   Item '{item.description}': ${item.paid_amount} → ${item.price}")
            item.paid_amount = item.price
    
    if uniform_order:
        db.flush()
        result = order_update_response(order)
        db.commit()
        return result
    db.commit()
    db.refresh(order)
    
    logger.info(f"[POST /orders/{code}/auto-settle] Deuda liquidada exitosamente")
    
    # Calcular totales y construir response
    totals = calculate_order_totals(order)
    receipts = [schemas.OrderReceiptOut(id=r.id, url=r.url, filename=r.filename, storage_key=r.storage_key, uploaded_at=r.uploaded_at) for r in getattr(order, "receipts", [])]
    
    return schemas.OrderOut(
        id=order.id,
        code=order.code,
        client_name=order.client_name,
        title=order.title,
        description=order.description,
        status=order.status,
        delivery_method=order.delivery_method,
        due_date=order.due_date,
        delivered_date=order.delivered_date,
        abono_image_url=order.abono_image_url,
        items=[schemas.OrderItemOut(
            id=item.id,
            description=item.description,
            quantity=item.quantity,
            due_date=item.due_date,
            price=item.price,
            paid_amount=item.paid_amount,
            uniform_variant=item.uniform_variant,
        ) for item in order.items],
        receipts=receipts,
        uniform_revision=uniform_revision(order),
        **totals
    )


@internal.delete("/orders/{code}", status_code=204)
def delete_order(code: str, db: Session = Depends(get_db)):
    order = db.query(models.Order).filter(models.Order.code == code).first()
    if not order:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")
    db.delete(order)
    db.commit()
    return Response(status_code=204)


# ==================== ENDPOINTS DE PRODUCTOS ====================

@internal.get("/categorias", response_model=List[schemas.CategoriaOut])
def get_categorias(db: Session = Depends(get_db)):
    """Obtiene todas las categorías activas"""
    categorias = db.query(models.Categoria).filter(models.Categoria.activo == True).all()
    return categorias


@internal.post("/categorias", response_model=schemas.CategoriaOut, status_code=201)
def create_categoria(payload: schemas.CategoriaCreate, db: Session = Depends(get_db)):
    """Crea una categoría, validando duplicados por nombre case-insensitive"""
    nombre_norm = payload.nombre.strip()
    if not nombre_norm:
        raise HTTPException(status_code=400, detail="Nombre de categoría vacío")
    # Case-insensitive search
    existing = db.query(models.Categoria).filter(models.Categoria.nombre.ilike(nombre_norm)).first()
    if existing:
        raise HTTPException(status_code=409, detail="Categoría ya existe")
    cat = models.Categoria(nombre=nombre_norm, descripcion=payload.descripcion, icono=payload.icono)
    db.add(cat)
    db.commit()
    db.refresh(cat)
    return cat


# ==================== CLIENTES ====================

@internal.get("/clientes", response_model=List[schemas.ClienteOut])
def get_clientes(
    search: Optional[str] = None,
    tipo: Optional[str] = None,
    activo: bool = True,
    db: Session = Depends(get_db)
):
    """
    Obtiene clientes con filtros opcionales:
    - search: busca en nombre, email, teléfono y RUT
    - tipo: filtra por tipo (particular|empresa)
    - activo: solo clientes activos (default True)
    """
    query = db.query(models.Cliente).filter(models.Cliente.activo == activo)
    
    if tipo:
        query = query.filter(models.Cliente.tipo == tipo)
    
    if search:
        search_pattern = f"%{search}%"
        query = query.filter(
            (models.Cliente.nombre.ilike(search_pattern)) |
            (models.Cliente.email.ilike(search_pattern)) |
            (models.Cliente.telefono.ilike(search_pattern)) |
            (models.Cliente.rut.ilike(search_pattern))
        )
    
    clientes = query.order_by(models.Cliente.nombre).all()
    return clientes


@internal.get("/clientes/{cliente_id}", response_model=schemas.ClienteOut)
def get_cliente(cliente_id: int, db: Session = Depends(get_db)):
    """Obtiene un cliente por ID"""
    cliente = db.query(models.Cliente).filter(models.Cliente.id == cliente_id).first()
    if not cliente:
        raise HTTPException(status_code=404, detail="Cliente no encontrado")
    return cliente


@internal.post("/clientes", response_model=schemas.ClienteOut, status_code=201)
def create_cliente(cliente: schemas.ClienteCreate, db: Session = Depends(get_db)):
    """Crea un nuevo cliente"""
    # Validar RUT único si se proporciona
    if cliente.rut:
        existing = db.query(models.Cliente).filter(models.Cliente.rut == cliente.rut).first()
        if existing:
            raise HTTPException(status_code=409, detail="Ya existe un cliente con ese RUT")
    
    nuevo_cliente = models.Cliente(
        nombre=cliente.nombre,
        email=cliente.email,
        telefono=cliente.telefono,
        direccion=cliente.direccion,
        rut=cliente.rut,
        tipo=cliente.tipo,
        preferencias=cliente.preferencias
    )
    db.add(nuevo_cliente)
    db.commit()
    db.refresh(nuevo_cliente)
    return nuevo_cliente


@internal.put("/clientes/{cliente_id}", response_model=schemas.ClienteOut)
def update_cliente(cliente_id: int, cliente: schemas.ClienteUpdate, db: Session = Depends(get_db)):
    """Actualiza un cliente existente"""
    db_cliente = db.query(models.Cliente).filter(models.Cliente.id == cliente_id).first()
    if not db_cliente:
        raise HTTPException(status_code=404, detail="Cliente no encontrado")
    
    # Validar RUT único si se está cambiando
    if cliente.rut and cliente.rut != db_cliente.rut:
        existing = db.query(models.Cliente).filter(
            models.Cliente.rut == cliente.rut,
            models.Cliente.id != cliente_id
        ).first()
        if existing:
            raise HTTPException(status_code=409, detail="Ya existe un cliente con ese RUT")
    
    # Actualizar solo los campos enviados
    update_data = cliente.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(db_cliente, field, value)
    
    db.commit()
    db.refresh(db_cliente)
    return db_cliente


@internal.delete("/clientes/{cliente_id}", status_code=204)
def delete_cliente(cliente_id: int, db: Session = Depends(get_db)):
    """Elimina (desactiva) un cliente"""
    cliente = db.query(models.Cliente).filter(models.Cliente.id == cliente_id).first()
    if not cliente:
        raise HTTPException(status_code=404, detail="Cliente no encontrado")
    
    # Desactivar en lugar de eliminar
    cliente.activo = False
    db.commit()
    return Response(status_code=204)


# ==================== PRODUCTOS ====================

@internal.get("/productos", response_model=List[schemas.ProductoOut])
def get_productos(
    categoria_id: Optional[int] = None,
    search: Optional[str] = None,
    activo: bool = True,
    db: Session = Depends(get_db)
):
    """
    Obtiene productos con filtros opcionales:
    - categoria_id: filtra por categoría
    - search: busca en nombre y descripción
    - activo: solo productos activos (default True)
    """
    from sqlalchemy.orm import joinedload
    
    query = db.query(models.Producto).options(joinedload(models.Producto.categoria)).filter(models.Producto.activo == activo)
    
    if categoria_id:
        query = query.filter(models.Producto.categoria_id == categoria_id)
    
    if search:
        search_pattern = f"%{search}%"
        query = query.filter(
            (models.Producto.nombre.ilike(search_pattern)) |
            (models.Producto.descripcion.ilike(search_pattern))
        )
    
    productos = query.order_by(models.Producto.nombre).all()
    return productos


@internal.get("/productos/{producto_id}", response_model=schemas.ProductoOut)
def get_producto(producto_id: int, db: Session = Depends(get_db)):
    """Obtiene un producto por ID"""
    producto = db.query(models.Producto).filter(models.Producto.id == producto_id).first()
    if not producto:
        raise HTTPException(status_code=404, detail="Producto no encontrado")
    return producto


@internal.post("/productos", response_model=schemas.ProductoOut, status_code=201)
def create_producto(producto: schemas.ProductoCreate, db: Session = Depends(get_db)):
    """Crea un nuevo producto"""
    # Generar código automáticamente SOLO si tiene categoría
    # Si no tiene categoría, dejar codigo=None hasta que se asigne
    codigo = None
    if producto.categoria_id:
        codigo = producto.codigo if hasattr(producto, 'codigo') and producto.codigo else generar_codigo_producto(db, producto.categoria_id)
    
    nuevo_producto = models.Producto(
        codigo=codigo,
        nombre=producto.nombre,
        categoria_id=producto.categoria_id,
        descripcion=producto.descripcion,
        presentacion=producto.presentacion,
        precio_base=producto.precio_base,
        requiere_cotizacion=producto.requiere_cotizacion,
        unidad_medida=producto.unidad_medida,
        tags=producto.tags,
        especificaciones=producto.especificaciones
    )
    db.add(nuevo_producto)
    db.commit()
    db.refresh(nuevo_producto)
    return nuevo_producto


def generar_codigo_producto(db: Session, categoria_id: int = None):
    """Genera código único para producto tipo PAP-001 basado en categoría"""
    import time
    
    # Mapeo especial para categorías
    CATEGORY_CODE_MAP = {
        'Gran Formato': 'GRF',  # GRA ya ocupado por Grabados
        'Grabados': 'GRA',
    }
    
    # Obtener prefijo de categoría
    prefijo = "GEN"
    if categoria_id:
        cat = db.query(models.Categoria).filter(models.Categoria.id == categoria_id).first()
        if cat and cat.nombre:
            # Usar mapeo personalizado si existe
            if cat.nombre in CATEGORY_CODE_MAP:
                prefijo = CATEGORY_CODE_MAP[cat.nombre]
            else:
                prefijo = cat.nombre[:3].upper().replace(" ", "")
    
    # Contar productos con ese prefijo para obtener siguiente número
    from sqlalchemy import func
    count = db.query(func.count(models.Producto.id)).filter(
        models.Producto.codigo.like(f"{prefijo}-%")
    ).scalar() or 0
    
    # Generar código
    numero = count + 1
    codigo = f"{prefijo}-{str(numero).zfill(3)}"
    
    # Verificar unicidad (por si hay conflicto)
    max_intentos = 10
    for _ in range(max_intentos):
        existe = db.query(models.Producto).filter(models.Producto.codigo == codigo).first()
        if not existe:
            return codigo
        # Si existe, incrementar
        numero += 1
        codigo = f"{prefijo}-{str(numero).zfill(3)}"
    
    # Fallback: usar timestamp
    return f"{prefijo}-{int(time.time() % 10000)}"


@internal.post("/productos/bulk", response_model=schemas.ProductoBulkUpsertResponse)
def bulk_upsert_products(payload: schemas.ProductoBulkUpsertRequest, db: Session = Depends(get_db)):
    """Realiza upsert masivo de productos y soft-deletes.
    - updates: si viene id, intenta actualizar; si no, crea.
    - deletes: lista de ids a desactivar (activo=False)
    - new_categories: lista de nombres de categoría a crear si no existen
    Todo se realiza en una transacción.
    Genera códigos automáticamente para productos nuevos.
    """
    created_categories = []
    processed_rows = []
    try:
        # Normalizar y crear new_categories primero
        for nombre in payload.new_categories or []:
            n = nombre.strip()
            if not n:
                continue
            # case-insensitive
            exist = db.query(models.Categoria).filter(models.Categoria.nombre.ilike(n)).first()
            if not exist:
                cat = models.Categoria(nombre=n)
                db.add(cat)
                db.flush()
                created_categories.append(cat)

        # Procesar updates
        for up in payload.updates or []:
            # resolver categoria_nombre a categoria_id si viene
            cat_id = up.categoria_id
            if getattr(up, 'categoria_nombre', None):
                name = up.categoria_nombre.strip()
                if name:
                    cat = db.query(models.Categoria).filter(models.Categoria.nombre.ilike(name)).first()
                    if not cat:
                        cat = models.Categoria(nombre=name)
                        db.add(cat)
                        db.flush()
                        created_categories.append(cat)
                    cat_id = cat.id

            if up.id:
                # actualizar existente
                prod = db.query(models.Producto).filter(models.Producto.id == up.id).first()
                if not prod:
                    # crear si no existe (tiene id pero no se encontró)
                    # Generar código si no viene
                    codigo = up.codigo if up.codigo else generar_codigo_producto(db, cat_id)
                    prod = models.Producto(
                        codigo=codigo,
                        nombre=up.nombre,
                        categoria_id=cat_id,
                        presentacion=up.presentacion,
                        precio_base=up.precio_base,
                        requiere_cotizacion=bool(up.requiere_cotizacion),
                        unidad_medida=up.unidad_medida,
                        descripcion=up.descripcion,
                        activo=bool(up.activo)
                    )
                    db.add(prod)
                    db.flush()
                else:
                    # Actualizar producto existente
                    # Si no tiene código y ahora se asigna categoría, generar código
                    if not prod.codigo and cat_id:
                        prod.codigo = generar_codigo_producto(db, cat_id)
                    
                    prod.nombre = up.nombre
                    prod.categoria_id = cat_id
                    prod.presentacion = up.presentacion
                    prod.precio_base = up.precio_base
                    prod.requiere_cotizacion = bool(up.requiere_cotizacion)
                    prod.unidad_medida = up.unidad_medida
                    prod.descripcion = up.descripcion
                    prod.activo = bool(up.activo)
                    db.add(prod)
                db.flush()
                processed_rows.append(prod)
            else:
                # crear nuevo producto (sin id)
                # Generar código automáticamente SOLO si tiene categoría
                codigo = generar_codigo_producto(db, cat_id) if cat_id else None
                prod = models.Producto(
                    codigo=codigo,
                    nombre=up.nombre,
                    categoria_id=cat_id,
                    presentacion=up.presentacion,
                    precio_base=up.precio_base,
                    requiere_cotizacion=bool(up.requiere_cotizacion),
                    unidad_medida=up.unidad_medida,
                    descripcion=up.descripcion,
                    activo=bool(up.activo)
                )
                db.add(prod)
                db.flush()
                processed_rows.append(prod)

        # Procesar deletes como soft-delete
        for did in payload.deletes or []:
            p = db.query(models.Producto).filter(models.Producto.id == did).first()
            if p:
                p.activo = False
                db.add(p)

        db.commit()

        # Refrescar rows para devolver con relaciones
        from sqlalchemy.orm import joinedload
        result_rows = []
        for prod in processed_rows:
            r = db.query(models.Producto).options(joinedload(models.Producto.categoria)).filter(models.Producto.id == prod.id).first()
            if r:
                result_rows.append(r)

        return schemas.ProductoBulkUpsertResponse(
            rows=result_rows,
            created_categories=created_categories
        )
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))


@internal.put("/productos/{producto_id}", response_model=schemas.ProductoOut)
def update_producto(producto_id: int, producto: schemas.ProductoUpdate, db: Session = Depends(get_db)):
    """Actualiza un producto existente"""
    db_producto = db.query(models.Producto).filter(models.Producto.id == producto_id).first()
    if not db_producto:
        raise HTTPException(status_code=404, detail="Producto no encontrado")
    
    # Actualizar solo los campos enviados
    update_data = producto.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(db_producto, field, value)
    
    db.commit()
    db.refresh(db_producto)
    return db_producto


@internal.delete("/productos/{producto_id}", status_code=204)
def delete_producto(producto_id: int, db: Session = Depends(get_db)):
    """Elimina (desactiva) un producto"""
    producto = db.query(models.Producto).filter(models.Producto.id == producto_id).first()
    if not producto:
        raise HTTPException(status_code=404, detail="Producto no encontrado")
    
    # Desactivar en lugar de eliminar
    producto.activo = False
    db.commit()
    return Response(status_code=204)


app.include_router(internal)
