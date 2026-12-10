import { createClient } from "@supabase/supabase-js";

let client;

export function getSupabase() {
  const url = import.meta.env.VITE_SUPABASE_URL;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Falta configurar Supabase para el acceso del equipo.");
  if (!client) client = createClient(url, key);
  return client;
}
