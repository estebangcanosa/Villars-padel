"use client";

import { useCallback, useEffect, useState } from "react";
import { rpc } from "@/lib/admin";
import { fechaCortaDeInstante, horaDeInstante, pesos } from "@/lib/formato";
import { avisarError } from "@/components/Dialogos";
import { descargarCSV } from "@/lib/csv";
import { textoMetodo } from "@/lib/alCosto";

// Consumos de socios al costo (Cupones → Consumos de socios). Sólo socios: la base lo controla.
type Item = { nombre: string; cantidad: number; precio_unit: number; pagado: number; descuento: number };
type Consumo = {
  id: string; venta_id: string; creado_at: string; socio: string; nombre: string; codigo: string; cupon: string; metodo: string;
  precio_venta: number; pagado: number; descuento: number; anulado: boolean; anulado_por: string | null; items: Item[] | null;
};
type Total = { socio: string; nombre: string; consumos: number; unidades: number; precio_venta: number; pagado: number; descuento: number; transferencia: number; a_cuenta: number };
type Datos = { socios: { email: string; nombre: string }[]; consumos: Consumo[]; totales: Total[] };

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const hoyAR = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });

export default function ConsumosSocios() {
  const [mes, setMes] = useState(() => hoyAR().slice(0, 7)); // "AAAA-MM"
  const [socio, setSocio] = useState("");
  const [d, setD] = useState<Datos | null>(null);
  const [anio, m] = mes.split("-").map(Number);

  const cargar = useCallback(() => {
    setD(null);
    rpc<Datos>("admin_consumos_socios", { p_anio: anio, p_mes: m, p_socio: socio || null }).then(setD).catch(avisarError);
  }, [anio, m, socio]);
  useEffect(() => { cargar(); }, [cargar]);

  const mover = (n: number) => {
    const f = new Date(Date.UTC(anio, m - 1 + n, 1));
    setMes(f.toISOString().slice(0, 7));
  };
  const sumaTot = (d?.totales ?? []).reduce((a, t) => ({ pagado: a.pagado + t.pagado, descuento: a.descuento + t.descuento, venta: a.venta + t.precio_venta, a_cuenta: a.a_cuenta + t.a_cuenta }),
    { pagado: 0, descuento: 0, venta: 0, a_cuenta: 0 });

  function csv() {
    if (!d) return;
    // Una fila por producto de cada consumo (los anulados, marcados).
    const filas = d.consumos.flatMap((c) => (c.items ?? []).map((i) => ({ c, i })));
    descargarCSV(`consumos_socios_${mes}${socio ? "_" + socio.split("@")[0] : ""}`, filas, [
      { clave: ({ c }) => `${fechaCortaDeInstante(c.creado_at)} ${horaDeInstante(c.creado_at)}`, titulo: "Fecha" },
      { clave: ({ c }) => c.nombre, titulo: "Socio" },
      { clave: ({ c }) => c.socio, titulo: "Email" },
      { clave: ({ c }) => c.cupon, titulo: "Cupón" },
      { clave: ({ i }) => i.nombre, titulo: "Producto" },
      { clave: ({ i }) => i.cantidad, titulo: "Cantidad" },
      { clave: ({ i }) => i.precio_unit, titulo: "Precio de venta unitario" },
      { clave: ({ i }) => i.cantidad * i.precio_unit, titulo: "Precio de venta" },
      { clave: ({ i }) => i.pagado, titulo: "Costo pagado" },
      { clave: ({ i }) => i.descuento, titulo: "Descuento" },
      { clave: ({ c }) => textoMetodo(c.metodo), titulo: "Medio" },
      { clave: ({ c }) => (c.anulado ? "Anulado" : ""), titulo: "Estado" },
    ]);
  }

  return (
    <>
      <div className="navegar-fecha">
        <button className="btn-icono" aria-label="Mes anterior" onClick={() => mover(-1)}>‹</button>
        <div className="actual" style={{ textTransform: "capitalize" }}>{MESES[m - 1]} {anio}</div>
        <button className="btn-icono" aria-label="Mes siguiente" onClick={() => mover(1)}>›</button>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
        <select className="input-simple" aria-label="Socio" value={socio} onChange={(e) => setSocio(e.target.value)} style={{ width: "auto" }}>
          <option value="">Todos los socios</option>
          {d?.socios.map((s) => <option key={s.email} value={s.email}>{s.nombre}</option>)}
        </select>
        <button className="btn btn-chico btn-secundario" disabled={!d?.consumos.length} onClick={csv}>Descargar CSV</button>
      </div>

      {!d ? <div className="esqueleto" style={{ height: 160 }} /> : (
        <>
          <div className="tarjetas-num" style={{ marginBottom: 12 }}>
            <div className="num"><small>A precio de venta</small><b>{pesos(sumaTot.venta)}</b></div>
            <div className="num"><small>Pagado al costo</small><b>{pesos(sumaTot.pagado)}</b></div>
            <div className="num"><small>Descuento obtenido</small><b>{pesos(sumaTot.descuento)}</b></div>
            <div className="num"><small>Cargado a cuentas de socios</small><b>{pesos(sumaTot.a_cuenta)}</b></div>
          </div>

          {d.totales.length ? (
            <div className="caja" style={{ marginBottom: 14 }}>
              <h2 style={{ fontSize: 16, marginBottom: 6 }}>Por socio</h2>
              {d.totales.map((t) => (
                <div key={t.socio} className="fila">
                  <span>{t.nombre}<span className="mini" style={{ display: "block" }}>{t.consumos} {t.consumos === 1 ? "consumo" : "consumos"} · {t.unidades} u. · a precio de venta {pesos(t.precio_venta)}
                    {" · "}transferencia {pesos(t.transferencia)}{t.a_cuenta ? <> · <b style={{ color: "var(--alerta)" }}>a su cuenta {pesos(t.a_cuenta)}</b></> : null}</span></span>
                  <span style={{ textAlign: "right" }}><b>{pesos(t.pagado)}</b><span className="mini" style={{ display: "block", color: "var(--lima)" }}>ahorro {pesos(t.descuento)}</span></span>
                </div>
              ))}
            </div>
          ) : null}

          {!d.consumos.length ? <div className="vacio">No hubo consumos de socios {socio ? "de ese socio " : ""}en este mes.</div> : null}
          <div style={{ display: "grid", gap: 8 }}>
            {d.consumos.map((c) => (
              <div key={c.id} className="caja" style={{ opacity: c.anulado ? 0.55 : 1 }}>
                <div className="fila">
                  <span>{fechaCortaDeInstante(c.creado_at)} {horaDeInstante(c.creado_at)} · <b style={{ color: "var(--blanco)" }}>{c.nombre}</b>
                    <span className="mini" style={{ display: "block" }}>{c.cupon} · {textoMetodo(c.metodo)}</span>
                  </span>
                  <b style={{ textDecoration: c.anulado ? "line-through" : undefined }}>{pesos(c.pagado)}</b>
                </div>
                <table className="tabla-consumo">
                  <thead><tr><th>Producto</th><th>Cant.</th><th>Precio venta</th><th>Pagó</th><th>Descuento</th></tr></thead>
                  <tbody>
                    {(c.items ?? []).map((i, k) => (
                      <tr key={k}><td>{i.nombre}</td><td>{i.cantidad}</td><td>{pesos(i.cantidad * i.precio_unit)}</td><td>{pesos(i.pagado)}</td><td>{pesos(i.descuento)}</td></tr>
                    ))}
                  </tbody>
                </table>
                <div className="mini" style={{ marginTop: 4 }}>
                  A precio de venta {pesos(c.precio_venta)} · descuento {pesos(c.descuento)}
                  {c.anulado ? <span style={{ color: "var(--peligro)" }}> · Anulado{c.anulado_por ? ` por ${c.anulado_por.split("@")[0]}` : ""} (no suma)</span> : null}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}
