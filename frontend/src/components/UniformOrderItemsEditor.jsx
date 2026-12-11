import { useRef } from "react";
import { Trash } from "lucide-react";
import { description, snapshot } from "../lib/uniformCatalog";

const letterSizes = ["XS", "S", "M", "L", "XL", "XXL", "XXXL"];

function compareSizes(a, b) {
  const aNumeric = /^\d+$/.test(a.size);
  const bNumeric = /^\d+$/.test(b.size);
  if (aNumeric && bNumeric) return Number(a.size) - Number(b.size);
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  const aIndex = letterSizes.indexOf(a.size.toUpperCase());
  const bIndex = letterSizes.indexOf(b.size.toUpperCase());
  if (aIndex !== -1 || bIndex !== -1) return (aIndex === -1 ? Infinity : aIndex) - (bIndex === -1 ? Infinity : bIndex);
  return a.size.localeCompare(b.size, "es", { numeric: true });
}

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
      ...(restored || {}),
      uniform_garment_draft: undefined,
      uniform_variant: originalSku ? original.uniform_variant : snapshot(selected),
      description: originalSku ? original.description : description(selected),
      price: unitPrice * Number(restored ? restored.quantity : item.quantity),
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
    onItemsChange(current => [...current, {
      id: `new-${++nextId.current}`,
      description: "",
      quantity: 1,
      price: 0,
      paid_amount: 0,
      due_date: null,
      uniform_variant: null,
      uniform_garment_draft: "",
    }]);
  }

  const canAdd = catalog?.some(variant => !items.some(item => item.uniform_variant?.sku === variant.sku));
  const garments = [...new Set((catalog ?? []).map(variant => variant.garment))];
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
        const uniformLine = Boolean(variant) || item.uniform_garment_draft !== undefined;
        const garment = item.uniform_garment_draft ?? variant?.garment ?? "";
        const sizes = (catalog ?? []).filter(option => option.garment === garment).sort(compareSizes);
        return (
          <section key={item.id} className="rounded-lg border border-blue-200 bg-white p-2 shadow-sm">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,2.4fr)_minmax(0,0.8fr)_minmax(0,0.7fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto] lg:items-end">
              {uniformLine ? (
                <>
                <label className="min-w-0 text-sm">
                  Prenda
                  <select aria-label={`Prenda ${index + 1}`} value={garment} title={garment}
                    disabled={!editable || !catalog}
                    onChange={event => update(index, { uniform_variant: null, uniform_garment_draft: event.target.value, description: "", price: 0 })}
                    className="mt-1 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-2 py-2">
                    <option value="">Selecciona una prenda</option>
                    {garment && !garments.includes(garment) && <option value={garment}>{garment} (no disponible)</option>}
                    {garments.map(name => <option key={name} value={name}>{name}</option>)}
                  </select>
                </label>
                <label className="min-w-0 text-sm">
                  Talla
                  <select aria-label={`Talla ${index + 1}`} value={variant?.sku ?? ""}
                    disabled={!editable || !catalog || !garment} onChange={event => selectVariant(index, event.target.value)}
                    className="mt-1 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-2 py-2">
                    <option value="">Selecciona</option>
                    {variant && !sizes.some(option => option.sku === variant.sku) && (
                      <option value={variant.sku}>{variant.size} (no disponible)</option>
                    )}
                    {sizes.map(option => (
                      <option key={option.sku} value={option.sku}
                        disabled={items.some((other, i) => i !== index && other.uniform_variant?.sku === option.sku)}>
                        {[option.sleeve && `Manga ${option.sleeve}`, option.color, option.size].filter(Boolean).join(" · ")}
                      </option>
                    ))}
                  </select>
                </label>
                </>
              ) : (
                <label className="min-w-0 text-sm sm:col-span-2">
                  Producto
                  <input aria-label={`Producto ${index + 1}`} readOnly value={item.description}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
                </label>
              )}
              {uniformLine && (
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
              {uniformLine && (
                <div className="flex items-end">
                  <button type="button" aria-label={`Quitar prenda ${index + 1}`} title={`Quitar prenda ${index + 1}`}
                    disabled={!editable || paid > 0 || (original?.paid_amount || 0) > 0 || items.filter(line => line.uniform_variant || line.uniform_garment_draft !== undefined).length <= 1}
                    onClick={() => onItemsChange(current => current.filter((_, i) => i !== index))}
                    className="rounded-xl border border-rose-300 p-2 text-rose-700 disabled:opacity-50">
                    <Trash className="h-5 w-5" />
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
