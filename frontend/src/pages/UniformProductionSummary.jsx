const pendingProduction = new Set(["recibido", "diseño", "producción"]);

export default function UniformProductionSummary({ orders }) {
  const variants = new Map();
  for (const order of orders) {
    const isRequest = order.status === "pre-pedido";
    if (!isRequest && !pendingProduction.has(order.status)) continue;

    for (const item of order.items ?? []) {
      const variant = item.uniform_variant;
      if (!variant) continue;

      const key = JSON.stringify([variant.sku, variant.school ?? null, variant.garment,
        variant.sleeve ?? null, variant.color ?? null, variant.size]);
      const row = variants.get(key) ?? {
        ...variant,
        key,
        requests: 0,
        confirmed: 0,
      };
      if (isRequest) row.requests += item.quantity;
      else row.confirmed += item.quantity;
      variants.set(key, row);
    }
  }

  const rows = [...variants.values()].sort((first, second) =>
    (first.school ?? "").localeCompare(second.school ?? "", "es-CL")
    || first.garment.localeCompare(second.garment, "es-CL")
    || (first.sleeve ?? "").localeCompare(second.sleeve ?? "", "es-CL")
    || (first.color ?? "").localeCompare(second.color ?? "", "es-CL")
    || first.size.localeCompare(second.size, "es-CL", { numeric: true })
  );

  return (
    <section aria-labelledby="uniform-summary" className="overflow-x-auto rounded-xl border bg-white p-4">
      <h2 id="uniform-summary" className="mb-3 text-lg font-semibold">Confección de uniformes</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-slate-600">Todavía no hay prendas pendientes.</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="border-b text-slate-600">
            <tr>
              <th scope="col" className="p-2">Colegio</th>
              <th scope="col" className="p-2">Prenda</th>
              <th scope="col" className="p-2">Manga</th>
              <th scope="col" className="p-2">Color</th>
              <th scope="col" className="p-2">Talla</th>
              <th scope="col" className="p-2 text-right">Pre-pedidos</th>
              <th scope="col" className="p-2 text-right">Confirmadas pendientes</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ key, school, garment, sleeve, color, size, requests, confirmed }) => (
              <tr key={key} className="border-b last:border-0">
                <td className="p-2">{school === "san-francisco" ? "San Francisco" : school || "No registrado"}</td>
                <th scope="row" className="p-2 font-medium">{garment}</th>
                <td className="p-2">{sleeve == null ? "No registrado" : sleeve || "—"}</td>
                <td className="p-2">{color == null ? "No registrado" : color || "—"}</td>
                <td className="p-2">{size}</td>
                <td className="p-2 text-right">{requests}</td>
                <td className="p-2 text-right">{confirmed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
