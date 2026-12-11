import { useEffect, useId, useRef } from "react";

const guides = {
  shirts: {
    title: "Poleras", columns: ["Ancho", "Largo"],
    rows: [
      ["4", 33, 43], ["6", 36, 47], ["8", 39, 51], ["10", 43, 55], ["12", 47, 59],
      ["S", 48, 69], ["M", 50, 71], ["L", 54, 73], ["XL", 58, 75], ["XXL", 62, 77],
    ],
  },
  hoodies: {
    title: "Polerones", columns: ["Ancho", "Largo"],
    rows: [
      ["4", 38, 50], ["6", 40, 52], ["8", 42, 54], ["10", 44, 56], ["12", 46, 58],
      ["14", 48, 60], ["16", 50, 62], ["XS", 52, 64], ["S", 54, 66],
      ["M", 57, 68], ["L", 60, 70], ["XL", 63, 72],
    ],
  },
  trousers: {
    title: "Pantalones", columns: ["Cintura terminada", "Largo"],
    rows: [
      ["4", 38, 70], ["6", 40, 74], ["8", 42, 80], ["10", 44, 86], ["12", 46, 92],
      ["14", 48, 96], ["16", 50, 100], ["XS", 52, 104], ["S", 54, 107],
      ["M", 70, 109], ["L", 74, 110], ["XL", 78, 112],
    ],
  },
};

function GarmentIllustration({ type }) {
  const marker = useId();
  const trousers = type === "trousers";
  return (
    <svg role="img" aria-label={trousers ? "Pantalón: cintura terminada y largo" : "Prenda: ancho y largo"}
      viewBox="0 0 280 210" className="mx-auto mt-4 w-full max-w-xs rounded-xl bg-slate-50">
      <defs>
        <marker id={marker} viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#0369a1" />
        </marker>
      </defs>
      <g fill="#e2e8f0" stroke="#475569" strokeWidth="2" strokeLinejoin="round">
        {trousers ? <path d="M80 25 H180 L177 92 L164 190 H135 L130 107 L125 190 H96 L83 92 Z" /> :
          type === "hoodies" ? <path d="M102 39 Q101 10 130 10 Q159 10 158 39 L180 46 L210 155 L190 162 L177 110 V190 H83 V110 L70 162 L50 155 L80 46 Z" /> :
            <path d="M103 32 Q130 50 157 32 L179 39 L208 70 L189 88 L177 78 V190 H83 V78 L71 88 L52 70 L81 39 Z" />}
      </g>
      {type === "hoodies" && <path d="M102 39 Q130 65 158 39 M108 145 H152 L158 170 H102 Z M52 145 L72 152 M188 152 L208 145" fill="none" stroke="#64748b" strokeWidth="2" />}
      {trousers && <path d="M80 38 H180" fill="none" stroke="#64748b" strokeWidth="2" />}
      <g fill="none" stroke="#0369a1" strokeWidth="2" markerStart={`url(#${marker})`} markerEnd={`url(#${marker})`}>
        <line x1={trousers ? 84 : 85} y1={trousers ? 34 : 110} x2={trousers ? 176 : 175} y2={trousers ? 34 : 110} />
        <line x1="222" y1={trousers ? 25 : 39} x2="222" y2="189" />
      </g>
      <g fill="#075985" fontSize="12" fontWeight="600" textAnchor="middle">
        <text x="130" y={trousers ? 18 : 103}>{trousers ? "Cintura terminada" : "Ancho"}</text>
        <text x="248" y="115" transform="rotate(-90 248 115)">Largo</text>
      </g>
    </svg>
  );
}

export default function UniformSizeGuide({ garment, sizes, onClose }) {
  const dialog = useRef(null);
  const guide = garment.startsWith("Polera") ? guides.shirts
    : garment.startsWith("Polerón") ? guides.hoodies : guides.trousers;
  const rows = guide.rows.filter(([size]) => sizes.includes(size));
  const missingSizes = [...new Set(sizes)].filter(size => !guide.rows.some(([known]) => known === size));

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog ref={dialog} onCancel={event => { event.preventDefault(); onClose(); }} aria-labelledby="size-guide-title"
      className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-xl p-0 backdrop:bg-black/50">
      <div className="p-5">
        <h2 id="size-guide-title" className="text-xl font-semibold">Guía de tallas · {guide.title}</h2>
        <p className="mt-2 text-sm text-slate-600">Medidas en centímetros (cm).</p>
        <GarmentIllustration type={guide === guides.trousers ? "trousers" : guide === guides.hoodies ? "hoodies" : "shirts"} />
        {guide === guides.trousers && (
          <p className="mt-2 text-sm font-medium text-amber-800">Medidas de cintura pendientes de confirmación.</p>
        )}
        {rows.length > 0 && missingSizes.length > 0 && (
          <p className="mt-2 text-sm text-slate-600">Sin medidas para las tallas: {missingSizes.join(", ")}.</p>
        )}
        {rows.length === 0 ? (
          <p className="mt-4">No hay medidas disponibles para las tallas del catálogo.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b-2 border-slate-300 text-slate-700">
                <tr><th scope="col" className="px-3 py-2">Talla</th>
                  {guide.columns.map(column => <th scope="col" className="px-3 py-2" key={column}>{column}</th>)}
                </tr>
              </thead>
              <tbody>{rows.map(([size, ...values]) => <tr key={size} className="border-b border-slate-200">
                <th scope="row" className="px-3 py-2 font-medium">{size}</th>
                {values.map((value, index) => <td className="px-3 py-2" key={guide.columns[index]}>{value}</td>)}
              </tr>)}</tbody>
            </table>
          </div>
        )}
      </div>
      <div className="sticky bottom-0 border-t border-slate-200 bg-white px-5 py-3">
        <button type="button" onClick={onClose} className="rounded-lg bg-sky-800 px-4 py-2 text-white">Cerrar</button>
      </div>
    </dialog>
  );
}
