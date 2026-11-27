"use client";

import { useState } from "react";
import Calendario from "@/components/Calendario";
import { Barra, Pie } from "@/components/Marco";
import { fechaLarga, InfoPublica, linkWhatsApp, Turno } from "@/lib/formato";

type Eleccion = { turno: Turno; fecha: string; info: InfoPublica } | null;

export default function Inicio() {
  const [eleccion, setEleccion] = useState<Eleccion>(null);

  return (
    <>
      <Barra />
      <main>
        <div className="contenedor">
          <section className="portada">
            <h1>
              Reservá tu turno<br />en <em>Villars</em>
            </h1>
            <p>Elegí día y horario, dejá tu nombre y celular, y listo. Sin crear cuenta.</p>
            <div className="datos-rapidos">
              <span className="chip-dato">Turnos de 1 h 30</span>
              <span className="chip-dato">Cancha al aire libre</span>
              <span className="chip-dato">Seña por transferencia</span>
            </div>
          </section>

          <Calendario onReservar={(turno, fecha, info) => setEleccion({ turno, fecha, info })} />
        </div>
      </main>
      <Pie />

      {/* Etapa 1: por ahora el botón deriva a WhatsApp. En la etapa 2 se reemplaza por el formulario. */}
      {eleccion ? (
        <div className="fondo-modal" onClick={() => setEleccion(null)}>
          <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="hoja-cabeza">
              <h2 style={{ fontSize: 24 }}>
                {eleccion.turno.hora} a {eleccion.turno.hora_fin}
              </h2>
              <button className="cerrar" onClick={() => setEleccion(null)} aria-label="Cerrar">×</button>
            </div>
            <p style={{ marginTop: 0 }}>{fechaLarga(eleccion.fecha)}</p>
            <p className="ayuda">Muy pronto vas a poder reservar desde acá. Mientras, pedilo por WhatsApp:</p>
            <a
              className="btn btn-whatsapp btn-bloque"
              href={linkWhatsApp(
                eleccion.info.whatsapp,
                `¡Hola! Quiero reservar el turno del ${fechaLarga(eleccion.fecha)} a las ${eleccion.turno.hora}.`
              )}
              target="_blank"
              rel="noopener"
            >
              Pedir por WhatsApp
            </a>
          </div>
        </div>
      ) : null}
    </>
  );
}
