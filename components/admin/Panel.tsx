"use client";

import { createContext, useContext, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { supabase, supabaseConfigurado } from "@/lib/supabase";
import { Barra } from "@/components/Marco";

const SocioCtx = createContext<{ email: string }>({ email: "" });
export const useSocio = () => useContext(SocioCtx);

const SECCIONES = [
  { href: "/admin", texto: "Agenda" },
  { href: "/admin/fijos", texto: "Turnos fijos" },
  { href: "/admin/configuracion", texto: "Precios y horarios" },
  { href: "/admin/ingresos", texto: "Ingresos" },
  { href: "/admin/socios", texto: "Socios" },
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
            {estado === "fuera" ? <Ingreso /> : null}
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

function Ingreso() {
  const [modo, setModo] = useState<"entrar" | "primera" | "olvide">("entrar");
  const [email, setEmail] = useState("");
  const [clave, setClave] = useState("");
  const [clave2, setClave2] = useState("");
  const [msj, setMsj] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setMsj(""); setEnviando(true);
    const volver = `${location.origin}/admin`;
    try {
      if (modo === "entrar") {
        const { error } = await supabase.auth.signInWithPassword({ email, password: clave });
        if (error) throw new Error("Email o contraseña incorrectos.");
      } else if (modo === "primera") {
        if (clave.length < 8) throw new Error("La contraseña tiene que tener al menos 8 caracteres.");
        if (clave !== clave2) throw new Error("Las contraseñas no coinciden.");
        const { data, error } = await supabase.auth.signUp({ email, password: clave, options: { emailRedirectTo: volver } });
        if (error) throw new Error(error.message);
        if (!data.session) setMsj("Listo. Te mandamos un mail para confirmar tu email: abrilo y tocá el link. Después entrás con tu contraseña.");
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: volver });
        if (error) throw new Error(error.message);
        setMsj("Si el email está registrado, te llega un mail con un link para crear una contraseña nueva.");
      }
    } catch (err) {
      setError((err as Error).message);
    }
    setEnviando(false);
  }

  return (
    <>
      <h1 style={{ fontSize: 30 }}>Panel de socios</h1>
      <p className="ayuda">
        {modo === "entrar" && "Entrá con tu email y contraseña."}
        {modo === "primera" && "Elegí una contraseña. Tu email tiene que estar agregado como socio."}
        {modo === "olvide" && "Te mandamos un link por mail para crear una contraseña nueva."}
      </p>
      {!supabaseConfigurado ? <p className="error">Falta configurar la conexión con Supabase (ver README).</p> : null}

      {modo !== "olvide" ? (
        <>
          <button
            type="button"
            className="btn btn-bloque"
            style={{ background: "#fff", color: "#1f1f1f", marginTop: 16 }}
            onClick={async () => {
              setError("");
              const { error } = await supabase.auth.signInWithOAuth({
                provider: "google",
                options: { redirectTo: `${location.origin}/admin` },
              });
              if (error) setError(error.message.includes("not enabled") ? "El ingreso con Google todavía no está activado (ver README)." : error.message);
            }}
          >
            <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.7 13.2l7.8 6.1C12.4 13.6 17.7 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z" />
              <path fill="#FBBC05" d="M10.5 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.8l7.8-6.1z" />
              <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.9 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.8 6.1C6.6 42.6 14.6 48 24 48z" />
            </svg>
            Entrar con Google
          </button>
          <div className="mini" style={{ textAlign: "center", margin: "14px 0 0" }}>o con email y contraseña</div>
        </>
      ) : null}

      <form onSubmit={enviar} style={{ marginTop: 16 }}>
        <div className="campo">
          <label htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        {modo !== "olvide" ? (
          <div className="campo">
            <label htmlFor="clave">Contraseña</label>
            <input id="clave" type="password" autoComplete={modo === "entrar" ? "current-password" : "new-password"} required value={clave} onChange={(e) => setClave(e.target.value)} />
          </div>
        ) : null}
        {modo === "primera" ? (
          <div className="campo">
            <label htmlFor="clave2">Repetí la contraseña</label>
            <input id="clave2" type="password" autoComplete="new-password" required value={clave2} onChange={(e) => setClave2(e.target.value)} />
          </div>
        ) : null}
        {error ? <p className="error" role="alert">{error}</p> : null}
        {msj ? <p className="aviso" role="status">{msj}</p> : null}
        <button className="btn btn-bloque" disabled={enviando} style={{ marginTop: 8 }}>
          {modo === "entrar" ? "Entrar" : modo === "primera" ? "Crear mi contraseña" : "Mandarme el link"}
        </button>
      </form>
      <div style={{ display: "grid", gap: 6, marginTop: 20, fontSize: 14 }}>
        {modo !== "entrar" ? <button className="link" onClick={() => setModo("entrar")}>Ya tengo contraseña, quiero entrar</button> : null}
        {modo !== "primera" ? <button className="link" onClick={() => setModo("primera")}>Es mi primera vez</button> : null}
        {modo !== "olvide" ? <button className="link" onClick={() => setModo("olvide")}>Me olvidé la contraseña</button> : null}
      </div>
    </>
  );
}

function NuevaClave({ onListo }: { onListo: () => void }) {
  const [clave, setClave] = useState("");
  const [error, setError] = useState("");
  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (clave.length < 8) return setError("Al menos 8 caracteres.");
    const { error } = await supabase.auth.updateUser({ password: clave });
    if (error) return setError(error.message);
    onListo();
  }
  return (
    <form onSubmit={guardar}>
      <h1 style={{ fontSize: 26 }}>Contraseña nueva</h1>
      <div className="campo" style={{ marginTop: 16 }}>
        <label htmlFor="nueva">Elegí tu contraseña nueva</label>
        <input id="nueva" type="password" autoComplete="new-password" value={clave} onChange={(e) => setClave(e.target.value)} />
      </div>
      {error ? <p className="error">{error}</p> : null}
      <button className="btn btn-bloque">Guardar</button>
    </form>
  );
}
