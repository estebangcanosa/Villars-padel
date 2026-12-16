"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { Barra, Pie } from "@/components/Marco";
import Compartir from "@/components/partidos/Compartir";
import FormResultado from "@/components/partidos/FormResultado";
import PerfilJugador, { SelectorNivel } from "@/components/partidos/PerfilJugador";
import { usePerfil } from "@/lib/sesion";
import { confirmar } from "@/components/Dialogos";
import { fechaLarga, fechaDeInstante, horaDeInstante, pesos } from "@/lib/formato";
import { ESTADOS_PARTIDO, faltan, ganadores, generoTexto, hayLugarPara, lugaresLibres, nivelTexto, Partido, rangoNiveles, textoResultado } from "@/lib/partidos";

export default function PaginaPartido() {
  return <Suspense fallback={null}><VerPartido /></Suspense>;
}

function VerPartido() {
  const { codigo } = useParams<{ codigo: string }>();
  const nuevo = useSearchParams().get("nuevo") === "1";
  const { user, perfil, setPerfil, cargando } = usePerfil();
  const [p, setP] = useState<Partido | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [haciendo, setHaciendo] = useState(false);
  const [corrigiendo, setCorrigiendo] = useState(false);
  // Ventana para compartir: se abre sola al crear el partido o al sumarse
  const [aviso, setAviso] = useState<"creado" | "anotado" | null>(nuevo ? "creado" : null);

  const cargar = useCallback(async () => {
    const { data } = await supabase.rpc("ver_partido", { p_codigo: codigo });
    setP((data as Partido) ?? null);
  }, [codigo]);

  useEffect(() => {
    if (cargando) return;
    cargar();
    const t = setInterval(cargar, 20_000);
    return () => clearInterval(t);
  }, [cargar, cargando, user, perfil]);

  async function hacer(fn: string, args: Record<string, unknown>, pregunta?: Parameters<typeof confirmar>[0]) {
    if (pregunta && !(await confirmar(pregunta))) return;
    setError(""); setHaciendo(true);
    const { data, error } = await supabase.rpc(fn, args);
    setHaciendo(false);
    if (error) { setError(error.message); cargar(); return; }
    setP(data as Partido);
    if (fn === "anotarse_partido") setAviso("anotado");
  }

  const volver = `/ingresar?volver=${encodeURIComponent(`/partidos/${codigo}`)}`;

  return (
    <>
      <Barra />
      <main>
        <div className="contenedor" style={{ paddingTop: 24, maxWidth: 640 }}>
          <p className="mini"><Link href="/partidos" style={{ color: "var(--texto-suave)" }}>‹ Partidos</Link></p>
          {p === undefined ? <div className="esqueleto" style={{ height: 300 }} /> : null}
          {p === null ? <div className="vacio">No encontramos este partido. Revisá el link.</div> : null}

          {p ? (
            <>
              <div className="cabecera-admin" style={{ marginBottom: 6 }}>
                <h1 style={{ fontSize: 28 }}>{fechaLarga(fechaDeInstante(p.inicio))}</h1>
                <span className={`insignia ${ESTADOS_PARTIDO[p.estado].clase}`}>
                  {p.estado === "abierto" ? `Falta${faltan(p) === 1 ? "" : "n"} ${faltan(p)}` : ESTADOS_PARTIDO[p.estado].texto}
                </span>
              </div>
              <p className="ayuda" style={{ marginTop: 0 }}>
                {horaDeInstante(p.inicio)} a {horaDeInstante(p.fin)} · {rangoNiveles(p.nivel_min, p.nivel_max)} · {generoTexto(p.genero)} · {pesos(Math.round(p.precio / 4))} cada uno (se paga en el club)
              </p>
              {p.nota ? <p className="mini">📝 {p.nota}</p> : null}

              {nuevo && p.estado === "abierto" ? (
                <div className="aviso" style={{ marginBottom: 12 }}>¡Listo! El turno queda reservado para el partido. Ahora compartilo para que se sumen los demás 👇</div>
              ) : null}

              <Cancha p={p} />

              {p.sets ? (
                <div className="caja resultado" style={{ marginTop: 12 }}>
                  <span className="mini">Resultado</span>
                  <div className="resultado-sets">{textoResultado(p)}</div>
                  <span className="mini">Ganaron {ganadores(p)} 🏆</span>
                </div>
              ) : null}

              {error ? <p className="error" role="alert" style={{ marginTop: 12 }}>{error}</p> : null}

              {/* Anotarse */}
              {p.hay_lugar && !user && !cargando ? (
                <Link className="btn btn-bloque" href={volver} style={{ marginTop: 14 }}>Ingresá para anotarte</Link>
              ) : null}
              {p.hay_lugar && user && !perfil && !cargando ? (
                <div style={{ marginTop: 14 }}>
                  <PerfilJugador perfil={null} titulo="Completá tu perfil para anotarte" onGuardado={setPerfil} />
                </div>
              ) : null}
              {p.yo?.puede_anotarse && perfil && p.genero !== "indistinto" && !perfil.sexo ? (
                <div style={{ marginTop: 14 }}>
                  <PerfilJugador perfil={perfil} titulo="Completá tu perfil para anotarte"
                    bajada={`Este partido es ${generoTexto(p.genero).toLowerCase()}: contanos si sos hombre o mujer.`} onGuardado={setPerfil} />
                </div>
              ) : null}
              {p.yo?.puede_anotarse && perfil && perfil.sexo && !hayLugarPara(p, perfil.sexo) ? (
                <p className="mini" style={{ marginTop: 14 }}>
                  {p.genero === "mixto"
                    ? `Es mixto (2 hombres y 2 mujeres) y ya están los 2 lugares para ${perfil.sexo === "hombre" ? "hombres" : "mujeres"}.`
                    : `Este partido es ${generoTexto(p.genero).toLowerCase()}.`}
                </p>
              ) : null}
              {p.yo?.puede_anotarse && perfil && hayLugarPara(p, perfil.sexo) ? (
                <button className="btn btn-bloque" style={{ marginTop: 14 }} disabled={haciendo}
                  onClick={() => hacer("anotarse_partido", { p_codigo: p.codigo })}>Anotarme</button>
              ) : null}

              {p.yo?.jugador && ["abierto", "confirmado"].includes(p.estado) ? (
                <p className="ok-msj" style={{ marginTop: 14 }}>
                  Estás anotado ✓ {p.estado === "confirmado" ? "¡Partido confirmado! Nos vemos en la cancha." : "Te avisamos acá cuando se complete."}
                </p>
              ) : null}

              {p.hay_lugar && (p.yo?.jugador || nuevo) ? <div style={{ marginTop: 14 }}><Compartir p={p} grupo={p.grupo_whatsapp} /></div> : null}
              {p.hay_lugar && !p.yo?.jugador && !nuevo ? (
                <p className="mini" style={{ marginTop: 12 }}>
                  <button className="link" onClick={() => navigator.clipboard?.writeText(location.href)}>Copiar link para pasarlo</button>
                </p>
              ) : null}

              {/* Bajarse */}
              {p.yo?.jugador && ["abierto", "confirmado"].includes(p.estado) ? (
                <div style={{ marginTop: 18 }}>
                  {p.yo.puede_bajarse ? (
                    <button className="btn btn-chico btn-peligro" disabled={haciendo}
                      onClick={() => hacer("bajarse_partido", { p_codigo: p.codigo },
                        {
                          titulo: "¿Te bajás del partido?",
                          texto: faltan(p) === 0 ? "El partido vuelve a buscar un jugador." : "Tu lugar queda libre para otro jugador.",
                          si: "Bajarme del partido", no: "Seguir anotado", peligro: true,
                        })}>
                      Bajarme del partido
                    </button>
                  ) : (
                    <p className="mini">El partido está completo y faltan menos de {p.horas_baja} horas: ya no te podés bajar. Si no podés ir, conseguí un reemplazo o avisale al club.</p>
                  )}
                  {p.yo.puede_bajarse && faltan(p) === 0 ? (
                    <p className="mini">Te podés bajar hasta {p.horas_baja} horas antes del partido.</p>
                  ) : null}
                </div>
              ) : null}

              {p.estado === "sin_completar" ? <div className="vacio" style={{ marginTop: 14 }}>No se completaron los 4 jugadores y el turno se liberó.</div> : null}
              {p.estado === "cancelado" ? <div className="vacio" style={{ marginTop: 14 }}>Este partido se canceló.</div> : null}

              {/* Después del partido */}
              {p.yo?.puede_calificar ? <Calificar p={p} onListo={cargar} /> : null}
              {p.yo?.puede_cargar_resultado && p.sets && !corrigiendo ? (
                <p style={{ marginTop: 12 }}><button className="link" onClick={() => setCorrigiendo(true)}>¿El resultado está mal? Corregilo</button></p>
              ) : null}
              {p.yo?.puede_cargar_resultado && (!p.sets || corrigiendo) ? (
                <div className="caja" style={{ marginTop: 16 }}>
                  <h2 style={{ fontSize: 20, marginBottom: 8 }}>{p.sets ? "Corregir el resultado" : "Cargá el resultado"}</h2>
                  <FormResultado p={p} onListo={() => { setCorrigiendo(false); cargar(); }} />
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </main>
      <Pie />
      {p && aviso ? <VentanaCompartir p={p} tipo={aviso} onCerrar={() => { setAviso(null); if (nuevo) history.replaceState(null, "", location.pathname); }} /> : null}
    </>
  );
}

// Aparece apenas se crea el partido o alguien se suma, con el botón para compartir arriba de todo
function VentanaCompartir({ p, tipo, onCerrar }: { p: Partido; tipo: "creado" | "anotado"; onCerrar: () => void }) {
  const completo = faltan(p) === 0;
  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="t-compartir">
        <div className="hoja-cabeza">
          <div>
            <h2 id="t-compartir" style={{ fontSize: 24 }}>
              {completo ? "¡Partido completo! 🎾" : tipo === "creado" ? "¡Partido creado!" : "¡Estás anotado!"}
            </h2>
            <div className="ayuda" style={{ marginTop: 4 }}>
              {completo
                ? "Ya son 4: el turno quedó confirmado. Nos vemos en la cancha."
                : `${tipo === "creado" ? "El turno queda reservado mientras se completa." : "Te sumaste al partido."} Falta${faltan(p) === 1 ? "" : "n"} ${faltan(p)}: compartilo en el grupo para completarlo.`}
            </div>
          </div>
          <button className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        {!completo ? <Compartir p={p} grupo={p.grupo_whatsapp} /> : null}
        <button className="btn btn-bloque btn-secundario" style={{ marginTop: 12 }} onClick={onCerrar}>
          {completo ? "Listo" : "Ahora no"}
        </button>
      </div>
    </div>
  );
}

// Los 4 lugares en orden de anotación (las parejas se arman en la cancha)
function Cancha({ p }: { p: Partido }) {
  return (
    <div className="cancha">
      <span className="mini">Jugadores · {p.jugadores.length} de 4</span>
      <div className="lugares">
        {[0, 1, 2, 3].map((i) => {
          const j = p.jugadores[i];
          const libre = lugaresLibres(p)[i - p.jugadores.length];
          return j ? (
            <div key={j.user_id} className={"lugar ocupado" + (p.ganador && p.ganador === j.equipo ? " gano" : "")}>
              <span className="avatar" aria-hidden="true">{j.nombre.charAt(0).toUpperCase()}</span>
              <span>
                <b>{j.nombre}</b>{p.yo?.user_id === j.user_id ? " (vos)" : ""}
                <span className="mini" style={{ display: "block" }}>
                  {nivelTexto(j.nivel)}{j.verificado ? " ✓ verificada" : ""}{j.creador ? " · armó el partido" : ""}
                </span>
              </span>
            </div>
          ) : (
            <div key={`libre-${i}`} className="lugar"><span className="mini">⚪ ¿Vos?{p.genero === "mixto" && libre ? ` (${libre})` : ""}</span></div>
          );
        })}
      </div>
      {["abierto", "confirmado"].includes(p.estado) ? <span className="mini">Las parejas se arman en la cancha.</span> : null}
    </div>
  );
}

// Calificar el nivel de los compañeros (secreto)
function Calificar({ p, onListo }: { p: Partido; onListo: () => void }) {
  const otros = p.jugadores.filter((j) => j.user_id !== p.yo?.user_id);
  const [notas, setNotas] = useState<Record<string, number | "">>(() =>
    Object.fromEntries(otros.map((j) => [j.user_id, p.yo?.calificaciones[j.user_id] ?? ""])));
  const [error, setError] = useState("");
  const [ok, setOk] = useState(false);
  const yaCalifico = Object.keys(p.yo?.calificaciones ?? {}).length >= otros.length;

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const lista = Object.entries(notas).filter(([, n]) => n !== "").map(([user_id, nivel]) => ({ user_id, nivel }));
    if (!lista.length) return setError("Elegí la categoría de al menos un jugador.");
    const { error } = await supabase.rpc("calificar_jugadores", { p_codigo: p.codigo, p_califs: lista });
    if (error) return setError(error.message);
    setOk(true); setTimeout(() => setOk(false), 3000);
    onListo();
  }

  return (
    <form className="caja" style={{ marginTop: 16 }} onSubmit={guardar}>
      <h2 style={{ fontSize: 20, marginBottom: 4 }}>{yaCalifico ? "Tus calificaciones" : "¿En qué categoría juegan?"}</h2>
      <p className="ayuda" style={{ marginTop: 0 }}>
        Es secreto: nadie ve quién lo calificó ni cómo. Con varias calificaciones se verifica la categoría de cada uno.
        Podés cambiarla durante una semana.
      </p>
      {otros.map((j) => (
        <div className="campo" key={j.user_id}>
          <label htmlFor={`cal-${j.user_id}`}>{j.nombre} <span className="mini">(figura {nivelTexto(j.nivel)})</span></label>
          <SelectorNivel id={`cal-${j.user_id}`} valor={notas[j.user_id] ?? ""} vacio="Elegí su categoría"
            onCambio={(n) => setNotas((x) => ({ ...x, [j.user_id]: n }))} />
        </div>
      ))}
      {error ? <p className="error" role="alert">{error}</p> : null}
      <button className="btn btn-chico">{yaCalifico ? "Actualizar" : "Enviar calificaciones"}</button>
      {ok ? <p className="ok-msj">¡Gracias! ✓</p> : null}
    </form>
  );
}
