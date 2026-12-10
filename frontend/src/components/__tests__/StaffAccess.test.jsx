import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import StaffAccess from "../StaffAccess";
import NewOrderModal from "../NewOrderModal";
import { useStaffAccess } from "../staffContext";
import { api, authenticatedFetch } from "../../lib/api";
import { getSupabase } from "../../lib/supabase";

vi.mock("../../lib/api", () => ({ authenticatedFetch: vi.fn(), api: { get: vi.fn() } }));
vi.mock("../../lib/supabase", () => ({ getSupabase: vi.fn() }));

function Internal() {
  const { signOut } = useStaffAccess();
  return <>
    <label>Pedido<input /></label>
    <button onClick={signOut}>Cerrar sesión</button>
  </>;
}

const session = (userId, token) => ({ user: { id: userId }, access_token: token });

describe("staff access", () => {
  let authChange;
  let auth;

  beforeEach(() => {
    vi.resetAllMocks();
    api.get.mockResolvedValue([]);
    auth = {
      onAuthStateChange: vi.fn(callback => {
        authChange = callback;
        callback("INITIAL_SESSION", null);
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      }),
      signInWithPassword: vi.fn(async () => {
        authChange("SIGNED_IN", session("staff", "test-token"));
        return { error: null };
      }),
      signOut: vi.fn(async () => {
        authChange("SIGNED_OUT", null);
        return { error: null };
      }),
    };
    getSupabase.mockReturnValue({ auth });
  });

  it("signs in, verifies staff access, and signs out", async () => {
    authenticatedFetch.mockResolvedValue({ ok: true });
    render(<StaffAccess><Internal /></StaffAccess>);
    fireEvent.change(await screen.findByLabelText("Correo"), { target: { value: "staff@example.test" } });
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "test-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Ingresar" }));
    expect(await screen.findByRole("button", { name: "Cerrar sesión" })).toBeInTheDocument();
    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: "staff@example.test", password: "test-password" });
    expect(authenticatedFetch).toHaveBeenCalledWith("/api/auth/me");
    fireEvent.click(screen.getByRole("button", { name: "Cerrar sesión" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Ingresar" })).toBeInTheDocument());
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("keeps authenticated non-staff users out", async () => {
    authenticatedFetch.mockResolvedValue({ ok: false, status: 403 });
    render(<StaffAccess><Internal /></StaffAccess>);
    fireEvent.change(await screen.findByLabelText("Correo"), { target: { value: "other@example.test" } });
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "test-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Ingresar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("no tiene acceso");
    expect(screen.getByRole("button", { name: "Cerrar sesión" })).toBeInTheDocument();
  });

  it.each([
    ["TOKEN_REFRESHED", "refreshed-token"],
    ["SIGNED_IN", "first-token"],
  ])("preserves an order draft during same-user %s revalidation", async (event, token) => {
    let finishRefresh;
    authenticatedFetch.mockResolvedValueOnce({ ok: true }).mockReturnValueOnce(
      new Promise(resolve => { finishRefresh = resolve; })
    );
    render(<StaffAccess><NewOrderModal open onClose={() => {}} /></StaffAccess>);
    act(() => authChange("SIGNED_IN", session("staff", "first-token")));
    const draft = await screen.findByLabelText("Proyecto");
    fireEvent.change(draft, { target: { value: "Borrador sin guardar" } });

    act(() => authChange(event, session("staff", token)));
    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText("Proyecto")).toBe(draft);
    expect(draft).toHaveValue("Borrador sin guardar");
    await act(async () => finishRefresh({ ok: true }));
    expect(screen.getByLabelText("Proyecto")).toBe(draft);
    expect(draft).toHaveValue("Borrador sin guardar");
  });

  it("blocks access when refresh revalidation is denied", async () => {
    let finishRefresh;
    authenticatedFetch.mockResolvedValueOnce({ ok: true }).mockReturnValueOnce(
      new Promise(resolve => { finishRefresh = resolve; })
    );
    render(<StaffAccess><Internal /></StaffAccess>);
    act(() => authChange("SIGNED_IN", session("staff", "first-token")));
    await screen.findByLabelText("Pedido");
    act(() => authChange("TOKEN_REFRESHED", session("staff", "refreshed-token")));
    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalledTimes(2));
    await act(async () => finishRefresh({ ok: false, status: 403 }));
    expect(screen.queryByLabelText("Pedido")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("no tiene acceso");
  });

  it("blocks access on identity change and ignores an earlier refresh result", async () => {
    let finishRefresh;
    let finishNewIdentity;
    authenticatedFetch.mockResolvedValueOnce({ ok: true })
      .mockReturnValueOnce(new Promise(resolve => { finishRefresh = resolve; }))
      .mockReturnValueOnce(new Promise(resolve => { finishNewIdentity = resolve; }));
    render(<StaffAccess><Internal /></StaffAccess>);
    act(() => authChange("SIGNED_IN", session("staff", "first-token")));
    await screen.findByLabelText("Pedido");
    act(() => authChange("TOKEN_REFRESHED", session("staff", "refreshed-token")));
    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalledTimes(2));
    act(() => authChange("TOKEN_REFRESHED", session("other", "other-token")));
    expect(screen.queryByLabelText("Pedido")).not.toBeInTheDocument();
    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalledTimes(3));
    await act(async () => finishRefresh({ ok: true }));
    expect(screen.queryByLabelText("Pedido")).not.toBeInTheDocument();
    await act(async () => finishNewIdentity({ ok: false, status: 403 }));
    expect(screen.getByRole("alert")).toHaveTextContent("no tiene acceso");
  });

  it("blocks access on sign-out even while refresh is pending", async () => {
    let finishRefresh;
    authenticatedFetch.mockResolvedValueOnce({ ok: true }).mockReturnValueOnce(
      new Promise(resolve => { finishRefresh = resolve; })
    );
    render(<StaffAccess><Internal /></StaffAccess>);
    act(() => authChange("SIGNED_IN", session("staff", "first-token")));
    await screen.findByLabelText("Pedido");
    act(() => authChange("TOKEN_REFRESHED", session("staff", "refreshed-token")));
    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalledTimes(2));
    act(() => authChange("SIGNED_OUT", null));
    expect(screen.queryByLabelText("Pedido")).not.toBeInTheDocument();
    await act(async () => finishRefresh({ ok: true }));
    expect(screen.getByRole("button", { name: "Ingresar" })).toBeInTheDocument();
  });
});
