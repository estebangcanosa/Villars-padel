"use client";

import { useState } from "react";
import Calendario from "@/components/Calendario";
import FormularioReserva from "@/components/FormularioReserva";
import AvisoMisReservas from "@/components/AvisoMisReservas";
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
          </section>

          <Calendario recargar={recargar} onReservar={(turno, fecha, info) => setEleccion({ turno, fecha, info })} />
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
    </>
  );
}
