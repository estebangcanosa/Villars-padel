// Tests del cupón al costo para socios: sólo socios (para sí mismos), cálculo al costo, productos sin costo,
// rubros, topes por período, ganancia con margen 0, consumos de socios, anulación y Cambios.
// Uso: npm test (necesita un Postgres local; ver README → "Tests").
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_alcosto_" + process.pid;
const MIGRACION = "20261217180000_cupon_al_costo.sql";
const sql = (archivo) => readFileSync(new URL(archivo, import.meta.url), "utf8");
let db;
const SOCIO = "ana@club.com";
const SOCIA2 = "caro@club.com";
const EMPLEADO = "beto@club.com";
const socio = { email: SOCIO };
const socia2 = { email: SOCIA2 };
const empleado = { email: EMPLEADO };
let bebidas, golosinas, agua, gaseosa, alfajor, chicle, cuponId;
const CODIGO = "SOCIOSCOSTO";

// Arranca con la base de antes de esta migración (con un cupón viejo ya usado) y le aplica la nueva.
before(async () => {
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`create database ${DB}`);
  await admin.end();
  db = new pg.Client({ connectionString: BASE.replace(/\/[^/]*$/, "/" + DB) });
  await db.connect();
  await db.query(sql("./supabase_stub.sql"));
  const anteriores = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => f.endsWith(".sql") && f < MIGRACION).sort();
  for (const f of anteriores) await db.query(sql(`../supabase/migrations/${f}`));
  await db.query(`insert into admins (email, nombre, rol) values ('${SOCIO}', 'Ana', 'socio'), ('${SOCIA2}', 'Caro', 'socio'), ('${EMPLEADO}', 'Beto', 'empleado')`);
  bebidas = (await db.query("select id from rubros where nombre = 'Bebidas'")).rows[0].id;
  golosinas = (await db.query("insert into rubros (nombre, orden) values ('Golosinas', 50) returning id")).rows[0].id;
  // Un cupón viejo (10 %) para ver que sigue andando después de la migración.
  await db.query(`insert into cupones (nombre, para, tipo, valor, aplica_a) values ('Viejo', 'clientes', 'porcentaje', 10, 'ventas')`);
  await db.query(`insert into cupon_codigos (codigo, cupon_id) select 'VIEJO10', id from cupones where nombre = 'Viejo'`);
  await db.query(sql(`../supabase/migrations/${MIGRACION}`));
  await db.query(sql(`../supabase/migrations/${MIGRACION}`)); // idempotente
  await db.query(sql("../supabase/schema.sql"));               // y el schema completo encima, también

  const prod = async (nombre, rubro, precio, costo, stock = 50) =>
    (await db.query("insert into productos (nombre, rubro_id, precio, costo, stock, controla_stock) values ($1, $2, $3, $4, $5, true) returning id",
      [nombre, rubro, precio, costo, stock])).rows[0].id;
  agua = await prod("Agua", bebidas, 2000, 1200);
  gaseosa = await prod("Gaseosa", bebidas, 3000, 3500);   // costo mayor al precio: paga el precio
  alfajor = await prod("Alfajor", golosinas, 1500, 900);
  chicle = await prod("Chicle", bebidas, 500, null);       // sin costo cargado
});

after(async () => {
  await db?.end();
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`drop database if exists ${DB}`);
  await admin.end();
});

async function como(quien, consulta, params = []) {
  const claims = { sub: randomUUID(), email: quien.email, role: "authenticated" };
  await db.query("begin");
  try {
    await db.query("set local role authenticated");
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    const r = await db.query(consulta, params);
    await db.query("commit");
    return r.rows[0] ? Object.values(r.rows[0])[0] : null;
  } catch (e) {
    await db.query("rollback");
    throw e;
  }
}
const uno = async (consulta, params = []) => (await db.query(consulta, params)).rows[0];
const vender = (quien, items, cupon = CODIGO, metodo = "transferencia") =>
  como(quien, "select admin_vender($1, $2, '', $3, null)", [JSON.stringify(items), metodo, cupon]);
const hoy = async () => (await uno("select extract(year from hoy_ar())::int anio, extract(month from hoy_ar())::int mes"));

test("el socio crea el cupón al costo: queda para socios, en el buffet, con rubros y topes", async () => {
  cuponId = await como(socio, "select admin_guardar_cupon($1)", [{
    nombre: "Socios al costo", para: "clientes", tipo: "al_costo", valor: "50", codigo: CODIGO,
    rubros: [bebidas], tope_unidades: "6", periodo: "mes", limite_persona: "",
  }]);
  const c = await uno("select para, tipo, aplica_a, valor, rubros, tope_unidades, tope_monto, periodo from cupones where id = $1", [cuponId]);
  assert.deepEqual(c, { para: "socios", tipo: "al_costo", aplica_a: "ventas", valor: 0, rubros: [bebidas], tope_unidades: 6, tope_monto: null, periodo: "mes" });
  // En Cambios, los rubros con su nombre.
  const cam = await uno("select detalle from cambios where tabla = 'cupones' and registro = $1 and operacion = 'alta'", [cuponId]);
  assert.equal(cam.detalle.rubros, "Bebidas");
  // Sin rubros = todos (y también queda en Cambios).
  const todos = await como(socio, "select admin_guardar_cupon($1)", [{ nombre: "Todo al costo", tipo: "al_costo", codigo: "TODOCOSTO", rubros: [], activo: false }]);
  assert.equal((await uno("select rubros from cupones where id = $1", [todos])).rubros, null);
  await como(socio, "select admin_guardar_cupon($1)", [{ id: todos, nombre: "Todo al costo", tipo: "al_costo", rubros: [golosinas], activo: false }]);
  const cam2 = await uno("select detalle from cambios where tabla = 'cupones' and registro = $1 and operacion = 'cambio'", [todos]);
  assert.deepEqual(cam2.detalle.rubros, { antes: null, despues: "Golosinas" });
  // Un empleado no crea cupones.
  await assert.rejects(como(empleado, "select admin_guardar_cupon($1)", [{ nombre: "x", tipo: "al_costo", codigo: "XX1" }]), /sólo un socio/);
});

test("un empleado no puede usarlo (ni verlo, ni sus consumos): lo controla la base", async () => {
  await assert.rejects(vender(empleado, [{ producto_id: agua, cantidad: 1 }]), /sólo un socio/);
  await assert.rejects(como(empleado, "select admin_ver_cupon($1, '', null, $2)", [CODIGO, JSON.stringify([{ producto_id: agua, cantidad: 1 }])]), /sólo un socio/);
  await assert.rejects(como(empleado, "select mis_cupones_socio()"), /sólo un socio/);
  const { anio, mes } = await hoy();
  await assert.rejects(como(empleado, "select admin_consumos_socios($1, $2, null)", [anio, mes]), /sólo un socio/);
  // Tampoco desde la web (turnos), ni nada quedó vendido.
  await assert.rejects(como(socio, "select admin_ver_cupon($1, '', 10000, null)", [CODIGO]), /no es para turnos/);
  assert.equal((await uno("select count(*)::int n from ventas")).n, 0);
  assert.equal((await uno("select stock from productos where id = $1", [agua])).stock, 50);
});

test("productos sin costo o de otro rubro: no se puede, y avisa cuáles", async () => {
  await assert.rejects(vender(socio, [{ producto_id: agua, cantidad: 1 }, { producto_id: chicle, cantidad: 1 }]), /falta cargar el costo de: Chicle/);
  await assert.rejects(vender(socio, [{ producto_id: alfajor, cantidad: 1 }]), /sólo para Bebidas\. No entra: Alfajor/);
  assert.equal((await uno("select count(*)::int n from ventas")).n, 0);
});

let venta1;
test("cálculo al costo: paga el costo (nunca más que el precio), venta marcada, margen 0", async () => {
  const items = [{ producto_id: agua, cantidad: 2, precio_unit: 1 }, { producto_id: gaseosa, cantidad: 1 }];
  const vista = await como(socio, "select admin_ver_cupon($1, '', null, $2)", [CODIGO, JSON.stringify(items)]);
  assert.equal(vista.tipo, "al_costo");
  assert.equal(vista.descuento, 1600);             // 2 × (2000 − 1200) + 0
  assert.deepEqual(vista.lineas, [1600, 0]);

  venta1 = await vender(socio, items, CODIGO, "transferencia"); // el precio_unit que mande la pantalla no cuenta
  const v = await uno("select total, descuento, cupon, consumo_socio, vendido_por, metodo from ventas where id = $1", [venta1]);
  assert.deepEqual(v, { total: 5400, descuento: 1600, cupon: CODIGO, consumo_socio: true, vendido_por: SOCIO, metodo: "transferencia" });
  const l = (await db.query("select nombre, cantidad, precio_unit, descuento, subtotal, costo_unit from venta_items where venta_id = $1 order by nombre", [venta1])).rows;
  assert.deepEqual(l, [
    { nombre: "Agua", cantidad: 2, precio_unit: 2000, descuento: 1600, subtotal: 2400, costo_unit: 1200 },
    { nombre: "Gaseosa", cantidad: 1, precio_unit: 3000, descuento: 0, subtotal: 3000, costo_unit: 3000 },
  ]);
  // Uso del cupón a nombre del socio, y el stock baja como en cualquier venta.
  const u = await uno("select persona, descuento from cupon_usos where venta_id = $1", [venta1]);
  assert.deepEqual(u, { persona: SOCIO, descuento: 1600 });
  assert.equal((await uno("select stock from productos where id = $1", [agua])).stock, 48);
  // En la ganancia del buffet cuenta como margen 0 (no como pérdida, aunque la gaseosa cueste más).
  const { anio, mes } = await hoy();
  const r = await como(socio, "select admin_resumen_ventas($1, $2)", [anio, mes]);
  assert.equal(r.total, 5400);
  assert.equal(r.ganancia, 0);
  assert.equal(r.vendido_sin_costo, 0);
});

test("el socio no paga en efectivo: transferencia o a su cuenta (y 'a su cuenta' es sólo para consumos de socio)", async () => {
  await assert.rejects(vender(socio, [{ producto_id: agua, cantidad: 1 }], CODIGO, "efectivo"), /no se pagan en efectivo/);
  await assert.rejects(vender(socio, [{ producto_id: agua, cantidad: 1 }], null, "cuenta_socio"), /sólo para consumos de socio/);
  await assert.rejects(vender(empleado, [{ producto_id: agua, cantidad: 1 }], null, "cuenta_socio"), /sólo para consumos de socio/);
  assert.equal((await uno("select count(*)::int n from ventas where metodo = 'efectivo' or metodo = 'cuenta_socio'")).n, 0);
});

test("tope de unidades por período", async () => {
  // Ya lleva 3 de 6 este mes.
  const mios = await como(socio, "select mis_cupones_socio()");
  assert.equal(mios.length, 1);
  assert.equal(mios[0].codigo, CODIGO);
  assert.equal(mios[0].unidades, 3);
  assert.equal(mios[0].monto, 5400);
  await assert.rejects(vender(socio, [{ producto_id: agua, cantidad: 4 }]), /tope de 6 unidades por mes: ya llevás 3 y esta compra suma 4/);
  // El tope es por socio: otra socia arranca de cero.
  const v2 = await vender(socia2, [{ producto_id: agua, cantidad: 4 }], CODIGO, "cuenta_socio");
  // A su cuenta: no entra en ninguna caja de efectivo.
  assert.equal((await uno("select count(*)::int n from v_caja where ref = $1", [v2])).n, 0);
  assert.equal((await uno("select persona from cupon_usos where venta_id = $1", [v2])).persona, SOCIA2);
  // Y tope de $ también.
  await como(socio, "select admin_guardar_cupon($1)", [{ id: cuponId, nombre: "Socios al costo", tipo: "al_costo", rubros: [bebidas], tope_monto: "6000", periodo: "mes" }]);
  await assert.rejects(vender(socio, [{ producto_id: agua, cantidad: 1 }]), /tope de \$6000 por mes: ya llevás \$5400 y esta compra suma \$1200/);
});

test("consumos de socios: detalle por ítem, filtros y totales por socio", async () => {
  const { anio, mes } = await hoy();
  const todo = await como(socio, "select admin_consumos_socios($1, $2, null)", [anio, mes]);
  assert.equal(todo.consumos.length, 2);
  assert.deepEqual(todo.socios.map((s) => s.email).sort(), [SOCIO, SOCIA2]); // el empleado no aparece
  const ana = todo.consumos.find((c) => c.socio === SOCIO);
  assert.deepEqual({ nombre: ana.nombre, precio_venta: ana.precio_venta, pagado: ana.pagado, descuento: ana.descuento, anulado: ana.anulado },
    { nombre: "Ana", precio_venta: 7000, pagado: 5400, descuento: 1600, anulado: false });
  assert.deepEqual(ana.items.map((i) => [i.nombre, i.cantidad, i.precio_unit, i.pagado, i.descuento]),
    [["Agua", 2, 2000, 2400, 1600], ["Gaseosa", 1, 3000, 3000, 0]]);
  const tAna = todo.totales.find((t) => t.socio === SOCIO);
  assert.deepEqual({ consumos: tAna.consumos, unidades: tAna.unidades, pagado: tAna.pagado, descuento: tAna.descuento }, { consumos: 1, unidades: 3, pagado: 5400, descuento: 1600 });

  const tCaro = todo.totales.find((t) => t.socio === SOCIA2);
  assert.deepEqual({ transferencia: tCaro.transferencia, a_cuenta: tCaro.a_cuenta }, { transferencia: 0, a_cuenta: 4800 });
  assert.deepEqual({ transferencia: tAna.transferencia, a_cuenta: tAna.a_cuenta }, { transferencia: 5400, a_cuenta: 0 });
  const soloCaro = await como(socio, "select admin_consumos_socios($1, $2, $3)", [anio, mes, SOCIA2]);
  assert.deepEqual(soloCaro.consumos.map((c) => c.socio), [SOCIA2]);
  const otroMes = await como(socio, "select admin_consumos_socios($1, $2, null)", [anio - 1, mes]);
  assert.deepEqual(otroMes.consumos, []);
});

test("anular la venta anula el uso del cupón (no se borra), libera el tope y queda en Cambios", async () => {
  await assert.rejects(como(empleado, "select admin_anular_venta($1)", [venta1]), /sólo un socio/);
  await como(socia2, "select admin_anular_venta($1)", [venta1]);
  const u = await uno("select anulado_at is not null anulado, anulado_por from cupon_usos where venta_id = $1", [venta1]);
  assert.deepEqual(u, { anulado: true, anulado_por: SOCIA2 });
  assert.equal((await uno("select stock from productos where id = $1", [agua])).stock, 50 - 4); // volvió lo de Ana
  const cam = await uno("select quien, referencia, detalle from cambios where tabla = 'cupon_usos' order by id desc limit 1");
  assert.equal(cam.quien, SOCIA2);
  assert.match(cam.referencia, new RegExp(`Uso del cupón ${CODIGO} · ${SOCIO} · venta \\$5400`));
  assert.deepEqual(cam.detalle.anulado_por, { antes: null, despues: SOCIA2 });

  const { anio, mes } = await hoy();
  const r = await como(socio, "select admin_consumos_socios($1, $2, $3)", [anio, mes, SOCIO]);
  assert.equal(r.consumos[0].anulado, true);   // se sigue viendo, marcado
  assert.deepEqual(r.totales, []);             // pero no suma
  const mios = await como(socio, "select mis_cupones_socio()");
  assert.equal(mios[0].unidades, 0);
  // Con el tope liberado, vuelve a poder comprar.
  await vender(socio, [{ producto_id: agua, cantidad: 1 }]);
});

test("los cupones de siempre siguen andando igual", async () => {
  const v = await vender(empleado, [{ producto_id: alfajor, cantidad: 2 }], "VIEJO10", "efectivo");
  const r = await uno("select total, descuento, consumo_socio from ventas where id = $1", [v]);
  assert.deepEqual(r, { total: 2700, descuento: 300, consumo_socio: false });
  assert.equal((await uno("select costo_unit from venta_items where venta_id = $1", [v])).costo_unit, 900);
});
