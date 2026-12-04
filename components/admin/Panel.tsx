"use client";

import { createContext, useContext, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { pesos } from "@/lib/formato";
import { Barra } from "@/components/Marco";
import Ingreso, { NuevaClave } from "@/components/Ingreso";

export type Rol = "socio" | "empleado";
const SocioCtx = createContext<{ email: string; rol: Rol; esSocio: boolean }>({ email: "", rol: "empleado", esSocio: false });
// Datos de quien está usando el panel. esSocio = acceso total; los empleados ven menos opciones.
export const useSocio = () => useContext(SocioCtx);

// soloSocio: secciones que los empleados no ven (además, la base de datos se lo impide).
const SECCIONES = [
  { href: "/admin", texto: "Agenda", soloSocio: false },
  { href: "/admin/ventas", texto: "Ventas", soloSocio: false },
  { href: "/admin/partidos", texto: "Partidos", soloSocio: false },
  { href: "/admin/fijos", texto: "Turnos fijos", soloSocio: true },
  { href: "/admin/configuracion", texto: "Precios y horarios", soloSocio: true },
  { href: "/admin/estadisticas", texto: "Estadísticas", soloSocio: true },
  { href: "/admin/ingresos", texto: "Ingresos", soloSocio: true },
  { href: "/admin/caja", texto: "Caja y gastos", soloSocio: true },
  { href: "/admin/socios", texto: "Equipo", soloSocio: true },
  { href: "/admin/cambios", texto: "Cambios", soloSocio: true },
];

type Estado = "cargando" | "fuera" | "no-socio" | "dentro" | "nueva-clave";

export default function Panel({ children }: { children: React.ReactNode }) {
  const [estado, setEstado] = useState<Estado>("cargando");
  const [session, setSession] = useState<Session | null>(null);
  const [rol, setRol] = useState<Rol>("empleado");
  const [miCaja, setMiCaja] = useState(0);
  const ruta = usePathname();

  useEffect(() => {
    async function revisar(s: Session | null) {
      setSession(s);
      if (!s) return setEstado("fuera");
      const { data } = await supabase.rpc("mi_rol");
      if (!data) return setEstado("no-socio");
      setRol(data as Rol);
      setEstado("dentro");
      supabase.rpc("mi_caja").then(({ data: c }) => setMiCaja(Number(c) || 0));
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
                {SECCIONES.filter((s) => rol === "socio" || !s.soloSocio).map((s) => (
                  <Link key={s.href} href={s.href} aria-current={ruta === s.href ? "page" : undefined}>{s.texto}</Link>
                ))}
              </div>
            </nav>
            <div className="contenedor-admin" style={{ paddingTop: 20 }}>
              {miCaja ? (
                <p className="mini" style={{ margin: "-6px 0 12px" }}>
                  Efectivo en tu caja: <b style={{ color: "var(--lima)" }}>{pesos(miCaja)}</b>
                  {rol === "empleado" ? " · entregáselo a un socio para liquidarlo" : ""}
                </p>
              ) : null}
              <SocioCtx.Provider value={{ email, rol, esSocio: rol === "socio" }}>
                {rol === "empleado" && SECCIONES.some((x) => x.soloSocio && x.href === ruta) ? (
                  <div className="vacio">Esta sección es sólo para socios. Como empleado podés usar <b>Agenda</b>, <b>Ventas</b> y <b>Partidos</b>.</div>
                ) : children}
              </SocioCtx.Provider>
            </div>
          </>
        ) : (
          <div className="contenedor" style={{ paddingTop: 32, maxWidth: 420 }}>
            {estado === "cargando" ? <div className="esqueleto" style={{ height: 240 }} /> : null}
            {estado === "fuera" ? <Ingreso titulo="Panel de socios" bajada="Entrá con tu cuenta. Tu email tiene que estar agregado en el equipo (socio o empleado)." volverA="/admin" /> : null}
            {estado === "nueva-clave" ? <NuevaClave onListo={() => supabase.auth.getSession().then(({ data }) => { setSession(data.session); setEstado("cargando"); location.reload(); })} /> : null}
            {estado === "no-socio" ? (
              <div className="caja">
                <h1 style={{ fontSize: 24 }}>Todavía no tenés acceso al panel</h1>
                <p>Entraste como <b>{email}</b>, pero ese email no está habilitado. Pedile a un socio que te agregue desde la sección <i>Equipo</i>.</p>
                <button className="btn btn-secundario" onClick={salir}>Salir</button>
              </div>
            ) : null}
          </div>
        )}
      </main>
    </>
  );
}
