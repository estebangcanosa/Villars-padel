import { fechaDeInstante, horaDeInstante } from "@/lib/formato";
import { CLUB } from "@/lib/club";

// Categorías: 1 = 1ra (la mejor) … 9 = 9na
export const NIVELES = [9, 8, 7, 6, 5, 4, 3, 2, 1];
const SUFIJO: Record<number, string> = { 1: "ra", 2: "da", 3: "ra", 4: "ta", 5: "ta", 6: "ta", 7: "ma", 8: "va", 9: "na" };
export const nivelTexto = (n: number | null | undefined) => (n ? `${n}${SUFIJO[n] ?? ""}` : "");

export type JugadorPartido = {
  user_id: string;
  nombre: string;
  celular?: string | null;
  nivel: number;
  verificado: boolean;
  equipo: 1 | 2;
  creador: boolean;
  sexo?: Sexo | null;
};

export type Sexo = "hombre" | "mujer";

export type Genero = "indistinto" | "mixto" | "masculino" | "femenino";
export const GENEROS: { id: Genero; texto: string }[] = [
  { id: "indistinto", texto: "Indistinto" },
  { id: "mixto", texto: "Mixto" },
  { id: "masculino", texto: "Masculino" },
  { id: "femenino", texto: "Femenino" },
];
export const generoTexto = (g: Genero | undefined) => GENEROS.find((x) => x.id === g)?.texto ?? "Indistinto";

export type EstadoPartido = "abierto" | "confirmado" | "jugado" | "sin_completar" | "cancelado";

export type Partido = {
  id: string;
  codigo: string;
  tipo: "partido" | "cancha_abierta";
  reserva_id: string;
  inicio: string;
  fin: string;
  estado: EstadoPartido;
  vence_at: string | null;
  precio: number;
  cobrado?: number | null;
  nivel_min: number | null;
  nivel_max: number | null;
  nota: string;
  genero: Genero;
  creado_por: string | null;
  sets: [number, number][] | null;
  ganador: 1 | 2 | null;
  resultado_por?: string | null;
  jugadores: JugadorPartido[];
  hay_lugar?: boolean;
  horas_baja?: number;
  grupo_whatsapp?: string;
  pendiente_calificar?: boolean;
  yo?: {
    user_id: string;
    jugador: boolean;
    perfil: boolean;
    admin: boolean;
    puede_anotarse: boolean;
    puede_bajarse: boolean;
    puede_calificar: boolean;
    calificaciones: Record<string, number>;
    puede_cargar_resultado: boolean;
  };
};

export type Perfil = {
  user_id: string;
  nombre: string;
  celular: string;
  nivel: number;
  sexo: Sexo | null;
  nivel_verificado: number | null;
  calificaciones: number;
};

// Lugares libres: en un partido mixto dice si falta un hombre o una mujer (siempre 2 y 2);
// en masculino y femenino, todos los lugares son de ese sexo.
export function lugaresLibres(p: Pick<Partido, "genero" | "jugadores">): (Sexo | null)[] {
  const libres = Math.max(0, 4 - p.jugadores.length);
  if (p.genero === "masculino") return Array(libres).fill("hombre");
  if (p.genero === "femenino") return Array(libres).fill("mujer");
  if (p.genero !== "mixto") return Array(libres).fill(null);
  const cuantos = (s: Sexo) => p.jugadores.filter((j) => j.sexo === s).length;
  const h = Math.max(0, 2 - cuantos("hombre"));
  const m = Math.max(0, 2 - cuantos("mujer"));
  return [...Array(h).fill("hombre"), ...Array(m).fill("mujer")].slice(0, libres);
}

// ¿Puede entrar alguien de este sexo? (el servidor lo controla igual)
export function hayLugarPara(p: Pick<Partido, "genero" | "jugadores">, sexo: Sexo | null | undefined) {
  if (p.genero === "indistinto") return true;
  return !!sexo && lugaresLibres(p).includes(sexo);
}

export const ESTADOS_PARTIDO: Record<EstadoPartido, { texto: string; clase: string }> = {
  abierto: { texto: "Buscando jugadores", clase: "pendiente" },
  confirmado: { texto: "Confirmado", clase: "ok" },
  jugado: { texto: "Jugado", clase: "" },
  sin_completar: { texto: "No se completó", clase: "" },
  cancelado: { texto: "Cancelado", clase: "debe" },
};

// "de 6ta a 4ta", "hasta 4ta", "desde 7ma" o "" (cualquier categoría)
export function rangoNiveles(min: number | null, max: number | null) {
  if (min && max) return min === max ? `Sólo ${nivelTexto(min)}` : `De ${nivelTexto(max)} a ${nivelTexto(min)}`;
  if (min) return `Hasta ${nivelTexto(min)}`;
  if (max) return `Desde ${nivelTexto(max)}`;
  return "Todas las categorías";
}

export const faltan = (p: Partido) => Math.max(0, 4 - p.jugadores.length);

export function linkPartido(codigo: string) {
  return typeof window !== "undefined" ? `${window.location.origin}/partidos/${codigo}` : `/partidos/${codigo}`;
}

// "7ma–8va", "Hasta 4ta", "Desde 7ma" o "Todos los niveles" (para el mensaje)
function nivelMensaje(min: number | null, max: number | null) {
  if (min && max) return min === max ? nivelTexto(min) : `${nivelTexto(min)}–${nivelTexto(max)}`;
  if (min) return `Hasta ${nivelTexto(min)}`;
  if (max) return `Desde ${nivelTexto(max)}`;
  return "Todos los niveles";
}

// "2026-12-05" -> "Sábado 05/12"
function diaMensaje(iso: string) {
  const f = fechaDeInstante(iso);
  const dia = new Date(f + "T12:00:00Z").toLocaleDateString("es-AR", { weekday: "long", timeZone: "UTC" });
  return `${dia.charAt(0).toUpperCase()}${dia.slice(1)} ${f.slice(8, 10)}/${f.slice(5, 7)}`;
}

// Mensaje para el grupo "Falta 1" de WhatsApp
export function mensajeFalta(p: Partido) {
  const f = faltan(p);
  const minutos = Math.round((new Date(p.fin).getTime() - new Date(p.inicio).getTime()) / 60000);
  return [
    "🎾 *¡PARTIDO EN VILLARS PADEL CLUB!*",
    f === 1 ? "*Falta 1 jugador@* 🔥" : `*Faltan ${f} jugador@s* 🔥`,
    "",
    `📆 *${diaMensaje(p.inicio)}* · ⏰ *${horaDeInstante(p.inicio)} hs*`,
    `⏲️ Duración: *${minutos} minutos*`,
    `📊 Nivel: *${nivelMensaje(p.nivel_min, p.nivel_max)}*`,
    `👥 *${generoTexto(p.genero)}*`,
    ...(p.nota ? [`📝 ${p.nota}`] : []),
    "",
    ...p.jugadores.map((j) => `🟢 ${j.nombre}`),
    ...lugaresLibres(p).map((s) => (p.genero === "mixto" && s ? `⚪ ¿Vos? (${s})` : "⚪ ¿Vos?")),
    "",
    "📍 *Villars Padel Club*",
    `${CLUB.direccion} ${CLUB.mapa}`,
    "",
    `👉 Reservá tu lugar en ${linkPartido(p.codigo)}`,
    "El primero que confirma, juega 🙌",
  ].join("\n");
}

// Resultado visto desde los que ganaron: "6-4 3-6 10-8"
export function textoResultado(p: Pick<Partido, "sets" | "ganador">) {
  return (p.sets ?? []).map(([a, b]) => (p.ganador === 2 ? `${b}-${a}` : `${a}-${b}`)).join("  ");
}

// "Juan P. y Matías R."
export const ganadores = (p: Partido) => p.jugadores.filter((j) => j.equipo === p.ganador).map((j) => j.nombre).join(" y ");
