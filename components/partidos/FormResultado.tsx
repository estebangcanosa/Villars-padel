"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase";
import { Partido } from "@/lib/partidos";

// Cargar o corregir el resultado: cómo jugaron (parejas) y games de cada set (lo usan jugadores y el panel).
export default function FormResultado({ p, onListo }: { p: Partido; onListo: () => void }) {
  // Si ya hay resultado, arranca con las parejas cargadas; si no, las marcan ellos
  const [pareja1, setPareja1] = useState<string[]>(p.sets ? p.jugadores.filter((j) => j.equipo === 1).map((j) => j.user_id) : []);
  const inicial = p.sets ?? [];
  const [sets, setSets] = useState<string[][]>([0, 1, 2].map((i) => [String(inicial[i]?.[0] ?? ""), String(inicial[i]?.[1] ?? "")]));
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  const nombres = (ids: string[]) => p.jugadores.filter((j) => ids.includes(j.user_id)).map((j) => j.nombre.split(" ")[0]).join(" y ");
  const pareja2 = pareja1.length === 2 ? p.jugadores.map((j) => j.user_id).filter((id) => !pareja1.includes(id)) : [];

  function alternar(id: string) {
    setPareja1((ps) => ps.includes(id) ? ps.filter((x) => x !== id) : ps.length < 2 ? [...ps, id] : [ps[1], id]);
  }

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (pareja1.length !== 2) return setError("Marcá a los 2 que jugaron juntos.");
    const cargados = sets.filter(([a, b]) => a !== "" || b !== "").map(([a, b]) => [Number(a), Number(b)]);
    if (!cargados.length) return setError("Cargá al menos un set.");
    setEnviando(true);
    const { error } = await supabase.rpc("cargar_resultado", { p_codigo: p.codigo, p_sets: cargados, p_pareja1: pareja1 });
    setEnviando(false);
    if (error) return setError(error.message);
    onListo();
  }

  const num = (i: number, k: 0 | 1) => (
    <input inputMode="numeric" pattern="[0-9]*" maxLength={2} aria-label={`Set ${i + 1}, ${k === 0 ? "los marcados" : "los otros"}`}
      className="input-set" value={sets[i][k]}
      onChange={(e) => setSets((s) => s.map((x, j) => j === i ? (k === 0 ? [e.target.value.replace(/\D/g, ""), x[1]] : [x[0], e.target.value.replace(/\D/g, "")]) : x))} />
  );

  return (
    <form onSubmit={guardar}>
      <div className="campo">
        <label>¿Cómo jugaron? Marcá a los 2 que jugaron juntos</label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {p.jugadores.map((j) => (
            <button type="button" key={j.user_id} className={"chip-eleccion" + (pareja1.includes(j.user_id) ? " activo" : "")}
              aria-pressed={pareja1.includes(j.user_id)} onClick={() => alternar(j.user_id)}>{j.nombre}</button>
          ))}
        </div>
      </div>
      <table className="tabla-sets">
        <thead><tr><th></th><th>Set 1</th><th>Set 2</th><th>Set 3</th></tr></thead>
        <tbody>
          <tr><th>{nombres(pareja1) || "Marcados"}</th>{[0, 1, 2].map((i) => <td key={i}>{num(i, 0)}</td>)}</tr>
          <tr><th>{nombres(pareja2) || "Los otros 2"}</th>{[0, 1, 2].map((i) => <td key={i}>{num(i, 1)}</td>)}</tr>
        </tbody>
      </table>
      <p className="mini">El set 3 puede ser un súper tie-break (ej. 10-8). Dejalo vacío si no se jugó.</p>
      {error ? <p className="error" role="alert">{error}</p> : null}
      <button className="btn btn-chico" disabled={enviando}>{p.sets ? "Corregir resultado" : "Guardar resultado"}</button>
    </form>
  );
}
