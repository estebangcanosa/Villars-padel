// Caja y gastos: filtros del historial de gastos, totales y textos (lo que hace la pantalla, sin base).
import { normalizar } from "./productos.ts"; // con extensión: así lo importan también los tests (node)

export type Gasto = {
  id: string; fecha: string; concepto: string; categoria: string; categoria_nombre: string; monto: number;
  medio: "caja" | "cuenta" | "bolsillo" | "otro"; pagado_por: string; pagado_por_nombre: string; nota: string;
  creado_por: string; creado_at: string; anulado_at: string | null; anulado_por: string | null;
};
export type CategoriaGasto = { clave: string; nombre: string; orden: number; activo: boolean; usos: number };
export type FiltroGastos = { categoria: string; quien: string; medio: string; texto: string };
export const SIN_FILTRO_GASTOS: FiltroGastos = { categoria: "", quien: "", medio: "", texto: "" };

// ¿Quién pagó? (las tres opciones del formulario, y "otro" para gastos viejos)
export const MEDIOS_GASTO: Record<Gasto["medio"], string> = {
  caja: "Efectivo de una caja", cuenta: "Cuenta del club", bolsillo: "De su bolsillo", otro: "Otro",
};

const nombreCorto = (email: string, nombre?: string) => nombre || email.split("@")[0];

// "Caja de Beto", "Cuenta del club", "Bolsillo de Ana (a reintegrar)"
export function textoQuienPago(g: Pick<Gasto, "medio" | "pagado_por" | "pagado_por_nombre">): string {
  if (g.medio === "caja") return `Caja de ${nombreCorto(g.pagado_por, g.pagado_por_nombre)}`;
  if (g.medio === "bolsillo") return `Bolsillo de ${nombreCorto(g.pagado_por, g.pagado_por_nombre)} (a reintegrar)`;
  return MEDIOS_GASTO[g.medio] ?? g.medio;
}

// Filtra por categoría, quién pagó, medio y texto (en concepto o nota: sin acentos ni mayúsculas, todas las palabras).
// Los anulados se dejan (se muestran tachados) pero no suman.
export function filtrarGastos(gastos: Gasto[], f: FiltroGastos): Gasto[] {
  const palabras = normalizar(f.texto).split(" ").filter(Boolean);
  return gastos.filter((g) => {
    if (f.categoria && g.categoria !== f.categoria) return false;
    if (f.quien && g.pagado_por !== f.quien) return false;
    if (f.medio && g.medio !== f.medio) return false;
    if (palabras.length) {
      const donde = normalizar(`${g.concepto} ${g.nota}`);
      if (!palabras.every((p) => donde.includes(p))) return false;
    }
    return true;
  });
}

export const totalGastos = (gastos: Gasto[]) => gastos.reduce((a, g) => a + (g.anulado_at ? 0 : g.monto), 0);

// Quiénes pagaron algo en la lista (para el filtro "quién pagó"), sin repetir.
export function pagadores(gastos: Gasto[]): { email: string; nombre: string }[] {
  const m = new Map<string, string>();
  gastos.forEach((g) => { if (g.pagado_por && !m.has(g.pagado_por)) m.set(g.pagado_por, nombreCorto(g.pagado_por, g.pagado_por_nombre)); });
  return [...m.entries()].map(([email, nombre]) => ({ email, nombre })).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}
