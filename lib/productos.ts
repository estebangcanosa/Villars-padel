// Productos del buffet/tienda: rubros, nombre armado y búsqueda.
// Sin dependencias (lo usan la pantalla de Ventas, Cupones y los tests: tests/busqueda.test.mjs).

export type Rubro = { id: string; nombre: string; padre_id: string | null; orden: number; activo: boolean; productos?: number };

export type ProductoBuscable = {
  id: string; nombre: string; rubro_id: string | null;
  articulo?: string | null; marca?: string | null; codigo_barras?: string | null;
};

// Producto como lo devuelve admin_productos (costo: sólo llega para socios).
export type ProductoVenta = {
  id: string; nombre: string; rubro_id: string | null; precio: number; controla_stock: boolean;
  articulo: string; marca: string; tamano: number | null; unidad: string | null; codigo_barras: string | null;
  stock: number; stock_minimo: number; activo: boolean; costo?: number | null;
};

export const UNIDADES = ["unidades", "ml", "l", "g", "kg"] as const;

// Minúsculas, sin acentos ni diéresis y con un solo espacio entre palabras: "Agua  Sin GÁS" → "agua sin gas".
export function normalizar(texto: string | null | undefined): string {
  return (texto ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

// 500 → "500", 1.5 → "1,5"
export function textoTamano(tamano: number | string | null | undefined): string {
  if (tamano === null || tamano === undefined || tamano === "") return "";
  const n = typeof tamano === "number" ? tamano : Number(String(tamano).replace(",", "."));
  if (!Number.isFinite(n) || n <= 0) return "";
  return String(n).replace(".", ",");
}

// "Artículo Marca Tamaño unidad" → "Agua sin gas Villavicencio 500 ml" (igual que producto_nombre en la base).
export function armarNombre(articulo?: string | null, marca?: string | null, tamano?: number | string | null, unidad?: string | null): string {
  const t = textoTamano(tamano);
  return [articulo, marca, t ? `${t}${unidad ? ` ${unidad}` : ""}` : ""]
    .map((x) => (x ?? "").trim()).filter(Boolean).join(" ").replace(/\s+/g, " ");
}

// Rubro y subrubro de un producto (si está cargado directo en un rubro, no tiene subrubro).
export function rubroDe(rubroId: string | null | undefined, porId: Map<string, Rubro>): { rubro: Rubro | null; subrubro: Rubro | null } {
  const r = rubroId ? porId.get(rubroId) : undefined;
  if (!r) return { rubro: null, subrubro: null };
  if (r.padre_id) return { rubro: porId.get(r.padre_id) ?? null, subrubro: r };
  return { rubro: r, subrubro: null };
}

// "Bebidas › Aguas"
export function rutaRubro(rubroId: string | null | undefined, porId: Map<string, Rubro>): string {
  const { rubro, subrubro } = rubroDe(rubroId, porId);
  return [rubro?.nombre, subrubro?.nombre].filter(Boolean).join(" › ");
}

// Rubros en orden: cada rubro seguido de sus subrubros.
export function ordenarRubros(rubros: Rubro[]): Rubro[] {
  const cmp = (a: Rubro, b: Rubro) => a.orden - b.orden || a.nombre.localeCompare(b.nombre, "es");
  const padres = rubros.filter((r) => !r.padre_id).sort(cmp);
  return padres.flatMap((p) => [p, ...rubros.filter((r) => r.padre_id === p.id).sort(cmp)]);
}

// Clave para ordenar productos por rubro → subrubro (como están ordenados en la pestaña Rubros).
export function posicionRubro(rubroId: string | null | undefined, porId: Map<string, Rubro>): [number, number] {
  const { rubro, subrubro } = rubroDe(rubroId, porId);
  return [rubro ? rubro.orden : Number.MAX_SAFE_INTEGER, subrubro ? subrubro.orden : -1];
}

export type Filtro = { texto?: string; rubro?: string | null; subrubro?: string | null };

// Filtra en tiempo real: cada palabra escrita tiene que aparecer (en parte) en el nombre, artículo, marca,
// rubro, subrubro o código de barras, sin importar mayúsculas ni acentos. Se combina con el rubro/subrubro elegido.
// Si lo escrito es exactamente un código de barras, devuelve ese producto aunque el rubro elegido sea otro (lector).
export function filtrarProductos<T extends ProductoBuscable>(productos: T[], rubros: Rubro[], filtro: Filtro): T[] {
  const porId = new Map(rubros.map((r) => [r.id, r]));
  const texto = normalizar(filtro.texto);
  if (texto) {
    const codigo = texto.replace(/\s/g, "");
    const exacto = productos.filter((p) => p.codigo_barras && normalizar(p.codigo_barras).replace(/\s/g, "") === codigo);
    if (exacto.length) return exacto;
  }
  const palabras = texto ? texto.split(" ") : [];
  return productos.filter((p) => {
    const { rubro, subrubro } = rubroDe(p.rubro_id, porId);
    if (filtro.subrubro) { if (p.rubro_id !== filtro.subrubro) return false; }
    else if (filtro.rubro && rubro?.id !== filtro.rubro) return false;
    if (!palabras.length) return true;
    const donde = normalizar([p.nombre, p.articulo, p.marca, rubro?.nombre, subrubro?.nombre, p.codigo_barras].join(" "));
    return palabras.every((w) => donde.includes(w));
  });
}
