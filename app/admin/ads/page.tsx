"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { rpc } from "@/lib/admin";
import { avisar, avisarError, confirmar } from "@/components/Dialogos";
import { VentanaAd } from "@/components/Publicidad";
import { avisosAd, ejemploAd, FORMATOS, MAX_CODIGO, type FormatoAd } from "@/lib/ads";

type Ad = {
  id: string; nombre: string; codigo: string; desde: string; hasta: string | null; formato: FormatoAd; frecuencia: "siempre" | "dia";
  activa: boolean; estado: "activa" | "programada" | "vencida" | "apagada";
};
type Datos = { activos: boolean; hoy: string; ads: Ad[] };
type Form = { id: string; nombre: string; codigo: string; desde: string; hasta: string; sinFin: boolean; formato: FormatoAd; frecuencia: Ad["frecuencia"]; activa: boolean };

const ESTADOS: Record<Ad["estado"], { texto: string; clase: string }> = {
  activa: { texto: "Activa", clase: "ok" }, programada: { texto: "Programada", clase: "pendiente" },
  vencida: { texto: "Vencida", clase: "debe" }, apagada: { texto: "Apagada", clase: "" },
};
const FRECUENCIAS = { siempre: "Cada vez que se abre la página", dia: "Una vez por día por persona" };
const fecha = (f: string) => f.split("-").reverse().join("/");

export default function Ads() {
  const [d, setD] = useState<Datos | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [previa, setPrevia] = useState<{ codigo: string; formato: FormatoAd } | null>(null);
  const [error, setError] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const refForm = useRef<HTMLFormElement>(null);

  const cargar = useCallback(() => rpc<Datos>("admin_ads").then(setD).catch(avisarError), []);
  useEffect(() => { cargar(); }, [cargar]);
  const abierto = form ? form.id || "nueva" : "";
  useEffect(() => { if (abierto) refForm.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [abierto]);

  const set = (c: Partial<Form>) => setForm((f) => (f ? { ...f, ...c } : f));
  const abrir = (f: Partial<Form>) => {
    setError("");
    setForm({ id: "", nombre: "", codigo: "", desde: d?.hoy ?? "", hasta: "", sinFin: true, formato: "vertical", frecuencia: "siempre", activa: true, ...f });
  };
  const datosDe = (a: Ad): Partial<Form> => ({ nombre: a.nombre, codigo: a.codigo, desde: a.desde, hasta: a.hasta ?? "", sinFin: !a.hasta, formato: a.formato, frecuencia: a.frecuencia, activa: a.activa });

  async function hacer(accion: () => Promise<unknown>) {
    setOcupado(true);
    try { await accion(); await cargar(); } catch (e) { avisarError(e); }
    setOcupado(false);
  }
  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    if (!form.sinFin && form.hasta < form.desde) { setError(form.hasta ? "La fecha de fin no puede ser anterior a la de inicio." : "Elegí la fecha de fin o marcá “Sin vencimiento”."); return; }
    setError(""); setOcupado(true);
    try {
      const { sinFin, ...p } = form;
      await rpc("admin_guardar_ad", { p: { ...p, hasta: sinFin ? "" : form.hasta } });
      setForm(null); await cargar();
    } catch (err) { setError((err as Error).message); }
    setOcupado(false);
  }
  async function borrar(a: Ad) {
    if (!(await confirmar({ titulo: `¿Eliminar "${a.nombre}"?`, texto: "Se borra con su código y no se puede recuperar. Si la vas a volver a usar, apagala.", si: "Eliminar", no: "No eliminar", peligro: true }))) return;
    hacer(() => rpc("admin_borrar_ad", { p_id: a.id }));
  }

  const f = form;
  const largo = f?.codigo.length ?? 0;
  const avisos = f ? avisosAd(f.codigo) : [];
  const formulario = f ? (
    <form ref={refForm} className="caja" onSubmit={guardar} style={{ margin: 0, borderColor: "var(--lima)", scrollMarginTop: 76 }}>
      <h2 style={{ fontSize: 20, marginBottom: 12 }}>{f.id ? "Editar publicidad" : "Nueva publicidad"}</h2>
      <div className="campo"><label htmlFor="ad-n">Nombre interno</label>
        <input id="ad-n" required maxLength={80} value={f.nombre} onChange={(e) => set({ nombre: e.target.value })} placeholder="Ej. Paletas Pérez, enero" />
        <span className="ayuda">Sólo lo ven los socios.</span>
      </div>
      <div className="campo">
        <label htmlFor="ad-c">Código del anuncio</label>
        <textarea id="ad-c" className="codigo-ad" required rows={9} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={f.codigo}
          aria-describedby="ad-c-ayuda" onChange={(e) => set({ codigo: e.target.value })} placeholder="Pegá acá el HTML" />
        <span id="ad-c-ayuda" className="ayuda" style={largo > MAX_CODIGO ? { color: "var(--peligro)" } : undefined}>
          {largo.toLocaleString("es-AR")} de {MAX_CODIGO.toLocaleString("es-AR")} caracteres
        </span>
        {avisos.map((a) => <p key={a} className="aviso" role="status" style={{ margin: 0 }}>{a}</p>)}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="btn btn-chico btn-secundario" aria-busy={!!previa} disabled={!f.codigo.trim()} onClick={() => !previa && setPrevia({ codigo: f.codigo.trim(), formato: f.formato })}>{previa ? "Cargando…" : "Vista previa"}</button>
          {!f.codigo.trim() ? <button type="button" className="btn btn-chico btn-secundario" onClick={() => set({ codigo: ejemploAd(location.origin) })}>Insertar ejemplo</button> : null}
        </div>
      </div>
      <div className="campo">
        <label id="ad-f">Formato</label>
        <div className="chips" role="group" aria-labelledby="ad-f">
          {(Object.keys(FORMATOS) as FormatoAd[]).map((k) => (
            <button key={k} type="button" className={`chip chip-alto ${f.formato === k ? "activo" : ""}`} aria-pressed={f.formato === k} onClick={() => set({ formato: k })}>{FORMATOS[k].texto}</button>
          ))}
        </div>
        <span className="ayuda">Imagen recomendada: {FORMATOS[f.formato].medida} px. Si tiene otra proporción, se recortan los bordes.</span>
      </div>
      <div className="rejilla-2">
        <div className="campo"><label htmlFor="ad-d">Desde (inclusive)</label>
          <input id="ad-d" type="date" required value={f.desde} onChange={(e) => set({ desde: e.target.value })} />
        </div>
        <div className="campo"><label htmlFor="ad-h">Hasta (inclusive)</label>
          <input id="ad-h" type="date" disabled={f.sinFin} required={!f.sinFin} min={f.desde} value={f.sinFin ? "" : f.hasta} onChange={(e) => set({ hasta: e.target.value })} />
          <label className="tilde"><input type="checkbox" checked={f.sinFin} onChange={(e) => set({ sinFin: e.target.checked })} /> Sin vencimiento</label>
        </div>
      </div>
      <div className="campo"><label htmlFor="ad-fr">Frecuencia</label>
        <select id="ad-fr" value={f.frecuencia} onChange={(e) => set({ frecuencia: e.target.value as Ad["frecuencia"] })}>
          {Object.entries(FRECUENCIAS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <div className="campo">
        <label id="ad-a">Mostrar</label>
        <div className="segmentado" role="group" aria-labelledby="ad-a" style={{ width: "fit-content" }}>
          <button type="button" aria-pressed={f.activa} onClick={() => set({ activa: true })}>Sí</button>
          <button type="button" aria-pressed={!f.activa} onClick={() => set({ activa: false })}>No</button>
        </div>
      </div>
      {error ? <p className="error" role="alert">{error}</p> : null}
      <div style={{ display: "flex", gap: 10 }}>
        <button className="btn btn-chico" disabled={ocupado || largo > MAX_CODIGO}>Guardar</button>
        <button type="button" className="btn btn-chico btn-secundario" onClick={() => setForm(null)}>Cancelar</button>
      </div>
    </form>
  ) : null;

  return (
    <>
      <div className="cabecera-admin"><h1>Ads</h1></div>
      {!d ? <div className="esqueleto" style={{ height: 260 }} /> : (
        <>
          <button type="button" role="switch" aria-checked={d.activos} className="interruptor caja" disabled={ocupado}
            onClick={() => hacer(() => rpc("admin_ads_activos", { p_activos: !d.activos }))}>
            <span><b>Mostrar publicidad</b>
              <small>{!d.activos ? "Apagado: no se muestra ninguna." : d.ads.some((a) => a.estado === "activa") ? "Encendido: aparece al abrir la página de reservas." : "Encendido, pero ahora no hay ninguna activa."}</small></span>
            <span className="interruptor-riel" aria-hidden="true" />
          </button>
          <button className="btn btn-chico" style={{ margin: "14px 0" }} onClick={() => abrir({})}>+ Nueva publicidad</button>
          <div style={{ display: "grid", gap: 10 }}>
            {f && !f.id ? formulario : null}
            {!d.ads.length && !f ? <div className="vacio">Todavía no hay publicidades.</div> : null}
            {d.ads.map((a) => f?.id === a.id ? <div key={a.id}>{formulario}</div> : (
              <div key={a.id} className="caja" style={{ margin: 0 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                  <b style={{ minWidth: 0, overflowWrap: "anywhere" }}>{a.nombre}</b>
                  <span className={`insignia ${ESTADOS[a.estado].clase}`} style={{ flex: "none", alignSelf: "start" }}>{ESTADOS[a.estado].texto}</span>
                </div>
                <div className="mini" style={{ margin: "4px 0 10px" }}>
                  {a.hasta ? `${fecha(a.desde)} al ${fecha(a.hasta)}` : `Desde el ${fecha(a.desde)}, sin vencimiento`} · {FORMATOS[a.formato].texto} · {FRECUENCIAS[a.frecuencia].toLowerCase()}
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button className="btn btn-chico btn-secundario" onClick={() => abrir({ id: a.id, ...datosDe(a) })}>Editar</button>
                  <button className="btn btn-chico btn-secundario" onClick={() => abrir({ ...datosDe(a), nombre: `${a.nombre} (copia)`.slice(0, 80) })}>Duplicar</button>
                  <button className="btn btn-chico btn-secundario" disabled={ocupado} onClick={() => hacer(() => rpc("admin_encender_ad", { p_id: a.id, p_activa: !a.activa }))}>{a.activa ? "Apagar" : "Encender"}</button>
                  <button className="btn btn-chico btn-secundario" style={{ color: "var(--peligro)" }} disabled={ocupado} onClick={() => borrar(a)}>Eliminar</button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      {previa ? (
        <VentanaAd codigo={previa.codigo} formato={previa.formato} onCerrar={() => setPrevia(null)}
          onFalla={() => { setPrevia(null); avisar("Este código no llegó a mostrar nada en 4 segundos. Así, al cliente no le aparece ninguna publicidad: revisá el código y la dirección de la imagen.", "error"); }} />
      ) : null}
    </>
  );
}
