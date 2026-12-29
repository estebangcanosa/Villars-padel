"use client";

import { useCallback, useEffect, useState } from "react";
import { DIAS, horasDelDia, rpc, type Correccion } from "@/lib/admin";
import { celularLindo, fechaCortaDeInstante, pesos } from "@/lib/formato";
import { HojaCorregir, type ACorregir } from "@/components/admin/CorregirCobro";
import { avisarError, confirmar } from "@/components/Dialogos";

type MovSena = { id: string; tipo: "cobro" | "devolucion" | "uso"; monto: number; metodo: string; quien: string; creado_at: string; nota: string } & Correccion;
type Fijo = {
  id: string; dia: number; hora: string; nombre: string; celular: string; desde: string; hasta: string | null; precio: number | null;
  horarios: Horario[];
  sena: number; sena_saldo: number; sena_movimientos: MovSena[];
};
type Config = { config: { duracion_min: number; sena: number }; horarios: { dia: number; abierto: boolean; apertura: string; cierre: string }[] };
type Resultado = { creados: number; conflictos: { fecha: string; hora: string; nombre: string }[] };

type Horario = { dia: number; hora: string };
const vacio = { id: "", horarios: [{ dia: 2, hora: "" }] as Horario[], nombre: "", celular: "", desde: "", hasta: "", precio: "", sena: "" };

// "Martes y Jueves 19:30" si todos son a la misma hora; si no, "Mar 19:30 · Jue 21:00".
function describir(hs: Horario[]) {
  if (!hs.length) return "";
  const mismaHora = hs.every((h) => h.hora === hs[0].hora);
  if (mismaHora) {
    const dias = hs.map((h) => DIAS[h.dia]);
    return `${dias.length > 1 ? dias.slice(0, -1).join(", ") + " y " + dias.at(-1) : dias[0]} ${hs[0].hora}`;
  }
  return hs.map((h) => `${DIAS[h.dia].slice(0, 3)} ${h.hora}`).join(" · ");
}
const horariosDe = (f: Fijo): Horario[] => (f.horarios?.length ? f.horarios : [{ dia: f.dia, hora: f.hora.slice(0, 5) }]);
const TIPOS_SENA = { cobro: "Dejó la seña", devolucion: "Se le devolvió", uso: "Se usó (no vino)" };

export default function Fijos() {
  const [fijos, setFijos] = useState<Fijo[] | null>(null);
  const [cfg, setCfg] = useState<Config | null>(null);
  const [form, setForm] = useState<typeof vacio | null>(null);
  const [res, setRes] = useState<Resultado | null>(null);
  const [error, setError] = useState("");
  const [movSena, setMovSena] = useState<{ fijo: Fijo; tipo: "cobro" | "devolucion" } | null>(null);
  const [corrigiendo, setCorrigiendo] = useState<ACorregir | null>(null);

  const cargar = useCallback(() => {
    rpc<Fijo[]>("admin_fijos").then(setFijos);
    rpc<Config>("admin_config").then(setCfg);
  }, []);
  useEffect(cargar, [cargar]);

  const horasDe = (dia: number) => {
    const h = cfg?.horarios.find((x) => x.dia === Number(dia));
    return h && cfg ? horasDelDia(h.apertura, h.cierre, cfg.config.duracion_min) : [];
  };
  const cambiarHorario = (i: number, cambio: Partial<Horario>) =>
    form && setForm({ ...form, horarios: form.horarios.map((h, k) => (k === i ? { ...h, ...cambio } : h)) });

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setError("");
    try {
      const repetidos = new Set(form.horarios.map((h) => `${h.dia}-${h.hora}`)).size !== form.horarios.length;
      if (repetidos) throw new Error("Hay un día y horario repetido.");
      const r = await rpc<Resultado>("admin_guardar_fijo", { p: { ...form, horarios: form.horarios.map((h) => ({ dia: Number(h.dia), hora: h.hora })) } });
      setRes(r); setForm(null); cargar();
    } catch (err) { setError((err as Error).message); }
  }

  async function baja(f: Fijo) {
    const aviso = f.sena_saldo > 0
      ? `\n\nTiene ${pesos(f.sena_saldo)} de seña en garantía: si corresponde devolverla, cancelá y tocá "Devolver seña" primero. Si no, queda retenida.`
      : "";
    if (!(await confirmar({ titulo: `¿Dar de baja el fijo de ${f.nombre}?`, texto: `${describir(horariosDe(f))}. Se liberan las próximas fechas.${aviso}`, si: "Dar de baja", no: "Mantener el fijo", peligro: true }))) return;
    try { await rpc("admin_baja_fijo", { p_id: f.id }); cargar(); } catch (e) { avisarError(e); }
  }

  return (
    <>
      <div className="cabecera-admin">
        <h1>Turnos fijos</h1>
        {!form ? <button className="btn btn-chico" onClick={() => { setRes(null); setForm({ ...vacio }); }}>+ Nuevo fijo</button> : null}
      </div>
      <p className="ayuda" style={{ marginTop: -8 }}>
        Se cargan solos en la agenda para las próximas 4 semanas. Si un día no vienen, liberás esa fecha desde la Agenda.
        La <b>seña</b> queda en garantía mientras dure el fijo: cada semana pagan el turno completo. Si no vienen, desde la Agenda (“No vino”) se puede cobrar ese turno con la seña.
      </p>

      {res ? (
        <div className={res.conflictos.length ? "aviso" : "caja"} style={{ marginBottom: 16 }}>
          Se agendaron {res.creados} fechas.
          {res.conflictos.length ? (
            <> No se pudo en estas porque ya había otra reserva:
              <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                {res.conflictos.map((c) => <li key={c.fecha + c.hora}>{c.fecha.split("-").reverse().join("/")} {c.hora}</li>)}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}

      {form ? (
        <form className="caja" onSubmit={guardar} style={{ marginBottom: 20 }}>
          <h2 style={{ fontSize: 20, marginBottom: 12 }}>{form.id ? "Editar fijo" : "Nuevo turno fijo"}</h2>
          <div className="campo" style={{ marginBottom: 6 }}><label>Días y horarios</label></div>
          {form.horarios.map((h, i) => (
            <div key={i} className="fila-horario">
              <select aria-label={`Día ${i + 1}`} value={h.dia} onChange={(e) => cambiarHorario(i, { dia: Number(e.target.value), hora: "" })}>
                {DIAS.map((d, k) => <option key={d} value={k}>{d}</option>)}
              </select>
              <select aria-label={`Hora ${i + 1}`} required value={h.hora} onChange={(e) => cambiarHorario(i, { hora: e.target.value })}>
                <option value="">Hora</option>
                {horasDe(h.dia).map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
              {form.horarios.length > 1 ? (
                <button type="button" className="btn-icono" aria-label="Quitar este día"
                  onClick={() => setForm({ ...form, horarios: form.horarios.filter((_, k) => k !== i) })}>×</button>
              ) : null}
            </div>
          ))}
          <button type="button" className="link" style={{ marginBottom: 14 }}
            onClick={() => setForm({ ...form, horarios: [...form.horarios, { dia: (form.horarios.at(-1)!.dia + 2) % 7, hora: form.horarios.at(-1)!.hora }] })}>
            + Agregar otro día u horario
          </button>
          <p className="ayuda" style={{ marginTop: -6 }}>Ej. martes y jueves 19:30. Tiene una sola seña para todos sus días.</p>
          <div className="campo"><label htmlFor="f-n">Nombre</label><input id="f-n" required value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} placeholder="Ej. Juan y amigos" /></div>
          <div className="campo"><label htmlFor="f-c">Celular (WhatsApp)</label><input id="f-c" type="tel" required value={form.celular} onChange={(e) => setForm({ ...form, celular: e.target.value })} placeholder="Ej. 11 7658-5684" /></div>
          <div className="rejilla-2">
            <div className="campo"><label htmlFor="f-d">Desde</label><input id="f-d" type="date" value={form.desde} onChange={(e) => setForm({ ...form, desde: e.target.value })} /></div>
            <div className="campo"><label htmlFor="f-h">Hasta (opcional)</label><input id="f-h" type="date" value={form.hasta} onChange={(e) => setForm({ ...form, hasta: e.target.value })} /></div>
          </div>
          <div className="rejilla-2">
            <div className="campo">
              <label htmlFor="f-p">Precio especial (opcional)</label>
              <input id="f-p" type="number" inputMode="numeric" min={0} step={500} value={form.precio} onChange={(e) => setForm({ ...form, precio: e.target.value })} placeholder="Vacío = precio normal" />
            </div>
            <div className="campo">
              <label htmlFor="f-s">Seña en garantía</label>
              <input id="f-s" type="number" inputMode="numeric" min={0} step={500} value={form.sena} onChange={(e) => setForm({ ...form, sena: e.target.value })} placeholder={String(cfg?.config.sena ?? 10000)} />
              <span className="ayuda">Se paga una vez, no por turno.</span>
            </div>
          </div>
          {error ? <p className="error">{error}</p> : null}
          <div style={{ display: "flex", gap: 10 }}>
            <button className="btn">Guardar</button>
            <button type="button" className="btn btn-secundario" onClick={() => setForm(null)}>Cancelar</button>
          </div>
        </form>
      ) : null}

      {fijos === null ? <div className="esqueleto" /> : null}
      {fijos && !fijos.length && !form ? <div className="vacio">Todavía no hay turnos fijos.</div> : null}
      <div style={{ display: "grid", gap: 10 }}>
        {fijos?.map((f) => (
          <div key={f.id} className="turno-admin fijo">
            <div className="turno-admin-cabeza">
              <span className="hora">{describir(horariosDe(f))}</span>
              {f.precio != null ? <span className="mini">{pesos(f.precio)}</span> : null}
            </div>
            <div className="detalle"><b>{f.nombre}</b>{f.celular ? ` · ${celularLindo(f.celular)}` : ""}</div>
            <div className="mini">
              Desde {f.desde.split("-").reverse().join("/")}{f.hasta ? ` hasta ${f.hasta.split("-").reverse().join("/")}` : " · sin fecha de fin"}
            </div>
            <div className="mini" style={{ marginTop: 6 }}>
              {f.sena_saldo >= f.sena && f.sena > 0
                ? <span className="insignia ok">Seña en garantía {pesos(f.sena_saldo)}</span>
                : f.sena_saldo > 0
                  ? <span className="insignia pendiente">Seña {pesos(f.sena_saldo)} de {pesos(f.sena)}</span>
                  : f.sena > 0 ? <span className="insignia debe">Seña pendiente {pesos(f.sena)}</span> : <span className="insignia">Sin seña</span>}
              {f.sena_movimientos[0] ? ` Último: ${TIPOS_SENA[f.sena_movimientos[0].tipo]} ${pesos(f.sena_movimientos[0].monto)} el ${fechaCortaDeInstante(f.sena_movimientos[0].creado_at)}` : ""}
            </div>
            <div className="acciones">
              {f.sena_saldo < f.sena ? <button className="btn btn-chico" onClick={() => setMovSena({ fijo: f, tipo: "cobro" })}>Registrar seña</button> : null}
              {f.sena_saldo > 0 ? <button className="btn btn-chico btn-secundario" onClick={() => setMovSena({ fijo: f, tipo: "devolucion" })}>Devolver seña</button> : null}
              <button className="btn btn-chico btn-secundario" onClick={() => {
                setRes(null);
                setForm({ id: f.id, horarios: horariosDe(f), nombre: f.nombre, celular: f.celular, desde: f.desde, hasta: f.hasta ?? "", precio: f.precio?.toString() ?? "", sena: String(f.sena) });
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}>Editar</button>
              <button className="btn btn-chico btn-peligro" onClick={() => baja(f)}>Dar de baja</button>
            </div>
          </div>
        ))}
      </div>
      {movSena ? (
        <HojaSena {...movSena} onCerrar={() => setMovSena(null)} onListo={() => { setMovSena(null); cargar(); }}
          onCorregir={(m) => { setCorrigiendo({ ...m, tipo: "sena_fijo", detalle: movSena.fijo.nombre }); setMovSena(null); }} />
      ) : null}
      {corrigiendo ? <HojaCorregir c={corrigiendo} onCerrar={() => setCorrigiendo(null)} onListo={() => { setCorrigiendo(null); cargar(); }} /> : null}
    </>
  );
}

// Registrar que dejó la seña o devolvérsela.
function HojaSena({ fijo, tipo, onCerrar, onListo, onCorregir }: {
  fijo: Fijo; tipo: "cobro" | "devolucion"; onCerrar: () => void; onListo: () => void; onCorregir: (m: MovSena) => void;
}) {
  const sugerido = tipo === "cobro" ? Math.max(fijo.sena - fijo.sena_saldo, 0) || fijo.sena : fijo.sena_saldo;
  const [monto, setMonto] = useState(String(sugerido));
  const [metodo, setMetodo] = useState("transferencia");
  const [nota, setNota] = useState("");
  const [error, setError] = useState("");
  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    try {
      await rpc("admin_sena_fijo", { p_fijo: fijo.id, p_tipo: tipo, p_monto: Number(monto.replace(/\D/g, "")), p_metodo: metodo, p_nota: nota });
      onListo();
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <form className="hoja" onClick={(e) => e.stopPropagation()} onSubmit={guardar}>
        <div className="hoja-cabeza">
          <div>
            <h2 style={{ fontSize: 22 }}>{tipo === "cobro" ? "Registrar seña" : "Devolver seña"} · {fijo.nombre}</h2>
            <div className="ayuda" style={{ marginTop: 4 }}>
              {describir(horariosDe(fijo))} · en garantía hoy: {pesos(fijo.sena_saldo)}
            </div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <div className="campo"><label htmlFor="hs-m">{tipo === "cobro" ? "Monto que dejó" : "Monto que se devuelve"}</label><input id="hs-m" inputMode="numeric" value={monto} onChange={(e) => setMonto(e.target.value)} /></div>
        <div className="campo">
          <label>{tipo === "cobro" ? "Cómo pagó" : "Cómo se devuelve"}</label>
          <div className="segmentado" role="group" style={{ width: "fit-content" }}>
            <button type="button" aria-pressed={metodo === "transferencia"} onClick={() => setMetodo("transferencia")}>Transferencia</button>
            <button type="button" aria-pressed={metodo === "efectivo"} onClick={() => setMetodo("efectivo")}>Efectivo</button>
          </div>
        </div>
        <div className="campo"><label htmlFor="hs-n">Nota (opcional)</label><input id="hs-n" value={nota} onChange={(e) => setNota(e.target.value)} /></div>
        {fijo.sena_movimientos.length ? (
          <details style={{ marginBottom: 12 }}>
            <summary className="mini" style={{ cursor: "pointer" }}>Historial de la seña ({fijo.sena_movimientos.length})</summary>
            {fijo.sena_movimientos.map((m, i) => (
              <div key={i} className="pago">
                <span>{TIPOS_SENA[m.tipo]}<span className="mini" style={{ display: "block" }}>{fechaCortaDeInstante(m.creado_at)} · {m.quien.split("@")[0]}{m.nota ? ` · ${m.nota}` : ""}</span></span>
                <span style={{ display: "flex", gap: 14, alignItems: "center" }}>
                  {m.puede_corregir ? <button type="button" className="link" style={{ fontSize: 13 }} onClick={() => onCorregir(m)}>Corregir</button> : null}
                  <b>{m.tipo === "cobro" ? "+" : "−"}{pesos(m.monto)}</b>
                </span>
              </div>
            ))}
          </details>
        ) : null}
        {error ? <p className="error">{error}</p> : null}
        <button className="btn btn-bloque">{tipo === "cobro" ? "Guardar seña" : "Registrar devolución"}</button>
      </form>
    </div>
  );
}
