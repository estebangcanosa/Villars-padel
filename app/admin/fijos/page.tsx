"use client";

import { useCallback, useEffect, useState } from "react";
import { DIAS, horasDelDia, rpc } from "@/lib/admin";
import { celularLindo, pesos } from "@/lib/formato";

type Fijo = { id: string; dia: number; hora: string; nombre: string; celular: string; desde: string; hasta: string | null; precio: number | null };
type Config = { config: { duracion_min: number }; horarios: { dia: number; abierto: boolean; apertura: string; cierre: string }[] };
type Resultado = { creados: number; conflictos: { fecha: string; hora: string; nombre: string }[] };

const vacio = { id: "", dia: 2, hora: "", nombre: "", celular: "", desde: "", hasta: "", precio: "" };

export default function Fijos() {
  const [fijos, setFijos] = useState<Fijo[] | null>(null);
  const [cfg, setCfg] = useState<Config | null>(null);
  const [form, setForm] = useState<typeof vacio | null>(null);
  const [res, setRes] = useState<Resultado | null>(null);
  const [error, setError] = useState("");

  const cargar = useCallback(() => {
    rpc<Fijo[]>("admin_fijos").then(setFijos);
    rpc<Config>("admin_config").then(setCfg);
  }, []);
  useEffect(cargar, [cargar]);

  const horario = cfg?.horarios.find((h) => h.dia === Number(form?.dia));
  const horas = horario && cfg ? horasDelDia(horario.apertura, horario.cierre, cfg.config.duracion_min) : [];

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setError("");
    try {
      const r = await rpc<Resultado>("admin_guardar_fijo", { p: { ...form, dia: Number(form.dia) } });
      setRes(r); setForm(null); cargar();
    } catch (err) { setError((err as Error).message); }
  }

  async function baja(f: Fijo) {
    if (!confirm(`¿Dar de baja el fijo de ${f.nombre} (${DIAS[f.dia]} ${f.hora.slice(0, 5)})? Se liberan las próximas fechas.`)) return;
    try { await rpc("admin_baja_fijo", { p_id: f.id }); cargar(); } catch (e) { alert((e as Error).message); }
  }

  return (
    <>
      <div className="cabecera-admin">
        <h1>Turnos fijos</h1>
        {!form ? <button className="btn btn-chico" onClick={() => { setRes(null); setForm({ ...vacio }); }}>+ Nuevo fijo</button> : null}
      </div>
      <p className="ayuda" style={{ marginTop: -8 }}>
        Se cargan solos en la agenda para las próximas 4 semanas. Si un día no vienen, liberás esa fecha desde la Agenda.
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
          <div className="rejilla-2">
            <div className="campo">
              <label htmlFor="f-dia">Día</label>
              <select id="f-dia" value={form.dia} onChange={(e) => setForm({ ...form, dia: Number(e.target.value), hora: "" })}>
                {DIAS.map((d, i) => <option key={d} value={i}>{d}</option>)}
              </select>
            </div>
            <div className="campo">
              <label htmlFor="f-hora">Hora</label>
              <select id="f-hora" required value={form.hora} onChange={(e) => setForm({ ...form, hora: e.target.value })}>
                <option value="">Elegí</option>
                {horas.map((h) => <option key={h} value={h}>{h}</option>)}
              </select>
            </div>
          </div>
          <div className="campo"><label htmlFor="f-n">Nombre</label><input id="f-n" required value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} placeholder="Ej. Juan y amigos" /></div>
          <div className="campo"><label htmlFor="f-c">Celular (WhatsApp)</label><input id="f-c" type="tel" required value={form.celular} onChange={(e) => setForm({ ...form, celular: e.target.value })} placeholder="Ej. 11 7658-5684" /></div>
          <div className="rejilla-2">
            <div className="campo"><label htmlFor="f-d">Desde</label><input id="f-d" type="date" value={form.desde} onChange={(e) => setForm({ ...form, desde: e.target.value })} /></div>
            <div className="campo"><label htmlFor="f-h">Hasta (opcional)</label><input id="f-h" type="date" value={form.hasta} onChange={(e) => setForm({ ...form, hasta: e.target.value })} /></div>
          </div>
          <div className="campo">
            <label htmlFor="f-p">Precio especial (opcional)</label>
            <input id="f-p" type="number" inputMode="numeric" min={0} step={500} value={form.precio} onChange={(e) => setForm({ ...form, precio: e.target.value })} placeholder="Vacío = precio normal" />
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
              <span className="hora">{DIAS[f.dia]} {f.hora.slice(0, 5)}</span>
              {f.precio != null ? <span className="mini">{pesos(f.precio)}</span> : null}
            </div>
            <div className="detalle"><b>{f.nombre}</b>{f.celular ? ` · ${celularLindo(f.celular)}` : ""}</div>
            <div className="mini">
              Desde {f.desde.split("-").reverse().join("/")}{f.hasta ? ` hasta ${f.hasta.split("-").reverse().join("/")}` : " · sin fecha de fin"}
            </div>
            <div className="acciones">
              <button className="btn btn-chico btn-secundario" onClick={() => {
                setRes(null);
                setForm({ id: f.id, dia: f.dia, hora: f.hora.slice(0, 5), nombre: f.nombre, celular: f.celular, desde: f.desde, hasta: f.hasta ?? "", precio: f.precio?.toString() ?? "" });
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}>Editar</button>
              <button className="btn btn-chico btn-peligro" onClick={() => baja(f)}>Dar de baja</button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
