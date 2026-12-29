"use client";

import { useEffect, useState } from "react";
import { rpc } from "@/lib/admin";
import { horaDeInstante, pesos } from "@/lib/formato";

type TurnoParaAnotar = { id: string; nombre: string; inicio: string; fin: string; en_juego: boolean; consumos: number };

// En qué turno se anotan los consumos: primero el que está en juego (el orden lo da la base).
export default function HojaElegirTurno({ detalle, onCerrar, onElegir }: {
  detalle: string; onCerrar: () => void; onElegir: (t: { id: string; nombre: string }) => Promise<void>;
}) {
  const [turnos, setTurnos] = useState<TurnoParaAnotar[] | null>(null);
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);
  useEffect(() => { rpc<TurnoParaAnotar[]>("admin_turnos_para_anotar").then(setTurnos).catch((e) => { setTurnos([]); setError((e as Error).message); }); }, []);

  async function elegir(t: TurnoParaAnotar) {
    setEnviando(true); setError("");
    try { await onElegir(t); } catch (e) { setError((e as Error).message); setEnviando(false); }
  }

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" role="dialog" aria-modal="true" aria-labelledby="et-titulo" onClick={(e) => e.stopPropagation()}>
        <div className="hoja-cabeza">
          <div>
            <h2 id="et-titulo" style={{ fontSize: 22 }}>¿En qué turno?</h2>
            <div className="ayuda" style={{ marginTop: 4 }}>{detalle}</div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        {error ? <p className="error">{error}</p> : null}
        {!turnos ? <div className="esqueleto" style={{ height: 160 }} /> : null}
        {turnos && !turnos.length && !error ? <div className="vacio">Hoy no hay turnos confirmados con la cuenta abierta.</div> : null}
        <div style={{ display: "grid", gap: 8 }}>
          {turnos?.map((t) => (
            <button key={t.id} type="button" className={`opcion-turno ${t.en_juego ? "en-juego" : ""}`} disabled={enviando} onClick={() => elegir(t)}>
              <span>
                <b>{horaDeInstante(t.inicio)} a {horaDeInstante(t.fin)}</b> · {t.nombre}
                {t.consumos ? <small>Ya tiene {pesos(t.consumos)} sin cobrar</small> : null}
              </span>
              {t.en_juego ? <span className="insignia ok">En juego</span> : null}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
