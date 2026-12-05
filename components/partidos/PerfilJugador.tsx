"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { celularLindo } from "@/lib/formato";
import { datosDe, useSesion } from "@/lib/sesion";
import { Genero, GENEROS, NIVELES, nivelTexto, Perfil, Sexo } from "@/lib/partidos";

// Selector de categoría (9na a 1ra)
export function SelectorNivel({ id, valor, onCambio, vacio = "Elegí tu categoría" }: {
  id: string; valor: number | ""; onCambio: (n: number | "") => void; vacio?: string;
}) {
  return (
    <select id={id} value={valor} onChange={(e) => onCambio(e.target.value ? Number(e.target.value) : "")}>
      <option value="">{vacio}</option>
      {NIVELES.map((n) => <option key={n} value={n}>{nivelTexto(n)} categoría</option>)}
    </select>
  );
}

// Hombre / Mujer (para los partidos mixtos, masculinos y femeninos)
export function SelectorSexo({ valor, onCambio }: { valor: Sexo | ""; onCambio: (s: Sexo) => void }) {
  return (
    <div className="segmentado" role="group" aria-label="Hombre o mujer">
      {(["hombre", "mujer"] as Sexo[]).map((s) => (
        <button type="button" key={s} aria-pressed={valor === s} onClick={() => onCambio(s)}>{s === "hombre" ? "Hombre" : "Mujer"}</button>
      ))}
    </div>
  );
}

// Indistinto / Mixto / Masculino / Femenino
export function SelectorGenero({ valor, onCambio }: { valor: Genero; onCambio: (g: Genero) => void }) {
  return (
    <div className="segmentado" role="group" aria-label="Tipo de partido">
      {GENEROS.map((g) => (
        <button type="button" key={g.id} aria-pressed={valor === g.id} onClick={() => onCambio(g.id)}>{g.texto}</button>
      ))}
    </div>
  );
}

// Perfil de jugador: nombre, celular y categoría. Hace falta para anotarse en partidos.
export default function PerfilJugador({ perfil, titulo = "Tu perfil de jugador", bajada, onGuardado }: {
  perfil: Perfil | null; titulo?: string; bajada?: string; onGuardado: (p: Perfil) => void;
}) {
  const { user } = useSesion();
  const [nombre, setNombre] = useState("");
  const [celular, setCelular] = useState("");
  const [nivel, setNivel] = useState<number | "">("");
  const [sexo, setSexo] = useState<Sexo | "">("");
  const [error, setError] = useState("");
  const [ok, setOk] = useState(false);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    const d = datosDe(user);
    const n = Number(user?.user_metadata?.nivel);
    setNombre(perfil?.nombre ?? d.nombre);
    setCelular(perfil?.celular ?? d.celular);
    setNivel(perfil?.nivel ?? (n >= 1 && n <= 9 ? n : ""));
    const s = user?.user_metadata?.sexo;
    setSexo(perfil?.sexo ?? (s === "hombre" || s === "mujer" ? s : ""));
  }, [user, perfil]);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (!sexo) return setError("Elegí si sos hombre o mujer.");
    setError(""); setEnviando(true);
    const { data, error } = await supabase.rpc("guardar_perfil", { p_nombre: nombre, p_celular: celular, p_nivel: nivel || null, p_sexo: sexo });
    setEnviando(false);
    if (error) return setError(error.message);
    // También quedan en la cuenta, para autocompletar las reservas
    supabase.auth.updateUser({ data: { nombre: nombre.trim(), celular: celular.trim(), nivel, sexo } });
    setOk(true); setTimeout(() => setOk(false), 2500);
    onGuardado(data as Perfil);
  }

  return (
    <form className="caja" onSubmit={guardar}>
      <h2 style={{ fontSize: 20, marginBottom: 4 }}>{titulo}</h2>
      {bajada ? <p className="ayuda" style={{ marginTop: 0 }}>{bajada}</p> : null}
      <div className="campo"><label htmlFor="pj-n">Nombre y apellido</label>
        <input id="pj-n" required autoComplete="name" value={nombre} onChange={(e) => setNombre(e.target.value)} /></div>
      <div className="campo">
        <label htmlFor="pj-c">Celular (WhatsApp)</label>
        <input id="pj-c" type="tel" required autoComplete="tel" value={celular} onChange={(e) => setCelular(e.target.value)} placeholder="Ej. 11 7658-5684" />
        {celular ? <span className="ayuda">{celularLindo(celular)}</span> : null}
      </div>
      <div className="campo">
        <label htmlFor="pj-nivel">Tu categoría</label>
        <SelectorNivel id="pj-nivel" valor={nivel} onCambio={setNivel} />
        {perfil?.nivel_verificado ? (
          <span className="ayuda">Según tus compañeros jugás en <b>{nivelTexto(perfil.nivel_verificado)}</b> ✓ (es la que se muestra en los partidos).</span>
        ) : <span className="ayuda">Después de cada partido tus compañeros califican tu nivel (no se ve quién ni cómo).</span>}
      </div>
      <div className="campo">
        <label>¿Hombre o mujer?</label>
        <div><SelectorSexo valor={sexo} onCambio={setSexo} /></div>
        <span className="ayuda">Para los partidos mixtos (2 hombres y 2 mujeres), masculinos y femeninos.</span>
      </div>
      {error ? <p className="error" role="alert">{error}</p> : null}
      <button className="btn btn-chico" disabled={enviando}>{perfil ? "Guardar" : "Guardar y seguir"}</button>
      {ok ? <p className="ok-msj">Guardado ✓</p> : null}
    </form>
  );
}
