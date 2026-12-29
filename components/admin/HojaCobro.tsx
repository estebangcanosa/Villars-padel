"use client";

import { useState } from "react";

// Hoja para registrar o corregir un cobro: monto + efectivo/transferencia + nota.
export default function HojaCobro({
  titulo, bajada, aviso, sugerido, metodoInicial = "transferencia", notaInicial = "", permitirCero = false, montoFijo = false,
  etiquetaMonto = "Monto cobrado", etiquetaMetodo = "Cómo pagó", textoGuardar = "Guardar", onCerrar, onGuardar,
}: {
  titulo: string; bajada?: string; aviso?: string; sugerido: number; metodoInicial?: string; notaInicial?: string; permitirCero?: boolean;
  montoFijo?: boolean; // ventas: el total sale de los productos, no se edita
  etiquetaMonto?: string; etiquetaMetodo?: string; textoGuardar?: string;
  onCerrar: () => void; onGuardar: (monto: number, metodo: string, nota: string) => Promise<void>;
}) {
  const [monto, setMonto] = useState(String(sugerido));
  const [metodo, setMetodo] = useState(metodoInicial);
  const [nota, setNota] = useState(notaInicial);
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    const n = Number(monto.replace(/\D/g, "")) || 0;
    if (n <= 0 && !permitirCero) return setError("Poné un monto mayor a 0.");
    setEnviando(true); setError("");
    try { await onGuardar(n, metodo, nota); } catch (err) { setError((err as Error).message); setEnviando(false); }
  }

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <form className="hoja" onClick={(e) => e.stopPropagation()} onSubmit={guardar}>
        <div className="hoja-cabeza">
          <div>
            <h2 style={{ fontSize: 22 }}>{titulo}</h2>
            {bajada ? <div className="ayuda" style={{ marginTop: 4 }}>{bajada}</div> : null}
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        {aviso ? <div className="aviso" style={{ marginBottom: 12 }}>{aviso}</div> : null}
        <div className="campo">
          <label htmlFor="hc-monto">{etiquetaMonto}</label>
          <input id="hc-monto" inputMode="numeric" value={monto} onChange={(e) => setMonto(e.target.value)} disabled={montoFijo} autoFocus={!montoFijo} />
          {montoFijo ? <span className="ayuda">Sale de los productos: no se puede cambiar.</span> : null}
          {permitirCero ? <span className="ayuda">Poné 0 si confirmás sin cobrar nada todavía.</span> : null}
        </div>
        <div className="campo">
          <label>{etiquetaMetodo}</label>
          <div className="segmentado" role="group" aria-label="Método de pago" style={{ width: "fit-content" }}>
            <button type="button" aria-pressed={metodo === "transferencia"} onClick={() => setMetodo("transferencia")}>Transferencia</button>
            <button type="button" aria-pressed={metodo === "efectivo"} onClick={() => setMetodo("efectivo")}>Efectivo</button>
          </div>
        </div>
        <div className="campo">
          <label htmlFor="hc-nota">Nota (opcional)</label>
          <input id="hc-nota" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Ej. pagó la mitad cada uno" />
        </div>
        {error ? <p className="error">{error}</p> : null}
        <button className="btn btn-bloque" disabled={enviando}>{enviando ? "Guardando…" : textoGuardar}</button>
        <p className="ayuda" style={{ textAlign: "center", marginBottom: 0 }}>Queda registrado quién lo hizo y cuándo.</p>
      </form>
    </div>
  );
}
