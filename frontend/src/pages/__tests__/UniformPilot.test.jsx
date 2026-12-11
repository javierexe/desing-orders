import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import UniformOrder from "../UniformOrder";
import UniformProductionSummary from "../UniformProductionSummary";
import UniformSizeGuide from "../../components/UniformSizeGuide";
import App from "../../App";
import { api } from "../../lib/api";

vi.mock("../../lib/api", () => ({ api: { get: vi.fn(), post: vi.fn(), listOrders: vi.fn() } }));
vi.mock("../../utils/keepalive", () => ({ startKeepalive: vi.fn(), stopKeepalive: vi.fn() }));
vi.mock("../../components/StaffAccess", () => ({ default: ({ children }) => children }));
vi.mock("../../components/staffContext", () => ({
  useStaffAccess: () => ({ signOut: vi.fn(), message: "" }),
}));

const variants = [
  { sku: "SF-8", school: "san-francisco", garment: "Polerón", sleeve: "", color: "", size: "8", unit_price: 10000 },
  { sku: "SF-M", school: "san-francisco", garment: "Polerón", sleeve: "", color: "", size: "M", unit_price: 12000 },
  { sku: "DEP-MC-M", school: "san-francisco", garment: "Polera Deportiva", sleeve: "corta", color: "", size: "M", unit_price: 18900 },
  { sku: "DEP-ML-M", school: "san-francisco", garment: "Polera Deportiva", sleeve: "larga", color: "", size: "M", unit_price: 18900 },
  { sku: "PIQUE-BL-M", school: "san-francisco", garment: "Polera Piqué", sleeve: "", color: "blanca", size: "M", unit_price: 19000 },
  { sku: "PIQUE-AZ-M", school: "san-francisco", garment: "Polera Piqué", sleeve: "", color: "azul", size: "M", unit_price: 19000 },
];

const shirts = [
  ["4", "33", "43"], ["6", "36", "47"], ["8", "39", "51"], ["10", "43", "55"],
  ["12", "47", "59"], ["S", "48", "69"], ["M", "50", "71"], ["L", "54", "73"],
  ["XL", "58", "75"], ["XXL", "62", "77"],
];
const hoodies = [
  ["4", "38", "50"], ["6", "40", "52"], ["8", "42", "54"], ["10", "44", "56"],
  ["12", "46", "58"], ["14", "48", "60"], ["16", "50", "62"], ["XS", "52", "64"],
  ["S", "54", "66"], ["M", "57", "68"], ["L", "60", "70"], ["XL", "63", "72"],
];
const trousers = [
  ["4", "38", "70"], ["6", "40", "74"], ["8", "42", "80"], ["10", "44", "86"],
  ["12", "46", "92"], ["14", "48", "96"], ["16", "50", "100"], ["XS", "52", "104"],
  ["S", "54", "107"], ["M", "70", "109"], ["L", "74", "110"], ["XL", "78", "112"],
];

function mockDialog() {
  HTMLDialogElement.prototype.showModal = vi.fn(function () { this.setAttribute("open", ""); });
  HTMLDialogElement.prototype.close = vi.fn(function () { this.removeAttribute("open"); });
}

async function load() {
  api.get.mockResolvedValue(variants);
  const view = render(<UniformOrder />);
  await waitFor(() => expect(screen.getByLabelText("Prenda 1")).toBeEnabled());
  return view;
}

function choose(index, garment, size, quantity) {
  fireEvent.change(screen.getByLabelText(`Prenda ${index}`), { target: { value: garment } });
  fireEvent.click(within(screen.getByRole("group", { name: `Talla ${index}` })).getByRole("button", { name: size }));
  for (let i = 0; i < Number(quantity); i++) fireEvent.click(screen.getByRole("button", { name: `Aumentar cantidad ${index}` }));
}

function contact() {
  fireEvent.change(screen.getByLabelText("Nombre del apoderado"), { target: { value: "Cliente Demo" } });
  fireEvent.change(screen.getByLabelText("Teléfono"), { target: { value: "+56911112222" } });
}

describe("uniform pilot", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("crypto", webcrypto);
    sessionStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  it.each([["1", true], ["0", false]])("gates the public route with flag %s", async (flag, enabled) => {
    vi.stubEnv("DEV", false);
    vi.stubEnv("VITE_UNIFORM_PILOT_ENABLED", flag);
    window.history.replaceState({}, "", "/uniformes/san-francisco");
    api.get.mockResolvedValue([]);
    api.listOrders.mockResolvedValue([]);
    render(<App />);
    if (enabled) {
      expect(await screen.findByRole("heading", { name: "Uniformes escolares" })).toBeInTheDocument();
    } else {
      await waitFor(() => expect(api.listOrders).toHaveBeenCalled());
      expect(screen.queryByRole("heading", { name: "Uniformes escolares" })).not.toBeInTheDocument();
    }
  });

  it.each([["1", true], ["0", false]])("gates the production summary with flag %s", async (flag, enabled) => {
    vi.stubEnv("DEV", false);
    vi.stubEnv("VITE_UNIFORM_PILOT_ENABLED", flag);
    window.history.replaceState({}, "", "/reportes");
    api.listOrders.mockResolvedValue([]);
    render(<App />);
    expect(await screen.findAllByRole("heading", { name: "Reportes", level: 1 })).not.toHaveLength(0);
    expect(screen.queryByRole("heading", { name: "Confección de uniformes" }) !== null).toBe(enabled);
  });

  it("starts with four replaceable empty rows and supports dependent options", async () => {
    await load();
    expect(screen.getByRole("img", { name: "3D World" })).toHaveAttribute("src", "/images/ISOLOGOTIPO.svg");
    expect(screen.getByLabelText("Colegio")).toHaveValue("san-francisco");
    expect(screen.getAllByLabelText(/^Prenda \d/).map(element => element.value))
      .toEqual(["Polerón", "Pantalón Buzo", "Polera Deportiva", "Polera Piqué"]);
    for (let i = 1; i <= 4; i++) {
      expect(within(screen.getByRole("group", { name: `Talla ${i}` })).queryByRole("button", { pressed: true })).not.toBeInTheDocument();
      expect(screen.getByLabelText(`Cantidad ${i}`)).toHaveTextContent("0");
      expect(screen.getByRole("button", { name: `Disminuir cantidad ${i}` })).toBeDisabled();
      expect(screen.getByRole("button", { name: `Aumentar cantidad ${i}` })).toBeDisabled();
    }
    fireEvent.change(screen.getByLabelText("Prenda 1"), { target: { value: "Polera Deportiva" } });
    expect(within(screen.getByRole("group", { name: "Talla 1" })).queryByRole("button")).not.toBeInTheDocument();
    const card1 = screen.getByRole("region", { name: "Prenda del pedido 1" });
    fireEvent.click(within(card1).getByRole("button", { name: "Manga larga" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Talla 1" })).getByRole("button", { name: "M" }));
    fireEvent.click(screen.getByRole("button", { name: "Aumentar cantidad 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Aumentar cantidad 1" }));
    expect(screen.getByText("Total $37.800")).toBeInTheDocument();
    const card4 = screen.getByRole("region", { name: "Prenda del pedido 4" });
    fireEvent.click(within(card4).getByRole("button", { name: "azul" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Talla 4" })).getByRole("button", { name: "M" }));
    fireEvent.click(screen.getByRole("button", { name: "Aumentar cantidad 4" }));
    expect(screen.getByText("Total $56.800")).toBeInTheDocument();
    expect(screen.getByText("Total $56.800").parentElement).toHaveClass("sticky");
    fireEvent.click(screen.getByRole("button", { name: "Quitar prenda 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Agregar prenda" }));
    expect(screen.getAllByLabelText(/^Prenda \d/)).toHaveLength(4);
  });

  it("rejects duplicate SKUs and submits multiple sizes", async () => {
    await load();
    choose(1, "Polerón", "8", "2");
    choose(2, "Polerón", "8", "1");
    contact();
    expect(screen.getByRole("alert")).toHaveTextContent("una sola vez");
    expect(screen.getByRole("button", { name: "Enviar pedido" })).toBeDisabled();
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("group", { name: "Talla 2" })).getByRole("button", { name: "M" }));
    api.post.mockResolvedValue({ code: "OT-001", total_price: 32000 });
    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));
    expect(await screen.findByText("Solicitud ingresada")).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith("/uniform-pilot/orders", expect.objectContaining({
      school: "san-francisco", expected_total: 32000,
      items: [{ sku: "SF-8", quantity: 2 }, { sku: "SF-M", quantity: 1 }],
    }));
  });

  it("ignores zero-quantity rows and prevents incomplete or empty orders", async () => {
    await load();
    contact();
    const submit = screen.getByRole("button", { name: "Enviar pedido" });
    expect(submit).toBeDisabled();
    choose(1, "Polerón", "8", "1");
    const card3 = screen.getByRole("region", { name: "Prenda del pedido 3" });
    fireEvent.click(within(card3).getByRole("button", { name: "Manga corta" }));
    expect(submit).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Disminuir cantidad 1" }));
    expect(screen.getByLabelText("Cantidad 1")).toHaveTextContent("0");
    expect(screen.getByRole("region", { name: "Prenda del pedido 1" })).toBeInTheDocument();
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Aumentar cantidad 1" }));
    fireEvent.click(within(card3).getByRole("button", { name: "M" }));
    fireEvent.click(screen.getByRole("button", { name: "Aumentar cantidad 3" }));
    fireEvent.click(within(card3).getByRole("button", { name: "Manga larga" }));
    expect(submit).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Completa las opciones");
  });

  it("submits only positive quantities even when another row has incomplete options", async () => {
    api.post.mockResolvedValue({ code: "OT-001", total_price: 10000 });
    await load();
    choose(1, "Polerón", "8", "1");
    fireEvent.click(within(screen.getByRole("region", { name: "Prenda del pedido 3" }))
      .getByRole("button", { name: "Manga corta" }));
    contact();
    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));
    expect(await screen.findByText("Solicitud ingresada")).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith("/uniform-pilot/orders", expect.objectContaining({
      items: [{ sku: "SF-8", quantity: 1 }], expected_total: 10000,
    }));
  });

  it("sorts available sizes and indicates selected color", async () => {
    api.get.mockResolvedValue([
      ...variants,
      ...["XL", "10", "4", "S"].map(size => ({ ...variants[0], sku: `SF-${size}`, size })),
    ]);
    render(<UniformOrder />);
    await waitFor(() => expect(screen.getByLabelText("Prenda 1")).toBeEnabled());
    const sizes = within(screen.getByRole("group", { name: "Talla 1" })).getAllByRole("button");
    expect(sizes.map(button => button.textContent)).toEqual(["4", "8", "10", "S", "M", "XL"]);
    const white = within(screen.getByRole("region", { name: "Prenda del pedido 4" }))
      .getByRole("button", { name: "blanca" });
    expect(white).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(white);
    expect(white).toHaveAttribute("aria-pressed", "true");
  });

  it("limits the stepper to 99 and clearly marks selected options", async () => {
    await load();
    choose(1, "Polerón", "8", "1");
    expect(within(screen.getByRole("group", { name: "Talla 1" })).getByRole("button", { name: "8" }))
      .toHaveAttribute("aria-pressed", "true");
    for (let i = 1; i < 99; i++) fireEvent.click(screen.getByRole("button", { name: "Aumentar cantidad 1" }));
    expect(screen.getByLabelText("Cantidad 1")).toHaveTextContent("99");
    expect(screen.getByRole("button", { name: "Aumentar cantidad 1" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Disminuir cantidad 1" }));
    expect(screen.getByLabelText("Cantidad 1")).toHaveTextContent("98");
  });

  it("reuses the request after a lost response and reload", async () => {
    api.post.mockRejectedValueOnce(new Error("Response lost"))
      .mockResolvedValueOnce({ code: "OT-001", total_price: 32000 });
    const first = await load();
    choose(1, "Polerón", "8", "2");
    choose(2, "Polerón", "M", "1");
    contact();
    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Puedes reenviar");
    expect(JSON.stringify(sessionStorage)).not.toContain("Cliente Demo");
    first.unmount();
    await load();
    choose(1, "Polerón", "8", "2");
    choose(2, "Polerón", "M", "1");
    contact();
    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));
    expect(await screen.findByText("Solicitud ingresada")).toBeInTheDocument();
    expect(api.post.mock.calls[1]).toEqual(api.post.mock.calls[0]);
  });

  it("does not submit without durable retry storage", async () => {
    await load();
    choose(1, "Polerón", "8", "1");
    contact();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("unavailable"); });
    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No pudimos guardar el identificador");
    expect(api.post).not.toHaveBeenCalled();
  });

  it("replays an unresolved legacy attempt without changing its fingerprint", async () => {
    const payload = { name: "Cliente Demo", phone: "+56911112222",
      items: [{ sku: "SF-8", quantity: 1 }], expected_total: 10000 };
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(payload)));
    const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const requestId = crypto.randomUUID();
    sessionStorage.setItem("uniform-pilot-attempts", JSON.stringify({ [fingerprint]: requestId }));
    api.post.mockResolvedValue({ code: "OT-001", total_price: 10000 });
    await load();
    choose(1, "Polerón", "8", "1");
    contact();
    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));
    expect(await screen.findByText("Solicitud ingresada")).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith("/uniform-pilot/orders", { ...payload, request_id: requestId });
  });

  it.each([
    ["Polerón", "Polerones"], ["Polera Deportiva", "Poleras"], ["Pantalón Buzo", "Pantalones"],
  ])("opens a contextual guide for %s", async (garment, title) => {
    mockDialog();
    await load();
    const index = ["Polerón", "Pantalón Buzo", "Polera Deportiva"].indexOf(garment) + 1;
    fireEvent.click(screen.getAllByRole("button", { name: "Guía de tallas" })[index - 1]);
    expect(screen.getByRole("dialog")).toHaveAccessibleName(`Guía de tallas · ${title}`);
    expect(screen.getByText("Medidas en centímetros (cm).")).toBeInTheDocument();
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each([
    ["Polera Deportiva", "Poleras", shirts, "Ancho"],
    ["Polera Cultura", "Poleras", shirts, "Ancho"],
    ["Polera Piqué", "Poleras", shirts, "Ancho"],
    ["Polerón", "Polerones", hoodies, "Ancho"],
    ["Polerón con Cierre", "Polerones", hoodies, "Ancho"],
    ["Pantalón Buzo", "Pantalones", trousers, "Cintura terminada"],
  ])("shows supplied measurements for %s", (garment, title, expected, column) => {
    mockDialog();
    render(<UniformSizeGuide garment={garment} sizes={expected.map(row => row[0])} onClose={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: `Guía de tallas · ${title}` });
    expect(within(dialog).getByRole("img", { name: garment === "Pantalón Buzo"
      ? "Pantalón: cintura terminada y largo" : "Prenda: ancho y largo" })).toBeInTheDocument();
    const table = within(dialog).getByRole("table");
    const rows = within(table).getAllByRole("row");
    expect(within(rows[0]).getAllByRole("columnheader").map(cell => cell.textContent))
      .toEqual(["Talla", column, "Largo"]);
    expect(rows.slice(1).map(row => [
      within(row).getByRole("rowheader").textContent,
      ...within(row).getAllByRole("cell").map(cell => cell.textContent),
    ]))
      .toEqual(expected);
    expect(within(dialog).getByText("Medidas en centímetros (cm).")).toBeInTheDocument();
    expect(within(dialog).queryByText("Medidas de cintura pendientes de confirmación.") !== null)
      .toBe(garment === "Pantalón Buzo");
  });

  it("filters guide sizes by catalog, selected sleeve and color", async () => {
    mockDialog();
    api.get.mockResolvedValue([
      ...variants,
      { ...variants[2], sku: "DEP-MC-8", size: "8" },
      { ...variants[5], sku: "PIQUE-AZ-4", size: "4" },
    ]);
    render(<UniformOrder />);
    await waitFor(() => expect(screen.getByLabelText("Prenda 3")).toBeEnabled());
    const openGuide = index => fireEvent.click(screen.getAllByRole("button", { name: "Guía de tallas" })[index - 1]);
    openGuide(3);
    let dialog = screen.getByRole("dialog");
    expect(within(dialog).getAllByRole("rowheader").map(cell => cell.textContent)).toEqual(["8", "M"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cerrar" }));
    fireEvent.click(within(screen.getByRole("region", { name: "Prenda del pedido 3" })).getByRole("button", { name: "Manga larga" }));
    openGuide(3);
    dialog = screen.getByRole("dialog");
    expect(within(dialog).getAllByRole("rowheader").map(cell => cell.textContent)).toEqual(["M"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cerrar" }));
    fireEvent.click(within(screen.getByRole("region", { name: "Prenda del pedido 4" })).getByRole("button", { name: "blanca" }));
    openGuide(4);
    dialog = screen.getByRole("dialog");
    expect(within(dialog).getAllByRole("rowheader").map(cell => cell.textContent)).toEqual(["M"]);
  });

  it("reports when available sizes have no supplied measurements", () => {
    mockDialog();
    const { rerender } = render(<UniformSizeGuide garment="Polera Piqué" sizes={["XXXL"]} onClose={() => {}} />);
    expect(screen.getByText("No hay medidas disponibles para las tallas del catálogo.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    rerender(<UniformSizeGuide garment="Polera Piqué" sizes={["M", "XXXL"]} onClose={() => {}} />);
    expect(screen.getByText("Sin medidas para las tallas: XXXL.")).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "M" })).toBeInTheDocument();
  });

  it("shows production dimensions without combining different snapshots", () => {
    render(<UniformProductionSummary orders={[
      { status: "pre-pedido", items: [{ uniform_variant: variants[2], quantity: 2 }] },
      { status: "recibido", items: [{ uniform_variant: variants[2], quantity: 3 },
        { uniform_variant: variants[3], quantity: 4 }] },
    ]} />);
    const rows = screen.getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(within(rows[1]).getByText("corta")).toBeInTheDocument();
    expect(within(rows[1]).getAllByRole("cell").map(cell => cell.textContent))
      .toEqual(["San Francisco", "corta", "—", "M", "2", "3"]);
    expect(within(rows[2]).getByText("larga")).toBeInTheDocument();
  });
});
