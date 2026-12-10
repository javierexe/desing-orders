const pendingProduction = new Set(["recibido", "diseño", "producción"]);

export default function UniformProductionSummary({ orders }) {
  const variants = new Map();
  for (const order of orders) {
    const isRequest = order.status === "pre-pedido";
    if (!isRequest && !pendingProduction.has(order.status)) continue;

    for (const item of order.items ?? []) {
      const variant = item.uniform_variant;
      if (!variant) continue;

      const row = variants.get(variant.sku) ?? {
        ...variant,
        requests: 0,
        confirmed: 0,
      };
      if (isRequest) row.requests += item.quantity;
      else row.confirmed += item.quantity;
      variants.set(variant.sku, row);
    }
  }

  const rows = [...variants.values()].sort((first, second) =>
    first.garment.localeCompare(second.garment, "es-CL")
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
              <th scope="col" className="p-2">Prenda</th>
              <th scope="col" className="p-2">Talla</th>
              <th scope="col" className="p-2 text-right">Pre-pedidos</th>
              <th scope="col" className="p-2 text-right">Confirmadas pendientes</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ sku, garment, size, requests, confirmed }) => (
              <tr key={sku} className="border-b last:border-0">
                <th scope="row" className="p-2 font-medium">{garment}</th>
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
