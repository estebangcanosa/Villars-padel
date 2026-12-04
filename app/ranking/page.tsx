"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { Barra, Pie } from "@/components/Marco";
import { useSesion } from "@/lib/sesion";
import { NIVELES, nivelTexto } from "@/lib/partidos";

type Fila = {
  user_id: string; nombre: string; nivel: number; verificado: boolean;
  pj: number; pg: number; sets_g: number; sets_p: number; games_g: number; games_p: number; puntos: number;
};

const PERIODOS = [
  { id: "siempre", texto: "Siempre" },
  { id: "anio", texto: "Este año" },
  { id: "mes", texto: "Este mes" },
] as const;

export default function Ranking() {
  const { user } = useSesion();
  const [nivel, setNivel] = useState<number | "">("");
  const [periodo, setPeriodo] = useState<(typeof PERIODOS)[number]["id"]>("anio");
  const [filas, setFilas] = useState<Fila[] | null>(null);

  useEffect(() => {
    setFilas(null);
    const hoy = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
    const desde = periodo === "anio" ? hoy.slice(0, 4) + "-01-01" : periodo === "mes" ? hoy.slice(0, 7) + "-01" : null;
    supabase.rpc("ranking", { p_nivel: nivel || null, p_desde: desde }).then(({ data }) => setFilas((data as Fila[]) ?? []));
  }, [nivel, periodo]);

  return (
    <>
      <Barra />
      <main>
        <div className="contenedor" style={{ paddingTop: 24 }}>
          <p className="mini"><Link href="/partidos" style={{ color: "var(--texto-suave)" }}>‹ Partidos</Link></p>
          <h1 style={{ fontSize: 30 }}>Ranking</h1>
          <p className="ayuda">3 puntos por partido ganado y 1 por partido perdido (por jugarlo). Cuentan los partidos con resultado cargado.</p>

          <div className="segmentado" role="group" aria-label="Período" style={{ margin: "8px 0 10px" }}>
            {PERIODOS.map((x) => <button key={x.id} aria-pressed={periodo === x.id} onClick={() => setPeriodo(x.id)}>{x.texto}</button>)}
          </div>
          <div className="dias" role="group" aria-label="Categoría" style={{ paddingTop: 4 }}>
            <button className="dia" aria-pressed={nivel === ""} onClick={() => setNivel("")}><small>Todas</small><b>★</b></button>
            {[...NIVELES].reverse().map((n) => (
              <button key={n} className="dia" aria-pressed={nivel === n} onClick={() => setNivel(n)}><small>Cat.</small><b>{nivelTexto(n)}</b></button>
            ))}
          </div>

          {filas === null ? <div className="esqueleto" style={{ height: 200, marginTop: 12 }} /> : null}
          {filas && !filas.length ? <div className="vacio" style={{ marginTop: 12 }}>Todavía no hay partidos con resultado{nivel ? ` en ${nivelTexto(nivel)}` : ""}.</div> : null}
          {filas?.length ? (
            <div className="tabla-scroll" style={{ marginTop: 12 }}>
              <table className="tabla tabla-ranking">
                <thead>
                  <tr><th>#</th><th>Jugador</th><th>Cat.</th><th className="num-col">PJ</th><th className="num-col">PG</th><th className="num-col">Sets</th><th className="num-col">Pts</th></tr>
                </thead>
                <tbody>
                  {filas.map((f, i) => (
                    <tr key={f.user_id} className={user?.id === f.user_id ? "yo" : ""}>
                      <td>{i + 1}</td>
                      <td><b>{f.nombre}</b></td>
                      <td>{nivelTexto(f.nivel)}{f.verificado ? " ✓" : ""}</td>
                      <td className="num-col">{f.pj}</td>
                      <td className="num-col">{f.pg}</td>
                      <td className="num-col">{f.sets_g}-{f.sets_p}</td>
                      <td className="num-col"><b>{f.puntos}</b></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <p className="mini" style={{ marginTop: 12 }}>✓ = categoría verificada por las calificaciones de sus compañeros.</p>
        </div>
      </main>
      <Pie />
    </>
  );
}
