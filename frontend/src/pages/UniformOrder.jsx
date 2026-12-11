import { useEffect, useRef, useState } from "react";
import { Minus, Plus, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { compareSizes, schools } from "../lib/uniformCatalog";
import UniformSizeGuide from "../components/UniformSizeGuide";

const pesos = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });
const attemptsKey = "uniform-pilot-attempts";
const initialGarments = ["Polerón", "Pantalón Buzo", "Polera Deportiva", "Polera Piqué"];
const emptyRow = garment => ({ garment, sleeve: "", color: "", size: "", quantity: 0 });
const colorValues = {
  azul: "#1d4ed8", blanca: "#ffffff", blanco: "#ffffff", negro: "#111827", negra: "#111827",
  rojo: "#dc2626", roja: "#dc2626", verde: "#16a34a", gris: "#9ca3af",
  amarillo: "#facc15", amarilla: "#facc15", rosado: "#f9a8d4", rosada: "#f9a8d4",
  naranjo: "#f97316", naranja: "#f97316", morado: "#9333ea", morada: "#9333ea",
  café: "#78350f", cafe: "#78350f", celeste: "#7dd3fc", burdeo: "#881337",
};
function swatchColor(color) {
  return colorValues[color.toLowerCase()] || (typeof CSS !== "undefined" && CSS.supports("color", color) ? color : null);
}
const choiceClass = selected => `min-h-11 rounded-lg border px-3 py-2 text-sm font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700 ${
  selected ? "border-sky-800 bg-sky-800 text-white" : "border-slate-300 bg-white text-slate-800 hover:border-sky-700"
}`;

async function payloadFingerprint(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function attemptFor(payload) {
  const attempts = JSON.parse(sessionStorage.getItem(attemptsKey) || "{}");
  const { school, ...legacyPayload } = payload;
  const legacyFingerprint = await payloadFingerprint(legacyPayload);
  if (school === "san-francisco" && attempts[legacyFingerprint]) {
    return { fingerprint: legacyFingerprint, id: attempts[legacyFingerprint], payload: legacyPayload };
  }
  const fingerprint = await payloadFingerprint(payload);
  if (!attempts[fingerprint]) {
    attempts[fingerprint] = crypto.randomUUID();
    sessionStorage.setItem(attemptsKey, JSON.stringify(attempts));
  }
  return { fingerprint, id: attempts[fingerprint], payload };
}

function forgetAttempt(fingerprint) {
  const attempts = JSON.parse(sessionStorage.getItem(attemptsKey) || "{}");
  delete attempts[fingerprint];
  sessionStorage.setItem(attemptsKey, JSON.stringify(attempts));
}

export default function UniformOrder() {
  const [school, setSchool] = useState("san-francisco");
  const [catalog, setCatalog] = useState(null);
  const [rows, setRows] = useState(() => initialGarments.map(emptyRow));
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");
  const [catalogRecovery, setCatalogRecovery] = useState(false);
  const [confirmation, setConfirmation] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [guide, setGuide] = useState(null);
  const sending = useRef(false);

  async function loadCatalog(selectedSchool, signal) {
    try {
      const variants = await api.get(`/uniform-pilot/catalog?school=${encodeURIComponent(selectedSchool)}`, { signal });
      if (!signal?.aborted) {
        setCatalog(variants);
        setCatalogRecovery(false);
      }
    } catch {
      if (!signal?.aborted) {
        setMessage("No pudimos cargar el catálogo. Intenta nuevamente.");
        setCatalogRecovery(true);
      }
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    loadCatalog(school, controller.signal);
    return () => controller.abort();
  }, [school]);

  const garments = [...new Set((catalog ?? []).map(variant => variant.garment))];
  const selections = rows.map(row => (catalog ?? []).find(v => v.garment === row.garment
    && (v.sleeve || "") === row.sleeve && (v.color || "") === row.color && v.size === row.size));
  const total = selections.reduce((sum, variant, index) =>
    sum + (variant && Number.isInteger(Number(rows[index].quantity)) && Number(rows[index].quantity) > 0
      ? variant.unit_price * Number(rows[index].quantity) : 0), 0);
  const activeRows = rows.map((row, index) => ({ row, variant: selections[index] }))
    .filter(({ row }) => row.quantity > 0);
  const selectedSkus = activeRows.map(({ variant }) => variant?.sku);
  const duplicate = selectedSkus.some((sku, index) => sku && selectedSkus.indexOf(sku) !== index);
  const validItems = activeRows.length > 0 && !duplicate && activeRows.every(({ row, variant }) =>
    variant && Number.isInteger(row.quantity) && row.quantity <= 99);
  const validContact = name.trim().length >= 2 && name.trim().length <= 200
    && phone.trim().length <= 30 && /^\+?[0-9][0-9 ()-]{6,29}$/.test(phone.trim());

  function update(index, changes) {
    setRows(current => current.map((row, i) => i === index ? { ...row, ...changes } : row));
  }

  async function submit(event) {
    event.preventDefault();
    if (sending.current) return;
    const used = new Set();
    const items = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.quantity === 0) continue;
      const variant = selections[i];
      const quantity = Number(row.quantity);
      if (!variant || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
        setMessage("Completa las opciones y una cantidad entre 1 y 99 para cada prenda.");
        return;
      }
      if (used.has(variant.sku)) {
        setMessage("Cada combinación debe aparecer una sola vez; ajusta su cantidad.");
        return;
      }
      used.add(variant.sku);
      items.push({ sku: variant.sku, quantity });
    }
    if (!items.length || items.length > 20) {
      setMessage("Selecciona entre 1 y 20 prendas y tallas distintas.");
      return;
    }
    const payload = {
      school, name: name.trim(), phone: phone.trim(),
      items: items.sort((a, b) => a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0),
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
      const result = await api.post("/uniform-pilot/orders", { ...attempt.payload, request_id: attempt.id });
      try {
        forgetAttempt(attempt.fingerprint);
      } catch {
        setMessage("El pedido fue confirmado, pero no pudimos limpiar el identificador de esta pestaña. Abre una pestaña nueva para otro pedido.");
      }
      setConfirmation(result);
    } catch (error) {
      if (error.message.startsWith("HTTP 409: ")) setCatalogRecovery(true);
      setMessage(error.message.startsWith("HTTP 409: ")
        ? error.message.replace(/^HTTP \d+: /, "")
        : "No pudimos confirmar el pedido. Puedes reenviar los mismos datos.");
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-10 pb-28 text-slate-900 sm:py-16">
      <div className="mx-auto max-w-3xl">
        <img src="/images/ISOLOGOTIPO.svg" alt="3D World" className="h-auto w-36" />
        <h1 className="mt-2 text-3xl font-semibold">Uniformes escolares</h1>
        {confirmation ? (
          <section role="status" className="mt-6 rounded-2xl border border-emerald-200 bg-white p-5">
            <h2 className="text-lg font-semibold">Solicitud ingresada</h2>
            <p className="mt-2">Pedido {confirmation.code} · {pesos.format(confirmation.total_price)}</p>
            <p className="mt-2 text-sm text-slate-600">3D World coordinará el pago y el retiro contigo.</p>
            {message && <p role="alert" className="mt-2 text-sm text-rose-800">{message}</p>}
          </section>
        ) : (
          <form className="mt-6 space-y-5" onSubmit={submit}>
            <fieldset disabled={submitting} className="space-y-4 rounded-2xl border bg-white p-4 sm:p-6">
              <legend className="px-1 font-semibold">Prendas y tallas</legend>
              <label className="block">Colegio
                <select value={school} onChange={event => {
                  setCatalog(null); setRows(initialGarments.map(emptyRow)); setSchool(event.target.value);
                }} className="mt-1 block w-full rounded-lg border p-2">
                  {schools.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
                </select>
              </label>
              {!catalog && !message && <p role="status">Cargando prendas…</p>}
              {catalog?.length === 0 && <p>Por ahora no hay prendas disponibles.</p>}
              {rows.map((row, index) => {
                const options = (catalog ?? []).filter(v => v.garment === row.garment);
                const sleeves = [...new Set(options.map(v => v.sleeve).filter(Boolean))];
                const colors = [...new Set(options.filter(v => (v.sleeve || "") === row.sleeve).map(v => v.color).filter(Boolean))];
                const sizes = [...new Set(options.filter(v => (v.sleeve || "") === row.sleeve
                  && (v.color || "") === row.color).map(v => v.size))].sort(compareSizes);
                const variant = selections[index];
                return (
                  <section key={index} aria-label={`Prenda del pedido ${index + 1}`} className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <div className="flex items-end gap-3">
                      <label className="min-w-0 flex-1 text-sm font-semibold">Prenda
                        <select aria-label={`Prenda ${index + 1}`} value={row.garment} disabled={!catalog}
                          onChange={event => update(index, emptyRow(event.target.value))}
                          className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3">
                          <option value="">Selecciona</option>
                          {row.garment && !garments.includes(row.garment) && <option value={row.garment}>{row.garment} (no disponible)</option>}
                          {garments.map(garment => <option key={garment}>{garment}</option>)}
                        </select>
                      </label>
                      <button type="button" aria-label={`Quitar prenda ${index + 1}`} title="Quitar prenda"
                        className="flex h-11 w-11 items-center justify-center rounded-lg border border-slate-300 bg-white text-rose-700"
                        onClick={() => setRows(current => current.filter((_, i) => i !== index))}>
                        <Trash2 aria-hidden="true" size={18} />
                      </button>
                    </div>
                    <div className="grid gap-3 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] md:gap-4">
                      <div className="min-w-0 md:flex md:flex-col md:justify-between">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold">Talla</span>
                          {row.garment && <button type="button" className="text-sm font-medium text-sky-800 underline" onClick={() => setGuide({
                            garment: row.garment, sleeve: row.sleeve, color: row.color,
                          })}>Guía de tallas</button>}
                        </div>
                        <div role="group" aria-label={`Talla ${index + 1}`}
                          style={{ "--size-columns": Math.ceil(sizes.length / 2) || 1 }}
                          className="flex flex-wrap gap-[3px] md:grid md:grid-cols-[repeat(var(--size-columns),44px)] md:justify-start">
                          {sizes.length ? sizes.map(size => <button key={size} type="button"
                            aria-pressed={row.size === size} className={`${choiceClass(row.size === size)} w-11 !px-0`}
                            onClick={() => update(index, { size })}>{size}</button>) :
                            <p className="text-sm text-slate-500 md:col-span-full">Selecciona las opciones disponibles.</p>}
                        </div>
                      </div>
                      <div className="flex min-w-0 flex-col gap-3">
                        {sleeves.length > 0 && <fieldset>
                          <legend className="mb-1 text-sm font-semibold">Manga</legend>
                          <div className="flex flex-wrap gap-2">
                            {["corta", "larga", ...sleeves.filter(sleeve => !["corta", "larga"].includes(sleeve))]
                              .filter(sleeve => sleeves.includes(sleeve)).map(sleeve => (
                                <button key={sleeve} type="button" aria-pressed={row.sleeve === sleeve}
                                  className={choiceClass(row.sleeve === sleeve)}
                                  onClick={() => update(index, { sleeve, color: "", size: "" })}>Manga {sleeve}</button>
                              ))}
                          </div>
                        </fieldset>}
                        {colors.length > 0 && <fieldset>
                          <legend className="mb-1 text-sm font-semibold">Color</legend>
                          <div className="flex flex-wrap gap-2">
                            {colors.map(color => <button key={color} type="button" aria-pressed={row.color === color}
                              className={choiceClass(row.color === color)}
                              onClick={() => update(index, { color, size: "" })}>
                              <span className="flex items-center gap-2">
                                <span aria-hidden="true" className="flex h-5 w-5 items-center justify-center rounded-full border border-slate-400 bg-slate-100 text-xs text-slate-700"
                                  style={{ backgroundColor: swatchColor(color) || undefined }}>{swatchColor(color) ? "" : "?"}</span>
                                <span className="capitalize">{color}</span>
                              </span>
                            </button>)}
                          </div>
                        </fieldset>}
                        <div className="md:mt-auto">
                          <p className="mb-1 text-sm font-semibold">Cantidad</p>
                          <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white">
                            <button type="button" aria-label={`Disminuir cantidad ${index + 1}`} disabled={row.quantity === 0}
                              onClick={() => update(index, { quantity: row.quantity - 1 })}
                              className="flex h-11 w-11 items-center justify-center disabled:opacity-30"><Minus aria-hidden="true" size={17} /></button>
                            <output aria-label={`Cantidad ${index + 1}`} className="w-8 text-center font-semibold">{row.quantity}</output>
                            <button type="button" aria-label={`Aumentar cantidad ${index + 1}`} disabled={!variant || row.quantity >= 99}
                              onClick={() => update(index, { quantity: row.quantity + 1 })}
                              className="flex h-11 w-11 items-center justify-center disabled:opacity-30"><Plus aria-hidden="true" size={17} /></button>
                          </div>
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      {variant ? <><p className="text-sm text-slate-600">{pesos.format(variant.unit_price)} / unidad</p>
                        <p className="font-semibold">Subtotal {pesos.format(variant.unit_price * row.quantity)}</p></> :
                        <p className="text-sm text-slate-500">Selecciona una talla</p>}
                    </div>
                  </section>
                );
              })}
              <button type="button" disabled={rows.length >= 20} className="min-h-11 w-full rounded-lg border-2 border-sky-800 bg-white px-4 py-2 font-semibold text-sky-800 disabled:opacity-50"
                onClick={() => setRows(current => [...current, emptyRow("")])}>Agregar prenda</button>
            </fieldset>
            <fieldset disabled={submitting} className="space-y-3">
              <legend className="mb-2 font-semibold">Contacto</legend>
              <label className="block">Nombre del apoderado
                <input className="mt-1 block w-full scroll-mb-28 rounded-lg border p-2" autoComplete="name" required minLength={2} maxLength={200}
                  value={name} onChange={event => setName(event.target.value)} />
              </label>
              <label className="block">Teléfono
                <input className="mt-1 block w-full scroll-mb-28 rounded-lg border p-2" autoComplete="tel" type="tel" required minLength={7} maxLength={30}
                  value={phone} onChange={event => setPhone(event.target.value)} />
              </label>
            </fieldset>
            {duplicate && <p role="alert" className="text-sm text-rose-800">Cada combinación debe aparecer una sola vez; ajusta su cantidad.</p>}
            {activeRows.some(({ variant }) => !variant) && <p role="alert" className="text-sm text-rose-800">Completa las opciones de las prendas con cantidad.</p>}
            {message && <p role="alert" className="text-sm text-rose-800">{message}</p>}
            {catalogRecovery && <button type="button" className="text-sm text-sky-800 underline" onClick={() => { setMessage(""); loadCatalog(school); }}>Actualizar catálogo</button>}
            <div className="sticky bottom-0 z-10 flex items-center justify-between gap-4 rounded-lg border bg-white p-4 shadow-lg">
              <p className="font-semibold">Total {pesos.format(total)}</p>
              <button className="min-h-11 rounded-lg bg-sky-800 px-4 py-2 font-semibold text-white disabled:opacity-50" disabled={submitting || !validItems || !validContact}>
                {submitting ? "Enviando…" : "Enviar pedido"}
              </button>
            </div>
          </form>
        )}
      </div>
      {guide && <UniformSizeGuide garment={guide.garment}
        sizes={(catalog ?? []).filter(variant => variant.garment === guide.garment
          && (!guide.sleeve || variant.sleeve === guide.sleeve)
          && (!guide.color || variant.color === guide.color)).map(variant => variant.size)}
        onClose={() => setGuide(null)} />}
    </main>
  );
}
