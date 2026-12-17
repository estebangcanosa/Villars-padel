// Tests de Caja y gastos: quién pagó (caja, cuenta, bolsillo), reintegros, permisos por rol, categorías editables,
// balance del mes, Cambios y la migración sobre la base anterior.
// Uso: npm test (necesita un Postgres local; ver README → "Tests").
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_caja_" + process.pid;
const MIGRACION = "20261217200000_caja_gastos.sql";
const sql = (archivo) => readFileSync(new URL(archivo, import.meta.url), "utf8");
let db;
const ANA = "ana@club.com";     // socia
const CARO = "caro@club.com";   // socia
const BETO = "beto@club.com";   // empleado
const DANI = "dani@club.com";   // empleado
const ana = { email: ANA }, caro = { email: CARO }, beto = { email: BETO }, dani = { email: DANI };
let gastoViejo;

// Arranca con la base de antes (con un gasto viejo de categoría "luz") y le aplica la migración nueva.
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
  await db.query(`insert into admins (email, nombre, rol) values ('${ANA}', 'Ana', 'socio'), ('${CARO}', 'Caro', 'socio'),
                  ('${BETO}', 'Beto', 'empleado'), ('${DANI}', 'Dani', 'empleado')`);
  gastoViejo = (await db.query(`insert into gastos (fecha, concepto, categoria, monto, medio, pagado_por)
                                values (hoy_ar(), 'Factura de luz', 'luz', 30000, 'cuenta', '') returning id`)).rows[0].id;
  await db.query(sql(`../supabase/migrations/${MIGRACION}`));
  await db.query(sql(`../supabase/migrations/${MIGRACION}`)); // idempotente
  await db.query(sql("../supabase/schema.sql"));               // y el schema completo encima, también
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
const gasto = (quien, p) => como(quien, "select admin_guardar_gasto($1)", [{ concepto: "Algo", categoria: "insumos", monto: 1000, ...p }]);
const caja = async (email) => (await uno("select coalesce(sum(monto), 0)::int s from v_caja where persona = $1", [email])).s;
const mes = () => uno("select date_trunc('month', hoy_ar())::date::text d, hoy_ar()::text hoy");
const gastosDelMes = async (quien) => { const { d, hoy } = await mes(); return como(quien, "select admin_gastos($1, $2)", [d, hoy]); };

test("migración: las cinco categorías de siempre, el gasto viejo conserva la suya", async () => {
  const cats = await como(beto, "select admin_categorias_gasto()");
  assert.deepEqual(cats.map((c) => c.clave), ["alquiler", "luz", "mantenimiento", "insumos", "otros"]);
  assert.equal(cats.find((c) => c.clave === "luz").usos, 1);
  const g = (await gastosDelMes(ana)).find((x) => x.id === gastoViejo);
  assert.deepEqual({ categoria: g.categoria, nombre: g.categoria_nombre, medio: g.medio }, { categoria: "luz", nombre: "Luz", medio: "cuenta" });
  // La base no acepta una categoría que no existe.
  await assert.rejects(db.query("insert into gastos (concepto, categoria, monto) values ('x', 'inventada', 1)"), /gastos_categoria_fk/);
});

test("efectivo de mi caja: descuenta de la caja de quien lo carga, o de otro si lo elige un socio", async () => {
  // Beto cobró 10.000 en efectivo en el buffet.
  await db.query(`insert into ventas (vendido_por, metodo, total) values ('${BETO}', 'efectivo', 10000)`);
  await gasto(beto, { concepto: "Hielo", monto: 2500, medio: "caja" });
  assert.equal(await caja(BETO), 7500);
  await gasto(ana, { concepto: "Pelotas", monto: 1500, medio: "caja", pagado_por: BETO }); // Ana lo carga desde la caja de Beto
  assert.equal(await caja(BETO), 6000);
  const r = await uno("select creado_por, pagado_por from gastos where concepto = 'Pelotas'");
  assert.deepEqual(r, { creado_por: ANA, pagado_por: BETO });
});

test("permisos: un empleado sólo con su caja o de su bolsillo, a su nombre; ve sólo los suyos; no anula", async () => {
  await assert.rejects(gasto(beto, { medio: "cuenta" }), /los carga un socio/);
  await assert.rejects(gasto(beto, { medio: "caja", pagado_por: DANI }), /Sólo un socio puede cargar un gasto a nombre de otro/);
  await assert.rejects(gasto(beto, { medio: "bolsillo", pagado_por: ANA }), /Sólo un socio/);
  await gasto(dani, { concepto: "Lavandina", medio: "bolsillo", monto: 800 });
  // Beto ve los que cargó o pagó él (Hielo y Pelotas), no los de Dani ni el de la cuenta.
  assert.deepEqual((await gastosDelMes(beto)).map((g) => g.concepto).sort(), ["Hielo", "Pelotas"]);
  assert.deepEqual((await gastosDelMes(dani)).map((g) => g.concepto), ["Lavandina"]);
  assert.equal((await gastosDelMes(ana)).length, 4);
  const id = (await uno("select id from gastos where concepto = 'Hielo'")).id;
  await assert.rejects(como(beto, "select admin_anular_gasto($1)", [id]), /sólo un socio/);
  await assert.rejects(como(beto, "select admin_reintegrar($1, 100, 'cuenta')", [DANI]), /sólo un socio/);
  await assert.rejects(como(beto, "select admin_guardar_categoria_gasto($1)", [{ nombre: "Limpieza" }]), /sólo un socio/);
  await assert.rejects(como(beto, "select est_balance(hoy_ar())"), /sólo un socio/);
  // Y las tablas no se leen directo.
  assert.equal((await como(beto, "select count(*)::int from gastos")), 0);
  // Anular: sólo socios. El efectivo vuelve a la caja.
  await como(caro, "select admin_anular_gasto($1)", [id]);
  assert.equal(await caja(BETO), 8500);
  assert.equal((await gastosDelMes(beto)).find((g) => g.id === id).anulado_por, CARO);
});

test("de su bolsillo → a reintegrar; reintegro parcial y total; desaparece de pendientes", async () => {
  await gasto(ana, { concepto: "Red nueva", medio: "bolsillo", monto: 20000, pagado_por: BETO, categoria: "mantenimiento" });
  await gasto(beto, { concepto: "Tiza", medio: "bolsillo", monto: 1000 });
  let r = await como(ana, "select admin_reintegros()");
  const pBeto = r.pendientes.find((p) => p.persona === BETO);
  assert.deepEqual({ gastado: pBeto.gastado, reintegrado: pBeto.reintegrado, saldo: pBeto.saldo }, { gastado: 21000, reintegrado: 0, saldo: 21000 });
  assert.deepEqual(r.pendientes.map((p) => p.persona).sort(), [BETO, DANI]);
  // Un gasto de su bolsillo no toca ninguna caja.
  assert.equal(await caja(BETO), 8500);
  // Beto ve lo suyo, sin los de Dani.
  assert.deepEqual((await como(beto, "select admin_reintegros()")).pendientes.map((p) => p.persona), [BETO]);
  assert.equal((await como(beto, "select mi_caja_detalle()")).a_reintegrar, 21000);

  await assert.rejects(como(ana, "select admin_reintegrar($1, 30000, 'cuenta')", [BETO]), /no se le puede reintegrar más/);
  await assert.rejects(como(ana, "select admin_reintegrar($1, 100, 'caja', null)", [BETO]), /de qué caja/);
  // Parcial desde la cuenta del club, el resto en efectivo de la caja de Ana.
  await como(ana, "select admin_reintegrar($1, 15000, 'cuenta', null, 'transferencia')", [BETO]);
  await db.query(`insert into ventas (vendido_por, metodo, total) values ('${ANA}', 'efectivo', 9000)`);
  await como(ana, "select admin_reintegrar($1, 6000, 'caja', $2)", [BETO, ANA]);
  assert.equal(await caja(ANA), 3000);
  r = await como(ana, "select admin_reintegros()");
  assert.equal(r.pendientes.find((p) => p.persona === BETO), undefined); // saldo 0: ya no está pendiente
  assert.deepEqual(r.historial.filter((h) => h.persona === BETO).map((h) => [h.monto, h.medio, h.caja_de]),
    [[6000, "caja", ANA], [15000, "cuenta", ""]]);
  await assert.rejects(como(ana, "select admin_reintegrar($1, 1, 'cuenta')", [BETO]), /No hay nada para reintegrarle/);
});

test("anular: un gasto ya reintegrado pide anular primero el reintegro; anular un reintegro vuelve a deber", async () => {
  const red = (await uno("select id from gastos where concepto = 'Red nueva'")).id;
  await assert.rejects(como(ana, "select admin_anular_gasto($1)", [red]), /Beto ya se le reintegró este gasto/);
  const reint = (await uno("select id from reintegros where medio = 'caja'")).id;
  await como(caro, "select admin_anular_reintegro($1)", [reint]);
  assert.equal(await caja(ANA), 9000);                      // vuelve el efectivo a la caja
  assert.equal((await como(ana, "select admin_reintegros()")).pendientes.find((p) => p.persona === BETO).saldo, 6000);
  await assert.rejects(como(caro, "select admin_anular_reintegro($1)", [reint]), /ya estaba anulado/);
  // Ahora sí se puede anular un gasto chico de Beto (Tiza, 1000 ≤ 6000 pendientes).
  const tiza = (await uno("select id from gastos where concepto = 'Tiza'")).id;
  await como(ana, "select admin_anular_gasto($1)", [tiza]);
  assert.equal((await como(ana, "select admin_reintegros()")).pendientes.find((p) => p.persona === BETO).saldo, 5000);
});

test("categorías editables: alta, renombrar (los gastos la siguen), ordenar y desactivar", async () => {
  const clave = await como(ana, "select admin_guardar_categoria_gasto($1)", [{ nombre: "Limpieza y bazar" }]);
  assert.equal(clave, "limpieza-y-bazar");
  await assert.rejects(como(ana, "select admin_guardar_categoria_gasto($1)", [{ nombre: "limpieza y BAZAR" }]), /Ya hay una categoría/);
  await gasto(ana, { concepto: "Escoba", categoria: clave, medio: "cuenta", monto: 4000 });
  await como(ana, "select admin_guardar_categoria_gasto($1)", [{ clave, nombre: "Limpieza" }]);
  assert.equal((await gastosDelMes(ana)).find((g) => g.concepto === "Escoba").categoria_nombre, "Limpieza");
  await como(ana, "select admin_mover_categoria_gasto($1, -1)", [clave]);
  const orden = (await como(ana, "select admin_categorias_gasto()")).map((c) => c.clave);
  assert.deepEqual(orden.slice(-2), [clave, "otros"]);
  await como(ana, "select admin_guardar_categoria_gasto($1)", [{ clave, nombre: "Limpieza", activo: false }]);
  await assert.rejects(gasto(ana, { categoria: clave, medio: "cuenta" }), /Elegí una categoría/);
});

test("balance del mes: ingresos (turnos + buffet), gastos por categoría, resultado y acumulado, con est_resultado", async () => {
  const { d } = await mes();
  const b = await como(ana, "select est_balance($1)", [d]);
  const r = await como(ana, "select est_resultado($1, ($1::date + interval '1 month - 1 day')::date)", [d]);
  assert.equal(b.ingresos, r.ingresos);
  assert.equal(b.ingresos, 19000);                     // las dos ventas en efectivo
  assert.equal(b.gastos, r.gastos);
  // 30.000 luz + 1.500 pelotas + 800 lavandina + 20.000 red + 4.000 escoba (Hielo y Tiza anulados)
  assert.equal(b.gastos, 56300);
  assert.equal(b.resultado, 19000 - 56300);
  assert.deepEqual(b.gastos_por_categoria.map((c) => [c.nombre, c.monto]),
    [["Luz", 30000], ["Mantenimiento", 20000], ["Limpieza", 4000], ["Insumos", 2300]]);
  assert.equal(b.meses.length, 12);
  assert.equal(b.meses.at(-1).resultado, b.resultado);
  assert.equal(b.acumulado, b.resultado);              // no hay meses anteriores
  // Un gasto del mes pasado entra en el acumulado y en su mes, no en este.
  await db.query(`insert into gastos (fecha, concepto, categoria, monto, medio) values ((date_trunc('month', hoy_ar()) - interval '10 days')::date, 'Viejo', 'otros', 1000, 'cuenta')`);
  const b2 = await como(ana, "select est_balance($1)", [d]);
  assert.equal(b2.resultado, b.resultado);
  assert.equal(b2.acumulado, b.resultado - 1000);
  assert.equal(b2.meses.at(-2).gastos, 1000);
});

test("todo queda en Cambios, con nombres", async () => {
  const g = await uno("select referencia, detalle from cambios where tabla = 'gastos' and detalle ->> 'concepto' = 'Red nueva'");
  assert.match(g.referencia, /Red nueva · \$20000 · de su bolsillo: beto@club.com/);
  assert.equal(g.detalle.categoria, "Mantenimiento");
  const r = await uno("select quien, referencia from cambios where tabla = 'reintegros' and operacion = 'alta' order by id limit 1");
  assert.equal(r.quien, ANA);
  assert.match(r.referencia, /Reintegro a beto@club.com · \$15000 · de la cuenta del club/);
  const an = await uno("select quien, detalle from cambios where tabla = 'reintegros' and operacion = 'cambio'");
  assert.deepEqual(an.detalle.anulado_por, { antes: null, despues: CARO });
  const cat = await uno("select referencia, registro from cambios where tabla = 'categorias_gasto' and operacion = 'alta'");
  assert.deepEqual(cat, { referencia: "Categoría de gasto Limpieza y bazar", registro: "limpieza-y-bazar" });
  assert.ok(await uno("select 1 from cambios where tabla = 'gastos' and operacion = 'cambio' and detalle ? 'anulado_por'"));
});
