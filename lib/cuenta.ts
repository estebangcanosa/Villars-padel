// Cuenta de un turno: agrupar consumos y repartir lo que se cobra. Sin dependencias (tests/cuentas.test.mjs).

export type Consumo = { id: string; producto_id: string | null; nombre: string; cantidad: number; precio_unit: number };
export type GrupoConsumo = { clave: string; nombre: string; precio_unit: number; cantidad: number; items: { id: string; cantidad: number }[] };

// "2 aguas" + "2 aguas" cargadas en momentos distintos → una línea de 4 (si tienen el mismo precio).
export function agruparConsumos(items: Consumo[]): GrupoConsumo[] {
  const g = new Map<string, GrupoConsumo>();
  for (const i of items) {
    const clave = `${i.producto_id ?? i.nombre}|${i.precio_unit}`;
    const x = g.get(clave) ?? { clave, nombre: i.nombre, precio_unit: i.precio_unit, cantidad: 0, items: [] };
    x.cantidad += i.cantidad;
    x.items.push({ id: i.id, cantidad: i.cantidad });
    g.set(clave, x);
  }
  return [...g.values()];
}

// De qué renglones salen las n unidades que se cobran: primero las que se cargaron antes.
export function repartir(g: GrupoConsumo, n: number): { id: string; cantidad: number }[] {
  const r: { id: string; cantidad: number }[] = [];
  for (const i of g.items) {
    if (n <= 0) break;
    const c = Math.min(n, i.cantidad);
    r.push({ id: i.id, cantidad: c });
    n -= c;
  }
  return r;
}
