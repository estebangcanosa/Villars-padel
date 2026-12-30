"use client";

// Elegir productos: buscador, rubros, lista de un renglón por producto con − y +, y escáner. Lo usan Ventas → Vender y "+ Consumo" de un turno.

import { useMemo, useRef, useState } from "react";
import { avisar } from "@/components/Dialogos";
import Escaner, { prepararSonido, senalLectura } from "@/components/admin/Escaner";
import { useSocio } from "@/components/admin/Panel";
import { pesos } from "@/lib/formato";
import { buscarPorCodigo, limpiarCodigo, pareceCodigo } from "@/lib/lector";
import { filtrarProductos, ordenarRubros, posicionRubro, rubroDe, rutaRubro, type Filtro, type ProductoVenta, type Rubro } from "@/lib/productos";

type Producto = ProductoVenta;
export type FiltroProductos = Required<Filtro> & { texto: string };
export const SIN_FILTRO: FiltroProductos = { texto: "", rubro: null, subrubro: null };

const SIN_MOTIVO = () => "";

// Sólo se avisa el stock cuando está en el mínimo o por debajo.
const quedanPocos = (p: Producto) => p.controla_stock && p.stock > 0 && p.stock <= p.stock_minimo;

// Nombre en una línea, o dos si no entra. El tamaño ("500 ml") y "quedan N" se ven siempre: si el nombre es
// muy largo se corta antes, y ellos quedan al final del segundo renglón.
function NombreProducto({ p }: { p: Producto }) {
  const [, base, tamano] = p.nombre.match(/^(.*\S)\s+(\d[\d.,]*\s\S+)$/) ?? [null, p.nombre, ""];
  const quedan = quedanPocos(p) ? `quedan ${p.stock}` : "";
  const junto = (t: string) => t.replace(/ /g, "\u00a0");
  if ((p.nombre + quedan).length <= 36) {
    return <span className="producto-nombre">{base}{tamano ? ` ${junto(tamano)}` : ""}{quedan ? <small> · {junto(quedan)}</small> : null}</span>;
  }
  return (
    <span className="producto-nombre largo" title={p.nombre}>
      {tamano || quedan ? <span className="producto-tamano">{junto(tamano)}{quedan ? <small>{tamano ? "\u00a0· " : ""}{junto(quedan)}</small> : null}</span> : null}
      <span className="producto-base">{base}</span>
    </span>
  );
}

// Cantidades elegidas por producto. motivo = por qué no se puede sumar un producto ("" = se puede).
export function useCarrito(motivo: (p: Producto) => string = SIN_MOTIVO) {
  const [carrito, setCarrito] = useState<Record<string, number>>({});
  const [error, setError] = useState("");
  const sumar = (p: Producto, n: number) => {
    setError("");
    if (n > 0 && motivo(p)) { setError(motivo(p)); avisar(motivo(p), "error"); return; }
    setCarrito((c) => {
      const nueva = Math.max(0, (c[p.id] ?? 0) + n);
      if (p.controla_stock && nueva > p.stock) { setError(`No hay más stock de ${p.nombre} (quedan ${p.stock}).`); return c; }
      return { ...c, [p.id]: nueva };
    });
  };
  return { carrito, setCarrito, error, setError, sumar };
}

// Buscador en tiempo real + chips de rubros (y, al elegir uno, sus subrubros). Sólo muestra rubros activos con productos.
export function Buscador({ productos, rubros, filtro, onFiltro, onEnter, ayuda, refInput, extra }: {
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
    <div>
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

export function SelectorProductos({ productos, rubros, carrito, sumar, onError, motivo = SIN_MOTIVO, costo, lugar, resumen, extra }: {
  productos: Producto[]; rubros: Rubro[]; carrito: Record<string, number>; sumar: (p: Producto, n: number) => void;
  onError: (texto: string) => void;
  motivo?: (p: Producto) => string;            // por qué no se puede sumar ("" = se puede)
  costo?: (p: Producto) => number | null;      // consumo de socio: se muestra el costo en vez del precio
  lugar: string;                               // "en la venta", "en la cuenta"
  resumen: string;                             // lo elegido, arriba del escáner
  extra?: React.ReactNode;                     // botón al lado de la cámara (ej. "⋯")
}) {
  const { esSocio } = useSocio();
  const [filtro, setFiltro] = useState<FiltroProductos>(SIN_FILTRO);
  const [agregado, setAgregado] = useState("");
  const refBuscar = useRef<HTMLInputElement>(null);

  const activos = useMemo(() => productos.filter((p) => p.activo), [productos]);
  const visibles = useMemo(() => filtrarProductos(activos, rubros, filtro), [activos, rubros, filtro]);
  // Agrupados por rubro › subrubro, en el orden de la pestaña Rubros. Lo que no tiene stock, al final de su rubro.
  const grupos = useMemo(() => {
    const porId = new Map(rubros.map((r) => [r.id, r]));
    const g = new Map<string, Producto[]>();
    visibles.forEach((p) => { const k = p.rubro_id ?? ""; g.set(k, [...(g.get(k) ?? []), p]); });
    const agotado = (p: Producto) => Number(p.controla_stock && p.stock <= 0);
    // Con un rubro elegido no se repite su nombre: queda sólo el del subrubro (y nada si hay uno solo).
    const titulo = (k: string) => {
      const { rubro, subrubro } = rubroDe(k, porId);
      if (filtro.rubro && (filtro.subrubro || g.size === 1)) return "";
      return filtro.rubro && rubro ? subrubro?.nombre ?? "" : rutaRubro(k, porId) || "Sin rubro";
    };
    return [...g.entries()]
      .map(([k, lista]) => ({ clave: k, titulo: titulo(k), pos: posicionRubro(k, porId),
                             lista: lista.sort((a, b) => agotado(a) - agotado(b) || a.nombre.localeCompare(b.nombre, "es")) }))
      .sort((a, b) => a.pos[0] - b.pos[0] || a.pos[1] - b.pos[1] || a.titulo.localeCompare(b.titulo, "es"));
  }, [visibles, rubros, filtro.rubro, filtro.subrubro]);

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
    if (motivo(p)) return { ok: false, texto: motivo(p) };
    const ya = refCarrito.current[p.id] ?? 0;
    if (p.controla_stock && ya + 1 > p.stock) return { ok: false, texto: `No hay más stock de ${p.nombre} (quedan ${p.stock}).` };
    refCarrito.current = { ...refCarrito.current, [p.id]: ya + 1 };
    sumar(p, 1);
    return { ok: true, texto: `+1 ${p.nombre} (${ya + 1} ${lugar})` };
  }
  function leerConCamara(codigo: string) {
    const r = sumarCodigo(codigo);
    senalLectura(r.ok);
    setLeidos((x) => [r, ...x].slice(0, 6));
    if (!r.ok) onError(""); // ya se ve en la hoja de la cámara
  }

  // Enter en el buscador: si quedó un solo producto, se suma (y se limpia el texto para seguir, ej. con el lector).
  function sumarConEnter() {
    const texto = limpiarCodigo(filtro.texto);
    // Un código de barras (de la lectora o escrito): exacto, o avisa si no existe.
    if (buscarPorCodigo(productos, texto) || (pareceCodigo(texto) && visibles.length !== 1)) {
      const r = sumarCodigo(texto);
      senalLectura(r.ok);
      if (r.ok) { setAgregado(r.texto); setFiltro((f) => ({ ...f, texto: "" })); }
      else { setAgregado(""); onError(r.texto); avisar(r.texto, "error"); setFiltro((f) => ({ ...f, texto: "" })); }
      return;
    }
    if (visibles.length !== 1 || !filtro.texto.trim()) return;
    const p = visibles[0];
    if (motivo(p)) { onError(motivo(p)); avisar(motivo(p), "error"); return; }
    if (p.controla_stock && (carrito[p.id] ?? 0) + 1 > p.stock) { onError(`No hay más stock de ${p.nombre} (quedan ${p.stock}).`); return; }
    sumar(p, 1);
    setAgregado(`+1 ${p.nombre} (${(carrito[p.id] ?? 0) + 1} ${lugar})`);
    setFiltro((f) => ({ ...f, texto: "" }));
  }

  return (
    <>
      <Buscador productos={activos} rubros={rubros} filtro={filtro} refInput={refBuscar}
        onFiltro={(f) => { setFiltro(f); setAgregado(""); }} onEnter={sumarConEnter}
        extra={<>
          <button type="button" className="btn btn-chico btn-secundario" style={{ height: 46, flex: "none" }} aria-label="Escanear con la cámara"
            onClick={() => { prepararSonido(); setLeidos([]); setEscaneando(true); }}>📷</button>
          {extra}
        </>}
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
        <section key={clave} className="lista-productos">
          {titulo ? <h2>{titulo}</h2> : null}
          {lista.map((p) => {
            const c = carrito[p.id] ?? 0;
            const sinStock = p.controla_stock && p.stock <= 0;
            const porQueNo = motivo(p);
            const valorCosto = costo ? costo(p) : null;
            return (
              <div key={p.id} className={`producto ${c ? "en-carrito" : ""} ${sinStock || porQueNo ? "no-va" : ""}`}>
                <button type="button" className="producto-toque" disabled={sinStock} onClick={() => sumar(p, 1)} title={porQueNo || undefined}>
                  <NombreProducto p={p} />
                  <span className="producto-precio">
                    {costo ? <>{valorCosto === null ? "Sin costo" : pesos(valorCosto)}<s>{pesos(p.precio)}</s></> : pesos(p.precio)}
                  </span>
                </button>
                {/* Ancho fijo: al aparecer "− 2 +" no se mueve nada. */}
                <div className="producto-cant">
                  {sinStock || (porQueNo && !c) ? (
                    <small>{sinStock ? "Sin stock" : valorCosto === null ? "Falta cargar el costo" : "No entra en el cupón"}</small>
                  ) : (
                    <>
                      {c ? <button key="menos" type="button" onClick={() => sumar(p, -1)} aria-label={`Quitar ${p.nombre}`}>−</button> : null}
                      {c ? <b key="cantidad">{c}</b> : null}
                      <button key="mas" type="button" onClick={() => sumar(p, 1)} aria-label={`Agregar ${p.nombre}`}>+</button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      ))}

      {escaneando ? (
        <div className="fondo-modal" onClick={() => setEscaneando(false)}>
          <div className="hoja" role="dialog" aria-modal="true" aria-labelledby="esc-titulo" onClick={(e) => e.stopPropagation()}>
            <div className="hoja-cabeza">
              <div>
                <h2 id="esc-titulo" style={{ fontSize: 22 }}>Sumar escaneando</h2>
                <div className="ayuda">{resumen}</div>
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
    </>
  );
}
