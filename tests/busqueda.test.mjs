// Tests del buscador de productos (Ventas → Vender y Productos) y del nombre armado.
// No necesitan base de datos. Uso: npm test (Node 22.18 o más nuevo, que lee TypeScript sin compilar).
import { test } from "node:test";
import assert from "node:assert/strict";
import { armarNombre, filtrarProductos, normalizar, ordenarRubros, rutaRubro, textoTamano } from "../lib/productos.ts";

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
