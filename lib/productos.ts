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

export type RamaSub<T> = { id: string; nombre: string; productos: T[] };
// total = productos de toda la rama (directos + subrubros)
export type RamaRubro<T> = { id: string; nombre: string; total: number; directos: T[]; subs: RamaSub<T>[] };
export const SIN_RUBRO = "sin-rubro";
type ProductoRama = { id: string; nombre: string; rubro_id: string | null; activo?: boolean; controla_stock?: boolean; stock?: number };
// inactivos: también los productos desactivados, al final de su rama. vacias: también los rubros y subrubros sin productos.
export type OpcionesArbol = { inactivos?: boolean; vacias?: boolean };

// Árbol rubro → subrubro → productos, en el orden de la pestaña Rubros. Sólo productos activos y ramas que tengan alguno
// (un rubro desactivado con productos activos se muestra: se pueden vender). Los que no tienen rubro, al final.
// Dentro de cada rama, por nombre y con lo que no tiene stock al final. Con las opciones entra lo que por defecto se saltea.
export function armarArbol<T extends ProductoRama>(productos: T[], rubros: Rubro[], { inactivos = false, vacias = false }: OpcionesArbol = {}): RamaRubro<T>[] {
  const porId = new Map(rubros.map((r) => [r.id, r]));
  const porRama = new Map<string, T[]>();
  for (const p of productos) {
    if (p.activo === false && !inactivos) continue;
    const { rubro, subrubro } = rubroDe(p.rubro_id, porId);
    const clave = rubro ? (subrubro ?? rubro).id : SIN_RUBRO;
    porRama.set(clave, [...(porRama.get(clave) ?? []), p]);
  }
  const agotado = (p: T) => (p.activo === false ? 2 : Number(!!p.controla_stock && (p.stock ?? 0) <= 0));
  const lista = (id: string) => (porRama.get(id) ?? []).sort((a, b) => agotado(a) - agotado(b) || a.nombre.localeCompare(b.nombre, "es"));
  const orden = ordenarRubros(rubros);
  return [...orden.filter((r) => !r.padre_id), { id: SIN_RUBRO, nombre: "Sin rubro" }].map(({ id, nombre }) => {
    const directos = lista(id);
    const subs = orden.filter((s) => s.padre_id === id).map((s) => ({ id: s.id, nombre: s.nombre, productos: lista(s.id) })).filter((s) => vacias || s.productos.length);
    return { id, nombre, directos, subs, total: subs.reduce((n, s) => n + s.productos.length, directos.length) };
  }).filter((r) => r.total || (vacias && r.id !== SIN_RUBRO));
}

// Lo que se abre al tocar un rubro: él y, si adentro sólo hay un subrubro, también ese.
export const alAbrir = (r: RamaRubro<unknown>): string[] => (!r.directos.length && r.subs.length === 1 ? [r.id, r.subs[0].id] : [r.id]);

// Suma un valor de cada producto en su rama (el rubro suma también lo de sus subrubros).
export function sumarPorRama<T>(arbol: RamaRubro<T>[], valor: (p: T) => number): Record<string, number> {
  const contar = (l: T[]) => l.reduce((n, p) => n + valor(p), 0);
  const u: Record<string, number> = {};
  for (const r of arbol) {
    u[r.id] = contar(r.directos);
    for (const s of r.subs) { u[s.id] = contar(s.productos); u[r.id] += u[s.id]; }
  }
  return u;
}

// Unidades del carrito en cada rama.
export const unidadesPorRama = <T extends { id: string }>(arbol: RamaRubro<T>[], carrito: Record<string, number>) =>
  sumarPorRama(arbol, (p) => carrito[p.id] ?? 0);

// Hay que reponerlo: activo, con control de stock y en el mínimo o por debajo.
export const aReponer = (p: { activo: boolean; controla_stock: boolean; stock: number; stock_minimo: number }) =>
  p.activo && p.controla_stock && p.stock <= p.stock_minimo;
