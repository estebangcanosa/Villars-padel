"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { rpc, type Correccion } from "@/lib/admin";
import { useSocio } from "@/components/admin/Panel";
import { fechaLarga, horaDeInstante, pesos, sumarDias } from "@/lib/formato";
import CampoCupon from "@/components/admin/Cupon";
import { EstadoCobro, HojaCorregir } from "@/components/admin/CorregirCobro";
import OpcionesRubro from "@/components/admin/OpcionesRubro";
import { avisar, avisarError, confirmar, pedirMonto } from "@/components/Dialogos";
import Escaner, { prepararSonido, senalLectura } from "@/components/admin/Escaner";
import CargaPorCodigo from "@/components/admin/CargaPorCodigo";
import { buscarPorCodigo, limpiarCodigo, pareceCodigo } from "@/lib/lector";
import { descargarCSV } from "@/lib/csv";
import { motivoNoAlCosto, precioAlCosto, quedaDelTope, resumenAlCosto, textoMetodo } from "@/lib/alCosto";
import {
  armarNombre, filtrarProductos, ordenarRubros, posicionRubro, rubroDe, rutaRubro, textoTamano, UNIDADES,
  type Filtro, type ProductoVenta, type Rubro,
} from "@/lib/productos";

type Producto = ProductoVenta;
type FiltroProductos = Required<Filtro> & { texto: string };
const SIN_FILTRO: FiltroProductos = { texto: "", rubro: null, subrubro: null };

// Margen sobre el precio de venta: (precio − costo) / precio
const margen = (precio: number, costo?: number | null) =>
  costo == null || !precio ? null : Math.round(((precio - costo) / precio) * 100);
type Venta = {
  id: string; creado_at: string; vendido_por: string; metodo: string; total: number; nota: string;
  anulada_at: string | null; anulada_por: string | null; descuento: number; cupon: string | null; consumo_socio?: boolean;
  por_confirmar?: boolean; // sólo llega en true a los socios: transferencia de un empleado sin confirmar
  items: { nombre: string; cantidad: number; precio_unit: number; subtotal: number }[];
} & Correccion;
type Movimiento = { id: string; cantidad: number; motivo: string; quien: string; nota: string; creado_at: string; costo_unit: number | null };
type Costo = { fecha: string; costo: number; origen: "ingreso" | "inicial" | "edicion"; cantidad: number | null; quien: string };

// Cupón al costo vigente para el socio que usa el panel, con lo que ya consumió en el período.
type CuponSocio = {
  id: string; nombre: string; codigo: string; rubros: string[]; rubros_nombres: string | null; periodo: string;
  tope_unidades: number | null; tope_monto: number | null; limite_persona: number | null; vence: string | null;
  usos: number; unidades: number; monto: number;
};
const EN_PERIODO: Record<string, string> = { dia: "hoy", semana: "esta semana", mes: "este mes", total: "en total" };

const MOTIVOS: Record<string, string> = { venta: "Venta", ingreso: "Ingreso", ajuste: "Ajuste", anulacion: "Venta anulada", inicial: "Stock inicial" };

export default function Ventas() {
  const { esSocio } = useSocio();
  const [vista, setVista] = useState<"vender" | "historial" | "productos">("vender");
  const [productos, setProductos] = useState<Producto[] | null>(null);
  const [rubros, setRubros] = useState<Rubro[]>([]);
  const cargarProductos = useCallback(() => Promise.all([rpc<Producto[]>("admin_productos"), rpc<Rubro[]>("admin_rubros")])
    .then(([p, r]) => { setProductos(p); setRubros(r); }).catch(avisarError), []);
  useEffect(() => { cargarProductos(); }, [cargarProductos]);

  const bajos = (productos ?? []).filter((p) => p.activo && p.controla_stock && p.stock <= p.stock_minimo);

  return (
    <>
      <div className="cabecera-admin">
        <h1>Ventas</h1>
        <div className="segmentado" role="group" aria-label="Sección">
          <button aria-pressed={vista === "vender"} onClick={() => setVista("vender")}>Vender</button>
          <button aria-pressed={vista === "historial"} onClick={() => setVista("historial")}>Historial</button>
          {esSocio ? <button aria-pressed={vista === "productos"} onClick={() => setVista("productos")}>Productos</button> : null}
        </div>
      </div>
      {bajos.length && vista !== "historial" ? (
        <div className="aviso" style={{ marginTop: 0, marginBottom: 14 }}>
          Stock bajo: {bajos.map((p) => `${p.nombre} (${p.stock})`).join(", ")}
        </div>
      ) : null}
      {!productos ? <div className="esqueleto" style={{ height: 300 }} /> : null}
      {productos && vista === "vender" ? <Vender productos={productos} rubros={rubros} onVenta={cargarProductos} irAProductos={() => setVista("productos")} /> : null}
      {vista === "historial" ? <Historial onCambio={cargarProductos} /> : null}
      {productos && vista === "productos" && esSocio ? <SeccionProductos productos={productos} rubros={rubros} onCambio={cargarProductos} /> : null}
    </>
  );
}

/* ------------------------------ BUSCADOR ------------------------------ */

// Buscador en tiempo real + chips de rubros (y, al elegir uno, sus subrubros). Sólo muestra rubros activos con productos.
function Buscador({ productos, rubros, filtro, onFiltro, onEnter, ayuda, refInput, extra }: {
  productos: Producto[]; rubros: Rubro[]; filtro: FiltroProductos; onFiltro: (f: FiltroProductos) => void;
  onEnter?: () => void; ayuda?: React.ReactNode; refInput?: React.RefObject<HTMLInputElement | null>; extra?: React.ReactNode;
}) {
  const propio = useRef<HTMLInputElement>(null);
  const ref = refInput ?? propio;
  const { padres, subs } = useMemo(() => {
    const porId = new Map(rubros.map((r) => [r.id, r]));
    const usados = new Set<string>();
    productos.forEach((p) => {
      const { rubro, subrubro } = rubroDe(p.rubro_id, porId);
      if (rubro) usados.add(rubro.id);
      if (subrubro) usados.add(subrubro.id);
    });
    const orden = ordenarRubros(rubros).filter((r) => r.activo && usados.has(r.id));
    return { padres: orden.filter((r) => !r.padre_id), subs: orden.filter((r) => r.padre_id && r.padre_id === filtro.rubro) };
  }, [productos, rubros, filtro.rubro]);
  const elegido = padres.find((r) => r.id === filtro.rubro);

  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
      <div className="buscador" style={{ flex: 1 }}>
        <svg className="buscador-lupa" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
        </svg>
        <input ref={ref} type="search" value={filtro.texto} autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="search"
          placeholder="Buscar producto, marca, rubro o código" aria-label="Buscar productos"
          onChange={(e) => onFiltro({ ...filtro, texto: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); onEnter?.(); }
            if (e.key === "Escape" && filtro.texto) { e.preventDefault(); onFiltro({ ...filtro, texto: "" }); }
          }} />
        {filtro.texto ? (
          <button type="button" className="buscador-limpiar" aria-label="Limpiar búsqueda"
            onClick={() => { onFiltro({ ...filtro, texto: "" }); ref.current?.focus(); }}>×</button>
        ) : null}
      </div>
      {extra}
      </div>
      {ayuda}
      {padres.length ? (
        <div className="chips chips-rubros" role="group" aria-label="Rubros">
          <button type="button" className={`chip ${!filtro.rubro ? "activo" : ""}`} aria-pressed={!filtro.rubro}
            onClick={() => onFiltro({ ...filtro, rubro: null, subrubro: null })}>Todos</button>
          {padres.map((r) => (
            <button key={r.id} type="button" className={`chip ${filtro.rubro === r.id ? "activo" : ""}`} aria-pressed={filtro.rubro === r.id}
              onClick={() => onFiltro({ ...filtro, rubro: filtro.rubro === r.id ? null : r.id, subrubro: null })}>{r.nombre}</button>
          ))}
        </div>
      ) : null}
      {elegido && subs.length ? (
        <div className="chips chips-rubros sub" role="group" aria-label={`Subrubros de ${elegido.nombre}`}>
          <button type="button" className={`chip ${!filtro.subrubro ? "activo" : ""}`} aria-pressed={!filtro.subrubro}
            onClick={() => onFiltro({ ...filtro, subrubro: null })}>Todo {elegido.nombre.toLowerCase()}</button>
          {subs.map((r) => (
            <button key={r.id} type="button" className={`chip ${filtro.subrubro === r.id ? "activo" : ""}`} aria-pressed={filtro.subrubro === r.id}
              onClick={() => onFiltro({ ...filtro, subrubro: filtro.subrubro === r.id ? null : r.id })}>{r.nombre}</button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const hayFiltro = (f: FiltroProductos) => !!(f.texto.trim() || f.rubro || f.subrubro);

/* ------------------------------ VENDER ------------------------------ */

function Vender({ productos, rubros, onVenta, irAProductos }: {
  productos: Producto[]; rubros: Rubro[]; onVenta: () => void; irAProductos: () => void;
}) {
  const { esSocio } = useSocio();
  const [carrito, setCarrito] = useState<Record<string, number>>({});
  const [precios, setPrecios] = useState<Record<string, number>>({});
  const [metodo, setMetodo] = useState("efectivo");
  const [nota, setNota] = useState("");
  const [msj, setMsj] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [abierto, setAbierto] = useState(false);
  // Cupón de descuento
  const [cupon, setCupon] = useState<{ codigo: string; nombre: string; descuento: number; para: string; limite_persona: number | null } | null>(null);
  const [verCupon, setVerCupon] = useState(false);
  const [errorCupon, setErrorCupon] = useState("");
  const [celCupon, setCelCupon] = useState("");
  // Consumo de socio al costo (sólo socios): con el cupón elegido, cada producto cuesta su costo.
  const [cuponesSocio, setCuponesSocio] = useState<CuponSocio[] | null>(null);
  const [alCosto, setAlCosto] = useState<CuponSocio | null>(null);
  const [eligiendoCosto, setEligiendoCosto] = useState(false);
  const cargarCuponesSocio = useCallback(() => {
    if (!esSocio) return Promise.resolve([] as CuponSocio[]);
    return rpc<CuponSocio[]>("mis_cupones_socio").then((l) => { setCuponesSocio(l); return l; }).catch(() => { setCuponesSocio([]); return [] as CuponSocio[]; });
  }, [esSocio]);
  useEffect(() => { cargarCuponesSocio(); }, [cargarCuponesSocio]);

  const [filtro, setFiltro] = useState<FiltroProductos>(SIN_FILTRO);
  const [agregado, setAgregado] = useState("");
  const refBuscar = useRef<HTMLInputElement>(null);

  const activos = useMemo(() => productos.filter((p) => p.activo), [productos]);
  const visibles = useMemo(() => filtrarProductos(activos, rubros, filtro), [activos, rubros, filtro]);
  // Agrupados por rubro › subrubro, en el orden de la pestaña Rubros.
  const grupos = useMemo(() => {
    const porId = new Map(rubros.map((r) => [r.id, r]));
    const g = new Map<string, Producto[]>();
    visibles.forEach((p) => { const k = p.rubro_id ?? ""; g.set(k, [...(g.get(k) ?? []), p]); });
    return [...g.entries()]
      .map(([k, lista]) => ({ clave: k, titulo: rutaRubro(k, porId) || "Sin rubro", pos: posicionRubro(k, porId),
                             lista: lista.sort((a, b) => a.nombre.localeCompare(b.nombre, "es")) }))
      .sort((a, b) => a.pos[0] - b.pos[0] || a.pos[1] - b.pos[1] || a.titulo.localeCompare(b.titulo, "es"));
  }, [visibles, rubros]);

  const lineas = Object.entries(carrito).filter(([, c]) => c > 0).map(([id, c]) => {
    const p = productos.find((x) => x.id === id)!;
    const precio = alCosto ? precioAlCosto(p) ?? p.precio : precios[id] ?? p.precio;
    return { p, cantidad: c, precio, subtotal: c * precio };
  });
  const consumo = alCosto ? resumenAlCosto(lineas) : null;
  const total = lineas.reduce((a, l) => a + l.subtotal, 0);
  // Al costo, la base usa el precio de lista y descuenta hasta el costo: no se manda precio.
  const items = lineas.map((l) => (alCosto ? { producto_id: l.p.id, cantidad: l.cantidad } : { producto_id: l.p.id, cantidad: l.cantidad, precio_unit: l.precio }));
  const claveItems = JSON.stringify(items);
  const descuento = alCosto ? 0 : cupon?.descuento ?? 0;
  const aCobrar = total - descuento;

  // Por qué no se puede sumar este producto en el consumo al costo ("" = se puede).
  const noAlCosto = (p: Producto) => (alCosto ? motivoNoAlCosto(p, alCosto.rubros, rubros) : "");

  function entrarAlCosto(c: CuponSocio) {
    setEligiendoCosto(false);
    // Lo que ya estaba en la venta y no entra (sin costo o de otro rubro) se saca, avisando cuál.
    const fuera = lineas.filter((l) => motivoNoAlCosto(l.p, c.rubros, rubros));
    if (fuera.length) {
      setCarrito((x) => { const n = { ...x }; fuera.forEach((l) => delete n[l.p.id]); return n; });
      avisar(`Saqué de la venta lo que no se puede comprar al costo: ${fuera.map((l) => `${l.p.nombre} (${precioAlCosto(l.p) === null ? "sin costo cargado" : "otro rubro"})`).join(", ")}.`, "importante");
    }
    setPrecios({}); setCupon(null); setVerCupon(false); setErrorCupon(""); setMsj(""); setError("");
    setMetodo("transferencia"); // los socios no pagan sus consumos en efectivo
    setAlCosto(c);
  }
  async function consumoDeSocio() {
    const l = cuponesSocio ?? (await cargarCuponesSocio());
    if (!l.length) { avisar("No hay ningún cupón al costo vigente para socios. Crealo en Cupones → Nuevo cupón → Al costo.", "importante"); return; }
    if (l.length === 1) entrarAlCosto(l[0]); else setEligiendoCosto(true);
  }

  async function probarCupon(codigo: string) {
    setErrorCupon("");
    try {
      const r = await rpc<{ nombre: string; descuento: number; para: string; limite_persona: number | null }>(
        "admin_ver_cupon", { p_codigo: codigo, p_celular: celCupon, p_items: items });
      setCupon({ codigo, ...r }); setVerCupon(false);
    } catch (e) { setCupon(null); setVerCupon(true); setErrorCupon((e as Error).message); }
  }
  // Si cambia el carrito, se recalcula el descuento.
  useEffect(() => {
    if (cupon && items.length) probarCupon(cupon.codigo);
    if (!items.length) { setCupon(null); setErrorCupon(""); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claveItems]);

  // Cantidades al instante (la cámara puede leer varios códigos antes de que React actualice el carrito).
  const refCarrito = useRef(carrito);
  refCarrito.current = carrito;
  const [escaneando, setEscaneando] = useState(false);
  const [leidos, setLeidos] = useState<{ texto: string; ok: boolean }[]>([]);

  // Suma 1 del producto con ese código (cámara, lectora o Enter en el buscador). Devuelve qué pasó, para mostrarlo.
  function sumarCodigo(codigo: string): { ok: boolean; texto: string } {
    const p = buscarPorCodigo(productos, codigo);
    if (!p) return { ok: false, texto: `No hay ningún producto con el código ${codigo}.${esSocio ? " Cargalo en Productos → Escanear." : " Avisale a un socio para que lo cargue."}` };
    if (!p.activo) return { ok: false, texto: `${p.nombre} está desactivado (código ${codigo}).` };
    if (noAlCosto(p)) return { ok: false, texto: noAlCosto(p) };
    const ya = refCarrito.current[p.id] ?? 0;
    if (p.controla_stock && ya + 1 > p.stock) return { ok: false, texto: `No hay más stock de ${p.nombre} (quedan ${p.stock}).` };
    refCarrito.current = { ...refCarrito.current, [p.id]: ya + 1 };
    sumar(p, 1);
    return { ok: true, texto: `+1 ${p.nombre} (${ya + 1} en la venta)` };
  }
  function leerConCamara(codigo: string) {
    const r = sumarCodigo(codigo);
    senalLectura(r.ok);
    setLeidos((x) => [r, ...x].slice(0, 6));
    if (!r.ok) setError("");
  }

  const sumar = (p: Producto, n: number) => {
    setMsj(""); setError("");
    if (n > 0 && noAlCosto(p)) { setError(noAlCosto(p)); avisar(noAlCosto(p), "error"); return; }
    setCarrito((c) => {
      const nueva = Math.max(0, (c[p.id] ?? 0) + n);
      if (p.controla_stock && nueva > p.stock) { setError(`No hay más stock de ${p.nombre} (quedan ${p.stock}).`); return c; }
      return { ...c, [p.id]: nueva };
    });
  };

  async function cobrar() {
    setEnviando(true); setError("");
    try {
      await rpc("admin_vender", {
        p_items: items, p_metodo: metodo, p_nota: nota, p_cupon: alCosto?.codigo ?? cupon?.codigo ?? null, p_celular: alCosto ? null : celCupon || null,
      });
      setMsj(alCosto
        ? `✓ Consumo de socio al costo: ${pesos(aCobrar)} (${metodo === "cuenta_socio" ? "cargado a tu cuenta" : "transferencia"}). Ahorraste ${pesos(consumo?.descuento ?? 0)}.`
        : `✓ Venta de ${pesos(aCobrar)} registrada (${metodo})${cupon ? ` con el cupón ${cupon.codigo}` : ""}.`);
      setCarrito({}); setPrecios({}); setNota(""); setAbierto(false);
      setCupon(null); setVerCupon(false); setCelCupon(""); setErrorCupon("");
      if (alCosto) { setAlCosto(null); setMetodo("efectivo"); cargarCuponesSocio(); }
      onVenta();
    } catch (e) { setError((e as Error).message); }
    setEnviando(false);
  }

  // Enter en el buscador: si quedó un solo producto, se suma (y se limpia el texto para seguir, ej. con el lector).
  function sumarConEnter() {
    const texto = limpiarCodigo(filtro.texto);
    // Un código de barras (de la lectora o escrito): exacto, o avisa si no existe.
    if (buscarPorCodigo(productos, texto) || (pareceCodigo(texto) && visibles.length !== 1)) {
      const r = sumarCodigo(texto);
      senalLectura(r.ok);
      if (r.ok) { setAgregado(r.texto); setFiltro((f) => ({ ...f, texto: "" })); }
      else { setAgregado(""); setError(r.texto); avisar(r.texto, "error"); setFiltro((f) => ({ ...f, texto: "" })); }
      return;
    }
    if (visibles.length !== 1 || !filtro.texto.trim()) return;
    const p = visibles[0];
    if (noAlCosto(p)) { setError(noAlCosto(p)); avisar(noAlCosto(p), "error"); return; }
    if (p.controla_stock && (carrito[p.id] ?? 0) + 1 > p.stock) { setError(`No hay más stock de ${p.nombre} (quedan ${p.stock}).`); return; }
    sumar(p, 1);
    setAgregado(`+1 ${p.nombre} (${(carrito[p.id] ?? 0) + 1} en la venta)`);
    setFiltro((f) => ({ ...f, texto: "" }));
  }

  if (!activos.length) {
    return (
      <div className="vacio">
        Todavía no hay productos cargados.
        {esSocio ? <div style={{ marginTop: 12 }}><button className="btn" onClick={irAProductos}>Cargar productos</button></div> : <div className="ayuda">Un socio los tiene que cargar.</div>}
      </div>
    );
  }

  return (
    <>
      {msj ? <p className="ok-msj" style={{ marginTop: 0, marginBottom: 12 }}>{msj}</p> : null}
      {esSocio && !alCosto ? (
        <button className="btn btn-chico btn-secundario" style={{ marginBottom: 10 }} onClick={consumoDeSocio}>Consumo de socio (al costo)</button>
      ) : null}
      {esSocio && eligiendoCosto && cuponesSocio ? (
        <div className="caja" style={{ marginBottom: 12 }}>
          <div className="mini" style={{ marginBottom: 6 }}>¿Con qué cupón al costo?</div>
          <div className="chips">
            {cuponesSocio.map((c) => <button key={c.id} type="button" className="chip" onClick={() => entrarAlCosto(c)}>{c.nombre}{c.rubros_nombres ? ` · ${c.rubros_nombres}` : ""}</button>)}
            <button type="button" className="chip" onClick={() => setEligiendoCosto(false)}>Cancelar</button>
          </div>
        </div>
      ) : null}
      {alCosto ? <BandaAlCosto c={alCosto} consumo={consumo} onSalir={() => { setAlCosto(null); setError(""); setMetodo("efectivo"); }} /> : null}
      <Buscador productos={activos} rubros={rubros} filtro={filtro} refInput={refBuscar}
        onFiltro={(f) => { setFiltro(f); setAgregado(""); }} onEnter={sumarConEnter}
        extra={<button type="button" className="btn btn-chico btn-secundario" style={{ height: 46, flex: "none" }} aria-label="Escanear con la cámara"
          onClick={() => { prepararSonido(); setLeidos([]); setEscaneando(true); }}>📷</button>}
        ayuda={filtro.texto.trim() && visibles.length === 1
          ? <p className="mini" style={{ margin: "-2px 0 8px" }}>Enter para sumar <b>{visibles[0].nombre}</b></p>
          : agregado ? <p className="ok-msj" style={{ margin: "-2px 0 8px" }}>{agregado}</p> : null} />
      {!visibles.length ? (
        <div className="vacio">
          No hay productos que coincidan.
          <div style={{ marginTop: 8 }}><button className="link" onClick={() => { setFiltro(SIN_FILTRO); refBuscar.current?.focus(); }}>Ver todos</button></div>
        </div>
      ) : null}
      {grupos.map(({ clave, titulo, lista }) => (
        <section key={clave} style={{ marginBottom: 18 }}>
          <h2 className="fecha-titulo" style={{ margin: "0 0 8px" }}>{titulo}</h2>
          <div className="grilla-productos">
            {lista.map((p) => {
              const c = carrito[p.id] ?? 0;
              const sinStock = p.controla_stock && p.stock <= 0;
              const motivo = noAlCosto(p);
              const costo = alCosto ? precioAlCosto(p) : null;
              return (
                <div key={p.id} className={`producto ${c ? "en-carrito" : ""} ${sinStock || motivo ? "sin-stock" : ""}`}>
                  <button className="producto-toque" disabled={sinStock} onClick={() => sumar(p, 1)} title={motivo || undefined}>
                    <b>{p.nombre}</b>
                    {alCosto ? (
                      costo === null ? <span>Sin costo</span>
                        : <span>{pesos(costo)} <s style={{ opacity: 0.6, fontSize: "0.85em" }}>{pesos(p.precio)}</s></span>
                    ) : <span>{pesos(p.precio)}</span>}
                    <small>{motivo ? (costo === null ? "Falta cargar el costo" : "No entra en el cupón") : p.controla_stock ? (sinStock ? "Sin stock" : `Quedan ${p.stock}`) : "Sin control de stock"}</small>
                  </button>
                  {c ? (
                    <div className="producto-cant">
                      <button onClick={() => sumar(p, -1)} aria-label={`Quitar ${p.nombre}`}>−</button>
                      <b>{c}</b>
                      <button onClick={() => sumar(p, 1)} aria-label={`Agregar ${p.nombre}`}>+</button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ))}

      {escaneando ? (
        <div className="fondo-modal" onClick={() => setEscaneando(false)}>
          <div className="hoja" role="dialog" aria-modal="true" aria-labelledby="esc-titulo" onClick={(e) => e.stopPropagation()}>
            <div className="hoja-cabeza">
              <div>
                <h2 id="esc-titulo" style={{ fontSize: 22 }}>Sumar escaneando</h2>
                <div className="ayuda">{lineas.reduce((a, l) => a + l.cantidad, 0)} productos · {pesos(total)}</div>
              </div>
              <button type="button" className="cerrar" onClick={() => setEscaneando(false)} aria-label="Cerrar">×</button>
            </div>
            <Escaner onCodigo={leerConCamara} ayuda="Apuntá al código: cada lectura suma 1" />
            <div style={{ display: "grid", gap: 4, margin: "10px 0" }} aria-live="polite">
              {leidos.map((l, i) => (
                <div key={i} className={l.ok ? "mini" : "error"} style={{ margin: 0, opacity: i ? 0.6 : 1, color: l.ok ? "var(--lima)" : undefined }}>{l.texto}</div>
              ))}
            </div>
            <button className="btn btn-bloque" onClick={() => setEscaneando(false)}>Listo</button>
          </div>
        </div>
      ) : null}
      {lineas.length ? <div style={{ height: 90 }} /> : null}
      {lineas.length && !abierto ? (
        <button className="ticket ticket-cerrado" onClick={() => setAbierto(true)}>
          <span>{lineas.reduce((a, l) => a + l.cantidad, 0)} productos · <b>{pesos(aCobrar)}</b>{alCosto ? " (al costo)" : cupon ? " (con cupón)" : ""}</span>
          <span className="btn btn-chico">Ver y cobrar ▴</span>
        </button>
      ) : null}
      {lineas.length && abierto ? (
        <div className="ticket">
          <button className="link" style={{ fontSize: 13, marginBottom: 6 }} onClick={() => setAbierto(false)}>▾ Seguir agregando</button>
          {lineas.map((l) => (
            <div key={l.p.id} className="fila" style={{ alignItems: "center" }}>
              <span>{l.cantidad} × {l.p.nombre}</span>
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {alCosto ? <span className="mini">al costo ({pesos(l.precio)} c/u)</span> : esSocio ? (
                  <button className="link" style={{ fontSize: 12 }} onClick={async () => {
                    const v = await pedirMonto({ titulo: `Precio de ${l.p.nombre}`, texto: `Precio de lista ${pesos(l.p.precio)} por unidad.`, etiqueta: "Precio por unidad", valor: l.precio, si: "Usar este precio", no: "No cambiar el precio" });
                    if (v !== null) setPrecios((x) => ({ ...x, [l.p.id]: v }));
                  }}>{l.precio !== l.p.precio ? "precio especial" : "cambiar precio"}</button>
                ) : null}
                <b>{pesos(l.subtotal)}</b>
              </span>
            </div>
          ))}
          {alCosto && consumo ? (
            <div className="mini" style={{ margin: "6px 0" }}>
              <span className="insignia ok">Consumo de socio</span>
              A precio de venta {pesos(consumo.venta)} · ahorrás <b style={{ color: "var(--lima)" }}>{pesos(consumo.descuento)}</b>
            </div>
          ) : cupon ? (
            <>
              <div className="fila" style={{ alignItems: "center" }}>
                <span>
                  <span className="insignia ok">Cupón {cupon.codigo}</span>{cupon.nombre}
                  <button className="link" style={{ fontSize: 12, marginLeft: 6 }} onClick={() => { setCupon(null); setErrorCupon(""); }}>quitar</button>
                </span>
                <b style={{ color: "var(--lima)", whiteSpace: "nowrap" }}>−{pesos(cupon.descuento)}</b>
              </div>
              {cupon.para === "clientes" && cupon.limite_persona ? (
                <input className="input-simple" type="tel" style={{ marginBottom: 6 }} placeholder="Celular del cliente (el cupón tiene límite por persona)"
                  value={celCupon} onChange={(e) => setCelCupon(e.target.value)} />
              ) : null}
            </>
          ) : verCupon ? (
            <div style={{ margin: "8px 0" }}><CampoCupon ambito="ventas" onAplicar={probarCupon} error={errorCupon} /></div>
          ) : (
            <button className="link" style={{ fontSize: 13, margin: "4px 0" }} onClick={() => setVerCupon(true)}>+ Aplicar cupón o descuento de empleado</button>
          )}
          <div className="separador" />
          <div className="segmentado" role="group" aria-label="Método de pago" style={{ margin: "6px 0 10px" }}>
            {alCosto ? (
              <>
                <button aria-pressed={metodo === "transferencia"} onClick={() => setMetodo("transferencia")}>Transferencia</button>
                <button aria-pressed={metodo === "cuenta_socio"} onClick={() => setMetodo("cuenta_socio")}>A mi cuenta</button>
              </>
            ) : (
              <>
                <button aria-pressed={metodo === "efectivo"} onClick={() => setMetodo("efectivo")}>Efectivo</button>
                <button aria-pressed={metodo === "transferencia"} onClick={() => setMetodo("transferencia")}>Transferencia</button>
              </>
            )}
          </div>
          <input className="input-simple" placeholder="Nota (opcional), ej. cancha 19:30" value={nota} onChange={(e) => setNota(e.target.value)} />
          {error ? <p className="error" style={{ margin: "8px 0 0" }}>{error}</p> : null}
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button className="btn btn-chico btn-secundario" onClick={() => { setCarrito({}); setPrecios({}); setCupon(null); }}>Vaciar</button>
            <button className="btn" style={{ flex: 1 }} disabled={enviando} onClick={cobrar}>
              {enviando ? "Guardando…" : `${alCosto ? "Cobrar al costo" : "Cobrar"} ${pesos(aCobrar)}`}
            </button>
          </div>
        </div>
      ) : error ? <p className="error">{error}</p> : null}
    </>
  );
}

// Aviso arriba mientras se arma un consumo de socio al costo: cupón, rubros y cuánto le queda de los topes.
function BandaAlCosto({ c, consumo, onSalir }: {
  c: CuponSocio; consumo: { pagado: number; unidades: number } | null; onSalir: () => void;
}) {
  const quedanU = quedaDelTope(c.tope_unidades, c.unidades + (consumo?.unidades ?? 0));
  const quedanM = quedaDelTope(c.tope_monto, c.monto + (consumo?.pagado ?? 0));
  const periodo = EN_PERIODO[c.periodo] ?? "";
  // Lo que ya debe en su cuenta (se salda en Cupones → Cuentas de socios).
  const [debe, setDebe] = useState(0);
  useEffect(() => { rpc<number>("mi_cuenta_socio").then(setDebe).catch(() => setDebe(0)); }, []);
  return (
    <div className="caja" style={{ marginBottom: 12, borderColor: "var(--lima)" }} role="status">
      <div className="fila" style={{ alignItems: "center" }}>
        <span>
          <b style={{ color: "var(--lima)" }}>Consumo de socio al costo</b>
          <span className="mini" style={{ display: "block" }}>
            {c.nombre}{c.rubros_nombres ? ` · sólo ${c.rubros_nombres}` : ""}
            {c.tope_unidades !== null ? ` · te quedan ${quedanU} u. ${periodo}` : ""}
            {c.tope_monto !== null ? ` · te quedan ${pesos(quedanM ?? 0)} ${periodo}` : ""}
          </span>
        </span>
        <button className="btn btn-chico btn-secundario" onClick={onSalir}>Salir</button>
      </div>
      <p className="mini" style={{ margin: "6px 0 0" }}>Cada producto cuesta su costo actual. Los que no tienen costo cargado no se pueden agregar.</p>
      {debe > 0 ? <p className="mini" style={{ margin: "4px 0 0" }}>En tu cuenta ya debés <b>{pesos(debe)}</b>.</p> : null}
    </div>
  );
}

/* ------------------------------ HISTORIAL ------------------------------ */

function Historial({ onCambio }: { onCambio: () => void }) {
  const { esSocio } = useSocio();
  const [fecha, setFecha] = useState("");
  const [ventas, setVentas] = useState<Venta[] | null>(null);
  const [corrigiendo, setCorrigiendo] = useState<Venta | null>(null);

  useEffect(() => { rpc<{ hoy: string }>("info_publica").then((i) => setFecha(i.hoy)); }, []);
  const cargar = useCallback(() => {
    if (!fecha) return;
    setVentas(null);
    rpc<Venta[]>("admin_ventas_dia", { p_fecha: fecha }).then(setVentas).catch(avisarError);
  }, [fecha]);
  useEffect(cargar, [cargar]);

  const validas = (ventas ?? []).filter((v) => !v.anulada_at);
  const efectivo = validas.filter((v) => v.metodo === "efectivo").reduce((a, v) => a + v.total, 0);
  const transf = validas.filter((v) => v.metodo === "transferencia").reduce((a, v) => a + v.total, 0);

  async function anular(v: Venta) {
    if (!(await confirmar({ titulo: `¿Anular la venta de ${pesos(v.total)}?`, texto: "Se devuelve el stock y queda registrado en Cambios.", si: "Anular venta", no: "No anular", peligro: true }))) return;
    try { await rpc("admin_anular_venta", { p_id: v.id }); cargar(); onCambio(); } catch (e) { avisarError(e); }
  }

  if (!fecha) return <div className="esqueleto" />;
  return (
    <>
      <div className="navegar-fecha">
        <button className="btn-icono" aria-label="Día anterior" onClick={() => setFecha(sumarDias(fecha, -1))}>‹</button>
        <div className="actual">{fechaLarga(fecha)}</div>
        <button className="btn-icono" aria-label="Día siguiente" onClick={() => setFecha(sumarDias(fecha, 1))}>›</button>
      </div>
      <div className="tarjetas-num" style={{ marginBottom: 14 }}>
        <div className="num"><small>Efectivo</small><b>{pesos(efectivo)}</b></div>
        <div className="num"><small>Transferencia</small><b>{pesos(transf)}</b></div>
      </div>
      {ventas === null ? <div className="esqueleto" /> : null}
      {ventas && !ventas.length ? <div className="vacio">No hubo ventas este día.</div> : null}
      <div style={{ display: "grid", gap: 8 }}>
        {ventas?.map((v) => (
          <div key={v.id} className="caja" style={{ opacity: v.anulada_at ? 0.55 : 1 }}>
            <div className="fila">
              <span>{horaDeInstante(v.creado_at)} · {v.vendido_por.split("@")[0]} · {textoMetodo(v.metodo)}</span>
              <b style={{ textDecoration: v.anulada_at ? "line-through" : undefined }}>{pesos(v.total)}</b>
            </div>
            <div className="mini">{v.items?.map((i) => `${i.cantidad} × ${i.nombre}`).join(", ")}{v.nota ? ` · ${v.nota}` : ""}</div>
            {v.consumo_socio ? <div className="mini"><span className="insignia ok">Consumo de socio al costo</span>ahorro {pesos(v.descuento)}</div>
              : v.cupon ? <div className="mini"><span className="insignia ok">Cupón {v.cupon}</span>descuento {pesos(v.descuento)}</div> : null}
            {v.por_confirmar && !v.anulada_at ? (
              <div className="mini" style={{ marginTop: 4 }}>
                <span className="insignia pendiente">Transferencia por confirmar</span>
                <a href="/admin/caja" style={{ color: "var(--alerta)" }}>Confirmar en Caja y gastos</a>
              </div>
            ) : null}
            <EstadoCobro c={v} />
            {v.anulada_at ? (
              <div className="mini" style={{ color: "var(--peligro)", marginTop: 4 }}>Anulada por {v.anulada_por?.split("@")[0]}</div>
            ) : v.puede_corregir || esSocio ? (
              <div style={{ display: "flex", gap: 14, marginTop: 6 }}>
                {v.puede_corregir ? <button className="link" style={{ fontSize: 13 }} onClick={() => setCorrigiendo(v)}>Corregir</button> : null}
                {esSocio ? <button className="link" style={{ color: "var(--peligro)", fontSize: 13 }} onClick={() => anular(v)}>Anular venta</button> : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {corrigiendo ? (
        <HojaCorregir
          c={{ tipo: "venta", id: corrigiendo.id, monto: corrigiendo.total, metodo: corrigiendo.metodo, nota: corrigiendo.nota, creado_at: corrigiendo.creado_at,
            detalle: corrigiendo.items?.map((i) => `${i.cantidad} × ${i.nombre}`).join(", ") ?? "Venta" }}
          onCerrar={() => setCorrigiendo(null)}
          onListo={() => { setCorrigiendo(null); cargar(); }}
        />
      ) : null}
    </>
  );
}

/* ------------------------------ PRODUCTOS ------------------------------ */

function SeccionProductos({ productos, rubros, onCambio }: { productos: Producto[]; rubros: Rubro[]; onCambio: () => Promise<unknown> }) {
  const [pestana, setPestana] = useState<"productos" | "rubros">("productos");
  return (
    <>
      <div className="segmentado" role="group" aria-label="Productos o rubros" style={{ marginBottom: 14 }}>
        <button aria-pressed={pestana === "productos"} onClick={() => setPestana("productos")}>Productos</button>
        <button aria-pressed={pestana === "rubros"} onClick={() => setPestana("rubros")}>Rubros</button>
      </div>
      {pestana === "productos"
        ? <Productos productos={productos} rubros={rubros} onCambio={onCambio} />
        : <Rubros rubros={rubros} onCambio={onCambio} />}
    </>
  );
}

const vacio = {
  id: "", nombre: "", nombreManual: false, articulo: "", marca: "", tamano: "", unidad: "", codigo_barras: "", rubro_id: "",
  precio: "", costo: "", controla_stock: true, stock_minimo: "0", activo: true, stock_inicial: "",
};
type FormProducto = typeof vacio;

function Productos({ productos, rubros, onCambio }: { productos: Producto[]; rubros: Rubro[]; onCambio: () => Promise<unknown> }) {
  const [form, setForm] = useState<FormProducto | null>(null);
  const [stockDe, setStockDe] = useState<Producto | null>(null);
  const [error, setError] = useState("");
  const [filtro, setFiltro] = useState<FiltroProductos>(SIN_FILTRO);
  const [cargando, setCargando] = useState(false);
  const [escanearCodigo, setEscanearCodigo] = useState(false);
  const refForm = useRef<HTMLFormElement>(null);
  const abierto = form ? form.id || "nuevo" : "";
  useEffect(() => {
    if (abierto) refForm.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [abierto]);

  const porId = useMemo(() => new Map(rubros.map((r) => [r.id, r])), [rubros]);
  const visibles = useMemo(() => filtrarProductos(productos, rubros, filtro).sort((a, b) => {
    const pa = posicionRubro(a.rubro_id, porId), pb = posicionRubro(b.rubro_id, porId);
    return Number(b.activo) - Number(a.activo) || pa[0] - pb[0] || pa[1] - pb[1] || a.nombre.localeCompare(b.nombre, "es");
  }), [productos, rubros, filtro, porId]);

  // Cambia artículo/marca/tamaño/unidad y, si el nombre no se tocó a mano, lo vuelve a armar.
  const cambiar = (c: Partial<FormProducto>) => setForm((f) => {
    if (!f) return f;
    const n = { ...f, ...c };
    if (!n.nombreManual) n.nombre = armarNombre(n.articulo, n.marca, n.tamano, n.unidad);
    return n;
  });
  const automatico = form ? armarNombre(form.articulo, form.marca, form.tamano, form.unidad) : "";

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setError("");
    try {
      const { nombreManual, ...datos } = form;
      await rpc("admin_guardar_producto", { p: {
        ...datos, nombre: nombreManual ? form.nombre : automatico,
        precio: Number(form.precio) || 0, costo: form.costo === "" ? "" : Number(form.costo),
      } });
      setForm(null); onCambio();
    } catch (err) { setError((err as Error).message); }
  }

  function csv() {
    descargarCSV("productos", visibles, [
      { clave: "nombre", titulo: "Nombre" },
      { clave: (p) => rubroDe(p.rubro_id, porId).rubro?.nombre ?? "", titulo: "Rubro" },
      { clave: (p) => rubroDe(p.rubro_id, porId).subrubro?.nombre ?? "", titulo: "Subrubro" },
      { clave: "articulo", titulo: "Artículo" },
      { clave: "marca", titulo: "Marca" },
      { clave: (p) => textoTamano(p.tamano), titulo: "Tamaño" },
      { clave: "unidad", titulo: "Unidad" },
      { clave: "codigo_barras", titulo: "Código de barras" },
      { clave: "precio", titulo: "Precio" },
      { clave: "costo", titulo: "Costo" },
      { clave: (p) => (p.controla_stock ? p.stock : ""), titulo: "Stock" },
      { clave: (p) => (p.activo ? "sí" : "no"), titulo: "Activo" },
    ]);
  }

  // Se abre en el lugar del producto que se edita (o arriba si es nuevo) y se desplaza hasta él.
  const formulario = form ? (
        <form ref={refForm} className="caja" onSubmit={guardar} style={{ marginBottom: 16, borderColor: "var(--lima)", scrollMarginTop: 130 }}>
          <h2 style={{ fontSize: 20, marginBottom: 12 }}>{form.id ? "Editar producto" : "Nuevo producto"}</h2>
          <div className="rejilla-2">
            <div className="campo"><label htmlFor="p-a">Artículo</label><input id="p-a" value={form.articulo} onChange={(e) => cambiar({ articulo: e.target.value })} placeholder="Ej. Agua sin gas" /></div>
            <div className="campo"><label htmlFor="p-ma">Marca</label><input id="p-ma" value={form.marca} onChange={(e) => cambiar({ marca: e.target.value })} placeholder="Ej. Villavicencio" /></div>
          </div>
          <div className="rejilla-2">
            <div className="campo"><label htmlFor="p-t">Tamaño</label><input id="p-t" inputMode="decimal" value={form.tamano} onChange={(e) => cambiar({ tamano: e.target.value.replace(/[^\d.,]/g, "") })} placeholder="Ej. 500" /></div>
            <div className="campo">
              <label htmlFor="p-u">Unidad</label>
              <select id="p-u" value={form.unidad} onChange={(e) => cambiar({ unidad: e.target.value })}>
                <option value="">—</option>
                {UNIDADES.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
            </div>
          </div>
          <div className="campo">
            <label htmlFor="p-n">Nombre</label>
            <input id="p-n" required={!automatico} value={form.nombre} placeholder={automatico || "Ej. Gatorade 500 ml"}
              onChange={(e) => setForm({ ...form, nombre: e.target.value, nombreManual: e.target.value !== automatico })} />
            {form.nombreManual && automatico ? (
              <span className="ayuda">Editado a mano. <button type="button" className="link" style={{ fontSize: 13, padding: 0 }}
                onClick={() => setForm({ ...form, nombre: automatico, nombreManual: false })}>Usar “{automatico}”</button></span>
            ) : <span className="ayuda">Se arma solo con artículo, marca, tamaño y unidad. Lo podés cambiar.</span>}
          </div>
          <div className="rejilla-2">
            <div className="campo">
              <label htmlFor="p-r">Rubro</label>
              <select id="p-r" required value={form.rubro_id} onChange={(e) => setForm({ ...form, rubro_id: e.target.value })}>
                <OpcionesRubro rubros={rubros} actual={form.rubro_id} vacio="Elegí el rubro…" />
              </select>
            </div>
            <div className="campo">
              <label htmlFor="p-cb">Código de barras</label>
              <div style={{ display: "flex", gap: 6 }}>
                <input id="p-cb" style={{ flex: 1, minWidth: 0 }} value={form.codigo_barras} autoComplete="off" inputMode="numeric"
                  onChange={(e) => setForm({ ...form, codigo_barras: limpiarCodigo(e.target.value) })}
                  onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); /* la lectora manda Enter: no guardar todavía */ }} placeholder="Opcional" />
                <button type="button" className="btn btn-chico btn-secundario" aria-label="Escanear el código con la cámara"
                  onClick={() => { prepararSonido(); setEscanearCodigo(true); }}>📷</button>
              </div>
            </div>
          </div>
          <div className="rejilla-2">
            <div className="campo"><label htmlFor="p-p">Precio de venta</label><input id="p-p" inputMode="numeric" required value={form.precio} onChange={(e) => setForm({ ...form, precio: e.target.value.replace(/\D/g, "") })} /></div>
            <div className="campo">
              <label htmlFor="p-co">Precio de costo</label>
              <input id="p-co" inputMode="numeric" value={form.costo} onChange={(e) => setForm({ ...form, costo: e.target.value.replace(/\D/g, "") })} placeholder="Opcional" />
              {form.costo !== "" && form.precio !== "" ? (
                <span className="ayuda">Ganás {pesos(Number(form.precio) - Number(form.costo))} por unidad ({margen(Number(form.precio), Number(form.costo))} %)</span>
              ) : <span className="ayuda">Lo que le cuesta al club. Lo ven sólo los socios.</span>}
            </div>
          </div>
          <label style={{ display: "flex", gap: 8, marginBottom: 12 }}>
            <input type="checkbox" checked={form.controla_stock} onChange={(e) => setForm({ ...form, controla_stock: e.target.checked })} />
            Controlar stock <span className="mini">(destildá para alquileres o servicios)</span>
          </label>
          {form.controla_stock ? (
            <div className="rejilla-2">
              {!form.id ? <div className="campo"><label htmlFor="p-s">Stock inicial</label><input id="p-s" inputMode="numeric" value={form.stock_inicial} onChange={(e) => setForm({ ...form, stock_inicial: e.target.value.replace(/\D/g, "") })} /></div> : null}
              <div className="campo"><label htmlFor="p-m">Avisar con</label><input id="p-m" inputMode="numeric" value={form.stock_minimo} onChange={(e) => setForm({ ...form, stock_minimo: e.target.value.replace(/\D/g, "") })} /><span className="ayuda">o menos unidades</span></div>
            </div>
          ) : null}
          {form.id ? (
            <label style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              <input type="checkbox" checked={form.activo} onChange={(e) => setForm({ ...form, activo: e.target.checked })} /> Activo (se puede vender)
            </label>
          ) : null}
          {error ? <p className="error">{error}</p> : null}
          <div style={{ display: "flex", gap: 10 }}>
            <button className="btn btn-chico">Guardar</button>
            <button type="button" className="btn btn-chico btn-secundario" onClick={() => setForm(null)}>Cancelar</button>
          </div>
        </form>
  ) : null;

  return (
    <>
      {!form ? (
        <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
          <button className="btn btn-chico" onClick={() => { prepararSonido(); setCargando(true); }}>📷 Escanear</button>
          <button className="btn btn-chico btn-secundario" onClick={() => { setError(""); setForm({ ...vacio, rubro_id: filtro.subrubro ?? filtro.rubro ?? "" }); }}>+ Nuevo producto</button>
          {productos.length ? <button className="btn btn-chico btn-secundario" onClick={csv}>Descargar CSV</button> : null}
        </div>
      ) : null}

      {form && !form.id ? formulario : null}

      {!productos.length && !form ? <div className="vacio">Todavía no hay productos.</div> : null}
      {productos.length ? <Buscador productos={productos} rubros={rubros} filtro={filtro} onFiltro={setFiltro} /> : null}
      {productos.length && !visibles.length ? (
        <div className="vacio">
          No hay productos que coincidan.
          <div style={{ marginTop: 8 }}><button className="link" onClick={() => setFiltro(SIN_FILTRO)}>Ver todos</button></div>
        </div>
      ) : null}
      {hayFiltro(filtro) && visibles.length ? <p className="mini" style={{ margin: "0 0 8px" }}>{visibles.length} de {productos.length} productos</p> : null}
      <div style={{ display: "grid", gap: 8 }}>
        {visibles.map((p) => {
          const bajo = p.controla_stock && p.stock <= p.stock_minimo;
          if (form?.id === p.id) return <div key={p.id}>{formulario}</div>;
          return (
            <div key={p.id} className="caja" style={{ opacity: p.activo ? 1 : 0.5 }}>
              <div className="fila">
                <span>
                  <b style={{ color: "var(--blanco)" }}>{p.nombre}</b>{p.activo ? "" : " (inactivo)"}
                  <span className="mini" style={{ display: "block" }}>
                    {rutaRubro(p.rubro_id, porId) || "Sin rubro"}{p.codigo_barras ? ` · código ${p.codigo_barras}` : ""}
                  </span>
                </span>
                <span style={{ textAlign: "right" }}>
                  <b>{pesos(p.precio)}</b>
                  <span className="mini" style={{ display: "block" }}>
                    {p.costo != null ? <>costo {pesos(p.costo)} · margen {margen(p.precio, p.costo)} %</> : "sin costo cargado"}
                  </span>
                </span>
              </div>
              <div className="fila" style={{ alignItems: "center" }}>
                <span>
                  {p.controla_stock
                    ? <><span className={`insignia ${bajo ? "debe" : "ok"}`}>Stock {p.stock}</span>{bajo ? "¡Reponer!" : ""}</>
                    : <span className="mini">Sin control de stock</span>}
                </span>
                <span style={{ display: "flex", gap: 6 }}>
                  <button className="btn btn-chico btn-azul" onClick={() => setStockDe(p)}>{p.controla_stock ? "Stock" : "Costos"}</button>
                  <button className="btn btn-chico btn-secundario" onClick={() => { setError(""); setForm({
                    id: p.id, nombre: p.nombre, nombreManual: p.nombre !== armarNombre(p.articulo, p.marca, p.tamano, p.unidad),
                    articulo: p.articulo ?? "", marca: p.marca ?? "", tamano: textoTamano(p.tamano), unidad: p.unidad ?? "",
                    codigo_barras: p.codigo_barras ?? "", rubro_id: p.rubro_id ?? "",
                    precio: String(p.precio), costo: p.costo == null ? "" : String(p.costo), controla_stock: p.controla_stock,
                    stock_minimo: String(p.stock_minimo), activo: p.activo, stock_inicial: "",
                  }); }}>Editar</button>
                </span>
              </div>
            </div>
          );
        })}
      </div>
      {stockDe ? <HojaStock p={stockDe} onCerrar={() => setStockDe(null)} onListo={() => { setStockDe(null); onCambio(); }} /> : null}
      {cargando ? <CargaPorCodigo productos={productos} rubros={rubros} onCambio={onCambio} onCerrar={() => setCargando(false)} /> : null}
      {escanearCodigo && form ? (
        <div className="fondo-modal" onClick={() => setEscanearCodigo(false)}>
          <div className="hoja" role="dialog" aria-modal="true" aria-label="Escanear código" onClick={(e) => e.stopPropagation()}>
            <div className="hoja-cabeza">
              <h2 style={{ fontSize: 22 }}>Código de {form.nombre || "este producto"}</h2>
              <button type="button" className="cerrar" onClick={() => setEscanearCodigo(false)} aria-label="Cerrar">×</button>
            </div>
            <Escaner onCodigo={(c) => {
              const otro = buscarPorCodigo(productos, c);
              if (otro && otro.id !== form.id) { senalLectura(false); avisar(`El código ${c} ya es de "${otro.nombre}".`, "error"); return; }
              senalLectura(true);
              setForm((f) => (f ? { ...f, codigo_barras: c } : f));
              setEscanearCodigo(false);
            }} />
          </div>
        </div>
      ) : null}
    </>
  );
}

/* ------------------------------ RUBROS ------------------------------ */

// Crear, renombrar, ordenar y desactivar rubros y subrubros (sólo socios). Cada cambio queda en Cambios.
function Rubros({ rubros, onCambio }: { rubros: Rubro[]; onCambio: () => Promise<unknown> }) {
  const [nuevo, setNuevo] = useState<{ padre_id: string | null; nombre: string } | null>(null);
  const [editando, setEditando] = useState<{ id: string; nombre: string } | null>(null);
  const [error, setError] = useState("");
  const [ocupado, setOcupado] = useState(false);

  const ordenados = ordenarRubros(rubros);
  const padres = ordenados.filter((r) => !r.padre_id);
  const hijos = (id: string) => ordenados.filter((r) => r.padre_id === id);

  async function hacer(accion: () => Promise<unknown>) {
    setError(""); setOcupado(true);
    try { await accion(); await onCambio(); setNuevo(null); setEditando(null); }
    catch (e) { setError((e as Error).message); }
    setOcupado(false);
  }
  const crear = () => nuevo && hacer(() => rpc("admin_guardar_rubro", { p: { nombre: nuevo.nombre, padre_id: nuevo.padre_id } }));
  const renombrar = (r: Rubro) => editando && hacer(() => rpc("admin_guardar_rubro", { p: { id: r.id, nombre: editando.nombre, activo: r.activo } }));
  const mover = (r: Rubro, dir: number) => hacer(() => rpc("admin_mover_rubro", { p_id: r.id, p_direccion: dir }));
  async function alternar(r: Rubro) {
    if (r.activo) {
      const subs = r.padre_id ? [] : hijos(r.id).filter((s) => s.activo);
      const ok = await confirmar({
        titulo: `¿Desactivar ${r.padre_id ? "el subrubro" : "el rubro"} ${r.nombre}?`,
        texto: `Deja de aparecer en los filtros y al cargar productos.${subs.length ? ` También se desactivan sus subrubros (${subs.map((s) => s.nombre).join(", ")}).` : ""} Sus productos se siguen vendiendo. Lo podés volver a activar.`,
        si: "Desactivar", no: "No desactivar",
      });
      if (!ok) return;
    }
    hacer(() => rpc("admin_guardar_rubro", { p: { id: r.id, nombre: r.nombre, activo: !r.activo } }));
  }

  const formNuevo = (padre: Rubro | null) => nuevo && nuevo.padre_id === (padre?.id ?? null) ? (
    <form className="caja" style={{ borderColor: "var(--lima)", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", ...(padre ? { marginLeft: 22 } : {}) }}
      onSubmit={(e) => { e.preventDefault(); crear(); }}>
      <input className="input-simple" style={{ flex: "1 1 180px" }} autoFocus required maxLength={40} value={nuevo.nombre}
        placeholder={padre ? `Subrubro de ${padre.nombre}, ej. Aguas` : "Rubro, ej. Snacks"} onChange={(e) => setNuevo({ ...nuevo, nombre: e.target.value })} />
      <button className="btn btn-chico" disabled={ocupado}>Crear</button>
      <button type="button" className="btn btn-chico btn-secundario" onClick={() => setNuevo(null)}>Cancelar</button>
    </form>
  ) : null;

  const fila = (r: Rubro, i: number, hermanos: Rubro[]) => {
    const total = (r.productos ?? 0) + (r.padre_id ? 0 : hijos(r.id).reduce((a, s) => a + (s.productos ?? 0), 0));
    const padreInactivo = r.padre_id ? !rubros.find((x) => x.id === r.padre_id)?.activo : false;
    return (
      <div key={r.id} className={`caja ${r.padre_id ? "rubro-sub" : ""}`} style={{ opacity: r.activo ? 1 : 0.55, padding: "10px 12px" }}>
        {editando?.id === r.id ? (
          <form style={{ display: "flex", gap: 8, flexWrap: "wrap" }} onSubmit={(e) => { e.preventDefault(); renombrar(r); }}>
            <input className="input-simple" style={{ flex: "1 1 180px" }} autoFocus required maxLength={40} value={editando.nombre}
              aria-label={`Nuevo nombre de ${r.nombre}`} onChange={(e) => setEditando({ id: r.id, nombre: e.target.value })} />
            <button className="btn btn-chico" disabled={ocupado}>Guardar</button>
            <button type="button" className="btn btn-chico btn-secundario" onClick={() => setEditando(null)}>Cancelar</button>
          </form>
        ) : (
          <div className="rubro-fila">
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ display: "flex", flexDirection: "column" }}>
                <button className="link" style={{ padding: 0, textDecoration: "none" }} disabled={ocupado || i === 0}
                  aria-label={`Subir ${r.nombre}`} onClick={() => mover(r, -1)}>▲</button>
                <button className="link" style={{ padding: 0, textDecoration: "none" }} disabled={ocupado || i === hermanos.length - 1}
                  aria-label={`Bajar ${r.nombre}`} onClick={() => mover(r, 1)}>▼</button>
              </span>
              <span>
                <b style={{ color: "var(--blanco)" }}>{r.nombre}</b>{r.activo ? "" : " (inactivo)"}
                <span className="mini" style={{ display: "block" }}>{total === 1 ? "1 producto" : `${total} productos`}</span>
              </span>
            </span>
            <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {!r.padre_id && r.activo ? (
                <button className="btn btn-chico btn-secundario" onClick={() => { setError(""); setEditando(null); setNuevo({ padre_id: r.id, nombre: "" }); }}>+ Subrubro</button>
              ) : null}
              <button className="btn btn-chico btn-secundario" onClick={() => { setError(""); setNuevo(null); setEditando({ id: r.id, nombre: r.nombre }); }}>Renombrar</button>
              <button className="btn btn-chico btn-secundario" disabled={ocupado || (!r.activo && padreInactivo)}
                title={!r.activo && padreInactivo ? "Primero activá el rubro" : undefined} onClick={() => alternar(r)}>
                {r.activo ? "Desactivar" : "Activar"}
              </button>
            </span>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <p className="ayuda" style={{ marginTop: 0 }}>
        Los rubros ordenan los productos al vender y se usan para filtrar. Cada rubro puede tener subrubros (un solo nivel).
        No se borran: se desactivan, y sus productos se siguen vendiendo.
      </p>
      {!nuevo || nuevo.padre_id ? (
        <button className="btn btn-chico" style={{ marginBottom: 12 }} onClick={() => { setError(""); setEditando(null); setNuevo({ padre_id: null, nombre: "" }); }}>+ Nuevo rubro</button>
      ) : null}
      {error ? <p className="error">{error}</p> : null}
      <div style={{ display: "grid", gap: 8 }}>
        {formNuevo(null)}
        {padres.map((r, i) => (
          <div key={r.id} style={{ display: "grid", gap: 6 }}>
            {fila(r, i, padres)}
            {hijos(r.id).map((s, j, hs) => fila(s, j, hs))}
            {formNuevo(r)}
          </div>
        ))}
      </div>
      {!padres.length ? <div className="vacio">Todavía no hay rubros.</div> : null}
    </>
  );
}

function HojaStock({ p, onCerrar, onListo }: { p: Producto; onCerrar: () => void; onListo: () => void }) {
  const [motivo, setMotivo] = useState<"ingreso" | "ajuste">("ingreso");
  const [cantidad, setCantidad] = useState("");
  const [costo, setCosto] = useState(p.costo == null ? "" : String(p.costo));
  const [nota, setNota] = useState("");
  const [error, setError] = useState("");
  const [movs, setMovs] = useState<Movimiento[] | null>(null);
  const [costos, setCostos] = useState<Costo[] | null>(null);
  useEffect(() => {
    if (p.controla_stock) rpc<Movimiento[]>("admin_movimientos", { p_producto: p.id }).then(setMovs).catch(avisarError);
    rpc<Costo[]>("admin_historial_costos", { p_producto: p.id }).then(setCostos).catch(avisarError);
  }, [p.id, p.controla_stock]);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (motivo === "ingreso") {
        // Igual que la carga por código: suma el stock y el costo pasa a ser el de esta compra.
        await rpc("admin_ingresar_mercaderia", { p_producto: p.id, p_cantidad: Number(cantidad), p_costo_unit: costo === "" ? null : Number(costo), p_nota: nota });
      } else {
        await rpc("admin_mover_stock", { p_producto: p.id, p_cantidad: Number(cantidad), p_motivo: motivo, p_nota: nota });
      }
      onListo();
    } catch (err) { setError((err as Error).message); }
  }
  const fechaHora = (f: string) => `${new Date(f).toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", year: "2-digit" })} ${horaDeInstante(f)}`;
  const ORIGEN: Record<Costo["origen"], string> = { ingreso: "Ingreso", inicial: "Stock inicial", edicion: "Cargado a mano" };

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <form className="hoja" onClick={(e) => e.stopPropagation()} onSubmit={guardar}>
        <div className="hoja-cabeza">
          <div>
            <h2 style={{ fontSize: 22 }}>{p.nombre}</h2>
            <div className="ayuda">
              {p.controla_stock ? `Stock actual: ${p.stock} · ` : ""}Último costo: {p.costo == null ? "sin cargar" : pesos(p.costo)} · Venta {pesos(p.precio)}
              {margen(p.precio, p.costo) !== null ? ` (${margen(p.precio, p.costo)} %)` : ""}
            </div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        {p.controla_stock ? (
          <>
            <div className="segmentado" role="group" style={{ marginBottom: 12 }}>
              <button type="button" aria-pressed={motivo === "ingreso"} onClick={() => setMotivo("ingreso")}>Entró mercadería</button>
              <button type="button" aria-pressed={motivo === "ajuste"} onClick={() => setMotivo("ajuste")}>Ajuste</button>
            </div>
            <div className="rejilla-2">
              <div className="campo">
                <label htmlFor="hs-c">{motivo === "ingreso" ? "¿Cuántas unidades entraron?" : "Cantidad (negativo para descontar, ej. -2)"}</label>
                <input id="hs-c" inputMode={motivo === "ingreso" ? "numeric" : "text"} required value={cantidad} onChange={(e) => setCantidad(e.target.value)} autoFocus />
              </div>
              {motivo === "ingreso" ? (
                <div className="campo">
                  <label htmlFor="hs-co">Costo unitario</label>
                  <input id="hs-co" inputMode="numeric" value={costo} onChange={(e) => setCosto(e.target.value.replace(/\D/g, ""))} placeholder="Opcional" />
                  <span className="ayuda">Pasa a ser el costo del producto</span>
                </div>
              ) : null}
            </div>
            <div className="campo"><label htmlFor="hs-n">Nota (opcional)</label><input id="hs-n" value={nota} onChange={(e) => setNota(e.target.value)} placeholder={motivo === "ingreso" ? "Ej. compra en el mayorista" : "Ej. 2 latas rotas"} /></div>
            {error ? <p className="error">{error}</p> : null}
            <button className="btn btn-bloque">Guardar</button>
          </>
        ) : null}

        <h3 style={{ fontSize: 16, margin: "18px 0 6px" }}>Historial de costos</h3>
        {costos === null ? <div className="esqueleto" style={{ height: 50 }} /> : null}
        {costos && !costos.length ? <p className="ayuda" style={{ margin: 0 }}>Todavía no tiene costos cargados.</p> : null}
        {costos?.map((c, i) => {
          const anterior = costos[i + 1]?.costo;
          const dif = anterior != null ? c.costo - anterior : 0;
          return (
            <div key={i} className="pago">
              <span>{ORIGEN[c.origen] ?? c.origen}{c.cantidad ? ` · ${c.cantidad} u.` : ""}
                <span className="mini" style={{ display: "block" }}>{c.quien.split("@")[0]} · {fechaHora(c.fecha)}</span></span>
              <b>{pesos(c.costo)}{dif ? <span className="mini" style={{ color: dif > 0 ? "var(--peligro)" : "var(--lima)", marginLeft: 4 }}>{dif > 0 ? "▲" : "▼"} {pesos(Math.abs(dif))}</span> : null}</b>
            </div>
          );
        })}

        {p.controla_stock ? (
          <>
            <h3 style={{ fontSize: 16, margin: "18px 0 6px" }}>Últimos movimientos</h3>
            {movs === null ? <div className="esqueleto" style={{ height: 60 }} /> : null}
            {movs?.map((m) => (
              <div key={m.id} className="pago">
                <span>{MOTIVOS[m.motivo] ?? m.motivo}{m.costo_unit != null ? ` · ${pesos(m.costo_unit)} c/u` : ""}
                  <span className="mini" style={{ display: "block" }}>{m.quien.split("@")[0]} · {new Date(m.creado_at).toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit" })} {horaDeInstante(m.creado_at)}{m.nota ? ` · ${m.nota}` : ""}</span></span>
                <b style={{ color: m.cantidad > 0 ? "var(--lima)" : "var(--peligro)" }}>{m.cantidad > 0 ? "+" : ""}{m.cantidad}</b>
              </div>
            ))}
          </>
        ) : null}
      </form>
    </div>
  );
}
