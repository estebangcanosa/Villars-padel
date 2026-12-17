"use client";

import { useRef, useState } from "react";
import { rpc } from "@/lib/admin";
import { pesos } from "@/lib/formato";
import { avisar } from "@/components/Dialogos";
import Escaner, { senalLectura } from "@/components/admin/Escaner";
import OpcionesRubro from "@/components/admin/OpcionesRubro";
import { armarNombre, rutaRubro, UNIDADES, type ProductoVenta, type Rubro } from "@/lib/productos";
import {
  avisoMargen, buscarPorCodigo, costoUnitarioPack, margen, resumenCarga, type LineaCarga,
} from "@/lib/lector";

// Ventas → Productos → 📷 Escanear (sólo socios). Carga continua para recibir un pedido entero:
// escanear → si el código no existe, alta del producto; si existe, ingreso de mercadería con su costo →
// vuelve a la cámara para el siguiente. Al terminar, resumen: artículos, unidades y total gastado.

type Paso =
  | { tipo: "escanear" }
  | { tipo: "alta"; codigo: string }
  | { tipo: "ingreso"; id: string }
  | { tipo: "margen"; id: string; costoAnterior: number; costo: number; precio: number }
  | { tipo: "resumen" };

const soloNumeros = (v: string) => v.replace(/\D/g, "");

function Contador({ valor, onCambio, etiqueta, id }: { valor: string; onCambio: (v: string) => void; etiqueta: string; id: string }) {
  const n = Number(valor) || 0;
  return (
    <div className="cantidad-pm">
      <button type="button" aria-label={`Restar 1 a ${etiqueta.toLowerCase()}`} onClick={() => onCambio(String(Math.max(1, n - 1)))}>−</button>
      <input id={id} inputMode="numeric" value={valor} aria-label={etiqueta} onChange={(e) => onCambio(soloNumeros(e.target.value))}
        onFocus={(e) => e.target.select()} />
      <button type="button" aria-label={`Sumar 1 a ${etiqueta.toLowerCase()}`} onClick={() => onCambio(String(n + 1))}>+</button>
    </div>
  );
}

export default function CargaPorCodigo({ productos, rubros, onCambio, onCerrar }: {
  productos: ProductoVenta[]; rubros: Rubro[]; onCambio: () => Promise<unknown>; onCerrar: () => void;
}) {
  const [paso, setPaso] = useState<Paso>({ tipo: "escanear" });
  const [lineas, setLineas] = useState<LineaCarga[]>([]);
  const r = resumenCarga(lineas);
  // Al volver a la cámara, el artículo recién cargado suele seguir enfocado: ese código se ignora unos segundos.
  const refUltimo = useRef({ codigo: "", desde: 0 });

  function leer(codigo: string) {
    if (codigo === refUltimo.current.codigo && Date.now() - refUltimo.current.desde < 2500) return;
    const p = buscarPorCodigo(productos, codigo);
    // Mientras se completa el paso no se lee; el error se repite recién si el código deja de verse un rato.
    refUltimo.current = { codigo, desde: p && !p.controla_stock ? Date.now() : Infinity };
    if (p && !p.controla_stock) {
      senalLectura(false);
      avisar(`${p.nombre} no controla stock: activalo en Editar para cargarle mercadería.`, "error");
      return;
    }
    senalLectura(true);
    setPaso(p ? { tipo: "ingreso", id: p.id } : { tipo: "alta", codigo });
  }
  const siguiente = () => {
    refUltimo.current = { ...refUltimo.current, desde: Date.now() };
    setPaso({ tipo: "escanear" });
  };
  const terminar = () => (lineas.length ? setPaso({ tipo: "resumen" }) : onCerrar());

  const producto = paso.tipo === "ingreso" || paso.tipo === "margen" ? productos.find((p) => p.id === paso.id) : undefined;

  return (
    <div className="fondo-modal">
      <div className="hoja hoja-grande" role="dialog" aria-modal="true" aria-labelledby="carga-titulo">
        <div className="hoja-cabeza">
          <div>
            <h2 id="carga-titulo" style={{ fontSize: 22 }}>
              {paso.tipo === "alta" ? "Producto nuevo" : paso.tipo === "ingreso" ? "Entró mercadería"
                : paso.tipo === "margen" ? "Subió el costo" : paso.tipo === "resumen" ? "Resumen de la carga" : "Escanear mercadería"}
            </h2>
            {lineas.length && paso.tipo !== "resumen" ? (
              <div className="ayuda">{r.articulos} {r.articulos === 1 ? "artículo" : "artículos"} · {r.unidades} unidades · {pesos(r.total)}</div>
            ) : null}
          </div>
          <button type="button" className="cerrar" onClick={terminar} aria-label="Terminar">×</button>
        </div>

        {paso.tipo === "escanear" ? (
          <>
            <Escaner onCodigo={leer} />
            <p className="ayuda">Si el código no está cargado, se da de alta el producto. Si ya existe, se suma la mercadería que entró.</p>
            <button className="btn btn-bloque btn-secundario" style={{ marginTop: 8 }} onClick={terminar}>
              {lineas.length ? "Terminar y ver el resumen" : "Cerrar"}
            </button>
          </>
        ) : null}

        {paso.tipo === "alta" ? (
          <Alta codigo={paso.codigo} rubros={rubros} onCancelar={siguiente} onListo={async (l) => {
            setLineas((x) => [...x, l]);
            await onCambio();
            avisar(`Alta: ${l.nombre}${l.cantidad ? ` · ${l.cantidad} u.` : ""}`);
            siguiente();
          }} />
        ) : null}

        {paso.tipo === "ingreso" && producto ? (
          <Ingreso p={producto} rubros={rubros} onCancelar={siguiente} onListo={async (l, res) => {
            setLineas((x) => [...x, l]);
            await onCambio();
            if (res.costo_anterior !== null && res.costo !== null && avisoMargen(res.precio, res.costo_anterior, res.costo)) {
              setPaso({ tipo: "margen", id: producto.id, costoAnterior: res.costo_anterior, costo: res.costo, precio: res.precio });
            } else {
              avisar(`+${l.cantidad} ${l.nombre} · stock ${res.stock}`);
              siguiente();
            }
          }} />
        ) : null}

        {paso.tipo === "margen" && producto ? (
          <Margen nombre={producto.nombre} id={producto.id} precio={paso.precio} costoAnterior={paso.costoAnterior} costo={paso.costo}
            onListo={async (cambio) => { if (cambio) await onCambio(); siguiente(); }} />
        ) : null}

        {paso.tipo === "resumen" ? (
          <>
            <div className="resumen-carga">
              <div className="num"><small>Artículos</small><b>{r.articulos}</b></div>
              <div className="num"><small>Unidades</small><b>{r.unidades}</b></div>
              <div className="num"><small>Total gastado</small><b>{pesos(r.total)}</b></div>
            </div>
            {r.nuevos ? <p className="ayuda" style={{ marginTop: 0 }}>{r.nuevos} {r.nuevos === 1 ? "producto nuevo" : "productos nuevos"}.</p> : null}
            {r.sinCosto ? <p className="ayuda" style={{ marginTop: 0 }}>{r.sinCosto} unidades sin costo cargado (no suman al total).</p> : null}
            <div style={{ display: "grid", gap: 6, marginBottom: 14 }}>
              {lineas.map((l, i) => (
                <div key={i} className="fila">
                  <span>{l.cantidad} × {l.nombre}{l.nuevo ? <span className="insignia ok" style={{ marginLeft: 6 }}>nuevo</span> : null}
                    <span className="mini" style={{ display: "block" }}>{l.costo_unit !== null ? `${pesos(l.costo_unit)} c/u` : "sin costo"}</span></span>
                  <b>{l.costo_unit !== null ? pesos(l.costo_unit * l.cantidad) : "—"}</b>
                </div>
              ))}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn btn-secundario" onClick={siguiente}>Seguir escaneando</button>
              <button className="btn" style={{ flex: 1 }} onClick={onCerrar}>Listo</button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

/* ---------- el código existe: ingreso de mercadería ---------- */

type ResultadoIngreso = { stock: number; costo_anterior: number | null; costo: number | null; precio: number };

function Ingreso({ p, rubros, onCancelar, onListo }: {
  p: ProductoVenta; rubros: Rubro[]; onCancelar: () => void; onListo: (l: LineaCarga, r: ResultadoIngreso) => void;
}) {
  const ultimo = p.costo ?? null;
  const [pack, setPack] = useState(false);
  const [cantidad, setCantidad] = useState("1");
  const [costo, setCosto] = useState(ultimo === null ? "" : String(ultimo));
  const [packs, setPacks] = useState("1");
  const [porPack, setPorPack] = useState("");
  const [costoPack, setCostoPack] = useState("");
  const [error, setError] = useState("");
  const [guardando, setGuardando] = useState(false);

  const unidades = pack ? (Number(packs) || 0) * (Number(porPack) || 0) : Number(cantidad) || 0;
  const costoUnit = pack ? (costoPack === "" ? null : costoUnitarioPack(Number(costoPack), Number(porPack))) : costo === "" ? null : Number(costo);
  const aviso = costoUnit !== null ? avisoMargen(p.precio, ultimo, costoUnit) : null;
  const porId = new Map(rubros.map((x) => [x.id, x]));

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (unidades <= 0) { setError(pack ? "Poné cuántos packs y cuántas unidades trae cada uno." : "Poné cuántas unidades entraron."); return; }
    setGuardando(true);
    try {
      const res = await rpc<ResultadoIngreso>("admin_ingresar_mercaderia", {
        p_producto: p.id, p_cantidad: unidades, p_costo_unit: costoUnit,
        p_nota: pack ? `${packs} pack${Number(packs) === 1 ? "" : "s"} × ${porPack} u.${costoPack ? ` a ${pesos(Number(costoPack))} el pack` : ""}` : "",
      });
      onListo({ producto_id: p.id, nombre: p.nombre, cantidad: unidades, costo_unit: costoUnit, nuevo: false }, res);
    } catch (err) { setError((err as Error).message); setGuardando(false); }
  }

  return (
    <form onSubmit={guardar}>
      <div className="caja" style={{ marginBottom: 12 }}>
        <b style={{ color: "var(--blanco)", fontSize: 17 }}>{p.nombre}</b>{p.activo ? "" : " (inactivo)"}
        <div className="mini">{rutaRubro(p.rubro_id, porId) || "Sin rubro"} · código {p.codigo_barras}</div>
        <div className="fila" style={{ marginTop: 6 }}>
          <span>Stock <b>{p.stock}</b></span>
          <span>Último costo <b>{ultimo === null ? "—" : pesos(ultimo)}</b></span>
          <span>Venta <b>{pesos(p.precio)}</b>{margen(p.precio, ultimo) !== null ? <span className="mini"> ({margen(p.precio, ultimo)} %)</span> : null}</span>
        </div>
      </div>

      <div className="segmentado" role="group" aria-label="Cómo viene" style={{ marginBottom: 12 }}>
        <button type="button" aria-pressed={!pack} onClick={() => setPack(false)}>Por unidad</button>
        <button type="button" aria-pressed={pack} onClick={() => {
          setPack(true);
          if (!costoPack && ultimo !== null && porPack) setCostoPack(String(ultimo * Number(porPack)));
        }}>Viene en pack</button>
      </div>

      {!pack ? (
        <div className="rejilla-2">
          <div className="campo"><label htmlFor="in-c">Cantidad que entró</label><Contador id="in-c" etiqueta="Cantidad" valor={cantidad} onCambio={setCantidad} /></div>
          <div className="campo"><label htmlFor="in-co">Costo unitario</label>
            <input id="in-co" inputMode="numeric" value={costo} onChange={(e) => setCosto(soloNumeros(e.target.value))} placeholder="Opcional" />
            <span className="ayuda">{ultimo !== null ? `Último: ${pesos(ultimo)}` : "Sin costo anterior"}</span>
          </div>
        </div>
      ) : (
        <>
          <div className="rejilla-2">
            <div className="campo"><label htmlFor="in-p">Packs</label><Contador id="in-p" etiqueta="Packs" valor={packs} onCambio={setPacks} /></div>
            <div className="campo"><label htmlFor="in-u">Unidades por pack</label>
              <input id="in-u" inputMode="numeric" value={porPack} placeholder="Ej. 6" onChange={(e) => {
                const v = soloNumeros(e.target.value);
                setPorPack(v);
                if (!costoPack && ultimo !== null && Number(v) > 0) setCostoPack(String(ultimo * Number(v)));
              }} />
            </div>
          </div>
          <div className="campo"><label htmlFor="in-cp">Costo del pack</label>
            <input id="in-cp" inputMode="numeric" value={costoPack} onChange={(e) => setCostoPack(soloNumeros(e.target.value))} placeholder="Opcional" />
            <span className="ayuda">
              {unidades > 0 ? <>Entran <b>{unidades} unidades</b>{costoUnit !== null ? <> a <b>{pesos(costoUnit)}</b> c/u</> : null}.</> : "Poné cuántas unidades trae cada pack."}
              {ultimo !== null ? ` Último costo: ${pesos(ultimo)} c/u.` : ""}
            </span>
          </div>
        </>
      )}

      {aviso ? (
        <div className="aviso" style={{ margin: "0 0 12px" }}>
          El costo sube de {pesos(ultimo!)} a {pesos(costoUnit!)}: el margen baja de {aviso.antes} % a {aviso.ahora} %. Después de guardar podés actualizar el precio de venta.
        </div>
      ) : null}
      {costoUnit !== null && unidades > 0 ? <p className="ayuda" style={{ marginTop: 0 }}>Total de esta compra: <b>{pesos(costoUnit * unidades)}</b></p> : null}
      {error ? <p className="error">{error}</p> : null}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" className="btn btn-secundario" onClick={onCancelar}>Cancelar</button>
        <button className="btn" style={{ flex: 1 }} disabled={guardando}>{guardando ? "Guardando…" : `Sumar ${unidades || ""} al stock`}</button>
      </div>
    </form>
  );
}

/* ---------- subió el costo: ofrecer actualizar el precio (nunca solo) ---------- */

function Margen({ nombre, id, precio, costoAnterior, costo, onListo }: {
  nombre: string; id: string; precio: number; costoAnterior: number; costo: number; onListo: (cambio: boolean) => void;
}) {
  const a = avisoMargen(precio, costoAnterior, costo)!;
  const [nuevo, setNuevo] = useState(a.sugerido ? String(a.sugerido) : String(precio));
  const [error, setError] = useState("");
  const [guardando, setGuardando] = useState(false);

  async function actualizar() {
    setError(""); setGuardando(true);
    try {
      await rpc("admin_precio_producto", { p_producto: id, p_precio: Number(nuevo) });
      avisar(`Precio de ${nombre}: ${pesos(Number(nuevo))}`);
      onListo(true);
    } catch (e) { setError((e as Error).message); setGuardando(false); }
  }

  return (
    <>
      <p style={{ marginTop: 0 }}><b style={{ color: "var(--blanco)" }}>{nombre}</b>: el costo pasó de {pesos(costoAnterior)} a <b>{pesos(costo)}</b>.</p>
      <div className="tarjetas-num" style={{ marginBottom: 12 }}>
        <div className="num"><small>Margen antes</small><b>{a.antes} %</b></div>
        <div className="num"><small>Margen ahora</small><b style={{ color: "var(--alerta)" }}>{a.ahora} %</b><small>baja {a.baja} puntos</small></div>
      </div>
      <p className="ayuda" style={{ marginTop: 0 }}>Precio de venta actual: {pesos(precio)}. No se cambia solo.</p>
      <div className="campo">
        <label htmlFor="mg-p">Nuevo precio de venta</label>
        <input id="mg-p" inputMode="numeric" value={nuevo} onChange={(e) => setNuevo(soloNumeros(e.target.value))} />
        <span className="ayuda">
          {a.sugerido ? `Con ${pesos(a.sugerido)} vuelve a tener el margen de antes (${a.antes} %). ` : ""}
          {Number(nuevo) > 0 && Number(nuevo) !== a.sugerido ? `Con ${pesos(Number(nuevo))} el margen queda en ${margen(Number(nuevo), costo)} %.` : ""}
        </span>
      </div>
      {error ? <p className="error">{error}</p> : null}
      <div style={{ display: "grid", gap: 8 }}>
        <button className="btn btn-bloque" disabled={guardando || !nuevo || Number(nuevo) === precio} onClick={actualizar}>
          Actualizar precio de venta{Number(nuevo) > 0 ? ` a ${pesos(Number(nuevo))}` : ""}
        </button>
        <button className="btn btn-bloque btn-secundario" onClick={() => onListo(false)}>Dejar {pesos(precio)} y seguir</button>
      </div>
    </>
  );
}

/* ---------- el código no existe: alta ---------- */

function Alta({ codigo, rubros, onCancelar, onListo }: {
  codigo: string; rubros: Rubro[]; onCancelar: () => void; onListo: (l: LineaCarga) => void;
}) {
  const [f, setF] = useState({ articulo: "", marca: "", tamano: "", unidad: "", nombre: "", nombreManual: false,
                               rubro_id: "", precio: "", costo: "", cantidad: "1", stock_minimo: "0" });
  const [error, setError] = useState("");
  const [guardando, setGuardando] = useState(false);
  const automatico = armarNombre(f.articulo, f.marca, f.tamano, f.unidad);
  const cambiar = (c: Partial<typeof f>) => setF((x) => {
    const n = { ...x, ...c };
    if (!n.nombreManual) n.nombre = armarNombre(n.articulo, n.marca, n.tamano, n.unidad);
    return n;
  });

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setGuardando(true);
    const nombre = f.nombreManual ? f.nombre : automatico;
    try {
      const id = await rpc<string>("admin_guardar_producto", { p: {
        nombre, articulo: f.articulo, marca: f.marca, tamano: f.tamano, unidad: f.unidad, codigo_barras: codigo,
        rubro_id: f.rubro_id, precio: Number(f.precio) || 0, costo: f.costo === "" ? "" : Number(f.costo),
        controla_stock: true, stock_minimo: f.stock_minimo || "0", stock_inicial: f.cantidad || "0",
      } });
      onListo({ producto_id: id, nombre: nombre || automatico, cantidad: Number(f.cantidad) || 0,
                costo_unit: f.costo === "" ? null : Number(f.costo), nuevo: true });
    } catch (err) { setError((err as Error).message); setGuardando(false); }
  }

  return (
    <form onSubmit={guardar}>
      <p className="ayuda" style={{ marginTop: 0 }}>El código <b style={{ color: "var(--blanco)" }}>{codigo}</b> no está cargado. Completá los datos para darlo de alta.</p>
      <div className="rejilla-2">
        <div className="campo"><label htmlFor="al-a">Artículo</label><input id="al-a" value={f.articulo} onChange={(e) => cambiar({ articulo: e.target.value })} placeholder="Ej. Agua sin gas" /></div>
        <div className="campo"><label htmlFor="al-m">Marca</label><input id="al-m" value={f.marca} onChange={(e) => cambiar({ marca: e.target.value })} placeholder="Ej. Villavicencio" /></div>
      </div>
      <div className="rejilla-2">
        <div className="campo"><label htmlFor="al-t">Tamaño</label><input id="al-t" inputMode="decimal" value={f.tamano} onChange={(e) => cambiar({ tamano: e.target.value.replace(/[^\d.,]/g, "") })} placeholder="Ej. 500" /></div>
        <div className="campo"><label htmlFor="al-u">Unidad</label>
          <select id="al-u" value={f.unidad} onChange={(e) => cambiar({ unidad: e.target.value })}>
            <option value="">—</option>
            {UNIDADES.map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
        </div>
      </div>
      <div className="campo"><label htmlFor="al-n">Nombre</label>
        <input id="al-n" required={!automatico} value={f.nombre} placeholder={automatico || "Ej. Gatorade 500 ml"}
          onChange={(e) => setF({ ...f, nombre: e.target.value, nombreManual: e.target.value !== automatico })} />
        <span className="ayuda">Se arma solo con artículo, marca, tamaño y unidad. Lo podés cambiar.</span>
      </div>
      <div className="campo"><label htmlFor="al-r">Rubro</label>
        <select id="al-r" required value={f.rubro_id} onChange={(e) => setF({ ...f, rubro_id: e.target.value })}>
          <OpcionesRubro rubros={rubros} actual={f.rubro_id} vacio="Elegí el rubro…" />
        </select>
      </div>
      <div className="rejilla-2">
        <div className="campo"><label htmlFor="al-p">Precio de venta</label><input id="al-p" inputMode="numeric" required value={f.precio} onChange={(e) => setF({ ...f, precio: soloNumeros(e.target.value) })} /></div>
        <div className="campo"><label htmlFor="al-c">Costo</label><input id="al-c" inputMode="numeric" value={f.costo} onChange={(e) => setF({ ...f, costo: soloNumeros(e.target.value) })} placeholder="Opcional" />
          {f.costo !== "" && f.precio !== "" ? <span className="ayuda">Margen {margen(Number(f.precio), Number(f.costo))} %</span> : null}
        </div>
      </div>
      <div className="rejilla-2">
        <div className="campo"><label htmlFor="al-q">Cantidad que entra</label><Contador id="al-q" etiqueta="Cantidad que entra" valor={f.cantidad} onCambio={(v) => setF({ ...f, cantidad: v })} /></div>
        <div className="campo"><label htmlFor="al-s">Stock mínimo</label><input id="al-s" inputMode="numeric" value={f.stock_minimo} onChange={(e) => setF({ ...f, stock_minimo: soloNumeros(e.target.value) })} />
          <span className="ayuda">Avisa con esto o menos</span></div>
      </div>
      {error ? <p className="error">{error}</p> : null}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" className="btn btn-secundario" onClick={onCancelar}>Cancelar</button>
        <button className="btn" style={{ flex: 1 }} disabled={guardando}>{guardando ? "Guardando…" : "Dar de alta"}</button>
      </div>
    </form>
  );
}
