"use client";

// Cuenta de un turno: saldo, consumos sin cobrar, cobros hechos y un solo botón principal (cobrar o cerrar la cancha).
// El saldo y qué se puede hacer lo decide la base (admin_cuenta): acá sólo se muestra.

import { useCallback, useEffect, useState } from "react";
import { avisarError, confirmar } from "@/components/Dialogos";
import { EstadoCobro, HojaCorregir, type ACorregir } from "@/components/admin/CorregirCobro";
import HojaConsumo from "@/components/admin/HojaConsumo";
import { useSocio } from "@/components/admin/Panel";
import { rpc, type Correccion } from "@/lib/admin";
import { agruparConsumos, repartir, type Consumo } from "@/lib/cuenta";
import { fechaCortaDeInstante, horaDeInstante, pesos } from "@/lib/formato";

type Cobro = {
  tipo: "turno" | "venta"; id: string; turno: number; consumos: number; detalle: string | null; metodo: string;
  cobrado_por: string; creado_at: string; nota: string; por_confirmar: boolean;
} & Correccion;

type Cuenta = {
  id: string; nombre: string; inicio: string; fin: string; reserva_estado: string; precio: number;
  empezo: boolean; termino: boolean; estado: "abierta" | "cerrada";
  cerrada_por: string | null; cerrada_at: string | null; deuda: number; nota: string;
  saldo: number; saldo_turno: number; saldo_consumos: number; total_consumos: number;
  efectivo: number; transferencia: number; otros: number; sin_confirmar: number;
  items: Consumo[]; cobros: Cobro[];
};

const METODOS: Record<string, string> = { efectivo: "Efectivo", transferencia: "Transferencia", otro: "Otro", sena_fijo: "Seña del fijo" };

export default function HojaCuenta({ reservaId, onCerrar }: { reservaId: string; onCerrar: () => void }) {
  const { esSocio } = useSocio();
  const [c, setC] = useState<Cuenta | null>(null);
  const [error, setError] = useState("");
  const [cobrando, setCobrando] = useState(false);
  const [consumo, setConsumo] = useState(false);
  const [corrigiendo, setCorrigiendo] = useState<ACorregir | null>(null);
  const [conDeuda, setConDeuda] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [enviando, setEnviando] = useState(false);

  const cargar = useCallback(async () => {
    try { setC(await rpc<Cuenta>("admin_cuenta", { p_reserva: reservaId })); } catch (e) { setError((e as Error).message); }
  }, [reservaId]);
  useEffect(() => { cargar(); }, [cargar]);

  async function hacer(fn: () => Promise<unknown>) {
    setEnviando(true); setError("");
    try { await fn(); } catch (e) { setError((e as Error).message); }
    await cargar();
    setEnviando(false);
  }

  const cerrar = () => hacer(async () => {
    await rpc("admin_cerrar_cuenta", { p_reserva: reservaId, p_con_deuda: conDeuda, p_nota: conDeuda ? motivo : "" });
    setConDeuda(false); setMotivo("");
  });

  if (cobrando && c) {
    return <HojaCobrarCuenta c={c} onVolver={() => setCobrando(false)} onRecargar={cargar}
      onListo={async () => { await cargar(); setCobrando(false); }} />;
  }

  const cerrada = c?.estado === "cerrada";
  const activa = c?.reserva_estado === "confirmada";
  return (
    <>
      <div className="fondo-modal" onClick={onCerrar}>
        <div className="hoja hoja-con-pie" role="dialog" aria-modal="true" aria-labelledby="cta-titulo" onClick={(e) => e.stopPropagation()}>
          <div className="hoja-cabeza">
            <div>
              <h2 id="cta-titulo" style={{ fontSize: 22 }}>Cuenta{c ? ` de ${c.nombre}` : ""}</h2>
              {c ? <div className="ayuda" style={{ marginTop: 4 }}>{fechaCortaDeInstante(c.inicio)} · {horaDeInstante(c.inicio)} a {horaDeInstante(c.fin)}</div> : null}
            </div>
            <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
          </div>
          {!c ? (error ? <p className="error">{error}</p> : <div className="esqueleto" style={{ height: 300 }} />) : (
            <>
              <div className={`saldo-cuenta ${c.saldo ? "debe" : ""}`}>
                <small>{cerrada ? (c.deuda ? "Cerrada con deuda" : "Cancha cerrada") : "Saldo"}</small>
                <b>{c.saldo ? pesos(c.saldo) : cerrada ? "✓ Todo pago" : pesos(0)}</b>
                {c.saldo ? <small>Turno {pesos(c.saldo_turno)} · Consumos {pesos(c.saldo_consumos)}</small> : null}
                {cerrada && c.cerrada_at ? (
                  <small>Cerró {(c.cerrada_por ?? "").split("@")[0]} · {fechaCortaDeInstante(c.cerrada_at)} {horaDeInstante(c.cerrada_at)}{c.nota ? ` · ${c.nota}` : ""}</small>
                ) : null}
              </div>

              <section className="bloque-cuenta">
                <div className="bloque-cuenta-titulo">
                  <h3>Consumos sin cobrar</h3>
                  {activa && !cerrada ? <button className="btn btn-chico btn-secundario" onClick={() => setConsumo(true)}>+ Consumo</button> : null}
                </div>
                {!c.items.length ? <p className="mini" style={{ margin: "4px 0" }}>No hay.</p> : agruparConsumos(c.items).map((g) => (
                  <div key={g.clave} className="renglon-cuenta">
                    <span><b>{g.cantidad} × {g.nombre}</b><small>{pesos(g.precio_unit)} c/u</small></span>
                    <b>{pesos(g.cantidad * g.precio_unit)}</b>
                    {!cerrada ? (
                      <button type="button" className="btn-quitar" disabled={enviando} aria-label={`Quitar 1 ${g.nombre}`}
                        onClick={() => hacer(() => rpc("admin_quitar_consumo", { p_item: g.items[g.items.length - 1].id, p_cantidad: 1 }))}>Quitar 1</button>
                    ) : null}
                  </div>
                ))}
              </section>

              <section className="bloque-cuenta">
                <div className="bloque-cuenta-titulo"><h3>Cobros hechos</h3></div>
                {!c.cobros.length ? <p className="mini" style={{ margin: "4px 0" }}>Todavía no se cobró nada.</p> : c.cobros.map((p) => (
                  <div key={p.id} className="renglon-cuenta">
                    <span>
                      <b>{pesos(p.turno + p.consumos)}</b> · {METODOS[p.metodo] ?? p.metodo}
                      <small>{[p.turno ? `${p.turno < 0 ? "Devolución" : "Turno"} ${pesos(Math.abs(p.turno))}` : "", p.detalle ? `${p.detalle} (${pesos(p.consumos)})` : ""].filter(Boolean).join(" + ")}</small>
                      <small>{p.cobrado_por.split("@")[0]} · {fechaCortaDeInstante(p.creado_at)} {horaDeInstante(p.creado_at)}{p.nota ? ` · ${p.nota}` : ""}</small>
                      {p.por_confirmar ? <span className="insignia pendiente" style={{ marginTop: 4 }}>Transferencia sin confirmar</span> : null}
                      <EstadoCobro c={p} />
                    </span>
                    {p.puede_corregir ? (
                      <button type="button" className="btn-quitar" onClick={() => setCorrigiendo({
                        tipo: p.tipo, id: p.id, monto: p.tipo === "turno" ? p.turno : p.consumos, metodo: p.metodo, nota: p.nota, creado_at: p.creado_at,
                        detalle: c.nombre, junto_con: p.tipo === "turno" && p.consumos ? p.consumos : null,
                      })}>Corregir</button>
                    ) : null}
                  </div>
                ))}
              </section>

              <section className="bloque-cuenta">
                <div className="bloque-cuenta-titulo"><h3>Resumen</h3></div>
                <div className="fila"><span>Turno</span><b>{pesos(c.precio)}</b></div>
                <div className="fila"><span>Consumos</span><b>{pesos(c.total_consumos)}</b></div>
                <div className="fila"><span>Cobrado en efectivo</span><b>{pesos(c.efectivo)}</b></div>
                <div className="fila"><span>Cobrado por transferencia</span><b>{pesos(c.transferencia)}</b></div>
                {c.otros ? <div className="fila"><span>Otros medios</span><b>{pesos(c.otros)}</b></div> : null}
              </section>

              {c.sin_confirmar ? (
                <div className="aviso">Hay {pesos(c.sin_confirmar)} en transferencias que un socio todavía no confirmó. Igual se puede cerrar: si no llegan, la cuenta se reabre.</div>
              ) : null}

              {conDeuda ? (
                <div className="campo" style={{ marginTop: 12 }}>
                  <label htmlFor="cta-motivo">¿Por qué se cierra debiendo {pesos(c.saldo)}?</label>
                  <input id="cta-motivo" value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej. paga el viernes" autoFocus />
                </div>
              ) : null}

              <div className="pie-hoja">
                {error ? <p className="error" style={{ marginTop: 0 }}>{error}</p> : null}
                {conDeuda ? (
                  <div className="dos-botones">
                    <button className="btn btn-secundario" onClick={() => setConDeuda(false)}>Volver</button>
                    <button className="btn btn-peligro" disabled={enviando || !motivo.trim()} onClick={cerrar}>Cerrar con deuda</button>
                  </div>
                ) : c.saldo > 0 ? (
                  <button className="btn btn-bloque" onClick={() => { setError(""); setCobrando(true); }}>{c.termino && !cerrada ? "Falta cobrar" : "Cobrar"} {pesos(c.saldo)}</button>
                ) : !cerrada && activa && c.empezo ? (
                  <button className="btn btn-bloque" disabled={enviando} onClick={cerrar}>{enviando ? "Un momento…" : "Cerrar cancha"}</button>
                ) : !cerrada && activa ? <p className="ayuda" style={{ textAlign: "center", margin: 0 }}>Sin saldo. La cancha se cierra cuando el turno empieza.</p> : null}
                {esSocio && !conDeuda && c.saldo > 0 && !cerrada && c.empezo ? (
                  <button className="link link-pie" onClick={() => setConDeuda(true)}>Cerrar con deuda</button>
                ) : null}
                {esSocio && cerrada ? (
                  <button className="link link-pie" disabled={enviando} onClick={async () => {
                    if (await confirmar({ titulo: "¿Reabrir la cuenta?", texto: "Se van a poder anotar consumos otra vez.", si: "Reabrir", no: "Dejarla cerrada" }))
                      hacer(() => rpc("admin_reabrir_cuenta", { p_reserva: reservaId }));
                  }}>Reabrir la cuenta</button>
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>
      {consumo && c ? <HojaConsumo turno={c} onCerrar={() => setConsumo(false)} onListo={() => { setConsumo(false); cargar(); }} /> : null}
      {corrigiendo ? <HojaCorregir c={corrigiendo} onCerrar={() => setCorrigiendo(null)} onListo={() => { setCorrigiendo(null); cargar(); }} /> : null}
    </>
  );
}

function HojaCobrarCuenta({ c, onVolver, onListo, onRecargar }: { c: Cuenta; onVolver: () => void; onListo: () => Promise<void>; onRecargar: () => Promise<void> }) {
  const [parte, setParte] = useState(false);
  const [elegidos, setElegidos] = useState<Record<string, number>>({});
  const [turno, setTurno] = useState("");
  const [metodo, setMetodo] = useState("");
  const [nota, setNota] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  const grupos = agruparConsumos(c.items);
  const cant = (clave: string, max: number) => (parte ? Math.min(elegidos[clave] ?? 0, max) : max);
  const montoTurno = parte ? Number(turno.replace(/\D/g, "")) || 0 : c.saldo_turno;
  const total = montoTurno + grupos.reduce((a, g) => a + cant(g.clave, g.cantidad) * g.precio_unit, 0);

  async function cobrar(e: React.FormEvent) {
    e.preventDefault();
    setEnviando(true); setError("");
    try {
      await rpc("admin_cobrar_cuenta", {
        p_reserva: c.id, p_metodo: metodo, p_turno: montoTurno,
        p_items: grupos.flatMap((g) => repartir(g, cant(g.clave, g.cantidad))), p_saldo: c.saldo, p_nota: nota,
      });
      window.dispatchEvent(new Event("caja-cambio"));
      await onListo();
    } catch (err) {
      setError((err as Error).message); // ej. otro cobró a la vez: se muestra la cuenta como quedó
      await onRecargar().catch(avisarError);
      setEnviando(false);
    }
  }

  return (
    <div className="fondo-modal" onClick={onVolver}>
      <form className="hoja hoja-con-pie" role="dialog" aria-modal="true" aria-labelledby="cob-titulo" onClick={(e) => e.stopPropagation()} onSubmit={cobrar}>
        <div className="hoja-cabeza">
          <div>
            <h2 id="cob-titulo" style={{ fontSize: 22 }}>Cobrar a {c.nombre}</h2>
            <div className="ayuda" style={{ marginTop: 4 }}>Saldo {pesos(c.saldo)}</div>
          </div>
          <button type="button" className="cerrar" onClick={onVolver} aria-label="Volver a la cuenta">×</button>
        </div>
        <div className="segmentado segmentado-ancho" role="group" aria-label="Cuánto se cobra">
          <button type="button" aria-pressed={!parte} onClick={() => setParte(false)}>Todo {pesos(c.saldo)}</button>
          <button type="button" aria-pressed={parte} onClick={() => setParte(true)}>Una parte</button>
        </div>

        {parte ? (
          <>
            {c.saldo_turno > 0 ? (
              <div className="campo" style={{ marginTop: 16 }}>
                <label htmlFor="cob-turno">Del turno (faltan {pesos(c.saldo_turno)})</label>
                <div style={{ display: "flex", gap: 8 }}>
                  <input id="cob-turno" inputMode="numeric" value={turno} onChange={(e) => setTurno(e.target.value)} placeholder="0" style={{ flex: 1, minWidth: 0 }} />
                  <button type="button" className="btn btn-chico btn-secundario" onClick={() => setTurno(String(c.saldo_turno))}>Todo el turno</button>
                </div>
              </div>
            ) : null}
            {grupos.map((g) => {
              const n = cant(g.clave, g.cantidad);
              const poner = (x: number) => setElegidos((e) => ({ ...e, [g.clave]: Math.max(0, Math.min(g.cantidad, x)) }));
              return (
                <div key={g.clave} className="renglon-cuenta">
                  <span><b>{g.nombre}</b><small>{pesos(g.precio_unit)} c/u · hay {g.cantidad}</small></span>
                  <span className="cantidad-control">
                    <button type="button" disabled={!n} onClick={() => poner(n - 1)} aria-label={`Una menos: ${g.nombre}`}>−</button>
                    <b aria-live="polite">{n}</b>
                    <button type="button" disabled={n >= g.cantidad} onClick={() => poner(n + 1)} aria-label={`Una más: ${g.nombre}`}>+</button>
                  </span>
                </div>
              );
            })}
          </>
        ) : (
          <div style={{ marginTop: 12 }}>
            {c.saldo_turno ? <div className="fila"><span>Turno</span><b>{pesos(c.saldo_turno)}</b></div> : null}
            {grupos.map((g) => <div key={g.clave} className="fila"><span>{g.cantidad} × {g.nombre}</span><b>{pesos(g.cantidad * g.precio_unit)}</b></div>)}
          </div>
        )}

        <div className="campo" style={{ marginTop: 16 }}>
          <label>Cómo pagó</label>
          <div className="segmentado segmentado-ancho" role="group" aria-label="Método de pago">
            <button type="button" aria-pressed={metodo === "efectivo"} onClick={() => setMetodo("efectivo")}>Efectivo</button>
            <button type="button" aria-pressed={metodo === "transferencia"} onClick={() => setMetodo("transferencia")}>Transferencia</button>
          </div>
        </div>
        <div className="campo">
          <label htmlFor="cob-nota">Nota (opcional)</label>
          <input id="cob-nota" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Ej. lo de Juan" />
        </div>
        <div className="pie-hoja">
          {error ? <p className="error" style={{ marginTop: 0 }}>{error}</p> : null}
          <button className="btn btn-bloque" disabled={enviando || !metodo || total <= 0}>
            {enviando ? "Cobrando…" : total <= 0 ? "Elegí qué se cobra" : !metodo ? "Elegí cómo pagó" : `Cobrar ${pesos(total)} en ${metodo}`}
          </button>
        </div>
      </form>
    </div>
  );
}
