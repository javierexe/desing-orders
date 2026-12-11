import { getSupabase } from "./supabase.js";

const DEV = import.meta.env.DEV;
const API_BASE = (DEV ? "/api" : import.meta.env.VITE_API_BASE_URL) || "/api";

export async function authenticatedFetch(input, options = {}) {
  const { data, error } = await getSupabase().auth.getSession();
  if (error) throw error;
  if (!data.session?.access_token) throw new Error("Se requiere una sesión válida.");
  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${data.session.access_token}`);
  const url = typeof input === "string" && (input === "/api" || input.startsWith("/api/"))
    ? `${API_BASE}${input.slice(4)}` : input;
  return fetch(url, { ...options, headers });
}

async function http(path, options = {}) {
  // Si el método es GET, no agregues Content-Type para evitar preflight CORS
  const method = options.method ? options.method.toUpperCase() : "GET";
  
  // No establecer Content-Type automáticamente si ya hay headers personalizados
  // o si el body es FormData (el navegador lo manejará automáticamente)
  let headers = { ...(options.headers || {}) };
  
  if (method !== "GET" && !(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = "application/json";
  }
    
  const url = `${API_BASE}${path}`;
  
  
  const isPublicPilot = path.split("?")[0] === "/uniform-pilot/catalog" || path === "/uniform-pilot/orders";
  const res = await (isPublicPilot ? fetch : authenticatedFetch)(url, {
    ...options,
    headers,
  });


  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data?.detail) msg += `: ${typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail)}`;
    } catch {
      // Some error responses do not contain JSON.
    }
    throw new Error(msg);
  }

  if (res.status === 204) return null;       // No Content
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

export const api = {
  listOrders: () => http('/orders'),
  createOrder(order) { return http("/orders", { method: "POST", body: JSON.stringify(order) }); },
  updateOrder(code, patch) {
    
    return http(`/orders/${encodeURIComponent(code)}`, { method: "PATCH", body: JSON.stringify(patch) });
  },
  autoSettleOrder(code, uniformRevision) {
    return http(`/orders/${encodeURIComponent(code)}/auto-settle`, {
      method: "POST",
      ...(uniformRevision ? { body: JSON.stringify({ uniform_revision: uniformRevision }) } : {}),
    });
  },
  deleteOrder(code) { return http(`/orders/${encodeURIComponent(code)}`, { method: "DELETE" }); },
  
  // Métodos genéricos para OCR y otros usos
  get(path, options) { return http(path, options); },
  post(path, data, options = {}) { 
    return http(path, { 
      method: "POST", 
      body: data instanceof FormData ? data : JSON.stringify(data),
      headers: data instanceof FormData ? {} : { "Content-Type": "application/json" },
      ...options 
    }); 
  },
};



