"use client";

// Elegir productos: buscador, árbol rubro → subrubro → productos con − y +, y escáner. Lo usan Ventas → Vender y "+ Consumo" de un turno.

import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { avisar } from "@/components/Dialogos";
import Escaner, { prepararSonido, senalLectura } from "@/components/admin/Escaner";
import { useSocio } from "@/components/admin/Panel";
import { pesos } from "@/lib/formato";
import { buscarPorCodigo, limpiarCodigo, pareceCodigo } from "@/lib/lector";
import { alAbrir, armarArbol, filtrarProductos, ordenarRubros, rubroDe, unidadesPorRama, type Filtro, type ProductoVenta, type RamaRubro, type Rubro } from "@/lib/productos";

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

// Ramas abiertas del árbol. Se recuerdan mientras dure la sesión, por pantalla (memoria).
// Al buscar todo se ve abierto y lo que se cierre es sólo para esa búsqueda: al borrar el texto vuelve lo de antes.
function useRamas(arbol: RamaRubro<Producto>[], texto: string, memoria: string) {
  const clave = `vpc-arbol-${memoria}`;
  const [guardadas, setGuardadas] = useState<string[]>(() => {
    try { const g = JSON.parse(sessionStorage.getItem(clave) ?? ""); if (Array.isArray(g)) return g; } catch { /* sin memoria: como al entrar */ }
    return arbol.length === 1 ? alAbrir(arbol[0]) : [];
  });
  const [cerradas, setCerradas] = useState<{ texto: string; ids: string[] }>({ texto: "", ids: [] });
  const ocultas = cerradas.texto === texto ? cerradas.ids : [];
  const todas = arbol.flatMap((r) => [r.id, ...r.subs.map((x) => x.id)]);
  const abierta = (id: string) => (texto ? !ocultas.includes(id) : guardadas.includes(id));

  // ids: la rama tocada y, si corresponde, su único subrubro.
  function cambiar(ids: string[], abrir: boolean) {
    if (texto) { setCerradas({ texto, ids: abrir ? ocultas.filter((x) => !ids.includes(x)) : [...ocultas, ...ids] }); return; }
    const nuevas = abrir ? [...new Set([...guardadas, ...ids])] : guardadas.filter((x) => !ids.includes(x));
    setGuardadas(nuevas);
    try { sessionStorage.setItem(clave, JSON.stringify(nuevas)); } catch { /* no se recuerda, pero anda igual */ }
  }
  return { abierta, cambiar, todas };
}

// Renglón de un rubro o subrubro: tocarlo en cualquier parte lo abre o lo cierra.
function Rama({ nombre, total, elegidas, abierta, sub = false, onAlternar, children }: {
  nombre: string; total: number; elegidas: number; abierta: boolean; sub?: boolean; onAlternar: () => void; children: React.ReactNode;
}) {
  const id = useId();
  const ref = useRef<HTMLButtonElement>(null);
  const alto = useRef<number | null>(null); // dónde estaba el renglón al tocarlo
  // El renglón tocado queda en su lugar, también al cerrar una rama con el título fijo arriba.
  useLayoutEffect(() => {
    if (alto.current === null || !ref.current) return;
    const corrido = ref.current.getBoundingClientRect().top - alto.current;
    alto.current = null;
    if (corrido) (ref.current.closest(".hoja") ?? document.scrollingElement)?.scrollBy({ top: corrido, behavior: "instant" });
  }, [abierta]);
  return (
    <div>
      <button ref={ref} type="button" className={`rama ${sub ? "sub" : ""}`} aria-expanded={abierta} aria-controls={id}
        aria-label={`${nombre}: ${total} ${total === 1 ? "producto" : "productos"}${elegidas ? `, ${elegidas} ${elegidas === 1 ? "elegido" : "elegidos"}` : ""}`}
        onClick={() => { alto.current = ref.current?.getBoundingClientRect().top ?? null; onAlternar(); }}>
        <span className="flecha" aria-hidden="true">›</span>
        <span className="rama-nombre">{nombre}</span>
        <span className="rama-total">{total}</span>
        <span className="rama-elegidas">{elegidas ? <b>{elegidas}</b> : null}</span>
      </button>
      <div id={id} className="rama-hijos" hidden={!abierta}>{abierta ? children : null}</div>
    </div>
  );
}

// Buscador en tiempo real + chips de rubros (y, al elegir uno, sus subrubros). Sólo muestra rubros activos con productos.
// chips = false: sin chips (Vender y "+ Consumo" muestran el árbol).
export function Buscador({ productos, rubros, filtro, onFiltro, onEnter, ayuda, refInput, extra, chips = true }: {
  productos: Producto[]; rubros: Rubro[]; filtro: FiltroProductos; onFiltro: (f: FiltroProductos) => void;
  onEnter?: () => void; ayuda?: React.ReactNode; refInput?: React.RefObject<HTMLInputElement | null>; extra?: React.ReactNode; chips?: boolean;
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
      {chips && padres.length ? (
        <div className="chips chips-rubros" role="group" aria-label="Rubros">
          <button type="button" className={`chip ${!filtro.rubro ? "activo" : ""}`} aria-pressed={!filtro.rubro}
            onClick={() => onFiltro({ ...filtro, rubro: null, subrubro: null })}>Todos</button>
          {padres.map((r) => (
            <button key={r.id} type="button" className={`chip ${filtro.rubro === r.id ? "activo" : ""}`} aria-pressed={filtro.rubro === r.id}
              onClick={() => onFiltro({ ...filtro, rubro: filtro.rubro === r.id ? null : r.id, subrubro: null })}>{r.nombre}</button>
          ))}
        </div>
      ) : null}
      {chips && elegido && subs.length ? (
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

export function SelectorProductos({ productos, rubros, carrito, sumar, onError, motivo = SIN_MOTIVO, costo, lugar, resumen, extra, memoria }: {
  productos: Producto[]; rubros: Rubro[]; carrito: Record<string, number>; sumar: (p: Producto, n: number) => void;
  onError: (texto: string) => void;
  motivo?: (p: Producto) => string;            // por qué no se puede sumar ("" = se puede)
  costo?: (p: Producto) => number | null;      // consumo de socio: se muestra el costo en vez del precio
  lugar: string;                               // "en la venta", "en la cuenta"
  resumen: string;                             // lo elegido, arriba del escáner
  extra?: React.ReactNode;                     // botón al lado de la cámara (ej. "⋯")
  memoria: "vender" | "consumo";               // cada pantalla recuerda sus ramas abiertas
}) {
  const { esSocio } = useSocio();
  const [filtro, setFiltro] = useState<FiltroProductos>(SIN_FILTRO);
  const [agregado, setAgregado] = useState("");
  const refBuscar = useRef<HTMLInputElement>(null);

  const activos = useMemo(() => productos.filter((p) => p.activo), [productos]);
  const visibles = useMemo(() => filtrarProductos(activos, rubros, filtro), [activos, rubros, filtro]);
  const arbolEntero = useMemo(() => armarArbol(activos, rubros), [activos, rubros]);
  const buscando = filtro.texto.trim();
  const arbol = useMemo(() => (buscando ? armarArbol(visibles, rubros) : arbolEntero), [buscando, visibles, rubros, arbolEntero]);
  const { abierta, cambiar, todas } = useRamas(arbol, buscando, memoria);
  const elegidas = useMemo(() => unidadesPorRama(arbolEntero, carrito), [arbolEntero, carrito]);
  const hayAbiertas = todas.some(abierta);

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

  const renglon = (p: Producto) => {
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
  };

  return (
    <>
      <Buscador chips={false} productos={activos} rubros={rubros} filtro={filtro} refInput={refBuscar}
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
      {visibles.length ? (
        <div className="arbol-cabeza">
          <span>{buscando ? `${visibles.length} ${visibles.length === 1 ? "coincidencia" : "coincidencias"}` : "Rubros"}</span>
          <button type="button" className="link" onClick={() => cambiar(todas, !hayAbiertas)}>{hayAbiertas ? "Contraer todo" : "Expandir todo"}</button>
        </div>
      ) : null}
      <div className="arbol">
        {arbol.map((r) => (
          <Rama key={r.id} nombre={r.nombre} total={r.total} elegidas={elegidas[r.id] ?? 0} abierta={abierta(r.id)}
            onAlternar={() => (abierta(r.id) ? cambiar([r.id], false) : cambiar(alAbrir(r), true))}>
            {r.directos.map(renglon)}
            {r.subs.map((x) => (
              <Rama key={x.id} sub nombre={x.nombre} total={x.productos.length} elegidas={elegidas[x.id] ?? 0} abierta={abierta(x.id)}
                onAlternar={() => cambiar([x.id], !abierta(x.id))}>
                {x.productos.map(renglon)}
              </Rama>
            ))}
          </Rama>
        ))}
      </div>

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
