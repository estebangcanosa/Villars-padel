// Tests de corregir cobros: quién puede, hasta cuándo, qué se recalcula y qué ve cada uno.
// Se corre sobre las migraciones (como producción) y se controla que schema.sql quede igual.
// Uso: npm test (necesita un Postgres local; ver README → "Tests").
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_corregir_" + process.pid;
const MIGRACION = "20261229120000_corregir_cobros.sql";
const url = (nombre) => BASE.replace(/\/[^/]*$/, "/" + nombre);
const sql = (ruta) => readFileSync(new URL(ruta, import.meta.url), "utf8");
let db;

const ana = { email: "ana@club.com" };   // socia
const beto = { email: "beto@club.com" }; // empleado
const caro = { email: "caro@club.com" }; // empleada
let gaseosa;

before(async () => {
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`create database ${DB}`);
  await admin.query(`create database ${DB}_s`);
  await admin.end();
  db = new pg.Client({ connectionString: url(DB) });
  await db.connect();
  await db.query(sql("./supabase_stub.sql"));
  const anteriores = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => f.endsWith(".sql") && f < MIGRACION).sort();
  for (const f of anteriores) await db.query(sql(`../supabase/migrations/${f}`));
  await db.query(sql(`../supabase/migrations/${MIGRACION}`));
  await db.query(sql(`../supabase/migrations/${MIGRACION}`)); // idempotente
  // Las que vinieron después (cuenta por turno): las reglas de corregir tienen que seguir igual.
  const posteriores = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => f.endsWith(".sql") && f > MIGRACION).sort();
  for (const f of posteriores) await db.query(sql(`../supabase/migrations/${f}`));
  await db.query(`insert into admins (email, nombre, rol) values ('${ana.email}', 'Ana', 'socio'), ('${beto.email}', 'Beto', 'empleado'), ('${caro.email}', 'Caro', 'empleado')`);
  const bebidas = (await db.query("select id from rubros where nombre = 'Bebidas' and padre_id is null")).rows[0].id;
  gaseosa = await como(ana, "select admin_guardar_producto($1)", [{ nombre: "Gaseosa", rubro_id: bebidas, precio: 2000, costo: 1000, stock_inicial: 50 }]);
});

after(async () => {
  await db?.end();
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`drop database if exists ${DB}`);
  await admin.query(`drop database if exists ${DB}_s`);
  await admin.end();
});

async function como(quien, consulta, params = [], c = db) {
  const claims = quien ? { sub: randomUUID(), email: quien.email, role: "authenticated" } : { role: "anon" };
  await c.query("begin");
  try {
    await c.query(`set local role ${quien ? "authenticated" : "anon"}`);
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    const r = await c.query(consulta, params);
    await c.query("commit");
    return r.rows[0] ? Object.values(r.rows[0])[0] : null;
  } catch (e) {
    await c.query("rollback");
    throw e;
  }
}
const uno = async (consulta, params = []) => (await db.query(consulta, params)).rows[0];

let n = 0;
let cel = 1155770000;
async function reservaNueva() {
  const r = await uno("select inicio from turnos_del_dia(hoy_ar() + 2 + ($1::int % 5)) where estado = 'libre' order by inicio offset ($1::int / 5) limit 1", [n++]);
  const codigo = await como(null, "select crear_reserva($1, 'Cliente Prueba', $2)", [r.inicio, String(++cel)]);
  return uno("select * from reservas where codigo = $1", [codigo]);
}
// Turno confirmado con un cobro cargado por "quien". Devuelve la fila de pagos.
async function cobro(quien, metodo = "efectivo", monto = 10000) {
  const r = await reservaNueva();
  await como(quien, "select admin_confirmar($1, $2, $3, 'seña')", [r.id, monto, metodo]);
  return uno("select * from pagos where reserva_id = $1", [r.id]);
}
async function venta(quien, metodo = "efectivo", cantidad = 2) {
  const id = await como(quien, "select admin_vender($1, $2, '')", [JSON.stringify([{ producto_id: gaseosa, cantidad }]), metodo]);
  return uno("select * from ventas where id = $1", [id]);
}
const pago = (id) => uno("select * from pagos where id = $1", [id]);
const cobrado = async (reserva) => (await uno("select cobrado from reservas where id = $1", [reserva])).cobrado;
const corregir = (quien, tipo, id, monto, metodo, nota = null) =>
  como(quien, "select admin_corregir_cobro($1, $2, $3, $4, $5)", [tipo, id, monto, metodo, nota]);
const verificar = (tipo, id, llego, monto) => como(ana, "select admin_verificar_transferencia($1, $2, $3, $4)", [tipo, id, llego, monto]);
const caja = async (p) => Number((await uno("select coalesce(sum(monto), 0) s from v_caja where persona = $1", [p.email])).s);
// Lo que ve cada uno en la Agenda para ese pago.
async function enAgenda(quien, p) {
  const { f } = await uno("select (inicio at time zone 'America/Argentina/Buenos_Aires')::date::text f from reservas where id = $1", [p.reserva_id]);
  const dia = await como(quien, "select admin_dia($1)", [f]);
  return dia.turnos.find((t) => t.reserva?.id === p.reserva_id).reserva.pagos.find((x) => x.id === p.id);
}
// Mueve la fecha de carga a una hora argentina de hoy (0) o de ayer (-1).
const cargadoA = (tabla, id, dias, hora) =>
  db.query(`update ${tabla} set creado_at = instante_ar(hoy_ar() + $2::int, $3::time) where id = $1`, [id, dias, hora]);

test("el empleado corrige monto, medio y nota de lo que cargó él; queda en Cambios y no cambia fecha ni quién", async () => {
  const p = await cobro(beto, "efectivo", 10000);
  await corregir(beto, "turno", p.id, 12000, "efectivo", " pagó con billetes ");
  const q = await pago(p.id);
  assert.equal(q.monto, 12000);
  assert.equal(q.nota, "pagó con billetes");
  assert.equal(q.cobrado_por, beto.email);
  assert.deepEqual(q.creado_at, p.creado_at);
  assert.equal(await cobrado(p.reserva_id), 12000);
  const c = await uno("select * from cambios where tabla = 'pagos' and registro = $1 and operacion = 'cambio'", [p.id]);
  assert.equal(c.quien, beto.email);
  assert.deepEqual(c.detalle.monto, { antes: 10000, despues: 12000 });
  assert.deepEqual(c.detalle.nota, { antes: "seña", despues: "pagó con billetes" });
});

test("nadie más: otro empleado, un cliente o alguien sin login no corrigen", async () => {
  const p = await cobro(beto);
  await assert.rejects(corregir(caro, "turno", p.id, 5000, "efectivo"), /otra persona/);
  await assert.rejects(corregir({ email: "cliente@mail.com" }, "turno", p.id, 5000, "efectivo"), /permiso/);
  await assert.rejects(corregir(null, "turno", p.id, 5000, "efectivo"), /permission denied/);
  await assert.rejects(como(beto, "select motivo_no_corregir('cobro', $1, 'efectivo', 'no_aplica', now(), false)", [beto.email]), /permission denied/);
  assert.equal((await pago(p.id)).monto, 10000);
  assert.equal((await enAgenda(caro, p)).puede_corregir, false);
  assert.equal((await enAgenda(caro, p)).estado_cobro, null);
});

test("transferencia: se corrige mientras está pendiente (aunque sea de otro día) y no después de Llegó", async () => {
  const p = await cobro(beto, "transferencia");
  await cargadoA("pagos", p.id, -3, "15:00");
  let v = await enAgenda(beto, p);
  assert.equal(v.puede_corregir, true);
  assert.equal(v.estado_cobro, "esperando");
  await corregir(beto, "turno", p.id, 11000, "transferencia");
  assert.equal((await pago(p.id)).verificacion, "pendiente");
  await verificar("turno", p.id, true, 11000);
  await assert.rejects(corregir(beto, "turno", p.id, 9000, "transferencia"), /ya confirmó/);
  await assert.rejects(corregir(ana, "turno", p.id, 9000, "transferencia"), /ya confirmó/); // tampoco un socio
  v = await enAgenda(beto, p);
  assert.equal(v.puede_corregir, false);
  assert.equal(v.estado_cobro, "confirmada");
  assert.match(v.motivo_no_corregir, /ya confirmó/);
});

test("efectivo: 00:01 de hoy se corrige, 23:59 de ayer no (hora argentina); un socio sí", async () => {
  const p = await cobro(beto);
  await cargadoA("pagos", p.id, 0, "00:01");
  assert.equal((await enAgenda(beto, p)).estado_cobro, "hasta_medianoche");
  await corregir(beto, "turno", p.id, 10500, "efectivo");
  await cargadoA("pagos", p.id, 0, "23:59");
  await corregir(beto, "turno", p.id, 10600, "efectivo");

  await cargadoA("pagos", p.id, -1, "23:59"); // en UTC ya es hoy: igual queda bloqueado
  await assert.rejects(corregir(beto, "turno", p.id, 10700, "efectivo"), /sólo el día/);
  await assert.rejects(corregir(beto, "turno", p.id, 10600, "transferencia"), /sólo el día/); // cuenta el medio anterior
  const v = await enAgenda(beto, p);
  assert.equal(v.puede_corregir, false);
  assert.equal(v.estado_cobro, "cerrado");
  assert.equal((await enAgenda(ana, p)).puede_corregir, true);
  await corregir(ana, "turno", p.id, 10800, "efectivo");
  assert.equal((await pago(p.id)).monto, 10800);
});

test("cambio de medio: recalcula si falta confirmar y mueve la caja", async () => {
  const p = await cobro(beto, "efectivo", 10000);
  const antes = await caja(beto);
  await corregir(beto, "turno", p.id, 10000, "transferencia");
  assert.equal((await pago(p.id)).verificacion, "pendiente");
  assert.equal(await caja(beto), antes - 10000);
  await corregir(beto, "turno", p.id, 10000, "efectivo");
  assert.equal((await pago(p.id)).verificacion, "no_aplica");
  assert.equal(await caja(beto), antes);
  // Lo corrige un socio, pero lo cobró un empleado: hay que confirmarlo igual.
  await corregir(ana, "turno", p.id, 10000, "transferencia");
  assert.equal((await pago(p.id)).verificacion, "pendiente");
  // Lo que cobró un socio no se confirma.
  const s = await cobro(ana, "efectivo");
  await corregir(ana, "turno", s.id, 10000, "transferencia");
  assert.equal((await pago(s.id)).verificacion, "no_aplica");
  await assert.rejects(corregir(ana, "turno", s.id, 10000, "otro"), /efectivo o transferencia/);
  await assert.rejects(corregir(ana, "turno", s.id, 0, "efectivo"), /mayor a 0/);
});

test("efectivo ya rendido: el empleado no lo puede bajar, un socio sí", async () => {
  const p = await cobro(caro, "efectivo", 10000);
  await como(caro, "select rendir_efectivo(8000, 'cuenta')");
  await corregir(caro, "turno", p.id, 8000, "efectivo"); // justo lo rendido: alcanza
  await assert.rejects(corregir(caro, "turno", p.id, 7999, "efectivo"), /ya lo rendiste/);
  await assert.rejects(corregir(caro, "turno", p.id, 8000, "transferencia"), /ya lo rendiste/);
  assert.equal((await pago(p.id)).metodo, "efectivo"); // no quedó nada a medias
  assert.equal(await cobrado(p.reserva_id), 8000);
  await corregir(caro, "turno", p.id, 8000, "efectivo", "sólo la nota"); // no toca la plata
  const l = await uno("select id from liquidaciones where persona = $1", [caro.email]);
  await como(ana, "select admin_confirmar_rendicion($1)", [l.id]);
  await assert.rejects(corregir(caro, "turno", p.id, 5000, "efectivo"), /ya lo rendiste/); // quedaría en negativo
  await corregir(ana, "turno", p.id, 5000, "efectivo");
  assert.equal(await caja(caro), -3000);
});

test("ventas: se corrige el medio y la nota, nunca el total", async () => {
  const v = await venta(beto, "efectivo");
  await assert.rejects(corregir(beto, "venta", v.id, 3000, "efectivo"), /sale de los productos/);
  await corregir(beto, "venta", v.id, null, "transferencia", "mesa 2");
  const w = await uno("select * from ventas where id = $1", [v.id]);
  assert.deepEqual([w.total, w.metodo, w.nota, w.verificacion], [4000, "transferencia", "mesa 2", "pendiente"]);
  const hoy = (await uno("select hoy_ar()::text h")).h;
  const ver = async (quien) => (await como(quien, "select admin_ventas_dia($1)", [hoy])).find((x) => x.id === v.id);
  assert.equal((await ver(beto)).estado_cobro, "esperando");
  assert.equal((await ver(beto)).items[0].nombre, "Gaseosa");
  assert.equal((await ver(caro)).puede_corregir, false);
  assert.equal((await ver(ana)).puede_corregir, true);
  assert.equal((await ver(ana)).por_confirmar, true);
  await como(ana, "select admin_anular_venta($1)", [v.id]);
  await assert.rejects(corregir(ana, "venta", v.id, null, "efectivo"), /anulado/);
});

test("no se corrigen anulados, devoluciones, seña del fijo ni cuenta de socio", async () => {
  const p = await cobro(ana, "transferencia", 10000);
  await como(ana, "select admin_registrar_devolucion($1, 4000, 'transferencia', '')", [p.reserva_id]);
  const dev = await uno("select * from pagos where reserva_id = $1 and monto < 0", [p.reserva_id]);
  await assert.rejects(corregir(ana, "turno", dev.id, 3000, "transferencia"), /devoluciones/);
  assert.equal((await enAgenda(ana, dev)).puede_corregir, false);
  // Lo cobrado no puede quedar negativo (ya se devolvieron 4000).
  await corregir(ana, "turno", p.id, 4000, "transferencia");
  await assert.rejects(corregir(ana, "turno", p.id, 3999, "transferencia"), /devolvió más/);
  assert.equal(await cobrado(p.reserva_id), 0);

  const { id: conSena } = await uno("insert into pagos (reserva_id, monto, metodo, cobrado_por) values ($1, 100, 'sena_fijo', $2) returning id", [p.reserva_id, ana.email]);
  await assert.rejects(corregir(ana, "turno", conSena, 200, "efectivo"), /seña del turno fijo/);
  const { id: aCuenta } = await uno("insert into ventas (vendido_por, metodo, total, consumo_socio) values ($1, 'cuenta_socio', 100, true) returning id", [ana.email]);
  await assert.rejects(corregir(ana, "venta", aCuenta, null, "transferencia"), /cuenta de un socio/);
  const { id: consumo } = await uno("insert into ventas (vendido_por, metodo, total, consumo_socio) values ($1, 'transferencia', 100, true) returning id", [ana.email]);
  await assert.rejects(corregir(ana, "venta", consumo, null, "efectivo"), /Los consumos de socio/);

  await como(ana, "select admin_anular_pago($1)", [p.id]);
  await assert.rejects(corregir(ana, "turno", p.id, 5000, "transferencia"), /anulado/);
  await assert.rejects(corregir(ana, "turno", randomUUID(), 5000, "transferencia"), /No encontramos/);
  await assert.rejects(como(beto, "select admin_anular_pago($1)", [conSena]), /sólo un socio/); // anular sigue siendo de socios
});

test("seña de un fijo: el empleado ve y corrige la que cargó; no baja de lo usado o devuelto", async () => {
  await como(ana, `select admin_guardar_fijo('{"nombre":"Lucía","celular":"1133221100","sena":10000,"horarios":[{"dia":3,"hora":"10:30"}]}')`);
  const fijo = (await uno("select id from turnos_fijos where nombre = 'Lucía'")).id;
  await como(beto, "select admin_sena_fijo($1, 'cobro', 10000, 'transferencia', '')", [fijo]);
  const s = await uno("select * from senas_fijos where turno_fijo_id = $1", [fijo]);
  const enTarjeta = async (quien) => {
    const { f } = await uno("select (inicio at time zone 'America/Argentina/Buenos_Aires')::date::text f from reservas where turno_fijo_id = $1 order by inicio limit 1", [fijo]);
    return (await como(quien, "select admin_dia($1)", [f])).turnos.find((t) => t.reserva?.turno_fijo_id === fijo).reserva.senas;
  };
  assert.equal((await enTarjeta(beto))[0].estado_cobro, "esperando");
  assert.deepEqual(await enTarjeta(caro), []); // sólo ve las que cargó
  assert.equal((await enTarjeta(ana)).length, 1);

  await corregir(beto, "sena_fijo", s.id, 9000, "transferencia");
  assert.equal((await uno("select sena_fijo_saldo($1) s", [fijo])).s, 9000);
  await como(ana, "select admin_sena_fijo($1, 'devolucion', 5000, 'transferencia', '')", [fijo]);
  await assert.rejects(corregir(beto, "sena_fijo", s.id, 4999, "transferencia"), /usó o se devolvió/);
  await corregir(beto, "sena_fijo", s.id, 5000, "transferencia");
  const mov = (await como(ana, "select admin_fijos()")).find((f) => f.id === fijo).sena_movimientos;
  assert.equal(mov.find((m) => m.tipo === "cobro").puede_corregir, true);
  const dev = mov.find((m) => m.tipo === "devolucion");
  assert.equal(dev.puede_corregir, false);
  await assert.rejects(corregir(ana, "sena_fijo", dev.id, 100, "efectivo"), /devoluciones/);
});

test("el socio ve cómo estaba antes y no confirma un monto que cambió", async () => {
  const p = await cobro(beto, "transferencia", 10000);
  const linea = async () => (await como(ana, "select admin_transferencias_por_confirmar()")).find((t) => t.id === p.id);
  assert.equal((await linea()).corregido, false);
  await corregir(beto, "turno", p.id, 10000, "transferencia", "sólo nota");
  assert.equal((await linea()).corregido, false); // la nota no cuenta
  await corregir(beto, "turno", p.id, 13000, "transferencia");
  const l = await linea();
  assert.deepEqual([l.corregido, l.monto_antes, l.metodo_antes, l.monto], [true, 10000, "transferencia", 13000]);

  await assert.rejects(verificar("turno", p.id, true, 10000), /Corrigieron el monto/);
  await assert.rejects(verificar("turno", p.id, false, 10000), /Corrigieron el monto/);
  await assert.rejects(como(ana, "select admin_verificar_transferencia('turno', $1, true)", [p.id]), /Actualizá la página/);
  assert.equal((await pago(p.id)).verificacion, "pendiente");
  await verificar("turno", p.id, true, 13000);
  assert.equal((await pago(p.id)).verificacion, "confirmada");

  // Una venta que era en efectivo: mismo monto, otro medio.
  const v = await venta(beto, "efectivo");
  await corregir(beto, "venta", v.id, null, "transferencia");
  const lv = (await como(ana, "select admin_transferencias_por_confirmar()")).find((t) => t.id === v.id);
  assert.deepEqual([lv.corregido, lv.monto_antes, lv.metodo_antes], [true, 4000, "efectivo"]);
});

test("si un socio está confirmando, la corrección espera y se rechaza", async () => {
  const p = await cobro(beto, "transferencia", 10000);
  const otra = new pg.Client({ connectionString: url(DB) });
  await otra.connect();
  try {
    await otra.query("begin");
    await otra.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ email: ana.email, role: "authenticated" })]);
    await otra.query("select admin_verificar_transferencia('turno', $1, true, 10000)", [p.id]); // sin commit
    let termino = false;
    const c = corregir(beto, "turno", p.id, 5000, "transferencia").then(() => null, (e) => e).finally(() => { termino = true; });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(termino, false);
    await otra.query("commit");
    assert.match((await c).message, /ya confirmó/);
    assert.equal((await pago(p.id)).monto, 10000);
  } finally { await otra.end(); }
});

test("schema.sql deja las mismas funciones y permisos que las migraciones", async () => {
  const s = new pg.Client({ connectionString: url(DB + "_s") });
  await s.connect();
  try {
    await s.query(sql("./supabase_stub.sql"));
    await s.query(sql("../supabase/schema.sql"));
    const nombres = ["motivo_no_corregir", "estado_correccion", "reserva_en", "admin_fijos", "admin_ventas_dia",
      "admin_transferencias_por_confirmar", "admin_verificar_transferencia", "admin_corregir_cobro"];
    const q = `select oid::regprocedure::text f, pg_get_functiondef(oid) def, has_function_privilege('anon', oid, 'execute') an,
                      has_function_privilege('authenticated', oid, 'execute') au from pg_proc where proname = any($1) order by 1`;
    const a = (await db.query(q, [nombres])).rows;
    assert.equal(a.length, nombres.length);
    assert.deepEqual((await s.query(q, [nombres])).rows, a);
  } finally { await s.end(); }
});
