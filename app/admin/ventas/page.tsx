"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { rpc } from "@/lib/admin";
import { useSocio } from "@/components/admin/Panel";
import { fechaLarga, horaDeInstante, pesos, sumarDias } from "@/lib/formato";
import CampoCupon from "@/components/admin/Cupon";
import { avisarError, confirmar, pedirMonto } from "@/components/Dialogos";

type Producto = {
  id: string; nombre: string; categoria: string; precio: number; controla_stock: boolean;
  stock: number; stock_minimo: number; activo: boolean; costo?: number | null; // costo: sólo llega para socios
};

// Margen sobre el precio de venta: (precio − costo) / precio
const margen = (precio: number, costo?: number | null) =>
  costo == null || !precio ? null : Math.round(((precio - costo) / precio) * 100);
type Venta = {
  id: string; creado_at: string; vendido_por: string; metodo: string; total: number; nota: string;
  anulada_at: string | null; anulada_por: string | null; descuento: number; cupon: string | null;
  por_confirmar?: boolean; // sólo llega en true a los socios: transferencia de un empleado sin confirmar
  items: { nombre: string; cantidad: number; precio_unit: number; subtotal: number }[];
};
type Movimiento = { id: string; cantidad: number; motivo: string; quien: string; nota: string; creado_at: string };

const CATEGORIAS: Record<string, string> = {
  bebidas: "🥤 Bebidas", alimentos: "🥪 Alimentos", pelotas: "🎾 Pelotas",
  paletas: "🏓 Paletas", alquiler: "🔁 Alquiler", otros: "📦 Otros",
};
const MOTIVOS: Record<string, string> = { venta: "Venta", ingreso: "Ingreso", ajuste: "Ajuste", anulacion: "Venta anulada", inicial: "Stock inicial" };

export default function Ventas() {
  const { esSocio } = useSocio();
  const [vista, setVista] = useState<"vender" | "historial" | "productos">("vender");
  const [productos, setProductos] = useState<Producto[] | null>(null);
  const cargarProductos = useCallback(() => rpc<Producto[]>("admin_productos").then(setProductos).catch(avisarError), []);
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
      {productos && vista === "vender" ? <Vender productos={productos} onVenta={cargarProductos} irAProductos={() => setVista("productos")} /> : null}
      {vista === "historial" ? <Historial onCambio={cargarProductos} /> : null}
      {productos && vista === "productos" && esSocio ? <Productos productos={productos} onCambio={cargarProductos} /> : null}
    </>
  );
}

/* ------------------------------ VENDER ------------------------------ */

function Vender({ productos, onVenta, irAProductos }: { productos: Producto[]; onVenta: () => void; irAProductos: () => void }) {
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

  const activos = productos.filter((p) => p.activo);
  const porCategoria = useMemo(() => {
    const g: Record<string, Producto[]> = {};
    activos.forEach((p) => (g[p.categoria] ??= []).push(p));
    const orden = Object.keys(CATEGORIAS);
    return Object.fromEntries(Object.entries(g).sort(([a], [b]) => orden.indexOf(a) - orden.indexOf(b)));
  }, [activos]);

  const lineas = Object.entries(carrito).filter(([, c]) => c > 0).map(([id, c]) => {
    const p = productos.find((x) => x.id === id)!;
    const precio = precios[id] ?? p.precio;
    return { p, cantidad: c, precio, subtotal: c * precio };
  });
  const total = lineas.reduce((a, l) => a + l.subtotal, 0);
  const items = lineas.map((l) => ({ producto_id: l.p.id, cantidad: l.cantidad, precio_unit: l.precio }));
  const claveItems = JSON.stringify(items);
  const descuento = cupon?.descuento ?? 0;
  const aCobrar = total - descuento;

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

  const sumar = (p: Producto, n: number) => {
    setMsj(""); setError("");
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
        p_items: items, p_metodo: metodo, p_nota: nota, p_cupon: cupon?.codigo ?? null, p_celular: celCupon || null,
      });
      setMsj(`✓ Venta de ${pesos(aCobrar)} registrada (${metodo})${cupon ? ` con el cupón ${cupon.codigo}` : ""}.`);
      setCarrito({}); setPrecios({}); setNota(""); setAbierto(false);
      setCupon(null); setVerCupon(false); setCelCupon(""); setErrorCupon("");
      onVenta();
    } catch (e) { setError((e as Error).message); }
    setEnviando(false);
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
      {Object.entries(porCategoria).map(([cat, lista]) => (
        <section key={cat} style={{ marginBottom: 18 }}>
          <h2 className="fecha-titulo" style={{ margin: "0 0 8px" }}>{CATEGORIAS[cat] ?? cat}</h2>
          <div className="grilla-productos">
            {lista.map((p) => {
              const c = carrito[p.id] ?? 0;
              const sinStock = p.controla_stock && p.stock <= 0;
              return (
                <div key={p.id} className={`producto ${c ? "en-carrito" : ""} ${sinStock ? "sin-stock" : ""}`}>
                  <button className="producto-toque" disabled={sinStock} onClick={() => sumar(p, 1)}>
                    <b>{p.nombre}</b>
                    <span>{pesos(p.precio)}</span>
                    <small>{p.controla_stock ? (sinStock ? "Sin stock" : `Quedan ${p.stock}`) : "Sin control de stock"}</small>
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

      {lineas.length ? <div style={{ height: 90 }} /> : null}
      {lineas.length && !abierto ? (
        <button className="ticket ticket-cerrado" onClick={() => setAbierto(true)}>
          <span>{lineas.reduce((a, l) => a + l.cantidad, 0)} productos · <b>{pesos(aCobrar)}</b>{cupon ? " (con cupón)" : ""}</span>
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
                {esSocio ? (
                  <button className="link" style={{ fontSize: 12 }} onClick={async () => {
                    const v = await pedirMonto({ titulo: `Precio de ${l.p.nombre}`, texto: `Precio de lista ${pesos(l.p.precio)} por unidad.`, etiqueta: "Precio por unidad", valor: l.precio, si: "Usar este precio", no: "No cambiar el precio" });
                    if (v !== null) setPrecios((x) => ({ ...x, [l.p.id]: v }));
                  }}>{l.precio !== l.p.precio ? "precio especial" : "cambiar precio"}</button>
                ) : null}
                <b>{pesos(l.subtotal)}</b>
              </span>
            </div>
          ))}
          {cupon ? (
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
            <button aria-pressed={metodo === "efectivo"} onClick={() => setMetodo("efectivo")}>Efectivo</button>
            <button aria-pressed={metodo === "transferencia"} onClick={() => setMetodo("transferencia")}>Transferencia</button>
          </div>
          <input className="input-simple" placeholder="Nota (opcional), ej. cancha 19:30" value={nota} onChange={(e) => setNota(e.target.value)} />
          {error ? <p className="error" style={{ margin: "8px 0 0" }}>{error}</p> : null}
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button className="btn btn-chico btn-secundario" onClick={() => { setCarrito({}); setPrecios({}); setCupon(null); }}>Vaciar</button>
            <button className="btn" style={{ flex: 1 }} disabled={enviando} onClick={cobrar}>
              {enviando ? "Guardando…" : `Cobrar ${pesos(aCobrar)}`}
            </button>
          </div>
        </div>
      ) : error ? <p className="error">{error}</p> : null}
    </>
  );
}

/* ------------------------------ HISTORIAL ------------------------------ */

function Historial({ onCambio }: { onCambio: () => void }) {
  const { esSocio } = useSocio();
  const [fecha, setFecha] = useState("");
  const [ventas, setVentas] = useState<Venta[] | null>(null);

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
              <span>{horaDeInstante(v.creado_at)} · {v.vendido_por.split("@")[0]} · {v.metodo === "efectivo" ? "Efectivo" : "Transferencia"}</span>
              <b style={{ textDecoration: v.anulada_at ? "line-through" : undefined }}>{pesos(v.total)}</b>
            </div>
            <div className="mini">{v.items?.map((i) => `${i.cantidad} × ${i.nombre}`).join(", ")}{v.nota ? ` · ${v.nota}` : ""}</div>
            {v.cupon ? <div className="mini"><span className="insignia ok">Cupón {v.cupon}</span>descuento {pesos(v.descuento)}</div> : null}
            {v.por_confirmar && !v.anulada_at ? (
              <div className="mini" style={{ marginTop: 4 }}>
                <span className="insignia pendiente">Transferencia por confirmar</span>
                <a href="/admin/caja" style={{ color: "var(--alerta)" }}>Confirmar en Caja y gastos</a>
              </div>
            ) : null}
            {v.anulada_at ? (
              <div className="mini" style={{ color: "var(--peligro)", marginTop: 4 }}>Anulada por {v.anulada_por?.split("@")[0]}</div>
            ) : esSocio ? (
              <button className="link" style={{ color: "var(--peligro)", fontSize: 13, marginTop: 6 }} onClick={() => anular(v)}>Anular venta</button>
            ) : null}
          </div>
        ))}
      </div>
    </>
  );
}

/* ------------------------------ PRODUCTOS ------------------------------ */

const vacio = { id: "", nombre: "", categoria: "bebidas", precio: "", costo: "", controla_stock: true, stock_minimo: "0", activo: true, stock_inicial: "" };

function Productos({ productos, onCambio }: { productos: Producto[]; onCambio: () => void }) {
  const [form, setForm] = useState<typeof vacio | null>(null);
  const [stockDe, setStockDe] = useState<Producto | null>(null);
  const [error, setError] = useState("");
  const refForm = useRef<HTMLFormElement>(null);
  const abierto = form ? form.id || "nuevo" : "";
  useEffect(() => {
    if (abierto) refForm.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [abierto]);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setError("");
    try {
      await rpc("admin_guardar_producto", { p: { ...form, precio: Number(form.precio) || 0, costo: form.costo === "" ? "" : Number(form.costo) } });
      setForm(null); onCambio();
    } catch (err) { setError((err as Error).message); }
  }

  // Se abre en el lugar del producto que se edita (o arriba si es nuevo) y se desplaza hasta él.
  const formulario = form ? (
        <form ref={refForm} className="caja" onSubmit={guardar} style={{ marginBottom: 16, borderColor: "var(--lima)", scrollMarginTop: 130 }}>
          <h2 style={{ fontSize: 20, marginBottom: 12 }}>{form.id ? "Editar producto" : "Nuevo producto"}</h2>
          <div className="campo"><label htmlFor="p-n">Nombre</label><input id="p-n" required value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} placeholder="Ej. Gatorade 500ml" /></div>
          <div className="rejilla-2">
            <div className="campo">
              <label htmlFor="p-c">Categoría</label>
              <select id="p-c" value={form.categoria} onChange={(e) => setForm({ ...form, categoria: e.target.value, controla_stock: e.target.value !== "alquiler" })}>
                {Object.entries(CATEGORIAS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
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
      {!form ? <button className="btn btn-chico" style={{ marginBottom: 14 }} onClick={() => setForm({ ...vacio })}>+ Nuevo producto</button> : null}

      {form && !form.id ? formulario : null}

      {!productos.length && !form ? <div className="vacio">Todavía no hay productos.</div> : null}
      <div style={{ display: "grid", gap: 8 }}>
        {productos.map((p) => {
          const bajo = p.controla_stock && p.stock <= p.stock_minimo;
          if (form?.id === p.id) return <div key={p.id}>{formulario}</div>;
          return (
            <div key={p.id} className="caja" style={{ opacity: p.activo ? 1 : 0.5 }}>
              <div className="fila">
                <span><b style={{ color: "var(--blanco)" }}>{p.nombre}</b>{p.activo ? "" : " (inactivo)"}<span className="mini" style={{ display: "block" }}>{CATEGORIAS[p.categoria]}</span></span>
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
                  {p.controla_stock ? <button className="btn btn-chico btn-azul" onClick={() => setStockDe(p)}>Stock</button> : null}
                  <button className="btn btn-chico btn-secundario" onClick={() => { setError(""); setForm({
                    id: p.id, nombre: p.nombre, categoria: p.categoria, precio: String(p.precio), costo: p.costo == null ? "" : String(p.costo), controla_stock: p.controla_stock,
                    stock_minimo: String(p.stock_minimo), activo: p.activo, stock_inicial: "",
                  }); }}>Editar</button>
                </span>
              </div>
            </div>
          );
        })}
      </div>
      {stockDe ? <HojaStock p={stockDe} onCerrar={() => setStockDe(null)} onListo={() => { setStockDe(null); onCambio(); }} /> : null}
    </>
  );
}

function HojaStock({ p, onCerrar, onListo }: { p: Producto; onCerrar: () => void; onListo: () => void }) {
  const [motivo, setMotivo] = useState<"ingreso" | "ajuste">("ingreso");
  const [cantidad, setCantidad] = useState("");
  const [nota, setNota] = useState("");
  const [error, setError] = useState("");
  const [movs, setMovs] = useState<Movimiento[] | null>(null);
  useEffect(() => { rpc<Movimiento[]>("admin_movimientos", { p_producto: p.id }).then(setMovs); }, [p.id]);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    try {
      await rpc("admin_mover_stock", { p_producto: p.id, p_cantidad: Number(cantidad), p_motivo: motivo, p_nota: nota });
      onListo();
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <form className="hoja" onClick={(e) => e.stopPropagation()} onSubmit={guardar}>
        <div className="hoja-cabeza">
          <div>
            <h2 style={{ fontSize: 22 }}>{p.nombre}</h2>
            <div className="ayuda">Stock actual: {p.stock}</div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <div className="segmentado" role="group" style={{ marginBottom: 12 }}>
          <button type="button" aria-pressed={motivo === "ingreso"} onClick={() => setMotivo("ingreso")}>Entró mercadería</button>
          <button type="button" aria-pressed={motivo === "ajuste"} onClick={() => setMotivo("ajuste")}>Ajuste</button>
        </div>
        <div className="campo">
          <label htmlFor="hs-c">{motivo === "ingreso" ? "¿Cuántas unidades entraron?" : "Cantidad (negativo para descontar, ej. -2)"}</label>
          <input id="hs-c" inputMode={motivo === "ingreso" ? "numeric" : "text"} required value={cantidad} onChange={(e) => setCantidad(e.target.value)} autoFocus />
        </div>
        <div className="campo"><label htmlFor="hs-n">Nota (opcional)</label><input id="hs-n" value={nota} onChange={(e) => setNota(e.target.value)} placeholder={motivo === "ingreso" ? "Ej. compra en el mayorista" : "Ej. 2 latas rotas"} /></div>
        {error ? <p className="error">{error}</p> : null}
        <button className="btn btn-bloque">Guardar</button>

        <h3 style={{ fontSize: 16, margin: "18px 0 6px" }}>Últimos movimientos</h3>
        {movs === null ? <div className="esqueleto" style={{ height: 60 }} /> : null}
        {movs?.map((m) => (
          <div key={m.id} className="pago">
            <span>{MOTIVOS[m.motivo] ?? m.motivo}<span className="mini" style={{ display: "block" }}>{m.quien.split("@")[0]} · {new Date(m.creado_at).toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit" })} {horaDeInstante(m.creado_at)}{m.nota ? ` · ${m.nota}` : ""}</span></span>
            <b style={{ color: m.cantidad > 0 ? "var(--lima)" : "var(--peligro)" }}>{m.cantidad > 0 ? "+" : ""}{m.cantidad}</b>
          </div>
        ))}
      </form>
    </div>
  );
}
