"use client";

// =====================================================================
//  Diálogos propios (reemplazan alert / confirm / prompt del navegador)
//
//  - confirmar({ titulo, texto, si, no })  → Promise<true | false | null>
//      true  = tocó el botón principal ("si")
//      false = tocó el segundo botón ("no")
//      null  = cerró la hoja (×, tocar afuera o Escape) sin elegir
//  - pedirMonto({ titulo, valor, gratis })  → Promise<number | null>
//  - avisar("texto")       → aviso abajo que se cierra solo
//  - avisar("texto", "importante") → aviso que queda hasta que lo toquen
//  - avisarError(e)        → aviso rojo que queda hasta que lo toquen
//
//  <Dialogos /> se monta una sola vez en app/layout.tsx.
// =====================================================================

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

type OpcionesConfirmar = {
  titulo: string;
  texto?: string;
  si: string;          // qué hace el botón principal, ej. "Anular cobro"
  no: string;          // qué hace el otro botón, ej. "No anular"
  peligro?: boolean;   // botón principal en rojo
};

type OpcionesMonto = {
  titulo: string;
  texto?: string;
  etiqueta?: string;   // etiqueta del campo
  valor: number;       // valor inicial
  si: string;          // ej. "Guardar precio"
  no?: string;         // ej. "No cambiar el precio" (por defecto "No cambiar")
  gratis?: boolean;    // muestra un botón "Gratis" (guarda 0)
};

type Pedido =
  | { tipo: "confirmar"; op: OpcionesConfirmar; resolver: (v: boolean | null) => void }
  | { tipo: "monto"; op: OpcionesMonto; resolver: (v: number | null) => void };

type TipoAviso = "ok" | "importante" | "error";
type Aviso = { id: number; texto: string; tipo: TipoAviso };

type Estado = { pedido: Pedido | null; avisos: Aviso[] };

let estado: Estado = { pedido: null, avisos: [] };
const oyentes = new Set<() => void>();
const cambiar = (nuevo: Partial<Estado>) => { estado = { ...estado, ...nuevo }; oyentes.forEach((f) => f()); };
const suscribir = (f: () => void) => { oyentes.add(f); return () => { oyentes.delete(f); }; };
const leer = () => estado;
const VACIO: Estado = { pedido: null, avisos: [] };

// Si se abre un diálogo mientras hay otro, el anterior se da por cerrado.
function abrir(p: Pedido) {
  const anterior = estado.pedido;
  cambiar({ pedido: p });
  anterior?.resolver(null);
}

export function confirmar(op: OpcionesConfirmar): Promise<boolean | null> {
  return new Promise((resolver) => abrir({ tipo: "confirmar", op, resolver }));
}

export function pedirMonto(op: OpcionesMonto): Promise<number | null> {
  return new Promise((resolver) => abrir({ tipo: "monto", op, resolver }));
}

let proximoId = 1;
export function avisar(texto: string, tipo: TipoAviso = "ok") {
  const id = proximoId++;
  cambiar({ avisos: [...estado.avisos, { id, texto, tipo }] });
  if (tipo === "ok") setTimeout(() => cerrarAviso(id), 4500);
}

export function avisarError(e: unknown) {
  const texto = e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e);
  avisar(texto || "Algo salió mal. Probá de nuevo.", "error");
}

function cerrarAviso(id: number) {
  cambiar({ avisos: estado.avisos.filter((a) => a.id !== id) });
}

function responder(v: boolean | number | null) {
  const p = estado.pedido;
  if (!p) return;
  cambiar({ pedido: null });
  (p.resolver as (v: boolean | number | null) => void)(v);
}

export default function Dialogos() {
  const { pedido, avisos } = useSyncExternalStore(suscribir, leer, () => VACIO);

  return (
    <>
      {pedido?.tipo === "confirmar" ? <HojaConfirmar op={pedido.op} /> : null}
      {pedido?.tipo === "monto" ? <HojaMonto op={pedido.op} /> : null}
      {avisos.length ? (
        <div className="avisos">
          {avisos.map((a) => (
            <button key={a.id} type="button" className={`toast${a.tipo === "error" ? " toast-error" : ""}`}
              role={a.tipo === "error" ? "alert" : "status"} onClick={() => cerrarAviso(a.id)}
              aria-label={`${a.texto}. Tocá para cerrar`}>
              <span>{a.texto}</span>
              <span aria-hidden="true" className="toast-x">×</span>
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

// Escape cierra la hoja sin elegir
function useEscape() {
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if (e.key === "Escape") responder(null); };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, []);
}

function Cabeza({ titulo, texto }: { titulo: string; texto?: string }) {
  return (
    <div className="hoja-cabeza">
      <div>
        <h2 id="titulo-dialogo" style={{ fontSize: 22 }}>{titulo}</h2>
        {texto ? <p id="texto-dialogo" className="ayuda" style={{ margin: "6px 0 0", whiteSpace: "pre-line" }}>{texto}</p> : null}
      </div>
      <button type="button" className="cerrar" onClick={() => responder(null)} aria-label="Cerrar">×</button>
    </div>
  );
}

function HojaConfirmar({ op }: { op: OpcionesConfirmar }) {
  useEscape();
  const principal = useRef<HTMLButtonElement>(null);
  useEffect(() => { principal.current?.focus(); }, [op]);
  return (
    <div className="fondo-modal" onClick={() => responder(null)}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="alertdialog" aria-modal="true"
        aria-labelledby="titulo-dialogo" aria-describedby={op.texto ? "texto-dialogo" : undefined}>
        <Cabeza titulo={op.titulo} texto={op.texto} />
        <div className="botones-dialogo">
          <button ref={principal} type="button" className={`btn btn-bloque${op.peligro ? " btn-peligro" : ""}`} onClick={() => responder(true)}>{op.si}</button>
          <button type="button" className="btn btn-bloque btn-secundario" onClick={() => responder(false)}>{op.no}</button>
        </div>
      </div>
    </div>
  );
}

function HojaMonto({ op }: { op: OpcionesMonto }) {
  useEscape();
  const [texto, setTexto] = useState(String(op.valor));
  const campo = useRef<HTMLInputElement>(null);
  useEffect(() => { campo.current?.focus(); campo.current?.select(); }, [op]);
  const n = Number(texto.replace(/\D/g, ""));
  const valido = texto.replace(/\D/g, "") !== "";

  return (
    <div className="fondo-modal" onClick={() => responder(null)}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true"
        aria-labelledby="titulo-dialogo" aria-describedby={op.texto ? "texto-dialogo" : undefined}>
        <Cabeza titulo={op.titulo} texto={op.texto} />
        <form onSubmit={(e) => { e.preventDefault(); if (valido) responder(n); }}>
          <div className="campo">
            <label htmlFor="monto-dialogo">{op.etiqueta ?? "Monto"}</label>
            <input ref={campo} id="monto-dialogo" inputMode="numeric" autoComplete="off" value={texto}
              onChange={(e) => setTexto(e.target.value.replace(/[^\d.]/g, ""))} placeholder="Ej. 30000" />
          </div>
          <div className="botones-dialogo">
            <button className="btn btn-bloque" disabled={!valido}>{op.si}</button>
            {op.gratis ? <button type="button" className="btn btn-bloque btn-secundario" onClick={() => responder(0)}>Gratis</button> : null}
            <button type="button" className="btn btn-bloque btn-secundario" onClick={() => responder(null)}>{op.no ?? "No cambiar"}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
