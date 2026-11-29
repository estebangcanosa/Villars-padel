"use client";

import { createContext, useContext, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { Barra } from "@/components/Marco";
import Ingreso, { NuevaClave } from "@/components/Ingreso";

const SocioCtx = createContext<{ email: string }>({ email: "" });
export const useSocio = () => useContext(SocioCtx);

const SECCIONES = [
  { href: "/admin", texto: "Agenda" },
  { href: "/admin/ventas", texto: "Ventas" },
  { href: "/admin/fijos", texto: "Turnos fijos" },
  { href: "/admin/configuracion", texto: "Precios y horarios" },
  { href: "/admin/ingresos", texto: "Ingresos" },
  { href: "/admin/socios", texto: "Socios" },
  { href: "/admin/cambios", texto: "Cambios" },
];

type Estado = "cargando" | "fuera" | "no-socio" | "dentro" | "nueva-clave";

export default function Panel({ children }: { children: React.ReactNode }) {
  const [estado, setEstado] = useState<Estado>("cargando");
  const [session, setSession] = useState<Session | null>(null);
  const ruta = usePathname();

  useEffect(() => {
    async function revisar(s: Session | null) {
      setSession(s);
      if (!s) return setEstado("fuera");
      const { data } = await supabase.rpc("es_admin");
      if (!data) return setEstado("no-socio");
      setEstado("dentro");
      supabase.rpc("generar_fijos"); // mantiene al día los turnos fijos
    }
    supabase.auth.getSession().then(({ data }) => revisar(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((evento, s) => {
      if (evento === "PASSWORD_RECOVERY") { setSession(s); setEstado("nueva-clave"); return; }
      if (evento === "SIGNED_IN" || evento === "SIGNED_OUT") revisar(s);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  const salir = () => supabase.auth.signOut();
  const email = session?.user.email ?? "";

  return (
    <>
      <Barra
        derecha={
          estado === "dentro" || estado === "no-socio" ? (
            <button className="btn btn-chico btn-secundario" onClick={salir}>Salir</button>
          ) : (
            <Link href="/" className="barra-link">Ver la web</Link>
          )
        }
      />
      <main className="admin">
        {estado === "dentro" ? (
          <>
            <nav className="pestanas" aria-label="Secciones del panel">
              <div className="contenedor-admin">
                {SECCIONES.map((s) => (
                  <Link key={s.href} href={s.href} aria-current={ruta === s.href ? "page" : undefined}>{s.texto}</Link>
                ))}
              </div>
            </nav>
            <div className="contenedor-admin" style={{ paddingTop: 20 }}>
              <SocioCtx.Provider value={{ email }}>{children}</SocioCtx.Provider>
            </div>
          </>
        ) : (
          <div className="contenedor" style={{ paddingTop: 32, maxWidth: 420 }}>
            {estado === "cargando" ? <div className="esqueleto" style={{ height: 240 }} /> : null}
            {estado === "fuera" ? <Ingreso titulo="Panel de socios" bajada="Entrá con tu cuenta. Tu email tiene que estar agregado como socio." volverA="/admin" /> : null}
            {estado === "nueva-clave" ? <NuevaClave onListo={() => supabase.auth.getSession().then(({ data }) => { setSession(data.session); setEstado("cargando"); location.reload(); })} /> : null}
            {estado === "no-socio" ? (
              <div className="caja">
                <h1 style={{ fontSize: 24 }}>Todavía no sos socio del panel</h1>
                <p>Entraste como <b>{email}</b>, pero ese email no está habilitado. Pedile a otro socio que te agregue desde la sección <i>Socios</i>.</p>
                <button className="btn btn-secundario" onClick={salir}>Salir</button>
              </div>
            ) : null}
          </div>
        )}
      </main>
    </>
  );
}
