import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../App";
import { api } from "../../lib/api";
import UniformProductionSummary from "../UniformProductionSummary";

vi.mock("../../lib/api", () => ({ api: { get: vi.fn(), post: vi.fn(), listOrders: vi.fn() } }));
vi.mock("../../utils/keepalive", () => ({ startKeepalive: vi.fn(), stopKeepalive: vi.fn() }));
vi.mock("../../components/StaffAccess", () => ({ default: ({ children }) => children }));
vi.mock("../../components/staffContext", () => ({
  useStaffAccess: () => ({ signOut: vi.fn(), message: "" }),
}));

const variants = [
  { sku: "SF-8", garment: "Polerón", size: "8", unit_price: 10000 },
  { sku: "SF-M", garment: "Polerón", size: "M", unit_price: 12000 },
];

async function addItem(garment, size, quantity = "1") {
  const select = await screen.findByLabelText(`Talla de ${garment}`);
  const card = select.closest("section");
  const option = within(select).getByRole("option", { name: size });
  fireEvent.change(select, { target: { value: option.value } });
  fireEvent.change(within(card).getByLabelText(`Cantidad para agregar de ${garment}`), { target: { value: quantity } });
  fireEvent.click(within(card).getByRole("button", { name: "Agregar al pedido" }));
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

  it.each([["1", true], ["0", false]])("gates the production route with flag %s", async (flag, enabled) => {
    vi.stubEnv("DEV", false);
    vi.stubEnv("VITE_UNIFORM_PILOT_ENABLED", flag);
    window.history.replaceState({}, "", "/uniformes/san-francisco");
    api.get.mockResolvedValue([]);
    api.listOrders.mockResolvedValue([]);
    render(<App />);

    if (enabled) {
      expect(await screen.findByRole("heading", { name: "Uniformes San Francisco" })).toBeInTheDocument();
    } else {
      await waitFor(() => expect(api.listOrders).toHaveBeenCalled());
      expect(screen.queryByRole("heading", { name: "Uniformes San Francisco" })).not.toBeInTheDocument();
      expect(api.get).not.toHaveBeenCalled();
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

  it("groups 98 variants, sorts sizes, edits the summary and submits the validated total", async () => {
    const sizes = ["4", "6", "8", "10", "12", "14", "16", "XS", "S", "M", "L", "XL", "XXL", "XXXL"];
    const garments = [
      ["Polerón", 35900], ["Pantalón Buzo", 18900], ["Polera Piqué", 18900],
      ["Polera Deportiva", 18900], ["Polera Cultura ML", 17900],
      ["Polera Cultura MC", 16900], ["Polerón con Cierre", 36900],
    ];
    const catalog = garments.flatMap(([garment, unit_price], index) =>
      [...sizes].reverse().map(size => ({ sku: `SF-${index}-${size}`, garment, size, unit_price })));
    vi.stubEnv("VITE_UNIFORM_PILOT_ENABLED", "1");
    window.history.replaceState({}, "", "/uniformes/san-francisco");
    api.get.mockResolvedValue(catalog);
    api.post.mockResolvedValue({ code: "OT-001", total_price: 91600 });
    render(<App />);

    const sizesSelect = await screen.findByLabelText("Talla de Pantalón Buzo");
    expect(screen.getAllByRole("combobox")).toHaveLength(7);
    expect(screen.getAllByRole("button", { name: "Agregar al pedido" })).toHaveLength(7);
    expect(within(sizesSelect).getAllByRole("option").map(option => option.textContent)).toEqual(sizes);
    expect(screen.queryByText(/Polera Demo/)).not.toBeInTheDocument();
    await addItem("Pantalón Buzo", "8");
    await addItem("Pantalón Buzo", "8");
    await addItem("Pantalón Buzo", "M");
    expect(screen.getAllByLabelText("Cantidad de Pantalón Buzo, talla 8")).toHaveLength(1);
    expect(screen.getByLabelText("Cantidad de Pantalón Buzo, talla 8")).toHaveValue(2);
    expect(screen.getByText("Subtotal $37.800")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Cantidad de Pantalón Buzo, talla M"), { target: { value: "3" } });
    expect(screen.getByText("Subtotal $56.700")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Quitar Pantalón Buzo, talla M" }));
    await addItem("Polera Cultura MC", "XL");
    await addItem("Polerón con Cierre", "XXXL");
    expect(screen.getByText("Total $91.600")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Nombre del apoderado"), { target: { value: "Cliente" } });
    fireEvent.change(screen.getByLabelText("Teléfono"), { target: { value: "+56911112222" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));
    expect(await screen.findByText("Solicitud ingresada")).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith("/uniform-pilot/orders", expect.objectContaining({
      items: [
        { sku: "SF-1-8", quantity: 2 },
        { sku: "SF-5-XL", quantity: 1 },
        { sku: "SF-6-XXXL", quantity: 1 },
      ],
      expected_total: 91600,
    }));
  });

  it("uses the selected size price and prevents quantities above 99", async () => {
    vi.stubEnv("VITE_UNIFORM_PILOT_ENABLED", "1");
    window.history.replaceState({}, "", "/uniformes/san-francisco");
    api.get.mockResolvedValue(variants);
    render(<App />);

    await addItem("Polerón", "M", "99");
    expect(screen.getByText("Total $1.188.000")).toBeInTheDocument();
    await addItem("Polerón", "M", "1");
    expect(screen.getByRole("alert")).toHaveTextContent("no puede superar 99");
    expect(screen.getByLabelText("Cantidad de Polerón, talla M")).toHaveValue(99);
    await addItem("Polerón", "8", "100");
    expect(screen.getByRole("alert")).toHaveTextContent("entre 1 y 99");
    expect(screen.queryByLabelText("Cantidad de Polerón, talla 8")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Cantidad de Polerón, talla M"), { target: { value: "100" } });
    expect(screen.getByLabelText("Cantidad de Polerón, talla M")).toBeInvalid();
  });

  it("limits the order to 20 distinct SKUs while allowing updates to existing lines", async () => {
    const catalog = Array.from({ length: 21 }, (_, index) => ({
      sku: `SF-${index}`, garment: "Polerón", size: String(index + 1), unit_price: 10000,
    }));
    vi.stubEnv("VITE_UNIFORM_PILOT_ENABLED", "1");
    window.history.replaceState({}, "", "/uniformes/san-francisco");
    api.get.mockResolvedValue(catalog);
    render(<App />);

    for (let size = 1; size <= 20; size++) await addItem("Polerón", String(size));
    await addItem("Polerón", "21");
    expect(screen.getByRole("alert")).toHaveTextContent("hasta 20");
    expect(screen.queryByLabelText("Cantidad de Polerón, talla 21")).not.toBeInTheDocument();
    await addItem("Polerón", "1");
    expect(screen.getByLabelText("Cantidad de Polerón, talla 1")).toHaveValue(2);
  });

  it("does not submit when the retry identifier cannot be saved", async () => {
    vi.stubEnv("VITE_UNIFORM_PILOT_ENABLED", "1");
    window.history.replaceState({}, "", "/uniformes/san-francisco");
    api.get.mockResolvedValue(variants);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    render(<App />);

    await addItem("Polerón", "8");
    fireEvent.change(screen.getByLabelText("Nombre del apoderado"), { target: { value: "Apoderada Demo" } });
    fireEvent.change(screen.getByLabelText("Teléfono"), { target: { value: "+56911112222" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("No pudimos guardar el identificador");
    expect(api.post).not.toHaveBeenCalled();
  });

  it("reuses an unconfirmed request after reload without storing contact details, then starts a new purchase", async () => {
    vi.stubEnv("VITE_UNIFORM_PILOT_ENABLED", "1");
    window.history.replaceState({}, "", "/uniformes/san-francisco");
    api.get.mockResolvedValue(variants);
    api.post
      .mockRejectedValueOnce(new Error("Response lost"))
      .mockResolvedValueOnce({ code: "OT-001", total_price: 32000 })
      .mockResolvedValueOnce({ code: "OT-002", total_price: 32000 });

    async function fillAndSubmit() {
      await addItem("Polerón", "8", "2");
      await addItem("Polerón", "M");
      fireEvent.change(screen.getByLabelText("Nombre del apoderado"), { target: { value: "Apoderada Demo" } });
      fireEvent.change(screen.getByLabelText("Teléfono"), { target: { value: "+56911112222" } });
      fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));
    }

    const firstRender = render(<App />);
    await fillAndSubmit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Puedes reenviar");
    const stored = JSON.stringify(sessionStorage);
    expect(stored).not.toContain("Apoderada Demo");
    expect(stored).not.toContain("+56911112222");
    expect(stored).toContain(api.post.mock.calls[0][1].request_id);

    firstRender.unmount();
    const reload = render(<App />);
    await fillAndSubmit();
    expect(await screen.findByText("Solicitud ingresada")).toBeInTheDocument();
    expect(api.post.mock.calls[1]).toEqual(api.post.mock.calls[0]);

    reload.unmount();
    render(<App />);
    await fillAndSubmit();
    expect(await screen.findByText("Pedido OT-002 · $32.000")).toBeInTheDocument();
    expect(api.post.mock.calls[2][1].request_id).not.toBe(api.post.mock.calls[0][1].request_id);
  });

  it("totals two sizes and reuses the request ID when the same submission is retried", async () => {
    vi.stubEnv("VITE_UNIFORM_PILOT_ENABLED", "1");
    window.history.replaceState({}, "", "/uniformes/san-francisco");
    api.get.mockResolvedValueOnce(variants);
    api.post.mockRejectedValueOnce(new Error("Failed to fetch"));
    api.post.mockResolvedValueOnce({ code: "OT-001", total_price: 32000 });
    render(<App />);

    await addItem("Polerón", "8", "2");
    await addItem("Polerón", "M");
    fireEvent.change(screen.getByLabelText("Nombre del apoderado"), { target: { value: "Apoderada Demo" } });
    fireEvent.change(screen.getByLabelText("Teléfono"), { target: { value: "+56911112222" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Puedes reenviar");

    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));
    expect(await screen.findByText("Solicitud ingresada")).toBeInTheDocument();
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    const [first, retry] = api.post.mock.calls;
    expect(retry).toEqual(first);
    expect(api.listOrders).not.toHaveBeenCalled();
    expect(first).toEqual([
      "/uniform-pilot/orders",
      {
        request_id: expect.any(String),
        name: "Apoderada Demo",
        phone: "+56911112222",
        items: [{ sku: "SF-8", quantity: 2 }, { sku: "SF-M", quantity: 1 }],
        expected_total: 32000,
      },
    ]);
  });

  it("shows both requested sizes and counts confirmed garments separately", () => {
    render(<UniformProductionSummary orders={[
      { status: "pre-pedido", items: [
        { uniform_variant: variants[0], quantity: 2 },
        { uniform_variant: variants[1], quantity: 1 },
      ] },
      { status: "recibido", items: [{ uniform_variant: variants[0], quantity: 3 }] },
      { status: "entregado", items: [{ uniform_variant: variants[1], quantity: 4 }] },
    ]} />);

    const rows = screen.getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(within(rows[1]).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["8", "2", "3"]);
    expect(within(rows[2]).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["M", "1", "0"]);
  });

  it("updates production totals when edited variants and quantities change", () => {
    const orders = [{ status: "recibido", items: [{ uniform_variant: variants[0], quantity: 2 }] }];
    const { rerender } = render(<UniformProductionSummary orders={orders} />);
    expect(within(screen.getAllByRole("row")[1]).getAllByRole("cell").map(cell => cell.textContent))
      .toEqual(["8", "0", "2"]);
    rerender(<UniformProductionSummary orders={[{
      status: "recibido", items: [{ uniform_variant: variants[1], quantity: 3 }],
    }]} />);
    expect(within(screen.getAllByRole("row")[1]).getAllByRole("cell").map(cell => cell.textContent))
      .toEqual(["M", "0", "3"]);
  });
});
