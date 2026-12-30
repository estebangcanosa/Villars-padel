"use client";

import { useState } from "react";
import Link from "next/link";
import Calendario from "@/components/Calendario";
import FormularioReserva from "@/components/FormularioReserva";
import AvisoMisReservas from "@/components/AvisoMisReservas";
import Publicidad from "@/components/Publicidad";
import { Barra, Pie } from "@/components/Marco";
import { CLUB } from "@/lib/club";
import { InfoPublica, Turno } from "@/lib/formato";

type Eleccion = { turno: Turno; fecha: string; info: InfoPublica } | null;

export default function Inicio() {
  const [eleccion, setEleccion] = useState<Eleccion>(null);
  const [recargar, setRecargar] = useState(0);

  return (
    <>
      <Barra />
      <main>
        <div className="contenedor">
          <section className="portada">
            <h1>
              {CLUB.tituloLinea1}
              <br />
              {CLUB.tituloLinea2} <em>{CLUB.tituloResaltado}</em>
            </h1>
            <p>{CLUB.bajada}</p>
            <div className="datos-rapidos">
              {CLUB.chips.map((c) => <span key={c} className="chip-dato">{c}</span>)}
            </div>
            <AvisoMisReservas />
            <Link href="/partidos" className="banner-partidos">
              <span>🎾 <b>¿Te falta gente?</b> Sumate a un partido o armá el tuyo</span>
              <span aria-hidden="true">›</span>
            </Link>
          </section>

          <Calendario recargar={recargar} onReservar={(turno, fecha, info) => setEleccion({ turno, fecha, info })} />

          <section className="caja como-llegar" aria-labelledby="titulo-como-llegar">
            <div>
              <h2 id="titulo-como-llegar">Cómo llegar</h2>
              <p>{CLUB.direccion}</p>
            </div>
            <a href={CLUB.mapa} target="_blank" rel="noopener noreferrer" className="btn btn-chico btn-secundario">Ver en el mapa</a>
          </section>
        </div>
      </main>
      <Pie />

      {eleccion ? (
        <FormularioReserva
          {...eleccion}
          onCerrar={() => setEleccion(null)}
          onTurnoTomado={() => setRecargar((n) => n + 1)}
        />
      ) : null}
      {/* Al final: los turnos se piden primero. */}
      <Publicidad ocupado={!!eleccion} />
    </>
  );
}
