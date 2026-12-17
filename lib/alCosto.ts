// Consumo de socio al costo (cupón "al_costo"): cuentas que hace la pantalla de Vender.
// La base las vuelve a hacer y es la que manda; esto es para mostrar y avisar antes de cobrar.
import type { Rubro } from "@/lib/productos";

export type ProductoCosto = { id: string; nombre: string; precio: number; costo?: number | null; rubro_id: string | null };

// Lo que paga el socio por unidad: el costo, pero nunca más que el precio de venta.
export function precioAlCosto(p: ProductoCosto): number | null {
  if (p.costo === null || p.costo === undefined) return null;
  return Math.min(p.costo, p.precio);
}

// ¿El producto entra en los rubros del cupón? Un rubro incluye sus subrubros. Sin rubros = todos.
export function entraEnRubros(p: ProductoCosto, rubrosCupon: string[], rubros: Pick<Rubro, "id" | "padre_id">[]): boolean {
  if (!rubrosCupon.length) return true;
  if (!p.rubro_id) return false;
  const padre = rubros.find((r) => r.id === p.rubro_id)?.padre_id ?? null;
  return rubrosCupon.includes(p.rubro_id) || (padre !== null && rubrosCupon.includes(padre));
}

// Por qué no se puede agregar un producto en modo al costo ("" = se puede).
export function motivoNoAlCosto(p: ProductoCosto, rubrosCupon: string[], rubros: Pick<Rubro, "id" | "padre_id">[]): string {
  if (precioAlCosto(p) === null) return `${p.nombre} no tiene el costo cargado: no se puede comprar al costo.`;
  if (!entraEnRubros(p, rubrosCupon, rubros)) return `${p.nombre} no entra en el cupón al costo (es de otro rubro).`;
  return "";
}

// Totales de un consumo: a precio de venta, lo que paga y el descuento que obtiene.
export function resumenAlCosto(lineas: { p: ProductoCosto; cantidad: number }[]) {
  let venta = 0, pagado = 0, unidades = 0;
  for (const { p, cantidad } of lineas) {
    const c = precioAlCosto(p);
    if (c === null) continue;
    venta += cantidad * p.precio;
    pagado += cantidad * c;
    unidades += cantidad;
  }
  return { venta, pagado, descuento: venta - pagado, unidades };
}

// Cuánto le queda de un tope (null = sin tope). Nunca negativo.
export const quedaDelTope = (tope: number | null, usado: number) => (tope === null ? null : Math.max(0, tope - usado));

// Cómo se pagó una venta. Los consumos de socio no se pagan en efectivo: transferencia o a su cuenta.
export const METODOS: Record<string, string> = { efectivo: "Efectivo", transferencia: "Transferencia", cuenta_socio: "A cuenta del socio" };
export const textoMetodo = (m: string) => METODOS[m] ?? m;
