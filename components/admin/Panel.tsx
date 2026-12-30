"use client";

import { createContext, useContext, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { Barra } from "@/components/Marco";
import Ingreso, { NuevaClave } from "@/components/Ingreso";
import MiCaja, { HojaRendir, useMiCaja } from "@/components/admin/Rendir";
import ActivarNotificaciones, { useNotificaciones } from "@/components/admin/Notificaciones";

export type Rol = "socio" | "empleado";
const SocioCtx = createContext<{ email: string; rol: Rol; esSocio: boolean }>({ email: "", rol: "empleado", esSocio: false });
// Datos de quien está usando el panel. esSocio = acceso total; los empleados ven menos opciones.
export const useSocio = () => useContext(SocioCtx);

// Secciones del panel. Los grupos con soloSocio no los ven los empleados (además, la base de datos se lo impide);
// los de soloEmpleado, sólo los empleados (ej. Gastos: cargan los suyos en Caja y gastos, que los socios ven en Números).
// En el celular: barra inferior con Agenda · Ventas · Partidos y, para socios, los menús "Club" y "Números".
// En pantallas anchas (más de 900 px): barra lateral con los mismos grupos.
type Seccion = { href: string; texto: string };
type Grupo = { id: string; texto: string; soloSocio: boolean; soloEmpleado?: boolean; icono: keyof typeof ICONOS; secciones: Seccion[] };
const GRUPOS: Grupo[] = [
  { id: "agenda", texto: "Agenda", soloSocio: false, icono: "agenda", secciones: [{ href: "/admin", texto: "Agenda" }] },
  { id: "ventas", texto: "Ventas", soloSocio: false, icono: "ventas", secciones: [{ href: "/admin/ventas", texto: "Ventas" }] },
  { id: "partidos", texto: "Partidos", soloSocio: false, icono: "partidos", secciones: [{ href: "/admin/partidos", texto: "Partidos" }] },
  { id: "gastos", texto: "Gastos", soloSocio: false, soloEmpleado: true, icono: "gastos", secciones: [{ href: "/admin/caja", texto: "Gastos" }] },
  // Comisiones: los empleados las ven en modo lectura; los socios, en Números (y son los que cierran y pagan).
  { id: "comisiones", texto: "Comisiones", soloSocio: false, soloEmpleado: true, icono: "comisiones", secciones: [{ href: "/admin/comisiones", texto: "Comisiones" }] },
  { id: "club", texto: "Club", soloSocio: true, icono: "club", secciones: [
    { href: "/admin/fijos", texto: "Turnos fijos" },
    { href: "/admin/configuracion", texto: "Precios y horarios" },
    { href: "/admin/cupones", texto: "Cupones" },
    { href: "/admin/ads", texto: "Ads" },
    { href: "/admin/socios", texto: "Equipo" },
  ] },
  { id: "numeros", texto: "Números", soloSocio: true, icono: "numeros", secciones: [
    { href: "/admin/estadisticas", texto: "Estadísticas" },
    { href: "/admin/ingresos", texto: "Ingresos" },
    { href: "/admin/caja", texto: "Caja y gastos" },
    { href: "/admin/comisiones", texto: "Comisiones" },
    { href: "/admin/cambios", texto: "Cambios" },
  ] },
];
const DE_EMPLEADOS = GRUPOS.filter((g) => !g.soloSocio).flatMap((g) => g.secciones.map((x) => x.href));
const SOLO_SOCIO = GRUPOS.filter((g) => g.soloSocio).flatMap((g) => g.secciones.map((x) => x.href)).filter((h) => !DE_EMPLEADOS.includes(h));

// Íconos simples (trazo) para la barra inferior.
const ICONOS = {
  agenda: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>,
  ventas: <><path d="M5 8h14l-1.5 12h-11z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /></>,
  partidos: <><circle cx="9" cy="8" r="3" /><circle cx="17" cy="9" r="2.5" /><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M15 14.5c3 0 5.5 2 5.5 5" /></>,
  club: <><path d="M4 21V10l8-6 8 6v11" /><path d="M9 21v-6h6v6" /></>,
  numeros: <><path d="M4 20V4M4 20h16" /><path d="M8 16v-4M12 16V8M16 16v-6" /></>,
  gastos: <><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6" /></>,
  comisiones: <><circle cx="12" cy="12" r="8.5" /><path d="M14.5 9.2c-.5-.8-1.4-1.2-2.5-1.2-1.5 0-2.5.8-2.5 1.9 0 2.6 5 1.4 5 4.1 0 1.1-1 2-2.5 2-1.2 0-2.1-.5-2.6-1.3M12 6.5V8M12 16v1.5" /></>,
  campana: <><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z" /><path d="M10 20a2 2 0 0 0 4 0" /></>,
};
const Icono = ({ n }: { n: keyof typeof ICONOS }) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONOS[n]}</svg>
);

type Estado = "cargando" | "fuera" | "no-socio" | "dentro" | "nueva-clave";

export default function Panel({ children }: { children: React.ReactNode }) {
  const [estado, setEstado] = useState<Estado>("cargando");
  const [session, setSession] = useState<Session | null>(null);
  const [rol, setRol] = useState<Rol>("empleado");
  const ruta = usePathname();

  useEffect(() => {
    async function revisar(s: Session | null) {
      setSession(s);
      if (!s) return setEstado("fuera");
      const { data } = await supabase.rpc("mi_rol");
      if (!data) return setEstado("no-socio");
      setRol(data as Rol);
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
  const esSocio = rol === "socio";
  const grupos = GRUPOS.filter((g) => (esSocio ? !g.soloEmpleado : !g.soloSocio));
  const grupoActual = grupos.find((g) => g.secciones.some((x) => x.href === ruta));

  // Pendientes (ícono de la barra superior): efectivo en tu caja y notificaciones de este dispositivo.
  const caja = useMiCaja(ruta, esSocio, estado === "dentro");
  const notif = useNotificaciones(estado === "dentro");
  const cuenta = estado === "dentro" ? caja.pendientes + (notif.pendiente ? 1 : 0) : 0;
  const [verPendientes, setVerPendientes] = useState(false);
  const [rindiendo, setRindiendo] = useState(false);
  const [menu, setMenu] = useState<Grupo | null>(null);
  useEffect(() => { setMenu(null); setVerPendientes(false); }, [ruta]);

  return (
    <>
      <Barra
        ancha={estado === "dentro"}
        derecha={
          estado === "dentro" || estado === "no-socio" ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {estado === "dentro" ? (
                <button type="button" className="icono-barra" onClick={() => setVerPendientes(true)} aria-haspopup="dialog"
                  aria-label={cuenta ? `Pendientes: ${cuenta}` : "Caja y notificaciones"}>
                  <Icono n="campana" />
                  {cuenta ? <span className="contador" aria-hidden="true">{cuenta > 9 ? "9+" : cuenta}</span> : null}
                </button>
              ) : null}
              <button className="btn btn-chico btn-secundario" onClick={salir}>Salir</button>
            </div>
          ) : (
            <Link href="/" className="barra-link">Ver la web</Link>
          )
        }
      />
      <main className="admin">
        {estado === "dentro" ? (
          <>
            <div className="admin-cuerpo">
              {/* Pantallas anchas: barra lateral */}
              <nav className="nav-lateral" aria-label="Secciones del panel">
                {grupos.map((g) => g.secciones.length === 1 ? (
                  <Link key={g.id} href={g.secciones[0].href} aria-current={ruta === g.secciones[0].href ? "page" : undefined}>
                    <Icono n={g.icono} />{g.texto}
                  </Link>
                ) : (
                  <div key={g.id} className="nav-grupo">
                    <h2><Icono n={g.icono} />{g.texto}</h2>
                    {g.secciones.map((x) => (
                      <Link key={x.href} href={x.href} aria-current={ruta === x.href ? "page" : undefined}>{x.texto}</Link>
                    ))}
                  </div>
                ))}
              </nav>

              <div className="contenedor-admin" style={{ paddingTop: 12 }}>
                <SocioCtx.Provider value={{ email, rol, esSocio }}>
                  {!esSocio && SOLO_SOCIO.includes(ruta) ? (
                    <div className="vacio">Esta sección es sólo para socios. Como empleado podés usar <b>Agenda</b>, <b>Ventas</b>, <b>Partidos</b>, <b>Gastos</b> y <b>Comisiones</b>.</div>
                  ) : children}
                </SocioCtx.Provider>
              </div>
            </div>

            {/* Celular: barra inferior fija */}
            <nav className="nav-inferior" aria-label="Secciones del panel">
              {grupos.map((g) => g.secciones.length === 1 ? (
                <Link key={g.id} href={g.secciones[0].href} aria-current={ruta === g.secciones[0].href ? "page" : undefined}>
                  <Icono n={g.icono} /><span>{g.texto}</span>
                </Link>
              ) : (
                <button key={g.id} type="button" onClick={() => setMenu(g)} aria-haspopup="dialog"
                  aria-current={grupoActual?.id === g.id ? "page" : undefined}>
                  <Icono n={g.icono} /><span>{g.texto}</span>
                </button>
              ))}
            </nav>

            {menu ? (
              <HojaPanel titulo={menu.texto} onCerrar={() => setMenu(null)}>
                <div className="menu-grupo">
                  {menu.secciones.map((x) => (
                    <Link key={x.href} href={x.href} className="menu-item" aria-current={ruta === x.href ? "page" : undefined} onClick={() => setMenu(null)}>
                      {x.texto}<span aria-hidden="true">›</span>
                    </Link>
                  ))}
                </div>
              </HojaPanel>
            ) : null}

            {verPendientes ? (
              <HojaPanel titulo="Caja y notificaciones" onCerrar={() => setVerPendientes(false)}>
                {caja.hayAlgo ? (
                  <section className="menu-grupo">
                    <h3>Tu caja</h3>
                    <MiCaja caja={caja} esSocio={esSocio} onRendir={() => { setVerPendientes(false); setRindiendo(true); }} />
                  </section>
                ) : null}
                {notif.estado !== "cargando" && notif.estado !== "no-soportado" ? (
                  <section className="menu-grupo">
                    <h3>Notificaciones</h3>
                    <ActivarNotificaciones n={notif} />
                  </section>
                ) : null}
                {!caja.hayAlgo && (notif.estado === "cargando" || notif.estado === "no-soportado") ? (
                  <p className="ayuda">No hay nada pendiente.</p>
                ) : null}
              </HojaPanel>
            ) : null}

            {rindiendo && caja.d ? (
              <HojaRendir d={caja.d} onCerrar={() => setRindiendo(false)} onListo={() => { setRindiendo(false); caja.cargar(); }} />
            ) : null}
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

// Hoja inferior simple del panel (menús "Club" / "Números" y pendientes).
function HojaPanel({ titulo, onCerrar, children }: { titulo: string; onCerrar: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if (e.key === "Escape") onCerrar(); };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [onCerrar]);
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="titulo-hoja-panel">
        <div className="hoja-cabeza">
          <h2 id="titulo-hoja-panel" style={{ fontSize: 22 }}>{titulo}</h2>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}
