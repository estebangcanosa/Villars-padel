"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { rpc, type Correccion } from "@/lib/admin";
import { useSocio } from "@/components/admin/Panel";
import { fechaLarga, horaDeInstante, pesos, sumarDias } from "@/lib/formato";
import CampoCupon from "@/components/admin/Cupon";
import { EstadoCobro, HojaCorregir } from "@/components/admin/CorregirCobro";
import HojaElegirTurno from "@/components/admin/HojaElegirTurno";
import HojaMas from "@/components/admin/HojaMas";
import { CabezaArbol, NombreProducto, Rama, useRamas } from "@/components/admin/ArbolProductos";
import { Buscador, SelectorProductos, useCarrito } from "@/components/admin/SelectorProductos";
import OpcionesRubro from "@/components/admin/OpcionesRubro";
import { avisar, avisarError, confirmar, pedirMonto } from "@/components/Dialogos";
import Escaner, { prepararSonido, senalLectura } from "@/components/admin/Escaner";
import CargaPorCodigo from "@/components/admin/CargaPorCodigo";
import { buscarPorCodigo, limpiarCodigo, pareceCodigo } from "@/lib/lector";
import { descargarCSV } from "@/lib/csv";
import { motivoNoAlCosto, precioAlCosto, quedaDelTope, resumenAlCosto, textoMetodo } from "@/lib/alCosto";
import {
  alAbrir, aReponer, armarArbol, armarNombre, filtrarProductos, ordenarRubros, posicionRubro, rubroDe, SIN_RUBRO, sumarPorRama, textoTamano, UNIDADES,
  type ProductoVenta, type Rubro,
} from "@/lib/productos";

type Producto = ProductoVenta;

// Margen sobre el precio de venta: (precio − costo) / precio
const margen = (precio: number, costo?: number | null) =>
  costo == null || !precio ? null : Math.round(((precio - costo) / precio) * 100);
type Venta = {
  id: string; creado_at: string; vendido_por: string; metodo: string; total: number; nota: string;
  anulada_at: string | null; anulada_por: string | null; descuento: number; cupon: string | null; consumo_socio?: boolean;
  por_confirmar?: boolean; // sólo llega en true a los socios: transferencia de un empleado sin confirmar
  turno?: string | null;     // cobró consumos de la cuenta de este turno
  junto_con?: number | null; // y en el mismo cobro, esto del turno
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

  const bajos = (productos ?? []).filter(aReponer);

  return (
    <>
      <div className="cabecera-admin compacta">
        <h1>Ventas</h1>
        <div className="segmentado" role="group" aria-label="Sección">
          <button aria-pressed={vista === "vender"} onClick={() => setVista("vender")}>Vender</button>
          <button aria-pressed={vista === "historial"} onClick={() => setVista("historial")}>Historial</button>
          {esSocio ? <button aria-pressed={vista === "productos"} onClick={() => setVista("productos")}>Productos</button> : null}
        </div>
      </div>
      {bajos.length && vista === "productos" ? (
        <div className="aviso" style={{ marginTop: 0, marginBottom: 14 }}>
          Stock bajo: {bajos.map((p) => `${p.nombre} (${p.stock})`).join(", ")}
        </div>
      ) : null}
      {!productos ? <div className="esqueleto" style={{ height: 300 }} /> : null}
      {productos && vista === "vender" ? <Vender productos={productos} rubros={rubros} bajos={bajos} onVenta={cargarProductos} irAProductos={() => setVista("productos")} /> : null}
      {vista === "historial" ? <Historial onCambio={cargarProductos} /> : null}
      {productos && vista === "productos" && esSocio ? <SeccionProductos productos={productos} rubros={rubros} onCambio={cargarProductos} /> : null}
    </>
  );
}

/* ------------------------------ VENDER ------------------------------ */

function Vender({ productos, rubros, bajos, onVenta, irAProductos }: {
  productos: Producto[]; rubros: Rubro[]; bajos: Producto[]; onVenta: () => void; irAProductos: () => void;
}) {
  const { esSocio } = useSocio();
  const [precios, setPrecios] = useState<Record<string, number>>({});
  const [metodo, setMetodo] = useState("efectivo");
  const [nota, setNota] = useState("");
  const [msj, setMsj] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [abierto, setAbierto] = useState(false);
  const [verMas, setVerMas] = useState(false);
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

  // Por qué no se puede sumar este producto en el consumo al costo ("" = se puede).
  const noAlCosto = (p: Producto) => (alCosto ? motivoNoAlCosto(p, alCosto.rubros, rubros) : "");
  const { carrito, setCarrito, error, setError, sumar: sumarAlCarrito } = useCarrito(noAlCosto);

  const lineas = Object.entries(carrito).filter(([, c]) => c > 0).map(([id, c]) => {
    const p = productos.find((x) => x.id === id)!;
    const precio = alCosto ? precioAlCosto(p) ?? p.precio : precios[id] ?? p.precio;
    return { p, cantidad: c, precio, subtotal: c * precio };
  });
  const consumo = alCosto ? resumenAlCosto(lineas) : null;
  const total = lineas.reduce((a, l) => a + l.subtotal, 0);
  const unidades = lineas.reduce((a, l) => a + l.cantidad, 0);
  // Al costo, la base usa el precio de lista y descuenta hasta el costo: no se manda precio.
  const items = lineas.map((l) => (alCosto ? { producto_id: l.p.id, cantidad: l.cantidad } : { producto_id: l.p.id, cantidad: l.cantidad, precio_unit: l.precio }));
  const claveItems = JSON.stringify(items);
  const descuento = alCosto ? 0 : cupon?.descuento ?? 0;
  const aCobrar = total - descuento;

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

  const sumar = (p: Producto, n: number) => { setMsj(""); sumarAlCarrito(p, n); };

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

  // Los mismos productos, sin cobrar, en la cuenta de un turno. El precio especial (socios) también va.
  const [anotando, setAnotando] = useState(false);
  async function anotar(t: { id: string; nombre: string }) {
    await rpc("admin_cargar_consumos", { p_reserva: t.id, p_items: items });
    setMsj(`✓ ${unidades} ${unidades === 1 ? "producto anotado" : "productos anotados"} en el turno de ${t.nombre}: ${pesos(total)} sin cobrar.`);
    setCarrito({}); setPrecios({}); setNota(""); setAbierto(false); setAnotando(false);
    onVenta();
  }

  if (!productos.some((p) => p.activo)) {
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
      <SelectorProductos productos={productos} rubros={rubros} carrito={carrito} sumar={sumar} onError={setError} motivo={noAlCosto}
        costo={alCosto ? precioAlCosto : undefined} memoria="vender" lugar="en la venta" resumen={`${unidades} productos · ${pesos(total)}`}
        extra={bajos.length || (esSocio && !alCosto) ? (
          <button type="button" className="btn btn-chico btn-secundario btn-puntos" style={{ height: 46 }} onClick={() => setVerMas(true)} aria-haspopup="dialog"
            aria-label={`Más opciones${bajos.length ? ` · ${bajos.length} con stock bajo` : ""}`}>
            ⋯{bajos.length ? <span className="contador" aria-hidden="true">{bajos.length > 9 ? "9+" : bajos.length}</span> : null}
          </button>
        ) : null} />
      {verMas ? (
        <HojaMas titulo="Vender" onCerrar={() => setVerMas(false)} grupos={[
          { titulo: "Venta", items: [esSocio && !alCosto ? { texto: "Consumo de socio (al costo)", accion: consumoDeSocio } : null] },
          { titulo: "Stock bajo", items: bajos.map((p) => ({ texto: p.nombre, ayuda: p.stock > 0 ? `quedan ${p.stock}` : "Sin stock" })) },
        ]} />
      ) : null}
      {lineas.length ? <div style={{ height: 90 }} /> : null}
      {lineas.length && !abierto ? (
        <button className="ticket ticket-cerrado" onClick={() => setAbierto(true)}>
          <span>{unidades} productos · <b>{pesos(aCobrar)}</b>{alCosto ? " (al costo)" : cupon ? " (con cupón)" : ""}</span>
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
          {/* Los cupones y el consumo al costo son sólo de la venta directa. */}
          {!alCosto && !cupon ? (
            <button className="btn btn-bloque btn-secundario" style={{ marginTop: 8 }} disabled={enviando} onClick={() => setAnotando(true)}>Anotar en un turno</button>
          ) : null}
        </div>
      ) : error ? <p className="error">{error}</p> : null}
      {anotando ? <HojaElegirTurno detalle={`${unidades} ${unidades === 1 ? "producto" : "productos"} · ${pesos(total)}, sin cobrar`} onCerrar={() => setAnotando(false)} onElegir={anotar} /> : null}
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
    if (!(await confirmar({ titulo: `¿Anular la venta de ${pesos(v.total)}?`, texto: v.turno
      ? `Los consumos vuelven a quedar sin cobrar en la cuenta de ${v.turno}. El stock no se devuelve, porque ya se consumieron. Queda registrado en Cambios.`
      : "Se devuelve el stock y queda registrado en Cambios.", si: "Anular venta", no: "No anular", peligro: true }))) return;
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
            {v.turno ? <div className="mini"><span className="insignia">Cuenta del turno</span>{v.turno}</div> : null}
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
          c={{ tipo: "venta", id: corrigiendo.id, monto: corrigiendo.total, metodo: corrigiendo.metodo, nota: corrigiendo.nota, creado_at: corrigiendo.creado_at, junto_con: corrigiendo.junto_con,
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
  const [irARama, setIrARama] = useState(""); // "Ver productos" desde la pestaña Rubros
  return (
    <>
      <div className="segmentado" role="group" aria-label="Productos o rubros" style={{ marginBottom: 10 }}>
        <button aria-pressed={pestana === "productos"} onClick={() => { setIrARama(""); setPestana("productos"); }}>Productos</button>
        <button aria-pressed={pestana === "rubros"} onClick={() => setPestana("rubros")}>Rubros</button>
      </div>
      {pestana === "productos"
        ? <Productos productos={productos} rubros={rubros} irARama={irARama} onCambio={onCambio} />
        : <Rubros productos={productos} rubros={rubros} onCambio={onCambio} onVerProductos={(id) => { setIrARama(id); setPestana("productos"); }} />}
    </>
  );
}

const vacio = {
  id: "", nombre: "", nombreManual: false, articulo: "", marca: "", tamano: "", unidad: "", codigo_barras: "", rubro_id: "",
  precio: "", costo: "", controla_stock: true, stock_minimo: "0", activo: true, stock_inicial: "",
};
type FormProducto = typeof vacio;

// Dónde se abre el formulario: en el lugar del producto, al final de una rama o arriba.
const lugarDe = (p: { rubro_id: string | null }, porId: Map<string, Rubro>) => {
  const { rubro, subrubro } = rubroDe(p.rubro_id, porId);
  return rubro ? [rubro.id, ...(subrubro ? [subrubro.id] : [])] : [SIN_RUBRO];
};

function Productos({ productos, rubros, irARama, onCambio }: { productos: Producto[]; rubros: Rubro[]; irARama: string; onCambio: () => Promise<unknown> }) {
  const [form, setForm] = useState<FormProducto | null>(null);
  const [lugar, setLugar] = useState("");      // rama donde se abrió un alta ("" = arriba)
  const original = useRef("");                 // el formulario como se abrió, para saber si se escribió algo
  const [stockDe, setStockDe] = useState<Producto | null>(null);
  const [error, setError] = useState("");
  const [texto, setTexto] = useState("");
  const [solo, setSolo] = useState<"" | "reponer" | "costo">("");
  const [desplegado, setDesplegado] = useState(""); // un producto por vez
  const [guardado, setGuardado] = useState("");     // recién guardado: se lo va a buscar en el árbol
  const [resaltado, setResaltado] = useState("");
  const [cargando, setCargando] = useState(false);
  const [escanearCodigo, setEscanearCodigo] = useState(false);
  const refForm = useRef<HTMLFormElement>(null);
  const abierto = form ? form.id || `nuevo ${lugar}` : "";
  useEffect(() => {
    if (abierto) refForm.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [abierto]);

  const porId = useMemo(() => new Map(rubros.map((r) => [r.id, r])), [rubros]);
  const faltan = useMemo(() => ({ reponer: productos.filter(aReponer), costo: productos.filter((p) => p.activo && p.costo == null) }), [productos]);
  // En el orden del CSV (los inactivos, todos al final).
  const visibles = useMemo(() => filtrarProductos(solo ? faltan[solo] : productos, rubros, { texto }).sort((a, b) => {
    const pa = posicionRubro(a.rubro_id, porId), pb = posicionRubro(b.rubro_id, porId);
    return Number(b.activo) - Number(a.activo) || pa[0] - pb[0] || pa[1] - pb[1] || a.nombre.localeCompare(b.nombre, "es");
  }), [productos, rubros, solo, faltan, texto, porId]);

  const filtro = [solo, texto.trim()].filter(Boolean).join(" · ");
  const arbol = useMemo(() => armarArbol(visibles, rubros, { inactivos: true }), [visibles, rubros]);
  const reponer = useMemo(() => sumarPorRama(arbol, (p) => Number(aReponer(p))), [arbol]);
  const { abierta, cambiar: cambiarRamas, revelar, todas } = useRamas(arbol, filtro, "productos");

  // Desde la pestaña Rubros: abrir esa rama y llevar la pantalla hasta ahí.
  useEffect(() => {
    if (!irARama) return;
    const rama = arbol.find((r) => r.id === irARama);
    revelar(rama ? alAbrir(rama) : lugarDe({ rubro_id: irARama }, porId));
    setTimeout(() => document.getElementById(`rama-${irARama}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [irARama]);

  // Después de guardar: abrir la rama donde quedó, ir hasta el producto y resaltarlo 2 segundos.
  useEffect(() => {
    const p = guardado ? productos.find((x) => x.id === guardado) : undefined;
    if (!p) return;
    setGuardado("");
    if (!visibles.some((x) => x.id === p.id)) { setTexto(""); setSolo(""); } // ya no entra en lo filtrado
    revelar(lugarDe(p, porId));
    setResaltado(p.id);
    setTimeout(() => document.getElementById(`producto-${p.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
    setTimeout(() => setResaltado((x) => (x === p.id ? "" : x)), 2000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guardado, productos]);

  // Antes de cerrar el formulario por otra acción: si se escribió algo, se pregunta.
  async function soltarForm() {
    if (form && JSON.stringify(form) !== original.current && !(await confirmar({
      titulo: "¿Descartar lo que escribiste?", texto: `No guardaste ${form.id ? `los cambios de ${form.nombre || "este producto"}` : "el producto nuevo"}.`,
      si: "Descartar", no: "Seguir editando", peligro: true,
    }))) return false;
    setForm(null);
    return true;
  }
  async function abrirForm(f: FormProducto, rama = "") {
    if (!(await soltarForm())) return;
    original.current = JSON.stringify(f);
    setError(""); setLugar(rama); setForm(f);
  }
  const editar = (p: Producto) => abrirForm({
    id: p.id, nombre: p.nombre, nombreManual: p.nombre !== armarNombre(p.articulo, p.marca, p.tamano, p.unidad),
    articulo: p.articulo ?? "", marca: p.marca ?? "", tamano: textoTamano(p.tamano), unidad: p.unidad ?? "",
    codigo_barras: p.codigo_barras ?? "", rubro_id: p.rubro_id ?? "",
    precio: String(p.precio), costo: p.costo == null ? "" : String(p.costo), controla_stock: p.controla_stock,
    stock_minimo: String(p.stock_minimo), activo: p.activo, stock_inicial: "",
  });
  // Ramas que tienen adentro el formulario. Si alguna no se ve (cerrada o fuera del filtro), se muestra arriba del árbol.
  const enEdicion = form?.id ? productos.find((p) => p.id === form.id) : undefined;
  const ramasForm = enEdicion ? lugarDe(enEdicion, porId) : form && !form.id && lugar ? lugarDe({ rubro_id: lugar }, porId) : [];
  const formEnArbol = ramasForm.length > 0 && ramasForm.every(abierta) && (enEdicion ? visibles.some((p) => p.id === enEdicion.id) : !filtro);
  async function alternar(ids: string[], abrir: boolean) {
    if (!abrir && formEnArbol && ramasForm.some((x) => ids.includes(x)) && !(await soltarForm())) return;
    cambiarRamas(ids, abrir);
  }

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
      const id = await rpc<string>("admin_guardar_producto", { p: {
        ...datos, nombre: nombreManual ? form.nombre : automatico,
        precio: Number(form.precio) || 0, costo: form.costo === "" ? "" : Number(form.costo),
      } });
      setForm(null);
      await onCambio();
      setGuardado(id);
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
        <form ref={refForm} className="caja" onSubmit={guardar} style={{ margin: "8px 0 16px", borderColor: "var(--lima)", scrollMarginTop: formEnArbol ? 160 : 70 }}>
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

  const renglon = (p: Producto) => {
    if (form?.id === p.id && formEnArbol) return <div key={p.id}>{formulario}</div>;
    const ver = desplegado === p.id;
    const m = margen(p.precio, p.costo);
    return (
      <div key={p.id} id={`producto-${p.id}`} className={`producto-admin ${p.activo ? "" : "inactivo"} ${resaltado === p.id ? "recien" : ""}`}>
        <button type="button" className="producto-renglon" aria-expanded={ver} aria-controls={`detalle-${p.id}`} onClick={() => setDesplegado(ver ? "" : p.id)}>
          <span className="producto-lineas">
            <span className="producto-arriba">
              <NombreProducto p={p} corto />
              {p.activo ? null : <small>(inactivo)</small>}
              <span className="producto-precio">{pesos(p.precio)}</span>
            </span>
            <span className="producto-abajo">
              <span className={aReponer(p) ? "falta" : ""}>{p.controla_stock ? `Stock ${p.stock}${aReponer(p) ? " · reponer" : ""}` : ""}</span>
              <span>{m === null ? "Sin costo" : `Margen ${m} %`}</span>
            </span>
          </span>
          <span className="flecha" aria-hidden="true">›</span>
        </button>
        <div id={`detalle-${p.id}`} className="producto-detalle" hidden={!ver}>
          {ver ? (
            <>
              <div className="mini">{p.codigo_barras ? `Código ${p.codigo_barras}` : "Sin código de barras"} · {p.costo == null ? "sin costo cargado" : `costo ${pesos(p.costo)}`}</div>
              <div className="dos-botones">
                <button className="btn btn-chico btn-azul" onClick={() => setStockDe(p)}>{p.controla_stock ? "Stock" : "Costos"}</button>
                <button className="btn btn-chico btn-secundario" onClick={() => editar(p)}>Editar</button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    );
  };
  // Al final de cada rama abierta: alta con ese rubro ya elegido.
  const alta = (id: string, nombre: string) => {
    if (filtro || !porId.get(id)?.activo) return null;
    if (form && !form.id && lugar === id && formEnArbol) return formulario;
    return <button type="button" className="link link-alta" onClick={() => abrirForm({ ...vacio, rubro_id: id }, id)}>+ Producto en {nombre}</button>;
  };
  const marcaReponer = (n = 0) => ({ nota: n ? `${n} a reponer` : "", marca: <span className="rama-reponer">{n ? `${n} a reponer` : ""}</span> });
  const chip = (cual: "reponer" | "costo", nombre: string) => (
    <button type="button" className={`chip ${solo === cual ? "activo" : ""}`} aria-pressed={solo === cual} disabled={!faltan[cual].length && solo !== cual}
      onClick={() => setSolo(solo === cual ? "" : cual)}>{nombre} ({faltan[cual].length})</button>
  );

  return (
    <>
      <div style={{ display: "flex", gap: 6, marginBottom: 10, flexWrap: "wrap" }}>
        <button className="btn btn-chico" onClick={() => { prepararSonido(); setCargando(true); }}>📷 Escanear</button>
        <button className="btn btn-chico btn-secundario" onClick={() => abrirForm({ ...vacio })}>+ Nuevo producto</button>
        {productos.length ? <button className="btn btn-chico btn-secundario" onClick={csv}>Descargar CSV</button> : null}
      </div>

      {!productos.length && !form ? <div className="vacio">Todavía no hay productos.</div> : null}
      {productos.length ? (
        <>
          <Buscador texto={texto} onTexto={setTexto} />
          <div className="chips chips-filtro" role="group" aria-label="Filtrar">{chip("reponer", "A reponer")}{chip("costo", "Sin costo")}</div>
        </>
      ) : null}
      {form && !formEnArbol ? formulario : null}
      {productos.length && !visibles.length ? (
        <div className="vacio">
          No hay productos que coincidan.
          <div style={{ marginTop: 8 }}><button className="link" onClick={() => { setTexto(""); setSolo(""); }}>Ver todos</button></div>
        </div>
      ) : null}
      {visibles.length ? <CabezaArbol coincidencias={filtro ? visibles.length : null} hayAbiertas={todas.some(abierta)} onCambiar={(abrir) => alternar(todas, abrir)} /> : null}
      <div className="arbol">
        {arbol.map((r) => (
          <Rama key={r.id} id={`rama-${r.id}`} nombre={r.nombre} total={r.total} {...marcaReponer(reponer[r.id])} apagada={porId.get(r.id)?.activo === false}
            abierta={abierta(r.id)} onAlternar={() => (abierta(r.id) ? alternar([r.id], false) : alternar(alAbrir(r), true))}>
            {r.directos.map(renglon)}
            {r.subs.map((x) => (
              <Rama key={x.id} sub id={`rama-${x.id}`} nombre={x.nombre} total={x.productos.length} {...marcaReponer(reponer[x.id])} apagada={porId.get(x.id)?.activo === false}
                abierta={abierta(x.id)} onAlternar={() => alternar([x.id], !abierta(x.id))}>
                {x.productos.map(renglon)}
                {alta(x.id, x.nombre)}
              </Rama>
            ))}
            {alta(r.id, r.nombre)}
          </Rama>
        ))}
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
function Rubros({ productos, rubros, onCambio, onVerProductos }: {
  productos: Producto[]; rubros: Rubro[]; onCambio: () => Promise<unknown>; onVerProductos: (id: string) => void;
}) {
  const [nuevo, setNuevo] = useState<{ padre_id: string | null; nombre: string } | null>(null);
  const [editando, setEditando] = useState<{ id: string; nombre: string } | null>(null);
  const [error, setError] = useState("");
  const [ocupado, setOcupado] = useState(false);

  const ordenados = ordenarRubros(rubros);
  const padres = ordenados.filter((r) => !r.padre_id);
  const porId = new Map(rubros.map((r) => [r.id, r]));
  const [menuDe, setMenuDe] = useState(""); // rubro con la hoja "⋯" abierta
  // El mismo árbol, con los rubros vacíos y los inactivos (la cantidad es de productos activos).
  const arbol = useMemo(() => armarArbol(productos, rubros, { vacias: true }).filter((r) => r.id !== SIN_RUBRO), [productos, rubros]);
  const { abierta, cambiar, todas } = useRamas(arbol, "", "rubros");
  const hijos = (id: string) => ordenados.filter((r) => r.padre_id === id);

  async function hacer(accion: () => Promise<unknown>) {
    setError(""); setOcupado(true);
    try { await accion(); await onCambio(); setNuevo(null); setEditando(null); }
    catch (e) { setError((e as Error).message); }
    setOcupado(false);
  }
  const crear = () => nuevo && hacer(() => rpc("admin_guardar_rubro", { p: { nombre: nuevo.nombre, padre_id: nuevo.padre_id } }));
  const renombrar = (r: Rubro) => editando && hacer(() => rpc("admin_guardar_rubro", { p: { id: r.id, nombre: editando.nombre, activo: r.activo } }));
  // Con la hoja abierta: el error va en un aviso, porque la pantalla queda tapada.
  async function mover(r: Rubro, dir: number) {
    setOcupado(true);
    try { await rpc("admin_mover_rubro", { p_id: r.id, p_direccion: dir }); await onCambio(); } catch (e) { avisarError(e); }
    setOcupado(false);
  }
  async function alternar(r: Rubro) {
    if (r.activo) {
      const subs = r.padre_id ? [] : hijos(r.id).filter((s) => s.activo);
      const ok = await confirmar({
        titulo: `¿Desactivar ${r.padre_id ? "el subrubro" : "el rubro"} ${r.nombre}?`,
        texto: `Deja de aparecer al cargar productos.${subs.length ? ` También se desactivan sus subrubros (${subs.map((s) => s.nombre).join(", ")}).` : ""} Sus productos se siguen vendiendo. Lo podés volver a activar.`,
        si: "Desactivar", no: "No desactivar",
      });
      if (!ok) return;
    }
    hacer(() => rpc("admin_guardar_rubro", { p: { id: r.id, nombre: r.nombre, activo: !r.activo } }));
  }

  const formNuevo = (padre: Rubro | null) => nuevo && nuevo.padre_id === (padre?.id ?? null) ? (
    <form className="caja" style={{ borderColor: "var(--lima)", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", padding: 10, margin: "8px 0" }}
      onSubmit={(e) => { e.preventDefault(); crear(); }}>
      <input className="input-simple" style={{ flex: "1 1 180px" }} autoFocus required maxLength={40} value={nuevo.nombre}
        placeholder={padre ? `Subrubro de ${padre.nombre}, ej. Aguas` : "Rubro, ej. Snacks"} onChange={(e) => setNuevo({ ...nuevo, nombre: e.target.value })} />
      <button className="btn btn-chico" disabled={ocupado}>Crear</button>
      <button type="button" className="btn btn-chico btn-secundario" onClick={() => setNuevo(null)}>Cancelar</button>
    </form>
  ) : null;

  const formRenombrar = (r: Rubro) => editando?.id === r.id ? (
    <form style={{ display: "flex", gap: 8, flexWrap: "wrap", padding: "8px 0" }} onSubmit={(e) => { e.preventDefault(); renombrar(r); }}>
      <input className="input-simple" style={{ flex: "1 1 180px" }} autoFocus required maxLength={40} value={editando.nombre}
        aria-label={`Nuevo nombre de ${r.nombre}`} onChange={(e) => setEditando({ id: r.id, nombre: e.target.value })} />
      <button className="btn btn-chico" disabled={ocupado}>Guardar</button>
      <button type="button" className="btn btn-chico btn-secundario" onClick={() => setEditando(null)}>Cancelar</button>
    </form>
  ) : undefined;
  const puntos = (r: Rubro) => (
    <button type="button" className="btn btn-chico btn-secundario btn-puntos" aria-label={`Más acciones de ${r.nombre}`} aria-haspopup="dialog" onClick={() => setMenuDe(r.id)}>⋯</button>
  );

  const elegido = porId.get(menuDe);
  const hoja = () => {
    if (!elegido) return null;
    const r = elegido;
    const hermanos = r.padre_id ? hijos(r.padre_id) : padres;
    const i = hermanos.findIndex((x) => x.id === r.id);
    const padreInactivo = !!r.padre_id && !porId.get(r.padre_id)?.activo;
    const tiene = productos.some((p) => p.rubro_id === r.id || (p.rubro_id && porId.get(p.rubro_id)?.padre_id === r.id));
    return (
      <HojaMas titulo={r.nombre} onCerrar={() => setMenuDe("")} grupos={[
        { titulo: r.padre_id ? "Subrubro" : "Rubro", items: [
          tiene ? { texto: "Ver productos", accion: () => onVerProductos(r.id) } : null,
          { texto: "Renombrar", accion: () => { setError(""); setNuevo(null); setEditando({ id: r.id, nombre: r.nombre }); } },
          !r.padre_id && r.activo ? { texto: "+ Subrubro", accion: () => { setError(""); setEditando(null); cambiar([r.id], true); setNuevo({ padre_id: r.id, nombre: "" }); } } : null,
        ] },
        { titulo: "Orden", items: [
          { texto: "Subir", ayuda: `Está ${i + 1}.º de ${hermanos.length}`, seguir: true, apagado: ocupado || i === 0, accion: () => mover(r, -1) },
          { texto: "Bajar", seguir: true, apagado: ocupado || i === hermanos.length - 1, accion: () => mover(r, 1) },
        ] },
        { titulo: "Estado", items: [r.activo ? null
          : { texto: "Activar", ayuda: padreInactivo ? "Primero activá el rubro" : undefined, apagado: ocupado || padreInactivo, accion: () => alternar(r) }] },
      ]} peligro={r.activo ? { texto: "Desactivar", accion: () => alternar(r) } : undefined} />
    );
  };

  return (
    <>
      <p className="ayuda" style={{ marginTop: 0 }}>
        Los rubros ordenan los productos al vender. Cada rubro puede tener subrubros (un solo nivel).
        No se borran: se desactivan, y sus productos se siguen vendiendo.
      </p>
      {!nuevo || nuevo.padre_id ? (
        <button className="btn btn-chico" style={{ marginBottom: 12 }} onClick={() => { setError(""); setEditando(null); setNuevo({ padre_id: null, nombre: "" }); }}>+ Nuevo rubro</button>
      ) : null}
      {error ? <p className="error">{error}</p> : null}
      {formNuevo(null)}
      {arbol.length ? <CabezaArbol coincidencias={null} hayAbiertas={todas.some(abierta)} onCambiar={(abrir) => cambiar(todas, abrir)} /> : null}
      <div className="arbol">
        {arbol.map((x) => {
          const r = porId.get(x.id)!;
          const agregando = nuevo?.padre_id === r.id;
          return (
            <Rama key={r.id} nombre={r.nombre} total={x.total} apagada={!r.activo} fija={false} abrible={x.subs.length > 0} accion={puntos(r)} reemplazo={formRenombrar(r)}
              abierta={(x.subs.length > 0 || agregando) && abierta(r.id)} onAlternar={() => cambiar([r.id], !abierta(r.id))}>
              {x.subs.map((y) => {
                const s = porId.get(y.id)!;
                return <Rama key={s.id} sub nombre={s.nombre} total={y.productos.length} apagada={!s.activo} fija={false} abrible={false} accion={puntos(s)} reemplazo={formRenombrar(s)}
                  abierta={false} onAlternar={() => {}} />;
              })}
              {formNuevo(r)}
            </Rama>
          );
        })}
      </div>
      {hoja()}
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
