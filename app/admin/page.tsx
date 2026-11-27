"use client";

import { useCallback, useEffect, useState } from "react";
import { rpc, TurnoAdmin, ReservaAdmin, waCliente, mensajeConfirmacion } from "@/lib/admin";
import { celularLindo, diaCorto, fechaLarga, horaDeInstante, numeroDia, pesos, sumarDias } from "@/lib/formato";

type Dia = { fecha: string; turnos: TurnoAdmin[]; historial: { id: string; estado: string; inicio: string; nombre: string; celular: string; cancelada_por: string | null }[] };
type DiaSemana = { fecha: string; turnos: { hora: string; estado: string; tipo: string | null; nombre: string | null; pagado: boolean | null }[] };

export default function Agenda() {
  const [hoy, setHoy] = useState("");
  const [fecha, setFecha] = useState("");
  const [vista, setVista] = useState<"dia" | "semana">("dia");
  const [sena, setSena] = useState(0);

  useEffect(() => {
    rpc<{ hoy: string; sena: number }>("info_publica").then((i) => { setHoy(i.hoy); setFecha(i.hoy); setSena(i.sena); });
  }, []);

  if (!fecha) return <div className="esqueleto" style={{ height: 300 }} />;
  const paso = vista === "dia" ? 1 : 7;

  return (
    <>
      <div className="cabecera-admin">
        <h1>Agenda</h1>
        <div className="segmentado" role="group" aria-label="Vista">
          <button aria-pressed={vista === "dia"} onClick={() => setVista("dia")}>Día</button>
          <button aria-pressed={vista === "semana"} onClick={() => setVista("semana")}>Semana</button>
        </div>
      </div>
      <div className="navegar-fecha">
        <button className="btn-icono" aria-label="Anterior" onClick={() => setFecha(sumarDias(fecha, -paso))}>‹</button>
        <div className="actual">
          {vista === "dia" ? fechaLarga(fecha) : `${diaCorto(fecha)} ${numeroDia(fecha)} al ${diaCorto(sumarDias(fecha, 6))} ${numeroDia(sumarDias(fecha, 6))}`}
          {fecha !== hoy ? (
            <div><button className="link" style={{ fontSize: 13 }} onClick={() => setFecha(hoy)}>Volver a hoy</button></div>
          ) : null}
        </div>
        <button className="btn-icono" aria-label="Siguiente" onClick={() => setFecha(sumarDias(fecha, paso))}>›</button>
      </div>
      {vista === "dia" ? <VistaDia fecha={fecha} sena={sena} /> : <VistaSemana desde={fecha} onElegir={(f) => { setFecha(f); setVista("dia"); }} />}
    </>
  );
}

/* ------------------------------ DÍA ------------------------------ */

function VistaDia({ fecha, sena }: { fecha: string; sena: number }) {
  const [dia, setDia] = useState<Dia | null>(null);
  const [elegidos, setElegidos] = useState<string[]>([]);
  const [cargarEn, setCargarEn] = useState<TurnoAdmin | null>(null);
  const [error, setError] = useState("");

  const cargar = useCallback(async () => {
    try { setDia(await rpc<Dia>("admin_dia", { p_fecha: fecha })); setError(""); }
    catch (e) { setError((e as Error).message); }
  }, [fecha]);

  useEffect(() => {
    setDia(null); setElegidos([]);
    cargar();
    const t = setInterval(cargar, 30_000);
    return () => clearInterval(t);
  }, [cargar]);

  async function hacer(fn: () => Promise<unknown>) {
    try { await fn(); } catch (e) { alert((e as Error).message); }
    cargar();
  }

  async function bloquear(inicios: string[]) {
    const motivo = prompt("Motivo del bloqueo (se ve sólo en el panel):", "Lluvia");
    if (motivo === null) return;
    await hacer(async () => {
      const r = await rpc<{ bloqueados: number; ocupados: number }>("admin_bloquear", { p_inicios: inicios, p_motivo: motivo });
      if (r.ocupados) alert(`Se bloquearon ${r.bloqueados}. ${r.ocupados} ya estaban ocupados: revisalos.`);
    });
    setElegidos([]);
  }

  if (error) return <div className="vacio">{error}</div>;
  if (!dia) return <div className="esqueleto" style={{ height: 400 }} />;
  if (!dia.turnos.length) return <div className="vacio">Este día la cancha está cerrada (ver Precios y horarios).</div>;

  const libres = dia.turnos.filter((t) => t.estado === "libre");
  const pendientes = dia.turnos.filter((t) => t.reserva?.estado === "pendiente").length;

  return (
    <>
      <div className="leyenda" style={{ justifyContent: "space-between" }}>
        <span>
          {libres.length} libres{libres.length ? " · tildá para bloquear" : ""}
          {pendientes ? <> · <span style={{ color: "var(--alerta)" }}>{pendientes} esperando pago</span></> : null}
        </span>
        {libres.length ? (
          <button className="btn btn-chico btn-secundario" onClick={() => bloquear(libres.map((t) => t.inicio))}>
            Bloquear todo el día
          </button>
        ) : null}
      </div>

      <div style={{ display: "grid", gap: 10 }}>
        {dia.turnos.map((t) => (
          <TarjetaTurno
            key={t.inicio}
            t={t}
            elegido={elegidos.includes(t.inicio)}
            onElegir={() => setElegidos((e) => (e.includes(t.inicio) ? e.filter((x) => x !== t.inicio) : [...e, t.inicio]))}
            onCargar={() => setCargarEn(t)}
            hacer={hacer}
          />
        ))}
      </div>

      {dia.historial.length ? (
        <details style={{ marginTop: 20 }}>
          <summary className="mini" style={{ cursor: "pointer" }}>Canceladas y vencidas de este día ({dia.historial.length})</summary>
          <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
            {dia.historial.map((h) => (
              <div key={h.id} className="caja" style={{ padding: 12 }}>
                <span className="insignia">{h.estado === "vencida" ? "Venció sin pagar" : "Cancelada"}</span>
                <b>{horaDeInstante(h.inicio)}</b> · {h.nombre} {h.celular ? <span className="mini">· {celularLindo(h.celular)}</span> : null}
                {h.cancelada_por ? <div className="mini">Canceló: {h.cancelada_por}</div> : null}
                {h.estado === "vencida" ? (
                  <div className="acciones" style={{ marginTop: 8 }}>
                    <button className="btn btn-chico" onClick={() => {
                      const m = prompt("Pagó tarde. ¿Cuánto cobraste?", String(sena));
                      if (m !== null) hacer(() => rpc("admin_confirmar", { p_id: h.id, p_cobrado: Number(m) || 0 }));
                    }}>Confirmar igual</button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </details>
      ) : null}

      {elegidos.length ? (
        <div className="barra-accion">
          <span>{elegidos.length} {elegidos.length === 1 ? "turno elegido" : "turnos elegidos"}</span>
          <span style={{ display: "flex", gap: 8 }}>
            <button className="btn btn-chico btn-secundario" onClick={() => setElegidos([])}>Soltar</button>
            <button className="btn btn-chico" onClick={() => bloquear(elegidos)}>Bloquear</button>
          </span>
        </div>
      ) : null}

      {cargarEn ? <CargarReserva t={cargarEn} sena={sena} onCerrar={() => setCargarEn(null)} onListo={() => { setCargarEn(null); cargar(); }} /> : null}
    </>
  );
}

function TarjetaTurno({ t, elegido, onElegir, onCargar, hacer }: {
  t: TurnoAdmin; elegido: boolean; onElegir: () => void; onCargar: () => void; hacer: (fn: () => Promise<unknown>) => void;
}) {
  const r = t.reserva;
  const clase = r ? (r.tipo === "bloqueo" ? "bloqueo" : r.estado === "pendiente" ? "pendiente" : r.tipo) : t.estado;

  if (!r && t.estado === "libre") {
    return (
      <div className={`turno-admin libre ${elegido ? "elegido" : ""}`} style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <label style={{ display: "flex", alignItems: "center", gap: 10, flex: 1, cursor: "pointer" }}>
          <input type="checkbox" checked={elegido} onChange={onElegir} aria-label={`Elegir ${t.hora} para bloquear`} style={{ width: 20, height: 20, accentColor: "#B4F80A" }} />
          <span>
            <span className="hora">{t.hora}</span>
            <span className="mini" style={{ display: "block" }}>Libre · {pesos(t.precio)}</span>
          </span>
        </label>
        <button className="btn btn-chico btn-azul" onClick={onCargar}>+ Reserva</button>
      </div>
    );
  }

  return (
    <div className={`turno-admin ${clase}`}>
      <div className="turno-admin-cabeza">
        <span className="hora">{t.hora} <span className="mini" style={{ fontStyle: "normal", fontFamily: "var(--cuerpo)", fontWeight: 500 }}>a {t.hora_fin}</span></span>
        <span className="mini">{pesos(r?.tipo === "bloqueo" ? t.precio : r?.precio ?? t.precio)}</span>
      </div>

      {!r && t.estado === "pasado" ? <div className="detalle mini">Libre (ya pasó)</div> : null}

      {r?.tipo === "bloqueo" ? (
        <>
          <div className="detalle"><span className="insignia">Bloqueado</span>{r.nombre}</div>
          <div className="acciones">
            <button className="btn btn-chico btn-secundario" onClick={() => hacer(() => rpc("admin_cancelar", { p_id: r.id }))}>Desbloquear</button>
          </div>
        </>
      ) : null}

      {r && r.tipo !== "bloqueo" ? <DetalleReserva r={r} hacer={hacer} /> : null}
    </div>
  );
}

function DetalleReserva({ r, hacer }: { r: ReservaAdmin; hacer: (fn: () => Promise<unknown>) => void }) {
  const wa = waCliente(r.celular, r.estado === "confirmada" && r.tipo === "cliente" ? mensajeConfirmacion(r) : "");
  const falta = r.precio - r.cobrado;
  const venceEn = r.vence_at ? Math.max(0, Math.round((new Date(r.vence_at).getTime() - Date.now()) / 60000)) : 0;

  return (
    <>
      <div className="detalle">
        {r.estado === "pendiente" ? <span className="insignia pendiente">Esperando seña · vence en {venceEn} min</span> : null}
        {r.estado === "confirmada" && r.tipo === "fijo" ? <span className="insignia fijo">Fijo</span> : null}
        {r.estado === "confirmada" && r.tipo === "cliente" ? <span className="insignia cliente">Confirmada</span> : null}
        <b>{r.nombre}</b>
        {r.celular ? <> · {wa ? <a href={wa} target="_blank" rel="noopener">{celularLindo(r.celular)}</a> : celularLindo(r.celular)}</> : null}
      </div>
      {r.estado === "confirmada" ? (
        <div className="mini" style={{ marginTop: 4 }}>
          {falta > 0
            ? <><span className="insignia debe">Falta {pesos(falta)}</span>Cobrado {pesos(r.cobrado)} de {pesos(r.precio)}</>
            : <><span className="insignia ok">Pagado</span>{pesos(r.cobrado)}</>}
        </div>
      ) : (
        <div className="mini" style={{ marginTop: 4 }}>Seña {pesos(r.sena)} · turno {pesos(r.precio)}</div>
      )}

      <div className="acciones">
        {r.estado === "pendiente" ? (
          <button className="btn btn-chico" onClick={() => {
            const m = prompt("¿Cuánto transfirió?", String(r.sena));
            if (m !== null) hacer(() => rpc("admin_confirmar", { p_id: r.id, p_cobrado: Number(m) || 0 }));
          }}>Confirmar pago</button>
        ) : null}
        {r.estado === "confirmada" && falta > 0 ? (
          <button className="btn btn-chico" onClick={() => hacer(() => rpc("admin_cobrar", { p_id: r.id, p_cobrado: r.precio }))}>
            Cobré el total
          </button>
        ) : null}
        {r.estado === "confirmada" ? (
          <button className="btn btn-chico btn-secundario" onClick={() => {
            const m = prompt("Total cobrado de este turno:", String(r.cobrado));
            if (m !== null) hacer(() => rpc("admin_cobrar", { p_id: r.id, p_cobrado: Number(m) || 0 }));
          }}>Editar cobro</button>
        ) : null}
        {wa && r.estado === "confirmada" && r.tipo === "cliente" ? (
          <a className="btn btn-chico btn-whatsapp" href={wa} target="_blank" rel="noopener">Avisar por WhatsApp</a>
        ) : null}
        <button className="btn btn-chico btn-peligro" onClick={() => {
          const txt = r.tipo === "fijo" ? "¿Liberar este turno fijo sólo por esta fecha?" : `¿Cancelar la reserva de ${r.nombre}?`;
          if (confirm(txt)) hacer(() => rpc("admin_cancelar", { p_id: r.id }));
        }}>{r.tipo === "fijo" ? "Liberar esta fecha" : "Cancelar"}</button>
      </div>
    </>
  );
}

function CargarReserva({ t, sena, onCerrar, onListo }: { t: TurnoAdmin; sena: number; onCerrar: () => void; onListo: () => void }) {
  const [nombre, setNombre] = useState("");
  const [celular, setCelular] = useState("");
  const [cobrado, setCobrado] = useState("0");
  const [error, setError] = useState("");

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    try {
      await rpc("admin_reservar", { p_inicio: t.inicio, p_nombre: nombre, p_celular: celular, p_cobrado: Number(cobrado) || 0 });
      onListo();
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <form className="hoja" onClick={(e) => e.stopPropagation()} onSubmit={guardar}>
        <div className="hoja-cabeza">
          <h2 style={{ fontSize: 22 }}>Cargar reserva · {t.hora}</h2>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <p className="ayuda" style={{ marginTop: 0 }}>Para alguien que pidió por teléfono o WhatsApp. Queda confirmada.</p>
        <div className="campo"><label htmlFor="cr-n">Nombre</label><input id="cr-n" required value={nombre} onChange={(e) => setNombre(e.target.value)} /></div>
        <div className="campo"><label htmlFor="cr-c">Celular (opcional)</label><input id="cr-c" type="tel" value={celular} onChange={(e) => setCelular(e.target.value)} /></div>
        <div className="campo">
          <label htmlFor="cr-p">¿Cuánto pagó ya?</label>
          <select id="cr-p" value={cobrado} onChange={(e) => setCobrado(e.target.value)}>
            <option value="0">Nada todavía</option>
            <option value={String(sena)}>Seña ({pesos(sena)})</option>
            <option value={String(t.precio)}>Todo ({pesos(t.precio)})</option>
          </select>
        </div>
        {error ? <p className="error">{error}</p> : null}
        <button className="btn btn-bloque">Guardar reserva</button>
      </form>
    </div>
  );
}

/* ------------------------------ SEMANA ------------------------------ */

function VistaSemana({ desde, onElegir }: { desde: string; onElegir: (f: string) => void }) {
  const [semana, setSemana] = useState<DiaSemana[] | null>(null);
  useEffect(() => {
    setSemana(null);
    rpc<DiaSemana[]>("admin_semana", { p_desde: desde }).then(setSemana).catch((e) => alert(e.message));
  }, [desde]);

  if (!semana) return <div className="esqueleto" style={{ height: 400 }} />;
  return (
    <>
      <div className="leyenda">
        <span className="pildora">Libre</span>
        <span className="pildora pendiente">Esperando seña</span>
        <span className="pildora cliente">Reserva</span>
        <span className="pildora fijo">Fijo</span>
        <span className="pildora bloqueo">Bloqueado</span>
      </div>
      <div className="semana">
        {semana.map((d) => (
          <button key={d.fecha} className="semana-dia" onClick={() => onElegir(d.fecha)}>
            <b>{fechaLarga(d.fecha)}</b>
            {d.turnos.length ? (
              <div className="pildoras">
                {d.turnos.map((t) => {
                  const c = t.estado === "bloqueado" ? "bloqueo" : t.estado === "pendiente" ? "pendiente" : t.tipo ?? t.estado;
                  return <span key={t.hora} className={`pildora ${c}`} title={t.nombre ?? ""}>{t.hora}</span>;
                })}
              </div>
            ) : <span className="mini">Cerrado</span>}
          </button>
        ))}
      </div>
    </>
  );
}
