// Tests de las cuentas de los socios: lo que cargaron "a su cuenta" en el buffet (consumos al costo), pagos por
// transferencia o compensando con lo que el club les debe reintegrar, anulaciones, permisos y Cambios.
// Uso: npm test (necesita un Postgres local; ver README → "Tests").
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_cuentas_" + process.pid;
const MIGRACION = "20261217220000_cuentas_socios.sql";
const sql = (archivo) => readFileSync(new URL(archivo, import.meta.url), "utf8");
let db;
const ANA = "ana@club.com", CARO = "caro@club.com", BETO = "beto@club.com";
const ana = { email: ANA }, caro = { email: CARO }, beto = { email: BETO };
const CODIGO = "SOCIOSCOSTO";
let agua, ventaCuenta;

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
  await db.query(`insert into admins (email, nombre, rol) values ('${ANA}', 'Ana', 'socio'), ('${CARO}', 'Caro', 'socio'), ('${BETO}', 'Beto', 'empleado')`);
  const bebidas = (await db.query("select id from rubros where nombre = 'Bebidas'")).rows[0].id;
  agua = (await db.query("insert into productos (nombre, rubro_id, precio, costo, stock, controla_stock) values ('Agua', $1, 2000, 1200, 50, true) returning id",
    [bebidas])).rows[0].id;
  await db.query(sql(`../supabase/migrations/${MIGRACION}`));
  await db.query(sql(`../supabase/migrations/${MIGRACION}`)); // idempotente
  await db.query(sql("../supabase/schema.sql"));               // y el schema completo encima, también
  await como(ana, "select admin_guardar_cupon($1)", [{ nombre: "Socios al costo", tipo: "al_costo", codigo: CODIGO, rubros: [], periodo: "mes" }]);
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
const vender = (quien, cantidad, metodo) =>
  como(quien, "select admin_vender($1, $2, '', $3, null)", [JSON.stringify([{ producto_id: agua, cantidad }]), metodo, CODIGO]);
const cuenta = async (email) => (await como(ana, "select admin_cuentas_socios()")).cuentas.find((c) => c.socio === email);
const pagar = (quien, socio, monto, medio, nota = "") =>
  como(quien, "select admin_pagar_cuenta_socio($1, $2, $3, $4)", [socio, monto, medio, nota]);
const reintegros = () => como(ana, "select admin_reintegros()");

test("lo cargado a la cuenta: sólo los consumos con 'a mi cuenta', y sólo lo ven los socios", async () => {
  ventaCuenta = await vender(ana, 2, "cuenta_socio"); // 2 × $1.200
  await vender(ana, 1, "transferencia");              // ya pagado: no va a la cuenta
  const c = await cuenta(ANA);
  assert.deepEqual({ cargado: c.cargado, pagado: c.pagado, saldo: c.saldo, a_reintegrar: c.a_reintegrar }, { cargado: 2400, pagado: 0, saldo: 2400, a_reintegrar: 0 });
  assert.deepEqual(c.movimientos.map((m) => [m.tipo, m.monto]), [["cargo", 2400]]);
  assert.equal(await cuenta(CARO), undefined); // sin movimientos, no aparece
  assert.equal(await como(ana, "select mi_cuenta_socio()"), 2400);
  assert.equal(await como(caro, "select mi_cuenta_socio()"), 0);
  await assert.rejects(como(beto, "select admin_cuentas_socios()"), /sólo un socio/);
  await assert.rejects(como(beto, "select mi_cuenta_socio()"), /sólo un socio/);
});

test("pago por transferencia: lo registra cualquier socio, nunca más que la deuda, nunca en efectivo", async () => {
  await assert.rejects(pagar(beto, ANA, 1000, "transferencia"), /sólo un socio/);
  await assert.rejects(pagar(caro, ANA, 1000, "efectivo"), /en efectivo, no/);
  await assert.rejects(pagar(caro, ANA, 5000, "transferencia"), /Debe \$2400/);
  await assert.rejects(pagar(caro, ANA, 0, "transferencia"), /mayor a 0/);
  await assert.rejects(pagar(caro, BETO, 100, "transferencia"), /Elegí el socio/);
  await assert.rejects(pagar(caro, CARO, 100, "transferencia"), /no debe nada/);
  await pagar(caro, ANA, 1000, "transferencia", "Mercado Pago");
  const c = await cuenta(ANA);
  assert.deepEqual({ pagado: c.pagado, saldo: c.saldo }, { pagado: 1000, saldo: 1400 });
  const p = (await como(ana, "select admin_cuentas_socios()")).pagos[0];
  assert.deepEqual({ socio: p.socio, monto: p.monto, medio: p.medio, nota: p.nota, creado_por: p.creado_por }, { socio: ANA, monto: 1000, medio: "transferencia", nota: "Mercado Pago", creado_por: CARO });
});

test("compensación: se descuenta de lo que el club le debe reintegrar, y no más que eso", async () => {
  await como(ana, "select admin_guardar_gasto($1)", [{ concepto: "Pelotas", categoria: "insumos", monto: 1000, medio: "bolsillo", pagado_por: ANA }]);
  assert.equal((await cuenta(ANA)).a_reintegrar, 1000);
  await assert.rejects(pagar(caro, ANA, 1400, "compensacion"), /El club le debe \$1000/);
  await pagar(caro, ANA, 1000, "compensacion");
  const c = await cuenta(ANA);
  assert.deepEqual({ saldo: c.saldo, a_reintegrar: c.a_reintegrar }, { saldo: 400, a_reintegrar: 0 });
  // En "A reintegrar" ya no figura, y la compensación aparece en el historial.
  const r = await reintegros();
  assert.equal(r.pendientes.find((x) => x.persona === ANA), undefined);
  assert.deepEqual(r.historial.map((h) => [h.persona, h.medio, h.monto]), [[ANA, "compensacion", 1000]]);
  await assert.rejects(como(caro, "select admin_reintegrar($1, 100, 'cuenta')", [ANA]), /nada para reintegrarle/);
  // El gasto ya quedó saldado: no se puede anular sin anular antes la compensación.
  const gasto = (await db.query("select id from gastos where concepto = 'Pelotas'")).rows[0].id;
  await assert.rejects(como(caro, "select admin_anular_gasto($1)", [gasto]), /ya se le reintegró/);
});

test("anular un pago lo vuelve a dejar como deuda (y la compensación, como reintegro pendiente)", async () => {
  const comp = (await db.query("select id from pagos_cuenta_socio where medio = 'compensacion'")).rows[0].id;
  await assert.rejects(como(beto, "select admin_anular_pago_cuenta_socio($1)", [comp]), /sólo un socio/);
  await como(caro, "select admin_anular_pago_cuenta_socio($1)", [comp]);
  await assert.rejects(como(caro, "select admin_anular_pago_cuenta_socio($1)", [comp]), /ya estaba anulado/);
  const c = await cuenta(ANA);
  assert.deepEqual({ saldo: c.saldo, a_reintegrar: c.a_reintegrar }, { saldo: 1400, a_reintegrar: 1000 });
  assert.equal((await reintegros()).pendientes.find((x) => x.persona === ANA).saldo, 1000);
});

test("anular una venta cargada a la cuenta la saca de lo cargado (puede quedar saldo a favor)", async () => {
  await como(caro, "select admin_anular_venta($1)", [ventaCuenta]);
  const c = await cuenta(ANA);
  assert.deepEqual({ cargado: c.cargado, pagado: c.pagado, saldo: c.saldo }, { cargado: 0, pagado: 1000, saldo: -1000 });
  await assert.rejects(pagar(caro, ANA, 100, "transferencia"), /no debe nada/);
});

test("todo queda en Cambios, con el socio, el monto y el medio", async () => {
  const filas = (await db.query("select operacion, quien, referencia from cambios where tabla = 'pagos_cuenta_socio' order by id")).rows;
  assert.deepEqual(filas.map((f) => [f.operacion, f.quien]), [["alta", CARO], ["alta", CARO], ["cambio", CARO]]);
  assert.equal(filas[0].referencia, `Pago de la cuenta de ${ANA} · $1000 · transferencia`);
  assert.equal(filas[1].referencia, `Pago de la cuenta de ${ANA} · $1000 · compensado con lo que el club le debe`);
});
