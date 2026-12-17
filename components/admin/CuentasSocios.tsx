"use client";

import { useCallback, useEffect, useState } from "react";
import { rpc } from "@/lib/admin";
import { fechaCortaDeInstante, horaDeInstante, pesos } from "@/lib/formato";
import { avisar, avisarError, confirmar } from "@/components/Dialogos";

// Cuentas de los socios (Cupones → Cuentas). Lo que cada socio cargó "a su cuenta" en el buffet (consumos al costo)
// y sus pagos: por transferencia o compensando con lo que el club le debe reintegrar. Nunca en efectivo.
// Sólo socios: la base lo controla (admin_cuentas_socios, admin_pagar_cuenta_socio, admin_anular_pago_cuenta_socio).
type Movimiento = { fecha: string; tipo: "cargo" | "pago"; monto: number; detalle: string; id: string };
type Cuenta = { socio: string; nombre: string; cargado: number; pagado: number; saldo: number; a_reintegrar: number; movimientos: Movimiento[] | null };
type Pago = {
  id: string; socio: string; nombre: string; monto: number; medio: "transferencia" | "compensacion"; nota: string;
  creado_por: string; creado_at: string; anulado_at: string | null; anulado_por: string | null;
};
type Datos = { cuentas: Cuenta[]; pagos: Pago[] };

const textoMedio = (m: string) => (m === "compensacion" ? "compensado con lo que el club le debía" : "transferencia");

export default function CuentasSocios() {
  const [d, setD] = useState<Datos | null>(null);
  const [pagar, setPagar] = useState<Cuenta | null>(null);
  const [abierta, setAbierta] = useState("");
  const cargar = useCallback(() => { rpc<Datos>("admin_cuentas_socios").then(setD).catch(avisarError); }, []);
  useEffect(() => { cargar(); }, [cargar]);
  const nombreDe = (email: string) => d?.cuentas.find((c) => c.socio === email)?.nombre || email.split("@")[0];

  async function anular(p: Pago) {
    const ok = await confirmar({
      titulo: `¿Anular el pago de ${pesos(p.monto)} de ${p.nombre}?`,
      texto: `Vuelve a quedar como deuda en su cuenta${p.medio === "compensacion" ? " y el club le vuelve a deber ese reintegro" : ""}. Queda en Cambios.`,
      si: "Anular pago", no: "No anular", peligro: true,
    });
    if (!ok) return;
    try { await rpc("admin_anular_pago_cuenta_socio", { p_id: p.id }); cargar(); } catch (e) { avisarError(e); }
  }

  if (!d) return <div className="esqueleto" style={{ height: 160 }} />;
  const total = d.cuentas.reduce((a, c) => a + Math.max(c.saldo, 0), 0);

  return (
    <>
      <p className="ayuda" style={{ marginTop: 0 }}>
        Lo que cada socio cargó <b>a su cuenta</b> en el buffet (consumos al costo) y lo que fue pagando. Se paga por transferencia o
        compensando con lo que el club le debe reintegrar; en efectivo, no.
      </p>
      <div className="tarjetas-num" style={{ marginBottom: 12 }}>
        <div className="num"><small>Deben los socios</small><b>{pesos(total)}</b></div>
      </div>

      {!d.cuentas.length ? <p className="vacio">Ningún socio cargó consumos a su cuenta todavía.</p> : (
        <div style={{ display: "grid", gap: 10 }}>
          {d.cuentas.map((c) => (
            <div key={c.socio} className="caja">
              <div className="fila" style={{ alignItems: "center" }}>
                <span>
                  <b>{c.nombre}</b>
                  <span className="mini" style={{ display: "block" }}>
                    Cargado {pesos(c.cargado)} · pagado {pesos(c.pagado)}
                    {c.a_reintegrar > 0 ? ` · el club le debe ${pesos(c.a_reintegrar)}` : ""}
                  </span>
                </span>
                <span style={{ textAlign: "right" }}>
                  <b style={{ fontSize: 18, color: c.saldo > 0 ? "var(--peligro)" : undefined }}>
                    {c.saldo > 0 ? `Debe ${pesos(c.saldo)}` : c.saldo < 0 ? `A favor ${pesos(-c.saldo)}` : "Al día"}
                  </b>
                </span>
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                {c.saldo > 0 ? <button className="btn btn-chico" onClick={() => setPagar(c)}>Registrar pago</button> : null}
                {c.movimientos?.length ? (
                  <button className="btn btn-chico btn-secundario" aria-expanded={abierta === c.socio}
                    onClick={() => setAbierta(abierta === c.socio ? "" : c.socio)}>
                    {abierta === c.socio ? "Ocultar movimientos" : "Ver movimientos"}
                  </button>
                ) : null}
              </div>
              {abierta === c.socio ? (
                <div className="lista-pagos">
                  {c.movimientos?.map((m) => (
                    <div key={m.tipo + m.id} className="pago">
                      <span>
                        {m.tipo === "cargo" ? `Consumo al costo (${m.detalle})` : `Pago · ${textoMedio(m.detalle)}`}
                        <span className="mini" style={{ display: "block" }}>{fechaCortaDeInstante(m.fecha)} {horaDeInstante(m.fecha)}</span>
                      </span>
                      <b style={{ whiteSpace: "nowrap" }}>{m.tipo === "cargo" ? "" : "−"}{pesos(m.monto)}</b>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}

      {d.pagos.length ? (
        <section className="seccion" style={{ marginTop: 24 }}>
          <h2>Pagos registrados</h2>
          <div style={{ display: "grid", gap: 6 }}>
            {d.pagos.map((p) => (
              <div key={p.id} className={`pago${p.anulado_at ? " anulado" : ""}`}>
                <span>
                  <span className="tachable"><b>{p.nombre}</b> · {pesos(p.monto)}</span>
                  <span className="mini" style={{ display: "block" }}>
                    {fechaCortaDeInstante(p.creado_at)} {horaDeInstante(p.creado_at)} · {textoMedio(p.medio)} · lo cargó {nombreDe(p.creado_por)}
                    {p.nota ? ` · ${p.nota}` : ""}{p.anulado_at ? ` · anulado por ${nombreDe(p.anulado_por ?? "")}` : ""}
                  </span>
                </span>
                {!p.anulado_at ? <button className="link" style={{ color: "var(--peligro)", fontSize: 13 }} onClick={() => anular(p)}>Anular</button> : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {pagar ? <HojaPago c={pagar} onCerrar={() => setPagar(null)} onListo={() => { setPagar(null); cargar(); }} /> : null}
    </>
  );
}

function HojaPago({ c, onCerrar, onListo }: { c: Cuenta; onCerrar: () => void; onListo: () => void }) {
  const [monto, setMonto] = useState(String(c.saldo));
  const [medio, setMedio] = useState<"transferencia" | "compensacion">("transferencia");
  const [nota, setNota] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);
  const puedeCompensar = c.a_reintegrar > 0;

  function elegir(m: "transferencia" | "compensacion") {
    setMedio(m);
    // Al compensar, lo máximo es lo que el club le debe.
    if (m === "compensacion") setMonto(String(Math.min(c.saldo, c.a_reintegrar)));
    else setMonto(String(c.saldo));
  }
  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setEnviando(true);
    try {
      const n = Number(monto.replace(/\D/g, ""));
      await rpc("admin_pagar_cuenta_socio", { p_socio: c.socio, p_monto: n, p_medio: medio, p_nota: nota });
      avisar(n >= c.saldo ? `✓ Listo: ${c.nombre} no debe más.` : `✓ Pago registrado. Debe ${pesos(c.saldo - n)}.`);
      onListo();
    } catch (err) { setError((err as Error).message); setEnviando(false); }
  }
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <form className="hoja" role="dialog" aria-modal="true" aria-labelledby="pcs-titulo" onClick={(e) => e.stopPropagation()} onSubmit={guardar}>
        <div className="hoja-cabeza">
          <div>
            <h2 id="pcs-titulo" style={{ fontSize: 22 }}>Pago de {c.nombre}</h2>
            <div className="ayuda" style={{ marginTop: 4 }}>Debe {pesos(c.saldo)} en su cuenta.</div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <div className="campo"><label htmlFor="pcs-m">Monto</label><input id="pcs-m" inputMode="numeric" required value={monto} onChange={(e) => setMonto(e.target.value)} /></div>
        <div className="campo">
          <label>¿Cómo paga?</label>
          <div style={{ display: "grid", gap: 8 }}>
            <label className={`opcion ${medio === "transferencia" ? "elegida" : ""}`}>
              <input type="radio" name="pcs-medio" checked={medio === "transferencia"} onChange={() => elegir("transferencia")} />
              <span><b>Transferencia</b><span className="mini" style={{ display: "block" }}>A la cuenta del club.</span></span>
            </label>
            <label className={`opcion ${medio === "compensacion" ? "elegida" : ""}`} style={puedeCompensar ? undefined : { opacity: 0.5 }}>
              <input type="radio" name="pcs-medio" disabled={!puedeCompensar} checked={medio === "compensacion"} onChange={() => elegir("compensacion")} />
              <span>
                <b>Compensar con lo que el club le debe</b>
                <span className="mini" style={{ display: "block" }}>
                  {puedeCompensar ? `El club le debe ${pesos(c.a_reintegrar)} de gastos de su bolsillo: se descuenta de ahí.` : "El club no le debe nada para compensar."}
                </span>
              </span>
            </label>
          </div>
        </div>
        <div className="campo"><label htmlFor="pcs-n">Nota (opcional)</label><input id="pcs-n" value={nota} onChange={(e) => setNota(e.target.value)} /></div>
        {error ? <p className="error">{error}</p> : null}
        <button className="btn btn-bloque" disabled={enviando}>{enviando ? "Guardando…" : "Registrar pago"}</button>
      </form>
    </div>
  );
}
