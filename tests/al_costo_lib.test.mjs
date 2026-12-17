// Tests de las cuentas del consumo de socio al costo en la pantalla (lib/alCosto.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { precioAlCosto, entraEnRubros, motivoNoAlCosto, resumenAlCosto, quedaDelTope } from "../lib/alCosto.ts";

const rubros = [{ id: "beb", padre_id: null }, { id: "aguas", padre_id: "beb" }, { id: "gol", padre_id: null }];
const agua = { id: "1", nombre: "Agua", precio: 2000, costo: 1200, rubro_id: "aguas" };
const gaseosa = { id: "2", nombre: "Gaseosa", precio: 3000, costo: 3500, rubro_id: "beb" };
const chicle = { id: "3", nombre: "Chicle", precio: 500, costo: null, rubro_id: "gol" };

test("precio al costo: el costo, nunca más que el precio; sin costo = no se puede", () => {
  assert.equal(precioAlCosto(agua), 1200);
  assert.equal(precioAlCosto(gaseosa), 3000);
  assert.equal(precioAlCosto(chicle), null);
  assert.equal(precioAlCosto({ ...agua, costo: 0 }), 0);
});

test("rubros del cupón: un rubro incluye sus subrubros; vacío = todos", () => {
  assert.equal(entraEnRubros(agua, ["beb"], rubros), true);
  assert.equal(entraEnRubros(agua, ["aguas"], rubros), true);
  assert.equal(entraEnRubros(gaseosa, ["aguas"], rubros), false);
  assert.equal(entraEnRubros(chicle, [], rubros), true);
  assert.equal(entraEnRubros({ ...agua, rubro_id: null }, ["beb"], rubros), false);
});

test("avisa por qué no se puede agregar", () => {
  assert.match(motivoNoAlCosto(chicle, [], rubros), /Chicle no tiene el costo cargado/);
  assert.match(motivoNoAlCosto(agua, ["gol"], rubros), /otro rubro/);
  assert.equal(motivoNoAlCosto(agua, ["beb"], rubros), "");
});

test("resumen: precio de venta, pagado y descuento", () => {
  assert.deepEqual(resumenAlCosto([{ p: agua, cantidad: 2 }, { p: gaseosa, cantidad: 1 }]),
    { venta: 7000, pagado: 5400, descuento: 1600, unidades: 3 });
  assert.equal(quedaDelTope(6, 4), 2);
  assert.equal(quedaDelTope(6, 9), 0);
  assert.equal(quedaDelTope(null, 9), null);
});
