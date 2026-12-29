// Tests de transferencias por confirmar: lo que cobra un empleado por transferencia queda pendiente
// hasta que un socio confirma que llegó (o lo rechaza y se anula). Corregirlas: ver corregir.test.mjs.
// Uso: npm test (necesita un Postgres local; ver README → "Tests").
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_transferencias_" + process.pid;
let db;

const socio = { email: "ana@club.com" };
const empleado = { email: "beto@club.com" };
let gaseosa;

before(async () => {
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`create database ${DB}`);
  await admin.end();
  db = new pg.Client({ connectionString: BASE.replace(/\/[^/]*$/, "/" + DB) });
  await db.connect();
  await db.query(readFileSync(new URL("./supabase_stub.sql", import.meta.url), "utf8"));
  await db.query(readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8"));
  await db.query(`insert into admins (email, nombre, rol) values ('${socio.email}', 'Ana', 'socio'), ('${empleado.email}', 'Beto', 'empleado')`);
  gaseosa = await como(socio, "select admin_guardar_producto($1)", [{ nombre: "Gaseosa", rubro_id: await rubro("Bebidas"), precio: 2000, stock_inicial: 50 }]);
});

after(async () => {
  await db?.end();
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`drop database if exists ${DB}`);
  await admin.end();
});

// Id de un rubro de arranque por su nombre.
const rubro = async (nombre) => (await db.query("select id from rubros where nombre = $1 and padre_id is null", [nombre])).rows[0].id;

async function como(quien, sql, params = []) {
  const claims = quien ? { sub: randomUUID(), email: quien.email, role: "authenticated" } : { role: "anon" };
  await db.query("begin");
  try {
    await db.query(`set local role ${quien ? "authenticated" : "anon"}`);
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    const r = await db.query(sql, params);
    await db.query("commit");
    return r.rows[0] ? Object.values(r.rows[0])[0] : null;
  } catch (e) {
    await db.query("rollback");
    throw e;
  }
}

let n = 0;
let cel = 1155660000;
// Reserva pendiente nueva en un turno libre de dentro de 2 a 5 días.
async function reservaNueva() {
  const r = await db.query(
    "select inicio from turnos_del_dia(hoy_ar() + 2 + ($1::int % 4)) where estado = 'libre' order by inicio offset ($1::int / 4) limit 1", [n++]);
  const codigo = await como(null, "select crear_reserva($1, 'Cliente Prueba', $2)", [r.rows[0].inicio, String(++cel)]);
  return (await db.query("select * from reservas where codigo = $1", [codigo])).rows[0];
}
const reserva = async (id) => (await db.query("select * from reservas where id = $1", [id])).rows[0];
const pagosDe = async (id) => (await db.query("select * from pagos where reserva_id = $1 order by creado_at", [id])).rows;
const pendientes = () => como(socio, "select admin_transferencias_por_confirmar()");

test("el empleado cobra por transferencia: cuenta igual y queda pendiente para los socios", async () => {
  const r = await reservaNueva();
  await como(empleado, "select admin_confirmar($1, 10000, 'transferencia', '')", [r.id]);
  const rr = await reserva(r.id);
  assert.equal(rr.estado, "confirmada");
  assert.equal(rr.cobrado, 10000); // para el empleado y la agenda, ya está cobrado
  const [p] = await pagosDe(r.id);
  assert.equal(p.verificacion, "pendiente");

  const lista = await pendientes();
  const item = lista.find((x) => x.id === p.id);
  assert.equal(item.tipo, "turno");
  assert.equal(item.monto, 10000);
  assert.equal(item.registro_nombre, "Beto");
  assert.match(item.detalle, /Cliente Prueba · turno del/);

  // El socio lo ve marcado en la agenda para confirmarlo; al empleado no le toca.
  const fecha = (await db.query("select (inicio at time zone 'America/Argentina/Buenos_Aires')::date::text f from reservas where id = $1", [r.id])).rows[0].f;
  const ver = async (quien) => {
    const dia = await como(quien, "select admin_dia($1)", [fecha]);
    return dia.turnos.find((t) => t.reserva?.id === r.id).reserva.pagos[0].por_confirmar;
  };
  assert.equal(await ver(socio), true);
  assert.equal(await ver(empleado), false);
  // Y le suma al número de "Caja y notificaciones" sólo al socio.
  assert.ok((await como(socio, "select mi_caja_detalle()")).transferencias_por_confirmar >= 1);
  assert.equal((await como(empleado, "select mi_caja_detalle()")).transferencias_por_confirmar, 0);
});

test("no hace falta confirmar: efectivo, lo que carga un socio y las devoluciones", async () => {
  const a = await reservaNueva();
  await como(empleado, "select admin_confirmar($1, 10000, 'efectivo', '')", [a.id]);
  const b = await reservaNueva();
  await como(socio, "select admin_confirmar($1, 10000, 'transferencia', '')", [b.id]);
  assert.equal((await pagosDe(a.id))[0].verificacion, "no_aplica");
  assert.equal((await pagosDe(b.id))[0].verificacion, "no_aplica");
  await como(socio, "select admin_registrar_devolucion($1, 5000, 'transferencia', '')", [b.id]);
  assert.equal((await pagosDe(b.id))[1].verificacion, "no_aplica");
});

test("el socio confirma que llegó: sale de la lista y no cambia el cobro", async () => {
  const r = await reservaNueva();
  await como(empleado, "select admin_confirmar($1, 0, 'transferencia', '')", [r.id]);
  await como(empleado, "select admin_registrar_pago($1, 30000, 'transferencia', 'pagó todo')", [r.id]);
  const [p] = await pagosDe(r.id);
  await como(socio, "select admin_verificar_transferencia('turno', $1, true, 30000)", [p.id]);
  const [p2] = await pagosDe(r.id);
  assert.equal(p2.verificacion, "confirmada");
  assert.equal(p2.verificada_por, socio.email);
  assert.equal((await reserva(r.id)).cobrado, 30000);
  assert.ok(!(await pendientes()).some((x) => x.id === p.id));
  await assert.rejects(como(socio, "select admin_verificar_transferencia('turno', $1, false, 30000)", [p.id]), /ya no está pendiente/);
});

test("no llegó: el cobro se anula y el turno vuelve a deber esa plata", async () => {
  const r = await reservaNueva();
  await como(empleado, "select admin_confirmar($1, 10000, 'transferencia', '')", [r.id]);
  const [p] = await pagosDe(r.id);
  await como(socio, "select admin_verificar_transferencia('turno', $1, false, 10000)", [p.id]);
  const [p2] = await pagosDe(r.id);
  assert.equal(p2.verificacion, "rechazada");
  assert.ok(p2.anulado_at);
  const rr = await reserva(r.id);
  assert.equal(rr.cobrado, 0);
  assert.equal(rr.estado, "confirmada"); // el turno sigue en pie; se le cobra en la cancha
});

test("ventas por transferencia del empleado: se confirman o se anulan devolviendo el stock", async () => {
  const stock = async () => (await db.query("select stock from productos where id = $1", [gaseosa])).rows[0].stock;
  const inicial = await stock();
  const v1 = await como(empleado, "select admin_vender($1, 'transferencia', '')", [JSON.stringify([{ producto_id: gaseosa, cantidad: 2 }])]);
  const v2 = await como(empleado, "select admin_vender($1, 'transferencia', '')", [JSON.stringify([{ producto_id: gaseosa, cantidad: 1 }])]);
  const lista = await pendientes();
  const item = lista.find((x) => x.id === v1);
  assert.equal(item.tipo, "venta");
  assert.equal(item.monto, 4000);
  assert.equal(item.detalle, "Venta: 2 × Gaseosa");
  assert.equal(await stock(), inicial - 3);

  await como(socio, "select admin_verificar_transferencia('venta', $1, true, 4000)", [v1]);
  await como(socio, "select admin_verificar_transferencia('venta', $1, false, 2000)", [v2]);
  const ventas = (await db.query("select id, verificacion, anulada_at from ventas where id = any($1)", [[v1, v2]])).rows;
  assert.equal(ventas.find((v) => v.id === v1).verificacion, "confirmada");
  const anulada = ventas.find((v) => v.id === v2);
  assert.equal(anulada.verificacion, "rechazada");
  assert.ok(anulada.anulada_at);
  assert.equal(await stock(), inicial - 2);

  // Las ventas en efectivo del empleado no se confirman.
  const v3 = await como(empleado, "select admin_vender($1, 'efectivo', '')", [JSON.stringify([{ producto_id: gaseosa, cantidad: 1 }])]);
  assert.equal((await db.query("select verificacion from ventas where id = $1", [v3])).rows[0].verificacion, "no_aplica");
});

test("seña de un turno fijo por transferencia del empleado: si no llegó, deja de contar", async () => {
  const r = await como(socio, `select admin_guardar_fijo('{"nombre":"Lucía","celular":"1133221100","sena":10000,
    "horarios":[{"dia":3,"hora":"10:30"}]}')`);
  const fijo = r.id ?? (await db.query("select id from turnos_fijos where nombre = 'Lucía'")).rows[0].id;
  await como(empleado, "select admin_sena_fijo($1, 'cobro', 10000, 'transferencia', '')", [fijo]);
  const [s] = (await db.query("select * from senas_fijos where turno_fijo_id = $1", [fijo])).rows;
  assert.equal(s.verificacion, "pendiente");
  assert.equal((await pendientes()).find((x) => x.id === s.id).detalle, "Seña en garantía del fijo de Lucía");
  assert.equal((await db.query("select sena_fijo_saldo($1) s", [fijo])).rows[0].s, 10000);
  await como(socio, "select admin_verificar_transferencia('sena_fijo', $1, false, 10000)", [s.id]);
  assert.equal((await db.query("select sena_fijo_saldo($1) s", [fijo])).rows[0].s, 0);
});

test("sólo los socios ven la lista y confirman", async () => {
  const r = await reservaNueva();
  await como(empleado, "select admin_confirmar($1, 10000, 'transferencia', '')", [r.id]);
  const [p] = await pagosDe(r.id);
  await assert.rejects(como(empleado, "select admin_transferencias_por_confirmar()"), /sólo un socio/);
  await assert.rejects(como(empleado, "select admin_verificar_transferencia('turno', $1, true, 10000)", [p.id]), /sólo un socio/);
  await assert.rejects(como(null, "select admin_transferencias_por_confirmar()"));
  await assert.rejects(como(empleado, "select * from v_transferencias_pendientes"));
  assert.equal((await pagosDe(r.id))[0].verificacion, "pendiente");
});
