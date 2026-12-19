"use client";

import { useCallback, useEffect, useState } from "react";
import { rpc } from "@/lib/admin";
import { useSocio } from "@/components/admin/Panel";
import { diaCorto, pesos } from "@/lib/formato";
import { avisar, avisarError, confirmar } from "@/components/Dialogos";
import { descargarCSV } from "@/lib/csv";

// Comisiones de la empleada: una comisión fija por cada turno efectivo (cliente, fijo o partido confirmado y
// terminado; los ausentes según la configuración), liquidada por semana de lunes a domingo (hora Argentina).
// Los socios cierran, pagan y anulan; los empleados ven todo en modo lectura.

type Estado = "abierta" | "cerrada" | "pagada";
type TurnoComision = { id: string; fecha: string; hora: string; hora_fin: string; horas: number; tipo: string; estado: string; nombre: string };
type Semana = {
  semana: string; hasta: string; terminada: boolean; cantidad: number; horas: number; comision_turno: number;
  cuenta_ausentes: boolean; total: number; detalle: TurnoComision[]; estado: Estado;
  cerrada_por?: string; cerrada_at?: string; pagada_por?: string | null; pagada_at?: string | null; medio_pago?: string | null;
};
type FilaSemana = { semana: string; hasta: string; cantidad: number; horas: number; total: number; estado: Estado; liquidada: boolean };

const TZ = "America/Argentina/Buenos_Aires";
const hoyAR = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const lunesDe = (f: string) => {
  const d = new Date(f + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};
const ddmm = (f: string) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;
const rangoSemana = (s: { semana: string; hasta: string }) => `Lun ${ddmm(s.semana)} al dom ${ddmm(s.hasta)}`;
const horas = (n: number) => {
  const h = Math.floor(Number(n));
  const m = Math.round((Number(n) - h) * 60);
  return m ? `${h} h ${m} min` : `${h} h`;
};
const TIPOS: Record<string, string> = { cliente: "Cliente", fijo: "Fijo", partido: "Partido" };
const ESTADOS: Record<Estado, { texto: string; clase: string }> = {
  abierta: { texto: "Abierta", clase: "pendiente" },
  cerrada: { texto: "Cerrada", clase: "cliente" },
  pagada: { texto: "Pagada", clase: "ok" },
};
const MEDIOS: Record<string, string> = { cuenta: "cuenta del club", caja: "efectivo de la caja" };

export default function Comisiones() {
  const { esSocio } = useSocio();
  const [actual, setActual] = useState<Semana | null>(null);
  const [semanas, setSemanas] = useState<FilaSemana[] | null>(null);
  const [viendo, setViendo] = useState<Semana | null>(null);
  const [ocupado, setOcupado] = useState("");

  const cargar = useCallback(() => {
    rpc<Semana>("comisiones_semana", { p_lunes: lunesDe(hoyAR()) }).then(setActual).catch(avisarError);
    rpc<FilaSemana[]>("comisiones_semanas").then(setSemanas).catch(avisarError);
  }, []);
  useEffect(cargar, [cargar]);

  async function ver(lunes: string) {
    setOcupado(lunes);
    try { setViendo(await rpc<Semana>("comisiones_semana", { p_lunes: lunes })); }
    catch (e) { avisarError(e); }
    finally { setOcupado(""); }
  }

  async function accion(s: FilaSemana, tipo: "cerrar" | "pagar" | "anular") {
    let args: Record<string, unknown> = { p_lunes: s.semana };
    if (tipo === "cerrar") {
      if (!(await confirmar({
        titulo: `¿Cerrar la semana del ${ddmm(s.semana)} al ${ddmm(s.hasta)}?`,
        texto: `${s.cantidad} turnos · ${pesos(s.total)}.\n\nSe guardan estos números: aunque después cambie la comisión o algún turno, la semana cerrada no cambia. Si hace falta, se puede anular y volver a cerrar.`,
        si: "Cerrar semana", no: "No cerrar",
      }))) return;
    } else if (tipo === "pagar") {
      const r = await confirmar({
        titulo: `¿Cómo se pagan los ${pesos(s.total)}?`,
        texto: `Semana del ${ddmm(s.semana)} al ${ddmm(s.hasta)}. Se carga un gasto en la categoría Sueldos.`,
        si: "Desde la cuenta del club", no: "Con el efectivo de mi caja",
      });
      if (r === null) return;
      args = { ...args, p_medio: r ? "cuenta" : "caja" };
    } else {
      if (!(await confirmar({
        titulo: `¿Anular el cierre de la semana del ${ddmm(s.semana)}?`,
        texto: s.estado === "pagada"
          ? "La semana vuelve a quedar abierta y se anula también el gasto del pago. Queda registrado en Cambios."
          : "La semana vuelve a quedar abierta, con los números en vivo. Queda registrado en Cambios.",
        si: "Anular cierre", no: "No anular", peligro: true,
      }))) return;
    }
    setOcupado(s.semana + tipo);
    try {
      await rpc(`admin_${tipo}_comisiones`, args);
      avisar(tipo === "cerrar" ? "Semana cerrada ✓" : tipo === "pagar" ? "Pago registrado en Sueldos ✓" : "Cierre anulado");
      setViendo(null);
      cargar();
    } catch (e) { avisarError(e); }
    finally { setOcupado(""); }
  }

  return (
    <>
      <div className="cabecera-admin"><h1>Comisiones</h1></div>
      <p className="ayuda" style={{ marginTop: 0 }}>
        Una comisión fija por cada turno efectivo: cliente, fijo o partido confirmado y ya terminado
        {actual?.cuenta_ausentes ? " (los ausentes también cuentan)" : " (los ausentes no cuentan)"}.
        La semana va de lunes a domingo{esSocio ? "; la comisión se cambia en Precios y horarios" : ""}.
      </p>

      <section className="seccion">
        <h2>Semana en curso</h2>
        {!actual ? <div className="esqueleto" style={{ height: 140 }} /> : (
          <>
            <p className="mini" style={{ marginTop: 0 }}>{rangoSemana(actual)} · {pesos(actual.comision_turno)} por turno</p>
            <div className="tarjetas-num" style={{ marginBottom: 10 }}>
              <div className="num"><small>Turnos efectivos hasta ahora</small><b>{actual.cantidad}</b></div>
              <div className="num"><small>Horas</small><b>{horas(actual.horas)}</b></div>
              <div className="num grande"><small>Total estimado</small><b>{pesos(actual.total)}</b></div>
            </div>
            <button className="btn btn-chico btn-secundario" onClick={() => setViendo(actual)}>Ver detalle</button>
          </>
        )}
      </section>

      <section className="seccion">
        <h2>Semanas anteriores</h2>
        {!semanas ? <div className="esqueleto" style={{ height: 300 }} /> : (
          <div style={{ display: "grid", gap: 10 }}>
            {semanas.map((s) => (
              <div key={s.semana} className="caja">
                <div className="fila" style={{ padding: 0 }}>
                  <b style={{ textAlign: "left" }}>{rangoSemana(s)}</b>
                  <span className={`insignia ${ESTADOS[s.estado].clase}`}>{ESTADOS[s.estado].texto}</span>
                </div>
                <div className="mini">{s.cantidad} {s.cantidad === 1 ? "turno" : "turnos"} · {horas(s.horas)} · <b>{pesos(s.total)}</b></div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
                  <button className="btn btn-chico btn-secundario" disabled={!!ocupado} onClick={() => ver(s.semana)}>
                    {ocupado === s.semana ? "Abriendo…" : "Ver detalle"}
                  </button>
                  {esSocio && s.estado === "abierta" ? (
                    <button className="btn btn-chico" disabled={!!ocupado} onClick={() => accion(s, "cerrar")}>Cerrar semana</button>
                  ) : null}
                  {esSocio && s.estado === "cerrada" && s.total > 0 ? (
                    <button className="btn btn-chico" disabled={!!ocupado} onClick={() => accion(s, "pagar")}>Marcar pagada</button>
                  ) : null}
                  {esSocio && s.estado !== "abierta" ? (
                    <button className="btn btn-chico btn-peligro" disabled={!!ocupado} onClick={() => accion(s, "anular")}>Anular</button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {viendo ? <Detalle s={viendo} onCerrar={() => setViendo(null)} /> : null}
    </>
  );
}

function Detalle({ s, onCerrar }: { s: Semana; onCerrar: () => void }) {
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if (e.key === "Escape") onCerrar(); };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [onCerrar]);

  const csv = () => descargarCSV(`comisiones_${s.semana}`, s.detalle, [
    { clave: (t) => ddmm(t.fecha), titulo: "Fecha" },
    { clave: (t) => diaCorto(t.fecha), titulo: "Día" },
    { clave: "hora", titulo: "Hora" },
    { clave: "hora_fin", titulo: "Hasta" },
    { clave: (t) => String(t.horas).replace(".", ","), titulo: "Horas" },
    { clave: (t) => TIPOS[t.tipo] ?? t.tipo, titulo: "Tipo" },
    { clave: (t) => (t.estado === "ausente" ? "No vino" : ""), titulo: "Nota" },
    { clave: "nombre", titulo: "Nombre" },
    { clave: () => s.comision_turno, titulo: "Comisión" },
  ]);

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja hoja-grande" role="dialog" aria-modal="true" aria-labelledby="titulo-comision" onClick={(e) => e.stopPropagation()}>
        <div className="hoja-cabeza">
          <h2 id="titulo-comision" style={{ fontSize: 22 }}>{rangoSemana(s)}</h2>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <p className="mini" style={{ marginTop: 0 }}>
          <span className={`insignia ${ESTADOS[s.estado].clase}`}>{ESTADOS[s.estado].texto}</span>
          {s.estado === "abierta" && !s.terminada ? "En curso: cuentan los turnos que ya terminaron." : null}
          {s.estado === "abierta" && s.terminada ? "Números en vivo: todavía no se cerró." : null}
          {s.estado !== "abierta" ? "Números guardados al cerrar." : null}
          {s.pagada_at ? ` Pagada con ${MEDIOS[s.medio_pago ?? ""] ?? "—"}.` : null}
        </p>
        <div className="caja" style={{ marginBottom: 12 }}>
          <div className="fila"><span>Turnos efectivos</span><b>{s.cantidad}</b></div>
          <div className="fila"><span>Horas</span><b>{horas(s.horas)}</b></div>
          <div className="fila"><span>Comisión por turno</span><b>{pesos(s.comision_turno)}</b></div>
          <div className="fila"><span>Ausentes</span><b>{s.cuenta_ausentes ? "cuentan" : "no cuentan"}</b></div>
          <div className="separador" />
          <div className="fila"><span>Total</span><b>{pesos(s.total)}</b></div>
        </div>
        <div className="fila" style={{ alignItems: "center" }}>
          <b style={{ textAlign: "left" }}>Detalle</b>
          {s.detalle.length ? <button className="btn-csv" onClick={csv}>⬇ CSV</button> : null}
        </div>
        {s.detalle.length ? (
          <div className="tabla-scroll">
            <table className="tabla">
              <thead><tr><th>Fecha</th><th>Hora</th><th>Tipo</th><th>Nombre</th></tr></thead>
              <tbody>
                {s.detalle.map((t) => (
                  <tr key={t.id}>
                    <td>{diaCorto(t.fecha)} {ddmm(t.fecha)}</td>
                    <td>{t.hora}–{t.hora_fin}</td>
                    <td>{TIPOS[t.tipo] ?? t.tipo}{t.estado === "ausente" ? " · no vino" : ""}</td>
                    <td>{t.nombre}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <div className="vacio" style={{ padding: 16 }}>Todavía no hay turnos efectivos en esta semana.</div>}
      </div>
    </div>
  );
}
