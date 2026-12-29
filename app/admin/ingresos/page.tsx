"use client";

import { useEffect, useState } from "react";
import { rpc, waCliente } from "@/lib/admin";
import { celularLindo, fechaCortaDeInstante, horaDeInstante, pesos } from "@/lib/formato";
import { avisarError } from "@/components/Dialogos";
import { descargarCSV } from "@/lib/csv";

type Resumen = {
  cobrado: number; cobrado_web: number; cobrado_fijos: number; por_cobrar: number; consumos_sin_cobrar: number;
  turnos_jugados: number; turnos_reservados: number; turnos_fijos: number; cancelados: number; vencidos: number;
  turnos_totales: number; bloqueados: number; gratis: number;
  ausentes: number; senas_retenidas: number; devoluciones: number;
  por_metodo: Record<string, number>; por_socio: { socio: string; total: number }[];
  deudas: { id: string; inicio: string; nombre: string; celular: string; falta: number; consumos: number; motivo: string }[];
};

type ResumenVentas = {
  total: number; cantidad: number; por_metodo: Record<string, number>;
  por_socio: { socio: string; total: number }[]; por_rubro: { rubro: string; subrubro: string | null; total: number }[];
  top: { nombre: string; cantidad: number; total: number }[]; stock_bajo: { nombre: string; stock: number }[];
  costo: number; ganancia: number; vendido_sin_costo: number; valor_stock: number;
};

// Ventas por rubro (en el orden de los rubros), cada uno con su total y el detalle por subrubro.
function agruparPorRubro(filas: ResumenVentas["por_rubro"]) {
  const g: { rubro: string; total: number; subs: { nombre: string; total: number }[] }[] = [];
  filas.forEach((f) => {
    let r = g.find((x) => x.rubro === f.rubro);
    if (!r) g.push((r = { rubro: f.rubro, total: 0, subs: [] }));
    r.total += f.total;
    r.subs.push({ nombre: f.subrubro ?? "Sin subrubro", total: f.total });
  });
  return g;
}

const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

export default function Ingresos() {
  const [mes, setMes] = useState<{ anio: number; mes: number } | null>(null);
  const [r, setR] = useState<Resumen | null>(null);
  const [v, setV] = useState<ResumenVentas | null>(null);

  useEffect(() => {
    rpc<{ hoy: string }>("info_publica").then((i) => setMes({ anio: Number(i.hoy.slice(0, 4)), mes: Number(i.hoy.slice(5, 7)) }));
  }, []);
  useEffect(() => {
    if (!mes) return;
    setR(null);
    rpc<Resumen>("admin_resumen_mes", { p_anio: mes.anio, p_mes: mes.mes }).then(setR).catch(avisarError);
    setV(null);
    rpc<ResumenVentas>("admin_resumen_ventas", { p_anio: mes.anio, p_mes: mes.mes }).then(setV).catch(() => setV(null));
  }, [mes]);

  const mover = (n: number) => mes && setMes(() => {
    const m = mes.mes - 1 + n;
    return { anio: mes.anio + Math.floor(m / 12), mes: ((m % 12) + 12) % 12 + 1 };
  });

  const ocupacion = r && r.turnos_totales ? Math.round((r.turnos_reservados / r.turnos_totales) * 100) : 0;

  return (
    <>
      <div className="cabecera-admin"><h1>Ingresos</h1></div>
      <div className="navegar-fecha">
        <button className="btn-icono" aria-label="Mes anterior" onClick={() => mover(-1)}>‹</button>
        <div className="actual">{mes ? `${MESES[mes.mes - 1]} ${mes.anio}` : ""}</div>
        <button className="btn-icono" aria-label="Mes siguiente" onClick={() => mover(1)}>›</button>
      </div>

      {!r ? <div className="esqueleto" style={{ height: 300 }} /> : (
        <>
          <div className="tarjetas-num">
            <div className="num grande">
              <small>Total del mes (turnos + ventas)</small><b>{pesos(r.cobrado + (v?.total ?? 0))}</b>
              <small>Turnos {pesos(r.cobrado)} · Ventas {pesos(v?.total ?? 0)}</small>
            </div>
            <div className="num"><small>Reservas web y a mano</small><b>{pesos(r.cobrado_web)}</b></div>
            <div className="num"><small>Turnos fijos</small><b>{pesos(r.cobrado_fijos)}</b></div>
            <div className="num"><small>Falta cobrar (turnos ya jugados)</small><b style={{ color: r.por_cobrar ? "var(--peligro)" : undefined }}>{pesos(r.por_cobrar)}</b></div>
            <div className="num"><small>Consumos sin cobrar (cuentas de turnos)</small><b style={{ color: r.consumos_sin_cobrar ? "var(--peligro)" : undefined }}>{pesos(r.consumos_sin_cobrar)}</b></div>
            <div className="num"><small>Ocupación</small><b>{ocupacion}%</b><small>{r.turnos_reservados} de {r.turnos_totales} turnos</small></div>
            <div className="num"><small>Turnos jugados</small><b>{r.turnos_jugados}</b><small>Fijos agendados en el mes: {r.turnos_fijos}</small></div>
            <div className="num"><small>Cancelados / vencidos</small><b>{r.cancelados} / {r.vencidos}</b></div>
            <div className="num"><small>Bloqueados</small><b>{r.bloqueados}</b></div>
            <div className="num"><small>Turnos gratis</small><b>{r.gratis}</b></div>
            <div className="num"><small>No vinieron</small><b>{r.ausentes}</b></div>
            <div className="num"><small>Señas retenidas (no vino / canceló)</small><b>{pesos(r.senas_retenidas)}</b></div>
            <div className="num"><small>Devoluciones</small><b style={{ color: r.devoluciones ? "var(--peligro)" : undefined }}>{pesos(-r.devoluciones)}</b></div>
          </div>

          <section className="seccion" style={{ marginTop: 24 }}>
            <h2>Turnos: cómo se cobró</h2>
            <div className="tarjetas-num">
              <div className="num"><small>Transferencia</small><b>{pesos(r.por_metodo.transferencia ?? 0)}</b></div>
              <div className="num"><small>Efectivo</small><b>{pesos(r.por_metodo.efectivo ?? 0)}</b></div>
              {r.por_metodo.otro ? <div className="num"><small>Sin método (cobros viejos)</small><b>{pesos(r.por_metodo.otro)}</b></div> : null}
              {r.por_metodo.cuenta_socio ? <div className="num"><small>A cuenta de socios</small><b>{pesos(r.por_metodo.cuenta_socio)}</b></div> : null}
            </div>
            {r.por_socio.length ? (
              <div className="caja" style={{ marginTop: 10 }}>
                <b>Efectivo cobrado por cada uno</b>
                {r.por_socio.map((s) => (
                  <div key={s.socio} className="fila"><span>{s.socio ? s.socio.split("@")[0] : "Sin dato"}</span><b>{pesos(s.total)}</b></div>
                ))}
                <p className="ayuda" style={{ marginBottom: 0 }}>Las transferencias van todas a la cuenta del club ({pesos(r.por_metodo.transferencia ?? 0)}); acá sólo el efectivo que cobró cada uno.</p>
              </div>
            ) : null}
          </section>

          {v ? (
            <section className="seccion" style={{ marginTop: 24 }}>
              <h2>Ventas (buffet y tienda)</h2>
              <div className="tarjetas-num">
                <div className="num"><small>Vendido ({v.cantidad} ventas)</small><b>{pesos(v.total)}</b></div>
                <div className="num"><small>Efectivo</small><b>{pesos(v.por_metodo.efectivo ?? 0)}</b></div>
                <div className="num"><small>Transferencia</small><b>{pesos(v.por_metodo.transferencia ?? 0)}</b></div>
                {v.por_metodo.cuenta_socio ? <div className="num"><small>A cuenta de socios (consumos al costo)</small><b>{pesos(v.por_metodo.cuenta_socio)}</b></div> : null}
                <div className="num"><small>Ganancia (ventas − costo)</small><b>{pesos(v.ganancia)}</b>
                  <small>{v.costo ? `costo ${pesos(v.costo)}` : ""}{v.vendido_sin_costo ? ` · ${pesos(v.vendido_sin_costo)} vendidos sin costo cargado` : ""}</small></div>
                <div className="num"><small>Mercadería en stock (a costo)</small><b>{pesos(v.valor_stock)}</b></div>
              </div>
              {v.por_rubro.length ? (
                <div className="caja" style={{ marginTop: 10 }}>
                  <div className="fila" style={{ alignItems: "center" }}>
                    <b>Por rubro</b>
                    <button className="link" style={{ fontSize: 13 }} onClick={() => descargarCSV(
                      `ventas_por_rubro_${mes!.anio}_${String(mes!.mes).padStart(2, "0")}`, v.por_rubro,
                      [{ clave: "rubro", titulo: "Rubro" }, { clave: (x) => x.subrubro ?? "", titulo: "Subrubro" }, { clave: "total", titulo: "Vendido" }])}>
                      CSV
                    </button>
                  </div>
                  {agruparPorRubro(v.por_rubro).map((r) => (
                    <div key={r.rubro}>
                      <div className="fila"><span>{r.rubro}</span><b>{pesos(r.total)}</b></div>
                      {r.subs.length > 1 || r.subs[0]?.nombre !== "Sin subrubro" ? r.subs.map((x) => (
                        <div key={x.nombre} className="fila mini" style={{ paddingLeft: 14 }}><span>{x.nombre}</span><span>{pesos(x.total)}</span></div>
                      )) : null}
                    </div>
                  ))}
                </div>
              ) : null}
              {v.top.length ? (
                <div className="caja" style={{ marginTop: 10 }}>
                  <b>Lo más vendido</b>
                  {v.top.map((t) => <div key={t.nombre} className="fila"><span>{t.nombre} × {t.cantidad}</span><b>{pesos(t.total)}</b></div>)}
                </div>
              ) : null}
              {v.por_socio.length ? (
                <div className="caja" style={{ marginTop: 10 }}>
                  <b>Efectivo del buffet por persona</b>
                  {v.por_socio.map((x) => <div key={x.socio} className="fila"><span>{x.socio.split("@")[0]}</span><b>{pesos(x.total)}</b></div>)}
                </div>
              ) : null}
              {v.stock_bajo.length ? (
                <div className="aviso">Para reponer: {v.stock_bajo.map((x) => `${x.nombre} (${x.stock})`).join(", ")}</div>
              ) : null}
            </section>
          ) : null}

          <section className="seccion" style={{ marginTop: 24 }}>
            <h2>Quién debe: turnos jugados y consumos</h2>
            {!r.deudas.length ? <div className="vacio" style={{ padding: 16 }}>Nadie debe nada este mes. 🙌</div> : (
              <div style={{ display: "grid", gap: 8 }}>
                {r.deudas.map((d) => {
                  const wa = waCliente(d.celular);
                  return (
                    <div key={d.id} className="caja fila" style={{ padding: 12, alignItems: "center" }}>
                      <span>
                        <b style={{ color: "var(--blanco)" }}>{d.nombre}</b>
                        <span className="mini" style={{ display: "block" }}>
                          {fechaCortaDeInstante(d.inicio)} {horaDeInstante(d.inicio)}
                          {d.celular ? <> · {wa ? <a href={wa} target="_blank" rel="noopener">{celularLindo(d.celular)}</a> : celularLindo(d.celular)}</> : null}
                        </span>
                        {d.consumos ? <span className="mini" style={{ display: "block" }}>Incluye {pesos(d.consumos)} de consumos</span> : null}
                        {d.motivo ? <span className="mini" style={{ display: "block" }}>Cerrada con deuda: {d.motivo}</span> : null}
                      </span>
                      <b style={{ color: "var(--peligro)" }}>{pesos(d.falta)}</b>
                    </div>
                  );
                })}
              </div>
            )}
            <p className="ayuda">Para cobrar, andá a la Agenda de ese día y tocá el saldo del turno.</p>
          </section>
        </>
      )}
    </>
  );
}
