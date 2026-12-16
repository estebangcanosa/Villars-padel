"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { rpc } from "@/lib/admin";
import { fechaCortaDeInstante, pesos } from "@/lib/formato";
import { avisar, avisarError, confirmar } from "@/components/Dialogos";

type Pendiente = { id: string; monto: number; destino: "cuenta" | "socio"; recibido_por: string; nota: string; creado_at: string };
type Detalle = { saldo: number; pendientes: Pendiente[]; por_confirmar: number; transferencias_por_confirmar?: number; socios: { email: string; nombre: string }[] };

// Efectivo que tiene quien está usando el panel. Se recarga al cambiar de sección.
export function useMiCaja(ruta: string, esSocio: boolean, activo = true) {
  const [d, setD] = useState<Detalle | null>(null);
  const cargar = useCallback(() => { rpc<Detalle>("mi_caja_detalle").then(setD).catch(() => {}); }, []);
  useEffect(() => { if (activo) cargar(); }, [cargar, ruta, activo]);
  // Otras pantallas avisan cuando cambia algo de la caja (ej. Caja y gastos al confirmar una transferencia).
  useEffect(() => {
    if (!activo) return;
    window.addEventListener("caja-cambio", cargar);
    return () => window.removeEventListener("caja-cambio", cargar);
  }, [cargar, activo]);
  const rendido = d ? d.pendientes.reduce((a, p) => a + p.monto, 0) : 0;
  const porRendir = d ? d.saldo - rendido > 0 : false;
  const porConfirmar = esSocio && d ? d.por_confirmar : 0;
  const transferencias = esSocio && d ? d.transferencias_por_confirmar ?? 0 : 0;
  const hayAlgo = !!d && !!(d.saldo || d.pendientes.length || d.por_confirmar || transferencias);
  // Pendientes que cuentan para el número del ícono: efectivo por rendir y rendiciones por confirmar.
  // + transferencias cargadas por empleados que un socio tiene que confirmar.
  return { d, cargar, hayAlgo, pendientes: (porRendir ? 1 : 0) + porConfirmar + transferencias };
}

export type Caja = ReturnType<typeof useMiCaja>;

// El efectivo en tu caja y el botón para rendirlo (se muestra en la hoja de pendientes del panel).
export default function MiCaja({ caja, esSocio, onRendir }: { caja: Caja; esSocio: boolean; onRendir: () => void }) {
  const { d, hayAlgo } = caja;
  if (!d || !hayAlgo) return null;
  const pendiente = d.pendientes.reduce((a, p) => a + p.monto, 0);
  return (
    <>
      <div className="mi-caja">
        <span>
          Efectivo en tu caja: <b style={{ color: "var(--lima)" }}>{pesos(d.saldo)}</b>
          {pendiente ? <span className="mini"> · {pesos(pendiente)} rendidos, falta que un socio confirme</span> : null}
        </span>
        {d.saldo - pendiente > 0 ? <button className="btn btn-chico" onClick={onRendir}>Rendir</button> : null}
      </div>
      {esSocio && d.por_confirmar ? (
        <p className="mini" style={{ margin: "-4px 0 12px" }}>
          <Link href="/admin/caja" style={{ color: "var(--alerta)" }}>
            {d.por_confirmar} {d.por_confirmar === 1 ? "rendición para confirmar" : "rendiciones para confirmar"} →
          </Link>
        </p>
      ) : null}
      {esSocio && d.transferencias_por_confirmar ? (
        <p className="mini" style={{ margin: "-4px 0 12px" }}>
          <Link href="/admin/caja" style={{ color: "var(--alerta)" }}>
            {d.transferencias_por_confirmar} {d.transferencias_por_confirmar === 1 ? "transferencia de un empleado para confirmar" : "transferencias de empleados para confirmar"} →
          </Link>
        </p>
      ) : null}
    </>
  );
}

export function HojaRendir({ d, onCerrar, onListo }: { d: Detalle; onCerrar: () => void; onListo: () => void }) {
  const pendiente = d.pendientes.reduce((a, p) => a + p.monto, 0);
  const [monto, setMonto] = useState(String(Math.max(d.saldo - pendiente, 0)));
  const [destino, setDestino] = useState<"cuenta" | "socio">("cuenta");
  const [socio, setSocio] = useState("");
  const [nota, setNota] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  async function rendir(e: React.FormEvent) {
    e.preventDefault();
    setEnviando(true); setError("");
    try {
      const r = await rpc<{ estado: string }>("rendir_efectivo", { p_monto: Number(monto.replace(/\D/g, "")), p_destino: destino, p_socio: socio || null, p_nota: nota });
      avisar(r.estado === "confirmada" ? "Listo: quedó rendido." : "Listo: queda pendiente hasta que un socio lo confirme.");
      onListo();
    } catch (err) { setError((err as Error).message); setEnviando(false); }
  }

  async function retirar(id: string) {
    if (!(await confirmar({ titulo: "¿Retirar esta rendición?", texto: "El efectivo vuelve a figurar en tu caja.", si: "Retirar rendición", no: "Dejarla como está" }))) return;
    try { await rpc("admin_rechazar_rendicion", { p_id: id }); onListo(); } catch (e) { avisarError(e); }
  }

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <form className="hoja" onClick={(e) => e.stopPropagation()} onSubmit={rendir}>
        <div className="hoja-cabeza">
          <div>
            <h2 style={{ fontSize: 22 }}>Rendir efectivo</h2>
            <div className="ayuda" style={{ marginTop: 4 }}>Tenés {pesos(d.saldo)} en efectivo cobrado.</div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <div className="campo">
          <label>¿Qué hiciste con la plata?</label>
          <div style={{ display: "grid", gap: 8 }}>
            <label className={`opcion ${destino === "cuenta" ? "elegida" : ""}`}>
              <input type="radio" name="dest" checked={destino === "cuenta"} onChange={() => setDestino("cuenta")} />
              <span><b>La transferí a la cuenta del club</b><span className="mini" style={{ display: "block" }}>Un socio confirma cuando le llega.</span></span>
            </label>
            <label className={`opcion ${destino === "socio" ? "elegida" : ""}`}>
              <input type="radio" name="dest" checked={destino === "socio"} onChange={() => setDestino("socio")} />
              <span><b>Se la di en mano a un socio</b><span className="mini" style={{ display: "block" }}>Pasa a la caja de ese socio cuando la confirme.</span></span>
            </label>
          </div>
        </div>
        {destino === "socio" ? (
          <div className="campo">
            <label htmlFor="rd-s">¿A qué socio?</label>
            <select id="rd-s" required value={socio} onChange={(e) => setSocio(e.target.value)}>
              <option value="">Elegí</option>
              {d.socios.map((x) => <option key={x.email} value={x.email}>{x.nombre || x.email}</option>)}
            </select>
          </div>
        ) : null}
        <div className="campo"><label htmlFor="rd-m">Monto</label><input id="rd-m" inputMode="numeric" value={monto} onChange={(e) => setMonto(e.target.value)} /></div>
        <div className="campo">
          <label htmlFor="rd-n">{destino === "cuenta" ? "N° de comprobante o nota" : "Nota (opcional)"}</label>
          <input id="rd-n" value={nota} onChange={(e) => setNota(e.target.value)} placeholder={destino === "cuenta" ? "Ej. comprobante 0012345" : ""} />
        </div>
        {error ? <p className="error">{error}</p> : null}
        <button className="btn btn-bloque" disabled={enviando}>{enviando ? "Guardando…" : "Rendir"}</button>

        {d.pendientes.length ? (
          <>
            <h3 style={{ fontSize: 16, margin: "18px 0 6px" }}>Esperando confirmación</h3>
            {d.pendientes.map((p) => (
              <div key={p.id} className="pago">
                <span>
                  <b>{pesos(p.monto)}</b> · {p.destino === "cuenta" ? "a la cuenta del club" : `a ${p.recibido_por.split("@")[0]}`}
                  <span className="mini" style={{ display: "block" }}>{fechaCortaDeInstante(p.creado_at)}{p.nota ? ` · ${p.nota}` : ""}</span>
                </span>
                <button type="button" className="link" style={{ color: "var(--peligro)", fontSize: 13 }} onClick={() => retirar(p.id)}>Retirar</button>
              </div>
            ))}
          </>
        ) : null}
      </form>
    </div>
  );
}
