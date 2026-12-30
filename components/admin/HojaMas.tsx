"use client";

import { useEffect } from "react";

// Hoja "⋯ Más": acciones agrupadas y, si hay, una de peligro al final (ej. cancelar el turno).
// Un ítem sin accion ni href es un dato (ej. la seña en garantía ya cobrada).
export type ItemMas = { texto: string; ayuda?: string; accion?: () => void; href?: string;
  seguir?: boolean;     // no cierra la hoja (ej. subir varios lugares seguidos)
  apagado?: boolean };

export default function HojaMas({ titulo, grupos, peligro, onCerrar, children }: {
  titulo: string; grupos: { titulo: string; items: (ItemMas | null)[] }[]; peligro?: ItemMas; onCerrar: () => void;
  children?: React.ReactNode;
}) {
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if (e.key === "Escape") onCerrar(); };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [onCerrar]);
  const elegir = (i: ItemMas) => { if (!i.seguir) onCerrar(); i.accion?.(); };
  const contenido = (i: ItemMas) => <b>{i.texto}{i.ayuda ? <small>{i.ayuda}</small> : null}</b>;
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="titulo-mas">
        <div className="hoja-cabeza">
          <h2 id="titulo-mas" style={{ fontSize: 22 }}>{titulo}</h2>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        {grupos.map((g) => {
          const items = g.items.filter((i): i is ItemMas => !!i);
          if (!items.length) return null;
          return (
            <section key={g.titulo} className="menu-grupo" aria-label={g.titulo}>
              <h3>{g.titulo}</h3>
              {items.map((i) => i.href
                ? <a key={i.texto} className="menu-item" href={i.href} target="_blank" rel="noopener" onClick={onCerrar}>{contenido(i)}<span aria-hidden="true">›</span></a>
                : i.accion
                  ? <button key={i.texto} type="button" className="menu-item" disabled={i.apagado} onClick={() => elegir(i)}>{contenido(i)}<span aria-hidden="true">›</span></button>
                  : <div key={i.texto} className="menu-item menu-dato">{contenido(i)}</div>)}
            </section>
          );
        })}
        {children}
        {peligro ? (
          <div className="menu-grupo menu-peligro">
            <button type="button" className="menu-item" onClick={() => elegir(peligro)}>{peligro.texto}</button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
