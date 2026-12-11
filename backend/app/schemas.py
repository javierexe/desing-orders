# app/schemas.py
from pydantic import BaseModel, field_validator, model_validator, ConfigDict
from typing import Literal, Optional, List
from datetime import date
from datetime import datetime

# Esquema para ítem de pedido
class OrderItemBase(BaseModel):
    description: str
    quantity: int = 1
    due_date: Optional[date] = None
    price: int = 0  # Precio en pesos chilenos
    paid_amount: int = 0  # Monto abonado en pesos chilenos

class OrderItemCreate(OrderItemBase):
    pass

class OrderItemUpdate(OrderItemCreate):
    id: Optional[int] = None
    uniform_variant: Optional[dict[str, str]] = None


class OrderItemOut(OrderItemBase):
    id: int
    uniform_variant: Optional[dict[str, str]] = None


class UniformRevision(BaseModel):
    uniform_revision: Optional[str] = None


class OrderBase(BaseModel):
    client_name: str
    title: str
    description: Optional[str] = None
    status: Optional[str] = "pre-pedido"  # pre-pedido|recibido|diseño|producción|listo|entregado|cancelado
    delivery_method: Literal["retiro", "despacho"]
    due_date: Optional[date] = None
    delivered_date: Optional[date] = None
    ready_date: Optional[date] = None
    items: List[OrderItemCreate] = []
    abono_image_url: Optional[str] = None
    # Lista de comprobantes (solo para API nueva)
    receipts: Optional[List["OrderReceiptOut"]] = []

    # Limpia espacios
    @field_validator("client_name", "title", "description", mode="before")
    @classmethod
    def _strip_strings(cls, v):
        if isinstance(v, str):
            v = v.strip()
            if v == "":
                return None
        return v

    # Permite "" -> None en fecha
    @field_validator("due_date", "delivered_date", mode="before")
    @classmethod
    def _empty_date_to_none(cls, v):
        return None if v == "" else v

class OrderCreate(OrderBase):
    pass

class OrderUpdate(BaseModel):
    client_name: Optional[str] = None
    title: Optional[str] = None
    delivery_method: Optional[Literal["retiro", "despacho"]] = None
    due_date: Optional[date] = None
    delivered_date: Optional[date] = None
    ready_date: Optional[date] = None
    description: Optional[str] = None
    status: Optional[str] = None  # pre-pedido|recibido|diseño|producción|listo|entregado|cancelado
    items: Optional[List[OrderItemUpdate]] = None
    abono_image_url: Optional[str] = None
    receipts: Optional[List["OrderReceiptCreate"]] = None
    uniform_revision: Optional[str] = None
    uniform_edit_confirmed: bool = False

    @model_validator(mode="before")
    @classmethod
    def _strict_uniform_quantities(cls, value):
        if isinstance(value, dict) and value.get("uniform_revision") is not None:
            for item in value.get("items") or []:
                if isinstance(item, dict) and "quantity" in item and type(item["quantity"]) is not int:
                    raise ValueError("La cantidad de uniformes debe ser un entero.")
        return value

    @field_validator("client_name", "title", "description", mode="before")
    @classmethod
    def _strip_strings(cls, v):
        if isinstance(v, str):
            v = v.strip()
            if v == "":
                return None
        return v

    @field_validator("due_date", "delivered_date", mode="before")
    @classmethod
    def _empty_date_to_none(cls, v):
        return None if v == "" else v

class OrderOut(OrderBase):
    id: int
    code: str
    status: str  # pre-pedido|recibido|diseño|producción|listo|entregado|cancelado
    items: List[OrderItemOut] = []
    ready_date: Optional[date] = None
    abono_image_url: Optional[str] = None
    receipts: Optional[List["OrderReceiptOut"]] = []
    total_price: Optional[int] = None  # Suma de precios de todos los items en pesos chilenos
    total_paid: Optional[int] = None   # Suma de abonos de todos los items en pesos chilenos
    pending_amount: Optional[int] = None  # Diferencia entre total_price y total_paid en pesos chilenos
    auto_status_changed: Optional[bool] = None  # Indica si el status cambió automáticamente
    uniform_revision: Optional[str] = None

    # Pydantic v2: usa model_config en lugar de Config
    model_config = ConfigDict(from_attributes=True)


# Schemas para comprobantes
class OrderReceiptBase(BaseModel):
    url: str
    filename: Optional[str] = None
    storage_key: Optional[str] = None  # Supabase Storage path

class OrderReceiptCreate(OrderReceiptBase):
    pass

class OrderReceiptOut(OrderReceiptBase):
    id: int
    uploaded_at: datetime

OrderBase.model_rebuild()


# ==================== CATEGORIAS ====================
class CategoriaBase(BaseModel):
    nombre: str
    descripcion: Optional[str] = None
    icono: Optional[str] = None

class CategoriaCreate(CategoriaBase):
    pass

class CategoriaOut(CategoriaBase):
    id: int
    activo: bool
    
    model_config = ConfigDict(from_attributes=True)


# ==================== PRODUCTOS ====================
class ProductoBase(BaseModel):
    codigo: Optional[str] = None
    nombre: str
    categoria_id: Optional[int] = None
    descripcion: Optional[str] = None
    presentacion: Optional[str] = None
    precio_base: Optional[int] = None  # Precio en pesos chilenos
    requiere_cotizacion: bool = False
    unidad_medida: Optional[str] = None
    tags: Optional[List[str]] = []
    especificaciones: Optional[dict] = None  # JSONB field

class ProductoCreate(ProductoBase):
    pass

class ProductoUpdate(BaseModel):
    nombre: Optional[str] = None
    categoria_id: Optional[int] = None
    descripcion: Optional[str] = None
    presentacion: Optional[str] = None
    precio_base: Optional[int] = None
    requiere_cotizacion: Optional[bool] = None
    unidad_medida: Optional[str] = None
    tags: Optional[List[str]] = None
    especificaciones: Optional[dict] = None
    activo: Optional[bool] = None

class ProductoOut(ProductoBase):
    id: int
    activo: bool
    created_at: datetime
    updated_at: datetime
    categoria: Optional[CategoriaOut] = None  # Relación con categoría
    
    model_config = ConfigDict(from_attributes=True)


# ==================== UPSET / BULK SCHEMAS PARA PRODUCTOS ====================
from pydantic import Field

class ProductoUpsert(BaseModel):
    id: Optional[int] = None
    codigo: Optional[str] = None  # Generado automáticamente si no viene
    nombre: str
    categoria_id: Optional[int] = None
    categoria_nombre: Optional[str] = None
    presentacion: Optional[str] = None
    precio_base: Optional[int] = Field(default=None, ge=0)
    requiere_cotizacion: Optional[bool] = False
    unidad_medida: Optional[str] = None
    descripcion: Optional[str] = None
    activo: Optional[bool] = True

class ProductoBulkUpsertRequest(BaseModel):
    updates: List[ProductoUpsert] = []
    deletes: List[int] = []
    new_categories: List[str] = []

class ProductoBulkUpsertResponse(BaseModel):
    rows: List[ProductoOut] = []
    created_categories: List[CategoriaOut] = []



# ==================== CLIENTES ====================
class ClienteBase(BaseModel):
    nombre: str
    contacto: Optional[str] = None  # Nombre del contacto (principalmente para empresas)
    email: Optional[str] = None
    telefono: Optional[str] = None
    direccion: Optional[str] = None
    rut: Optional[str] = None
    tipo: Literal["particular", "empresa"] = "particular"
    giro: Optional[str] = None  # Giro o rubro de la empresa
    preferencias: Optional[dict] = None  # JSONB field

class ClienteCreate(ClienteBase):
    pass

class ClienteUpdate(BaseModel):
    nombre: Optional[str] = None
    contacto: Optional[str] = None
    email: Optional[str] = None
    telefono: Optional[str] = None
    direccion: Optional[str] = None
    rut: Optional[str] = None
    tipo: Optional[Literal["particular", "empresa"]] = None
    giro: Optional[str] = None
    preferencias: Optional[dict] = None
    activo: Optional[bool] = None

class ClienteOut(ClienteBase):
    id: int
    activo: bool
    created_at: datetime
    updated_at: datetime
    
    model_config = ConfigDict(from_attributes=True)

