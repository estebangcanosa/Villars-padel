"use client";

// Elegir productos: buscador, árbol rubro → subrubro → productos con − y +, y escáner. Lo usan Ventas → Vender y "+ Consumo" de un turno.

import { useMemo, useRef, useState } from "react";
import { avisar } from "@/components/Dialogos";
import { CabezaArbol, NombreProducto, Rama, useRamas } from "@/components/admin/ArbolProductos";
import Escaner, { prepararSonido, senalLectura } from "@/components/admin/Escaner";
import { useSocio } from "@/components/admin/Panel";
import { pesos } from "@/lib/formato";
import { buscarPorCodigo, limpiarCodigo, pareceCodigo } from "@/lib/lector";
import { alAbrir, armarArbol, filtrarProductos, unidadesPorRama, type ProductoVenta, type Rubro } from "@/lib/productos";

type Producto = ProductoVenta;

const SIN_MOTIVO = () => "";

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

// Buscador en tiempo real.
export function Buscador({ texto, onTexto, onEnter, ayuda, refInput, extra }: {
  texto: string; onTexto: (texto: string) => void;
  onEnter?: () => void; ayuda?: React.ReactNode; refInput?: React.RefObject<HTMLInputElement | null>; extra?: React.ReactNode;
}) {
  const propio = useRef<HTMLInputElement>(null);
  const ref = refInput ?? propio;
  return (
    <div>
      <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
        <div className="buscador" style={{ flex: 1 }}>
          <svg className="buscador-lupa" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
          </svg>
          <input ref={ref} type="search" value={texto} autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="search"
            placeholder="Buscar producto, marca, rubro o código" aria-label="Buscar productos"
            onChange={(e) => onTexto(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); onEnter?.(); }
              if (e.key === "Escape" && texto) { e.preventDefault(); onTexto(""); }
            }} />
          {texto ? (
            <button type="button" className="buscador-limpiar" aria-label="Limpiar búsqueda"
              onClick={() => { onTexto(""); ref.current?.focus(); }}>×</button>
          ) : null}
        </div>
        {extra}
      </div>
      {ayuda}
    </div>
  );
}

// Unidades ya elegidas en una rama, en lima (se ve también con la rama cerrada).
const marcaElegidas = (n = 0) => ({
  nota: n ? `${n} ${n === 1 ? "elegido" : "elegidos"}` : "",
  marca: <span className="rama-elegidas">{n ? <b>{n}</b> : null}</span>,
});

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
  const [texto, setTexto] = useState("");
  const [agregado, setAgregado] = useState("");
  const refBuscar = useRef<HTMLInputElement>(null);

  const activos = useMemo(() => productos.filter((p) => p.activo), [productos]);
  const visibles = useMemo(() => filtrarProductos(activos, rubros, { texto }), [activos, rubros, texto]);
  const arbolEntero = useMemo(() => armarArbol(activos, rubros), [activos, rubros]);
  const buscando = texto.trim();
  const arbol = useMemo(() => (buscando ? armarArbol(visibles, rubros) : arbolEntero), [buscando, visibles, rubros, arbolEntero]);
  const { abierta, cambiar, todas } = useRamas(arbol, buscando, memoria);
  const elegidas = useMemo(() => unidadesPorRama(arbolEntero, carrito), [arbolEntero, carrito]);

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
    const codigo = limpiarCodigo(texto);
    // Un código de barras (de la lectora o escrito): exacto, o avisa si no existe.
    if (buscarPorCodigo(productos, codigo) || (pareceCodigo(codigo) && visibles.length !== 1)) {
      const r = sumarCodigo(codigo);
      senalLectura(r.ok);
      if (r.ok) { setAgregado(r.texto); setTexto(""); }
      else { setAgregado(""); onError(r.texto); avisar(r.texto, "error"); setTexto(""); }
      return;
    }
    if (visibles.length !== 1 || !buscando) return;
    const p = visibles[0];
    if (motivo(p)) { onError(motivo(p)); avisar(motivo(p), "error"); return; }
    if (p.controla_stock && (carrito[p.id] ?? 0) + 1 > p.stock) { onError(`No hay más stock de ${p.nombre} (quedan ${p.stock}).`); return; }
    sumar(p, 1);
    setAgregado(`+1 ${p.nombre} (${(carrito[p.id] ?? 0) + 1} ${lugar})`);
    setTexto("");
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
      <Buscador texto={texto} refInput={refBuscar}
        onTexto={(t) => { setTexto(t); setAgregado(""); }} onEnter={sumarConEnter}
        extra={<>
          <button type="button" className="btn btn-chico btn-secundario" style={{ height: 46, flex: "none" }} aria-label="Escanear con la cámara"
            onClick={() => { prepararSonido(); setLeidos([]); setEscaneando(true); }}>📷</button>
          {extra}
        </>}
        ayuda={buscando && visibles.length === 1
          ? <p className="mini" style={{ margin: "-2px 0 8px" }}>Enter para sumar <b>{visibles[0].nombre}</b></p>
          : agregado ? <p className="ok-msj" style={{ margin: "-2px 0 8px" }}>{agregado}</p> : null} />
      {!visibles.length ? (
        <div className="vacio">
          No hay productos que coincidan.
          <div style={{ marginTop: 8 }}><button className="link" onClick={() => { setTexto(""); refBuscar.current?.focus(); }}>Ver todos</button></div>
        </div>
      ) : null}
      {visibles.length ? <CabezaArbol coincidencias={buscando ? visibles.length : null} hayAbiertas={todas.some(abierta)} onCambiar={(abrir) => cambiar(todas, abrir)} /> : null}
      <div className="arbol">
        {arbol.map((r) => (
          <Rama key={r.id} nombre={r.nombre} total={r.total} {...marcaElegidas(elegidas[r.id])} abierta={abierta(r.id)}
            onAlternar={() => (abierta(r.id) ? cambiar([r.id], false) : cambiar(alAbrir(r), true))}>
            {r.directos.map(renglon)}
            {r.subs.map((x) => (
              <Rama key={x.id} sub nombre={x.nombre} total={x.productos.length} {...marcaElegidas(elegidas[x.id])} abierta={abierta(x.id)}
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
