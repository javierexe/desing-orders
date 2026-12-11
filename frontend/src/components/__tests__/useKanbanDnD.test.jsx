import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { useKanbanDnD } from "../useKanbanDnD";
import { api } from "../../lib/api";
import { useConfirmDialog } from "../ConfirmDialog";

vi.mock("../../lib/api", () => ({ api: { autoSettleOrder: vi.fn() } }));
vi.mock("../ConfirmDialog", () => ({ useConfirmDialog: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  useConfirmDialog.mockReturnValue({ showConfirm: vi.fn().mockResolvedValue(true) });
});

function setup(initialOrder) {
  const onChangeStatus = vi.fn();
  const hook = renderHook(({ order }) => {
    const [columns, setColumns] = useState({ recibido: [order.code], entregado: [], listo: [] });
    return useKanbanDnD(columns, setColumns, () => order, onChangeStatus, {});
  }, { initialProps: { order: initialOrder } });
  return { ...hook, onChangeStatus };
}

function drag(hook, destination) {
  act(() => hook.result.current.handleDragStart({ active: { id: "OT-1" } }));
  act(() => hook.result.current.handleDragOver({ active: { id: "OT-1" }, over: { id: destination } }));
}

test("uses the revision captured at drag start rather than a refreshed order", () => {
  const initial = { code: "OT-1", uniform_revision: "original" };
  const hook = setup(initial);
  drag(hook, "listo");
  hook.rerender({ order: { ...initial, uniform_revision: "newer" } });
  act(() => hook.result.current.handleDragEnd({ active: { id: "OT-1" }, over: { id: "listo" } }));
  expect(hook.onChangeStatus).toHaveBeenCalledWith("OT-1", "listo", "original");
});

test("chains settlement revision into delivery", async () => {
  api.autoSettleOrder.mockResolvedValue({ uniform_revision: "settled" });
  const hook = setup({ code: "OT-1", uniform_revision: "original", pending_amount: 500 });
  drag(hook, "entregado");
  act(() => hook.result.current.handleDragEnd({ active: { id: "OT-1" }, over: { id: "entregado" } }));
  await waitFor(() => expect(hook.onChangeStatus).toHaveBeenCalledWith("OT-1", "entregado", "settled"));
  expect(api.autoSettleOrder).toHaveBeenCalledWith("OT-1", "original");
});
