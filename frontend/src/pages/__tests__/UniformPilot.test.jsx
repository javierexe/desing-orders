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

  it("offers the loaded 98 variants and submits an XXXL total", async () => {
    const sizes = ["4", "6", "8", "10", "12", "14", "16", "XS", "S", "M", "L", "XL", "XXL", "XXXL"];
    const garments = [
      ["Polerón", 35900], ["Pantalón Buzo", 18900], ["Polera Piqué", 18900],
      ["Polera Deportiva", 18900], ["Polera Cultura ML", 17900],
      ["Polera Cultura MC", 16900], ["Polerón con Cierre", 36900],
    ];
    const catalog = garments.flatMap(([garment, unit_price], index) =>
      sizes.map(size => ({ sku: `SF-${index}-${size}`, garment, size, unit_price })));
    vi.stubEnv("VITE_UNIFORM_PILOT_ENABLED", "1");
    window.history.replaceState({}, "", "/uniformes/san-francisco");
    api.get.mockResolvedValue(catalog);
    api.post.mockResolvedValue({ code: "OT-001", total_price: 73800 });
    render(<App />);

    fireEvent.change(await screen.findByLabelText("Cantidad de Polerón con Cierre, talla XXXL"), { target: { value: "2" } });
    expect(screen.getAllByRole("spinbutton")).toHaveLength(98);
    expect(screen.queryByText(/Polera Demo/)).not.toBeInTheDocument();
    expect(screen.getByText("Total $73.800")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Nombre del apoderado"), { target: { value: "Cliente" } });
    fireEvent.change(screen.getByLabelText("Teléfono"), { target: { value: "+56911112222" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));
    expect(await screen.findByText("Solicitud ingresada")).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith("/uniform-pilot/orders", expect.objectContaining({
      items: [{ sku: "SF-6-XXXL", quantity: 2 }],
      expected_total: 73800,
    }));
  });

  it("does not submit when the retry identifier cannot be saved", async () => {
    vi.stubEnv("VITE_UNIFORM_PILOT_ENABLED", "1");
    window.history.replaceState({}, "", "/uniformes/san-francisco");
    api.get.mockResolvedValue(variants);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    render(<App />);

    fireEvent.change(await screen.findByLabelText("Cantidad de Polerón, talla 8"), { target: { value: "1" } });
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
      fireEvent.change(await screen.findByLabelText("Cantidad de Polerón, talla 8"), { target: { value: "2" } });
      fireEvent.change(screen.getByLabelText("Cantidad de Polerón, talla M"), { target: { value: "1" } });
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

    fireEvent.change(await screen.findByLabelText("Cantidad de Polerón, talla 8"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("Cantidad de Polerón, talla M"), { target: { value: "1" } });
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
});
