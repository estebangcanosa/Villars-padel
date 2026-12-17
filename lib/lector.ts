// Lector de códigos de barras: limpiar el código, buscar el producto, pack, margen y resumen de la carga.
// Sin dependencias (lo usan Ventas → Vender, Ventas → Productos → Escanear y tests/lector.test.mjs).

export type ConCodigo = { id: string; activo: boolean; codigo_barras?: string | null };

// Lo que manda la cámara o la lectora, sin espacios ni caracteres de control (algunas lectoras agregan \r, \t o un prefijo invisible).
export function limpiarCodigo(texto: string | null | undefined): string {
  return (texto ?? "").replace(/[\s\u0000-\u001f\u007f\u200b-\u200d\ufeff]/g, "");
}

// ¿Parece un código de barras (y no una búsqueda escrita)? EAN/UPC: 6 a 14 números.
export function pareceCodigo(texto: string | null | undefined): boolean {
  return /^\d{6,14}$/.test(limpiarCodigo(texto));
}

// Producto con ese código (activo o no). El código es único en la base: hay uno o ninguno.
export function buscarPorCodigo<T extends ConCodigo>(productos: T[], codigo: string): T | null {
  const c = limpiarCodigo(codigo);
  if (!c) return null;
  return productos.find((p) => p.codigo_barras && limpiarCodigo(p.codigo_barras) === c) ?? null;
}

// Pack: costo unitario = costo del pack / unidades por pack, redondeado al peso.
export function costoUnitarioPack(costoPack: number, unidadesPorPack: number): number | null {
  if (!(unidadesPorPack > 0) || !(costoPack >= 0)) return null;
  return Math.round(costoPack / unidadesPorPack);
}

// Margen sobre el precio de venta, en % entero: (precio − costo) / precio.
export function margen(precio: number, costo: number | null | undefined): number | null {
  if (costo === null || costo === undefined || !(precio > 0)) return null;
  return Math.round(((precio - costo) / precio) * 100);
}

// Precio de venta que mantiene un margen (en %) con un costo nuevo, redondeado hacia arriba a $10
// (así el margen queda igual o apenas mayor, nunca menor).
export function precioConMargen(costo: number, margenPct: number): number | null {
  if (!(costo >= 0) || !(margenPct < 100)) return null;
  return Math.ceil(costo / (1 - margenPct / 100) / 10) * 10;
}

// Si el costo subió: cuánto bajó el margen y qué precio lo devolvería al anterior. null si no subió o no hay datos.
export function avisoMargen(precio: number, costoAnterior: number | null | undefined, costoNuevo: number | null | undefined) {
  if (costoAnterior === null || costoAnterior === undefined || costoNuevo === null || costoNuevo === undefined) return null;
  if (costoNuevo <= costoAnterior) return null;
  const antes = margen(precio, costoAnterior);
  const ahora = margen(precio, costoNuevo);
  if (antes === null || ahora === null) return null;
  const sugerido = antes < 100 ? precioConMargen(costoNuevo, antes) : null;
  return { antes, ahora, baja: antes - ahora, sugerido: sugerido !== null && sugerido > precio ? sugerido : null };
}

export type LineaCarga = { producto_id: string; nombre: string; cantidad: number; costo_unit: number | null; nuevo: boolean };

// Resumen de una carga de mercadería: artículos distintos, unidades y total gastado (sólo lo que tiene costo).
export function resumenCarga(lineas: LineaCarga[]) {
  const articulos = new Set(lineas.map((l) => l.producto_id)).size;
  const unidades = lineas.reduce((a, l) => a + l.cantidad, 0);
  const total = lineas.reduce((a, l) => a + (l.costo_unit ?? 0) * l.cantidad, 0);
  const sinCosto = lineas.filter((l) => l.costo_unit === null).reduce((a, l) => a + l.cantidad, 0);
  const nuevos = new Set(lineas.filter((l) => l.nuevo).map((l) => l.producto_id)).size;
  return { articulos, unidades, total, sinCosto, nuevos };
}

// Evita leer dos veces el mismo código seguido con la cámara (queda enfocado varios cuadros):
// el mismo código vuelve a contar recién cuando estuvo ms milisegundos sin verse. Otro código cuenta enseguida.
export function crearAntirrebote(ms = 1200) {
  let ultimo = "";
  let visto = -Infinity;
  return (codigo: string, ahora: number): boolean => {
    const repetido = codigo === ultimo && ahora - visto < ms;
    ultimo = codigo;
    visto = ahora;
    return !repetido;
  };
}
