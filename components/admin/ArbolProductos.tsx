"use client";

// Piezas del árbol rubro → subrubro → productos. Lo usan Vender, "+ Consumo" y Ventas → Productos (Productos y Rubros).

import { useId, useLayoutEffect, useRef, useState } from "react";
import { alAbrir, type ProductoVenta, type RamaRubro } from "@/lib/productos";

// Sólo se avisa el stock cuando está en el mínimo o por debajo.
const quedanPocos = (p: ProductoVenta) => p.controla_stock && p.stock > 0 && p.stock <= p.stock_minimo;

// Nombre en una línea, o dos si no entra. El tamaño ("500 ml") y "quedan N" se ven siempre: si el nombre es
// muy largo se corta antes, y ellos quedan al final del segundo renglón.
// corto: en un solo renglón y sin el stock (Ventas → Productos lo muestra abajo).
export function NombreProducto({ p, corto = false }: { p: ProductoVenta; corto?: boolean }) {
  const [, base, tamano] = p.nombre.match(/^(.*\S)\s+(\d[\d.,]*\s\S+)$/) ?? [null, p.nombre, ""];
  const quedan = !corto && quedanPocos(p) ? `quedan ${p.stock}` : "";
  const junto = (t: string) => t.replace(/ /g, "\u00a0");
  if (corto) {
    return <span className="producto-nombre corto" title={p.nombre}><span className="producto-base">{base}</span>{tamano ? <span> {junto(tamano)}</span> : null}</span>;
  }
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

// Ramas abiertas del árbol. Se recuerdan mientras dure la sesión, por pantalla (memoria).
// Al buscar todo se ve abierto y lo que se cierre es sólo para esa búsqueda: al borrar el texto vuelve lo de antes.
// filtro = lo que se está buscando o filtrando ("" = nada).
export function useRamas(arbol: RamaRubro<unknown>[], filtro: string, memoria: string) {
  const clave = `vpc-arbol-${memoria}`;
  const [guardadas, setGuardadas] = useState<string[]>(() => {
    try { const g = JSON.parse(sessionStorage.getItem(clave) ?? ""); if (Array.isArray(g)) return g; } catch { /* sin memoria: como al entrar */ }
    return arbol.length === 1 ? alAbrir(arbol[0]) : [];
  });
  const refGuardadas = useRef(guardadas); // al día aunque se llame después de guardar (await)
  const [cerradas, setCerradas] = useState<{ filtro: string; ids: string[] }>({ filtro: "", ids: [] });
  const ocultas = cerradas.filtro === filtro ? cerradas.ids : [];
  const todas = arbol.flatMap((r) => [r.id, ...r.subs.map((x) => x.id)]);
  const abierta = (id: string) => (filtro ? !ocultas.includes(id) : guardadas.includes(id));

  function guardar(ids: string[], abrir: boolean) {
    const antes = refGuardadas.current;
    const nuevas = abrir ? [...new Set([...antes, ...ids])] : antes.filter((x) => !ids.includes(x));
    refGuardadas.current = nuevas;
    setGuardadas(nuevas);
    try { sessionStorage.setItem(clave, JSON.stringify(nuevas)); } catch { /* no se recuerda, pero anda igual */ }
  }
  // ids: la rama tocada y, si corresponde, su único subrubro.
  function cambiar(ids: string[], abrir: boolean) {
    if (filtro) setCerradas({ filtro, ids: abrir ? ocultas.filter((x) => !ids.includes(x)) : [...ocultas, ...ids] });
    else guardar(ids, abrir);
  }
  // Deja abiertas esas ramas ahora y también al soltar el filtro (ej. donde quedó un producto recién guardado).
  function revelar(ids: string[]) {
    setCerradas((c) => ({ ...c, ids: c.ids.filter((x) => !ids.includes(x)) }));
    guardar(ids, true);
  }
  return { abierta, cambiar, revelar, todas };
}

// Arriba del árbol: qué se está viendo y "Expandir todo" / "Contraer todo".
export function CabezaArbol({ coincidencias, hayAbiertas, onCambiar }: { coincidencias: number | null; hayAbiertas: boolean; onCambiar: (abrir: boolean) => void }) {
  return (
    <div className="arbol-cabeza">
      <span>{coincidencias === null ? "Rubros" : `${coincidencias} ${coincidencias === 1 ? "coincidencia" : "coincidencias"}`}</span>
      <button type="button" className="link" onClick={() => onCambiar(!hayAbiertas)}>{hayAbiertas ? "Contraer todo" : "Expandir todo"}</button>
    </div>
  );
}

// Renglón de un rubro o subrubro: tocarlo en cualquier parte lo abre o lo cierra.
export function Rama({ id: idRama, nombre, total, nota = "", marca, abierta, sub = false, apagada = false, fija = true, abrible = true, accion, reemplazo, onAlternar, children }: {
  id?: string;                    // para poder ir hasta la rama
  nombre: string; total: number;
  nota?: string;                  // lo que muestra marca, para lectores de pantalla
  marca?: React.ReactNode;        // después de la cantidad (ej. unidades elegidas)
  abierta: boolean; sub?: boolean;
  apagada?: boolean;              // rubro inactivo
  fija?: boolean;                 // abierta queda fija arriba al scrollear
  abrible?: boolean;              // false = no tiene nada adentro: sin flecha ni botón
  accion?: React.ReactNode;       // botón al lado del renglón (no adentro: sería un botón dentro de otro)
  reemplazo?: React.ReactNode;    // en lugar del renglón (ej. el campo para renombrar)
  onAlternar: () => unknown;      // si devuelve una promesa (pide confirmación), se la espera
  children?: React.ReactNode;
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
  async function tocar() {
    alto.current = ref.current?.getBoundingClientRect().top ?? null;
    await onAlternar();
    setTimeout(() => { alto.current = null; }, 100); // si al final no se cerró
  }
  const clase = `rama ${sub ? "sub" : ""} ${apagada ? "apagada" : ""} ${fija ? "" : "suelta"}`;
  const adentro = (
    <>
      <span className="flecha" aria-hidden="true">{abrible ? "›" : ""}</span>
      <span className="rama-nombre">{nombre}{apagada ? " (inactivo)" : ""}</span>
      <span className="rama-total">{total}</span>
      {marca}
    </>
  );
  const renglon = reemplazo ?? (abrible ? (
    <button ref={ref} type="button" className={clase} aria-expanded={abierta} aria-controls={id}
      aria-label={`${nombre}${apagada ? " (inactivo)" : ""}: ${total} ${total === 1 ? "producto" : "productos"}${nota ? `, ${nota}` : ""}`}
      onClick={tocar}>{adentro}</button>
  ) : <div className={clase}>{adentro}</div>);
  return (
    <div id={idRama}>
      {accion && !reemplazo ? <div className={`rama-fila ${sub ? "sub" : ""}`}>{renglon}{accion}</div> : renglon}
      <div id={id} className="rama-hijos" hidden={!abierta}>{abierta ? children : null}</div>
    </div>
  );
}
