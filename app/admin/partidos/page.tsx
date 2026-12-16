"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { rpc, waCliente } from "@/lib/admin";
import { celularLindo, diaCorto, fechaCortaDeInstante, fechaLarga, horaDeInstante, numeroDia, pesos, sumarDias, Turno } from "@/lib/formato";
import { ESTADOS_PARTIDO, faltan, ganadores, Genero, generoTexto, nivelTexto, Partido, rangoNiveles, textoResultado } from "@/lib/partidos";
import Compartir from "@/components/partidos/Compartir";
import FormResultado from "@/components/partidos/FormResultado";
import { SelectorGenero, SelectorNivel } from "@/components/partidos/PerfilJugador";
import { avisarError, confirmar } from "@/components/Dialogos";

type JugadorAdmin = {
  user_id: string; nombre: string; email: string; celular: string; nivel: number; sexo: "hombre" | "mujer" | null;
  nivel_verificado: number | null; calificaciones: number; partidos: number; creado_at: string;
};

export default function PaginaPartidos() {
  return <Suspense fallback={<div className="esqueleto" style={{ height: 300 }} />}><Partidos /></Suspense>;
}

function Partidos() {
  const [vista, setVista] = useState<"partidos" | "jugadores">("partidos");
  return (
    <>
      <div className="cabecera-admin">
        <h1>Partidos</h1>
        <div className="segmentado" role="group" aria-label="Vista">
          <button aria-pressed={vista === "partidos"} onClick={() => setVista("partidos")}>Partidos</button>
          <button aria-pressed={vista === "jugadores"} onClick={() => setVista("jugadores")}>Jugadores</button>
        </div>
      </div>
      {vista === "partidos" ? <ListaPartidos /> : <Jugadores />}
    </>
  );
}

/* ------------------------------ PARTIDOS ------------------------------ */

function ListaPartidos() {
  const param = useSearchParams().get("fecha");
  const [hoy, setHoy] = useState("");
  const [desde, setDesde] = useState("");
  const [lista, setLista] = useState<Partido[] | null>(null);
  const [error, setError] = useState("");
  const [creando, setCreando] = useState(false);
  const [grupo, setGrupo] = useState("");

  useEffect(() => {
    rpc<{ hoy: string; grupo_whatsapp?: string }>("info_publica").then((i) => { setHoy(i.hoy); setDesde(param || i.hoy); setGrupo(i.grupo_whatsapp ?? ""); });
  }, [param]);

  const cargar = useCallback(async () => {
    if (!desde) return;
    try { setLista(await rpc<Partido[]>("admin_partidos", { p_desde: desde, p_hasta: sumarDias(desde, 6) })); setError(""); }
    catch (e) { setError((e as Error).message); }
  }, [desde]);

  useEffect(() => {
    setLista(null);
    cargar();
    const t = setInterval(cargar, 30_000);
    return () => clearInterval(t);
  }, [cargar]);

  async function hacer(fn: () => Promise<unknown>) {
    try { await fn(); } catch (e) { avisarError(e); }
    cargar();
  }

  if (!desde) return <div className="esqueleto" style={{ height: 300 }} />;
  const activos = (lista ?? []).filter((p) => ["abierto", "confirmado"].includes(p.estado)).length;

  return (
    <>
      <div className="navegar-fecha">
        <button className="btn-icono" aria-label="Semana anterior" onClick={() => setDesde(sumarDias(desde, -7))}>‹</button>
        <div className="actual">
          {diaCorto(desde)} {numeroDia(desde)} al {diaCorto(sumarDias(desde, 6))} {numeroDia(sumarDias(desde, 6))}
          {desde !== hoy ? <div><button className="link" style={{ fontSize: 13 }} onClick={() => setDesde(hoy)}>Volver a hoy</button></div> : null}
        </div>
        <button className="btn-icono" aria-label="Semana siguiente" onClick={() => setDesde(sumarDias(desde, 7))}>›</button>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, margin: "4px 0 12px" }}>
        <span className="mini">{lista ? `${lista.length} partidos · ${activos} activos` : ""}</span>
        <button className="btn btn-chico btn-azul" onClick={() => setCreando(true)}>+ Armar partido</button>
      </div>
      {error ? <div className="vacio">{error}</div> : null}
      {lista === null && !error ? <div className="esqueleto" style={{ height: 200 }} /> : null}
      {lista && !lista.length ? <div className="vacio">No hay partidos esta semana.</div> : null}
      <div style={{ display: "grid", gap: 10 }}>
        {(lista ?? []).map((p) => <TarjetaAdmin key={p.id} p={p} grupo={grupo} hacer={hacer} />)}
      </div>
      {creando ? <HojaCrear hoy={hoy} grupo={grupo} onCerrar={() => { setCreando(false); cargar(); }} /> : null}
    </>
  );
}

function TarjetaAdmin({ p, grupo, hacer }: { p: Partido; grupo: string; hacer: (fn: () => Promise<unknown>) => void }) {
  const [agregando, setAgregando] = useState(false);
  const [compartiendo, setCompartiendo] = useState(false);
  const [resultado, setResultado] = useState(false);
  const e = ESTADOS_PARTIDO[p.estado];
  const activo = ["abierto", "confirmado"].includes(p.estado);
  const empezo = new Date(p.inicio).getTime() <= Date.now();
  const link = typeof window !== "undefined" ? `${location.origin}/partidos/${p.codigo}` : "";
  const clase = p.estado === "abierto" ? "pendiente" : activo || p.estado === "jugado" ? "partido" : "pasado";

  return (
    <div className={`turno-admin ${clase}`}>
      <div className="turno-admin-cabeza">
        <span className="hora">
          {fechaCortaDeInstante(p.inicio)} {horaDeInstante(p.inicio)}
        </span>
        <span className={`insignia ${e.clase}`}>{p.estado === "abierto" ? `Faltan ${faltan(p)}` : e.texto}</span>
      </div>
      <div className="mini" style={{ marginTop: 4 }}>
        {rangoNiveles(p.nivel_min, p.nivel_max)} · {generoTexto(p.genero)} · Turno {pesos(p.precio)}
        {p.cobrado ? ` · cobrado ${pesos(p.cobrado)}` : ""}
        {p.creado_por ? "" : " · lo armó el club"}
        {" · "}<a href={link} target="_blank" rel="noopener" style={{ color: "var(--lima)" }}>Ver página</a>
      </div>
      {p.nota ? <div className="mini" style={{ marginTop: 2 }}>📝 {p.nota}</div> : null}

      <div className="lista-pagos" style={{ marginTop: 8 }}>
        {p.jugadores.map((j) => {
          const wa = waCliente(j.celular ?? "");
          return (
            <div key={j.user_id} className="pago">
              <span>
                <b>{j.nombre}</b> · {nivelTexto(j.nivel)}{j.verificado ? " ✓" : ""}{p.ganador && p.ganador === j.equipo ? " 🏆" : ""}
                {j.celular ? <> · {wa ? <a href={wa} target="_blank" rel="noopener">{celularLindo(j.celular)}</a> : j.celular}</> : null}
              </span>
              {activo ? (
                <button className="link" style={{ color: "var(--peligro)", fontSize: 13 }} onClick={async () => {
                  if (await confirmar({ titulo: `¿Sacar a ${j.nombre} del partido?`, texto: "Su lugar queda libre para otro jugador.", si: "Sacar del partido", no: "Dejarlo anotado", peligro: true })) hacer(() => rpc("admin_partido_quitar", { p_partido: p.id, p_user: j.user_id }));
                }}>Sacar</button>
              ) : null}
            </div>
          );
        })}
        {!p.jugadores.length ? <div className="mini" style={{ padding: "8px 0" }}>Todavía no hay anotados.</div> : null}
      </div>
      {p.sets ? <div className="mini" style={{ marginTop: 6 }}>Ganaron {ganadores(p)}: <b>{textoResultado(p)}</b>{p.resultado_por ? ` · cargó ${p.resultado_por.split("@")[0]}` : ""}</div> : null}

      <div className="acciones">
        {p.estado === "abierto" && !empezo && faltan(p) > 0 ? (
          <button className="btn btn-chico btn-whatsapp" onClick={() => setCompartiendo(true)}>Compartir en Falta 1</button>
        ) : null}
        {activo && !empezo && p.jugadores.length < 4 ? <button className="btn btn-chico" onClick={() => setAgregando(true)}>+ Anotar jugador</button> : null}
        {p.estado === "abierto" && p.jugadores.length >= 2 ? (
          <button className="btn btn-chico btn-secundario" onClick={async () => {
            if (await confirmar({ titulo: `¿Confirmar el turno con ${p.jugadores.length} jugadores?`, texto: "Queda confirmado y ya no se libera solo si no se completa.", si: "Confirmar turno", no: "Seguir esperando" })) hacer(() => rpc("admin_confirmar", { p_id: p.reserva_id }));
          }}>Confirmar igual</button>
        ) : null}
        {p.estado === "jugado" && p.jugadores.length === 4 ? (
          <button className="btn btn-chico btn-secundario" onClick={() => setResultado(!resultado)}>{p.sets ? "Corregir resultado" : "Cargar resultado"}</button>
        ) : null}
        {p.sets ? (
          <button className="btn btn-chico btn-secundario" onClick={async () => {
            if (await confirmar({ titulo: "¿Borrar el resultado?", texto: "Deja de contar para el ranking.", si: "Borrar resultado", no: "Dejar el resultado", peligro: true })) hacer(() => rpc("admin_borrar_resultado", { p_partido: p.id }));
          }}>Borrar resultado</button>
        ) : null}
        {activo ? (
          <button className="btn btn-chico btn-peligro" onClick={async () => {
            const txt = `Se libera el turno.${p.cobrado ? ` Lo cobrado (${pesos(p.cobrado)}) queda retenido: para devolverlo, cancelalo desde la Agenda.` : ""} Avisales a los jugadores por WhatsApp.`;
            if (await confirmar({ titulo: "¿Cancelar el partido?", texto: txt, si: "Cancelar partido y liberar turno", no: "No cancelar", peligro: true })) hacer(() => rpc("admin_cancelar", { p_id: p.reserva_id }));
          }}>Cancelar partido</button>
        ) : null}
      </div>

      {resultado ? (
        <div className="caja" style={{ marginTop: 10 }}>
          <FormResultado p={p} onListo={() => { setResultado(false); hacer(async () => {}); }} />
        </div>
      ) : null}
      {compartiendo ? <HojaCompartir p={p} grupo={grupo} onCerrar={() => setCompartiendo(false)} /> : null}
      {agregando ? <HojaAgregar p={p} onCerrar={() => setAgregando(false)} onListo={() => { setAgregando(false); hacer(async () => {}); }} /> : null}
    </div>
  );
}

function HojaAgregar({ p, onCerrar, onListo }: { p: Partido; onCerrar: () => void; onListo: () => void }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<JugadorAdmin[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    const t = setTimeout(() => {
      if (q.trim().length < 2) return setRes([]);
      rpc<JugadorAdmin[]>("admin_jugadores", { p_texto: q }).then((r) => setRes(r.slice(0, 15))).catch((e) => setError(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  async function anotar(j: JugadorAdmin) {
    try { await rpc("admin_partido_agregar", { p_partido: p.id, p_user: j.user_id }); onListo(); }
    catch (e) { setError((e as Error).message); }
  }

  const anotados = new Set(p.jugadores.map((j) => j.user_id));
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="t-agregar">
        <div className="hoja-cabeza">
          <h2 id="t-agregar" style={{ fontSize: 22 }}>Anotar jugador</h2>
          <button className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <p className="ayuda" style={{ marginTop: -8 }}>Tiene que tener cuenta en la web. El club puede anotar a cualquier categoría.</p>
        <div className="campo">
          <label htmlFor="buscar-j">Buscar por nombre, email o celular</label>
          <input id="buscar-j" autoFocus value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {error ? <p className="error">{error}</p> : null}
        <div style={{ display: "grid", gap: 6 }}>
          {res.map((j) => (
            <button key={j.user_id} className="turno" style={{ textAlign: "left" }} disabled={anotados.has(j.user_id)} onClick={() => anotar(j)}>
              <span>
                <b>{j.nombre}</b> · {nivelTexto(j.nivel_verificado ?? j.nivel)}
                <span className="mini" style={{ display: "block" }}>{j.email} · {celularLindo(j.celular)}</span>
              </span>
              <span className="mini">{anotados.has(j.user_id) ? "Ya está" : "Anotar"}</span>
            </button>
          ))}
          {q.trim().length >= 2 && !res.length ? <p className="mini">No hay jugadores con ese dato.</p> : null}
        </div>
      </div>
    </div>
  );
}

// Mensaje armado para el grupo Falta 1 (el mismo que ven los jugadores)
function HojaCompartir({ p, grupo, titulo, onCerrar }: { p: Partido; grupo: string; titulo?: string; onCerrar: () => void }) {
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="t-compartir">
        <div className="hoja-cabeza">
          <div>
            <h2 id="t-compartir" style={{ fontSize: 22 }}>{titulo ?? "Compartir partido"}</h2>
            <div className="ayuda">{fechaCortaDeInstante(p.inicio)} {horaDeInstante(p.inicio)} · {generoTexto(p.genero)}</div>
          </div>
          <button className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <Compartir p={p} grupo={grupo} />
        <button className="btn btn-bloque btn-secundario" style={{ marginTop: 12 }} onClick={onCerrar}>Listo</button>
      </div>
    </div>
  );
}

function HojaCrear({ hoy, grupo, onCerrar }: { hoy: string; grupo: string; onCerrar: () => void }) {
  const [creado, setCreado] = useState<Partido | null>(null);
  const [fecha, setFecha] = useState(hoy);
  const [turnos, setTurnos] = useState<Turno[]>([]);
  const [inicio, setInicio] = useState("");
  const [desde, setDesde] = useState<number | "">("");
  const [hasta, setHasta] = useState<number | "">("");
  const [nota, setNota] = useState("");
  const [genero, setGenero] = useState<Genero>("indistinto");
  const [error, setError] = useState("");

  useEffect(() => {
    setInicio("");
    rpc<Turno[]>("turnos_del_dia", { p_fecha: fecha }).then((t) => setTurnos(t.filter((x) => x.estado === "libre"))).catch(() => setTurnos([]));
  }, [fecha]);

  async function crear(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!inicio) return setError("Elegí un horario libre.");
    try {
      const codigo = await rpc<string>("admin_crear_partido", { p_inicio: inicio, p_nivel_min: hasta || null, p_nivel_max: desde || null, p_nota: nota, p_genero: genero });
      setCreado(await rpc<Partido>("ver_partido", { p_codigo: codigo }));
    } catch (err) { setError((err as Error).message); }
  }

  if (creado) return <HojaCompartir p={creado} grupo={grupo} titulo="¡Partido creado! Compartilo" onCerrar={onCerrar} />;

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="t-crear">
        <div className="hoja-cabeza">
          <div>
            <h2 id="t-crear" style={{ fontSize: 22 }}>Armar partido</h2>
            <div className="ayuda">Queda abierto para que se anoten desde la web. Compartí el link en el grupo.</div>
          </div>
          <button className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <form onSubmit={crear}>
          <div className="campo">
            <label htmlFor="cp-fecha">Día</label>
            <input id="cp-fecha" type="date" min={hoy} value={fecha} onChange={(e) => setFecha(e.target.value)} />
            <span className="ayuda">{fechaLarga(fecha)}</span>
          </div>
          <div className="campo">
            <label htmlFor="cp-hora">Horario libre</label>
            <select id="cp-hora" value={inicio} onChange={(e) => setInicio(e.target.value)}>
              <option value="">{turnos.length ? "Elegí" : "No hay turnos libres"}</option>
              {turnos.map((t) => <option key={t.inicio} value={t.inicio}>{t.hora} a {t.hora_fin} · {pesos(t.precio)}</option>)}
            </select>
          </div>
          <div className="campo">
            <label>Categorías</label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <div><label htmlFor="cp-desde" className="mini">Desde</label><SelectorNivel id="cp-desde" valor={desde} onCambio={setDesde} vacio="Cualquiera" /></div>
              <div><label htmlFor="cp-hasta" className="mini">Hasta</label><SelectorNivel id="cp-hasta" valor={hasta} onCambio={setHasta} vacio="Cualquiera" /></div>
            </div>
          </div>
          <div className="campo">
            <label>¿Quiénes juegan?</label>
            <div><SelectorGenero valor={genero} onCambio={setGenero} /></div>
          </div>
          <div className="campo">
            <label htmlFor="cp-nota">Nota (opcional)</label>
            <input id="cp-nota" maxLength={200} value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Ej. Cancha abierta: vení y rotamos" />
          </div>
          {error ? <p className="error" role="alert">{error}</p> : null}
          <button className="btn btn-bloque">Crear partido</button>
        </form>
      </div>
    </div>
  );
}

/* ------------------------------ JUGADORES ------------------------------ */

function Jugadores() {
  const [q, setQ] = useState("");
  const [lista, setLista] = useState<JugadorAdmin[] | null>(null);
  const [error, setError] = useState("");

  const cargar = useCallback(() => {
    rpc<JugadorAdmin[]>("admin_jugadores", { p_texto: q }).then(setLista).catch((e) => setError(e.message));
  }, [q]);
  useEffect(() => { const t = setTimeout(cargar, 250); return () => clearTimeout(t); }, [cargar]);

  async function cambiar(j: JugadorAdmin, n: number | "") {
    if (!n || n === j.nivel) return;
    if (!(await confirmar({ titulo: `¿Cambiar la categoría de ${j.nombre}?`, texto: `De ${nivelTexto(j.nivel)} a ${nivelTexto(n)}.`, si: `Pasar a ${nivelTexto(n)}`, no: "Dejar como está" }))) { cargar(); return; }
    try { await rpc("admin_cambiar_nivel", { p_user: j.user_id, p_nivel: n }); } catch (e) { avisarError(e); }
    cargar();
  }

  async function cambiarSexo(j: JugadorAdmin, sexo: string) {
    if (!sexo || sexo === j.sexo) return;
    try { await rpc("admin_cambiar_sexo", { p_user: j.user_id, p_sexo: sexo }); } catch (e) { avisarError(e); }
    cargar();
  }

  return (
    <>
      <div className="campo">
        <label htmlFor="q-j">Buscar</label>
        <input id="q-j" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nombre, email o celular" />
      </div>
      <p className="ayuda" style={{ marginTop: -6 }}>
        <b>Declarada</b>: la que puso el jugador. <b>Compañeros</b>: la que surge de las calificaciones (mínimo 3, no se ven una por una); si existe, es la que se muestra.
      </p>
      {error ? <div className="vacio">{error}</div> : null}
      {lista === null && !error ? <div className="esqueleto" style={{ height: 200 }} /> : null}
      {lista && !lista.length ? <div className="vacio">No hay jugadores registrados{q ? " con ese dato" : ""}.</div> : null}
      {lista?.length ? (
        <div className="tabla-scroll">
          <table className="tabla">
            <thead><tr><th>Jugador</th><th>Celular</th><th>Sexo</th><th>Declarada</th><th>Compañeros</th><th className="num-col">Partidos</th></tr></thead>
            <tbody>
              {lista.map((j) => (
                <tr key={j.user_id}>
                  <td><b>{j.nombre}</b><div className="mini">{j.email}</div></td>
                  <td>{waCliente(j.celular) ? <a href={waCliente(j.celular)} target="_blank" rel="noopener">{celularLindo(j.celular)}</a> : j.celular}</td>
                  <td className="campo" style={{ marginBottom: 0 }}>
                    <select aria-label={`Sexo de ${j.nombre}`} value={j.sexo ?? ""} onChange={(e) => cambiarSexo(j, e.target.value)}>
                      {j.sexo ? null : <option value="">Sin cargar</option>}
                      <option value="hombre">Hombre</option>
                      <option value="mujer">Mujer</option>
                    </select>
                  </td>
                  <td className="campo" style={{ marginBottom: 0 }}><SelectorNivel id={`n-${j.user_id}`} valor={j.nivel} onCambio={(n) => cambiar(j, n)} /></td>
                  <td>{j.nivel_verificado ? `${nivelTexto(j.nivel_verificado)} ✓` : "—"} <span className="mini">({j.calificaciones})</span></td>
                  <td className="num-col">{j.partidos}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
