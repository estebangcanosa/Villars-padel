"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { rpc } from "@/lib/admin";
import { fechaCortaDeInstante, horaDeInstante, pesos } from "@/lib/formato";
import { PERIODOS, textoDescuento } from "@/components/admin/Cupon";
import { avisarError, confirmar } from "@/components/Dialogos";
import OpcionesRubro from "@/components/admin/OpcionesRubro";
import { normalizar, ordenarRubros, type Rubro } from "@/lib/productos";
import ConsumosSocios from "@/components/admin/ConsumosSocios";
import CuentasSocios from "@/components/admin/CuentasSocios";

type Cupon = {
  id: string; nombre: string; para: "clientes" | "equipo" | "socios"; tipo: "porcentaje" | "monto" | "turno" | "articulo" | "al_costo";
  valor: number; tope: number | null; aplica_a: "turnos" | "ventas" | "ambos"; rubro_id: string | null; rubro: string | null;
  producto_id: string | null; producto: string | null; usos_max: number | null; limite_persona: number | null;
  periodo: string; desde: string | null; vence: string | null; codigos_unicos: boolean; prefijo: string; activo: boolean;
  codigo: string | null; codigos: number; codigos_usados: number; usos: number; descontado: number;
  estado: "activo" | "inactivo" | "vencido" | "programado" | "agotado";
  rubros: string[]; rubros_nombres: string | null; tope_unidades: number | null; tope_monto: number | null;
};
type Producto = { id: string; nombre: string; activo: boolean };
type Detalle = {
  codigos: { codigo: string; usado: boolean }[];
  usos: { id: string; creado_at: string; codigo: string; persona: string; descuento: number; aplicado_por: string; vale: boolean; detalle: string }[];
};

const ESTADOS: Record<Cupon["estado"], { texto: string; clase: string }> = {
  activo: { texto: "Activo", clase: "ok" }, inactivo: { texto: "Desactivado", clase: "debe" }, vencido: { texto: "Vencido", clase: "debe" },
  programado: { texto: "Todavía no empieza", clase: "pendiente" }, agotado: { texto: "Agotado", clase: "pendiente" },
};
const DONDE: Record<string, string> = { turnos: "turnos", ventas: "el buffet", ambos: "turnos y buffet" };

const vacio = {
  id: "", nombre: "", para: "clientes", tipo: "porcentaje", valor: "", tope: "", aplica_a: "turnos", rubro_id: "", producto_id: "",
  codigos_unicos: false, codigo: "", cantidad: "10", prefijo: "", usos_max: "", limite_persona: "", periodo: "total",
  desde: "", vence: "", activo: true, rubros: [] as string[], tope_unidades: "", tope_monto: "",
};
type Form = typeof vacio;

// Atajos para los casos más comunes.
// rubro: nombre del rubro que se elige solo, si existe.
const PLANTILLAS: { texto: string; form: Partial<Form>; rubro?: string }[] = [
  { texto: "Empleados: 15 %, 2 veces por día", form: { nombre: "Descuento empleados", para: "equipo", tipo: "porcentaje", valor: "15", aplica_a: "ambos", codigo: "EQUIPO15", limite_persona: "2", periodo: "dia" } },
  { texto: "Turno gratis (sorteo)", form: { nombre: "Turno gratis sorteo", tipo: "turno", aplica_a: "turnos", codigos_unicos: true, cantidad: "1", prefijo: "SORTEO" } },
  { texto: "Bebida de regalo", form: { nombre: "Bebida de regalo", tipo: "articulo", valor: "1", aplica_a: "ventas", codigo: "BEBIDAGRATIS", limite_persona: "1", periodo: "total" }, rubro: "Bebidas" },
  { texto: "Socios: compras al costo", form: { nombre: "Socios al costo", para: "socios", tipo: "al_costo", aplica_a: "ventas", codigo: "SOCIOSALCOSTO", periodo: "mes" } },
  { texto: "10 % para clientes", form: { nombre: "10 % de descuento", tipo: "porcentaje", valor: "10", aplica_a: "turnos", codigo: "VILLARS10", limite_persona: "1", periodo: "mes" } },
];

const sinNoDigitos = (v: string) => v.replace(/\D/g, "");
const fechaCorta = (f: string) => f.split("-").reverse().join("/");

export default function Cupones() {
  const [cupones, setCupones] = useState<Cupon[] | null>(null);
  const [productos, setProductos] = useState<Producto[]>([]);
  const [rubros, setRubros] = useState<Rubro[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [detalleDe, setDetalleDe] = useState<Cupon | null>(null);
  const [filtro, setFiltro] = useState<"vigentes" | "todos">("vigentes");
  const [vista, setVista] = useState<"cupones" | "consumos" | "cuentas">("cupones");
  const refForm = useRef<HTMLFormElement>(null);

  const cargar = useCallback(() => rpc<Cupon[]>("admin_cupones").then(setCupones).catch(avisarError), []);
  useEffect(() => {
    cargar();
    rpc<Producto[]>("admin_productos").then((l) => setProductos(l.filter((p) => p.activo))).catch(() => {});
    rpc<Rubro[]>("admin_rubros").then(setRubros).catch(() => {});
  }, [cargar]);
  const abierto = form ? form.id || "nuevo" : "";
  useEffect(() => { if (abierto) refForm.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [abierto]);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setError(""); setGuardando(true);
    try {
      await rpc("admin_guardar_cupon", { p: form });
      setForm(null); cargar();
    } catch (err) { setError((err as Error).message); }
    setGuardando(false);
  }

  function editar(c: Cupon) {
    setError("");
    setForm({
      id: c.id, nombre: c.nombre, para: c.para, tipo: c.tipo, valor: c.valor ? String(c.valor) : "", tope: c.tope ? String(c.tope) : "",
      aplica_a: c.aplica_a, rubro_id: c.rubro_id ?? "", producto_id: c.producto_id ?? "", codigos_unicos: c.codigos_unicos,
      codigo: c.codigo ?? "", cantidad: "", prefijo: c.prefijo, usos_max: c.usos_max ? String(c.usos_max) : "",
      limite_persona: c.limite_persona ? String(c.limite_persona) : "", periodo: c.periodo, desde: c.desde ?? "", vence: c.vence ?? "",
      activo: c.activo, rubros: c.rubros ?? [], tope_unidades: c.tope_unidades ? String(c.tope_unidades) : "",
      tope_monto: c.tope_monto ? String(c.tope_monto) : "",
    });
  }

  async function borrar(c: Cupon) {
    if (!(await confirmar({ titulo: `¿Borrar el cupón "${c.nombre}"?`, si: "Borrar cupón", no: "No borrar", peligro: true }))) return;
    try { await rpc("admin_borrar_cupon", { p_id: c.id }); cargar(); } catch (e) { avisarError(e); }
  }

  const f = form;
  const set = (cambios: Partial<Form>) => setForm((x) => (x ? { ...x, ...cambios } : x));
  const usaVentas = f && (f.tipo === "articulo" || ((f.tipo === "porcentaje" || f.tipo === "monto") && f.aplica_a !== "turnos"));

  const formulario = f ? (
    <form ref={refForm} className="caja" onSubmit={guardar} style={{ marginBottom: 16, borderColor: "var(--lima)", scrollMarginTop: 130 }}>
      <h2 style={{ fontSize: 20, marginBottom: 12 }}>{f.id ? "Editar cupón" : "Nuevo cupón"}</h2>
      {!f.id ? (
        <div style={{ marginBottom: 14 }}>
          <div className="mini" style={{ marginBottom: 6 }}>Empezar de una plantilla</div>
          <div className="chips">
            {PLANTILLAS.map((p) => <button key={p.texto} type="button" className="chip" onClick={() => setForm({ ...vacio, ...p.form,
              rubro_id: rubros.find((r) => !r.padre_id && r.activo && p.rubro && normalizar(r.nombre) === normalizar(p.rubro))?.id ?? "" })}>{p.texto}</button>)}
          </div>
        </div>
      ) : null}

      <div className="campo"><label htmlFor="cu-n">Nombre</label>
        <input id="cu-n" required value={f.nombre} onChange={(e) => set({ nombre: e.target.value })} placeholder='Ej. "Verano 20 %" o "Descuento empleados"' />
      </div>

      <div className="campo">
        <label>¿Para quién?</label>
        <div className="segmentado" role="group" style={{ width: "fit-content" }}>
          <button type="button" aria-pressed={f.para === "clientes"} disabled={f.tipo === "al_costo"} onClick={() => set({ para: "clientes" })}>Clientes</button>
          <button type="button" aria-pressed={f.para === "equipo"} disabled={f.tipo === "al_costo"} onClick={() => set({ para: "equipo" })}>Equipo (empleados)</button>
          <button type="button" aria-pressed={f.para === "socios"} onClick={() => set({ para: "socios" })}>Socios</button>
        </div>
        <span className="ayuda">
          {f.para === "clientes"
            ? "Lo usa el cliente al reservar por la web, o se lo aplican en la agenda o en Ventas. El límite por persona cuenta por celular."
            : f.para === "equipo"
              ? "Lo aplica cada empleado para sí mismo en Ventas o en la agenda. El límite por persona cuenta por usuario del panel."
              : "Sólo lo puede usar un socio, para sí mismo (lo controla la base). Los empleados no lo ven."}
        </span>
      </div>

      <div className="campo">
        <label>Tipo de descuento</label>
        <div className="chips">
          {([["porcentaje", "% Porcentaje"], ["monto", "$ Monto fijo"], ["turno", "Turno gratis"], ["articulo", "Artículo gratis"], ["al_costo", "Al costo (socios)"]] as const).map(([k, t]) => (
            <button key={k} type="button" className={`chip ${f.tipo === k ? "activo" : ""}`} disabled={!!f.id && f.codigos_unicos && k === "al_costo"}
              onClick={() => set({ tipo: k, aplica_a: k === "turno" ? "turnos" : k === "articulo" || k === "al_costo" ? "ventas" : f.aplica_a,
                valor: k === "articulo" && !f.valor ? "1" : f.valor, ...(k === "al_costo" ? { para: "socios", codigos_unicos: false } : {}) })}>{t}</button>
          ))}
        </div>
      </div>

      {f.tipo === "porcentaje" ? (
        <div className="rejilla-2">
          <div className="campo"><label htmlFor="cu-v">Porcentaje</label>
            <input id="cu-v" inputMode="numeric" required value={f.valor} onChange={(e) => set({ valor: sinNoDigitos(e.target.value) })} placeholder="Ej. 15" />
          </div>
          <div className="campo"><label htmlFor="cu-t">Tope de descuento ($)</label>
            <input id="cu-t" inputMode="numeric" value={f.tope} onChange={(e) => set({ tope: sinNoDigitos(e.target.value) })} placeholder="Sin tope" />
          </div>
        </div>
      ) : null}
      {f.tipo === "monto" ? (
        <div className="campo"><label htmlFor="cu-m">Monto a descontar ($)</label>
          <input id="cu-m" inputMode="numeric" required value={f.valor} onChange={(e) => set({ valor: sinNoDigitos(e.target.value) })} placeholder="Ej. 5000" />
        </div>
      ) : null}
      {f.tipo === "articulo" ? (
        <>
          <div className="rejilla-2">
            <div className="campo"><label htmlFor="cu-p">Producto</label>
              <select id="cu-p" value={f.producto_id} onChange={(e) => set({ producto_id: e.target.value, rubro_id: e.target.value ? "" : f.rubro_id })}>
                <option value="">Cualquiera del rubro →</option>
                {productos.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
              </select>
            </div>
            <div className="campo"><label htmlFor="cu-c">Rubro</label>
              <select id="cu-c" value={f.rubro_id} disabled={!!f.producto_id} onChange={(e) => set({ rubro_id: e.target.value })}>
                <OpcionesRubro rubros={rubros} actual={f.rubro_id} vacio="—" />
              </select>
            </div>
          </div>
          <div className="campo"><label htmlFor="cu-u">Unidades gratis</label>
            <input id="cu-u" inputMode="numeric" value={f.valor} onChange={(e) => set({ valor: sinNoDigitos(e.target.value) })} style={{ maxWidth: 120 }} />
            <span className="ayuda">Si eligen un rubro (incluye sus subrubros), se regalan las unidades más baratas de la venta.</span>
          </div>
        </>
      ) : null}

      {f.tipo === "al_costo" ? (
        <>
          <p className="ayuda" style={{ marginTop: 0 }}>
            En Ventas → “Consumo de socio (al costo)”, cada producto cuesta su costo actual (nunca más que el precio de venta).
            Los productos sin costo cargado no se pueden agregar. La venta se cobra igual y en la ganancia cuenta como margen 0.
          </p>
          <div className="campo">
            <label>Sólo estos rubros (opcional)</label>
            <div className="chips">
              {ordenarRubros(rubros).filter((r) => r.activo || f.rubros.includes(r.id)).map((r) => {
                const sel = f.rubros.includes(r.id);
                const padre = r.padre_id ? rubros.find((x) => x.id === r.padre_id) : null;
                return (
                  <button key={r.id} type="button" className={`chip ${sel ? "activo" : ""}`} aria-pressed={sel}
                    onClick={() => set({ rubros: sel ? f.rubros.filter((x) => x !== r.id) : [...f.rubros, r.id] })}>
                    {padre ? `${padre.nombre} › ` : ""}{r.nombre}
                  </button>
                );
              })}
            </div>
            <span className="ayuda">{f.rubros.length ? "Un rubro incluye sus subrubros." : "Sin elegir = todos los productos."}</span>
          </div>
          <div className="rejilla-2">
            <div className="campo"><label htmlFor="cu-tu">Tope de unidades</label>
              <input id="cu-tu" inputMode="numeric" value={f.tope_unidades} onChange={(e) => set({ tope_unidades: sinNoDigitos(e.target.value) })} placeholder="Sin tope" />
            </div>
            <div className="campo"><label htmlFor="cu-tm">Tope en $ (lo que paga al costo)</label>
              <input id="cu-tm" inputMode="numeric" value={f.tope_monto} onChange={(e) => set({ tope_monto: sinNoDigitos(e.target.value) })} placeholder="Sin tope" />
            </div>
          </div>
          <div className="campo"><label htmlFor="cu-per">Los topes son por socio y</label>
            <select id="cu-per" value={f.periodo} onChange={(e) => set({ periodo: e.target.value })} style={{ width: "auto" }}>
              {Object.entries(PERIODOS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
        </>
      ) : null}

      {f.tipo === "porcentaje" || f.tipo === "monto" ? (
        <div className="campo">
          <label>Se usa en</label>
          <div className="segmentado" role="group" style={{ width: "fit-content" }}>
            <button type="button" aria-pressed={f.aplica_a === "turnos"} onClick={() => set({ aplica_a: "turnos" })}>Turnos</button>
            <button type="button" aria-pressed={f.aplica_a === "ventas"} onClick={() => set({ aplica_a: "ventas" })}>Buffet</button>
            <button type="button" aria-pressed={f.aplica_a === "ambos"} onClick={() => set({ aplica_a: "ambos" })}>Los dos</button>
          </div>
        </div>
      ) : null}
      {usaVentas && f.tipo !== "articulo" ? (
        <div className="campo"><label htmlFor="cu-cat">En el buffet, sólo para</label>
          <select id="cu-cat" value={f.rubro_id} onChange={(e) => set({ rubro_id: e.target.value })}>
            <OpcionesRubro rubros={rubros} actual={f.rubro_id} vacio="Todos los productos" />
          </select>
        </div>
      ) : null}

      <h3 style={{ fontSize: 16, margin: "18px 0 8px" }}>Códigos</h3>
      {!f.id ? (
        <>
          {f.tipo !== "al_costo" ? (
            <div className="segmentado" role="group" style={{ width: "fit-content", marginBottom: 10 }}>
              <button type="button" aria-pressed={!f.codigos_unicos} onClick={() => set({ codigos_unicos: false })}>Un código para todos</button>
              <button type="button" aria-pressed={f.codigos_unicos} onClick={() => set({ codigos_unicos: true })}>Códigos únicos</button>
            </div>
          ) : null}
          {f.codigos_unicos ? (
            <div className="rejilla-2">
              <div className="campo"><label htmlFor="cu-q">Cantidad de códigos</label>
                <input id="cu-q" inputMode="numeric" required value={f.cantidad} onChange={(e) => set({ cantidad: sinNoDigitos(e.target.value) })} />
                <span className="ayuda">Cada código sirve una sola vez.</span>
              </div>
              <div className="campo"><label htmlFor="cu-pre">Prefijo (opcional)</label>
                <input id="cu-pre" value={f.prefijo} maxLength={12} onChange={(e) => set({ prefijo: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })} placeholder="Ej. SORTEO" />
                <span className="ayuda">Quedan como {f.prefijo ? `${f.prefijo}-` : ""}K7M2QX</span>
              </div>
            </div>
          ) : (
            <div className="campo"><label htmlFor="cu-cod">Código</label>
              <input id="cu-cod" required value={f.codigo} maxLength={30} onChange={(e) => set({ codigo: e.target.value.toUpperCase().replace(/\s/g, "") })} placeholder="Ej. VERANO20" />
              <span className="ayuda">Letras sin acentos, números o guiones. No distingue mayúsculas.</span>
            </div>
          )}
        </>
      ) : (
        <p className="ayuda" style={{ marginTop: 0 }}>
          {f.codigos_unicos ? "Códigos únicos: para sumar más, usá “Códigos y usos”." : <>Código: <b>{f.codigo}</b> (no se cambia; si querés otro, creá un cupón nuevo).</>}
        </p>
      )}

      <h3 style={{ fontSize: 16, margin: "18px 0 8px" }}>Límites</h3>
      {!f.codigos_unicos ? (
        <div className="campo"><label htmlFor="cu-max">Usos en total (entre todos)</label>
          <input id="cu-max" inputMode="numeric" value={f.usos_max} onChange={(e) => set({ usos_max: sinNoDigitos(e.target.value) })} placeholder="Sin límite" style={{ maxWidth: 160 }} />
        </div>
      ) : null}
      <div className="campo">
        <label htmlFor="cu-lp">Cada {f.para === "equipo" ? "empleado" : f.para === "socios" ? "socio" : "persona"} lo puede usar</label>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input id="cu-lp" inputMode="numeric" value={f.limite_persona} onChange={(e) => set({ limite_persona: sinNoDigitos(e.target.value) })} placeholder="Sin límite" style={{ maxWidth: 110 }} />
          <span>{f.limite_persona === "1" ? "vez" : "veces"}</span>
          <select value={f.periodo} onChange={(e) => set({ periodo: e.target.value })} style={{ width: "auto" }} aria-label="Período" disabled={f.tipo === "al_costo"}>
            {Object.entries(PERIODOS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        {f.para === "clientes" && f.limite_persona ? <span className="ayuda">En el buffet se pide el celular del cliente para controlarlo.</span> : null}
      </div>
      <div className="rejilla-2">
        <div className="campo"><label htmlFor="cu-d">Válido desde</label><input id="cu-d" type="date" value={f.desde} onChange={(e) => set({ desde: e.target.value })} /></div>
        <div className="campo"><label htmlFor="cu-ve">Vence (último día)</label><input id="cu-ve" type="date" value={f.vence} onChange={(e) => set({ vence: e.target.value })} /></div>
      </div>
      {f.id ? (
        <label style={{ display: "flex", gap: 8, marginBottom: 12 }}>
          <input type="checkbox" checked={f.activo} onChange={(e) => set({ activo: e.target.checked })} /> Activo (se puede usar)
        </label>
      ) : null}

      {error ? <p className="error">{error}</p> : null}
      <div style={{ display: "flex", gap: 10 }}>
        <button className="btn btn-chico" disabled={guardando}>{guardando ? "Guardando…" : "Guardar"}</button>
        <button type="button" className="btn btn-chico btn-secundario" onClick={() => setForm(null)}>Cancelar</button>
      </div>
    </form>
  ) : null;

  const lista = (cupones ?? []).filter((c) => filtro === "todos" || c.estado === "activo" || c.estado === "programado");

  return (
    <>
      <div className="cabecera-admin">
        <h1>Cupones</h1>
        {vista === "cupones" ? (
          <div className="segmentado" role="group" aria-label="Mostrar">
            <button aria-pressed={filtro === "vigentes"} onClick={() => setFiltro("vigentes")}>Vigentes</button>
            <button aria-pressed={filtro === "todos"} onClick={() => setFiltro("todos")}>Todos</button>
          </div>
        ) : null}
      </div>
      <div className="segmentado" role="tablist" aria-label="Vista" style={{ marginBottom: 12 }}>
        <button role="tab" aria-pressed={vista === "cupones"} aria-selected={vista === "cupones"} onClick={() => setVista("cupones")}>Cupones</button>
        <button role="tab" aria-pressed={vista === "consumos"} aria-selected={vista === "consumos"} onClick={() => setVista("consumos")}>Consumos de socios</button>
        <button role="tab" aria-pressed={vista === "cuentas"} aria-selected={vista === "cuentas"} onClick={() => setVista("cuentas")}>Cuentas</button>
      </div>
      {vista === "cuentas" ? <CuentasSocios /> : vista === "consumos" ? <ConsumosSocios /> : <>
      <p className="ayuda" style={{ marginTop: 0 }}>
        Descuentos para clientes (se usan al reservar por la web, en la agenda o en Ventas) para el equipo (cada empleado los aplica para sí en Ventas o en la agenda) y para socios (compras al costo en el buffet).
      </p>

      {!form ? <button className="btn btn-chico" style={{ marginBottom: 14 }} onClick={() => { setError(""); setForm({ ...vacio }); }}>+ Nuevo cupón</button> : null}
      {form && !form.id ? formulario : null}

      {cupones === null ? <div className="esqueleto" style={{ height: 200 }} /> : null}
      {cupones && !lista.length && !form ? <div className="vacio">{cupones.length ? "No hay cupones vigentes." : "Todavía no hay cupones."}</div> : null}

      <div style={{ display: "grid", gap: 8 }}>
        {lista.map((c) => {
          if (form?.id === c.id) return <div key={c.id}>{formulario}</div>;
          const est = ESTADOS[c.estado];
          return (
            <div key={c.id} className="caja" style={{ opacity: c.estado === "activo" || c.estado === "programado" ? 1 : 0.6 }}>
              <div className="fila">
                <span>
                  <b style={{ color: "var(--blanco)" }}>{c.nombre}</b>
                  <span className="mini" style={{ display: "block" }}>
                    {c.para === "equipo" ? "👥 Equipo" : c.para === "socios" ? "🤝 Socios" : "🙋 Clientes"} · {textoDescuento(c)} · en {DONDE[c.aplica_a]}
                    {c.rubro && c.tipo !== "articulo" ? ` (sólo ${c.rubro})` : ""}
                    {c.tipo === "al_costo" && c.rubros_nombres ? ` (sólo ${c.rubros_nombres})` : ""}
                  </span>
                </span>
                <span className={`insignia ${est.clase}`} style={{ height: "fit-content" }}>{est.texto}</span>
              </div>
              <div className="mini" style={{ marginTop: 6 }}>
                {c.codigos_unicos
                  ? <>{c.codigos} códigos únicos · {c.codigos_usados} usados</>
                  : <>Código <b style={{ color: "var(--blanco)", letterSpacing: 1 }}>{c.codigo}</b>
                      {c.codigo ? <button className="link" style={{ fontSize: 12, marginLeft: 6 }} onClick={() => navigator.clipboard?.writeText(c.codigo!)}>copiar</button> : null}
                      {" · "}{c.usos}{c.usos_max ? ` de ${c.usos_max}` : ""} usos</>}
                {c.limite_persona ? ` · máx. ${c.limite_persona} ${PERIODOS[c.periodo]} por ${c.para === "equipo" ? "empleado" : c.para === "socios" ? "socio" : "persona"}` : ""}
                {c.tope_unidades ? ` · hasta ${c.tope_unidades} u. ${PERIODOS[c.periodo]}` : ""}
                {c.tope_monto ? ` · hasta ${pesos(c.tope_monto)} ${PERIODOS[c.periodo]}` : ""}
                {c.desde ? ` · desde ${fechaCorta(c.desde)}` : ""}
                {c.vence ? ` · vence ${fechaCorta(c.vence)}` : ""}
                {c.descontado ? ` · descontado ${pesos(c.descontado)}` : ""}
              </div>
              <div style={{ display: "flex", gap: 6, marginTop: 10, flexWrap: "wrap" }}>
                <button className="btn btn-chico btn-secundario" onClick={() => editar(c)}>Editar</button>
                <button className="btn btn-chico btn-azul" onClick={() => setDetalleDe(c)}>Códigos y usos</button>
                {c.usos === 0 ? <button className="btn btn-chico btn-peligro" onClick={() => borrar(c)}>Borrar</button> : null}
              </div>
            </div>
          );
        })}
      </div>
      {detalleDe ? <HojaDetalle c={detalleDe} onCerrar={() => setDetalleDe(null)} onCambio={cargar} /> : null}
      </>}
    </>
  );
}

function HojaDetalle({ c, onCerrar, onCambio }: { c: Cupon; onCerrar: () => void; onCambio: () => void }) {
  const [d, setD] = useState<Detalle | null>(null);
  const [mas, setMas] = useState("10");
  const [copiado, setCopiado] = useState(false);
  const cargar = useCallback(() => rpc<Detalle>("admin_cupon_detalle", { p_id: c.id }).then(setD).catch(avisarError), [c.id]);
  useEffect(() => { cargar(); }, [cargar]);

  const libres = d?.codigos.filter((x) => !x.usado).map((x) => x.codigo) ?? [];
  async function agregar() {
    try { await rpc("admin_cupon_agregar_codigos", { p_id: c.id, p_cantidad: Number(mas) }); cargar(); onCambio(); }
    catch (e) { avisarError(e); }
  }

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()}>
        <div className="hoja-cabeza">
          <div>
            <h2 style={{ fontSize: 22 }}>{c.nombre}</h2>
            <div className="ayuda">{textoDescuento(c)} · {c.usos} usos · descontado {pesos(c.descontado)}</div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        {!d ? <div className="esqueleto" style={{ height: 120 }} /> : (
          <>
            {c.codigos_unicos ? (
              <>
                <h3 style={{ fontSize: 16, margin: "0 0 6px" }}>Códigos ({libres.length} sin usar de {d.codigos.length})</h3>
                <div style={{ display: "flex", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
                  <button className="btn btn-chico btn-secundario" disabled={!libres.length} onClick={() => {
                    navigator.clipboard?.writeText(libres.join("\n")); setCopiado(true); setTimeout(() => setCopiado(false), 2000);
                  }}>{copiado ? "✓ Copiados" : "Copiar los sin usar"}</button>
                  <input className="input-simple" inputMode="numeric" value={mas} onChange={(e) => setMas(e.target.value.replace(/\D/g, ""))} style={{ width: 80 }} aria-label="Cantidad de códigos a agregar" />
                  <button className="btn btn-chico btn-azul" disabled={!Number(mas)} onClick={agregar}>Agregar códigos</button>
                </div>
                <div className="chips" style={{ maxHeight: 200, overflow: "auto", marginBottom: 14 }}>
                  {d.codigos.map((x) => (
                    <span key={x.codigo} className="chip" style={{ fontFamily: "monospace", textDecoration: x.usado ? "line-through" : undefined, opacity: x.usado ? 0.5 : 1 }}>{x.codigo}</span>
                  ))}
                </div>
              </>
            ) : null}
            <h3 style={{ fontSize: 16, margin: "0 0 6px" }}>Usos</h3>
            {!d.usos.length ? <p className="ayuda">Todavía no se usó.</p> : null}
            {d.usos.map((u) => (
              <div key={u.id} className="pago" style={{ opacity: u.vale ? 1 : 0.5 }}>
                <span>
                  {u.detalle || "—"}{c.codigos_unicos ? <> · <span style={{ fontFamily: "monospace" }}>{u.codigo}</span></> : null}
                  <span className="mini" style={{ display: "block" }}>
                    {fechaCortaDeInstante(u.creado_at)} {horaDeInstante(u.creado_at)} · {c.para === "clientes" ? u.persona : u.persona.split("@")[0]}
                    {" · "}aplicó {u.aplicado_por.split("@")[0]}{u.vale ? "" : " · no cuenta"}
                  </span>
                </span>
                <b style={{ textDecoration: u.vale ? undefined : "line-through" }}>−{pesos(u.descuento)}</b>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
