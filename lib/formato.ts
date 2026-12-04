export const TZ = "America/Argentina/Buenos_Aires";

export type Turno = {
  inicio: string;
  fin: string;
  hora: string;
  hora_fin: string;
  estado: "libre" | "pendiente" | "ocupado" | "bloqueado" | "pasado";
  precio: number;
};

export type InfoPublica = {
  hoy: string;
  dias_anticipacion: number;
  duracion_min: number;
  minutos_vencimiento: number;
  horas_cancelacion: number;
  precio_base: number;
  sena: number;
  alias: string;
  titular: string;
  whatsapp: string;
  instagram: string;
  aviso: string;
};

// Formato argentino: $ 20.000 (negativos: −$ 20.000)
export const pesos = (n: number) => (n < 0 ? "−" : "") + "$\u00a0" + Math.abs(Math.round(n)).toLocaleString("es-AR"); // espacio que no se corta

// "2026-11-28" -> objeto Date al mediodía UTC (evita corrimientos de zona horaria)
const aDate = (f: string) => new Date(f + "T12:00:00Z");

export function sumarDias(fecha: string, n: number) {
  const d = aDate(fecha);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function diaCorto(fecha: string) {
  return aDate(fecha)
    .toLocaleDateString("es-AR", { weekday: "short", timeZone: "UTC" })
    .replace(".", "");
}

export function numeroDia(fecha: string) {
  return aDate(fecha).getUTCDate();
}

const mayuscula = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function fechaLarga(fecha: string) {
  return mayuscula(aDate(fecha).toLocaleDateString("es-AR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).replace(",", ""));
}

// Instante ISO -> "sáb 29/11"
export function fechaCortaDeInstante(iso: string) {
  const f = fechaDeInstante(iso); // "2026-11-29"
  return `${diaCorto(f)} ${f.slice(8, 10)}/${f.slice(5, 7)}`;
}

export function horaDeInstante(iso: string) {
  return new Date(iso).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: TZ });
}

// Fecha local argentina (YYYY-MM-DD) de un instante
export function fechaDeInstante(iso: string) {
  return new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
}

export function linkWhatsApp(numero: string, texto: string) {
  return `https://wa.me/${numero}?text=${encodeURIComponent(texto)}`;
}

// "5491176585684" -> "11 7658-5684"
export function celularLindo(numero: string) {
  const d = numero.replace(/\D/g, "").replace(/^549?/, "");
  if (d.length !== 10) return numero;
  return `${d.slice(0, 2)} ${d.slice(2, 6)}-${d.slice(6)}`;
}
