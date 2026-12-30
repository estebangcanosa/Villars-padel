"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSocio } from "@/components/admin/Panel";
import { rpc, type Pago, TurnoAdmin, ReservaAdmin, waCliente, mensajeConfirmacion } from "@/lib/admin";
import CampoCupon from "@/components/admin/Cupon";
import { EstadoCobro, HojaCorregir, type ACorregir } from "@/components/admin/CorregirCobro";
import HojaCobro from "@/components/admin/HojaCobro";
import HojaConsumo from "@/components/admin/HojaConsumo";
import HojaCuenta from "@/components/admin/HojaCuenta";
import HojaMas, { type ItemMas } from "@/components/admin/HojaMas";
import { avisar, avisarError, confirmar, pedirMonto } from "@/components/Dialogos";
import { celularLindo, diaCorto, fechaCortaDeInstante, fechaDeInstante, fechaLarga, horaDeInstante, numeroDia, pesos, sumarDias, Turno } from "@/lib/formato";

type Historial = { id: string; tipo: string; estado: string; inicio: string; nombre: string; celular: string; cancelada_por: string | null; precio: number; cobrado: number };
type SinCerrar = { id: string; inicio: string; nombre: string; saldo: number };
type Dia = { fecha: string; turnos: TurnoAdmin[]; historial: Historial[]; sin_cerrar: SinCerrar[] };
type DiaSemana = { fecha: string; turnos: { hora: string; estado: string; tipo: string | null; nombre: string | null; pagado: boolean | null }[] };

export default function Agenda() {
  const [hoy, setHoy] = useState("");
  const [fecha, setFecha] = useState("");
  const [vista, setVista] = useState<"dia" | "semana">("dia");
  const [sena, setSena] = useState(0);
  const [precioBase, setPrecioBase] = useState(0);
  const [verMas, setVerMas] = useState(false); // "⋯" de arriba: bloquear, lluvia
  const [resaltar, setResaltar] = useState("");

  useEffect(() => {
    // Link de una notificación: /admin?fecha=AAAA-MM-DD&reserva=<id> → abre ese día y resalta la reserva.
    const q = new URLSearchParams(window.location.search);
    const fechaLink = /^\d{4}-\d{2}-\d{2}$/.test(q.get("fecha") ?? "") ? q.get("fecha")! : "";
    setResaltar(q.get("reserva") ?? "");
    rpc<{ hoy: string; sena: number; precio_base: number }>("info_publica").then((i) => {
      setHoy(i.hoy); setSena(i.sena); setPrecioBase(i.precio_base); setFecha(fechaLink || i.hoy);
    });
  }, []);

  if (!fecha) return <div className="esqueleto" style={{ height: 300 }} />;
  const paso = vista === "dia" ? 1 : 7;

  return (
    <>
      <div className="cabecera-admin compacta">
        <h1>Agenda</h1>
        <div className="segmentado" role="group" aria-label="Vista">
          <button aria-pressed={vista === "dia"} onClick={() => setVista("dia")}>Día</button>
          <button aria-pressed={vista === "semana"} onClick={() => setVista("semana")}>Semana</button>
        </div>
        {vista === "dia" ? (
          <button type="button" className="btn btn-chico btn-secundario btn-puntos" aria-label="Más acciones del día" aria-haspopup="dialog" onClick={() => setVerMas(true)}>⋯</button>
        ) : null}
      </div>
      <div className="navegar-fecha agenda-fecha">
        <button className="btn-icono" aria-label="Anterior" onClick={() => setFecha(sumarDias(fecha, -paso))}>‹</button>
        <div className="actual">
          {vista === "dia" ? fechaLarga(fecha) : `${diaCorto(fecha)} ${numeroDia(fecha)} al ${diaCorto(sumarDias(fecha, 6))} ${numeroDia(sumarDias(fecha, 6))}`}
        </div>
        {fecha !== hoy ? <button className="link" aria-label="Volver a hoy" onClick={() => setFecha(hoy)}>Hoy</button> : null}
        <button className="btn-icono" aria-label="Siguiente" onClick={() => setFecha(sumarDias(fecha, paso))}>›</button>
      </div>
      {vista === "dia" ? <VistaDia fecha={fecha} hoy={hoy} sena={sena} precioBase={precioBase} resaltar={resaltar} verMas={verMas} onVerMas={setVerMas} /> : <VistaSemana desde={fecha} onElegir={(f) => { setFecha(f); setVista("dia"); }} />}
    </>
  );
}

/* ------------------------------ DÍA ------------------------------ */

// Un horario de hoy que ya pasó y no tiene nada para hacer: va al grupo "Ya pasaron".
// Con saldo, sin cerrar, "No vino" o "Venció sin pagar" queda siempre a la vista.
const sinPendientes = (t: TurnoAdmin, corregibles: Historial[]) => new Date(t.fin).getTime() <= Date.now() && (t.reserva
  ? t.reserva.tipo === "bloqueo" || (t.reserva.estado === "confirmada" && t.reserva.cuenta.saldo <= 0 && !t.reserva.cuenta.sin_cerrar)
  : !corregibles.length);

function VistaDia({ fecha, hoy, sena, precioBase, resaltar = "", verMas, onVerMas }: {
  fecha: string; hoy: string; sena: number; precioBase: number; resaltar?: string; verMas: boolean; onVerMas: (ver: boolean) => void;
}) {
  const [dia, setDia] = useState<Dia | null>(null);
  const [elegidos, setElegidos] = useState<string[]>([]);
  const [cargarEn, setCargarEn] = useState<TurnoAdmin | null>(null);
  const [confirmarTarde, setConfirmarTarde] = useState<Historial | null>(null);
  const [devolverA, setDevolverA] = useState<Historial | null>(null);
  const { esSocio } = useSocio();
  const [error, setError] = useState("");

  const [bloqueando, setBloqueando] = useState(false); // modo "Bloquear turnos": los libres muestran una casilla
  const [abierto, setAbierto] = useState(""); // inicio del único turno desplegado
  const [agrupados, setAgrupados] = useState<Set<string>>(new Set()); // horarios dentro de "Ya pasaron"
  const [verPasados, setVerPasados] = useState(false);
  const [destacado, setDestacado] = useState(""); // turno al que se llegó con un chip o una notificación
  const refAbierto = useRef(abierto);
  refAbierto.current = abierto;
  const refFecha = useRef(fecha);
  refFecha.current = fecha;
  const entrada = useRef(""); // día que ya se acomodó al entrar (abrir el que está en juego, ir a la notificación)
  const refResaltar = useRef(resaltar);

  // Reservas vencidas o marcadas "no vino" de un horario que ya pasó: se corrigen desde el mismo renglón.
  const corregiblesDe = (d: Dia, t: TurnoAdmin) => t.reserva || t.estado !== "pasado" ? [] : d.historial.filter((h) =>
    new Date(h.inicio).getTime() === new Date(t.inicio).getTime()
    && (h.estado === "ausente" || (h.estado === "vencida" && h.tipo !== "partido")));

  const irA = useCallback((id: string) => {
    setDestacado(id);
    setTimeout(() => setDestacado((d) => (d === id ? "" : d)), 2500);
    // Después de que se despliegue el turno.
    setTimeout(() => document.getElementById(`reserva-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  }, []);

  const cargar = useCallback(async () => {
    let d: Dia;
    try { d = await rpc<Dia>("admin_dia", { p_fecha: fecha }); }
    catch (e) { if (refFecha.current === fecha) setError((e as Error).message); return; }
    if (refFecha.current !== fecha) return; // llegó tarde: ya se está mirando otro día
    setDia(d); setError("");
    const alEntrar = entrada.current !== fecha;
    // Al grupo se entra al abrir el día o estando arriba de todo: si no, la lista se correría bajo el dedo.
    if (fecha === hoy && (alEntrar || window.scrollY < 8)) {
      setAgrupados(new Set(d.turnos.filter((t) => t.inicio !== refAbierto.current && sinPendientes(t, corregiblesDe(d, t))).map((t) => t.inicio)));
    }
    if (!alEntrar) return;
    entrada.current = fecha;
    const id = refResaltar.current;
    const buscado = id ? d.turnos.find((t) => t.reserva?.id === id || corregiblesDe(d, t).some((h) => h.id === id)) : undefined;
    const enHistorial = !!id && d.historial.some((h) => h.id === id);
    if (buscado || enHistorial) {
      refResaltar.current = "";
      if (buscado) { setAbierto(buscado.inicio); setVerPasados(true); }
      irA(id);
      return;
    }
    const enJuego = fecha === hoy ? d.turnos.find((t) => t.reserva?.estado === "confirmada" && t.reserva.tipo !== "bloqueo"
      && new Date(t.inicio).getTime() <= Date.now() && Date.now() < new Date(t.fin).getTime()) : undefined;
    if (enJuego) setAbierto(enJuego.inicio);
  }, [fecha, hoy, irA]);

  useEffect(() => {
    setDia(null); setError(""); setElegidos([]); setBloqueando(false); setAbierto(""); setAgrupados(new Set()); setVerPasados(false);
    entrada.current = "";
    cargar();
    // Con una hoja abierta no se recarga: se podría cerrar o cambiar mientras se está cobrando.
    const t = setInterval(() => { if (!document.querySelector(".fondo-modal")) cargar(); }, 30_000);
    return () => clearInterval(t);
  }, [cargar]);

  async function hacer(fn: () => Promise<unknown>) {
    try { await fn(); } catch (e) { avisarError(e); }
    cargar();
  }

  const [verSinCerrar, setVerSinCerrar] = useState(false);
  const [cuentaDe, setCuentaDe] = useState("");
  const [aBloquear, setABloquear] = useState<string[] | null>(null);
  const [lluvia, setLluvia] = useState(false);
  const bloquear = (inicios: string[]) => setABloquear(inicios);

  // Si falla una recarga queda a la vista lo último que se cargó, y se avisa una sola vez.
  const hayDia = !!dia;
  useEffect(() => { if (error && hayDia) avisar(`No se pudo actualizar la agenda. ${error}`, "error"); }, [error, hayDia]);

  if (error && !dia) return <div className="vacio">{error}</div>;
  if (!dia) return <div className="esqueleto" style={{ height: 400 }} />;

  // De cualquier día: se puede estar mirando mañana y quedar una cancha de ayer sin cerrar.
  const n = dia.sin_cerrar.length;
  const chipSinCerrar = n ? (
    <button type="button" className="chip-resumen alerta" onClick={() => setVerSinCerrar(true)}>
      <b>{n}</b> {n === 1 ? "cancha sin cerrar" : "canchas sin cerrar"}
    </button>
  ) : null;
  const hojasSinCerrar = (
    <>
      {verSinCerrar && !cuentaDe ? <HojaSinCerrar lista={dia.sin_cerrar} onElegir={setCuentaDe} onCerrar={() => setVerSinCerrar(false)} /> : null}
      {cuentaDe ? <HojaCuenta reservaId={cuentaDe} onCerrar={() => { setCuentaDe(""); cargar(); }} /> : null}
    </>
  );
  const menuDia = (titulo: string, items: ItemMas[]) => verMas ? (
    <HojaMas titulo={titulo} onCerrar={() => onVerMas(false)} grupos={[{ titulo: "Turnos del día", items }]}>
      {!items.length ? <p className="ayuda">No quedan turnos para bloquear ni suspender este día.</p> : null}
    </HojaMas>
  ) : null;
  if (!dia.turnos.length) {
    return (
      <>
        {chipSinCerrar ? <div className="resumen-dia">{chipSinCerrar}</div> : null}
        <div className="vacio">Este día la cancha está cerrada (ver Precios y horarios).</div>
        {hojasSinCerrar}
        {menuDia(fechaLarga(fecha), [])}
      </>
    );
  }

  async function deshacerAusente(h: Historial) {
    if (await confirmar({ titulo: `¿Deshacer "no vino" de ${h.nombre}?`, texto: "La reserva vuelve a quedar confirmada.", si: "Deshacer \"no vino\"", no: "Dejar como está" }))
      hacer(() => rpc("admin_deshacer_ausente", { p_id: h.id }));
  }
  // Quién tiene hoy el horario de una reserva vencida o ausente (otra reserva o un bloqueo): si está ocupado, no se puede recuperar.
  const ocupadoPor = (h: Historial) => dia.turnos.find((t) => t.reserva && t.reserva.id !== h.id
    && new Date(t.inicio).getTime() <= new Date(h.inicio).getTime() && new Date(h.inicio).getTime() < new Date(t.fin).getTime())?.reserva ?? null;
  const tardeYaPaso = !!confirmarTarde && new Date(confirmarTarde.inicio).getTime() <= Date.now();

  const libres = dia.turnos.filter((t) => t.estado === "libre");

  // Resumen del día en chips: tocar uno lleva al turno correspondiente.
  const reservas = dia.turnos.map((t) => t.reserva).filter((r): r is ReservaAdmin => !!r && r.tipo !== "bloqueo");
  const esperanSena = reservas.filter((r) => r.estado === "pendiente" && r.tipo !== "partido");
  const conSaldo = reservas.filter((r) => r.estado === "confirmada" && r.cuenta.saldo > 0); // turno + consumos
  const faltaCobrar = conSaldo.reduce((a, r) => a + r.cuenta.saldo, 0);
  const proximo = reservas.find((r) => new Date(r.inicio).getTime() > Date.now());
  // Los chips despliegan el turno al que llevan.
  const abrir = (r: ReservaAdmin) => {
    const t = dia.turnos.find((x) => x.reserva?.id === r.id);
    if (t) setAbierto(t.inicio);
    irA(r.id);
  };
  const alternar = (t: TurnoAdmin) => setAbierto((a) => (a === t.inicio ? "" : t.inicio));

  // "Ya pasaron": un turno sale solo del grupo si aparece algo pendiente (salvo que esté desplegado).
  const enGrupo = (t: TurnoAdmin) => agrupados.has(t.inicio) && (t.inicio === abierto || sinPendientes(t, corregiblesDe(dia, t)));
  const pasados = dia.turnos.filter(enGrupo);
  // Una sola lista con claves propias: aunque un turno cambie de lugar no se vuelve a montar (no pierde su hoja).
  const lista = [...(verPasados ? pasados : []), ...dia.turnos.filter((t) => !enGrupo(t))];

  return (
    <>
      {esperanSena.length || faltaCobrar || proximo || chipSinCerrar ? (
        <div className="resumen-dia" role="group" aria-label="Resumen del día">
          {chipSinCerrar}
          {esperanSena.length ? (
            <button type="button" className="chip-resumen alerta" onClick={() => abrir(esperanSena[0])}>
              <b>{esperanSena.length}</b> {esperanSena.length === 1 ? "espera seña" : "esperan seña"}
            </button>
          ) : null}
          {faltaCobrar ? (
            <button type="button" className="chip-resumen debe" onClick={() => abrir(conSaldo[0])}>
              Falta cobrar <b>{pesos(faltaCobrar)}</b>
            </button>
          ) : null}
          {proximo ? (
            <button type="button" className="chip-resumen" onClick={() => abrir(proximo)}>
              Próximo turno <b>{horaDeInstante(proximo.inicio)}</b>
            </button>
          ) : null}
        </div>
      ) : null}
      {bloqueando ? <p className="ayuda" style={{ margin: "0 0 8px" }}>Tocá los turnos libres que querés bloquear.</p> : null}

      <div className="lista-turnos">
        {pasados.length ? (
          <button type="button" className="turno-admin turno-renglon ya-pasaron" aria-expanded={verPasados}
            onClick={() => { if (verPasados && pasados.some((t) => t.inicio === abierto)) setAbierto(""); setVerPasados(!verPasados); }}>
            <span className="turno-quien">Ya pasaron ({pasados.length})</span>
            <span className="flecha" aria-hidden="true">›</span>
          </button>
        ) : null}
        {lista.map((t) => (
          <TarjetaTurno
            key={t.inicio}
            t={t}
            precioBase={precioBase}
            abierto={abierto === t.inicio}
            onAlternar={() => alternar(t)}
            bloqueando={bloqueando}
            elegido={elegidos.includes(t.inicio)}
            onElegir={() => setElegidos((e) => (e.includes(t.inicio) ? e.filter((x) => x !== t.inicio) : [...e, t.inicio]))}
            onCargar={() => setCargarEn(t)}
            corregibles={corregiblesDe(dia, t)}
            onCorregir={(h) => (h.estado === "ausente" ? deshacerAusente(h) : setConfirmarTarde(h))}
            hacer={hacer}
            resaltada={!!destacado && t.reserva?.id === destacado}
          />
        ))}
      </div>

      {dia.historial.length ? (
        <details style={{ marginTop: 8 }} open={!!resaltar && dia.historial.some((h) => h.id === resaltar)}>
          <summary className="mini" style={{ cursor: "pointer", padding: "13px 0" }}>Canceladas, vencidas y ausentes de este día ({dia.historial.length})</summary>
          <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
            {dia.historial.map((h) => {
              const otra = h.estado === "vencida" || h.estado === "ausente" ? ocupadoPor(h) : null;
              return (
              <div key={h.id} id={`reserva-${h.id}`} className={`caja ${h.id === destacado ? "resaltada" : ""}`} style={{ padding: 12 }}>
                <span className={`insignia ${h.estado === "ausente" ? "debe" : ""}`}>
                  {h.estado === "vencida" ? "Venció sin pagar" : h.estado === "ausente" ? "No vino" : "Cancelada"}
                </span>
                <b>{horaDeInstante(h.inicio)}</b> · {h.nombre} {h.celular ? <span className="mini">· {celularLindo(h.celular)}</span> : null}
                {h.cancelada_por ? <div className="mini">Canceló: {h.cancelada_por}</div> : null}
                {h.estado === "ausente" ? <div className="mini">Se quedó con lo cobrado: {pesos(h.cobrado)}. No se le reclama el resto.</div> : null}
                {h.estado === "cancelada" && h.cobrado > 0 ? <div className="mini">Cobrado sin devolver: <b>{pesos(h.cobrado)}</b> (cuenta como ingreso)</div> : null}
                {h.estado === "cancelada" && h.cobrado === 0 && h.precio > 0 ? <div className="mini">Sin plata retenida.</div> : null}
                {otra ? <div className="mini">{otra.tipo === "bloqueo" ? "Ese horario está bloqueado" : <>Ese horario ya lo tiene <b>{otra.nombre}</b></>}: no se puede recuperar.</div> : null}
                {(h.estado === "ausente" && (!otra || (h.cobrado > 0 && esSocio))) || (h.estado === "cancelada" && h.cobrado > 0 && esSocio) ? (
                  <div className="acciones" style={{ marginTop: 8 }}>
                    {h.estado === "ausente" && !otra ? (
                      <button className="btn btn-chico btn-secundario" onClick={() => deshacerAusente(h)}>Deshacer</button>
                    ) : null}
                    {h.cobrado > 0 && esSocio ? (
                      <button className="btn btn-chico btn-secundario" onClick={() => setDevolverA(h)}>Registrar devolución</button>
                    ) : null}
                  </div>
                ) : null}
                {h.estado === "vencida" && !otra ? (
                  <div className="acciones" style={{ marginTop: 8 }}>
                    <button className="btn btn-chico" onClick={() => setConfirmarTarde(h)}>Confirmar igual</button>
                  </div>
                ) : null}
              </div>
              );
            })}
          </div>
        </details>
      ) : null}

      {bloqueando ? (
        <div className="barra-accion">
          <span>{elegidos.length} {elegidos.length === 1 ? "elegido" : "elegidos"}</span>
          <span style={{ display: "flex", gap: 6 }}>
            {elegidos.length ? <button className="btn btn-chico btn-secundario" onClick={() => setElegidos([])}>Soltar</button> : null}
            <button className="btn btn-chico btn-secundario" onClick={() => { setBloqueando(false); setElegidos([]); }}>Listo</button>
            <button className="btn btn-chico" disabled={!elegidos.length} onClick={() => bloquear(elegidos)}>Bloquear</button>
          </span>
        </div>
      ) : null}

      {menuDia(fechaLarga(fecha), [
        ...(libres.length ? [
          { texto: "Bloquear turnos", ayuda: `Elegís cuáles · ${libres.length} ${libres.length === 1 ? "libre" : "libres"}`, accion: () => { setBloqueando(true); setAbierto(""); } },
          { texto: "Bloquear todo el día", ayuda: "Todos los que quedan libres", accion: () => bloquear(libres.map((t) => t.inicio)) },
        ] : []),
        ...(dia.turnos.some((t) => t.reserva || t.estado === "libre") ? [{ texto: "🌧️ Lluvia", ayuda: "Suspender los turnos y devolver lo cobrado", accion: () => setLluvia(true) }] : []),
      ])}

      {confirmarTarde ? (
        <HojaCobro
          titulo={`Confirmar a ${confirmarTarde.nombre}`}
          bajada={tardeYaPaso
            ? `El turno de las ${horaDeInstante(confirmarTarde.inicio)} ya pasó: queda como jugado. Precio ${pesos(confirmarTarde.precio)}.`
            : "Pagó tarde: se confirma si el turno sigue libre."}
          sugerido={tardeYaPaso ? confirmarTarde.precio : sena}
          permitirCero
          onCerrar={() => setConfirmarTarde(null)}
          onGuardar={async (monto, metodo, nota) => {
            await rpc("admin_confirmar", { p_id: confirmarTarde.id, p_cobrado: monto, p_metodo: metodo, p_nota: nota });
            setConfirmarTarde(null); cargar();
          }}
        />
      ) : null}

      {aBloquear ? (
        <HojaBloquear inicios={aBloquear} onCerrar={() => setABloquear(null)}
          onListo={() => { setABloquear(null); setElegidos([]); setBloqueando(false); cargar(); }} />
      ) : null}
      {lluvia ? <HojaLluvia fecha={fecha} turnos={dia.turnos} onCerrar={() => setLluvia(false)} onListo={() => { setLluvia(false); cargar(); }} /> : null}

      {devolverA ? (
        <HojaCobro
          titulo={`Devolución a ${devolverA.nombre}`}
          bajada={`Cobrado: ${pesos(devolverA.cobrado)}. Se descuenta de los ingresos.`}
          sugerido={devolverA.cobrado}
          etiquetaMonto="Monto devuelto"
          etiquetaMetodo="Cómo se devolvió"
          onCerrar={() => setDevolverA(null)}
          onGuardar={async (monto, metodo, nota) => {
            await rpc("admin_registrar_devolucion", { p_reserva: devolverA.id, p_monto: monto, p_metodo: metodo, p_nota: nota });
            setDevolverA(null); cargar();
          }}
        />
      ) : null}

      {hojasSinCerrar}

      {cargarEn ? <CargarReserva t={cargarEn} sena={sena} onCerrar={() => setCargarEn(null)} onListo={() => { setCargarEn(null); cargar(); }} /> : null}
    </>
  );
}

const minutosPara = (iso: string | null) => (iso ? Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 60000)) : 0);

// El único estado que se ve con el turno cerrado: el más urgente.
function estadoTurno(r: ReservaAdmin): { texto: string; clase: string } {
  const { saldo, estado, sin_cerrar } = r.cuenta;
  if (r.estado === "pendiente") {
    return r.tipo === "partido" ? { texto: "Busca jugadores", clase: "alerta" }
      : { texto: `Esperando seña\u00a0· ${minutosPara(r.vence_at)}\u00a0min`, clase: "alerta" };
  }
  if (saldo > 0 && estado !== "cerrada") {
    // Todavía no se jugó y no pagó nada: no es una deuda.
    const sinPagos = new Date(r.inicio).getTime() > Date.now() && r.cobrado <= 0 && r.cuenta.consumos <= 0;
    return sinPagos ? { texto: `A cobrar ${pesos(saldo)}`, clase: "" } : { texto: `Debe ${pesos(saldo)}`, clase: "debe" };
  }
  if (sin_cerrar) return { texto: "Sin cerrar", clase: "alerta" };
  if (estado === "cerrada") return saldo > 0 ? { texto: "Cerrada con deuda", clase: "debe" } : { texto: "Cerrada ✓", clase: "ok" };
  return { texto: r.precio === 0 ? "Gratis" : "Pagado", clase: "ok" };
}

// Un horario de la agenda en un renglón. Los reservados y bloqueados se despliegan al tocarlos (uno por vez).
function TarjetaTurno({ t, precioBase, abierto, onAlternar, bloqueando, elegido, onElegir, onCargar, corregibles, onCorregir, hacer, resaltada }: {
  t: TurnoAdmin; precioBase: number; abierto: boolean; onAlternar: () => void;
  bloqueando: boolean; elegido: boolean; onElegir: () => void; onCargar: () => void;
  corregibles: Historial[]; onCorregir: (h: Historial) => void; hacer: (fn: () => Promise<unknown>) => void;
  resaltada: boolean;
}) {
  const r = t.reserva;
  const clase = r ? (r.tipo === "bloqueo" ? "bloqueo" : r.estado === "pendiente" ? "pendiente" : r.tipo) : t.estado;

  if (!r && !corregibles.length) {
    const libre = t.estado === "libre";
    const cuerpo = (
      <>
        <span className="hora">{t.hora}</span>
        <span className="turno-quien">
          {libre ? "Libre" : "Libre (ya pasó)"}
          {libre && t.precio !== precioBase ? <small>{pesos(t.precio)}</small> : null}
        </span>
      </>
    );
    if (libre && bloqueando) {
      return (
        <label className={`turno-admin turno-renglon libre ${elegido ? "elegido" : ""}`}>
          {cuerpo}
          <input type="checkbox" checked={elegido} onChange={onElegir} aria-label={`Elegir ${t.hora} para bloquear`} />
        </label>
      );
    }
    return (
      <div className={`turno-admin turno-renglon ${clase}`}>
        {cuerpo}
        {libre ? <button className="btn btn-chico btn-azul" aria-label={`Reservar a las ${t.hora}`} onClick={onCargar}>+ Reserva</button>
          : <button className="btn btn-chico btn-secundario" aria-label={`Cargar turno alquilado de las ${t.hora}`} onClick={onCargar}>+ Turno alquilado</button>}
      </div>
    );
  }

  const bloqueo = r?.tipo === "bloqueo";
  const h = corregibles[0];
  const nombre = bloqueo ? r.nombre || "Bloqueado" : r ? r.nombre : h.nombre;
  const etiqueta = bloqueo ? (r.nombre ? "Bloqueado" : "") : r?.tipo === "fijo" ? "Fijo" : r?.tipo === "partido" && !/^partido/i.test(r.nombre) ? "Partido" : "";
  const estado = bloqueo ? null : r ? estadoTurno(r)
    : h.estado === "ausente" ? { texto: "No vino", clase: "debe" } : { texto: "Venció sin pagar", clase: "alerta" };
  const idDetalle = `detalle-${t.hora.replace(":", "")}`;
  return (
    <div id={r ? `reserva-${r.id}` : undefined} className={`turno-admin ${clase} ${resaltada ? "resaltada" : ""}`}>
      <button type="button" className="turno-renglon" aria-expanded={abierto} aria-controls={abierto ? idDetalle : undefined} onClick={onAlternar}>
        <span className="hora">{t.hora}</span>
        <span className="turno-quien"><b>{nombre}</b>{etiqueta ? <small>{etiqueta}</small> : null}</span>
        {estado ? <span className={`turno-estado ${estado.clase}`}>{estado.texto}</span> : null}
        <span className="flecha" aria-hidden="true">›</span>
      </button>
      {abierto ? (
        <div className="turno-detalle" id={idDetalle}>
          {bloqueo ? (
            <>
              <div className="mini">Hasta las {t.hora_fin}</div>
              <div className="acciones"><button className="btn btn-chico btn-secundario" onClick={() => hacer(() => rpc("admin_cancelar", { p_id: r.id }))}>Desbloquear</button></div>
            </>
          ) : r ? <DetalleReserva r={r} horaFin={t.hora_fin} hacer={hacer} /> : (
            <>
              {corregibles.map((x, i) => (
                <div key={x.id} className="corregible">
                  <span className="mini">{i ? <b>{x.nombre} · {x.estado === "ausente" ? "No vino" : "Venció sin pagar"}</b> : "Figura como no jugado."}{x.celular ? ` ${celularLindo(x.celular)}` : ""}</span>
                  <button className="btn btn-chico" onClick={() => onCorregir(x)}>{x.estado === "ausente" ? "Sí vino" : "Se jugó"}</button>
                </div>
              ))}
              <div className="acciones"><button className="btn btn-chico btn-secundario" onClick={onCargar}>+ Cargar turno alquilado</button></div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

// Canchas terminadas que falta cerrar, también las de otros días. Tocar una abre su cuenta.
function HojaSinCerrar({ lista, onElegir, onCerrar }: { lista: SinCerrar[]; onElegir: (id: string) => void; onCerrar: () => void }) {
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" role="dialog" aria-modal="true" aria-labelledby="sc-titulo" onClick={(e) => e.stopPropagation()}>
        <div className="hoja-cabeza">
          <h2 id="sc-titulo" style={{ fontSize: 22 }}>Canchas sin cerrar</h2>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        {!lista.length ? <div className="vacio">Están todas cerradas. 🙌</div> : null}
        <div style={{ display: "grid", gap: 8 }}>
          {lista.map((x) => (
            <button key={x.id} type="button" className="opcion-turno" onClick={() => onElegir(x.id)}>
              <span><b>{fechaCortaDeInstante(x.inicio)} {horaDeInstante(x.inicio)}</b> · {x.nombre}</span>
              {x.saldo ? <b style={{ color: "var(--peligro)" }}>{pesos(x.saldo)}</b> : <span className="insignia ok">Pagado</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

const METODOS: Record<string, string> = { efectivo: "Efectivo", transferencia: "Transferencia", otro: "Otro", sena_fijo: "Seña del fijo" };

function DetalleReserva({ r, horaFin, hacer }: { r: ReservaAdmin; horaFin: string; hacer: (fn: () => Promise<unknown>) => void }) {
  const { esSocio } = useSocio();
  const [hoja, setHoja] = useState<"confirmar" | "cobrar" | "sena" | "devolver" | null>(null);
  const [cancelando, setCancelando] = useState(false);
  const [moviendo, setMoviendo] = useState(false);
  const [conCupon, setConCupon] = useState(false);
  const [verCuenta, setVerCuenta] = useState(false);
  const [conConsumo, setConConsumo] = useState(false);
  const empezo = new Date(r.inicio).getTime() <= Date.now();
  const termino = new Date(r.fin).getTime() <= Date.now();
  const { saldo, consumos, sin_cerrar: sinCerrar } = r.cuenta;
  const cerrada = r.cuenta.estado === "cerrada";
  const admiteConsumos = r.estado === "confirmada" && !cerrada;
  const [verPagos, setVerPagos] = useState(false);
  const [verSenas, setVerSenas] = useState(false);
  const [corrigiendo, setCorrigiendo] = useState<ACorregir | null>(null);
  const senas = r.senas ?? [];
  const corregir = (tipo: "turno" | "sena_fijo", p: Pago) => setCorrigiendo({ ...p, tipo, detalle: r.nombre });
  const [verMas, setVerMas] = useState(false);
  const wa = waCliente(r.celular, r.estado === "confirmada" && r.tipo === "cliente" ? mensajeConfirmacion(r) : "");
  const falta = Math.max(0, r.precio - r.cobrado);
  const sobra = Math.max(0, r.cobrado - r.precio); // pagó de más (ej. se aplicó un cupón después de cobrar)
  const gratis = r.precio === 0;
  const venceEn = minutosPara(r.vence_at);

  async function cambiarPrecio() {
    const n = await pedirMonto({
      titulo: `Precio del turno de ${r.nombre}`,
      texto: `Hoy cuesta ${pesos(r.precio)}${r.cobrado ? ` · ya pagó ${pesos(r.cobrado)}` : ""}.`,
      etiqueta: "Nuevo precio",
      valor: r.precio,
      si: "Guardar precio",
      no: "No cambiar el precio",
      gratis: true,
    });
    if (n === null) return;
    hacer(() => rpc("admin_cambiar_precio", { p_id: r.id, p_precio: n }));
  }

  // Con el turno pagado por completo no se ofrece (en los gratis sí: no hay nada que abonar).
  const puedeNoVino = r.estado === "confirmada" && empezo && (gratis || falta > 0);
  async function noVino() {
    const garantia = r.tipo === "fijo" ? Math.min(r.sena_fijo ?? 0, Math.max(r.precio - r.cobrado, 0)) : 0;
    const cobrado = r.cobrado > 0 ? `Se queda con lo cobrado (${pesos(r.cobrado)}) y no se le reclama el resto.` : "No se le reclama nada.";
    let usar = false;
    if (garantia > 0) {
      // Una sola hoja: los dos botones marcan "no vino"; la × no hace nada.
      const eleccion = await confirmar({
        titulo: `Marcar que ${r.nombre} no vino`,
        texto: `Tiene una seña en garantía de ${pesos(garantia)}.\n• Usar la seña: este turno queda cobrado con ella y el fijo va a tener que reponerla.\n• No tocar la seña: sigue guardada. ${cobrado}\n\nSi vino, cerrá con la ×.`,
        si: "Usar la seña", no: "No tocar la seña",
      });
      if (eleccion === null) return;
      usar = eleccion;
    } else if (!(await confirmar({ titulo: `¿${r.nombre} no vino?`, texto: cobrado, si: "Marcar que no vino", no: "Vino, dejar como está" }))) return;
    hacer(async () => {
      if (usar) await rpc("admin_usar_sena_fijo", { p_reserva: r.id });
      await rpc("admin_marcar_ausente", { p_id: r.id });
    });
  }

  return (
    <>
      <div className="turno-datos">
        {r.celular ? <><span>{wa ? <a href={wa} target="_blank" rel="noopener">{celularLindo(r.celular)}</a> : celularLindo(r.celular)}</span> · </> : null}
        <span>hasta las {horaFin}</span>
        {r.cupon ? <> · <span>Cupón {r.cupon} −{pesos(r.descuento)}</span></> : null}
      </div>
      {r.nota ? <div className="turno-datos">📝 {r.nota}</div> : null}
      <div className="turno-datos">
        {r.estado === "pendiente"
          ? r.tipo === "partido"
            ? `Turno ${pesos(r.precio)} · si no se completa se libera en ${venceEn >= 120 ? Math.round(venceEn / 60) + " h" : venceEn + " min"}`
            : `Seña ${pesos(r.sena)} · turno ${pesos(r.precio)}`
          : `${gratis ? "Turno gratis" : `Cobrado ${pesos(r.cobrado)} de ${pesos(r.precio)}`}${consumos ? ` · Consumos ${pesos(consumos)}` : ""}`}
      </div>
      {r.tipo === "partido" ? <a className="link link-renglon" href={`/admin/partidos?fecha=${fechaDeInstante(r.inicio)}`}>Ver jugadores</a> : null}
      {r.tipo === "fijo" && r.sena_fijo_acordada && !((r.sena_fijo ?? 0) > 0) ? (
        <div className="turno-datos con-boton">
          <span className="insignia debe">Seña pendiente {pesos(r.sena_fijo_acordada)}</span>
          <button className="link link-renglon" onClick={() => setHoja("sena")}>Registrar seña</button>
        </div>
      ) : null}
      {verSenas && senas.length ? (
        <div className="lista-pagos">
          <div className="lista-pagos-titulo"><b>Señas cobradas</b><button className="link link-renglon" onClick={() => setVerSenas(false)}>Ocultar</button></div>
          {senas.map((p) => <FilaCobro key={p.id} p={p} onCorregir={() => corregir("sena_fijo", p)} />)}
        </div>
      ) : null}

      {verPagos && r.pagos?.length ? (
        <div className="lista-pagos">
          <div className="lista-pagos-titulo"><b>Cobros</b><button className="link link-renglon" onClick={() => setVerPagos(false)}>Ocultar</button></div>
          {r.pagos.map((p) => (
            <FilaCobro key={p.id} p={p} onCorregir={() => corregir("turno", p)}>
              {esSocio ? (
                <button className="link" style={{ color: "var(--peligro)", fontSize: 13 }} onClick={async () => {
                  const dev = p.monto < 0;
                  if (await confirmar({
                    titulo: dev ? `¿Anular la devolución de ${pesos(-p.monto)}?` : `¿Anular el cobro de ${pesos(p.monto)}?`,
                    texto: `${METODOS[p.metodo] ?? p.metodo} · ${fechaCortaDeInstante(p.creado_at)} ${horaDeInstante(p.creado_at)}. ${dev ? "Se vuelve a contar como cobrado." : "Deja de contar como cobrado y se suma a lo que falta."}${p.junto_con ? ` Los consumos que se cobraron en el mismo momento (${pesos(p.junto_con)}) siguen cobrados.` : ""} Queda registrado en Cambios.`,
                    si: dev ? "Anular devolución" : "Anular cobro", no: "No anular", peligro: true,
                  })) hacer(() => rpc("admin_anular_pago", { p_pago: p.id }));
                }}>Anular</button>
              ) : null}
            </FilaCobro>
          ))}
        </div>
      ) : null}

      {(() => {
        // Una sola acción principal según el estado; el resto va en la hoja "Más".
        const principal =
          r.estado === "pendiente" && r.tipo !== "partido" ? { texto: "Confirmar pago", accion: () => setHoja("confirmar") }
          : r.estado === "confirmada" && saldo > 0 && (empezo || falta === 0) ? { texto: "Ver cuenta", accion: () => setVerCuenta(true) }
          : r.estado === "confirmada" && falta > 0 ? { texto: "Registrar cobro", accion: () => setHoja("cobrar") }
          : sinCerrar ? { texto: "Cerrar cancha", accion: () => setVerCuenta(true) }
          : puedeNoVino && !cerrada ? { texto: "No vino", accion: noVino }
          : null;
        // En turnos viejos ya pasados "+ Consumo" queda en "Más".
        const conBoton = admiteConsumos && (!termino || sinCerrar);
        return (
          <div className="acciones acciones-turno">
            {principal ? <button className="btn principal" onClick={principal.accion}>{principal.texto}</button> : null}
            {conBoton ? <button className="btn btn-secundario btn-consumo" onClick={() => setConConsumo(true)} aria-haspopup="dialog">+ Consumo</button> : null}
            <button className="btn btn-secundario btn-mas" onClick={() => setVerMas(true)} aria-haspopup="dialog">⋯ Más</button>
          </div>
        );
      })()}

      {verMas ? (
        <HojaMas
          titulo={`${horaDeInstante(r.inicio)} · ${r.nombre}`}
          onCerrar={() => setVerMas(false)}
          grupos={[
            { titulo: "Cobros", items: [
              r.estado === "confirmada" ? { texto: "Ver cuenta", accion: () => setVerCuenta(true) } : null,
              r.estado === "confirmada" && falta > 0 && empezo ? { texto: "Registrar cobro del turno", accion: () => setHoja("cobrar") } : null,
              admiteConsumos ? { texto: "+ Consumo", accion: () => setConConsumo(true) } : null,
              r.pagos?.length ? { texto: verPagos ? "Ocultar cobros" : `Ver cobros (${r.pagos.length})`, accion: () => setVerPagos(!verPagos) } : null,
              r.tipo === "fijo" && r.sena_fijo_acordada && (r.sena_fijo ?? 0) > 0
                ? { texto: `Seña en garantía ${pesos(r.sena_fijo ?? 0)}`, ayuda: "Ya está cobrada. No se descuenta: abona el turno completo." } : null,
              r.tipo === "fijo" && senas.length ? { texto: verSenas ? "Ocultar señas cobradas" : `Ver señas cobradas (${senas.length})`, accion: () => setVerSenas(!verSenas) } : null,
              esSocio && sobra > 0 ? { texto: `Devolver ${pesos(sobra)}`, accion: () => setHoja("devolver") } : null,
            ] },
            { titulo: "Turno", items: [
              // "No vino" sólo aparece acá cuando no es la acción principal (ej. falta cobrar)
              puedeNoVino && (saldo > 0 || sinCerrar || cerrada) ? { texto: "No vino", accion: noVino } : null,
              esSocio ? { texto: "Cambiar precio", accion: cambiarPrecio } : null,
              (r.tipo === "cliente" || r.tipo === "fijo") && !r.cupon && r.precio > 0 ? { texto: "Aplicar cupón", accion: () => setConCupon(true) } : null,
              r.cupon ? { texto: `Quitar cupón ${r.cupon}`, accion: async () => {
                if (await confirmar({ titulo: `¿Quitar el cupón ${r.cupon}?`, texto: `El turno vuelve a costar ${pesos(r.precio + r.descuento)}.`, si: "Quitar cupón", no: "Dejar el cupón" }))
                  hacer(() => rpc("admin_quitar_cupon", { p_reserva: r.id }));
              } } : null,
              esSocio && !empezo ? { texto: "Cambiar fecha/hora", accion: () => setMoviendo(true) } : null,
            ] },
            { titulo: "Contacto", items: [
              wa && r.estado === "confirmada" && r.tipo === "cliente" ? { texto: "Avisar por WhatsApp", href: wa } : null,
            ] },
          ]}
          peligro={{ texto: r.tipo === "fijo" ? "Liberar esta fecha" : "Cancelar turno", accion: () => setCancelando(true) }}
        />
      ) : null}

      {verCuenta ? <HojaCuenta reservaId={r.id} onCerrar={() => { setVerCuenta(false); hacer(async () => {}); }} /> : null}
      {conConsumo ? <HojaConsumo turno={r} onCerrar={() => setConConsumo(false)} onListo={() => { setConConsumo(false); hacer(async () => {}); }} /> : null}

      {corrigiendo ? (
        <HojaCorregir c={corrigiendo} onCerrar={() => setCorrigiendo(null)}
          onListo={() => { setCorrigiendo(null); hacer(async () => {}); }} />
      ) : null}

      {conCupon ? <HojaCupon r={r} onCerrar={() => setConCupon(false)} onListo={() => { setConCupon(false); hacer(async () => {}); }} /> : null}

      {moviendo ? <HojaReprogramar r={r} onCerrar={() => setMoviendo(false)} onListo={() => { setMoviendo(false); hacer(async () => {}); }} /> : null}

      {cancelando ? (
        <HojaCancelar r={r} esSocio={esSocio} onCerrar={() => setCancelando(false)}
          onListo={() => { setCancelando(false); hacer(async () => {}); }} />
      ) : null}

      {hoja === "sena" ? (
        <HojaCobro
          titulo={`Seña en garantía de ${r.nombre}`}
          bajada="Queda guardada mientras dure el turno fijo. No se descuenta de cada turno."
          sugerido={r.sena_fijo_acordada ?? 0}
          etiquetaMonto="Monto de la seña"
          onCerrar={() => setHoja(null)}
          onGuardar={async (monto, metodo, nota) => {
            await rpc("admin_sena_fijo", { p_fijo: r.turno_fijo_id, p_tipo: "cobro", p_monto: monto, p_metodo: metodo, p_nota: nota });
            setHoja(null);
            hacer(async () => {});
          }}
        />
      ) : null}
      {hoja === "devolver" ? (
        <HojaCobro
          titulo={`Devolución a ${r.nombre}`}
          bajada={`Pagó ${pesos(r.cobrado)} y el turno cuesta ${pesos(r.precio)}`}
          sugerido={sobra}
          etiquetaMonto="Monto devuelto"
          etiquetaMetodo="Cómo se devolvió"
          onCerrar={() => setHoja(null)}
          onGuardar={async (monto, metodo, nota) => {
            await rpc("admin_registrar_devolucion", { p_reserva: r.id, p_monto: monto, p_metodo: metodo, p_nota: nota });
            setHoja(null);
            hacer(async () => {});
          }}
        />
      ) : null}
      {hoja === "confirmar" || hoja === "cobrar" ? (
        <HojaCobro
          titulo={hoja === "confirmar" ? `Confirmar a ${r.nombre}` : `Cobro de ${r.nombre}`}
          bajada={hoja === "confirmar" ? `Seña sugerida ${pesos(r.sena)} · turno ${pesos(r.precio)}` : `Falta ${pesos(falta)} de ${pesos(r.precio)}`}
          sugerido={hoja === "confirmar" ? r.sena : falta}
          metodoInicial={hoja === "confirmar" ? "transferencia" : "efectivo"}
          permitirCero={hoja === "confirmar"}
          onCerrar={() => setHoja(null)}
          onGuardar={async (monto, metodo, nota) => {
            if (hoja === "confirmar") await rpc("admin_confirmar", { p_id: r.id, p_cobrado: monto, p_metodo: metodo, p_nota: nota });
            else await rpc("admin_registrar_pago", { p_reserva: r.id, p_monto: monto, p_metodo: metodo, p_nota: nota });
            setHoja(null);
            hacer(async () => {});
          }}
        />
      ) : null}
    </>
  );
}

// Un cobro (o seña de un fijo) en las listas de la tarjeta. children = más acciones (ej. Anular).
function FilaCobro({ p, onCorregir, children }: { p: Pago; onCorregir: () => void; children?: React.ReactNode }) {
  const quien = p.cobrado_por.split("@")[0] || "—";
  return (
    <div className="pago">
      <span>
        {p.monto < 0 ? <span className="insignia debe">Devolución</span> : null}
        {p.por_confirmar ? <span className="insignia pendiente" title="La cargó un empleado: confirmala en Caja y gastos">Transferencia por confirmar</span> : null}
        <b>{pesos(Math.abs(p.monto))}</b> · {METODOS[p.metodo] ?? p.metodo}
        <span className="mini" style={{ display: "block" }}>
          {p.metodo === "efectivo" ? `cobró ${quien}` : p.metodo === "transferencia" ? `a la cuenta del club · registró ${quien}` : `registró ${quien}`} · {fechaCortaDeInstante(p.creado_at)} {horaDeInstante(p.creado_at)}{p.nota ? ` · ${p.nota}` : ""}
        </span>
        <EstadoCobro c={p} />
      </span>
      <span style={{ display: "flex", gap: 14, flexShrink: 0 }}>
        {p.puede_corregir ? <button className="link" style={{ fontSize: 13 }} onClick={onCorregir}>Corregir</button> : null}
        {children}
      </span>
    </div>
  );
}

function HojaCupon({ r, onCerrar, onListo }: { r: ReservaAdmin; onCerrar: () => void; onListo: () => void }) {
  const [error, setError] = useState("");
  const [ocupado, setOcupado] = useState(false);
  async function aplicar(codigo: string) {
    setError(""); setOcupado(true);
    try {
      const res = await rpc<{ descuento: number; precio: number; a_devolver: number }>("admin_aplicar_cupon", { p_reserva: r.id, p_codigo: codigo });
      avisar(`✓ Descuento de ${pesos(res.descuento)}. El turno ahora cuesta ${pesos(res.precio)}.` +
        (res.a_devolver > 0 ? `\nYa había pagado ${pesos(r.cobrado)}: hay que devolverle ${pesos(res.a_devolver)}. Un socio lo registra con "Devolver".` : ""),
        res.a_devolver > 0 ? "importante" : "ok");
      onListo();
    } catch (e) { setError((e as Error).message); setOcupado(false); }
  }
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()}>
        <div className="hoja-cabeza">
          <div>
            <h2 style={{ fontSize: 22 }}>Cupón para {r.nombre}</h2>
            <div className="ayuda">Turno {pesos(r.precio)}{r.cobrado ? ` · pagó ${pesos(r.cobrado)}` : ""}</div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <CampoCupon ambito="turnos" onAplicar={aplicar} ocupado={ocupado} error={error} />
        <p className="ayuda">Los límites del cupón (usos, por persona, vencimiento) se controlan solos. Los cupones de clientes cuentan por el celular de la reserva.</p>
      </div>
    </div>
  );
}

const MOTIVOS_CANCELACION = [
  { v: "cliente", t: "Lo pidió el cliente" },
  { v: "club", t: "Decisión del club" },
  { v: "lluvia", t: "🌧️ Lluvia" },
  { v: "otro", t: "Otro" },
];

// Cancelar: motivo (para estadísticas) y, si ya pagó, qué hacer con la plata. Lluvia devuelve siempre.
function HojaCancelar({ r, esSocio, onCerrar, onListo }: { r: ReservaAdmin; esSocio: boolean; onCerrar: () => void; onListo: () => void }) {
  const [motivo, setMotivo] = useState("cliente");
  const [devolver, setDevolver] = useState(false);
  const [metodo, setMetodo] = useState("transferencia");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);
  const lluvia = motivo === "lluvia";
  const devuelve = r.cobrado > 0 && (lluvia || devolver);

  async function cancelar() {
    setEnviando(true); setError("");
    try {
      await rpc("admin_cancelar", { p_id: r.id, p_devolver: devuelve, p_metodo: metodo, p_motivo: motivo });
      onListo();
    } catch (e) { setError((e as Error).message); setEnviando(false); }
  }

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="hoja-cabeza">
          <div>
            <h2 style={{ fontSize: 22 }}>{r.tipo === "fijo" ? "Liberar esta fecha" : `Cancelar a ${r.nombre}`}</h2>
            {r.cobrado > 0 ? <div className="ayuda" style={{ marginTop: 4 }}>Ya pagó {pesos(r.cobrado)}.</div> : null}
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <div className="campo">
          <label>Motivo</label>
          <div className="chips">
            {MOTIVOS_CANCELACION.map((m) => (
              <button key={m.v} type="button" className={`chip ${motivo === m.v ? "activo" : ""}`} onClick={() => setMotivo(m.v)}>{m.t}</button>
            ))}
          </div>
        </div>
        {r.cobrado > 0 && lluvia ? (
          <p className="aviso" style={{ marginTop: 0 }}>Por lluvia se devuelve siempre lo cobrado ({pesos(r.cobrado)}).</p>
        ) : null}
        {r.cobrado > 0 && !lluvia ? (
          <div style={{ display: "grid", gap: 8, marginBottom: 14 }}>
            <label className={`opcion ${!devolver ? "elegida" : ""}`}>
              <input type="radio" name="dev" checked={!devolver} onChange={() => setDevolver(false)} />
              <span><b>Retener {pesos(r.cobrado)}</b><span className="mini" style={{ display: "block" }}>Queda como ingreso (ej. canceló tarde).</span></span>
            </label>
            <label className={`opcion ${devolver ? "elegida" : ""} ${esSocio ? "" : "deshabilitada"}`}>
              <input type="radio" name="dev" checked={devolver} disabled={!esSocio} onChange={() => setDevolver(true)} />
              <span><b>Devolver {pesos(r.cobrado)}</b><span className="mini" style={{ display: "block" }}>
                {esSocio ? "Se registra la devolución y se descuenta de los ingresos." : "Sólo un socio puede registrar devoluciones."}
              </span></span>
            </label>
          </div>
        ) : null}
        {devuelve ? (
          <div className="campo">
            <label>Cómo se devuelve</label>
            <div className="segmentado" role="group" style={{ width: "fit-content" }}>
              <button type="button" aria-pressed={metodo === "transferencia"} onClick={() => setMetodo("transferencia")}>Transferencia</button>
              <button type="button" aria-pressed={metodo === "efectivo"} onClick={() => setMetodo("efectivo")}>Efectivo</button>
            </div>
          </div>
        ) : null}
        {error ? <p className="error">{error}</p> : null}
        <button className="btn btn-bloque btn-peligro" disabled={enviando} onClick={cancelar}>
          {enviando ? "Cancelando…" : r.cobrado === 0 ? "Cancelar turno" : devuelve ? `Cancelar y devolver ${pesos(r.cobrado)}` : `Cancelar y retener ${pesos(r.cobrado)}`}
        </button>
      </div>
    </div>
  );
}

const CATEGORIAS_BLOQUEO = [
  { v: "lluvia", t: "🌧️ Lluvia" },
  { v: "torneo", t: "🏆 Torneo" },
  { v: "cancha_abierta", t: "🎾 Cancha abierta" },
  { v: "socios", t: "Uso de socios" },
  { v: "otro", t: "Otro" },
];

// Cambiar la fecha u hora de una reserva: se elige otro turno libre (sólo socios).
function HojaReprogramar({ r, onCerrar, onListo }: { r: ReservaAdmin; onCerrar: () => void; onListo: () => void }) {
  const [fecha, setFecha] = useState(fechaDeInstante(r.inicio));
  const [turnos, setTurnos] = useState<Turno[] | null>(null);
  const [elegido, setElegido] = useState<Turno | null>(null);
  const [precioNuevo, setPrecioNuevo] = useState(false);
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [listo, setListo] = useState<{ inicio: string } | null>(null);

  useEffect(() => {
    setTurnos(null); setElegido(null);
    rpc<Turno[]>("turnos_del_dia", { p_fecha: fecha }).then(setTurnos).catch((e) => setError(e.message));
  }, [fecha]);

  async function mover() {
    if (!elegido) return;
    setEnviando(true); setError("");
    try {
      await rpc("admin_reprogramar", { p_id: r.id, p_nuevo_inicio: elegido.inicio, p_precio_nuevo: precioNuevo });
      setListo({ inicio: elegido.inicio });
    } catch (e) { setError((e as Error).message); setEnviando(false); }
  }

  if (listo) {
    const link = `${location.origin}/reserva/${r.codigo}`;
    const wa = waCliente(r.celular, `¡Hola ${r.nombre.split(" ")[0]}! Te cambiamos el turno de Villars Padel: ahora es el ${fechaCortaDeInstante(listo.inicio)} a las ${horaDeInstante(listo.inicio)}. Acá lo ves: ${link}`);
    return (
      <div className="fondo-modal" onClick={onListo}>
        <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
          <h2 style={{ fontSize: 22 }}>¡Listo! Turno movido</h2>
          <p>{r.nombre}: ahora el <b>{fechaCortaDeInstante(listo.inicio)} a las {horaDeInstante(listo.inicio)}</b>.</p>
          <div style={{ display: "grid", gap: 8 }}>
            {wa ? <a className="btn btn-bloque btn-whatsapp" href={wa} target="_blank" rel="noopener">Avisarle por WhatsApp</a> : null}
            <button className="btn btn-bloque btn-secundario" onClick={onListo}>Cerrar</button>
          </div>
        </div>
      </div>
    );
  }

  const libres = (turnos ?? []).filter((t) => t.estado === "libre");
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="hoja-cabeza">
          <div>
            <h2 style={{ fontSize: 22 }}>Cambiar fecha/hora</h2>
            <div className="ayuda" style={{ marginTop: 4 }}>{r.nombre} · ahora es el {fechaCortaDeInstante(r.inicio)} a las {horaDeInstante(r.inicio)}</div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <div className="campo">
          <label htmlFor="rp-f">Nuevo día</label>
          <input id="rp-f" type="date" value={fecha} onChange={(e) => e.target.value && setFecha(e.target.value)} />
        </div>
        <div className="campo">
          <label>Nuevo horario</label>
          {turnos === null ? <div className="esqueleto" style={{ height: 44 }} /> : null}
          {turnos && !libres.length ? <p className="ayuda">No hay turnos libres ese día.</p> : null}
          <div className="chips">
            {libres.map((t) => (
              <button key={t.inicio} type="button" className={`chip ${elegido?.inicio === t.inicio ? "activo" : ""}`} onClick={() => setElegido(t)}>
                {t.hora}
              </button>
            ))}
          </div>
        </div>
        {elegido && elegido.precio !== r.precio ? (
          <label className="opcion" style={{ marginBottom: 14 }}>
            <input type="checkbox" checked={precioNuevo} onChange={(e) => setPrecioNuevo(e.target.checked)} />
            <span>Usar el precio del nuevo horario: <b style={{ whiteSpace: "nowrap" }}>{pesos(elegido.precio)}</b>
              <span className="mini" style={{ display: "block" }}>Si no, mantiene <span style={{ whiteSpace: "nowrap" }}>{pesos(r.precio)}</span>.</span></span>
          </label>
        ) : null}
        {r.cobrado > 0 ? <p className="ayuda">Lo cobrado ({pesos(r.cobrado)}) queda en la reserva. El cliente conserva su mismo link.</p> : null}
        {error ? <p className="error">{error}</p> : null}
        <button className="btn btn-bloque" disabled={!elegido || enviando} onClick={mover}>
          {enviando ? "Moviendo…" : elegido ? `Mover al ${fechaCortaDeInstante(elegido.inicio)} ${elegido.hora}` : "Elegí un horario"}
        </button>
      </div>
    </div>
  );
}

function HojaBloquear({ inicios, onCerrar, onListo }: { inicios: string[]; onCerrar: () => void; onListo: () => void }) {
  const [categoria, setCategoria] = useState("lluvia");
  const [nota, setNota] = useState("");
  const [error, setError] = useState("");
  async function guardar() {
    try {
      const nombre = nota.trim() || CATEGORIAS_BLOQUEO.find((c) => c.v === categoria)!.t.replace(/^\S+ /, "");
      const r = await rpc<{ bloqueados: number; ocupados: number }>("admin_bloquear", { p_inicios: inicios, p_motivo: nombre, p_categoria: categoria });
      if (r.ocupados) avisar(`Se bloquearon ${r.bloqueados}. ${r.ocupados} ya estaban ocupados: revisalos.`, "importante");
      onListo();
    } catch (e) { setError((e as Error).message); }
  }
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="hoja-cabeza">
          <h2 style={{ fontSize: 22 }}>Bloquear {inicios.length} {inicios.length === 1 ? "turno" : "turnos"}</h2>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <div className="campo">
          <label>Motivo</label>
          <div className="chips">
            {CATEGORIAS_BLOQUEO.map((c) => (
              <button key={c.v} type="button" className={`chip ${categoria === c.v ? "activo" : ""}`} onClick={() => setCategoria(c.v)}>{c.t}</button>
            ))}
          </div>
          <span className="ayuda">Torneo y cancha abierta cuentan como uso de la cancha en las estadísticas.</span>
        </div>
        <div className="campo"><label htmlFor="hb-n">Detalle (opcional)</label><input id="hb-n" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Ej. Torneo de verano" /></div>
        {error ? <p className="error">{error}</p> : null}
        <button className="btn btn-bloque" onClick={guardar}>Bloquear</button>
      </div>
    </div>
  );
}

function HojaLluvia({ fecha, turnos, onCerrar, onListo }: { fecha: string; turnos: TurnoAdmin[]; onCerrar: () => void; onListo: () => void }) {
  const horas = turnos.filter((t) => t.estado !== "pasado" || t.reserva).map((t) => t.hora);
  const [desde, setDesde] = useState(horas[0] ?? "00:00");
  const [metodo, setMetodo] = useState("transferencia");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [quedan, setQuedan] = useState<string[]>([]);
  const afectados = turnos.filter((t) => t.hora >= desde && t.reserva && t.reserva.tipo !== "bloqueo");
  const aDevolver = afectados.reduce((a, t) => a + Math.max(0, t.reserva!.cobrado), 0);

  async function suspender() {
    setEnviando(true); setError("");
    try {
      const r = await rpc<{ cancelados: number; devuelto: number; bloqueados: number; con_consumos: string[] }>("admin_suspender_lluvia", { p_fecha: fecha, p_desde: desde, p_metodo: metodo });
      avisar(`Listo: ${r.cancelados} turnos cancelados, ${pesos(r.devuelto)} devueltos y ${r.bloqueados} turnos libres bloqueados.`);
      if (r.con_consumos.length) { setQuedan(r.con_consumos); return; }
      onListo();
    } catch (e) { setError((e as Error).message); setEnviando(false); }
  }

  if (quedan.length) {
    return (
      <div className="fondo-modal" onClick={onListo}>
        <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
          <h2 style={{ fontSize: 22 }}>Quedaron turnos sin cancelar</h2>
          <p>Tienen consumos sin cobrar: <b>{quedan.join(", ")}</b>.</p>
          <p className="ayuda">Abrí la cuenta de cada uno, cobrá o quitá los consumos y después cancelalo.</p>
          <button className="btn btn-bloque" onClick={onListo}>Entendido</button>
        </div>
      </div>
    );
  }

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="hoja-cabeza">
          <div>
            <h2 style={{ fontSize: 22 }}>🌧️ Suspender por lluvia</h2>
            <div className="ayuda" style={{ marginTop: 4 }}>{fechaLarga(fecha)}</div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <div className="campo">
          <label htmlFor="hl-d">Desde el turno de</label>
          <select id="hl-d" value={desde} onChange={(e) => setDesde(e.target.value)}>
            {horas.map((h) => <option key={h} value={h}>{h}</option>)}
          </select>
        </div>
        <p className="ayuda">
          Se cancelan <b>{afectados.length}</b> {afectados.length === 1 ? "turno" : "turnos"} con motivo lluvia
          {aDevolver ? <> y se devuelven <b>{pesos(aDevolver)}</b> de señas</> : null}. Los turnos libres quedan bloqueados.
          Avisales por WhatsApp a los clientes.
        </p>
        {aDevolver ? (
          <div className="campo">
            <label>Cómo se devuelven las señas</label>
            <div className="segmentado" role="group" style={{ width: "fit-content" }}>
              <button type="button" aria-pressed={metodo === "transferencia"} onClick={() => setMetodo("transferencia")}>Transferencia</button>
              <button type="button" aria-pressed={metodo === "efectivo"} onClick={() => setMetodo("efectivo")}>Efectivo</button>
            </div>
          </div>
        ) : null}
        {error ? <p className="error">{error}</p> : null}
        <button className="btn btn-bloque btn-peligro" disabled={enviando} onClick={suspender}>{enviando ? "Suspendiendo…" : "Suspender"}</button>
      </div>
    </div>
  );
}

function CargarReserva({ t, sena, onCerrar, onListo }: { t: TurnoAdmin; sena: number; onCerrar: () => void; onListo: () => void }) {
  const { esSocio } = useSocio();
  const yaPaso = t.estado === "pasado";
  const [nombre, setNombre] = useState("");
  const [celular, setCelular] = useState("");
  const [precio, setPrecio] = useState(String(t.precio));
  const [cobrado, setCobrado] = useState("0");
  const [metodo, setMetodo] = useState("efectivo");
  const [nota, setNota] = useState("");
  const [error, setError] = useState("");
  const [cupon, setCupon] = useState<{ codigo: string; nombre: string; descuento: number } | null>(null);
  const [verCupon, setVerCupon] = useState(false);
  const [errorCupon, setErrorCupon] = useState("");
  const precioLista = Number(precio.replace(/\D/g, "")) || 0;
  const precioN = Math.max(0, precioLista - (cupon?.descuento ?? 0));
  const gratis = precioN === 0;

  async function probarCupon(codigo: string) {
    setErrorCupon("");
    try {
      const r = await rpc<{ nombre: string; descuento: number }>("admin_ver_cupon", { p_codigo: codigo, p_celular: celular, p_precio: precioLista });
      setCupon({ codigo, ...r }); setVerCupon(false); setCobrado("0");
    } catch (e) { setErrorCupon((e as Error).message); }
  }

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    try {
      await rpc("admin_reservar", {
        p_inicio: t.inicio, p_nombre: nombre, p_celular: celular, p_precio: precioLista, p_cupon: cupon?.codigo ?? null,
        p_cobrado: gratis ? 0 : Number(cobrado.replace(/\D/g, "")) || 0, p_metodo: metodo, p_nota: nota,
      });
      onListo();
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <form className="hoja" onClick={(e) => e.stopPropagation()} onSubmit={guardar}>
        <div className="hoja-cabeza">
          <h2 style={{ fontSize: 22 }}>{yaPaso ? "Cargar turno alquilado" : "Cargar reserva"} · {t.hora}</h2>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <p className="ayuda" style={{ marginTop: 0 }}>{yaPaso
          ? "Este horario ya pasó: queda registrado como jugado y cuenta en los números del club."
          : "Para alguien que pidió por teléfono o WhatsApp, o un uso de socios. Queda confirmada."}</p>
        <div className="campo"><label htmlFor="cr-n">Nombre</label><input id="cr-n" required value={nombre} onChange={(e) => setNombre(e.target.value)} /></div>
        <div className="campo"><label htmlFor="cr-c">Celular (WhatsApp)</label><input id="cr-c" type="tel" required value={celular} onChange={(e) => setCelular(e.target.value)} placeholder="Ej. 11 7658-5684" /></div>
        {esSocio ? (
        <div className="campo">
          <label htmlFor="cr-pr">Precio del turno</label>
          <div style={{ display: "flex", gap: 8 }}>
            <input id="cr-pr" inputMode="numeric" value={precio} onChange={(e) => { setPrecio(e.target.value); setCupon(null); }} />
            <button type="button" className={`btn btn-chico ${precioLista === 0 ? "" : "btn-secundario"}`} onClick={() => { setPrecio(precioLista === 0 ? String(t.precio) : "0"); setCupon(null); }}>
              {precioLista === 0 ? "✓ Gratis" : "Gratis"}
            </button>
          </div>
          <span className="ayuda">Precio normal: {pesos(t.precio)}. Podés poner otro monto.</span>
        </div>
        ) : <p className="ayuda">Precio del turno: <b>{pesos(t.precio)}</b></p>}
        {cupon ? (
          <p className="ayuda" style={{ marginTop: -4 }}>
            <span className="insignia ok">Cupón {cupon.codigo} −{pesos(cupon.descuento)}</span>
            queda en <b>{gratis ? "gratis" : pesos(precioN)}</b>
            <button type="button" className="link" style={{ fontSize: 13, marginLeft: 8 }} onClick={() => setCupon(null)}>Quitar</button>
          </p>
        ) : verCupon ? (
          <div className="campo"><label>Cupón de descuento</label><CampoCupon ambito="turnos" onAplicar={probarCupon} error={errorCupon} /></div>
        ) : (
          <button type="button" className="link" style={{ fontSize: 14, marginBottom: 12 }} onClick={() => setVerCupon(true)}>+ Aplicar cupón</button>
        )}
        {!gratis ? (
          <>
            <div className="campo">
              <label htmlFor="cr-p">¿Cuánto pagó ya?</label>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
                {[0, Math.min(sena, precioN), precioN].filter((v, i, a) => a.indexOf(v) === i).map((v) => (
                  <button key={v} type="button" className={`btn btn-chico ${Number(cobrado) === v ? "" : "btn-secundario"}`} onClick={() => setCobrado(String(v))}>
                    {v === 0 ? "Nada" : v === precioN ? `Todo ${pesos(v)}` : `Seña ${pesos(v)}`}
                  </button>
                ))}
              </div>
              <input id="cr-p" inputMode="numeric" value={cobrado} onChange={(e) => setCobrado(e.target.value)} aria-label="Monto pagado" />
            </div>
            {Number(cobrado) > 0 ? (
              <div className="campo">
                <label>Cómo pagó</label>
                <div className="segmentado" role="group" style={{ width: "fit-content" }}>
                  <button type="button" aria-pressed={metodo === "transferencia"} onClick={() => setMetodo("transferencia")}>Transferencia</button>
                  <button type="button" aria-pressed={metodo === "efectivo"} onClick={() => setMetodo("efectivo")}>Efectivo</button>
                </div>
              </div>
            ) : null}
          </>
        ) : null}
        <div className="campo"><label htmlFor="cr-nota">Nota (opcional)</label><input id="cr-nota" value={nota} onChange={(e) => setNota(e.target.value)} placeholder={gratis ? "Ej. turno de socios, torneo, invitado" : ""} /></div>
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
    rpc<DiaSemana[]>("admin_semana", { p_desde: desde }).then(setSemana).catch(avisarError);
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
