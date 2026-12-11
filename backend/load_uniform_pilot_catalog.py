"""Update the San Francisco catalog in an explicitly selected database.

Use --dry-run to inspect changes before applying them. Back up shared databases
and review the target URL before running this script.
"""

import argparse

from sqlalchemy import MetaData, Table, create_engine, func, select


CATALOG_ID = "san-francisco-v1"
SCHOOL = "san-francisco"


def catalog():
    hoodie = {"4": 32900, "6": 32900, "8": 32900, **dict.fromkeys(("10", "12", "14", "16"), 34900),
              **dict.fromkeys(("XS", "S", "M", "L", "XL"), 35900)}
    trousers = {**dict.fromkeys(("4", "6", "8", "10"), 17900),
                **dict.fromkeys(("12", "14", "16", "XS", "S", "M"), 18900),
                **dict.fromkeys(("L", "XL"), 19900)}
    shirts = {**dict.fromkeys(("4", "6", "8", "10"), 17900),
              **dict.fromkeys(("12", "S", "M"), 18900),
              **dict.fromkeys(("L", "XL", "XXL"), 19900)}
    pique = {**dict.fromkeys(("4", "6", "8", "10"), 18900),
             **dict.fromkeys(("12", "S", "M", "L", "XL"), 19000)}
    families = (
        ("POL", "Polerón", hoodie, ("",), ("",)),
        ("CIERRE", "Polerón con Cierre", {s: p + 2000 for s, p in hoodie.items()}, ("",), ("",)),
        ("BUZO", "Pantalón Buzo", trousers, ("",), ("",)),
        ("DEP", "Polera Deportiva", shirts, ("corta", "larga"), ("",)),
        ("CUL", "Polera Cultura", shirts, ("corta", "larga"), ("",)),
        ("PIQUE", "Polera Piqué", pique, ("",), ("azul", "blanca")),
    )
    result = {}
    for code, garment, prices, sleeves, colors in families:
        for sleeve in sleeves:
            for color in colors:
                for size, price in prices.items():
                    # The older Cultura codes explicitly identify their sleeve.
                    variant_code = ({"corta": "CULMC", "larga": "CULML"}.get(sleeve, code)
                                    if code == "CUL" else code)
                    suffix = (f"-{'MC' if sleeve == 'corta' else 'ML'}" if code == "DEP"
                              else f"-{'AZ' if color == 'azul' else 'BL'}" if color else "")
                    sku = f"SF-{variant_code}{suffix}-{size}"
                    result[sku] = (garment, size, sleeve, color, price)
    return result


def load_catalog(connection, dry_run=False):
    products = Table("productos", MetaData(), autoload_with=connection)
    desired = catalog()
    existing = connection.execute(select(products)).mappings().all()
    by_sku = {p["codigo"]: p for p in existing if p["codigo"]}
    for sku, (garment, size, sleeve, color, _) in desired.items():
        product = by_sku.get(sku)
        if product and (not isinstance(product["especificaciones"], dict)
                        or product["especificaciones"].get("uniform_pilot_catalog") != CATALOG_ID):
            raise ValueError(f"SKU {sku} already belongs to another product; no changes made.")
        if product:
            specs = product["especificaciones"]
            old_name = (f"Polera Cultura {'MC' if sleeve == 'corta' else 'ML'}"
                        if garment == "Polera Cultura" else garment)
            legacy_sku = sku.startswith(("SF-POL-", "SF-CIERRE-", "SF-BUZO-", "SF-CULMC-", "SF-CULML-"))
            expected = {"uniform_school": SCHOOL, "uniform_garment": garment,
                        "uniform_sleeve": sleeve, "uniform_color": color}
            if (specs.get("uniform_pilot_size") != size
                    or product["nombre"] not in (garment, old_name)
                    or any(key in specs and specs[key] != value for key, value in expected.items())
                    or (not legacy_sku and any(key not in specs for key in expected))):
                raise ValueError(f"SKU {sku} has conflicting variant metadata; no changes made.")
    for product in existing:
        specs = product["especificaciones"]
        if (isinstance(specs, dict) and specs.get("uniform_school") == SCHOOL
                and specs.get("uniform_pilot_catalog") != CATALOG_ID
                and product["activo"] and not product["requiere_cotizacion"]
                and product["precio_base"] and product["precio_base"] > 0
                and product["codigo"] and isinstance(specs.get("uniform_pilot_size"), str)
                and specs["uniform_pilot_size"].strip()
                and all(isinstance(specs.get(key), str)
                        for key in ("uniform_garment", "uniform_sleeve", "uniform_color"))):
            raise ValueError(f"Unexpected active school SKU {product['codigo']}; review it before updating.")
    counts = {"created": 0, "updated": 0, "deactivated": 0}
    for product in existing:
        specs = product["especificaciones"]
        if isinstance(specs, dict) and specs.get("uniform_pilot_catalog") == CATALOG_ID:
            if product["codigo"] not in desired and product["activo"]:
                counts["deactivated"] += 1
                if not dry_run:
                    connection.execute(products.update().where(products.c.id == product["id"])
                                       .values(activo=False, updated_at=func.current_timestamp()))
    for sku, (garment, size, sleeve, color, price) in desired.items():
        product = by_sku.get(sku)
        specs = dict(product["especificaciones"]) if product else {}
        specs.update(uniform_pilot_catalog=CATALOG_ID, uniform_pilot_size=size,
                     uniform_school=SCHOOL, uniform_garment=garment, uniform_sleeve=sleeve,
                     uniform_color=color)
        values = dict(nombre=garment, precio_base=price, requiere_cotizacion=False,
                      especificaciones=specs, activo=True)
        if product:
            if all(product[key] == value for key, value in values.items()):
                continue
            counts["updated"] += 1
            if not dry_run:
                connection.execute(products.update().where(products.c.id == product["id"])
                                   .values(**values, updated_at=func.current_timestamp()))
        else:
            counts["created"] += 1
            if not dry_run:
                connection.execute(products.insert().values(
                    codigo=sku, created_at=func.current_timestamp(),
                    updated_at=func.current_timestamp(), **values))
    return counts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database-url", required=True, help="Explicit database URL")
    parser.add_argument("--dry-run", action="store_true", help="Report changes without writing")
    args = parser.parse_args()
    url = args.database_url
    if url.startswith("postgres://"):
        url = url.replace("postgres://", "postgresql+psycopg://", 1)
    elif url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+psycopg://", 1)
    engine = create_engine(url)
    try:
        with engine.begin() as connection:
            counts = load_catalog(connection, dry_run=args.dry_run)
    finally:
        engine.dispose()
    print(f"{'Dry run' if args.dry_run else 'Updated'}: {counts}; {len(catalog())} desired variants.")


if __name__ == "__main__":
    main()
