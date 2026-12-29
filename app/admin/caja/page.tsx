"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { rpc } from "@/lib/admin";
import { useSocio } from "@/components/admin/Panel";
import { fechaCortaDeInstante, horaDeInstante, pesos } from "@/lib/formato";
import { avisar, avisarError, confirmar } from "@/components/Dialogos";
import { descargarCSV } from "@/lib/csv";
import {
  filtrarGastos, MEDIOS_GASTO, pagadores, SIN_FILTRO_GASTOS, textoQuienPago, totalGastos,
  type CategoriaGasto, type FiltroGastos, type Gasto,
} from "@/lib/gastos";

type Caja = {
  persona: string; nombre: string; rol: string; cobros_turnos: number; ventas: number; devoluciones: number;
  gastos: number; liquidado: number; senas_fijos: number; recibido: number; reintegros: number; pendiente_confirmar: number;
  saldo: number; ultima_liquidacion: string | null;
};
type Liquidacion = {
  id: string; persona: string; nombre: string; monto: number; recibido_por: string; recibido_nombre: string; nota: string;
  creado_at: string; anulado_at: string | null; destino: "cuenta" | "socio"; estado: "pendiente" | "confirmada";
  confirmado_por: string | null; confirmado_at: string | null;
};
type Tramo = { id: string; concepto: string; categoria: string; monto: number; vigente_desde: string };
type Miembro = { email: string; nombre: string; rol: string };
type Transferencia = {
  tipo: "turno" | "venta" | "sena_fijo" | "grupo"; id: string; monto: number; registro: string; registro_nombre: string;
  creado_at: string; nota: string; detalle: string;
  corregido: boolean; monto_antes: number | null; metodo_antes: string | null; // cómo estaba antes de la última corrección
};
type Pendiente = { persona: string; nombre: string; gastado: number; reintegrado: number; saldo: number;
  gastos: { id: string; fecha: string; concepto: string; monto: number }[] | null };
type Reintegro = {
  id: string; persona: string; nombre: string; monto: number; medio: "cuenta" | "caja" | "compensacion"; caja_de: string; caja_nombre: string;
  nota: string; creado_por: string; creado_at: string; anulado_at: string | null; anulado_por: string | null;
};
type Reintegros = { pendientes: Pendiente[]; historial: Reintegro[] };
type MesBalance = { mes: string; ingresos: number; turnos: number; ventas: number; gastos: number; resultado: number };
type Balance = {
  mes: string; ingresos: number; turnos: number; ventas: number; gastos: number; resultado: number; acumulado: number; desde: string;
  gastos_por_categoria: { categoria: string; nombre: string; monto: number }[]; meses: MesBalance[];
};

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const nombreMes = (f: string) => `${MESES[Number(f.slice(5, 7)) - 1]} ${f.slice(0, 4)}`;
const quien = (email: string, nombre?: string) => nombre || email.split("@")[0];
const hoyAR = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
const primeroDelMes = () => hoyAR().slice(0, 7) + "-01";
const moverMes = (mes: string, n: number) => {
  const [a, m] = mes.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1 + n, 1)).toISOString().slice(0, 10);
};
const fechaCorta = (f: string) => f.split("-").reverse().join("/");

// Categorías de gastos (las editan los socios). Se cargan una vez y se refrescan al editarlas.
function useCategorias() {
  const [cats, setCats] = useState<CategoriaGasto[]>([]);
  const cargar = useCallback(() => rpc<CategoriaGasto[]>("admin_categorias_gasto").then(setCats).catch(avisarError), []);
  useEffect(() => { cargar(); }, [cargar]);
  const nombre = useCallback((clave: string) => cats.find((c) => c.clave === clave)?.nombre ?? clave, [cats]);
  return { cats, cargar, nombre };
}
type Categorias = ReturnType<typeof useCategorias>;

type Vista = "caja" | "gastos" | "reintegros" | "balance" | "fijos";

export default function CajaYGastos() {
  const { esSocio } = useSocio();
  const [vista, setVista] = useState<Vista>(esSocio ? "caja" : "gastos");
  const [equipo, setEquipo] = useState<Miembro[]>([]);
  const categorias = useCategorias();
  useEffect(() => { rpc<Miembro[]>("admin_equipo").then(setEquipo).catch(() => {}); }, []);
  // Los empleados ven sólo sus gastos y lo que el club les debe.
  const vistas: [Vista, string][] = esSocio
    ? [["caja", "Caja"], ["gastos", "Gastos"], ["reintegros", "A reintegrar"], ["balance", "Balance"], ["fijos", "Costos fijos"]]
    : [["gastos", "Mis gastos"], ["reintegros", "A reintegrar"]];
  return (
    <>
      <div className="cabecera-admin">
        <h1>{esSocio ? "Caja y gastos" : "Gastos"}</h1>
      </div>
      <div className="segmentado segmentado-scroll" role="tablist" aria-label="Sección" style={{ marginBottom: 14 }}>
        {vistas.map(([k, t]) => (
          <button key={k} role="tab" aria-selected={vista === k} aria-pressed={vista === k} onClick={() => setVista(k)}>{t}</button>
        ))}
      </div>
      {vista === "caja" && esSocio ? <VistaCaja /> : null}
      {vista === "gastos" ? <VistaGastos equipo={equipo} categorias={categorias} /> : null}
      {vista === "reintegros" ? <VistaReintegros equipo={equipo} /> : null}
      {vista === "balance" && esSocio ? <VistaBalance /> : null}
      {vista === "fijos" && esSocio ? <VistaFijos categorias={categorias} /> : null}
    </>
  );
}

/* ------------------------- TRANSFERENCIAS ------------------------- */

// Transferencias que cargó un empleado: un socio mira la cuenta del club y confirma si llegaron.
// (El empleado ve si ya se la confirmaron; las que carga un socio no aparecen acá.)
const SI_NO_LLEGO: Record<Transferencia["tipo"], string> = {
  turno: "Se anula este cobro y el turno vuelve a deber esa plata. Queda registrado en Cambios.",
  venta: "Se anula la venta y vuelve el stock. Queda registrado en Cambios.",
  grupo: "Se anula el cobro entero: el turno y los consumos vuelven a quedar sin cobrar en la cuenta. El stock no se devuelve, porque ya se consumieron. Queda registrado en Cambios.",
  sena_fijo: "La seña deja de contar como cobrada: el turno fijo queda con la seña pendiente. Queda registrado en Cambios.",
};

function TransferenciasPorConfirmar() {
  const [lista, setLista] = useState<Transferencia[] | null>(null);
  const [ocupado, setOcupado] = useState("");
  const cargar = useCallback(() => { rpc<Transferencia[]>("admin_transferencias_por_confirmar").then(setLista).catch(avisarError); }, []);
  useEffect(cargar, [cargar]);
  if (!lista?.length) return null;
  const total = lista.reduce((a, t) => a + t.monto, 0);

  async function verificar(t: Transferencia, llego: boolean) {
    if (!llego && !(await confirmar({
      titulo: `¿No llegó la transferencia de ${pesos(t.monto)}?`,
      texto: `${t.detalle} · cargó ${t.registro_nombre}.\n\n${SI_NO_LLEGO[t.tipo]}`,
      si: "No llegó, anularla", no: "Volver", peligro: true,
    }))) return;
    setOcupado(t.id);
    try {
      await rpc("admin_verificar_transferencia", { p_tipo: t.tipo, p_id: t.id, p_llego: llego, p_monto: t.monto });
      avisar(llego ? `✓ Transferencia de ${pesos(t.monto)} confirmada.` : `Transferencia de ${pesos(t.monto)} anulada.`);
    } catch (e) { avisarError(e); }
    setOcupado("");
    cargar();
    window.dispatchEvent(new Event("caja-cambio")); // actualiza el número de la campana
  }

  return (
    <section className="seccion" style={{ marginBottom: 20 }} aria-labelledby="titulo-transf">
      <h2 id="titulo-transf">Transferencias por confirmar</h2>
      <p className="ayuda" style={{ marginTop: -4 }}>
        Las cargó un empleado. Fijate en la cuenta del club si llegaron: {lista.length} por {pesos(total)}.
      </p>
      <div style={{ display: "grid", gap: 8 }}>
        {lista.map((t) => (
          <div key={t.id} className="caja" style={{ borderColor: "var(--alerta)" }}>
            <div className="fila" style={{ alignItems: "baseline" }}>
              <span>{t.detalle}</span>
              <b style={{ fontSize: 18 }}>{pesos(t.monto)}</b>
            </div>
            <div className="mini">
              Cargó {t.registro_nombre} · {fechaCortaDeInstante(t.creado_at)} {horaDeInstante(t.creado_at)}{t.nota ? ` · ${t.nota}` : ""}
            </div>
            {t.corregido ? (
              <div className="mini" style={{ marginTop: 4 }}>
                <span className="insignia pendiente">
                  Corregido: antes {pesos(t.monto_antes ?? t.monto)}{t.metodo_antes === "efectivo" ? " en efectivo" : ""}
                </span>
              </div>
            ) : null}
            <div className="acciones">
              <button className="btn btn-chico" disabled={ocupado === t.id} onClick={() => verificar(t, true)}>Llegó</button>
              <button className="btn btn-chico btn-peligro" disabled={ocupado === t.id} onClick={() => verificar(t, false)}>No llegó</button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------ CAJA ------------------------------ */

function VistaCaja() {
  const { email: yo } = useSocio();
  const [caja, setCaja] = useState<Caja[] | null>(null);
  const [liqs, setLiqs] = useState<Liquidacion[]>([]);
  const [liquidar, setLiquidar] = useState<Caja | null>(null);
  const cargar = useCallback(() => {
    rpc<Caja[]>("est_caja").then(setCaja).catch(avisarError);
    rpc<Liquidacion[]>("admin_liquidaciones").then(setLiqs);
  }, []);
  useEffect(cargar, [cargar]);
  const total = (caja ?? []).reduce((a, c) => a + c.saldo, 0);
  const pendientes = liqs.filter((l) => l.estado === "pendiente" && !l.anulado_at);
  const historial = liqs.filter((l) => !(l.estado === "pendiente" && !l.anulado_at));
  async function accion(fn: string, id: string) {
    try { await rpc(fn, { p_id: id }); cargar(); } catch (e) { avisarError(e); }
  }

  return (
    <>
      <TransferenciasPorConfirmar />
      <p className="ayuda" style={{ marginTop: -8 }}>
        Efectivo que tiene cada uno: cobros en efectivo (turnos, buffet y señas de fijos) + lo que recibió de otros − devoluciones en efectivo − gastos y reintegros pagados con su caja − lo que ya rindió.
        Cada uno lo rinde con el botón <b>Rendir</b> de arriba del panel: transfiriéndolo a la cuenta del club o dándoselo a un socio.
        Lo cobrado por transferencia va directo a la cuenta del club.
      </p>
      <div className="num grande" style={{ marginBottom: 12 }}><small>Efectivo en manos del equipo</small><b>{pesos(total)}</b></div>
      {caja === null ? <div className="esqueleto" /> : null}
      {caja && !caja.length ? <div className="vacio">Todavía no hay movimientos en efectivo.</div> : null}
      <div style={{ display: "grid", gap: 8 }}>
        {caja?.map((c) => (
          <div key={c.persona} className="caja">
            <div className="fila" style={{ alignItems: "center" }}>
              <span>
                <b style={{ color: "var(--blanco)" }}>{quien(c.persona, c.nombre)}</b>
                {c.rol ? <span className="insignia" style={{ marginLeft: 8 }}>{c.rol}</span> : null}
              </span>
              <b style={{ fontSize: 20, color: c.saldo > 0 ? "var(--lima)" : c.saldo < 0 ? "var(--peligro)" : undefined }}>{pesos(c.saldo)}</b>
            </div>
            <div className="mini">
              Turnos {pesos(c.cobros_turnos)} · Buffet {pesos(c.ventas)}
              {c.devoluciones ? ` · Devolvió ${pesos(c.devoluciones)}` : ""}{c.gastos ? ` · Gastos ${pesos(c.gastos)}` : ""}
              {c.senas_fijos ? ` · Señas de fijos ${pesos(c.senas_fijos)}` : ""}
              {c.recibido ? ` · Recibió de otros ${pesos(c.recibido)}` : ""}
              {c.reintegros ? ` · Reintegros pagados ${pesos(c.reintegros)}` : ""}
              {c.liquidado ? ` · Rendido ${pesos(c.liquidado)}` : ""}
            </div>
            {c.pendiente_confirmar ? <div className="mini" style={{ color: "var(--alerta)" }}>Rindió {pesos(c.pendiente_confirmar)} que falta confirmar</div> : null}
            {c.ultima_liquidacion ? <div className="mini">Última rendición: {fechaCortaDeInstante(c.ultima_liquidacion)}</div> : null}
            {c.saldo > 0 && c.persona !== yo ? (
              <div className="acciones"><button className="btn btn-chico btn-secundario" onClick={() => setLiquidar(c)}>Me lo dio en mano</button></div>
            ) : null}
          </div>
        ))}
      </div>

      {pendientes.length ? (
        <section className="seccion" style={{ marginTop: 24 }}>
          <h2>Para confirmar</h2>
          <div style={{ display: "grid", gap: 8 }}>
            {pendientes.map((l) => {
              const puedo = l.persona !== yo && (l.destino === "cuenta" || l.recibido_por === yo);
              return (
                <div key={l.id} className="caja" style={{ borderColor: "var(--alerta)" }}>
                  <div className="fila">
                    <span><b style={{ color: "var(--blanco)" }}>{quien(l.persona, l.nombre)}</b> rindió
                      {l.destino === "cuenta" ? " a la cuenta del club" : ` en mano a ${quien(l.recibido_por, l.recibido_nombre)}`}</span>
                    <b>{pesos(l.monto)}</b>
                  </div>
                  <div className="mini">{fechaCortaDeInstante(l.creado_at)} {horaDeInstante(l.creado_at)}{l.nota ? ` · ${l.nota}` : ""}</div>
                  {puedo ? (
                    <div className="acciones">
                      <button className="btn btn-chico" onClick={() => accion("admin_confirmar_rendicion", l.id)}>
                        {l.destino === "cuenta" ? "Llegó a la cuenta" : "Lo recibí"}
                      </button>
                      <button className="btn btn-chico btn-peligro" onClick={async () => (await confirmar({
                        titulo: l.destino === "cuenta" ? "¿No llegó a la cuenta?" : "¿No lo recibiste?",
                        texto: `Se rechaza la rendición de ${pesos(l.monto)} y el efectivo vuelve a la caja de esa persona.`,
                        si: "Rechazar rendición", no: "No rechazar", peligro: true,
                      })) && accion("admin_rechazar_rendicion", l.id)}>
                        {l.destino === "cuenta" ? "No llegó" : "No lo recibí"}
                      </button>
                    </div>
                  ) : <p className="mini" style={{ margin: "6px 0 0" }}>{l.persona === yo ? "La confirma otro socio." : `La confirma ${quien(l.recibido_por, l.recibido_nombre)}.`}</p>}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {historial.length ? (
        <section className="seccion" style={{ marginTop: 24 }}>
          <h2>Rendiciones</h2>
          <div style={{ display: "grid", gap: 6 }}>
            {historial.map((l) => (
              <div key={l.id} className="pago" style={{ opacity: l.anulado_at ? 0.5 : 1 }}>
                <span>
                  <b>{quien(l.persona, l.nombre)}</b> → {l.destino === "cuenta" ? "cuenta del club" : quien(l.recibido_por, l.recibido_nombre)} · {pesos(l.monto)}
                  <span className="mini" style={{ display: "block" }}>
                    {fechaCortaDeInstante(l.creado_at)} {horaDeInstante(l.creado_at)}
                    {l.confirmado_por && l.destino === "cuenta" ? ` · confirmó ${quien(l.confirmado_por)}` : ""}
                    {l.nota ? ` · ${l.nota}` : ""}{l.anulado_at ? " · ANULADA" : ""}
                  </span>
                </span>
                {!l.anulado_at ? (
                  <button className="link" style={{ color: "var(--peligro)", fontSize: 13 }} onClick={async () => {
                    if (!(await confirmar({ titulo: `¿Anular la rendición de ${pesos(l.monto)}?`, texto: "El efectivo vuelve a la caja de esa persona.", si: "Anular rendición", no: "No anular", peligro: true }))) return;
                    try { await rpc("admin_anular_liquidacion", { p_id: l.id }); cargar(); } catch (e) { avisarError(e); }
                  }}>Anular</button>
                ) : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {liquidar ? <HojaLiquidar c={liquidar} onCerrar={() => setLiquidar(null)} onListo={() => { setLiquidar(null); cargar(); }} /> : null}
    </>
  );
}

function HojaLiquidar({ c, onCerrar, onListo }: { c: Caja; onCerrar: () => void; onListo: () => void }) {
  const [monto, setMonto] = useState(String(c.saldo));
  const [nota, setNota] = useState("");
  const [error, setError] = useState("");
  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    try { await rpc("admin_liquidar", { p_persona: c.persona, p_monto: Number(monto.replace(/\D/g, "")), p_nota: nota }); onListo(); }
    catch (err) { setError((err as Error).message); }
  }
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <form className="hoja" onClick={(e) => e.stopPropagation()} onSubmit={guardar}>
        <div className="hoja-cabeza">
          <div>
            <h2 style={{ fontSize: 22 }}>{quien(c.persona, c.nombre)} te dio efectivo</h2>
            <div className="ayuda" style={{ marginTop: 4 }}>Tiene {pesos(c.saldo)} en efectivo. Pasa a tu caja; después rendilo a la cuenta con “Rendir” (arriba).</div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <div className="campo"><label htmlFor="lq-m">Monto que entrega</label><input id="lq-m" inputMode="numeric" value={monto} onChange={(e) => setMonto(e.target.value)} /></div>
        <div className="campo"><label htmlFor="lq-n">Nota (opcional)</label><input id="lq-n" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Ej. depositado en la cuenta" /></div>
        {error ? <p className="error">{error}</p> : null}
        <button className="btn btn-bloque">Registrar que lo recibí</button>
        <p className="ayuda" style={{ textAlign: "center", marginBottom: 0 }}>Queda registrado que lo recibiste vos.</p>
      </form>
    </div>
  );
}

/* ------------------------------ GASTOS ------------------------------ */

function VistaGastos({ equipo, categorias }: { equipo: Miembro[]; categorias: Categorias }) {
  const { esSocio } = useSocio();
  const [mes, setMes] = useState(primeroDelMes);
  const [gastos, setGastos] = useState<Gasto[] | null>(null);
  const [nuevo, setNuevo] = useState(false);
  const [editarCats, setEditarCats] = useState(false);
  const [filtro, setFiltro] = useState<FiltroGastos>(SIN_FILTRO_GASTOS);

  const cargar = useCallback(() => {
    const [a, m] = mes.split("-").map(Number);
    const fin = new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
    setGastos(null);
    rpc<Gasto[]>("admin_gastos", { p_desde: mes, p_hasta: fin }).then(setGastos).catch(avisarError);
  }, [mes]);
  useEffect(cargar, [cargar]);

  const visibles = useMemo(() => filtrarGastos(gastos ?? [], filtro), [gastos, filtro]);
  const total = totalGastos(visibles);
  const hayFiltro = !!(filtro.categoria || filtro.quien || filtro.medio || filtro.texto.trim());
  const quienes = useMemo(() => pagadores(gastos ?? []), [gastos]);
  const set = (c: Partial<FiltroGastos>) => setFiltro((f) => ({ ...f, ...c }));

  function csv() {
    descargarCSV(`gastos_${mes.slice(0, 7)}`, visibles, [
      { clave: (g) => fechaCorta(g.fecha), titulo: "Fecha" },
      { clave: "concepto", titulo: "Concepto" },
      { clave: "categoria_nombre", titulo: "Categoría" },
      { clave: (g) => MEDIOS_GASTO[g.medio], titulo: "Quién pagó" },
      { clave: (g) => (g.pagado_por ? quien(g.pagado_por, g.pagado_por_nombre) : ""), titulo: "Persona" },
      { clave: (g) => (g.anulado_at ? 0 : g.monto), titulo: "Monto" },
      { clave: "nota", titulo: "Nota" },
      { clave: (g) => quien(g.creado_por), titulo: "Cargó" },
      { clave: (g) => (g.anulado_at ? `Anulado por ${quien(g.anulado_por ?? "")}` : ""), titulo: "Estado" },
    ]);
  }

  async function anular(g: Gasto) {
    if (!(await confirmar({ titulo: `¿Anular el gasto "${g.concepto}"?`, texto: `${pesos(g.monto)} · ${textoQuienPago(g)}. Deja de contar en los gastos del mes${g.medio === "caja" ? " y la plata vuelve a esa caja" : ""}. Queda en Cambios.`, si: "Anular gasto", no: "No anular", peligro: true }))) return;
    try { await rpc("admin_anular_gasto", { p_id: g.id }); cargar(); window.dispatchEvent(new Event("caja-cambio")); } catch (e) { avisarError(e); }
  }

  return (
    <>
      <div className="navegar-fecha">
        <button className="btn-icono" aria-label="Mes anterior" onClick={() => setMes(moverMes(mes, -1))}>‹</button>
        <div className="actual" style={{ textTransform: "capitalize" }}>{nombreMes(mes)}</div>
        <button className="btn-icono" aria-label="Mes siguiente" onClick={() => setMes(moverMes(mes, 1))}>›</button>
      </div>

      {!nuevo ? (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
          <button className="btn btn-chico" onClick={() => setNuevo(true)}>+ Nuevo gasto</button>
          {esSocio ? <button className="btn btn-chico btn-secundario" onClick={() => setEditarCats(true)}>Categorías</button> : null}
        </div>
      ) : null}
      {nuevo ? <FormGasto equipo={equipo} categorias={categorias.cats} onCerrar={() => setNuevo(false)}
        onListo={() => { setNuevo(false); cargar(); window.dispatchEvent(new Event("caja-cambio")); }} /> : null}

      {/* Filtros */}
      <div className="filtros-gastos">
        <input className="input-simple" type="search" aria-label="Buscar en concepto o nota" placeholder="Buscar en concepto o nota"
          value={filtro.texto} onChange={(e) => set({ texto: e.target.value })} />
        <select className="input-simple" aria-label="Categoría" value={filtro.categoria} onChange={(e) => set({ categoria: e.target.value })}>
          <option value="">Todas las categorías</option>
          {categorias.cats.map((c) => <option key={c.clave} value={c.clave}>{c.nombre}{c.activo ? "" : " (inactiva)"}</option>)}
        </select>
        <select className="input-simple" aria-label="Medio" value={filtro.medio} onChange={(e) => set({ medio: e.target.value })}>
          <option value="">Todos los medios</option>
          {(Object.entries(MEDIOS_GASTO) as [string, string][]).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {esSocio ? (
          <select className="input-simple" aria-label="Quién pagó" value={filtro.quien} onChange={(e) => set({ quien: e.target.value })}>
            <option value="">Todas las personas</option>
            {quienes.map((q) => <option key={q.email} value={q.email}>{q.nombre}</option>)}
          </select>
        ) : null}
      </div>

      <div className="tarjetas-num" style={{ marginBottom: 12 }}>
        <div className="num"><small>{hayFiltro ? `Total filtrado (${visibles.filter((g) => !g.anulado_at).length})` : "Gastos del mes"}</small><b>{pesos(total)}</b></div>
        {hayFiltro && gastos ? <div className="num"><small>Todo el mes</small><b>{pesos(totalGastos(gastos))}</b></div> : null}
      </div>
      <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
        {hayFiltro ? <button className="link" onClick={() => setFiltro(SIN_FILTRO_GASTOS)}>Sacar filtros</button> : null}
        <button className="btn btn-chico btn-secundario" style={{ marginLeft: "auto" }} disabled={!visibles.length} onClick={csv}>Descargar CSV</button>
      </div>

      {gastos === null ? <div className="esqueleto" /> : null}
      {gastos && !gastos.length ? <div className="vacio">{esSocio ? "No hay gastos cargados en este mes." : "No cargaste gastos en este mes."}</div> : null}
      {gastos?.length && !visibles.length ? <div className="vacio">Ningún gasto coincide con los filtros.</div> : null}
      <div style={{ display: "grid", gap: 8 }}>
        {visibles.map((g) => (
          <div key={g.id} className={`caja${g.anulado_at ? " anulado" : ""}`}>
            <div className="fila">
              <span><b className="tachable" style={{ color: "var(--blanco)" }}>{g.concepto}</b><span className="mini" style={{ display: "block" }}>
                {fechaCorta(g.fecha)} · {g.categoria_nombre} · {textoQuienPago(g)}
                {g.nota ? ` · ${g.nota}` : ""}
                {g.creado_por && g.creado_por !== g.pagado_por ? ` · cargó ${quien(g.creado_por)}` : ""}
                {g.anulado_at ? ` · anulado por ${quien(g.anulado_por ?? "")}` : ""}
              </span></span>
              <b className="tachable">{pesos(g.monto)}</b>
            </div>
            {!g.anulado_at && esSocio ? (
              <button className="link" style={{ color: "var(--peligro)", fontSize: 13 }} onClick={() => anular(g)}>Anular</button>
            ) : null}
          </div>
        ))}
      </div>
      {editarCats ? <HojaCategorias categorias={categorias} onCerrar={() => setEditarCats(false)} onCambio={cargar} /> : null}
    </>
  );
}

// ¿Quién pagó? 1) efectivo de mi caja (o la de otro, sólo socios) · 2) cuenta del club (sólo socios) ·
// 3) de su bolsillo (por defecto quien lo carga; sólo un socio elige a otro): queda a reintegrar.
function FormGasto({ equipo, categorias, onCerrar, onListo }: {
  equipo: Miembro[]; categorias: CategoriaGasto[]; onCerrar: () => void; onListo: () => void;
}) {
  const { email: yo, esSocio } = useSocio();
  const activas = categorias.filter((c) => c.activo);
  const [f, setF] = useState({ fecha: hoyAR(), concepto: "", categoria: "", monto: "", medio: "caja" as "caja" | "cuenta" | "bolsillo", pagado_por: yo, nota: "" });
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);
  const set = (c: Partial<typeof f>) => setF((x) => ({ ...x, ...c }));
  const categoria = f.categoria || activas.find((c) => c.clave === "insumos")?.clave || activas[0]?.clave || "";

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setEnviando(true);
    try {
      await rpc("admin_guardar_gasto", { p: { ...f, categoria, monto: Number(f.monto.replace(/\D/g, "")), pagado_por: f.medio === "cuenta" ? "" : f.pagado_por } });
      avisar(f.medio === "bolsillo" ? "✓ Gasto cargado: queda a reintegrar." : "✓ Gasto cargado.");
      onListo();
    } catch (err) { setError((err as Error).message); setEnviando(false); }
  }

  const opcion = (medio: typeof f.medio, titulo: string, ayuda: string) => (
    <label className={`opcion ${f.medio === medio ? "elegida" : ""}`}>
      <input type="radio" name="g-medio" checked={f.medio === medio} onChange={() => set({ medio, pagado_por: yo })} />
      <span><b>{titulo}</b><span className="mini" style={{ display: "block" }}>{ayuda}</span></span>
    </label>
  );
  const elegirPersona = (id: string, label: string) => (
    <div className="campo" style={{ marginTop: 8 }}>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={f.pagado_por} onChange={(e) => set({ pagado_por: e.target.value })}>
        {equipo.map((m) => <option key={m.email} value={m.email}>{m.email === yo ? `Yo (${m.nombre || m.email})` : m.nombre || m.email}</option>)}
      </select>
    </div>
  );

  return (
    <form className="caja" onSubmit={guardar} style={{ marginBottom: 14, borderColor: "var(--lima)" }}>
      <h2 style={{ fontSize: 20, marginBottom: 12 }}>Nuevo gasto</h2>
      <div className="rejilla-2">
        <div className="campo"><label htmlFor="g-f">Fecha</label><input id="g-f" type="date" required value={f.fecha} onChange={(e) => set({ fecha: e.target.value })} /></div>
        <div className="campo"><label htmlFor="g-m">Monto</label><input id="g-m" inputMode="numeric" required value={f.monto} onChange={(e) => set({ monto: e.target.value })} placeholder="$" /></div>
      </div>
      <div className="campo"><label htmlFor="g-c">Concepto</label><input id="g-c" required value={f.concepto} onChange={(e) => set({ concepto: e.target.value })} placeholder="Ej. Arreglo de la red" /></div>
      <div className="campo">
        <label>Categoría</label>
        <div className="chips">
          {activas.map((c) => <button key={c.clave} type="button" className={`chip ${categoria === c.clave ? "activo" : ""}`} onClick={() => set({ categoria: c.clave })}>{c.nombre}</button>)}
        </div>
      </div>
      <div className="campo">
        <label>¿Quién pagó?</label>
        <div style={{ display: "grid", gap: 8 }}>
          {opcion("caja", "Efectivo de mi caja", "Se descuenta del efectivo que tiene esa persona, como siempre.")}
          {f.medio === "caja" && esSocio ? elegirPersona("g-caja", "¿De la caja de quién?") : null}
          {esSocio ? opcion("cuenta", "Cuenta del club", "Transferencia o débito de la cuenta del club.") : null}
          {opcion("bolsillo", "De su bolsillo", "Lo puso alguien con su plata: el club se lo debe y queda en “A reintegrar”.")}
          {f.medio === "bolsillo" && esSocio ? elegirPersona("g-bol", "¿Quién lo puso?") : null}
        </div>
      </div>
      <div className="campo"><label htmlFor="g-n">Nota (opcional)</label><input id="g-n" value={f.nota} onChange={(e) => set({ nota: e.target.value })} /></div>
      {error ? <p className="error">{error}</p> : null}
      <div style={{ display: "flex", gap: 10 }}>
        <button className="btn btn-chico" disabled={enviando}>{enviando ? "Guardando…" : "Guardar gasto"}</button>
        <button type="button" className="btn btn-chico btn-secundario" onClick={onCerrar}>Cancelar</button>
      </div>
    </form>
  );
}

// Categorías de gastos (sólo socios): agregar, renombrar, ordenar y desactivar. No se borran.
function HojaCategorias({ categorias, onCerrar, onCambio }: { categorias: Categorias; onCerrar: () => void; onCambio: () => void }) {
  const [nueva, setNueva] = useState("");
  const [editando, setEditando] = useState<{ clave: string; nombre: string } | null>(null);
  const [error, setError] = useState("");
  async function hacer(fn: string, args: Record<string, unknown>) {
    setError("");
    try { await rpc(fn, args); await categorias.cargar(); onCambio(); return true; } catch (e) { setError((e as Error).message); return false; }
  }
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" role="dialog" aria-modal="true" aria-labelledby="cat-titulo" onClick={(e) => e.stopPropagation()}>
        <div className="hoja-cabeza">
          <div>
            <h2 id="cat-titulo" style={{ fontSize: 22 }}>Categorías de gastos</h2>
            <div className="ayuda">Las desactivadas no aparecen al cargar, pero los gastos viejos las conservan. Cada cambio queda en Cambios.</div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <form style={{ display: "flex", gap: 8, marginBottom: 12 }} onSubmit={async (e) => { e.preventDefault(); if (await hacer("admin_guardar_categoria_gasto", { p: { nombre: nueva } })) setNueva(""); }}>
          <input className="input-simple" aria-label="Nueva categoría" placeholder="Nueva categoría, ej. Limpieza" value={nueva} onChange={(e) => setNueva(e.target.value)} maxLength={40} />
          <button className="btn btn-chico" disabled={!nueva.trim()}>Agregar</button>
        </form>
        {error ? <p className="error">{error}</p> : null}
        <div style={{ display: "grid", gap: 6 }}>
          {categorias.cats.map((c, i) => (
            <div key={c.clave} className="pago" style={{ opacity: c.activo ? 1 : 0.55 }}>
              {editando?.clave === c.clave ? (
                <form style={{ display: "flex", gap: 6, flex: 1 }} onSubmit={async (e) => { e.preventDefault(); if (await hacer("admin_guardar_categoria_gasto", { p: { clave: c.clave, nombre: editando.nombre } })) setEditando(null); }}>
                  <input className="input-simple" aria-label={`Nombre de ${c.nombre}`} autoFocus value={editando.nombre} onChange={(e) => setEditando({ ...editando, nombre: e.target.value })} maxLength={40} />
                  <button className="btn btn-chico">OK</button>
                </form>
              ) : (
                <span>{c.nombre}{c.activo ? "" : " (inactiva)"}<span className="mini" style={{ display: "block" }}>{c.usos} {c.usos === 1 ? "uso" : "usos"}</span></span>
              )}
              <span style={{ display: "flex", gap: 4, alignItems: "center" }}>
                <button className="btn-icono" aria-label={`Subir ${c.nombre}`} disabled={i === 0} onClick={() => hacer("admin_mover_categoria_gasto", { p_clave: c.clave, p_dir: -1 })}>↑</button>
                <button className="btn-icono" aria-label={`Bajar ${c.nombre}`} disabled={i === categorias.cats.length - 1} onClick={() => hacer("admin_mover_categoria_gasto", { p_clave: c.clave, p_dir: 1 })}>↓</button>
                {editando?.clave !== c.clave ? <button className="link" style={{ fontSize: 13 }} onClick={() => setEditando({ clave: c.clave, nombre: c.nombre })}>Renombrar</button> : null}
                <button className="link" style={{ fontSize: 13 }} onClick={() => hacer("admin_guardar_categoria_gasto", { p: { clave: c.clave, nombre: c.nombre, activo: !c.activo } })}>
                  {c.activo ? "Desactivar" : "Activar"}
                </button>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------ A REINTEGRAR ------------------------------ */

function VistaReintegros({ equipo }: { equipo: Miembro[] }) {
  const { esSocio } = useSocio();
  const [d, setD] = useState<Reintegros | null>(null);
  const [reintegrar, setReintegrar] = useState<Pendiente | null>(null);
  const [abierto, setAbierto] = useState("");
  const cargar = useCallback(() => { rpc<Reintegros>("admin_reintegros").then(setD).catch(avisarError); }, []);
  useEffect(cargar, [cargar]);
  if (!d) return <div className="esqueleto" />;
  const total = d.pendientes.reduce((a, p) => a + p.saldo, 0);

  async function anular(r: Reintegro) {
    if (!(await confirmar({ titulo: `¿Anular el reintegro de ${pesos(r.monto)} a ${quien(r.persona, r.nombre)}?`, texto: `Vuelve a quedar como deuda del club${r.medio === "caja" ? " y el efectivo vuelve a esa caja" : ""}. Queda en Cambios.`, si: "Anular reintegro", no: "No anular", peligro: true }))) return;
    try { await rpc("admin_anular_reintegro", { p_id: r.id }); cargar(); window.dispatchEvent(new Event("caja-cambio")); } catch (e) { avisarError(e); }
  }

  return (
    <>
      <p className="ayuda" style={{ marginTop: -6 }}>
        {esSocio ? "Lo que el club le debe a cada uno por gastos que pagó de su bolsillo." : "Lo que el club te debe por gastos que pagaste de tu bolsillo."}
        {" "}Cuando se le reintegra todo, sale de esta lista.
      </p>
      <div className="num grande" style={{ marginBottom: 12 }}><small>{esSocio ? "El club debe" : "El club te debe"}</small><b>{pesos(total)}</b></div>
      {!d.pendientes.length ? <div className="vacio">No hay nada pendiente de reintegrar. 🙌</div> : null}
      <div style={{ display: "grid", gap: 8 }}>
        {d.pendientes.map((p) => (
          <div key={p.persona} className="caja" style={{ borderColor: "var(--alerta)" }}>
            <div className="fila" style={{ alignItems: "center" }}>
              <span><b style={{ color: "var(--blanco)" }}>{quien(p.persona, p.nombre)}</b>
                <span className="mini" style={{ display: "block" }}>Pagó {pesos(p.gastado)}{p.reintegrado ? ` · ya se le reintegró ${pesos(p.reintegrado)}` : ""}</span>
              </span>
              <b style={{ fontSize: 20, color: "var(--alerta)" }}>{pesos(p.saldo)}</b>
            </div>
            <div className="acciones">
              {esSocio ? <button className="btn btn-chico" onClick={() => setReintegrar(p)}>Reintegrar</button> : null}
              <button className="link" style={{ fontSize: 13 }} aria-expanded={abierto === p.persona} onClick={() => setAbierto(abierto === p.persona ? "" : p.persona)}>
                {abierto === p.persona ? "Ocultar gastos" : `Ver gastos (${p.gastos?.length ?? 0})`}
              </button>
            </div>
            {abierto === p.persona ? (
              <div style={{ marginTop: 6 }}>
                {(p.gastos ?? []).map((g) => <div key={g.id} className="pago"><span>{fechaCorta(g.fecha)} · {g.concepto}</span><b>{pesos(g.monto)}</b></div>)}
              </div>
            ) : null}
          </div>
        ))}
      </div>

      {d.historial.length ? (
        <section className="seccion" style={{ marginTop: 24 }}>
          <h2>Reintegros hechos</h2>
          <div style={{ display: "grid", gap: 6 }}>
            {d.historial.map((r) => (
              <div key={r.id} className={`pago${r.anulado_at ? " anulado" : ""}`}>
                <span>
                  <span className="tachable"><b>{quien(r.persona, r.nombre)}</b> · {pesos(r.monto)}</span>
                  <span className="mini" style={{ display: "block" }}>
                    {fechaCortaDeInstante(r.creado_at)} {horaDeInstante(r.creado_at)} · {r.medio === "caja" ? `efectivo de la caja de ${quien(r.caja_de, r.caja_nombre)}` : r.medio === "compensacion" ? "compensado con su cuenta del buffet" : "desde la cuenta del club"}
                    {" · "}lo cargó {quien(r.creado_por)}{r.nota ? ` · ${r.nota}` : ""}{r.anulado_at ? ` · anulado por ${quien(r.anulado_por ?? "")}` : ""}
                  </span>
                </span>
                {/* Las compensaciones se anulan desde Cupones → Cuentas de socios. */}
                {!r.anulado_at && esSocio && r.medio !== "compensacion" ? <button className="link" style={{ color: "var(--peligro)", fontSize: 13 }} onClick={() => anular(r)}>Anular</button> : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}
      {reintegrar ? <HojaReintegrar p={reintegrar} equipo={equipo} onCerrar={() => setReintegrar(null)}
        onListo={() => { setReintegrar(null); cargar(); window.dispatchEvent(new Event("caja-cambio")); }} /> : null}
    </>
  );
}

function HojaReintegrar({ p, equipo, onCerrar, onListo }: { p: Pendiente; equipo: Miembro[]; onCerrar: () => void; onListo: () => void }) {
  const { email: yo } = useSocio();
  const [monto, setMonto] = useState(String(p.saldo));
  const [medio, setMedio] = useState<"cuenta" | "caja">("cuenta");
  const [caja, setCaja] = useState(yo);
  const [nota, setNota] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);
  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setEnviando(true);
    try {
      const n = Number(monto.replace(/\D/g, ""));
      await rpc("admin_reintegrar", { p_persona: p.persona, p_monto: n, p_medio: medio, p_caja: medio === "caja" ? caja : null, p_nota: nota });
      avisar(n >= p.saldo ? `✓ Listo: a ${quien(p.persona, p.nombre)} no se le debe más.` : `✓ Reintegro cargado. Quedan ${pesos(p.saldo - n)}.`);
      onListo();
    } catch (err) { setError((err as Error).message); setEnviando(false); }
  }
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <form className="hoja" role="dialog" aria-modal="true" aria-labelledby="rei-titulo" onClick={(e) => e.stopPropagation()} onSubmit={guardar}>
        <div className="hoja-cabeza">
          <div>
            <h2 id="rei-titulo" style={{ fontSize: 22 }}>Reintegrar a {quien(p.persona, p.nombre)}</h2>
            <div className="ayuda" style={{ marginTop: 4 }}>Se le deben {pesos(p.saldo)}.</div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <div className="campo"><label htmlFor="rei-m">Monto</label><input id="rei-m" inputMode="numeric" required value={monto} onChange={(e) => setMonto(e.target.value)} /></div>
        <div className="campo">
          <label>¿Desde dónde se le paga?</label>
          <div style={{ display: "grid", gap: 8 }}>
            <label className={`opcion ${medio === "cuenta" ? "elegida" : ""}`}>
              <input type="radio" name="rei-medio" checked={medio === "cuenta"} onChange={() => setMedio("cuenta")} />
              <span><b>Cuenta del club</b><span className="mini" style={{ display: "block" }}>Transferencia desde la cuenta.</span></span>
            </label>
            <label className={`opcion ${medio === "caja" ? "elegida" : ""}`}>
              <input type="radio" name="rei-medio" checked={medio === "caja"} onChange={() => setMedio("caja")} />
              <span><b>Efectivo de una caja</b><span className="mini" style={{ display: "block" }}>Se descuenta del efectivo de esa persona.</span></span>
            </label>
          </div>
        </div>
        {medio === "caja" ? (
          <div className="campo"><label htmlFor="rei-c">¿De la caja de quién?</label>
            <select id="rei-c" value={caja} onChange={(e) => setCaja(e.target.value)}>
              {equipo.map((m) => <option key={m.email} value={m.email}>{m.email === yo ? `Yo (${m.nombre || m.email})` : m.nombre || m.email}</option>)}
            </select>
          </div>
        ) : null}
        <div className="campo"><label htmlFor="rei-n">Nota (opcional)</label><input id="rei-n" value={nota} onChange={(e) => setNota(e.target.value)} /></div>
        {error ? <p className="error">{error}</p> : null}
        <button className="btn btn-bloque" disabled={enviando}>{enviando ? "Guardando…" : "Reintegrar"}</button>
      </form>
    </div>
  );
}

/* ------------------------------ BALANCE ------------------------------ */

// Balance del mes (sólo socios). Los números salen de est_resultado (lo mismo que Estadísticas).
function VistaBalance() {
  const [mes, setMes] = useState(primeroDelMes);
  const [b, setB] = useState<Balance | null>(null);
  useEffect(() => { setB(null); rpc<Balance>("est_balance", { p_mes: mes }).then(setB).catch(avisarError); }, [mes]);
  const color = (n: number) => (n > 0 ? "var(--lima)" : n < 0 ? "var(--peligro)" : undefined);
  const maxCat = Math.max(1, ...(b?.gastos_por_categoria ?? []).map((c) => c.monto));
  return (
    <>
      <div className="navegar-fecha">
        <button className="btn-icono" aria-label="Mes anterior" onClick={() => setMes(moverMes(mes, -1))}>‹</button>
        <div className="actual" style={{ textTransform: "capitalize" }}>{nombreMes(mes)}</div>
        <button className="btn-icono" aria-label="Mes siguiente" onClick={() => setMes(moverMes(mes, 1))}>›</button>
      </div>
      {!b ? <div className="esqueleto" style={{ height: 240 }} /> : (
        <>
          <div className="tarjetas-num" style={{ marginBottom: 12 }}>
            <div className="num"><small>Ingresos</small><b>{pesos(b.ingresos)}</b><small>turnos {pesos(b.turnos)} · buffet {pesos(b.ventas)}</small></div>
            <div className="num"><small>Gastos</small><b>{pesos(b.gastos)}</b></div>
            <div className="num"><small>Resultado del mes</small><b style={{ color: color(b.resultado) }}>{pesos(b.resultado)}</b></div>
            <div className="num"><small>Saldo acumulado</small><b style={{ color: color(b.acumulado) }}>{pesos(b.acumulado)}</b><small>desde {fechaCorta(b.desde)}</small></div>
          </div>

          <section className="seccion">
            <h2>Gastos por categoría</h2>
            {!b.gastos_por_categoria.length ? <p className="ayuda">No hubo gastos este mes.</p> : null}
            <div style={{ display: "grid", gap: 6 }}>
              {b.gastos_por_categoria.map((c) => (
                <div key={c.categoria}>
                  <div className="fila"><span>{c.nombre}</span><b>{pesos(c.monto)}</b></div>
                  <div className="barra-balance" aria-hidden="true"><span style={{ width: `${(c.monto / maxCat) * 100}%` }} /></div>
                </div>
              ))}
            </div>
          </section>

          <section className="seccion" style={{ marginTop: 20 }}>
            <h2>Últimos 12 meses</h2>
            <div style={{ display: "grid", gap: 4 }}>
              {[...b.meses].reverse().map((m) => (
                <button key={m.mes} type="button" className={`fila-mes${m.mes === b.mes ? " actual" : ""}`} onClick={() => setMes(m.mes)}
                  aria-label={`${nombreMes(m.mes)}: resultado ${pesos(m.resultado)}`}>
                  <span style={{ textTransform: "capitalize" }}>{nombreMes(m.mes)}</span>
                  <span className="mini">+{pesos(m.ingresos)} · −{pesos(m.gastos)}</span>
                  <b style={{ color: color(m.resultado) }}>{pesos(m.resultado)}</b>
                </button>
              ))}
            </div>
          </section>
          <p className="mini" style={{ marginTop: 12 }}>Ingresos = lo cobrado (turnos y buffet), como en Estadísticas. Gastos = los cargados en Gastos, sin los anulados.</p>
        </>
      )}
    </>
  );
}

/* ------------------------------ COSTOS FIJOS ------------------------------ */

function VistaFijos({ categorias }: { categorias: Categorias }) {
  const [d, setD] = useState<{ tramos: Tramo[]; total_mes: number; total_mes_siguiente: number } | null>(null);
  const [form, setForm] = useState<{ concepto: string; categoria: string; monto: string; desde: string } | null>(null);
  const [error, setError] = useState("");
  const cargar = useCallback(() => { rpc<typeof d>("admin_costos_fijos").then(setD).catch(avisarError); }, []);
  useEffect(cargar, [cargar]);

  const porConcepto = Object.entries((d?.tramos ?? []).reduce<Record<string, Tramo[]>>((a, t) => {
    const k = t.concepto.toLowerCase(); (a[k] ??= []).push(t); return a;
  }, {}));
  const mesActual = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).slice(0, 7);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    try {
      await rpc("admin_guardar_costo_fijo", { p_concepto: form.concepto, p_categoria: form.categoria, p_monto: Number(form.monto.replace(/\D/g, "")), p_desde: form.desde + "-01" });
      setForm(null); setError(""); cargar();
    } catch (err) { setError((err as Error).message); }
  }

  if (!d) return <div className="esqueleto" />;
  return (
    <>
      <p className="ayuda" style={{ marginTop: -8 }}>
        Lo que cuesta mantener el club cada mes (alquiler, luz, seguros…). Se usa para el punto de equilibrio. Cuando algo aumenta,
        cargá un <b>nuevo tramo</b> desde el mes del aumento: los meses anteriores quedan con el valor viejo.
      </p>
      <div className="tarjetas-num" style={{ marginBottom: 12 }}>
        <div className="num"><small>Este mes</small><b>{pesos(d.total_mes)}</b></div>
        <div className="num"><small>El mes que viene</small><b>{pesos(d.total_mes_siguiente)}</b></div>
      </div>
      {!form ? <button className="btn btn-chico" style={{ marginBottom: 12 }} onClick={() => setForm({ concepto: "", categoria: "alquiler", monto: "", desde: mesActual })}>+ Nuevo costo o aumento</button> : null}
      {form ? (
        <form className="caja" onSubmit={guardar} style={{ marginBottom: 14 }}>
          <div className="campo">
            <label htmlFor="cf-c">Concepto</label>
            <input id="cf-c" list="conceptos" required value={form.concepto} onChange={(e) => setForm({ ...form, concepto: e.target.value })} placeholder="Ej. Alquiler del terreno" />
            <datalist id="conceptos">{porConcepto.map(([, ts]) => <option key={ts[0].id} value={ts[0].concepto} />)}</datalist>
            <span className="ayuda">Para un aumento, elegí el mismo concepto.</span>
          </div>
          <div className="campo">
            <label>Categoría</label>
            <div className="chips">
              {categorias.cats.filter((c) => c.activo || c.clave === form.categoria).map((c) => <button key={c.clave} type="button" className={`chip ${form.categoria === c.clave ? "activo" : ""}`} onClick={() => setForm({ ...form, categoria: c.clave })}>{c.nombre}</button>)}
            </div>
          </div>
          <div className="rejilla-2">
            <div className="campo"><label htmlFor="cf-m">Monto mensual</label><input id="cf-m" inputMode="numeric" required value={form.monto} onChange={(e) => setForm({ ...form, monto: e.target.value })} /><span className="ayuda">0 = deja de existir</span></div>
            <div className="campo"><label htmlFor="cf-d">Desde el mes</label><input id="cf-d" type="month" required value={form.desde} onChange={(e) => setForm({ ...form, desde: e.target.value })} /></div>
          </div>
          {error ? <p className="error">{error}</p> : null}
          <div style={{ display: "flex", gap: 10 }}>
            <button className="btn btn-chico">Guardar</button>
            <button type="button" className="btn btn-chico btn-secundario" onClick={() => setForm(null)}>Cancelar</button>
          </div>
        </form>
      ) : null}
      {!porConcepto.length ? <div className="vacio">Todavía no hay costos fijos cargados.</div> : null}
      <div style={{ display: "grid", gap: 8 }}>
        {porConcepto.map(([k, ts]) => (
          <div key={k} className="caja">
            <div className="fila"><b style={{ color: "var(--blanco)" }}>{ts[0].concepto}</b><span className="mini">{categorias.nombre(ts[0].categoria)}</span></div>
            {ts.map((t, i) => (
              <div key={t.id} className="pago">
                <span>Desde {nombreMes(t.vigente_desde)}{i === 0 ? <span className="insignia ok" style={{ marginLeft: 6 }}>último</span> : null}</span>
                <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  <b>{pesos(t.monto)}</b>
                  <button className="link" style={{ color: "var(--peligro)", fontSize: 13 }} onClick={async () => {
                    if (!(await confirmar({ titulo: "¿Borrar este tramo?", texto: `Costo fijo de ${pesos(t.monto)} desde ${nombreMes(t.vigente_desde)}.`, si: "Borrar tramo", no: "No borrar", peligro: true }))) return;
                    try { await rpc("admin_borrar_costo_fijo", { p_id: t.id }); cargar(); } catch (e) { avisarError(e); }
                  }}>Borrar</button>
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
