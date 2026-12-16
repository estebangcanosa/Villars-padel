"use client";

import { useCallback, useEffect, useState } from "react";
import { rpc } from "@/lib/admin";
import { useSocio } from "@/components/admin/Panel";
import { fechaCortaDeInstante, horaDeInstante, pesos } from "@/lib/formato";
import { avisar, avisarError, confirmar } from "@/components/Dialogos";

type Caja = {
  persona: string; nombre: string; rol: string; cobros_turnos: number; ventas: number; devoluciones: number;
  gastos: number; liquidado: number; senas_fijos: number; recibido: number; pendiente_confirmar: number; saldo: number; ultima_liquidacion: string | null;
};
type Liquidacion = {
  id: string; persona: string; nombre: string; monto: number; recibido_por: string; recibido_nombre: string; nota: string;
  creado_at: string; anulado_at: string | null; destino: "cuenta" | "socio"; estado: "pendiente" | "confirmada";
  confirmado_por: string | null; confirmado_at: string | null;
};
type Gasto = { id: string; fecha: string; concepto: string; categoria: string; monto: number; medio: string; pagado_por: string; pagado_por_nombre: string; nota: string; anulado_at: string | null };
type Tramo = { id: string; concepto: string; categoria: string; monto: number; vigente_desde: string };
type Miembro = { email: string; nombre: string; rol: string };
type Transferencia = {
  tipo: "turno" | "venta" | "sena_fijo"; id: string; monto: number; registro: string; registro_nombre: string;
  creado_at: string; nota: string; detalle: string;
};

const CATEGORIAS: Record<string, string> = { alquiler: "Alquiler", luz: "Luz", mantenimiento: "Mantenimiento", insumos: "Insumos", otros: "Otros" };
const MEDIOS: Record<string, string> = { cuenta: "Cuenta del club", caja: "Efectivo de una caja", otro: "Otro" };
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const nombreMes = (f: string) => `${MESES[Number(f.slice(5, 7)) - 1]} ${f.slice(0, 4)}`;
const quien = (email: string, nombre?: string) => nombre || email.split("@")[0];

export default function CajaYGastos() {
  const [vista, setVista] = useState<"caja" | "gastos" | "fijos">("caja");
  const [equipo, setEquipo] = useState<Miembro[]>([]);
  useEffect(() => { rpc<Miembro[]>("admin_socios").then(setEquipo).catch(() => {}); }, []);
  return (
    <>
      <div className="cabecera-admin">
        <h1>Caja y gastos</h1>
        <div className="segmentado" role="group" aria-label="Sección">
          <button aria-pressed={vista === "caja"} onClick={() => setVista("caja")}>Caja</button>
          <button aria-pressed={vista === "gastos"} onClick={() => setVista("gastos")}>Gastos</button>
          <button aria-pressed={vista === "fijos"} onClick={() => setVista("fijos")}>Costos fijos</button>
        </div>
      </div>
      {vista === "caja" ? <VistaCaja /> : null}
      {vista === "gastos" ? <VistaGastos equipo={equipo} /> : null}
      {vista === "fijos" ? <VistaFijos /> : null}
    </>
  );
}

/* ------------------------- TRANSFERENCIAS ------------------------- */

// Transferencias que cargó un empleado: un socio mira la cuenta del club y confirma si llegaron.
// (Para el empleado no cambia nada; las que carga un socio no aparecen acá.)
const SI_NO_LLEGO: Record<Transferencia["tipo"], string> = {
  turno: "Se anula este cobro y el turno vuelve a deber esa plata. Queda registrado en Cambios.",
  venta: "Se anula la venta y vuelve el stock. Queda registrado en Cambios.",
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
      await rpc("admin_verificar_transferencia", { p_tipo: t.tipo, p_id: t.id, p_llego: llego });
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
        Efectivo que tiene cada uno: cobros en efectivo (turnos, buffet y señas de fijos) + lo que recibió de otros − devoluciones en efectivo − gastos pagados con su caja − lo que ya rindió.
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

function VistaGastos({ equipo }: { equipo: Miembro[] }) {
  const [mes, setMes] = useState("");
  const [gastos, setGastos] = useState<Gasto[] | null>(null);
  const [nuevo, setNuevo] = useState(false);

  useEffect(() => { rpc<{ hoy: string }>("info_publica").then((i) => setMes(i.hoy.slice(0, 7) + "-01")); }, []);
  const cargar = useCallback(() => {
    if (!mes) return;
    const [a, m] = mes.split("-").map(Number);
    const fin = new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
    setGastos(null);
    rpc<Gasto[]>("admin_gastos", { p_desde: mes, p_hasta: fin }).then(setGastos).catch(avisarError);
  }, [mes]);
  useEffect(cargar, [cargar]);

  const mover = (n: number) => {
    const [a, m] = mes.split("-").map(Number);
    const d = new Date(Date.UTC(a, m - 1 + n, 1));
    setMes(d.toISOString().slice(0, 10));
  };
  const validos = (gastos ?? []).filter((g) => !g.anulado_at);
  const total = validos.reduce((a, g) => a + g.monto, 0);
  const porCat = Object.entries(validos.reduce<Record<string, number>>((a, g) => ({ ...a, [g.categoria]: (a[g.categoria] ?? 0) + g.monto }), {}));

  if (!mes) return <div className="esqueleto" />;
  return (
    <>
      <div className="navegar-fecha">
        <button className="btn-icono" aria-label="Mes anterior" onClick={() => mover(-1)}>‹</button>
        <div className="actual" style={{ textTransform: "capitalize" }}>{nombreMes(mes)}</div>
        <button className="btn-icono" aria-label="Mes siguiente" onClick={() => mover(1)}>›</button>
      </div>
      <div className="tarjetas-num" style={{ marginBottom: 12 }}>
        <div className="num"><small>Gastos del mes</small><b>{pesos(total)}</b></div>
        {porCat.map(([c, v]) => <div key={c} className="num"><small>{CATEGORIAS[c] ?? c}</small><b>{pesos(v)}</b></div>)}
      </div>
      {!nuevo ? <button className="btn btn-chico" style={{ marginBottom: 12 }} onClick={() => setNuevo(true)}>+ Nuevo gasto</button> : null}
      {nuevo ? <FormGasto equipo={equipo} onCerrar={() => setNuevo(false)} onListo={() => { setNuevo(false); cargar(); }} /> : null}
      {gastos === null ? <div className="esqueleto" /> : null}
      {gastos && !gastos.length ? <div className="vacio">No hay gastos cargados en este mes.</div> : null}
      <div style={{ display: "grid", gap: 8 }}>
        {gastos?.map((g) => (
          <div key={g.id} className="caja" style={{ opacity: g.anulado_at ? 0.5 : 1 }}>
            <div className="fila">
              <span><b style={{ color: "var(--blanco)" }}>{g.concepto}</b><span className="mini" style={{ display: "block" }}>
                {g.fecha.split("-").reverse().join("/")} · {CATEGORIAS[g.categoria]} · {g.medio === "caja" ? `caja de ${quien(g.pagado_por, g.pagado_por_nombre)}` : MEDIOS[g.medio]}
                {g.nota ? ` · ${g.nota}` : ""}{g.anulado_at ? " · ANULADO" : ""}
              </span></span>
              <b style={{ textDecoration: g.anulado_at ? "line-through" : undefined }}>{pesos(g.monto)}</b>
            </div>
            {!g.anulado_at ? (
              <button className="link" style={{ color: "var(--peligro)", fontSize: 13 }} onClick={async () => {
                if (!(await confirmar({ titulo: `¿Anular el gasto "${g.concepto}"?`, texto: `${pesos(g.monto)}. Deja de contar en los gastos del mes.`, si: "Anular gasto", no: "No anular", peligro: true }))) return;
                try { await rpc("admin_anular_gasto", { p_id: g.id }); cargar(); } catch (e) { avisarError(e); }
              }}>Anular</button>
            ) : null}
          </div>
        ))}
      </div>
    </>
  );
}

function FormGasto({ equipo, onCerrar, onListo }: { equipo: Miembro[]; onCerrar: () => void; onListo: () => void }) {
  const hoy = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
  const [f, setF] = useState({ fecha: hoy, concepto: "", categoria: "insumos", monto: "", medio: "cuenta", pagado_por: "", nota: "" });
  const [error, setError] = useState("");
  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    try { await rpc("admin_guardar_gasto", { p: { ...f, monto: Number(f.monto.replace(/\D/g, "")) } }); onListo(); }
    catch (err) { setError((err as Error).message); }
  }
  return (
    <form className="caja" onSubmit={guardar} style={{ marginBottom: 14 }}>
      <h2 style={{ fontSize: 20, marginBottom: 12 }}>Nuevo gasto</h2>
      <div className="rejilla-2">
        <div className="campo"><label htmlFor="g-f">Fecha</label><input id="g-f" type="date" required value={f.fecha} onChange={(e) => setF({ ...f, fecha: e.target.value })} /></div>
        <div className="campo"><label htmlFor="g-m">Monto</label><input id="g-m" inputMode="numeric" required value={f.monto} onChange={(e) => setF({ ...f, monto: e.target.value })} /></div>
      </div>
      <div className="campo"><label htmlFor="g-c">Concepto</label><input id="g-c" required value={f.concepto} onChange={(e) => setF({ ...f, concepto: e.target.value })} placeholder="Ej. Arreglo de la red" /></div>
      <div className="campo">
        <label>Categoría</label>
        <div className="chips">
          {Object.entries(CATEGORIAS).map(([k, v]) => <button key={k} type="button" className={`chip ${f.categoria === k ? "activo" : ""}`} onClick={() => setF({ ...f, categoria: k })}>{v}</button>)}
        </div>
      </div>
      <div className="campo">
        <label>¿Con qué se pagó?</label>
        <div className="chips">
          {Object.entries(MEDIOS).map(([k, v]) => <button key={k} type="button" className={`chip ${f.medio === k ? "activo" : ""}`} onClick={() => setF({ ...f, medio: k })}>{v}</button>)}
        </div>
      </div>
      {f.medio === "caja" ? (
        <div className="campo">
          <label htmlFor="g-p">¿De la caja de quién?</label>
          <select id="g-p" required value={f.pagado_por} onChange={(e) => setF({ ...f, pagado_por: e.target.value })}>
            <option value="">Elegí</option>
            {equipo.map((m) => <option key={m.email} value={m.email}>{m.nombre || m.email}</option>)}
          </select>
          <span className="ayuda">Se descuenta del efectivo que tiene esa persona.</span>
        </div>
      ) : null}
      <div className="campo"><label htmlFor="g-n">Nota (opcional)</label><input id="g-n" value={f.nota} onChange={(e) => setF({ ...f, nota: e.target.value })} /></div>
      {error ? <p className="error">{error}</p> : null}
      <div style={{ display: "flex", gap: 10 }}>
        <button className="btn btn-chico">Guardar gasto</button>
        <button type="button" className="btn btn-chico btn-secundario" onClick={onCerrar}>Cancelar</button>
      </div>
    </form>
  );
}

/* ------------------------------ COSTOS FIJOS ------------------------------ */

function VistaFijos() {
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
              {Object.entries(CATEGORIAS).map(([k, v]) => <button key={k} type="button" className={`chip ${form.categoria === k ? "activo" : ""}`} onClick={() => setForm({ ...form, categoria: k })}>{v}</button>)}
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
            <div className="fila"><b style={{ color: "var(--blanco)" }}>{ts[0].concepto}</b><span className="mini">{CATEGORIAS[ts[0].categoria]}</span></div>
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
