import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";

const pesos = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });
const attemptsKey = "uniform-pilot-attempts";
const sizeOrder = ["XS", "S", "M", "L", "XL", "XXL", "XXXL"];

function compareSizes(a, b) {
  const aNumber = /^\d+$/.test(a.size);
  const bNumber = /^\d+$/.test(b.size);
  if (aNumber && bNumber) return Number(a.size) - Number(b.size);
  if (aNumber !== bNumber) return aNumber ? -1 : 1;
  const aIndex = sizeOrder.indexOf(a.size.toUpperCase());
  const bIndex = sizeOrder.indexOf(b.size.toUpperCase());
  if (aIndex !== -1 || bIndex !== -1) return (aIndex === -1 ? Infinity : aIndex) - (bIndex === -1 ? Infinity : bIndex);
  return a.size.localeCompare(b.size, "es", { numeric: true });
}

async function attemptFor(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const attempts = JSON.parse(sessionStorage.getItem(attemptsKey) || "{}");
  if (!attempts[fingerprint]) {
    attempts[fingerprint] = crypto.randomUUID();
    sessionStorage.setItem(attemptsKey, JSON.stringify(attempts));
  }
  return { fingerprint, id: attempts[fingerprint] };
}

function forgetAttempt(fingerprint) {
  const attempts = JSON.parse(sessionStorage.getItem(attemptsKey) || "{}");
  delete attempts[fingerprint];
  sessionStorage.setItem(attemptsKey, JSON.stringify(attempts));
}

export default function UniformOrder() {
  const [catalog, setCatalog] = useState(null);
  const [quantities, setQuantities] = useState({});
  const [choices, setChoices] = useState({});
  const [selectionError, setSelectionError] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");
  const [confirmation, setConfirmation] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const sending = useRef(false);

  async function loadCatalog(signal) {
    try {
      const variants = await api.get("/uniform-pilot/catalog", { signal });
      if (!signal?.aborted) setCatalog(variants);
    } catch {
      if (!signal?.aborted) setMessage("No pudimos cargar el catálogo. Intenta nuevamente.");
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    loadCatalog(controller.signal);
    return () => controller.abort();
  }, []);

  const groups = (catalog ?? []).reduce((result, variant) => {
    if (!result.has(variant.garment)) result.set(variant.garment, []);
    result.get(variant.garment).push(variant);
    return result;
  }, new Map());
  const selected = (catalog ?? []).filter(({ sku }) => Object.hasOwn(quantities, sku));
  const total = selected.reduce((sum, { sku, unit_price }) => sum + unit_price * Number(quantities[sku]), 0);

  function addItem(variant, quantity) {
    const amount = Number(quantity);
    if (!Number.isInteger(amount) || amount < 1 || amount > 99) {
      setSelectionError("La cantidad debe ser un número entero entre 1 y 99.");
      return;
    }
    const existing = Number(quantities[variant.sku] ?? 0);
    if (!Number.isInteger(existing) || existing < 0 || existing + amount > 99) {
      setSelectionError("La cantidad total por talla no puede superar 99. Revisa el resumen.");
      return;
    }
    if (!(variant.sku in quantities) && selected.length >= 20) {
      setSelectionError("Puedes agregar hasta 20 prendas y tallas distintas por pedido.");
      return;
    }
    setQuantities({ ...quantities, [variant.sku]: existing + amount });
    setSelectionError("");
  }

  function removeItem(sku) {
    setQuantities(current => {
      const next = { ...current };
      delete next[sku];
      return next;
    });
    setSelectionError("");
  }

  async function submit(event) {
    event.preventDefault();
    if (sending.current || total === 0) return;

    const payload = {
      name: name.trim(),
      phone: phone.trim(),
      items: selected.map(({ sku }) => ({ sku, quantity: Number(quantities[sku]) }))
        .sort((a, b) => a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0),
      expected_total: total,
    };
    sending.current = true;
    setSubmitting(true);
    setMessage("");
    try {
      let attempt;
      try {
        attempt = await attemptFor(payload);
      } catch {
        setMessage("No pudimos guardar el identificador de reintento en esta pestaña. Revisa el almacenamiento del navegador y vuelve a intentar.");
        return;
      }
      const result = await api.post("/uniform-pilot/orders", {
        ...payload,
        request_id: attempt.id,
      });
      try {
        forgetAttempt(attempt.fingerprint);
      } catch {
        setMessage("El pedido fue confirmado, pero no pudimos limpiar el identificador de esta pestaña. Abre una pestaña nueva para otro pedido.");
      }
      setConfirmation(result);
    } catch (error) {
      const detail = error.message.replace(/^HTTP \d+: /, "");
      setMessage(error.message.startsWith("HTTP 409: ")
        ? detail
        : "No pudimos confirmar el pedido. Puedes reenviar los mismos datos.");
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-10 text-slate-900 sm:py-16">
      <div className="mx-auto max-w-3xl">
        <p className="text-sm font-semibold text-sky-800">3D World</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Uniformes San Francisco</h1>
        {confirmation ? (
          <section role="status" className="mt-6 rounded-2xl border border-emerald-200 bg-white p-5">
            <h2 className="text-lg font-semibold">Solicitud ingresada</h2>
            <p className="mt-2">Pedido {confirmation.code} · {pesos.format(confirmation.total_price)}</p>
            <p className="mt-2 text-sm text-slate-600">3D World coordinará el pago y el retiro contigo.</p>
            {message && <p role="alert" className="mt-2 text-sm text-rose-800">{message}</p>}
          </section>
        ) : (
          <form className="mt-6 space-y-5" onSubmit={submit}>
            <fieldset disabled={submitting} className="space-y-3 rounded-2xl border bg-white p-4">
              <legend className="px-1 font-semibold">Prendas y tallas</legend>
              {!catalog && !message && <p role="status">Cargando prendas…</p>}
              {catalog?.length === 0 && <p>Por ahora no hay prendas disponibles.</p>}
              <div className="grid gap-3 sm:grid-cols-2">
                {Array.from(groups, ([garment, variants]) => {
                  const sorted = [...variants].sort(compareSizes);
                  const choice = choices[garment] ?? {};
                  const variant = sorted.find(({ sku }) => sku === choice.sku) ?? sorted[0];
                  return (
                    <section key={garment} className="rounded-xl border border-slate-200 p-3">
                      <h2 className="font-semibold">{garment}</h2>
                      <p className="text-sm text-slate-600">{pesos.format(variant.unit_price)} por unidad</p>
                      <div className="mt-3 flex gap-3">
                        <label className="min-w-0 flex-1 text-sm">
                          Talla
                          <select aria-label={`Talla de ${garment}`} className="mt-1 block w-full rounded-lg border border-slate-300 px-2 py-2"
                            value={variant.sku}
                            onChange={event => setChoices({ ...choices, [garment]: { ...choice, sku: event.target.value } })}>
                            {sorted.map(({ sku, size }) => <option key={sku} value={sku}>{size}</option>)}
                          </select>
                        </label>
                        <label className="w-24 text-sm">
                          Cantidad
                          <input aria-label={`Cantidad para agregar de ${garment}`} className="mt-1 block w-full rounded-lg border border-slate-300 px-2 py-2"
                            type="number" min="1" max="99" step="1"
                            value={choice.quantity ?? "1"}
                            onChange={event => setChoices({ ...choices, [garment]: { ...choice, quantity: event.target.value } })} />
                        </label>
                      </div>
                      <button type="button" className="mt-3 w-full rounded-lg border border-sky-800 px-3 py-2 font-semibold text-sky-800"
                        onClick={() => addItem(variant, choice.quantity ?? "1")}>
                        Agregar al pedido
                      </button>
                    </section>
                  );
                })}
              </div>
              {selectionError && <p role="alert" className="text-sm text-rose-800">{selectionError}</p>}
            </fieldset>
            <fieldset disabled={submitting} className="space-y-3 rounded-2xl border bg-white p-4">
              <legend className="px-1 font-semibold">Resumen del pedido</legend>
              {selected.length === 0 && <p className="text-sm text-slate-600">Aún no has agregado prendas.</p>}
              {selected.map(({ sku, garment, size, unit_price }) => (
                <div key={sku} className="flex flex-wrap items-end gap-3 border-b border-slate-100 pb-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{garment} · Talla {size}</p>
                    <p className="text-sm text-slate-600">{pesos.format(unit_price)} por unidad</p>
                    <p className="text-sm font-semibold">Subtotal {pesos.format(unit_price * Number(quantities[sku]))}</p>
                  </div>
                  <label className="w-24 text-sm">
                    Cantidad
                    <input aria-label={`Cantidad de ${garment}, talla ${size}`}
                      className="mt-1 block w-full rounded-lg border border-slate-300 px-2 py-2"
                      type="number" min="1" max="99" step="1" required
                      value={quantities[sku]}
                      onChange={event => setQuantities({ ...quantities, [sku]: event.target.value })} />
                  </label>
                  <button type="button" aria-label={`Quitar ${garment}, talla ${size}`}
                    className="rounded-lg px-2 py-2 text-sm font-semibold text-rose-800 underline"
                    onClick={() => removeItem(sku)}>
                    Quitar
                  </button>
                </div>
              ))}
            </fieldset>
            <fieldset disabled={submitting} className="space-y-3">
              <legend className="mb-2 font-semibold">Contacto</legend>
              <label className="block">
                Nombre del apoderado
                <input className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"
                  autoComplete="name" required minLength={2} maxLength={200}
                  value={name} onChange={(event) => setName(event.target.value)} />
              </label>
              <label className="block">
                Teléfono
                <input className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"
                  autoComplete="tel" type="tel" required minLength={7} maxLength={30}
                  value={phone} onChange={(event) => setPhone(event.target.value)} />
              </label>
            </fieldset>
            {message && (
              <div>
                <p role="alert" className="text-sm text-rose-800">{message}</p>
                <button type="button" className="mt-1 text-sm font-semibold text-sky-800 underline"
                  onClick={() => { setMessage(""); loadCatalog(); }}>
                  Actualizar catálogo
                </button>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-4">
              <p className="font-semibold">Total {pesos.format(total)}</p>
              <button className="rounded-lg bg-sky-800 px-4 py-2 font-semibold text-white disabled:opacity-50"
                disabled={submitting || total === 0}>
                {submitting ? "Enviando…" : "Enviar pedido"}
              </button>
            </div>
          </form>
        )}
      </div>
    </main>
  );
}
