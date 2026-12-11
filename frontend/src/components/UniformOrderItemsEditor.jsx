import { useRef } from "react";

function pesos(value) {
  return Number(value || 0).toLocaleString("es-CL");
}

export default function UniformOrderItemsEditor({ items, originalItems, catalog, catalogError, editable, onItemsChange, onRefreshCatalog }) {
  const nextId = useRef(0);
  function update(index, values) {
    onItemsChange(current => current.map((item, i) => i === index ? { ...item, ...values } : item));
  }

  function selectVariant(index, sku) {
    const selected = catalog.find(variant => variant.sku === sku);
    if (!selected) return;
    const item = items[index];
    const restored = !Number.isInteger(item.id) && originalItems.find(line =>
      line.uniform_variant?.sku === sku && !items.some(current => current.id === line.id));
    const original = restored || originalItems.find(line => line.id === item.id);
    const originalSku = original?.uniform_variant?.sku === sku;
    const unitPrice = originalSku ? original.price / original.quantity : selected.unit_price;
    update(index, {
      ...(restored ? { id: restored.id } : {}),
      uniform_variant: originalSku ? original.uniform_variant : {
        sku: selected.sku, garment: selected.garment, size: selected.size,
      },
      description: originalSku ? original.description : `${selected.garment} · Talla ${selected.size}`.slice(0, 255),
      price: unitPrice * Number(item.quantity),
    });
  }

  function changeQuantity(index, quantity) {
    const item = items[index];
    const original = originalItems.find(line => line.id === item.id);
    const selected = catalog?.find(variant => variant.sku === item.uniform_variant?.sku);
    const unitPrice = original?.uniform_variant?.sku === item.uniform_variant?.sku
      ? original.price / original.quantity : selected?.unit_price;
    update(index, {
      quantity,
      ...(Number.isInteger(Number(quantity)) && Number(quantity) > 0 && unitPrice != null
        ? { price: unitPrice * Number(quantity) } : {}),
    });
  }

  function addItem() {
    const selected = catalog?.find(variant => !items.some(item => item.uniform_variant?.sku === variant.sku));
    if (!selected) return;
    const restored = originalItems.find(line => line.uniform_variant?.sku === selected.sku
      && !items.some(item => item.id === line.id));
    if (restored) {
      onItemsChange(current => [...current, { ...restored }]);
      return;
    }
    onItemsChange(current => [...current, {
      id: `new-${++nextId.current}`,
      description: `${selected.garment} · Talla ${selected.size}`.slice(0, 255),
      quantity: 1,
      price: selected.unit_price,
      paid_amount: 0,
      due_date: null,
      uniform_variant: { sku: selected.sku, garment: selected.garment, size: selected.size },
    }]);
  }

  const canAdd = catalog?.some(variant => !items.some(item => item.uniform_variant?.sku === variant.sku));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold">Ítems del pedido</h4>
        <button type="button" onClick={addItem} disabled={!editable || !canAdd}
          className="rounded-xl bg-sky-100 px-3 py-1 text-sm font-medium text-sky-700 disabled:opacity-50">
          + Agregar prenda
        </button>
      </div>
      {catalogError && <p role="alert" className="text-sm text-rose-700">{catalogError}</p>}
      <button type="button" onClick={onRefreshCatalog} className="text-sm font-medium text-sky-700 underline">
        Actualizar catálogo y precios seleccionados
      </button>
      {!catalog && !catalogError && <p role="status" className="text-sm">Cargando catálogo…</p>}
      {!editable && <p className="text-sm text-slate-600">Las prendas no se pueden modificar en este estado.</p>}
      {items.map((item, index) => {
        const variant = item.uniform_variant;
        const original = originalItems.find(line => line.id === item.id);
        const paid = Number(item.paid_amount) || 0;
        return (
          <section key={item.id} className="space-y-3 rounded-lg border border-slate-200 p-3">
            <p className="break-words font-medium">
              {variant ? `${variant.garment} · Talla ${variant.size}` : item.description}
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {variant && (
                <label className="text-sm sm:col-span-2">
                  Prenda y talla
                  <select aria-label={`Prenda y talla ${index + 1}`} value={variant.sku}
                    disabled={!editable || !catalog} onChange={event => selectVariant(index, event.target.value)}
                    className="mt-1 w-full min-w-0 rounded-xl border border-slate-300 px-3 py-2">
                    {!catalog?.some(option => option.sku === variant.sku) && (
                      <option value={variant.sku}>{variant.garment} · Talla {variant.size} (no disponible)</option>
                    )}
                    {catalog?.map(option => (
                      <option key={option.sku} value={option.sku}
                        disabled={items.some((other, i) => i !== index && other.uniform_variant?.sku === option.sku)}>
                        {option.garment} · Talla {option.size}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {variant && (
                <label className="text-sm">
                  Cantidad
                  <input aria-label={`Cantidad ${index + 1}`} type="number" min="1" max="99" step="1"
                    readOnly={!editable}
                    value={item.quantity} onChange={event => changeQuantity(index, event.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
                </label>
              )}
              <label className="text-sm">
                Precio total
                <input aria-label={`Precio total ${index + 1}`} readOnly value={`$${pesos(item.price)}`}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
              </label>
              <label className="text-sm">
                Abono
                <input aria-label={`Abono ${index + 1}`} inputMode="numeric" value={paid ? pesos(paid) : ""}
                  onChange={event => {
                    const amount = Number(event.target.value.replace(/[^0-9]/g, "")) || 0;
                    if (amount <= item.price) update(index, { paid_amount: amount });
                  }}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
              </label>
              <label className="text-sm">
                Fecha entrega
                <input aria-label={`Fecha entrega ${index + 1}`} type="date" value={item.due_date ?? ""} readOnly={!editable}
                  onChange={event => update(index, { due_date: event.target.value })}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
              </label>
              {variant && (
                <div className="flex items-end">
                  <button type="button" disabled={!editable || paid > 0 || (original?.paid_amount || 0) > 0 || items.filter(line => line.uniform_variant).length <= 1}
                    onClick={() => onItemsChange(current => current.filter((_, i) => i !== index))}
                    className="rounded-xl border border-rose-300 px-3 py-2 text-sm text-rose-700 disabled:opacity-50">
                    Quitar prenda {index + 1}
                  </button>
                </div>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
