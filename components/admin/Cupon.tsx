"use client";

import { useEffect, useState } from "react";
import { rpc } from "@/lib/admin";
import { pesos } from "@/lib/formato";

// Cupón del equipo vigente, con los usos que le quedan a quien está usando el panel.
export type CuponEquipo = {
  id: string; nombre: string; tipo: string; valor: number; tope: number | null; aplica_a: string;
  rubro: string | null; periodo: string; limite_persona: number | null; codigo: string;
  usados: number; quedan: number | null;
};

export const PERIODOS: Record<string, string> = { dia: "por día", semana: "por semana", mes: "por mes", total: "en total" };

// "15 %", "$ 5.000", "Turno gratis", "1 bebida gratis"
export function textoDescuento(c: { tipo: string; valor: number; tope?: number | null; rubro?: string | null; producto?: string | null }) {
  if (c.tipo === "porcentaje") return `${c.valor} %${c.tope ? ` (hasta ${pesos(c.tope)})` : ""}`;
  if (c.tipo === "monto") return pesos(c.valor);
  if (c.tipo === "turno") return "Turno gratis";
  if (c.tipo === "al_costo") return "Al precio de costo";
  const que = c.producto ?? c.rubro ?? "artículo";
  return `${c.valor} × ${que} gratis`;
}

// Campo para escribir un código, con botones para los cupones del equipo que se pueden usar acá.
// ambito: dónde se está aplicando (turnos o ventas). onAplicar recibe el código elegido.
export default function CampoCupon({ ambito, onAplicar, ocupado = false, error = "" }: {
  ambito: "turnos" | "ventas"; onAplicar: (codigo: string) => void; ocupado?: boolean; error?: string;
}) {
  const [codigo, setCodigo] = useState("");
  const [equipo, setEquipo] = useState<CuponEquipo[]>([]);
  useEffect(() => {
    rpc<CuponEquipo[]>("mis_cupones_equipo")
      .then((l) => setEquipo(l.filter((c) => (ambito === "turnos" ? c.aplica_a !== "ventas" && c.tipo !== "articulo" : c.aplica_a !== "turnos" && c.tipo !== "turno"))))
      .catch(() => setEquipo([]));
  }, [ambito]);

  return (
    <div>
      {equipo.length ? (
        <div style={{ marginBottom: 10 }}>
          <div className="mini" style={{ marginBottom: 6 }}>Descuento del equipo (para vos)</div>
          <div className="chips">
            {equipo.map((c) => (
              <button key={c.id} type="button" className="chip" disabled={ocupado || c.quedan === 0} onClick={() => onAplicar(c.codigo)}
                style={{ opacity: c.quedan === 0 ? 0.5 : 1 }}>
                {c.nombre} · {textoDescuento(c)}
                {c.limite_persona ? <small style={{ display: "block", fontSize: 11, opacity: 0.8 }}>
                  {c.quedan === 0 ? (c.periodo === "dia" ? `ya usaste los ${c.limite_persona} de hoy` : `ya usaste los ${c.limite_persona} (${PERIODOS[c.periodo]})`) : `te quedan ${c.quedan} ${c.periodo === "dia" ? "hoy" : PERIODOS[c.periodo]}`}
                </small> : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div style={{ display: "flex", gap: 8 }}>
        <input className="input-simple" aria-label="Código del cupón" autoCapitalize="characters" placeholder="Código, ej. VERANO20"
          value={codigo} onChange={(e) => setCodigo(e.target.value.toUpperCase())}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (codigo.trim()) onAplicar(codigo.trim()); } }} />
        <button type="button" className="btn btn-chico btn-secundario" disabled={ocupado || !codigo.trim()} onClick={() => onAplicar(codigo.trim())}>
          {ocupado ? "…" : "Aplicar"}
        </button>
      </div>
      {error ? <p className="error" style={{ margin: "6px 0 0" }}>{error}</p> : null}
    </div>
  );
}
