"use client";

import { useState } from "react";
import { supabase, supabaseConfigurado } from "@/lib/supabase";
import { NIVELES, nivelTexto } from "@/lib/partidos";

// Formulario de ingreso compartido (clientes y socios): Google o email + contraseña.
// datosJugador: al crear la cuenta pide también celular y categoría (para los partidos).
export default function Ingreso({ titulo, bajada, volverA, datosJugador = false }: { titulo: string; bajada?: string; volverA: string; datosJugador?: boolean }) {
  const [modo, setModo] = useState<"entrar" | "crear" | "olvide">("entrar");
  const [nombre, setNombre] = useState("");
  const [celular, setCelular] = useState("");
  const [nivel, setNivel] = useState("");
  const [sexo, setSexo] = useState("");
  const [email, setEmail] = useState("");
  const [clave, setClave] = useState("");
  const [clave2, setClave2] = useState("");
  const [msj, setMsj] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  const urlVuelta = () => `${location.origin}${volverA}`;

  async function conGoogle() {
    setError("");
    const noActivo = "El ingreso con Google todavía no está activado. Usá email y contraseña.";
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: urlVuelta(), skipBrowserRedirect: true },
    });
    if (error || !data.url) return setError(error && /not enabled|unsupported provider/i.test(error.message) ? noActivo : error?.message ?? noActivo);
    // Antes de salir de la web, verifica que Google esté activado en Supabase
    try {
      const r = await fetch(data.url, { redirect: "manual" });
      if (r.status === 400) return setError(noActivo);
    } catch {}
    location.href = data.url;
  }

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setMsj(""); setEnviando(true);
    try {
      if (modo === "entrar") {
        const { error } = await supabase.auth.signInWithPassword({ email, password: clave });
        if (error) throw new Error(/confirm/i.test(error.message) ? "Todavía no confirmaste tu email: buscá el mail que te mandamos (fijate en Spam)." : "Email o contraseña incorrectos.");
      } else if (modo === "crear") {
        if (clave.length < 8) throw new Error("La contraseña tiene que tener al menos 8 caracteres.");
        if (clave !== clave2) throw new Error("Las contraseñas no coinciden.");
        const { data, error } = await supabase.auth.signUp({
          email, password: clave,
          options: { emailRedirectTo: urlVuelta(), data: datosJugador ? { nombre: nombre.trim(), celular: celular.trim(), nivel: Number(nivel), sexo } : { nombre: nombre.trim() } },
        });
        if (error) throw new Error(/rate limit/i.test(error.message) ? "Hay muchos registros en este momento. Probá en un rato o entrá con Google." : error.message);
        if (!data.session) setMsj("¡Listo! Te mandamos un mail para confirmar tu email (fijate en Spam). Tocá el link y ya podés entrar.");
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: urlVuelta() });
        if (error) throw new Error(error.message);
        setMsj("Si el email está registrado, te llega un link para crear una contraseña nueva.");
      }
    } catch (err) {
      setError((err as Error).message);
    }
    setEnviando(false);
  }

  return (
    <>
      <h1 style={{ fontSize: 30 }}>{modo === "crear" ? "Crear cuenta" : modo === "olvide" ? "Recuperar contraseña" : titulo}</h1>
      {bajada && modo === "entrar" ? <p className="ayuda">{bajada}</p> : null}
      {!supabaseConfigurado ? <p className="error">Falta configurar la conexión con Supabase (ver README).</p> : null}

      {modo !== "olvide" ? (
        <>
          <button type="button" className="btn btn-bloque btn-google" style={{ marginTop: 16 }} onClick={conGoogle}>
            <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.7 13.2l7.8 6.1C12.4 13.6 17.7 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z" />
              <path fill="#FBBC05" d="M10.5 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.8l7.8-6.1z" />
              <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.9 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.8 6.1C6.6 42.6 14.6 48 24 48z" />
            </svg>
            {modo === "crear" ? "Crear cuenta con Google" : "Entrar con Google"}
          </button>
          <div className="mini" style={{ textAlign: "center", margin: "14px 0 0" }}>o con email y contraseña</div>
        </>
      ) : <p className="ayuda">Te mandamos un link por mail para crear una contraseña nueva.</p>}

      <form onSubmit={enviar} style={{ marginTop: 16 }}>
        {modo === "crear" ? (
          <div className="campo">
            <label htmlFor="in-nombre">Tu nombre</label>
            <input id="in-nombre" autoComplete="name" required value={nombre} onChange={(e) => setNombre(e.target.value)} />
          </div>
        ) : null}
        {modo === "crear" && datosJugador ? (
          <>
            <div className="campo">
              <label htmlFor="in-celular">Celular (WhatsApp)</label>
              <input id="in-celular" type="tel" autoComplete="tel" required value={celular} onChange={(e) => setCelular(e.target.value)} placeholder="Ej. 11 7658-5684" />
            </div>
            <div className="campo">
              <label htmlFor="in-nivel">Tu categoría de pádel</label>
              <select id="in-nivel" required value={nivel} onChange={(e) => setNivel(e.target.value)}>
                <option value="">Elegí tu categoría</option>
                {NIVELES.map((n) => <option key={n} value={n}>{nivelTexto(n)} categoría</option>)}
              </select>
              <span className="ayuda">De 9na (recién empezás) a 1ra. Sirve para anotarte en partidos; después la verifican tus compañeros.</span>
            </div>
            <div className="campo">
              <label htmlFor="in-sexo">¿Hombre o mujer?</label>
              <select id="in-sexo" required value={sexo} onChange={(e) => setSexo(e.target.value)}>
                <option value="">Elegí</option>
                <option value="hombre">Hombre</option>
                <option value="mujer">Mujer</option>
              </select>
              <span className="ayuda">Para los partidos mixtos (2 hombres y 2 mujeres), masculinos y femeninos.</span>
            </div>
          </>
        ) : null}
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
        {modo === "crear" ? (
          <div className="campo">
            <label htmlFor="clave2">Repetí la contraseña</label>
            <input id="clave2" type="password" autoComplete="new-password" required value={clave2} onChange={(e) => setClave2(e.target.value)} />
          </div>
        ) : null}
        {error ? <p className="error" role="alert">{error}</p> : null}
        {msj ? <p className="aviso" role="status">{msj}</p> : null}
        <button className="btn btn-bloque" disabled={enviando} style={{ marginTop: 8 }}>
          {modo === "entrar" ? "Entrar" : modo === "crear" ? "Crear cuenta" : "Mandarme el link"}
        </button>
      </form>

      <div style={{ display: "grid", gap: 6, marginTop: 20, fontSize: 14 }}>
        {modo !== "entrar" ? <button className="link" onClick={() => setModo("entrar")}>Ya tengo cuenta, quiero entrar</button> : null}
        {modo !== "crear" ? <button className="link" onClick={() => setModo("crear")}>No tengo cuenta: crear una</button> : null}
        {modo !== "olvide" ? <button className="link" onClick={() => setModo("olvide")}>Me olvidé la contraseña</button> : null}
      </div>
    </>
  );
}

export function NuevaClave({ onListo }: { onListo: () => void }) {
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
