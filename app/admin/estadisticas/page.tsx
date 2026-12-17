"use client";

import { useEffect, useMemo, useState } from "react";
import { rpc, waCliente } from "@/lib/admin";
import { celularLindo, fechaCortaDeInstante, horaDeInstante, pesos, sumarDias } from "@/lib/formato";
import { descargarCSV } from "@/lib/csv";
import { BarrasH, ColumnasIngresos, MapaCalor, Variacion } from "@/components/admin/Graficos";

/* ------------------------------ tipos ------------------------------ */
type Bloque = { ingresos: number; gastos: number; turnos: number; cancelaciones: number; no_presentados: number; ocupacion: number; resultado: number };
type Resumen = { actual: Bloque; anterior: Bloque; anterior_desde: string; anterior_hasta: string; mes: { ingresos: number }; mes_gastos: number };
type Franja = { hora: string; disponibles: number; ocupados: number; ocupacion: number };
type DiaUso = { dow: number; disponibles: number; ocupados: number; ocupacion: number };
type Celda = DiaUso & { hora: string };
type Uso = {
  disponibles: number; ocupados: number; alquilados: number; eventos: number; bloqueados: number; ocupacion: number;
  no_presentados: number; bloqueos_por_motivo: Record<string, number>; por_franja: Franja[]; por_dia: DiaUso[];
  mapa_calor: Celda[]; horas_muertas: Celda[];
};
type Cliente = {
  cliente_id: string; nombre: string; celular: string; turnos: number; cancelados: number; no_presentados: number;
  pct_cancelacion: number; gastado: number; ultimo_turno: string | null; deuda: number; nuevo: boolean;
};
type Clientes = { clientes: Cliente[]; nuevos: number; recurrentes: number; dejaron_de_venir: { cliente_id: string; nombre: string; celular: string; ultimo_turno: string; turnos: number }[] };
type Cancelaciones = {
  reservas: number; cancelaciones: number; pct_cancelacion: number; por_lluvia: number; sin_lluvia: number; pct_sin_lluvia: number;
  por_motivo: Record<string, number>; por_quien: Record<string, number>; menos_24h: number; mas_24h: number; no_presentados: number;
  perdido_cancelaciones: number; perdido_lluvia: number; perdido_no_presentados: number; retenido_no_presentados: number;
};
type Ingresos = {
  turnos_transferencia: number; turnos_efectivo: number; turnos_otro: number; turnos_sena_fijo: number; ventas_transferencia: number; ventas_efectivo: number;
  turnos: number; ventas: number; total: number; transferencia: number; efectivo: number; ticket_promedio: number;
  promedio_por_dia: number; promedio_por_turno: number; turnos_jugados: number;
  serie: { periodo: string; transferencia: number | null; efectivo: number | null; turnos: number | null; ventas: number | null; total: number }[];
  por_quien: { quien: string; nombre: string; efectivo: number; turnos: number | null; ventas: number | null }[]; // sólo efectivo
  deudores: { cliente_id: string; nombre: string; celular: string; inicio: string; precio: number; cobrado: number; falta: number }[];
  deuda_total: number; comprometido: { turnos: number; total: number; cobrado: number; a_cobrar: number };
};
type Caja = { persona: string; nombre: string; rol: string; saldo: number; cobros_turnos: number; ventas: number; liquidado: number };
type Resultado = {
  meses: { mes: string; ingresos: number; turnos: number; ventas: number; gastos: number; resultado: number; costos_fijos: number }[];
  ingresos: number; gastos: number; gastos_por_categoria: Record<string, number>;
  equilibrio: { mes: string; costos_fijos: number; ingreso_promedio_turno: number; turnos_necesarios: number; turnos_mes: number; faltan: number };
};

const DIAS = [{ dow: 1, nombre: "Lun" }, { dow: 2, nombre: "Mar" }, { dow: 3, nombre: "Mié" }, { dow: 4, nombre: "Jue" }, { dow: 5, nombre: "Vie" }, { dow: 6, nombre: "Sáb" }, { dow: 0, nombre: "Dom" }];
const nombreDia = (dow: number) => DIAS.find((d) => d.dow === dow)!.nombre;
const MOTIVOS: Record<string, string> = { lluvia: "Lluvia", cliente: "Cliente", club: "Club", otro: "Otro", torneo: "Torneo", cancha_abierta: "Cancha abierta", socios: "Uso de socios" };
// Nombres de las categorías de gastos (las editan los socios en Caja y gastos). Mientras cargan, la clave.
function useNombresCategorias() {
  const [n, setN] = useState<Record<string, string>>({});
  useEffect(() => {
    rpc<{ clave: string; nombre: string }[]>("admin_categorias_gasto").then((l) => setN(Object.fromEntries(l.map((c) => [c.clave, c.nombre])))).catch(() => {});
  }, []);
  return n;
}
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const fechaCorta = (f: string) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;
const pct = (n: number) => `${n.toLocaleString("es-AR", { maximumFractionDigits: 1 })} %`;
const nombreQuien = (email: string, nombre?: string) => nombre || (email ? email.split("@")[0] : "Sin dato");

type Periodo = "hoy" | "semana" | "mes" | "mes_anterior" | "rango";
type Seccion = "resumen" | "uso" | "clientes" | "cancelaciones" | "ingresos" | "resultado";

function rangoDe(p: Periodo, hoy: string, desde: string, hasta: string): [string, string] {
  const dow = new Date(hoy + "T12:00:00Z").getUTCDay();
  const lunes = sumarDias(hoy, -((dow + 6) % 7));
  const primero = hoy.slice(0, 8) + "01";
  const [a, m] = hoy.split("-").map(Number);
  const finMes = new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
  const primeroAnt = new Date(Date.UTC(a, m - 2, 1)).toISOString().slice(0, 10);
  const finAnt = new Date(Date.UTC(a, m - 1, 0)).toISOString().slice(0, 10);
  if (p === "hoy") return [hoy, hoy];
  if (p === "semana") return [lunes, sumarDias(lunes, 6)];
  if (p === "mes") return [primero, finMes];
  if (p === "mes_anterior") return [primeroAnt, finAnt];
  return desde <= hasta ? [desde, hasta] : [hasta, desde];
}

/* ------------------------------ página ------------------------------ */
export default function Estadisticas() {
  const [hoy, setHoy] = useState("");
  const [periodo, setPeriodo] = useState<Periodo>("mes");
  const [desdeR, setDesdeR] = useState("");
  const [hastaR, setHastaR] = useState("");
  const [seccion, setSeccion] = useState<Seccion>("resumen");

  useEffect(() => {
    rpc<{ hoy: string }>("info_publica").then((i) => { setHoy(i.hoy); setDesdeR(sumarDias(i.hoy, -29)); setHastaR(i.hoy); });
  }, []);
  const [desde, hasta] = useMemo(() => (hoy ? rangoDe(periodo, hoy, desdeR, hastaR) : ["", ""]), [hoy, periodo, desdeR, hastaR]);

  if (!hoy) return <div className="esqueleto" style={{ height: 300 }} />;
  const sufijo = `${desde}_a_${hasta}`;

  return (
    <>
      <div className="cabecera-admin"><h1>Estadísticas</h1></div>
      <div className="periodos" role="group" aria-label="Período">
        {([["hoy", "Hoy"], ["semana", "Esta semana"], ["mes", "Este mes"], ["mes_anterior", "Mes anterior"], ["rango", "Elegir fechas"]] as [Periodo, string][]).map(([k, t]) => (
          <button key={k} className={`chip ${periodo === k ? "activo" : ""}`} onClick={() => setPeriodo(k)}>{t}</button>
        ))}
      </div>
      {periodo === "rango" ? (
        <div className="rango">
          <input type="date" aria-label="Desde" value={desdeR} onChange={(e) => setDesdeR(e.target.value)} />
          <span className="mini">a</span>
          <input type="date" aria-label="Hasta" value={hastaR} onChange={(e) => setHastaR(e.target.value)} />
        </div>
      ) : null}
      <p className="mini" style={{ margin: "0 0 6px" }}>Del {fechaCorta(desde)}/{desde.slice(0, 4)} al {fechaCorta(hasta)}/{hasta.slice(0, 4)}</p>

      <nav className="subpestanas" aria-label="Secciones de estadísticas">
        {([["resumen", "Resumen"], ["uso", "Uso de la cancha"], ["clientes", "Clientes"], ["cancelaciones", "Cancelaciones"], ["ingresos", "Ingresos y caja"], ["resultado", "Resultado"]] as [Seccion, string][]).map(([k, t]) => (
          <button key={k} aria-pressed={seccion === k} onClick={() => setSeccion(k)}>{t}</button>
        ))}
      </nav>

      {seccion === "resumen" ? <SecResumen desde={desde} hasta={hasta} /> : null}
      {seccion === "uso" ? <SecUso desde={desde} hasta={hasta} sufijo={sufijo} /> : null}
      {seccion === "clientes" ? <SecClientes desde={desde} hasta={hasta} sufijo={sufijo} /> : null}
      {seccion === "cancelaciones" ? <SecCancelaciones desde={desde} hasta={hasta} sufijo={sufijo} /> : null}
      {seccion === "ingresos" ? <SecIngresos desde={desde} hasta={hasta} sufijo={sufijo} /> : null}
      {seccion === "resultado" ? <SecResultado desde={desde} hasta={hasta} sufijo={sufijo} /> : null}
    </>
  );
}

function useDatos<T>(fn: string, args: Record<string, unknown>) {
  const [d, setD] = useState<T | null>(null);
  const [error, setError] = useState("");
  const clave = JSON.stringify(args);
  useEffect(() => {
    setD(null); setError("");
    rpc<T>(fn, JSON.parse(clave)).then(setD).catch((e) => setError(e.message));
  }, [fn, clave]);
  return { d, error };
}

function Titulo({ texto, onCSV }: { texto: string; onCSV?: () => void }) {
  return (
    <div className="titulo-seccion">
      <h2>{texto}</h2>
      {onCSV ? <button className="btn-csv" onClick={onCSV}>⬇ CSV</button> : null}
    </div>
  );
}

const Cargando = ({ error }: { error: string }) => (error ? <div className="vacio">{error}</div> : <div className="esqueleto" style={{ height: 260 }} />);

/* ------------------------------ RESUMEN ------------------------------ */
function SecResumen({ desde, hasta }: { desde: string; hasta: string }) {
  const { d: r, error } = useDatos<Resumen>("est_resumen", { p_desde: desde, p_hasta: hasta });
  const { d: res } = useDatos<Resultado>("est_resultado", { p_desde: hasta.slice(0, 8) + "01", p_hasta: hasta });
  if (!r) return <Cargando error={error} />;
  const a = r.actual, b = r.anterior;
  const eq = res?.equilibrio;
  return (
    <>
      <div className="tarjetas-num">
        <div className="num grande"><small>Ingresos (turnos + buffet)</small><b>{pesos(a.ingresos)}</b><Variacion actual={a.ingresos} anterior={b.ingresos} /></div>
        <div className="num"><small>Ocupación</small><b>{pct(a.ocupacion)}</b><Variacion actual={a.ocupacion} anterior={b.ocupacion} /></div>
        <div className="num"><small>Turnos alquilados</small><b>{a.turnos}</b><Variacion actual={a.turnos} anterior={b.turnos} /></div>
        <div className="num"><small>Cancelaciones</small><b>{a.cancelaciones}</b><Variacion actual={a.cancelaciones} anterior={b.cancelaciones} invertir /></div>
        <div className="num"><small>No se presentaron</small><b>{a.no_presentados}</b><Variacion actual={a.no_presentados} anterior={b.no_presentados} invertir /></div>
        <div className="num"><small>Resultado del período</small><b style={{ color: a.resultado < 0 ? "var(--peligro)" : undefined }}>{pesos(a.resultado)}</b><Variacion actual={a.resultado} anterior={b.resultado} /></div>
        <div className="num"><small>Resultado del mes en curso</small><b style={{ color: r.mes.ingresos - r.mes_gastos < 0 ? "var(--peligro)" : undefined }}>{pesos(r.mes.ingresos - r.mes_gastos)}</b><small>Ingresos {pesos(r.mes.ingresos)} − gastos {pesos(r.mes_gastos)}</small></div>
      </div>
      <p className="mini">Comparado con el {fechaCorta(r.anterior_desde)} al {fechaCorta(r.anterior_hasta)} (mismo largo).</p>
      {eq ? <Equilibrio eq={eq} /> : null}
    </>
  );
}

function Equilibrio({ eq }: { eq: Resultado["equilibrio"] }) {
  const mes = `${MESES[Number(eq.mes.slice(5, 7)) - 1]} ${eq.mes.slice(0, 4)}`;
  if (!eq.costos_fijos) {
    return <div className="caja" style={{ marginTop: 14 }}><b>Punto de equilibrio</b><p className="ayuda" style={{ marginBottom: 0 }}>Cargá los costos fijos en <i>Caja y gastos → Costos fijos</i> para calcularlo.</p></div>;
  }
  const avance = eq.turnos_necesarios ? Math.min(100, (eq.turnos_mes / eq.turnos_necesarios) * 100) : 100;
  return (
    <div className="caja" style={{ marginTop: 14 }}>
      <div className="fila" style={{ alignItems: "baseline" }}><span style={{ color: "var(--blanco)", fontWeight: 700 }}>Punto de equilibrio · {mes}</span><b style={{ whiteSpace: "nowrap" }}>{eq.turnos_mes} / {eq.turnos_necesarios} turnos</b></div>
      <div className="progreso" role="progressbar" aria-valuenow={Math.round(avance)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${avance}%` }} /></div>
      <p className="ayuda" style={{ marginBottom: 0 }}>
        Costos fijos {pesos(eq.costos_fijos)} ÷ {pesos(eq.ingreso_promedio_turno)} por turno = <b>{eq.turnos_necesarios} turnos</b>.{" "}
        {eq.faltan ? <>Faltan <b>{eq.faltan}</b> turnos este mes.</> : <>¡Ya están cubiertos los costos fijos! 🎉</>}
      </p>
    </div>
  );
}

/* ------------------------------ USO ------------------------------ */
function SecUso({ desde, hasta, sufijo }: { desde: string; hasta: string; sufijo: string }) {
  const { d: u, error } = useDatos<Uso>("est_uso", { p_desde: desde, p_hasta: hasta });
  if (!u) return <Cargando error={error} />;
  const horas = Array.from(new Set(u.mapa_calor.map((c) => c.hora))).sort();
  const diasConDatos = DIAS.filter((d) => u.mapa_calor.some((c) => c.dow === d.dow));
  const masAlquiladas = [...u.por_franja].sort((a, b) => b.ocupados - a.ocupados);
  return (
    <>
      <div className="tarjetas-num">
        <div className="num grande"><small>Ocupación</small><b>{pct(u.ocupacion)}</b><small>{u.ocupados} de {u.disponibles} turnos disponibles</small></div>
        <div className="num"><small>Alquilados</small><b>{u.alquilados}</b></div>
        <div className="num"><small>Torneos y cancha abierta</small><b>{u.eventos}</b></div>
        <div className="num"><small>No se presentaron</small><b>{u.no_presentados}</b></div>
        <div className="num"><small>Bloqueados (no disponibles)</small><b>{u.bloqueados}</b>
          <small>{Object.entries(u.bloqueos_por_motivo).map(([k, v]) => `${MOTIVOS[k] ?? k} ${v}`).join(" · ") || "—"}</small></div>
      </div>
      <p className="mini">Ocupación = (alquilados + torneos/cancha abierta) ÷ (turnos de la grilla − bloqueados por lluvia, socios u otros). Los no presentados se cuentan aparte.</p>

      <Titulo texto="Ocupación por horario" onCSV={() => descargarCSV(`ocupacion_por_horario_${sufijo}`, u.por_franja,
        [{ clave: "hora", titulo: "Horario" }, { clave: "ocupados", titulo: "Ocupados" }, { clave: "disponibles", titulo: "Disponibles" }, { clave: "ocupacion", titulo: "Ocupación %" }])} />
      <BarrasH maximo={100} datos={u.por_franja.map((f) => ({ etiqueta: f.hora, valor: f.ocupacion, texto: pct(f.ocupacion), detalle: `${f.ocupados} de ${f.disponibles}` }))} />
      {masAlquiladas[0]?.ocupados ? <p className="mini">Más alquilado: {masAlquiladas.slice(0, 3).map((f) => `${f.hora} (${f.ocupados})`).join(" · ")}</p> : null}

      <Titulo texto="Ocupación por día" onCSV={() => descargarCSV(`ocupacion_por_dia_${sufijo}`, u.por_dia,
        [{ clave: (d) => nombreDia(d.dow), titulo: "Día" }, { clave: "ocupados", titulo: "Ocupados" }, { clave: "disponibles", titulo: "Disponibles" }, { clave: "ocupacion", titulo: "Ocupación %" }])} />
      <BarrasH maximo={100} datos={u.por_dia.map((d) => ({ etiqueta: nombreDia(d.dow), valor: d.ocupacion, texto: pct(d.ocupacion), detalle: `${d.ocupados} de ${d.disponibles}` }))} />

      <Titulo texto="Mapa de calor (% ocupado)" onCSV={() => descargarCSV(`mapa_de_calor_${sufijo}`, u.mapa_calor,
        [{ clave: (c) => nombreDia(c.dow), titulo: "Día" }, { clave: "hora", titulo: "Horario" }, { clave: "ocupados", titulo: "Ocupados" }, { clave: "disponibles", titulo: "Disponibles" }, { clave: "ocupacion", titulo: "Ocupación %" }])} />
      {u.mapa_calor.length ? (
        <MapaCalor dias={diasConDatos} horas={horas} valor={(dow, hora) => {
          const c = u.mapa_calor.find((x) => x.dow === dow && x.hora === hora);
          return c && c.disponibles ? { pct: c.ocupacion, texto: `${pct(c.ocupacion)} (${c.ocupados} de ${c.disponibles})` } : null;
        }} />
      ) : <div className="vacio">Sin datos.</div>}
      <p className="mini">Más intenso = más ocupado. Rayado = sin turnos disponibles (bloqueado o cerrado).</p>

      <Titulo texto="Horas muertas" onCSV={() => descargarCSV(`horas_muertas_${sufijo}`, u.horas_muertas,
        [{ clave: (c) => nombreDia(c.dow), titulo: "Día" }, { clave: "hora", titulo: "Horario" }, { clave: "ocupados", titulo: "Ocupados" }, { clave: "disponibles", titulo: "Disponibles" }, { clave: "ocupacion", titulo: "Ocupación %" }])} />
      <p className="mini" style={{ marginTop: -4 }}>Día y horario con al menos 2 turnos disponibles en el período y menos de 20 % de ocupación.</p>
      {u.horas_muertas.length ? (
        <div className="tabla-scroll"><table className="tabla"><thead><tr><th>Día</th><th>Horario</th><th className="num-col">Ocupados</th><th className="num-col">Ocupación</th></tr></thead>
          <tbody>{u.horas_muertas.slice(0, 30).map((c) => (
            <tr key={c.dow + c.hora}><td>{nombreDia(c.dow)}</td><td>{c.hora}</td><td className="num-col">{c.ocupados} de {c.disponibles}</td><td className="num-col">{pct(c.ocupacion)}</td></tr>
          ))}</tbody></table></div>
      ) : <div className="vacio" style={{ padding: 14 }}>No hay horas muertas en este período. 👏</div>}
    </>
  );
}

/* ------------------------------ CLIENTES ------------------------------ */
function SecClientes({ desde, hasta, sufijo }: { desde: string; hasta: string; sufijo: string }) {
  const { d: c, error } = useDatos<Clientes>("est_clientes", { p_desde: desde, p_hasta: hasta });
  const [orden, setOrden] = useState<"turnos" | "gastado">("turnos");
  const [ficha, setFicha] = useState<string | null>(null);
  if (!c) return <Cargando error={error} />;
  const lista = [...c.clientes].sort((a, b) => (b[orden] - a[orden]) || (b.turnos - a.turnos));
  return (
    <>
      <div className="tarjetas-num">
        <div className="num"><small>Clientes con actividad</small><b>{c.clientes.length}</b></div>
        <div className="num"><small>Nuevos</small><b>{c.nuevos}</b><small>primer turno en el período</small></div>
        <div className="num"><small>Recurrentes</small><b>{c.recurrentes}</b><small>ya habían venido antes</small></div>
        <div className="num"><small>Dejaron de venir</small><b>{c.dejaron_de_venir.length}</b><small>30 días o más sin jugar</small></div>
      </div>

      <Titulo texto="Ranking de clientes" onCSV={() => descargarCSV(`clientes_${sufijo}`, lista, [
        { clave: "nombre", titulo: "Nombre" }, { clave: "celular", titulo: "Celular" }, { clave: "turnos", titulo: "Turnos" },
        { clave: "cancelados", titulo: "Cancelados" }, { clave: "no_presentados", titulo: "No se presentó" }, { clave: "pct_cancelacion", titulo: "% cancelación" },
        { clave: "gastado", titulo: "Total gastado" }, { clave: (x) => x.ultimo_turno?.slice(0, 10) ?? "", titulo: "Último turno" },
        { clave: "deuda", titulo: "Deuda" }, { clave: (x) => (x.nuevo ? "sí" : "no"), titulo: "Nuevo" }])} />
      <div className="segmentado" role="group" aria-label="Ordenar por" style={{ marginBottom: 10 }}>
        <button aria-pressed={orden === "turnos"} onClick={() => setOrden("turnos")}>Por turnos</button>
        <button aria-pressed={orden === "gastado"} onClick={() => setOrden("gastado")}>Por monto</button>
      </div>
      {lista.length ? (
        <div className="tabla-scroll"><table className="tabla">
          <thead><tr><th>Cliente</th><th className="num-col">Turnos</th><th className="num-col">Gastado</th><th className="num-col">Canc.</th><th className="num-col">No vino</th><th className="num-col">Deuda</th><th>Último</th></tr></thead>
          <tbody>{lista.map((x) => (
            <tr key={x.cliente_id} className="clic" onClick={() => setFicha(x.cliente_id)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setFicha(x.cliente_id)}>
              <td><b>{x.nombre}</b>{x.nuevo ? <span className="insignia ok" style={{ marginLeft: 6 }}>nuevo</span> : null}</td>
              <td className="num-col">{x.turnos}</td><td className="num-col">{pesos(x.gastado)}</td>
              <td className="num-col">{x.cancelados}{x.cancelados ? ` (${pct(x.pct_cancelacion)})` : ""}</td>
              <td className="num-col">{x.no_presentados}</td>
              <td className="num-col" style={{ color: x.deuda ? "var(--peligro)" : undefined }}>{x.deuda ? pesos(x.deuda) : "—"}</td>
              <td>{x.ultimo_turno ? fechaCortaDeInstante(x.ultimo_turno) : "—"}</td>
            </tr>
          ))}</tbody></table></div>
      ) : <div className="vacio">Sin clientes en este período.</div>}
      <p className="mini">Tocá un cliente para ver su ficha.</p>

      <Titulo texto="Dejaron de venir" onCSV={() => descargarCSV("dejaron_de_venir", c.dejaron_de_venir, [
        { clave: "nombre", titulo: "Nombre" }, { clave: "celular", titulo: "Celular" }, { clave: "turnos", titulo: "Turnos jugados" },
        { clave: (x) => x.ultimo_turno.slice(0, 10), titulo: "Último turno" }])} />
      {c.dejaron_de_venir.length ? (
        <div style={{ display: "grid", gap: 6 }}>
          {c.dejaron_de_venir.slice(0, 30).map((x) => {
            const wa = waCliente(x.celular, `¡Hola ${x.nombre.split(" ")[0]}! Hace un tiempo que no te vemos por Villars Padel. ¿Te reservamos un turno? 🎾`);
            return (
              <div key={x.cliente_id} className="pago">
                <span><b>{x.nombre}</b><span className="mini" style={{ display: "block" }}>{x.turnos} turnos · último {fechaCortaDeInstante(x.ultimo_turno)}</span></span>
                {wa ? <a className="btn btn-chico btn-whatsapp" href={wa} target="_blank" rel="noopener">Escribirle</a> : null}
              </div>
            );
          })}
        </div>
      ) : <div className="vacio" style={{ padding: 14 }}>Nadie dejó de venir. 🙌</div>}

      {ficha ? <FichaCliente id={ficha} onCerrar={() => setFicha(null)} /> : null}
    </>
  );
}

type Ficha = {
  nombre: string; celular: string; turnos: number; jugados: number; cancelados: number; no_presentados: number; gastado: number;
  deuda: number; primer_turno: string | null; ultimo_turno: string | null;
  historial: { codigo: string; inicio: string; estado: string; precio: number; cobrado: number; motivo: string | null; tipo: string }[];
};
const ESTADOS: Record<string, string> = { confirmada: "Reservado", jugada: "Jugado", cancelada: "Cancelado", no_presento: "No vino" };

function FichaCliente({ id, onCerrar }: { id: string; onCerrar: () => void }) {
  const { d: f, error } = useDatos<Ficha>("est_cliente", { p_cliente: id });
  const wa = f ? waCliente(f.celular) : "";
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Ficha del cliente">
        {!f ? <Cargando error={error} /> : (
          <>
            <div className="hoja-cabeza">
              <div>
                <h2 style={{ fontSize: 24 }}>{f.nombre}</h2>
                <div className="ayuda" style={{ marginTop: 4 }}>
                  {f.celular ? (wa ? <a href={wa} target="_blank" rel="noopener">{celularLindo(f.celular)}</a> : celularLindo(f.celular)) : "Sin celular"}
                  {f.primer_turno ? ` · cliente desde ${fechaCortaDeInstante(f.primer_turno)}` : ""}
                </div>
              </div>
              <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
            </div>
            <div className="tarjetas-num">
              <div className="num"><small>Jugados</small><b>{f.jugados}</b><small>{f.turnos - f.jugados} reservados a futuro</small></div>
              <div className="num"><small>Total gastado</small><b>{pesos(f.gastado)}</b></div>
              <div className="num"><small>Cancelados</small><b>{f.cancelados}</b></div>
              <div className="num"><small>No vino</small><b>{f.no_presentados}</b></div>
              <div className="num"><small>Deuda</small><b style={{ color: f.deuda ? "var(--peligro)" : undefined }}>{pesos(f.deuda)}</b></div>
              <div className="num"><small>Último turno</small><b style={{ fontSize: 20 }}>{f.ultimo_turno ? fechaCortaDeInstante(f.ultimo_turno) : "—"}</b></div>
            </div>
            <Titulo texto="Historial" onCSV={() => descargarCSV(`cliente_${f.nombre.replace(/\W+/g, "_")}`, f.historial, [
              { clave: (h) => h.inicio.slice(0, 10), titulo: "Fecha" }, { clave: (h) => horaDeInstante(h.inicio), titulo: "Hora" },
              { clave: (h) => ESTADOS[h.estado] ?? h.estado, titulo: "Estado" }, { clave: (h) => (h.motivo ? MOTIVOS[h.motivo] ?? h.motivo : ""), titulo: "Motivo" },
              { clave: "precio", titulo: "Precio" }, { clave: "cobrado", titulo: "Cobrado" }])} />
            <div className="tabla-scroll"><table className="tabla">
              <thead><tr><th>Fecha</th><th>Estado</th><th className="num-col">Precio</th><th className="num-col">Cobrado</th></tr></thead>
              <tbody>{f.historial.map((h) => (
                <tr key={h.codigo}>
                  <td>{fechaCortaDeInstante(h.inicio)} {horaDeInstante(h.inicio)}{h.tipo === "fijo" ? " · fijo" : ""}</td>
                  <td>{ESTADOS[h.estado] ?? h.estado}{h.motivo && h.estado === "cancelada" ? ` (${MOTIVOS[h.motivo] ?? h.motivo})` : ""}</td>
                  <td className="num-col">{pesos(h.precio)}</td>
                  <td className="num-col" style={{ color: h.estado === "jugada" && h.cobrado < h.precio ? "var(--peligro)" : undefined }}>{pesos(h.cobrado)}</td>
                </tr>
              ))}</tbody></table></div>
          </>
        )}
      </div>
    </div>
  );
}

/* ------------------------------ CANCELACIONES ------------------------------ */
function SecCancelaciones({ desde, hasta, sufijo }: { desde: string; hasta: string; sufijo: string }) {
  const { d: c, error } = useDatos<Cancelaciones>("est_cancelaciones", { p_desde: desde, p_hasta: hasta });
  if (!c) return <Cargando error={error} />;
  const motivos = Object.entries(c.por_motivo).sort((a, b) => b[1] - a[1]);
  return (
    <>
      <div className="tarjetas-num">
        <div className="num grande"><small>Cancelaciones</small><b>{c.cancelaciones}</b><small>{pct(c.pct_cancelacion)} de {c.reservas} reservas</small></div>
        <div className="num"><small>Sin contar lluvia</small><b>{c.sin_lluvia}</b><small>{pct(c.pct_sin_lluvia)}</small></div>
        <div className="num"><small>Por lluvia</small><b>{c.por_lluvia}</b><small>seña devuelta</small></div>
        <div className="num"><small>Con menos de 24 h</small><b>{c.menos_24h}</b></div>
        <div className="num"><small>Con 24 h o más</small><b>{c.mas_24h}</b></div>
        <div className="num"><small>No se presentaron</small><b>{c.no_presentados}</b><small>retuvimos {pesos(c.retenido_no_presentados)}</small></div>
      </div>

      <Titulo texto="Por motivo" onCSV={() => descargarCSV(`cancelaciones_por_motivo_${sufijo}`, motivos.map(([k, v]) => ({ motivo: MOTIVOS[k] ?? k, cantidad: v })),
        [{ clave: "motivo", titulo: "Motivo" }, { clave: "cantidad", titulo: "Cancelaciones" }])} />
      <BarrasH datos={motivos.map(([k, v]) => ({ etiqueta: MOTIVOS[k] ?? k, valor: v, texto: String(v) }))} />
      <p className="mini">Quién canceló: cliente {c.por_quien.cliente ?? 0} · club {c.por_quien.club ?? 0}</p>

      <Titulo texto="Plata que no entró" onCSV={() => descargarCSV(`ingresos_perdidos_${sufijo}`, [
        { concepto: "Cancelaciones (sin lluvia)", monto: c.perdido_cancelaciones },
        { concepto: "Cancelaciones por lluvia", monto: c.perdido_lluvia },
        { concepto: "No se presentaron", monto: c.perdido_no_presentados }], [{ clave: "concepto", titulo: "Concepto" }, { clave: "monto", titulo: "Monto" }])} />
      <div className="tarjetas-num">
        <div className="num"><small>Por cancelaciones</small><b>{pesos(c.perdido_cancelaciones)}</b></div>
        <div className="num"><small>Por lluvia</small><b>{pesos(c.perdido_lluvia)}</b></div>
        <div className="num"><small>Por no presentados</small><b>{pesos(c.perdido_no_presentados)}</b></div>
      </div>
      <p className="mini">Perdido = precio del turno − lo que quedó cobrado (la seña retenida).</p>
    </>
  );
}

/* ------------------------------ INGRESOS Y CAJA ------------------------------ */
function SecIngresos({ desde, hasta, sufijo }: { desde: string; hasta: string; sufijo: string }) {
  const largo = (new Date(hasta).getTime() - new Date(desde).getTime()) / 86400000 + 1;
  const [agrupar, setAgrupar] = useState<"dia" | "semana" | "mes">(largo > 62 ? "mes" : largo > 14 ? "semana" : "dia");
  const { d: i, error } = useDatos<Ingresos>("est_ingresos", { p_desde: desde, p_hasta: hasta, p_agrupar: agrupar });
  const { d: caja } = useDatos<Caja[]>("est_caja", {});
  if (!i) return <Cargando error={error} />;
  const etiqueta = (p: string) => (agrupar === "mes" ? `${MESES[Number(p.slice(5, 7)) - 1]}` : fechaCorta(p));
  return (
    <>
      <div className="tarjetas-num">
        <div className="num grande"><small>Total cobrado</small><b>{pesos(i.total)}</b><small>Turnos {pesos(i.turnos)} · Buffet {pesos(i.ventas)}</small></div>
        <div className="num"><small>Transferencia (cuenta)</small><b>{pesos(i.transferencia)}</b><small>Turnos {pesos(i.turnos_transferencia)} · Buffet {pesos(i.ventas_transferencia)}</small></div>
        <div className="num"><small>Efectivo (cajas)</small><b>{pesos(i.efectivo)}</b><small>Turnos {pesos(i.turnos_efectivo)} · Buffet {pesos(i.ventas_efectivo)}</small></div>
        <div className="num"><small>Ticket promedio</small><b>{pesos(i.ticket_promedio)}</b><small>por reserva cobrada</small></div>
        <div className="num"><small>Promedio por día</small><b>{pesos(i.promedio_por_dia)}</b></div>
        <div className="num"><small>Promedio por turno jugado</small><b>{pesos(i.promedio_por_turno)}</b><small>{i.turnos_jugados} turnos jugados</small></div>
      </div>
      {i.turnos_otro ? <p className="mini">Incluye {pesos(i.turnos_otro)} de cobros viejos sin método registrado.</p> : null}
      {i.turnos_sena_fijo ? <p className="mini">Incluye {pesos(i.turnos_sena_fijo)} de turnos fijos que no vinieron, cobrados con su seña en garantía.</p> : null}

      <Titulo texto="Ingresos por período" onCSV={() => descargarCSV(`ingresos_${agrupar}_${sufijo}`, i.serie, [
        { clave: "periodo", titulo: agrupar === "dia" ? "Día" : agrupar === "semana" ? "Semana (lunes)" : "Mes" },
        { clave: (s) => s.transferencia ?? 0, titulo: "Transferencia" }, { clave: (s) => s.efectivo ?? 0, titulo: "Efectivo" },
        { clave: (s) => s.turnos ?? 0, titulo: "Turnos" }, { clave: (s) => s.ventas ?? 0, titulo: "Buffet" }, { clave: "total", titulo: "Total" }])} />
      <div className="segmentado" role="group" aria-label="Agrupar" style={{ marginBottom: 10 }}>
        <button aria-pressed={agrupar === "dia"} onClick={() => setAgrupar("dia")}>Diario</button>
        <button aria-pressed={agrupar === "semana"} onClick={() => setAgrupar("semana")}>Semanal</button>
        <button aria-pressed={agrupar === "mes"} onClick={() => setAgrupar("mes")}>Mensual</button>
      </div>
      <ColumnasIngresos formato={pesos} datos={i.serie.map((s) => ({ etiqueta: etiqueta(s.periodo), transferencia: s.transferencia ?? 0, efectivo: s.efectivo ?? 0 }))} />

      <Titulo texto="Dónde está la plata cobrada" onCSV={() => descargarCSV(`efectivo_por_persona_${sufijo}`, [
        { quien: "Cuenta del club (transferencias)", turnos: i.turnos_transferencia, ventas: i.ventas_transferencia, total: i.transferencia },
        ...i.por_quien.map((q) => ({ quien: `Efectivo · ${nombreQuien(q.quien, q.nombre)}`, turnos: q.turnos ?? 0, ventas: q.ventas ?? 0, total: q.efectivo })),
      ], [{ clave: "quien", titulo: "Dónde" }, { clave: "turnos", titulo: "Turnos" }, { clave: "ventas", titulo: "Buffet" }, { clave: "total", titulo: "Total" }])} />
      <div className="tabla-scroll"><table className="tabla">
        <thead><tr><th>Dónde</th><th className="num-col">Turnos</th><th className="num-col">Buffet</th><th className="num-col">Total</th></tr></thead>
        <tbody>
          <tr><td><b>Cuenta del club</b><span className="mini" style={{ display: "block" }}>todas las transferencias</span></td>
            <td className="num-col">{pesos(i.turnos_transferencia)}</td><td className="num-col">{pesos(i.ventas_transferencia)}</td><td className="num-col"><b>{pesos(i.transferencia)}</b></td></tr>
          {i.por_quien.map((q) => (
            <tr key={q.quien}><td>Efectivo · {nombreQuien(q.quien, q.nombre)}</td><td className="num-col">{pesos(q.turnos ?? 0)}</td><td className="num-col">{pesos(q.ventas ?? 0)}</td><td className="num-col"><b>{pesos(q.efectivo)}</b></td></tr>
          ))}
        </tbody></table></div>
      <p className="mini">Las transferencias van todas a la misma cuenta, no importa quién registró el cobro. El efectivo sí se separa por quién lo cobró.</p>

      <Titulo texto="Efectivo en manos de cada uno (hoy)" onCSV={caja ? () => descargarCSV("caja_por_persona", caja, [
        { clave: (c) => nombreQuien(c.persona, c.nombre), titulo: "Persona" }, { clave: "cobros_turnos", titulo: "Cobros turnos" },
        { clave: "ventas", titulo: "Buffet" }, { clave: "liquidado", titulo: "Liquidado" }, { clave: "saldo", titulo: "Saldo" }]) : undefined} />
      {caja?.length ? (
        <div className="tabla-scroll"><table className="tabla">
          <thead><tr><th>Persona</th><th className="num-col">Saldo</th><th className="num-col">Liquidado</th></tr></thead>
          <tbody>{caja.map((c) => (
            <tr key={c.persona}><td>{nombreQuien(c.persona, c.nombre)}</td><td className="num-col"><b style={{ color: c.saldo > 0 ? "var(--lima)" : undefined }}>{pesos(c.saldo)}</b></td><td className="num-col">{pesos(c.liquidado)}</td></tr>
          ))}</tbody></table></div>
      ) : <div className="vacio" style={{ padding: 14 }}>Nadie tiene efectivo pendiente.</div>}
      <p className="mini">Para registrar que alguien entregó su efectivo: <i>Caja y gastos → Caja → Liquidar</i>.</p>

      <Titulo texto="Ya comprometido (reservas futuras confirmadas)" />
      <div className="tarjetas-num">
        <div className="num"><small>Turnos</small><b>{i.comprometido.turnos}</b></div>
        <div className="num"><small>Valor total</small><b>{pesos(i.comprometido.total)}</b></div>
        <div className="num"><small>Ya cobrado (señas)</small><b>{pesos(i.comprometido.cobrado)}</b></div>
        <div className="num"><small>A cobrar</small><b>{pesos(i.comprometido.a_cobrar)}</b></div>
      </div>

      <Titulo texto={`Deudores · ${pesos(i.deuda_total)}`} onCSV={() => descargarCSV("deudores", i.deudores, [
        { clave: "nombre", titulo: "Nombre" }, { clave: "celular", titulo: "Celular" }, { clave: (d) => d.inicio.slice(0, 10), titulo: "Fecha" },
        { clave: "precio", titulo: "Precio" }, { clave: "cobrado", titulo: "Cobrado" }, { clave: "falta", titulo: "Falta" }])} />
      {i.deudores.length ? (
        <div className="tabla-scroll"><table className="tabla">
          <thead><tr><th>Cliente</th><th>Turno</th><th className="num-col">Falta</th><th /></tr></thead>
          <tbody>{i.deudores.map((d) => {
            const wa = waCliente(d.celular, `¡Hola ${d.nombre.split(" ")[0]}! Te escribimos de Villars Padel: quedó un saldo de ${pesos(d.falta)} del turno del ${fechaCortaDeInstante(d.inicio)}. ¡Gracias!`);
            return (
              <tr key={d.inicio + d.cliente_id}>
                <td>{d.nombre}</td><td>{fechaCortaDeInstante(d.inicio)} {horaDeInstante(d.inicio)}</td>
                <td className="num-col" style={{ color: "var(--peligro)" }}>{pesos(d.falta)}</td>
                <td>{wa ? <a href={wa} target="_blank" rel="noopener" className="link" style={{ fontSize: 13 }}>WhatsApp</a> : null}</td>
              </tr>
            );
          })}</tbody></table></div>
      ) : <div className="vacio" style={{ padding: 14 }}>Nadie debe nada. 🙌</div>}
      <p className="mini">Deudores y comprometido son de siempre: no dependen del período elegido.</p>
    </>
  );
}

/* ------------------------------ RESULTADO ------------------------------ */
function SecResultado({ desde, hasta, sufijo }: { desde: string; hasta: string; sufijo: string }) {
  const { d: r, error } = useDatos<Resultado>("est_resultado", { p_desde: desde, p_hasta: hasta });
  const CATEGORIAS = useNombresCategorias();
  if (!r) return <Cargando error={error} />;
  const cats = Object.entries(r.gastos_por_categoria).sort((a, b) => b[1] - a[1]);
  const res = r.ingresos - r.gastos;
  return (
    <>
      <div className="tarjetas-num">
        <div className="num grande"><small>Resultado del período</small><b style={{ color: res < 0 ? "var(--peligro)" : undefined }}>{pesos(res)}</b><small>Ingresos {pesos(r.ingresos)} − gastos {pesos(r.gastos)}</small></div>
      </div>
      <Equilibrio eq={r.equilibrio} />

      <Titulo texto="Resultado por mes" onCSV={() => descargarCSV(`resultado_por_mes_${sufijo}`, r.meses, [
        { clave: (m) => m.mes.slice(0, 7), titulo: "Mes" }, { clave: "turnos", titulo: "Ingresos turnos" }, { clave: "ventas", titulo: "Ingresos buffet" },
        { clave: "ingresos", titulo: "Ingresos" }, { clave: "gastos", titulo: "Gastos" }, { clave: "resultado", titulo: "Resultado" }, { clave: "costos_fijos", titulo: "Costos fijos" }])} />
      <div className="tabla-scroll"><table className="tabla">
        <thead><tr><th>Mes</th><th className="num-col">Ingresos</th><th className="num-col">Gastos</th><th className="num-col">Resultado</th><th className="num-col">Var.</th></tr></thead>
        <tbody>{r.meses.map((m, k) => {
          const prev = r.meses[k - 1];
          const v = prev && prev.resultado ? ((m.resultado - prev.resultado) / Math.abs(prev.resultado)) * 100 : null;
          return (
            <tr key={m.mes}>
              <td>{MESES[Number(m.mes.slice(5, 7)) - 1]} {m.mes.slice(2, 4)}</td>
              <td className="num-col">{pesos(m.ingresos)}</td><td className="num-col">{pesos(m.gastos)}</td>
              <td className="num-col"><b style={{ color: m.resultado < 0 ? "var(--peligro)" : undefined }}>{pesos(m.resultado)}</b></td>
              <td className="num-col mini">{v === null ? "—" : `${v > 0 ? "▲" : v < 0 ? "▼" : "="} ${Math.abs(v).toLocaleString("es-AR", { maximumFractionDigits: 0 })} %`}</td>
            </tr>
          );
        })}</tbody></table></div>

      <Titulo texto="Gastos por categoría" onCSV={() => descargarCSV(`gastos_por_categoria_${sufijo}`, cats.map(([k, v]) => ({ categoria: CATEGORIAS[k] ?? k, monto: v })),
        [{ clave: "categoria", titulo: "Categoría" }, { clave: "monto", titulo: "Monto" }])} />
      <BarrasH datos={cats.map(([k, v]) => ({ etiqueta: (CATEGORIAS[k] ?? k).slice(0, 6), valor: v, texto: pesos(v), detalle: CATEGORIAS[k] ?? k }))} />
      <p className="mini">Los gastos se cargan en <i>Caja y gastos → Gastos</i>. Los costos fijos sólo se usan para el punto de equilibrio: si pagan el alquiler, cargalo también como gasto.</p>
    </>
  );
}
