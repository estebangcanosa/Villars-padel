"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { supabase, supabaseConfigurado } from "@/lib/supabase";
import {
  diaCorto, fechaLarga, InfoPublica, numeroDia, pesos, sumarDias, Turno,
} from "@/lib/formato";

const ETIQUETAS: Record<Turno["estado"], string> = {
  libre: "",
  pendiente: "Reservándose",
  ocupado: "Ocupado",
  bloqueado: "No disponible",
  pasado: "",
};

type Props = {
  onReservar: (turno: Turno, fecha: string, info: InfoPublica) => void;
  recargar?: number;
  textoBoton?: string;
};
type PartidoAbierto = { codigo: string; inicio: string; jugadores: unknown[] };

export default function Calendario({ onReservar, recargar = 0, textoBoton = "Reservar" }: Props) {
  const [info, setInfo] = useState<InfoPublica | null>(null);
  const [fecha, setFecha] = useState<string>("");
  const [turnos, setTurnos] = useState<Turno[] | null>(null);
  const [error, setError] = useState("");
  const [partidos, setPartidos] = useState<Record<string, PartidoAbierto>>({});
  // Turnos libres de cada día (debajo de cada fecha en la tira de días)
  const [libresDia, setLibresDia] = useState<Record<string, { libres: number; total: number }>>({});

  // Datos generales (precio, seña, días habilitados)
  useEffect(() => {
    if (!supabaseConfigurado) {
      setError("Falta configurar la conexión con la base de datos (ver README).");
      return;
    }
    supabase.rpc("info_publica").then(({ data, error }) => {
      if (error || !data) return setError("No pudimos cargar los turnos. Probá de nuevo en un rato.");
      setInfo(data as InfoPublica);
      setFecha((f) => f || (data as InfoPublica).hoy);
    });
  }, []);

  const dias = useMemo(() => {
    if (!info) return [];
    return Array.from({ length: info.dias_anticipacion + 1 }, (_, i) => sumarDias(info.hoy, i));
  }, [info]);

  const cargarTurnos = useCallback(async () => {
    if (!fecha) return;
    const { data, error } = await supabase.rpc("turnos_del_dia", { p_fecha: fecha });
    if (error) return setError("No pudimos cargar los turnos. Probá de nuevo en un rato.");
    setError("");
    setTurnos((data as Turno[]) ?? []);
    // Partidos que buscan jugadores: el turno ocupado muestra "Falta 1 · Sumate"
    const { data: ps } = await supabase.rpc("partidos_abiertos");
    const mapa: Record<string, PartidoAbierto> = {};
    for (const p of (ps as PartidoAbierto[]) ?? []) mapa[new Date(p.inicio).getTime()] = p;
    setPartidos(mapa);
    // Libres de todos los días en una sola llamada (si falla, la tira se muestra sin el número)
    const { data: ld } = await supabase.rpc("libres_por_dia");
    if (ld) setLibresDia(Object.fromEntries((ld as { fecha: string; libres: number; total: number }[]).map((x) => [x.fecha, x])));
  }, [fecha]);

  // Carga al cambiar de día, cada 30 s y al volver a la pestaña
  useEffect(() => {
    setTurnos(null);
    cargarTurnos();
    const t = setInterval(cargarTurnos, 30_000);
    const alVolver = () => document.visibilityState === "visible" && cargarTurnos();
    document.addEventListener("visibilitychange", alVolver);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", alVolver); };
  }, [cargarTurnos, recargar]);

  const visibles = (turnos ?? []).filter((t) => t.estado !== "pasado");
  const libres = visibles.filter((t) => t.estado === "libre").length;

  return (
    <section aria-label="Turnos">
      {info?.aviso ? <div className="aviso">{info.aviso}</div> : null}

      <div className="dias" role="group" aria-label="Elegí el día">
        {dias.map((d, i) => {
          const l = libresDia[d];
          const nombre = i === 0 ? "Hoy" : i === 1 ? "Mañana" : diaCorto(d);
          const estado = !l ? "" : l.libres ? `${l.libres} ${l.libres === 1 ? "turno libre" : "turnos libres"}` : l.total ? "completo" : "sin turnos";
          return (
            <button key={d} className="dia" aria-pressed={d === fecha} onClick={() => setFecha(d)}
              aria-label={`${fechaLarga(d)}${estado ? `, ${estado}` : ""}`}>
              <small>{nombre}</small>
              <b>{numeroDia(d)}</b>
              {l ? (
                l.libres ? <span className="dia-libres">{l.libres} {l.libres === 1 ? "libre" : "libres"}</span>
                  : <span className="dia-completo" title={l.total ? "Completo" : "Sin turnos"} />
              ) : <span className="dia-libres" aria-hidden="true">&nbsp;</span>}
            </button>
          );
        })}
      </div>

      {fecha ? (
        <h2 className="fecha-titulo">
          {fechaLarga(fecha)}
          {turnos ? ` · ${libres} ${libres === 1 ? "turno libre" : "turnos libres"}` : ""}
        </h2>
      ) : null}

      {error ? <div className="vacio">{error}</div> : null}

      {!error && turnos === null ? (
        <div className="turnos">
          {[0, 1, 2, 3].map((i) => <div key={i} className="esqueleto" />)}
        </div>
      ) : null}

      {!error && turnos && visibles.length === 0 ? (
        <div className="vacio">
          {turnos.length === 0 ? "Este día la cancha está cerrada." : "Ya no quedan turnos para hoy. ¡Mirá mañana!"}
        </div>
      ) : null}

      {!error && visibles.length > 0 ? (
        <ul className="turnos">
          {visibles.map((t) => {
            const libre = t.estado === "libre";
            const partido = partidos[new Date(t.inicio).getTime()];
            return (
              <li key={t.inicio} className={"turno" + (libre || partido ? "" : " no-disponible")}>
                <div>
                  <div className="turno-hora">
                    {t.hora} <small>a {t.hora_fin}</small>
                  </div>
                  <div className="turno-precio">{pesos(t.precio)}</div>
                </div>
                {libre && info ? (
                  <button className="btn" onClick={() => onReservar(t, fecha, info)}>
                    {textoBoton}
                  </button>
                ) : partido ? (
                  <Link className="btn btn-chico btn-whatsapp" href={`/partidos/${partido.codigo}`}>
                    {4 - partido.jugadores.length === 1 ? "Falta 1" : `Faltan ${4 - partido.jugadores.length}`} · Sumate
                  </Link>
                ) : (
                  <span className={"etiqueta " + t.estado}>{ETIQUETAS[t.estado]}</span>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
