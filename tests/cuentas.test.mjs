// Tests de la cuenta por turno: consumos sin cobrar, cobro total o por partes, cierre de la cancha y permisos.
// Se corre sobre las migraciones (como producción) y se controla que schema.sql quede igual.
// Uso: npm test (necesita un Postgres local; ver README → "Tests").
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { agruparConsumos, repartir } from "../lib/cuenta.ts";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_cuentas_" + process.pid;
const MIGRACION = "20261229180000_cuentas_turno.sql";
const url = (nombre) => BASE.replace(/\/[^/]*$/, "/" + nombre);
const sql = (ruta) => readFileSync(new URL(ruta, import.meta.url), "utf8");
let db;

const ana = { email: "ana@club.com" };   // socia
const beto = { email: "beto@club.com" }; // empleado
const caro = { email: "caro@club.com" }; // empleada
let agua, papas;

before(async () => {
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`create database ${DB}`);
  await admin.query(`create database ${DB}_s`);
  await admin.end();
  db = new pg.Client({ connectionString: url(DB) });
  await db.connect();
  await db.query(sql("./supabase_stub.sql"));
  const migraciones = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => f.endsWith(".sql")).sort();
  for (const f of migraciones) {
    await db.query(sql(`../supabase/migrations/${f}`));
    if (f === MIGRACION) await db.query(sql(`../supabase/migrations/${f}`)); // idempotente (en su lugar: las siguientes la pueden cambiar)
  }
  await db.query(`insert into admins (email, nombre, rol) values ('${ana.email}', 'Ana', 'socio'), ('${beto.email}', 'Beto', 'empleado'), ('${caro.email}', 'Caro', 'empleado')`);
  const bebidas = (await db.query("select id from rubros where nombre = 'Bebidas' and padre_id is null")).rows[0].id;
  agua = await como(ana, "select admin_guardar_producto($1)", [{ nombre: "Agua", rubro_id: bebidas, precio: 2000, costo: 800, stock_inicial: 500 }]);
  papas = await como(ana, "select admin_guardar_producto($1)", [{ nombre: "Papas", rubro_id: bebidas, precio: 3000, costo: 1000, stock_inicial: 500 }]);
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
let cel = 1155660000;
// Turno confirmado, sin cobrar. empezado: lo mueve al pasado, después de instalar la versión.
async function turno({ empezado = true, precio = 20000 } = {}) {
  const r = await uno("select t.inicio from generate_series(2, 6) d, turnos_del_dia(hoy_ar() + d) t where t.estado = 'libre' order by t.inicio limit 1");
  n++;
  const codigo = await como(null, "select crear_reserva($1, 'Cliente Prueba', $2)", [r.inicio, String(++cel)]);
  const { id } = await uno("select id from reservas where codigo = $1", [codigo]);
  await como(ana, "select admin_confirmar($1, 0, 'efectivo', '')", [id]);
  await db.query("update reservas set precio = $2 where id = $1", [id, precio]);
  // Ya terminó: cada turno de prueba en un horario viejo distinto (y la versión instalada antes que todos).
  if (empezado) {
    await db.query("update reservas set inicio = now() - make_interval(days => 2, hours => 2 * $2::int), fin = now() - make_interval(days => 2, hours => 2 * $2::int) + interval '90 minutes' where id = $1", [id, n]);
    await db.query("update configuracion set cuentas_desde = now() - interval '100 days'");
  }
  return id;
}
const cargar = (quien, id, items) => como(quien, "select admin_cargar_consumos($1, $2)", [id, JSON.stringify(items.map(([producto_id, cantidad, precio_unit]) => ({ producto_id, cantidad, precio_unit })))]);
const cuenta = (id, quien = ana) => como(quien, "select admin_cuenta($1)", [id]);
const cobrar = (quien, id, metodo, turnoMonto, items, saldo, c = db) =>
  como(quien, "select admin_cobrar_cuenta($1, $2, $3, $4, $5)", [id, metodo, turnoMonto, JSON.stringify(items), saldo], c);
async function cobrarTodo(quien, id, metodo) {
  const c = await cuenta(id);
  return cobrar(quien, id, metodo, c.saldo_turno, c.items.map((i) => ({ id: i.id, cantidad: i.cantidad })), c.saldo);
}
const cerrar = (quien, id, conDeuda = false, nota = "") => como(quien, "select admin_cerrar_cuenta($1, $2, $3)", [id, conDeuda, nota]);
const verificar = (tipo, id, llego, monto) => como(ana, "select admin_verificar_transferencia($1, $2, $3, $4)", [tipo, id, llego, monto]);
const porConfirmar = async (grupo) => (await como(ana, "select admin_transferencias_por_confirmar()")).filter((t) => t.id === grupo);
const stock = async (p) => (await uno("select stock from productos where id = $1", [p])).stock;
const caja = async (p) => Number((await uno("select coalesce(sum(monto), 0) s from v_caja where persona = $1", [p.email])).s);
const ingresos = async () => Number((await uno("select coalesce(sum(monto), 0) s from v_movimientos")).s);
// El stock siempre es la suma de sus movimientos.
async function cuadraStock() {
  const { rows } = await db.query("select p.nombre, p.stock, coalesce(sum(m.cantidad), 0)::int suma from productos p left join movimientos_stock m on m.producto_id = p.id group by p.id");
  for (const r of rows) assert.equal(r.stock, r.suma, r.nombre);
}

test("el stock baja al cargar, vuelve al quitar y no cambia al cobrar; sin cobrar no es ingreso ni caja", async () => {
  const id = await turno();
  const [s0, i0, c0] = [await stock(agua), await ingresos(), await caja(beto)];
  await cargar(beto, id, [[agua, 4], [papas, 1]]);
  assert.equal(await stock(agua), s0 - 4);
  assert.equal(await ingresos(), i0);
  assert.equal(await caja(beto), c0);
  let c = await cuenta(id);
  assert.equal(c.saldo, 20000 + 8000 + 3000);
  // Otro del equipo quita 1 de las 4.
  await como(caro, "select admin_quitar_consumo($1, 1)", [c.items.find((i) => i.nombre === "Agua").id]);
  assert.equal(await stock(agua), s0 - 3);
  await cobrarTodo(beto, id, "efectivo");
  assert.equal(await stock(agua), s0 - 3);
  assert.equal(await caja(beto), c0 + 20000 + 6000 + 3000);
  assert.equal(await ingresos(), i0 + 29000);
  c = await cuenta(id);
  assert.deepEqual([c.saldo, c.items.length, c.efectivo, c.transferencia, c.total_consumos], [0, 0, 29000, 0, 9000]);
  await cuadraStock();
  // Los movimientos quedaron vinculados a la venta.
  const m = await uno("select coalesce(sum(m.cantidad), 0)::int c from movimientos_stock m join ventas v on v.id = m.venta_id join cuentas c on c.id = v.cuenta_id where c.reserva_id = $1", [id]);
  assert.equal(m.c, -4);
});

test("cargar tiene los mismos controles que vender y se guarda precio y costo del momento", async () => {
  const id = await turno({ precio: 0 });
  await assert.rejects(cargar(beto, id, []), /al menos un producto/);
  await assert.rejects(cargar(beto, id, [[agua, 0]]), /Cantidad inválida/);
  await assert.rejects(cargar(beto, id, [[agua, 100000]]), /No alcanza el stock/);
  await assert.rejects(cargar(beto, id, [[agua, 1, 1500]]), /Sólo un socio puede cambiar el precio/);
  await cargar(ana, id, [[agua, 1, 1500]]);
  await db.query("update productos set precio = 9999, costo = 9999 where id = $1", [agua]);
  await cobrarTodo(beto, id, "efectivo");
  await db.query("update productos set precio = 2000, costo = 800 where id = $1", [agua]);
  const vi = await uno("select i.precio_unit, i.costo_unit, i.subtotal from venta_items i join ventas v on v.id = i.venta_id join cuentas c on c.id = v.cuenta_id where c.reserva_id = $1", [id]);
  assert.deepEqual(vi, { precio_unit: 1500, costo_unit: 800, subtotal: 1500 });
  const pendiente = await uno("select inicio from turnos_del_dia(hoy_ar() + 1) where estado = 'libre' limit 1");
  const cod = await como(null, "select crear_reserva($1, 'Sin Confirmar', '1155669999')", [pendiente.inicio]);
  const { id: sinConfirmar } = await uno("select id from reservas where codigo = $1", [cod]);
  await assert.rejects(cargar(beto, sinConfirmar, [[agua, 1]]), /turno confirmado/);
});

test("cobro por partes: 2 de 4 aguas en efectivo y el resto por transferencia", async () => {
  const id = await turno();
  await cargar(beto, id, [[agua, 4]]);
  const s0 = await stock(agua);
  let c = await cuenta(id);
  const it = c.items[0].id;
  await assert.rejects(cobrar(beto, id, "efectivo", 0, [], c.saldo), /Elegí qué se cobra/);
  await assert.rejects(cobrar(beto, id, "efectivo", 20001, [], c.saldo), /no se puede cobrar más/);
  await assert.rejects(cobrar(beto, id, "efectivo", 0, [{ id: it, cantidad: 3 }, { id: it, cantidad: 3 }], c.saldo), /Cantidad inválida/);
  await assert.rejects(cobrar(beto, id, "efectivo", 0, [{ id: it, cantidad: 3 }, { id: it, cantidad: -1 }], c.saldo), /Cantidad inválida/);
  await cobrar(beto, id, "efectivo", 5000, [{ id: it, cantidad: 2 }], c.saldo);
  c = await cuenta(id);
  assert.equal(c.saldo, 15000 + 4000);
  assert.equal(c.items[0].cantidad, 2);
  await cobrarTodo(beto, id, "transferencia");
  c = await cuenta(id);
  assert.deepEqual([c.saldo, c.efectivo, c.transferencia, c.sin_confirmar, c.cobros.length], [0, 9000, 19000, 19000, 2]);
  assert.equal(await stock(agua), s0);
  await cuadraStock();
});

test("dos personas cobran a la vez: entra uno solo, y el otro se entera", async () => {
  const id = await turno();
  await cargar(beto, id, [[agua, 2]]);
  const c = await cuenta(id);
  const items = c.items.map((i) => ({ id: i.id, cantidad: i.cantidad }));
  const otra = new pg.Client({ connectionString: url(DB) });
  await otra.connect();
  try {
    const r = await Promise.allSettled([cobrar(beto, id, "efectivo", 20000, items, c.saldo), cobrar(caro, id, "transferencia", 20000, items, c.saldo, otra)]);
    assert.deepEqual(r.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
    assert.match(r.find((x) => x.status === "rejected").reason.message, /La cuenta cambió/);
    const f = await cuenta(id);
    assert.deepEqual([f.saldo, f.efectivo + f.transferencia], [0, 24000]);
  } finally { await otra.end(); }
});

test("dos cobros del mismo turno entrelazados: lo cobrado suma los dos y no se traban", async () => {
  const id = await turno();
  const [uno_, dos] = [new pg.Client({ connectionString: url(DB) }), new pg.Client({ connectionString: url(DB) })];
  try {
    for (const c of [uno_, dos]) {
      await c.connect();
      await c.query("begin");
      await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ email: beto.email, role: "authenticated" })]);
      await c.query("insert into pagos (reserva_id, monto, metodo, cobrado_por) values ($1, 1000, 'efectivo', $2)", [id, beto.email]);
    }
    await uno_.query("select recalcular_cobrado($1)", [id]);
    const espera = dos.query("select recalcular_cobrado($1)", [id]);
    await new Promise((ok) => setTimeout(ok, 200));
    await uno_.query("commit");
    await espera;
    await dos.query("commit");
    assert.equal((await uno("select cobrado from reservas where id = $1", [id])).cobrado, 2000);
  } finally { await uno_.end(); await dos.end(); }
});

test("transferencia de la cuenta: una sola línea con el total, y se confirma entera", async () => {
  const id = await turno();
  await cargar(beto, id, [[agua, 1], [papas, 1]]);
  const g = await cobrarTodo(beto, id, "transferencia");
  const l = await porConfirmar(g);
  assert.equal(l.length, 1);
  assert.deepEqual([l[0].tipo, l[0].monto], ["grupo", 25000]);
  assert.match(l[0].detalle, /turno \+ 1 × Agua, 1 × Papas/);
  const partes = (await como(ana, "select admin_transferencias_por_confirmar()")).filter((t) => t.tipo !== "grupo");
  assert.equal(partes.length, 0);
  await assert.rejects(verificar("grupo", g, true, 20000), /Corrigieron el monto/);
  await verificar("grupo", g, true, 25000);
  const v = await uno("select (select verificacion from pagos where cobro_grupo = $1) p, (select verificacion from ventas where cobro_grupo = $1) v", [g]);
  assert.deepEqual(v, { p: "confirmada", v: "confirmada" });
  await assert.rejects(verificar("grupo", g, true, 25000), /ya no está pendiente/);
});

test("rechazar el grupo: todo vuelve a sin cobrar, la cancha se reabre y el stock no vuelve", async () => {
  const id = await turno();
  await cargar(beto, id, [[agua, 3]]);
  const g = await cobrarTodo(beto, id, "transferencia");
  await cerrar(beto, id); // con transferencias sin confirmar se puede
  const s0 = await stock(agua);
  // Aunque se pida sólo una parte (pantalla vieja), se rechaza entero.
  const p = await uno("select id from pagos where cobro_grupo = $1", [g]);
  await verificar("turno", p.id, false, 26000);
  const c = await cuenta(id);
  assert.deepEqual([c.estado, c.saldo, c.saldo_consumos, c.items[0].cantidad, c.cobros.length], ["abierta", 26000, 6000, 3, 0]);
  assert.equal(await stock(agua), s0);
  await cobrarTodo(beto, id, "efectivo"); // y se puede volver a cobrar
  await cerrar(beto, id);
  assert.equal(await stock(agua), s0);
  await cuadraStock();
});

test("grupo sólo de consumos: se confirma o rechaza igual", async () => {
  const id = await turno({ precio: 0 });
  await cargar(beto, id, [[agua, 1]]);
  const g = await cobrarTodo(beto, id, "transferencia");
  assert.equal((await porConfirmar(g))[0].monto, 2000);
  await verificar("grupo", g, false, 2000);
  assert.equal((await cuenta(id)).saldo, 2000);
});

test("corregir: el medio cambia en todo el cobro; el monto, sólo en el turno, y reabre la cancha", async () => {
  const id = await turno();
  await cargar(beto, id, [[agua, 1]]);
  const g = await cobrarTodo(beto, id, "efectivo");
  await cerrar(beto, id);
  const p = await uno("select id from pagos where cobro_grupo = $1", [g]);
  const v = await uno("select id from ventas where cobro_grupo = $1", [g]);
  const corregir = (quien, tipo, x, monto, metodo) => como(quien, "select admin_corregir_cobro($1, $2, $3, $4)", [tipo, x, monto, metodo]);
  const c0 = await caja(beto);
  await assert.rejects(corregir(caro, "turno", p.id, 20000, "transferencia"));
  await assert.rejects(corregir(beto, "venta", v.id, 1, "transferencia"), /sale de los productos/);
  await corregir(beto, "venta", v.id, 2000, "transferencia"); // desde la venta también cambia el turno
  assert.equal(await caja(beto), c0 - 22000);
  assert.equal((await porConfirmar(g))[0].monto, 22000);
  assert.equal((await cuenta(id)).estado, "cerrada");
  await corregir(beto, "turno", p.id, 15000, "transferencia");
  const [l] = await porConfirmar(g);
  assert.deepEqual([l.monto, l.corregido, l.monto_antes], [17000, true, 22000]);
  const c = await cuenta(id);
  assert.deepEqual([c.estado, c.saldo], ["abierta", 5000]);
});

test("corregir un cobro ya rendido: cuenta el efectivo de todo el grupo", async () => {
  const id = await turno({ precio: 1000 });
  await cargar(caro, id, [[agua, 2]]);
  const g = await cobrarTodo(caro, id, "efectivo");
  await como(caro, "select rendir_efectivo($1, 'cuenta')", [await caja(caro)]);
  const p = await uno("select id from pagos where cobro_grupo = $1", [g]);
  await assert.rejects(como(caro, "select admin_corregir_cobro('turno', $1, 1000, 'transferencia')", [p.id]), /ya lo rendiste/);
});

test("anular: la venta vuelve los consumos a sin cobrar sin tocar el stock; el pago reabre", async () => {
  const id = await turno();
  await cargar(beto, id, [[agua, 2]]);
  const g = await cobrarTodo(beto, id, "efectivo");
  await cerrar(beto, id);
  const s0 = await stock(agua);
  const v = await uno("select id from ventas where cobro_grupo = $1", [g]);
  await assert.rejects(como(beto, "select admin_anular_venta($1)", [v.id]), /socio/i);
  await como(ana, "select admin_anular_venta($1)", [v.id]);
  let c = await cuenta(id);
  assert.deepEqual([c.estado, c.saldo], ["abierta", 4000]);
  assert.equal(await stock(agua), s0);
  // Un consumo que vuelve a sin cobrar se puede quitar y ahí sí vuelve el stock.
  await como(beto, "select admin_quitar_consumo($1)", [c.items[0].id]);
  assert.equal(await stock(agua), s0 + 2);
  await cerrar(beto, id);
  const p = await uno("select id from pagos where cobro_grupo = $1", [g]);
  await como(ana, "select admin_anular_pago($1)", [p.id]);
  c = await cuenta(id);
  assert.deepEqual([c.estado, c.saldo], ["abierta", 20000]);
  // La venta directa sigue devolviendo el stock al anularse.
  const directa = await como(beto, "select admin_vender($1, 'efectivo', '')", [JSON.stringify([{ producto_id: agua, cantidad: 1 }])]);
  await como(ana, "select admin_anular_venta($1)", [directa]);
  assert.equal(await stock(agua), s0 + 2);
  await cuadraStock();
});

test("cerrar: sólo con saldo $0; con deuda sólo un socio y con motivo; reabrir sólo un socio", async () => {
  const id = await turno();
  await cargar(beto, id, [[agua, 1]]);
  await assert.rejects(cerrar(beto, id), /Falta cobrar \$ 22\.000/);
  await assert.rejects(cerrar(beto, id, true, "paga mañana"), /socio/i);
  await assert.rejects(cerrar(ana, id, true, "  "), /por qué/);
  await cerrar(ana, id, true, "paga el viernes");
  let c = await cuenta(id);
  assert.deepEqual([c.estado, c.deuda, c.nota], ["cerrada", 22000, "paga el viernes"]);
  await assert.rejects(cargar(beto, id, [[agua, 1]]), /ya está cerrada/);
  await assert.rejects(como(beto, "select admin_quitar_consumo($1)", [c.items[0].id]), /ya está cerrada/);
  await assert.rejects(cerrar(ana, id), /ya está cerrada/);
  // Pagó la deuda: queda cerrada, sin deuda.
  await cobrar(beto, id, "efectivo", 5000, [], 22000);
  c = await cuenta(id);
  assert.deepEqual([c.estado, c.deuda], ["cerrada", 17000]);
  await cobrarTodo(beto, id, "efectivo");
  c = await cuenta(id);
  assert.deepEqual([c.estado, c.deuda, c.saldo], ["cerrada", 0, 0]);
  await assert.rejects(como(beto, "select admin_reabrir_cuenta($1)", [id]), /socio/i);
  await como(ana, "select admin_reabrir_cuenta($1)", [id]);
  await cargar(beto, id, [[agua, 1]]);
  const futuro = await turno({ empezado: false, precio: 0 });
  await assert.rejects(cerrar(beto, futuro), /cuando el turno ya empezó/);
});

test("con consumos sin cobrar no se cancela ni se marca no vino; la lluvia lo saltea y avisa", async () => {
  const id = await turno({ empezado: false });
  await cargar(beto, id, [[agua, 1]]);
  await assert.rejects(como(ana, "select admin_cancelar($1)", [id]), /consumos sin cobrar/);
  const { codigo, f, h } = await uno("select codigo, (inicio at time zone 'America/Argentina/Buenos_Aires')::date::text f, to_char(inicio at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI') h from reservas where id = $1", [id]);
  await assert.rejects(como(null, "select cancelar_reserva($1)", [codigo]), /Hablá con el club|no se puede cancelar/);
  const r = await como(ana, "select admin_suspender_lluvia($1, $2, 'efectivo')", [f, h]);
  assert.deepEqual(r.con_consumos, [`${h} Cliente Prueba`]);
  assert.equal((await uno("select estado from reservas where id = $1", [id])).estado, "confirmada");
  const jugado = await turno();
  await cargar(beto, jugado, [[agua, 1]]);
  await assert.rejects(como(beto, "select admin_marcar_ausente($1)", [jugado]), /consumos sin cobrar/);
  await como(beto, "select admin_quitar_consumo($1)", [(await cuenta(jugado)).items[0].id]);
  await como(beto, "select admin_marcar_ausente($1)", [jugado]);
});

test("sin cerrar: turnos terminados de cualquier día, pero no los anteriores a esta versión", async () => {
  const id = await turno();
  const lista = async () => (await como(beto, "select admin_dia(hoy_ar() + 3)")).sin_cerrar.map((x) => x.id);
  assert.ok((await lista()).includes(id));
  await db.query("update configuracion set cuentas_desde = now()");
  assert.ok(!(await lista()).includes(id));
  await cargar(beto, id, [[agua, 1]]); // le anotaron algo: ahora sí hay que cerrarlo
  assert.ok((await lista()).includes(id));
  await cobrarTodo(beto, id, "efectivo");
  await cerrar(beto, id);
  assert.ok(!(await lista()).includes(id));
});

test("Ingresos: consumos sin cobrar y deudores con el motivo", async () => {
  const id = await turno();
  await cargar(beto, id, [[agua, 1]]);
  await cerrar(ana, id, true, "es amigo");
  const { a, m } = await uno("select extract(year from inicio at time zone 'America/Argentina/Buenos_Aires')::int a, extract(month from inicio at time zone 'America/Argentina/Buenos_Aires')::int m from reservas where id = $1", [id]);
  const r = await como(ana, "select admin_resumen_mes($1, $2)", [a, m]);
  const d = r.deudas.find((x) => x.id === id);
  assert.deepEqual([d.falta, d.consumos, d.motivo], [22000, 2000, "es amigo"]);
  assert.ok(r.consumos_sin_cobrar >= 2000);
});

test("Caja, Ingresos y resultado dan igual que una venta directa", async () => {
  const foto = async () => ({
    caja: await caja(beto), ingresos: await ingresos(),
    res: await como(ana, "select est_resultado(hoy_ar(), hoy_ar())"),
    ing: await como(ana, "select est_ingresos(hoy_ar(), hoy_ar())"),
    ventas: await como(ana, "select admin_resumen_ventas(extract(year from hoy_ar())::int, extract(month from hoy_ar())::int)"),
  });
  const resta = (a, b) => {
    if (typeof a === "number") return a - (b ?? 0);
    if (Array.isArray(a)) return a.map((x, i) => resta(x, b?.[i]));
    if (a && typeof a === "object") return Object.fromEntries(Object.entries(a).map(([k, v]) => [k, resta(v, b?.[k])]));
    return a;
  };
  const id = await turno({ precio: 0 });
  // Antes, una venta directa para que las dos mediciones tengan las mismas claves y promedios comparables.
  const vender = () => como(beto, "select admin_vender($1, 'efectivo', '')", [JSON.stringify([{ producto_id: agua, cantidad: 2 }, { producto_id: papas, cantidad: 1 }])]);
  await vender();
  const antes = await foto();
  await vender();
  const directa = await foto();
  await cargar(beto, id, [[agua, 2], [papas, 1]]);
  const cargada = await foto();
  await cobrarTodo(beto, id, "efectivo");
  const cobrada = await foto();
  assert.equal(cargada.caja, directa.caja);
  assert.equal(cargada.ingresos, directa.ingresos);
  assert.deepEqual([cobrada.caja - directa.caja, cobrada.ingresos - directa.ingresos], [7000, 7000]);
  assert.deepEqual([directa.caja - antes.caja, directa.ingresos - antes.ingresos], [7000, 7000]);
  assert.equal(cobrada.res.ingresos - directa.res.ingresos, directa.res.ingresos - antes.res.ingresos);
  const { stock_bajo: _a, ...v1 } = resta(directa.ventas, antes.ventas);
  const { stock_bajo: _b, ...v2 } = resta(cobrada.ventas, directa.ventas);
  assert.deepEqual(v2, v1);
});

test("permisos: sin login o sin ser del equipo no se puede nada; reserva_en ya no se puede llamar de afuera", async () => {
  const id = await turno();
  const cliente = { email: "cliente@gmail.com" };
  for (const quien of [null, cliente]) {
    await assert.rejects(cuenta(id, quien));
    await assert.rejects(cargar(quien, id, [[agua, 1]]));
    await assert.rejects(cobrar(quien, id, "efectivo", 20000, [], 20000));
    await assert.rejects(cerrar(quien, id));
    await assert.rejects(como(quien, "select admin_turnos_para_anotar()"));
    await assert.rejects(como(quien, "select reserva_en(now() - interval '1 year', now())"), /permission denied/);
  }
  await assert.rejects(como(null, "select count(*) from cuentas"), /permission denied/);
  await cargar(beto, id, [[agua, 1]]);
  assert.equal(Number(await como(beto, "select count(*) from cuentas")), 0); // las tablas directas, sólo socios
  assert.ok(Number(await como(ana, "select count(*) from cuentas")) > 0);
  await assert.rejects(como(beto, "select cuenta_partir_item($1, 1)", [randomUUID()]), /permission denied/);
});

test("queda en Cambios quién cargó, quitó, cerró y reabrió", async () => {
  const id = await turno({ precio: 0 });
  await cargar(beto, id, [[agua, 1]]);
  const item = (await cuenta(id)).items[0].id;
  await como(caro, "select admin_quitar_consumo($1)", [item]);
  await cerrar(beto, id);
  const { rows } = await db.query("select tabla, operacion, quien, referencia from cambios where registro in ($1, (select id::text from cuentas where reserva_id = $2)) order by id", [item, id]);
  assert.deepEqual(rows.map((r) => [r.tabla, r.operacion, r.quien]), [
    ["cuentas", "alta", beto.email], ["cuenta_items", "alta", beto.email], ["cuenta_items", "cambio", caro.email], ["cuentas", "cambio", beto.email]]);
  assert.match(rows[1].referencia, /1 × Agua · Cliente Prueba/);
});

test("anotar desde Ventas: primero el turno en juego, después los otros de hoy", async () => {
  const a = await turno(), b = await turno();
  // El otro de hoy, lejos de la hora actual para que no se pisen.
  await db.query("update reservas set inicio = instante_ar(hoy_ar(), h), fin = instante_ar(hoy_ar(), h) + interval '1 minute' from (select case when now() < instante_ar(hoy_ar(), '12:00') then time '23:00' else time '01:00' end h) x where id = $1", [a]);
  await db.query("update reservas set inicio = now() - interval '5 minutes', fin = now() + interval '5 minutes' where id = $1", [b]);
  const l = await como(beto, "select admin_turnos_para_anotar()");
  assert.equal(l[0].id, b);
  assert.equal(l[0].en_juego, true);
  assert.ok(l.slice(1).some((t) => t.id === a && !t.en_juego));
});

test("si cambia la fecha del turno, la cuenta va con él", async () => {
  const id = await turno({ empezado: false });
  await cargar(beto, id, [[agua, 1]]);
  const libre = await uno("select inicio from turnos_del_dia(hoy_ar() + 7) where estado = 'libre' order by inicio desc limit 1");
  await como(ana, "select admin_reprogramar($1, $2)", [id, libre.inicio]);
  const c = await cuenta(id);
  assert.equal(new Date(c.inicio).getTime(), libre.inicio.getTime());
  assert.equal(c.saldo_consumos, 2000);
});

test("pantalla: agrupa consumos iguales y reparte la cantidad que se cobra", () => {
  const g = agruparConsumos([
    { id: "1", producto_id: "a", nombre: "Agua", cantidad: 2, precio_unit: 100 },
    { id: "2", producto_id: "p", nombre: "Papas", cantidad: 1, precio_unit: 300 },
    { id: "3", producto_id: "a", nombre: "Agua", cantidad: 2, precio_unit: 100 },
    { id: "4", producto_id: "a", nombre: "Agua", cantidad: 1, precio_unit: 90 },
  ]);
  assert.deepEqual(g.map((x) => [x.nombre, x.cantidad, x.precio_unit]), [["Agua", 4, 100], ["Papas", 1, 300], ["Agua", 1, 90]]);
  assert.deepEqual(repartir(g[0], 3), [{ id: "1", cantidad: 2 }, { id: "3", cantidad: 1 }]);
  assert.deepEqual(repartir(g[0], 0), []);
});

test("schema.sql deja las mismas funciones, tablas y permisos que las migraciones", async () => {
  const s = new pg.Client({ connectionString: url(DB + "_s") });
  await s.connect();
  try {
    await s.query(sql("./supabase_stub.sql"));
    await s.query(sql("../supabase/schema.sql"));
    await s.query(sql("../supabase/schema.sql")); // idempotente
    const f = `select oid::regprocedure::text f, pg_get_functiondef(oid) def, has_function_privilege('anon', oid, 'execute') an,
                      has_function_privilege('authenticated', oid, 'execute') au from pg_proc where pronamespace = 'public'::regnamespace and prokind = 'f'
                  and prolang in (select oid from pg_language where lanname in ('sql', 'plpgsql')) order by 1`;
    const t = `select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns
                where table_schema = 'public' and (table_name in ('cuentas', 'cuenta_items') or column_name in ('cobro_grupo', 'cuenta_id', 'cuenta_item_id', 'cuentas_desde')) order by 1, 2`;
    const v = `select viewname, definition from pg_views where schemaname = 'public' order by 1`;
    for (const q of [f, t, v]) assert.deepEqual((await s.query(q)).rows, (await db.query(q)).rows);
  } finally { await s.end(); }
});
