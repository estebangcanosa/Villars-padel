import { fechaCortaDeInstante, horaDeInstante } from "@/lib/formato";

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
};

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
  nivel_verificado: number | null;
  calificaciones: number;
};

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

// Mensaje para el grupo "Falta 1" de WhatsApp
export function mensajeFalta(p: Partido) {
  const f = faltan(p);
  const quienes = p.jugadores.map((j) => `${j.nombre} (${nivelTexto(j.nivel)})`).join(", ");
  return [
    `🎾 *Falta ${f}* para un partido en Villars Padel`,
    `📅 ${fechaCortaDeInstante(p.inicio)} · ${horaDeInstante(p.inicio)} a ${horaDeInstante(p.fin)}`,
    `🏆 ${rangoNiveles(p.nivel_min, p.nivel_max)}`,
    quienes ? `👥 ${quienes}` : "",
    p.nota ? `📝 ${p.nota}` : "",
    `Anotate acá 👉 ${linkPartido(p.codigo)}`,
  ].filter(Boolean).join("\n");
}

// "6-4 3-6 10-8" visto desde la pareja 1
export const textoResultado = (sets: [number, number][] | null) => (sets ?? []).map(([a, b]) => `${a}-${b}`).join("  ");
