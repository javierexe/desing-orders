import { beforeEach, expect, it, vi } from "vitest";
import { api, authenticatedFetch } from "./api";
import { getSupabase } from "./supabase";

vi.mock("./supabase", () => ({ getSupabase: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  getSupabase.mockReturnValue({ auth: { getSession: vi.fn().mockResolvedValue({
    data: { session: { access_token: "test-token" } }, error: null,
  }) } });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true, status: 200, text: async () => "[]",
  }));
});

it("adds a bearer token without setting multipart content type", async () => {
  const body = new FormData();
  body.append("file", new File(["test"], "test.png", { type: "image/png" }));
  await authenticatedFetch("/api/upload-abono-image", { method: "POST", body });
  const [url, options] = fetch.mock.calls[0];
  expect(url).toBe("/api/upload-abono-image");
  expect(options.headers.get("Authorization")).toBe("Bearer test-token");
  expect(options.headers.has("Content-Type")).toBe(false);
  expect(options.body).toBe(body);
});

it("uses authentication for internal calls but not the public pilot", async () => {
  await api.listOrders();
  expect(fetch.mock.calls[0][1].headers.get("Authorization")).toBe("Bearer test-token");
  getSupabase.mockClear();
  await api.get("/uniform-pilot/catalog?school=san-francisco");
  expect(getSupabase).not.toHaveBeenCalled();
  expect(fetch.mock.calls[1][1].headers.Authorization).toBeUndefined();
  await api.post("/uniform-pilot/orders", { name: "Test" });
  expect(getSupabase).not.toHaveBeenCalled();
  expect(fetch.mock.calls[2][1].headers.Authorization).toBeUndefined();
});

it("does not make internal requests without a session", async () => {
  getSupabase.mockReturnValue({ auth: { getSession: vi.fn().mockResolvedValue({
    data: { session: null }, error: null,
  }) } });
  await expect(authenticatedFetch("/api/orders")).rejects.toThrow("sesión válida");
  expect(fetch).not.toHaveBeenCalled();
});
