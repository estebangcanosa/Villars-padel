import { supabase } from "@/lib/supabase";
import { fechaCortaDeInstante, horaDeInstante } from "@/lib/formato";

// Llama a una función de la base y devuelve el resultado, o tira el mensaje de error en castellano.
export async function rpc<T = unknown>(nombre: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(nombre, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export type ReservaAdmin = {
  id: string;
  codigo: string;
  tipo: "cliente" | "fijo" | "bloqueo" | "partido";
  estado: "pendiente" | "confirmada";
  inicio: string;
  fin: string;
  nombre: string;
  celular: string;
  precio: number;
  sena: number;
  cobrado: number;
  vence_at: string | null;
  nota: string;
  confirmada_por: string | null;
  descuento: number;                  // descuento del cupón (precio ya lo tiene descontado)
  cupon: string | null;               // código del cupón aplicado
  turno_fijo_id?: string | null;
  sena_fijo?: number | null;          // seña en garantía que tiene hoy el turno fijo (sólo turnos fijos)
  sena_fijo_acordada?: number | null; // monto de seña acordado para ese turno fijo
  cuenta: CuentaTurno;
  pagos: Pago[];
  senas?: Pago[];                     // señas cobradas de ese turno fijo (el empleado recibe sólo las que cargó él)
};

// Cuenta del turno (cuenta_resumen): el saldo es lo que falta del turno + los consumos sin cobrar.
export type CuentaTurno = { estado: "abierta" | "cerrada"; saldo: number; consumos: number; sin_cerrar: boolean };

// Lo decide la base (estado_correccion). estado_cobro sólo le llega al empleado, en lo que cargó él.
export type Correccion = {
  puede_corregir?: boolean; motivo_no_corregir?: string | null;
  estado_cobro?: "esperando" | "confirmada" | "hasta_medianoche" | "cerrado" | null;
};

export type Pago = {
  id: string; monto: number; metodo: string; cobrado_por: string; nota: string; creado_at: string; por_confirmar?: boolean;
  junto_con?: number | null; // consumos de la cuenta que se cobraron en el mismo cobro
} & Correccion;

export type TurnoAdmin = {
  inicio: string;
  fin: string;
  hora: string;
  hora_fin: string;
  estado: "libre" | "pendiente" | "ocupado" | "bloqueado" | "pasado";
  precio: number;
  reserva: ReservaAdmin | null;
};

export const DIAS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

// Link de WhatsApp a un celular guardado en 10 dígitos
export function waCliente(celular: string, texto = "") {
  const d = celular.replace(/\D/g, "");
  if (d.length !== 10) return "";
  return `https://wa.me/549${d}${texto ? "?text=" + encodeURIComponent(texto) : ""}`;
}

export function mensajeConfirmacion(r: { nombre: string; inicio: string; codigo: string }) {
  const link = typeof window !== "undefined" ? `${window.location.origin}/reserva/${r.codigo}` : "";
  return (
    `¡Hola ${r.nombre.split(" ")[0]}! Tu turno del ${fechaCortaDeInstante(r.inicio)} a las ${horaDeInstante(r.inicio)} ` +
    `en Villars Padel quedó confirmado ✅\nAcá lo podés ver o cancelar: ${link}`
  );
}

// Horarios de inicio posibles para un día, según apertura/cierre/duración
export function horasDelDia(apertura: string, cierre: string, duracion: number) {
  const aMin = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
  const ini = aMin(apertura);
  let fin = aMin(cierre);
  if (fin <= ini) fin += 24 * 60;
  const horas: string[] = [];
  for (let m = ini; m + duracion <= fin; m += duracion) {
    const h = Math.floor(m / 60) % 24;
    horas.push(`${String(h).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  }
  return horas;
}
