"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { Barra, Pie } from "@/components/Marco";
import TarjetaPartido from "@/components/partidos/TarjetaPartido";
import PerfilJugador from "@/components/partidos/PerfilJugador";
import { usePerfil } from "@/lib/sesion";
import { nivelTexto, Partido } from "@/lib/partidos";

export default function Partidos() {
  const { user, perfil, setPerfil, cargando } = usePerfil();
  const [abiertos, setAbiertos] = useState<Partido[] | null>(null);
  const [mios, setMios] = useState<Partido[] | null>(null);
  const [reglas, setReglas] = useState({ baja: 4, limite: 2 });

  useEffect(() => {
    supabase.rpc("info_publica").then(({ data }) => data && setReglas({ baja: data.partido_horas_baja ?? 4, limite: data.partido_horas_limite ?? 2 }));
  }, []);

  useEffect(() => {
    const cargar = () => supabase.rpc("partidos_abiertos").then(({ data }) => setAbiertos((data as Partido[]) ?? []));
    cargar();
    const t = setInterval(cargar, 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!user) return setMios(null);
    supabase.rpc("mis_partidos").then(({ data }) => setMios((data as Partido[]) ?? []));
  }, [user]);

  const ahora = Date.now();
  const proximos = (mios ?? []).filter((p) => new Date(p.fin).getTime() > ahora && ["abierto", "confirmado"].includes(p.estado)).reverse();
  const aCalificar = (mios ?? []).filter((p) => p.pendiente_calificar || (p.estado === "jugado" && !p.sets && new Date(p.fin).getTime() > ahora - 7 * 864e5));
  const misCodigos = new Set((mios ?? []).map((p) => p.codigo));

  return (
    <>
      <Barra />
      <main>
        <div className="contenedor" style={{ paddingTop: 24 }}>
          <section className="portada" style={{ paddingTop: 4 }}>
            <h1>Partidos <em>Falta 1</em></h1>
            <p>Anotate en un partido o armá el tuyo y compartilo. Se confirma cuando están los 4.</p>
            <div className="datos-rapidos">
              <Link href="/partidos/nuevo" className="btn">+ Armar un partido</Link>
              <Link href="/ranking" className="btn btn-secundario">Ranking</Link>
            </div>
          </section>

          {!cargando && !user ? (
            <div className="caja" style={{ marginTop: 20 }}>
              <b>Para jugar necesitás una cuenta.</b>
              <p className="ayuda" style={{ margin: "4px 0 12px" }}>Te registrás una sola vez con tu nombre, celular y categoría (de 9na a 1ra).</p>
              <Link className="btn btn-chico" href="/ingresar?volver=/partidos">Ingresar o crear cuenta</Link>
            </div>
          ) : null}

          {!cargando && user && !perfil ? (
            <div style={{ marginTop: 20 }}>
              <PerfilJugador perfil={null} titulo="Completá tu perfil de jugador"
                bajada="Una sola vez: con esto ya te podés anotar y armar partidos." onGuardado={setPerfil} />
            </div>
          ) : null}

          {perfil ? (
            <p className="mini" style={{ marginTop: 16 }}>
              Jugás en <b style={{ color: "var(--lima)" }}>{nivelTexto(perfil.nivel_verificado ?? perfil.nivel)}</b>
              {perfil.nivel_verificado ? " ✓ (según tus compañeros)" : " (declarada)"} · <Link href="/mis-reservas#perfil" style={{ color: "var(--texto-suave)" }}>Cambiar</Link>
            </p>
          ) : null}

          {aCalificar.length ? (
            <>
              <h2 className="fecha-titulo">Para cerrar</h2>
              <div style={{ display: "grid", gap: 10 }}>
                {aCalificar.map((p) => (
                  <TarjetaPartido key={p.codigo} p={p} extra={
                    <div className="mini" style={{ marginTop: 8, color: "var(--lima)" }}>
                      {p.pendiente_calificar ? "Calificá el nivel de tus compañeros" : ""}{p.pendiente_calificar && !p.sets ? " · " : ""}{!p.sets ? "Cargá el resultado" : ""} →
                    </div>} />
                ))}
              </div>
            </>
          ) : null}

          {proximos.length ? (
            <>
              <h2 className="fecha-titulo">Tus próximos partidos</h2>
              <div style={{ display: "grid", gap: 10 }}>
                {proximos.map((p) => <TarjetaPartido key={p.codigo} p={p} />)}
              </div>
            </>
          ) : null}

          <h2 className="fecha-titulo">Buscan jugadores</h2>
          {abiertos === null ? <div className="esqueleto" /> : null}
          {abiertos && !abiertos.filter((p) => !misCodigos.has(p.codigo)).length ? (
            <div className="vacio">
              No hay partidos buscando gente ahora.
              <div style={{ marginTop: 12 }}><Link className="btn" href="/partidos/nuevo">Armar uno</Link></div>
            </div>
          ) : null}
          <div style={{ display: "grid", gap: 10 }}>
            {(abiertos ?? []).filter((p) => !misCodigos.has(p.codigo)).map((p) => <TarjetaPartido key={p.codigo} p={p} />)}
          </div>

          <details className="caja" style={{ marginTop: 28 }}>
            <summary style={{ cursor: "pointer", fontWeight: 600 }}>¿Cómo funciona?</summary>
            <ul className="ayuda" style={{ paddingLeft: 18 }}>
              <li>Armás el partido en un turno libre: el turno queda reservado mientras se completa.</li>
              <li>Compartís el link en el grupo <b>Falta 1</b>. Cuando son 4, el partido queda confirmado.</li>
              <li>Si no se completa, el turno se libera solo {reglas.limite} {reglas.limite === 1 ? "hora" : "horas"} antes.</li>
              <li>Te podés bajar mientras falte gente. Si ya son 4, hasta {reglas.baja} {reglas.baja === 1 ? "hora" : "horas"} antes.</li>
              <li>Después de jugar, cada uno califica el nivel de los otros (nadie ve quién ni cómo lo calificó) y se carga el resultado para el ranking.</li>
              <li>La cancha se paga en el club, entre los 4.</li>
            </ul>
          </details>
        </div>
      </main>
      <Pie />
    </>
  );
}
