// Tests de la lógica del lector de códigos de barras y de la carga de mercadería (sin base de datos).
// Uso: npm test (Node 22.18 o más nuevo, que lee TypeScript sin compilar).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  avisoMargen, buscarPorCodigo, costoUnitarioPack, crearAntirrebote, limpiarCodigo, margen, pareceCodigo,
  precioConMargen, resumenCarga,
} from "../lib/lector.ts";

test("limpiar el código: sin espacios, Enter, tabs ni caracteres invisibles de la lectora", () => {
  assert.equal(limpiarCodigo(" 7790315001234\r\n"), "7790315001234");
  assert.equal(limpiarCodigo("\u200b7790 315\t001234\ufeff"), "7790315001234");
  assert.equal(limpiarCodigo(null), "");
});

test("¿parece un código? 6 a 14 números", () => {
  assert.ok(pareceCodigo("7790315001234"));
  assert.ok(pareceCodigo("12345678"));
  assert.ok(!pareceCodigo("coca"));
  assert.ok(!pareceCodigo("123"));
  assert.ok(!pareceCodigo("779031500123456"));
});

test("buscar por código: exacto (activo o no), nunca por parte", () => {
  const ps = [
    { id: "a", activo: true, codigo_barras: "7790315001234" },
    { id: "b", activo: false, codigo_barras: "7790895000997" },
    { id: "c", activo: true, codigo_barras: null },
  ];
  assert.equal(buscarPorCodigo(ps, "7790315001234\n")?.id, "a");
  assert.equal(buscarPorCodigo(ps, "7790895000997")?.id, "b");
  assert.equal(buscarPorCodigo(ps, "779031500123"), null);
  assert.equal(buscarPorCodigo(ps, ""), null);
});

test("pack: costo unitario = costo del pack / unidades, redondeado", () => {
  assert.equal(costoUnitarioPack(9000, 6), 1500);
  assert.equal(costoUnitarioPack(10000, 6), 1667);
  assert.equal(costoUnitarioPack(10000, 0), null);
  assert.equal(costoUnitarioPack(0, 12), 0);
});

test("margen y precio para mantenerlo (redondeado hacia arriba a $10)", () => {
  assert.equal(margen(2000, 1200), 40);
  assert.equal(margen(2000, null), null);
  assert.equal(margen(0, 100), null);
  assert.equal(precioConMargen(1500, 40), 2500);
  assert.equal(precioConMargen(1333, 40), 2230);  // 2221,67 → 2230
  assert.ok(margen(precioConMargen(1333, 40), 1333) >= 40);
});

test("aviso de margen: sólo si el costo subió, con el precio que devuelve el margen anterior", () => {
  assert.deepEqual(avisoMargen(2000, 1200, 1500), { antes: 40, ahora: 25, baja: 15, sugerido: 2500 });
  assert.equal(avisoMargen(2000, 1200, 1200), null);   // igual
  assert.equal(avisoMargen(2000, 1200, 1000), null);   // bajó
  assert.equal(avisoMargen(2000, null, 1500), null);   // sin costo anterior
  assert.equal(avisoMargen(2000, 1200, null), null);
  // Precio 0: no hay margen que comparar.
  assert.equal(avisoMargen(0, 100, 200), null);
});

test("resumen de la carga: artículos distintos, unidades y total gastado", () => {
  const r = resumenCarga([
    { producto_id: "a", nombre: "Agua", cantidad: 12, costo_unit: 800, nuevo: false },
    { producto_id: "b", nombre: "Coca", cantidad: 6, costo_unit: 1500, nuevo: true },
    { producto_id: "a", nombre: "Agua", cantidad: 6, costo_unit: 850, nuevo: false },
    { producto_id: "c", nombre: "Tubo", cantidad: 3, costo_unit: null, nuevo: true },
  ]);
  assert.deepEqual(r, { articulos: 3, unidades: 27, total: 12 * 800 + 6 * 1500 + 6 * 850, sinCosto: 3, nuevos: 2 });
  assert.deepEqual(resumenCarga([]), { articulos: 0, unidades: 0, total: 0, sinCosto: 0, nuevos: 0 });
});

test("antirrebote de la cámara: el mismo código no cuenta mientras sigue a la vista", () => {
  const nuevo = crearAntirrebote(1000);
  assert.equal(nuevo("A", 0), true);
  assert.equal(nuevo("A", 300), false);   // sigue enfocado
  assert.equal(nuevo("A", 1200), false);  // se vio hace 900 ms
  assert.equal(nuevo("A", 2300), true);   // estuvo 1,1 s sin verse: es otra unidad
  assert.equal(nuevo("B", 2400), true);   // otro producto cuenta enseguida
  assert.equal(nuevo("A", 2500), true);
});
