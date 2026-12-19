"use client";

import { useCallback, useEffect, useState } from "react";
import { DIAS, horasDelDia, rpc } from "@/lib/admin";
import { pesos } from "@/lib/formato";
import { avisarError, confirmar } from "@/components/Dialogos";

type Config = {
  precio_base: number; sena: number; duracion_min: number; dias_anticipacion: number; minutos_vencimiento: number;
  horas_cancelacion: number; alias: string; titular: string; whatsapp: string; aviso: string; texto_cancelacion: string;
  partido_horas_baja: number; partido_horas_limite: number; grupo_whatsapp: string;
  comision_turno: number; comision_cuenta_ausentes: boolean;
};
type Horario = { dia: number; abierto: boolean; apertura: string; cierre: string };
type Tarifa = { id: number | ""; nombre: string; dias: number[]; desde: string; hasta: string; precio: number | ""; activa: boolean };
type Todo = { config: Config; horarios: Horario[]; tarifas: Tarifa[] };

// Orden de la semana arrancando el lunes
const SEMANA = [1, 2, 3, 4, 5, 6, 0];

function useGuardado() {
  const [msj, setMsj] = useState("");
  const [error, setError] = useState("");
  async function guardar(fn: () => Promise<unknown>) {
    setMsj(""); setError("");
    try { await fn(); setMsj("Guardado ✓"); setTimeout(() => setMsj(""), 2500); }
    catch (e) { setError((e as Error).message); }
  }
  const Estado = () => <>{msj ? <p className="ok-msj">{msj}</p> : null}{error ? <p className="error">{error}</p> : null}</>;
  return { guardar, Estado };
}

export default function Configuracion() {
  const [todo, setTodo] = useState<Todo | null>(null);
  const cargar = useCallback(() => { rpc<Todo>("admin_config").then(setTodo).catch(avisarError); }, []);
  useEffect(cargar, [cargar]);

  if (!todo) return <div className="esqueleto" style={{ height: 400 }} />;
  return (
    <>
      <div className="cabecera-admin"><h1>Precios y horarios</h1></div>
      <PrecioYSena config={todo.config} onCambio={cargar} />
      <Tarifas tarifas={todo.tarifas} onCambio={cargar} />
      <Horarios horarios={todo.horarios} duracion={todo.config.duracion_min} onCambio={cargar} />
      <Reglas config={todo.config} onCambio={cargar} />
      <PagoYTextos config={todo.config} onCambio={cargar} />
      <ReglasPartidos config={todo.config} onCambio={cargar} />
      <Comision config={todo.config} onCambio={cargar} />
    </>
  );
}

function CampoNum({ id, label, valor, onChange, ayuda, paso = 1 }: { id: string; label: string; valor: number; onChange: (n: number) => void; ayuda?: string; paso?: number }) {
  return (
    <div className="campo">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="number" inputMode="numeric" min={0} step={paso} value={valor} onChange={(e) => onChange(Number(e.target.value))} />
      {ayuda ? <span className="ayuda">{ayuda}</span> : null}
    </div>
  );
}

function PrecioYSena({ config, onCambio }: { config: Config; onCambio: () => void }) {
  const [c, setC] = useState(config);
  const { guardar, Estado } = useGuardado();
  return (
    <section className="seccion">
      <h2>Precio y seña</h2>
      <div className="caja">
        <div className="rejilla-2">
          <CampoNum id="precio" label="Precio del turno" valor={c.precio_base} paso={500} onChange={(n) => setC({ ...c, precio_base: n })} />
          <CampoNum id="sena" label="Seña" valor={c.sena} paso={500} onChange={(n) => setC({ ...c, sena: n })} ayuda="0 = se paga todo por transferencia" />
        </div>
        <button className="btn btn-chico" onClick={() => guardar(async () => { await rpc("admin_guardar_config", { p: { precio_base: c.precio_base, sena: c.sena } }); onCambio(); })}>Guardar</button>
        <Estado />
      </div>
    </section>
  );
}

function Tarifas({ tarifas, onCambio }: { tarifas: Tarifa[]; onCambio: () => void }) {
  const [form, setForm] = useState<Tarifa | null>(null);
  const { guardar, Estado } = useGuardado();
  const nueva: Tarifa = { id: "", nombre: "", dias: [0, 1, 2, 3, 4, 5, 6], desde: "19:30", hasta: "00:00", precio: "", activa: true };

  return (
    <section className="seccion">
      <h2>Tarifas especiales</h2>
      <p className="ayuda" style={{ marginTop: 0 }}>
        Para cobrar distinto según el día o el horario (ej. nocturno, fin de semana). Se fija en la hora de inicio del turno.
        Si dos tarifas se pisan, vale la de más arriba.
      </p>
      <div style={{ display: "grid", gap: 10 }}>
        {tarifas.map((t) => (
          <div key={t.id} className="caja" style={{ opacity: t.activa ? 1 : 0.55 }}>
            <div className="fila"><b>{t.nombre}{t.activa ? "" : " (pausada)"}</b><b>{pesos(Number(t.precio))}</b></div>
            <div className="mini">
              {t.dias.length === 7 ? "Todos los días" : SEMANA.filter((d) => t.dias.includes(d)).map((d) => DIAS[d].slice(0, 3)).join(", ")}
              {" · "}de {t.desde.slice(0, 5)} a {t.hasta.slice(0, 5) === "00:00" ? "cierre" : t.hasta.slice(0, 5)}
            </div>
            <div className="acciones" style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn btn-chico btn-secundario" onClick={() => setForm({ ...t, desde: t.desde.slice(0, 5), hasta: t.hasta.slice(0, 5) })}>Editar</button>
              <button className="btn btn-chico btn-peligro" onClick={async () => (await confirmar({ titulo: `¿Borrar la tarifa "${t.nombre}"?`, si: "Borrar tarifa", no: "No borrar", peligro: true })) && guardar(async () => { await rpc("admin_borrar_tarifa", { p_id: t.id }); onCambio(); })}>Borrar</button>
            </div>
          </div>
        ))}
        {!tarifas.length && !form ? <div className="vacio" style={{ padding: 16 }}>Sin tarifas especiales: todos los turnos valen el precio de arriba.</div> : null}
      </div>

      {form ? (
        <form className="caja" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); guardar(async () => { await rpc("admin_guardar_tarifa", { p: form }); setForm(null); onCambio(); }); }}>
          <div className="campo"><label htmlFor="t-n">Nombre</label><input id="t-n" required value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} placeholder="Ej. Nocturno" /></div>
          <div className="campo">
            <label>Días</label>
            <div className="dias-check">
              {SEMANA.map((d) => (
                <label key={d}>
                  <input type="checkbox" checked={form.dias.includes(d)} onChange={(e) => setForm({ ...form, dias: e.target.checked ? [...form.dias, d] : form.dias.filter((x) => x !== d) })} />
                  {DIAS[d].slice(0, 3)}
                </label>
              ))}
            </div>
          </div>
          <div className="rejilla-2">
            <div className="campo"><label htmlFor="t-d">Turnos que empiezan desde</label><input id="t-d" type="time" required value={form.desde} onChange={(e) => setForm({ ...form, desde: e.target.value })} /></div>
            <div className="campo"><label htmlFor="t-h">hasta (00:00 = cierre)</label><input id="t-h" type="time" required value={form.hasta} onChange={(e) => setForm({ ...form, hasta: e.target.value })} /></div>
          </div>
          <div className="campo"><label htmlFor="t-p">Precio</label><input id="t-p" type="number" min={0} step={500} required value={form.precio} onChange={(e) => setForm({ ...form, precio: e.target.value === "" ? "" : Number(e.target.value) })} /></div>
          <label style={{ display: "flex", gap: 8, marginBottom: 14 }}><input type="checkbox" checked={form.activa} onChange={(e) => setForm({ ...form, activa: e.target.checked })} /> Activa</label>
          <div style={{ display: "flex", gap: 10 }}>
            <button className="btn btn-chico">Guardar tarifa</button>
            <button type="button" className="btn btn-chico btn-secundario" onClick={() => setForm(null)}>Cancelar</button>
          </div>
        </form>
      ) : (
        <button className="btn btn-chico btn-secundario" style={{ marginTop: 12 }} onClick={() => setForm(nueva)}>+ Nueva tarifa</button>
      )}
      <Estado />
    </section>
  );
}

function Horarios({ horarios, duracion, onCambio }: { horarios: Horario[]; duracion: number; onCambio: () => void }) {
  const [h, setH] = useState(horarios.map((x) => ({ ...x, apertura: x.apertura.slice(0, 5), cierre: x.cierre.slice(0, 5) })));
  const { guardar, Estado } = useGuardado();
  const cambiar = (dia: number, cambio: Partial<Horario>) => setH(h.map((x) => (x.dia === dia ? { ...x, ...cambio } : x)));

  return (
    <section className="seccion">
      <h2>Horarios</h2>
      <p className="ayuda" style={{ marginTop: 0 }}>Cierre 00:00 = medianoche. Los turnos ya reservados no se mueven.</p>
      <div className="caja">
        {SEMANA.map((dia) => {
          const x = h.find((y) => y.dia === dia)!;
          const horas = x.abierto ? horasDelDia(x.apertura, x.cierre, duracion) : [];
          return (
            <div key={dia} className="horario-fila">
              <label>
                <input type="checkbox" checked={x.abierto} onChange={(e) => cambiar(dia, { abierto: e.target.checked })} />
                <span>
                  <b>{DIAS[dia]}</b>
                  <span className="mini" style={{ display: "block" }}>
                    {x.abierto ? `${horas.length} turnos · último ${horas.at(-1) ?? "-"}` : "Cerrado"}
                  </span>
                </span>
              </label>
              <input type="time" aria-label={`Apertura ${DIAS[dia]}`} value={x.apertura} disabled={!x.abierto} onChange={(e) => cambiar(dia, { apertura: e.target.value })} />
              <input type="time" aria-label={`Cierre ${DIAS[dia]}`} value={x.cierre} disabled={!x.abierto} onChange={(e) => cambiar(dia, { cierre: e.target.value })} />
            </div>
          );
        })}
        <button className="btn btn-chico" style={{ marginTop: 14 }} onClick={() => guardar(async () => { await rpc("admin_guardar_horarios", { p: h }); onCambio(); })}>Guardar horarios</button>
        <Estado />
      </div>
    </section>
  );
}

function Reglas({ config, onCambio }: { config: Config; onCambio: () => void }) {
  const [c, setC] = useState(config);
  const { guardar, Estado } = useGuardado();
  return (
    <section className="seccion">
      <h2>Reglas de reserva</h2>
      <div className="caja">
        <div className="rejilla-2">
          <CampoNum id="dur" label="Duración del turno (min)" valor={c.duracion_min} paso={15} onChange={(n) => setC({ ...c, duracion_min: n })} />
          <CampoNum id="anti" label="Días para reservar" valor={c.dias_anticipacion} onChange={(n) => setC({ ...c, dias_anticipacion: n })} ayuda="Además de hoy" />
          <CampoNum id="venc" label="Minutos para pagar" valor={c.minutos_vencimiento} onChange={(n) => setC({ ...c, minutos_vencimiento: n })} ayuda="Después se libera solo" />
          <CampoNum id="canc" label="Horas mínimas para cancelar" valor={c.horas_cancelacion} onChange={(n) => setC({ ...c, horas_cancelacion: n })} />
        </div>
        <button className="btn btn-chico" onClick={() => guardar(async () => {
          await rpc("admin_guardar_config", { p: { duracion_min: c.duracion_min, dias_anticipacion: c.dias_anticipacion, minutos_vencimiento: c.minutos_vencimiento, horas_cancelacion: c.horas_cancelacion } });
          onCambio();
        })}>Guardar</button>
        <Estado />
      </div>
    </section>
  );
}

function PagoYTextos({ config, onCambio }: { config: Config; onCambio: () => void }) {
  const [c, setC] = useState(config);
  const { guardar, Estado } = useGuardado();
  return (
    <section className="seccion">
      <h2>Datos de pago y textos</h2>
      <div className="caja">
        <div className="campo"><label htmlFor="alias">Alias</label><input id="alias" value={c.alias} onChange={(e) => setC({ ...c, alias: e.target.value })} /></div>
        <div className="campo"><label htmlFor="tit">Titular</label><input id="tit" value={c.titular} onChange={(e) => setC({ ...c, titular: e.target.value })} /></div>
        <div className="campo">
          <label htmlFor="wa">WhatsApp que recibe los comprobantes</label>
          <input id="wa" type="tel" value={c.whatsapp} onChange={(e) => setC({ ...c, whatsapp: e.target.value })} />
          <span className="ayuda">Con 549 adelante, sin el 15. Ej. 5491176585684</span>
        </div>
        <div className="campo">
          <label htmlFor="aviso">Cartel arriba de los turnos</label>
          <input id="aviso" value={c.aviso} onChange={(e) => setC({ ...c, aviso: e.target.value })} placeholder="Ej. Hoy llueve: suspendemos los turnos de la tarde." />
          <span className="ayuda">Vacío = no se muestra nada.</span>
        </div>
        <div className="campo">
          <label htmlFor="tc">Texto al cancelar un turno pagado</label>
          <textarea id="tc" rows={3} value={c.texto_cancelacion} onChange={(e) => setC({ ...c, texto_cancelacion: e.target.value })} />
        </div>
        <button className="btn btn-chico" onClick={() => guardar(async () => {
          await rpc("admin_guardar_config", { p: { alias: c.alias, titular: c.titular, whatsapp: c.whatsapp, aviso: c.aviso, texto_cancelacion: c.texto_cancelacion } });
          onCambio();
        })}>Guardar</button>
        <Estado />
      </div>
    </section>
  );
}

function ReglasPartidos({ config, onCambio }: { config: Config; onCambio: () => void }) {
  const [c, setC] = useState(config);
  const { guardar, Estado } = useGuardado();
  return (
    <section className="seccion">
      <h2>Partidos (Falta 1)</h2>
      <div className="caja">
        <div className="rejilla-2">
          <CampoNum id="pbaja" label="Horas antes para bajarse" valor={c.partido_horas_baja} onChange={(n) => setC({ ...c, partido_horas_baja: n })} ayuda="Si ya son 4. Si falta gente se pueden bajar siempre." />
          <CampoNum id="plim" label="Horas antes para liberar" valor={c.partido_horas_limite} onChange={(n) => setC({ ...c, partido_horas_limite: n })} ayuda="Si no se completaron los 4, el turno se libera solo." />
        </div>
        <div className="campo">
          <label htmlFor="grupo">Link de invitación al grupo de WhatsApp “Falta 1”</label>
          <input id="grupo" value={c.grupo_whatsapp} onChange={(e) => setC({ ...c, grupo_whatsapp: e.target.value })} placeholder="https://chat.whatsapp.com/…" />
          <span className="ayuda">En WhatsApp: grupo → Invitar al grupo mediante enlace → Copiar. Vacío = sólo el botón de compartir.</span>
        </div>
        <button className="btn btn-chico" onClick={() => guardar(async () => {
          await rpc("admin_guardar_config", { p: { partido_horas_baja: c.partido_horas_baja, partido_horas_limite: c.partido_horas_limite, grupo_whatsapp: c.grupo_whatsapp } });
          onCambio();
        })}>Guardar</button>
        <Estado />
      </div>
    </section>
  );
}

// Comisión de la empleada por turno efectivo (ver Números → Comisiones). Las semanas ya cerradas no cambian.
function Comision({ config, onCambio }: { config: Config; onCambio: () => void }) {
  const [c, setC] = useState(config);
  const { guardar, Estado } = useGuardado();
  return (
    <section className="seccion">
      <h2>Comisión de la empleada</h2>
      <div className="caja">
        <CampoNum id="comision" label="Comisión por turno efectivo" valor={c.comision_turno} paso={100} onChange={(n) => setC({ ...c, comision_turno: n })}
          ayuda="Turnos de clientes, fijos y partidos confirmados y ya terminados. 0 = sin comisión. Las semanas ya cerradas no cambian." />
        <label style={{ display: "flex", gap: 8, marginBottom: 14 }}>
          <input type="checkbox" checked={c.comision_cuenta_ausentes} onChange={(e) => setC({ ...c, comision_cuenta_ausentes: e.target.checked })} />
          También cuentan los turnos en que el cliente no vino (ausente)
        </label>
        <button className="btn btn-chico" onClick={() => guardar(async () => {
          await rpc("admin_guardar_config", { p: { comision_turno: c.comision_turno, comision_cuenta_ausentes: c.comision_cuenta_ausentes } });
          onCambio();
        })}>Guardar</button>
        <Estado />
      </div>
    </section>
  );
}
