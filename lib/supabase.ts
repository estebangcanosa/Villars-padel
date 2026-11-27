import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

export const supabaseConfigurado = Boolean(url && key);

// Cliente único para el navegador. La "anon key" es pública por diseño:
// la seguridad la ponen las reglas de la base (RLS) y las funciones.
export const supabase = createClient(url || "http://localhost", key || "sin-clave");
