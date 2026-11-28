"use client";

import { useEffect, useState } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { leerReservasLocales } from "@/lib/misReservas";

// Datos del cliente guardados en su cuenta (Supabase Auth → user_metadata)
export function datosDe(user: User | null | undefined) {
  const m = user?.user_metadata ?? {};
  return {
    nombre: (m.nombre as string) || (m.full_name as string) || (m.name as string) || "",
    celular: (m.celular as string) || "",
    email: user?.email ?? "",
  };
}

export function primerNombre(user: User | null | undefined) {
  const d = datosDe(user);
  return (d.nombre || d.email.split("@")[0]).split(" ")[0];
}

// Sesión actual. Al iniciar sesión, suma a la cuenta las reservas hechas antes desde este celular.
export function useSesion() {
  const [session, setSession] = useState<Session | null>(null);
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setCargando(false); });
    const { data: sub } = supabase.auth.onAuthStateChange((evento, s) => {
      setSession(s);
      setCargando(false);
      if (evento === "SIGNED_IN") {
        const codigos = leerReservasLocales();
        if (codigos.length) supabase.rpc("reclamar_reservas", { p_codigos: codigos });
      }
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  return { session, user: session?.user ?? null, cargando };
}
