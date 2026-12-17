// Tests del historial de gastos en la pantalla (lib/gastos.ts): filtros, buscador, total sin anulados y quién pagó.
import { test } from "node:test";
import assert from "node:assert/strict";
import { filtrarGastos, totalGastos, textoQuienPago, pagadores, SIN_FILTRO_GASTOS } from "../lib/gastos.ts";

const g = (p) => ({ id: p.concepto, fecha: "2026-12-10", categoria: "insumos", categoria_nombre: "Insumos", monto: 1000, medio: "caja",
  pagado_por: "beto@club.com", pagado_por_nombre: "Beto", nota: "", creado_por: "", creado_at: "", anulado_at: null, anulado_por: null, ...p });
const lista = [
  g({ concepto: "Hielo", monto: 2500 }),
  g({ concepto: "Red nueva", categoria: "mantenimiento", medio: "bolsillo", monto: 20000, nota: "cancha 2" }),
  g({ concepto: "Factura de luz", categoria: "luz", medio: "cuenta", pagado_por: "", pagado_por_nombre: "", monto: 30000 }),
  g({ concepto: "Lavandina", pagado_por: "dani@club.com", pagado_por_nombre: "", medio: "bolsillo", monto: 800, anulado_at: "2026-12-11" }),
];

test("filtros: categoría, quién pagó y medio se combinan", () => {
  assert.deepEqual(filtrarGastos(lista, { ...SIN_FILTRO_GASTOS, medio: "bolsillo" }).map((x) => x.concepto), ["Red nueva", "Lavandina"]);
  assert.deepEqual(filtrarGastos(lista, { ...SIN_FILTRO_GASTOS, medio: "bolsillo", quien: "beto@club.com" }).map((x) => x.concepto), ["Red nueva"]);
  assert.deepEqual(filtrarGastos(lista, { ...SIN_FILTRO_GASTOS, categoria: "luz" }).map((x) => x.concepto), ["Factura de luz"]);
  assert.equal(filtrarGastos(lista, SIN_FILTRO_GASTOS).length, 4);
});

test("buscador: en concepto o nota, sin acentos ni mayúsculas, todas las palabras", () => {
  assert.deepEqual(filtrarGastos(lista, { ...SIN_FILTRO_GASTOS, texto: "CANCHA" }).map((x) => x.concepto), ["Red nueva"]);
  assert.deepEqual(filtrarGastos(lista, { ...SIN_FILTRO_GASTOS, texto: "factura lúz" }).map((x) => x.concepto), ["Factura de luz"]);
  assert.deepEqual(filtrarGastos(lista, { ...SIN_FILTRO_GASTOS, texto: "red agua" }), []);
});

test("total: no suma los anulados (que igual se listan)", () => {
  assert.equal(totalGastos(lista), 52500);
  assert.equal(totalGastos(filtrarGastos(lista, { ...SIN_FILTRO_GASTOS, medio: "bolsillo" })), 20000);
});

test("quién pagó, en texto, y la lista de pagadores", () => {
  assert.equal(textoQuienPago(lista[0]), "Caja de Beto");
  assert.equal(textoQuienPago(lista[1]), "Bolsillo de Beto (a reintegrar)");
  assert.equal(textoQuienPago(lista[2]), "Cuenta del club");
  assert.equal(textoQuienPago(lista[3]), "Bolsillo de dani (a reintegrar)");
  assert.deepEqual(pagadores(lista), [{ email: "beto@club.com", nombre: "Beto" }, { email: "dani@club.com", nombre: "dani" }]);
});
