// Tests del buscador de productos (Ventas → Vender y Productos) y del nombre armado.
// No necesitan base de datos. Uso: npm test (Node 22.18 o más nuevo, que lee TypeScript sin compilar).
import { test } from "node:test";
import assert from "node:assert/strict";
import { alAbrir, aReponer, armarArbol, armarNombre, filtrarProductos, normalizar, ordenarRubros, rutaRubro, SIN_RUBRO, sumarPorRama, textoTamano, unidadesPorRama } from "../lib/productos.ts";

const rubros = [
  { id: "beb", nombre: "Bebidas", padre_id: null, orden: 1, activo: true },
  { id: "agu", nombre: "Aguas", padre_id: "beb", orden: 1, activo: true },
  { id: "gas", nombre: "Gaseosas", padre_id: "beb", orden: 2, activo: true },
  { id: "pel", nombre: "Pelotas", padre_id: null, orden: 3, activo: true },
  { id: "ali", nombre: "Alimentos", padre_id: null, orden: 2, activo: true },
];
const productos = [
  { id: "1", nombre: "Agua sin gas Villavicencio 500 ml", articulo: "Agua sin gas", marca: "Villavicencio", rubro_id: "agu", codigo_barras: "7790315001234" },
  { id: "2", nombre: "Agua con gas Eco de los Andes 1,5 l", articulo: "Agua con gas", marca: "Eco de los Andes", rubro_id: "agu", codigo_barras: null },
  { id: "3", nombre: "Coca-Cola 500 ml", articulo: "Gaseosa", marca: "Coca-Cola", rubro_id: "gas", codigo_barras: "7790895000997" },
  { id: "4", nombre: "Tubo de pelotas Head Pro", articulo: "Tubo de pelotas", marca: "Head", rubro_id: "pel", codigo_barras: "77900001" },
  { id: "5", nombre: "Sándwich de miga", articulo: "Sándwich de miga", marca: "", rubro_id: "ali", codigo_barras: null },
  { id: "6", nombre: "Isotónica", articulo: "Isotónica", marca: "", rubro_id: "beb", codigo_barras: null }, // directo en el rubro
];
const ids = (filtro) => filtrarProductos(productos, rubros, filtro).map((p) => p.id);

test("normalizar: minúsculas, sin acentos y espacios de más", () => {
  assert.equal(normalizar("  Sándwich   de MIGA "), "sandwich de miga");
  assert.equal(normalizar("Pingüino Ñandú"), "pinguino nandu");
  assert.equal(normalizar(null), "");
});

test("nombre armado: artículo, marca, tamaño y unidad", () => {
  assert.equal(armarNombre("Agua sin gas", "Villavicencio", 500, "ml"), "Agua sin gas Villavicencio 500 ml");
  assert.equal(armarNombre("Agua con gas", "Eco de los Andes", "1.5", "l"), "Agua con gas Eco de los Andes 1,5 l");
  assert.equal(armarNombre("Agua", "", "1,5", "l"), "Agua 1,5 l");
  assert.equal(armarNombre("Pelotas", "Head", 3, "unidades"), "Pelotas Head 3 unidades");
  assert.equal(armarNombre("  Sándwich  ", " ", null, ""), "Sándwich");
  assert.equal(armarNombre("", "", "", ""), "");
  assert.equal(textoTamano(0), "");
});

test("búsqueda vacía: todos", () => {
  assert.deepEqual(ids({}), ["1", "2", "3", "4", "5", "6"]);
  assert.deepEqual(ids({ texto: "   " }), ["1", "2", "3", "4", "5", "6"]);
});

test("coincidencia parcial, sin mayúsculas ni acentos", () => {
  assert.deepEqual(ids({ texto: "villa" }), ["1"]);
  assert.deepEqual(ids({ texto: "SANDW" }), ["5"]);
  assert.deepEqual(ids({ texto: "sándwich" }), ["5"]);
  assert.deepEqual(ids({ texto: "isotonica" }), ["6"]);
  assert.deepEqual(ids({ texto: "agua" }), ["1", "2"]);
});

test("varias palabras: tienen que estar todas, en cualquier orden y campo", () => {
  assert.deepEqual(ids({ texto: "agua con" }), ["2"]);
  assert.deepEqual(ids({ texto: "andes gas" }), ["2"]);
  assert.deepEqual(ids({ texto: "agua head" }), []);
});

test("busca por marca, artículo, rubro, subrubro y código de barras", () => {
  assert.deepEqual(ids({ texto: "head" }), ["4"]);           // marca
  assert.deepEqual(ids({ texto: "gaseosa" }), ["3"]);        // artículo y subrubro
  assert.deepEqual(ids({ texto: "bebidas" }), ["1", "2", "3", "6"]); // rubro (incluye sus subrubros)
  assert.deepEqual(ids({ texto: "aguas" }), ["1", "2"]);     // subrubro
  assert.deepEqual(ids({ texto: "7790" }), ["1", "3", "4"]); // parte del código
  assert.deepEqual(ids({ texto: "aliment" }), ["5"]);
});

test("código de barras exacto: sólo ese producto, aunque haya otro rubro elegido", () => {
  assert.deepEqual(ids({ texto: "77900001" }), ["4"]);
  assert.deepEqual(ids({ texto: " 7790315001234 " }), ["1"]);
  assert.deepEqual(ids({ texto: "77900001", rubro: "beb" }), ["4"]);
});

test("rubro y subrubro elegidos se combinan con la búsqueda", () => {
  assert.deepEqual(ids({ rubro: "beb" }), ["1", "2", "3", "6"]);
  assert.deepEqual(ids({ rubro: "beb", subrubro: "agu" }), ["1", "2"]);
  assert.deepEqual(ids({ rubro: "beb", texto: "500" }), ["1", "3"]);
  assert.deepEqual(ids({ rubro: "beb", subrubro: "gas", texto: "agua" }), []);
  assert.deepEqual(ids({ rubro: "pel", texto: "agua" }), []);
  assert.deepEqual(ids({ rubro: "ali", texto: "MIGA" }), ["5"]);
});

test("rubros en orden, con la ruta Rubro › Subrubro", () => {
  assert.deepEqual(ordenarRubros(rubros).map((r) => r.id), ["beb", "agu", "gas", "ali", "pel"]);
  const porId = new Map(rubros.map((r) => [r.id, r]));
  assert.equal(rutaRubro("agu", porId), "Bebidas › Aguas");
  assert.equal(rutaRubro("pel", porId), "Pelotas");
  assert.equal(rutaRubro(null, porId), "");
});

// ---------- Árbol rubro → subrubro → productos (Vender y "+ Consumo") ----------
const resumir = (arbol) => arbol.map((r) => [r.id, r.total, r.directos.map((p) => p.id), r.subs.map((s) => [s.id, s.productos.map((p) => p.id)])]);

test("árbol: orden de la pestaña Rubros, directos aparte de los subrubros y cantidades", () => {
  assert.deepEqual(resumir(armarArbol(productos, rubros)), [
    ["beb", 4, ["6"], [["agu", ["2", "1"]], ["gas", ["3"]]]],
    ["ali", 1, ["5"], []],
    ["pel", 1, ["4"], []],
  ]);
});

test("árbol: sin rubro (o con un rubro que ya no existe) al final", () => {
  const extra = [{ id: "7", nombre: "Zeta", rubro_id: null }, { id: "8", nombre: "Alfa", rubro_id: "borrado" }];
  const arbol = armarArbol([...extra, ...productos], rubros);
  assert.deepEqual(resumir(arbol).at(-1), [SIN_RUBRO, 2, ["8", "7"], []]);
  assert.equal(arbol.at(-1).nombre, "Sin rubro");
});

test("árbol: un rubro desactivado se muestra si tiene productos activos; sin productos activos, no hay rama", () => {
  const apagados = rubros.map((r) => (["ali", "gas"].includes(r.id) ? { ...r, activo: false } : r));
  assert.deepEqual(armarArbol(productos, apagados).map((r) => r.id), ["beb", "ali", "pel"]);
  const inactivos = productos.map((p) => (["3", "4"].includes(p.id) ? { ...p, activo: false } : p));
  const arbol = armarArbol(inactivos, rubros);
  assert.deepEqual(arbol.map((r) => r.id), ["beb", "ali"]);
  assert.deepEqual(arbol[0].subs.map((s) => s.id), ["agu"]);
  assert.deepEqual(armarArbol([], rubros), []);
});

test("árbol: lo que no tiene stock va al final de su rama (sin control de stock no cuenta)", () => {
  const p = (id, nombre, stock, controla_stock = true) => ({ id, nombre, rubro_id: "gas", stock, controla_stock });
  assert.deepEqual(armarArbol([p("a", "A", 0), p("c", "C", 3), p("b", "B", 0, false)], rubros)[0].subs[0].productos.map((x) => x.id), ["b", "c", "a"]);
});

test("árbol buscando: sólo ramas con coincidencias, con su cantidad", () => {
  const buscar = (texto) => resumir(armarArbol(filtrarProductos(productos, rubros, { texto }), rubros));
  assert.deepEqual(buscar("agua"), [["beb", 2, [], [["agu", ["2", "1"]]]]]);
  assert.deepEqual(buscar("7790895000997"), [["beb", 1, [], [["gas", ["3"]]]]]);
  assert.deepEqual(buscar("nada de esto"), []);
});

test("árbol: unidades elegidas por rama y qué se abre al tocar un rubro", () => {
  const arbol = armarArbol(productos, rubros);
  assert.deepEqual(unidadesPorRama(arbol, { 1: 2, 3: 1, 6: 4, 5: 0 }), { beb: 7, agu: 2, gas: 1, ali: 0, pel: 0 });
  assert.deepEqual(alAbrir(arbol[0]), ["beb"]);
  const [soloSub] = armarArbol(productos.filter((p) => p.rubro_id === "agu"), rubros);
  assert.deepEqual(alAbrir(soloSub), ["beb", "agu"]);
});

// ---------- Opciones del árbol (Ventas → Productos y Rubros) ----------
const conInactivos = [...productos,
  { id: "9", nombre: "Agua Aaa vieja", rubro_id: "agu", activo: false, controla_stock: true, stock: 0, stock_minimo: 5 },
  { id: "10", nombre: "Agua agotada", rubro_id: "agu", activo: true, controla_stock: true, stock: 0, stock_minimo: 0 },
];
const conVacios = [...rubros,
  { id: "otr", nombre: "Otros", padre_id: null, orden: 9, activo: false },
  { id: "ene", nombre: "Energizantes", padre_id: "beb", orden: 9, activo: true },
];

test("árbol con inactivos: entran al final de su rama, después de lo agotado; sin la opción, no", () => {
  const con = armarArbol(conInactivos, rubros, { inactivos: true })[0];
  assert.deepEqual(con.subs[0].productos.map((p) => p.id), ["2", "1", "10", "9"]);
  assert.equal(con.total, 6);
  assert.deepEqual(armarArbol(conInactivos, rubros)[0].subs[0].productos.map((p) => p.id), ["2", "1", "10"]);
});

test("árbol con ramas vacías: rubros y subrubros sin productos, también inactivos; sin la opción, no", () => {
  const con = armarArbol(productos, conVacios, { vacias: true });
  assert.deepEqual(con.map((r) => [r.id, r.total]), [["beb", 4], ["ali", 1], ["pel", 1], ["otr", 0]]); // "Sin rubro" vacío no aparece
  assert.deepEqual(con[0].subs.map((s) => s.id), ["agu", "gas", "ene"]);
  assert.deepEqual(resumir(armarArbol(productos, conVacios)), resumir(armarArbol(productos, rubros)));
});

test("a reponer: activos con stock en el mínimo o por debajo, sumados por rama", () => {
  const p = (id, rubro_id, stock, stock_minimo, mas = {}) => ({ id, nombre: id, rubro_id, stock, stock_minimo, activo: true, controla_stock: true, ...mas });
  const lista = [p("a", "agu", 2, 2), p("b", "agu", 3, 2), p("c", "gas", 0, 0), p("d", "beb", 1, 5), p("e", "beb", 0, 5, { activo: false }), p("f", "pel", 0, 5, { controla_stock: false })];
  assert.deepEqual(lista.filter(aReponer).map((x) => x.id), ["a", "c", "d"]);
  assert.deepEqual(sumarPorRama(armarArbol(lista, rubros, { inactivos: true }), (x) => Number(aReponer(x))), { beb: 3, agu: 1, gas: 1, pel: 0 });
});
