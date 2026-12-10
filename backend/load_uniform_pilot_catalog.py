"""Load the San Francisco pilot catalog into an explicitly selected database.

Example for a local database:
    python backend/load_uniform_pilot_catalog.py --database-url sqlite:////path/to/local.db

The database must already contain the product catalog schema. Review the target
and back up its data before running this against any shared database.
"""

import argparse

from sqlalchemy import MetaData, Table, create_engine, func, select


SIZES = ("4", "6", "8", "10", "12", "14", "16", "XS", "S", "M", "L", "XL", "XXL", "XXXL")
GARMENTS = (
    ("POL", "Polerón", 35900),
    ("BUZO", "Pantalón Buzo", 18900),
    ("PIQUE", "Polera Piqué", 18900),
    ("DEP", "Polera Deportiva", 18900),
    ("CULML", "Polera Cultura ML", 17900),
    ("CULMC", "Polera Cultura MC", 16900),
    ("CIERRE", "Polerón con Cierre", 36900),
)
CATALOG_ID = "san-francisco-v1"


def load_catalog(connection):
    products = Table("productos", MetaData(), autoload_with=connection)
    desired = {
        f"SF-{code}-{size}": (name, size, price)
        for code, name, price in GARMENTS
        for size in SIZES
    }
    existing = connection.execute(select(products)).mappings().all()
    by_sku = {product["codigo"]: product for product in existing if product["codigo"]}

    for sku in desired:
        product = by_sku.get(sku)
        if product is not None and (
            not isinstance(product["especificaciones"], dict)
            or product["especificaciones"].get("uniform_pilot_catalog") != CATALOG_ID
        ):
            raise ValueError(f"SKU {sku} already belongs to another product; no changes made.")

    for product in existing:
        specs = product["especificaciones"]
        if not isinstance(specs, dict) or not isinstance(specs.get("uniform_pilot_size"), str):
            continue
        if product["nombre"].strip().casefold() == "polera demo":
            remaining = {key: value for key, value in specs.items() if key != "uniform_pilot_size"}
            connection.execute(
                products.update().where(products.c.id == product["id"])
                .values(especificaciones=remaining, updated_at=func.current_timestamp())
            )
        elif (
            product["codigo"] not in desired
            and product["activo"]
            and not product["requiere_cotizacion"]
            and product["precio_base"] is not None
            and product["precio_base"] > 0
            and product["codigo"] is not None
            and specs["uniform_pilot_size"].strip()
        ):
            raise ValueError(
                f"Unexpected active pilot SKU {product['codigo']}; review it before loading the catalog."
            )

    for sku, (name, size, price) in desired.items():
        product = by_sku.get(sku)
        specs = dict(product["especificaciones"]) if product else {}
        specs.update(uniform_pilot_catalog=CATALOG_ID, uniform_pilot_size=size)
        values = {
            "nombre": name,
            "precio_base": price,
            "requiere_cotizacion": False,
            "especificaciones": specs,
            "activo": True,
            "updated_at": func.current_timestamp(),
        }
        if product:
            connection.execute(products.update().where(products.c.id == product["id"]).values(**values))
        else:
            connection.execute(products.insert().values(
                codigo=sku, created_at=func.current_timestamp(), **values
            ))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database-url", required=True, help="Explicit database URL to update")
    args = parser.parse_args()
    url = args.database_url
    if url.startswith("postgres://"):
        url = url.replace("postgres://", "postgresql+psycopg://", 1)
    elif url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+psycopg://", 1)
    engine = create_engine(url)
    try:
        with engine.begin() as connection:
            load_catalog(connection)
    finally:
        engine.dispose()
    print("Loaded 98 San Francisco pilot variants.")


if __name__ == "__main__":
    main()
