// Tests de cupones de descuento: tipos, límites (en total, por persona y por día), vencimiento,
// códigos únicos, cupones del equipo, turnos, ventas y permisos.
// Uso: npm test (necesita un Postgres local; ver README → "Tests").
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_cupones_" + process.pid;
let db;

const SOCIO = "ana@club.com";
const EMPLEADO = "beto@club.com";
const EMPLEADA = "carla@club.com";
const socio = { email: SOCIO };
const empleado = { email: EMPLEADO };
const empleada = { email: EMPLEADA };
let gaseosa, agua, pelotas;

before(async () => {
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`create database ${DB}`);
  await admin.end();
  db = new pg.Client({ connectionString: BASE.replace(/\/[^/]*$/, "/" + DB) });
  await db.connect();
  await db.query(readFileSync(new URL("./supabase_stub.sql", import.meta.url), "utf8"));
  await db.query(readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8"));
  await db.query(`insert into admins (email, nombre, rol) values
    ('${SOCIO}', 'Ana', 'socio'), ('${EMPLEADO}', 'Beto', 'empleado'), ('${EMPLEADA}', 'Carla', 'empleado')`);
  await db.query("update configuracion set precio_base = 30000, sena = 10000");
  gaseosa = await como(socio, "select admin_guardar_producto($1)", [{ nombre: "Gaseosa", rubro_id: await rubro("Bebidas"), precio: 2000, stock_inicial: 50 }]);
  agua = await como(socio, "select admin_guardar_producto($1)", [{ nombre: "Agua", rubro_id: await rubro("Bebidas"), precio: 1500, stock_inicial: 50 }]);
  pelotas = await como(socio, "select admin_guardar_producto($1)", [{ nombre: "Tubo de pelotas", rubro_id: await rubro("Pelotas"), precio: 9000, stock_inicial: 20 }]);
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

// Ejecuta como un usuario logueado (o anónimo si quien = null) y devuelve el primer valor.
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

const cupon = (p) => como(socio, "select admin_guardar_cupon($1)", [p]);
async function turnoLibre(n = 0, dias = 2) {
  const r = await db.query(
    "select inicio from turnos_del_dia(hoy_ar() + $1::int) where estado = 'libre' order by inicio offset $2 limit 1", [dias, n]);
  return r.rows[0].inicio;
}
const reserva = async (codigo) => (await db.query("select * from reservas where codigo = $1", [codigo])).rows[0];
const venta = async (id) => (await db.query("select * from ventas where id = $1", [id])).rows[0];
const vender = (quien, items, cuponCod = null, celular = null) =>
  como(quien, "select admin_vender($1, 'efectivo', '', $2, $3)", [JSON.stringify(items), cuponCod, celular]);

let cel = 1133440000;
const nuevoCel = () => String(++cel);

test("porcentaje en la web: baja el precio y la seña, y queda registrado", async () => {
  await cupon({ nombre: "Verano 20 %", tipo: "porcentaje", valor: 20, aplica_a: "turnos", codigo: "verano20" });
  const inicio = await turnoLibre(0);
  const vista = await como(null, "select ver_cupon('VERANO20', $1)", [inicio]);
  assert.equal(vista.descuento, 6000);
  assert.equal(vista.precio_final, 24000);

  const codigo = await como(null, "select crear_reserva($1, 'Juan Pérez', $2, ' verano20 ')", [inicio, nuevoCel()]);
  const r = await reserva(codigo);
  assert.equal(r.precio, 24000);
  assert.equal(r.descuento, 6000);
  assert.equal(r.cupon, "VERANO20");
  assert.equal(r.estado, "pendiente");
  const v = await como(null, "select ver_reserva($1)", [codigo]);
  assert.equal(v.descuento, 6000);
  assert.equal(v.cupon, "VERANO20");
  const uso = (await db.query("select * from cupon_usos where reserva_id = $1", [r.id])).rows[0];
  assert.equal(uso.aplicado_por, "cliente (web)");
  assert.equal(uso.descuento, 6000);
});

test("código inexistente, vencido o todavía no vigente", async () => {
  const inicio = await turnoLibre(1);
  await assert.rejects(como(null, "select crear_reserva($1, 'Ana', $2, 'NOEXISTE')", [inicio, nuevoCel()]), /no existe/);
  await cupon({ nombre: "Viejo", tipo: "monto", valor: 5000, codigo: "VIEJO", vence: "2020-01-31" });
  await assert.rejects(como(null, "select crear_reserva($1, 'Ana', $2, 'VIEJO')", [inicio, nuevoCel()]), /venció el 31\/01\/2020/);
  await cupon({ nombre: "Futuro", tipo: "monto", valor: 5000, codigo: "FUTURO", desde: "2099-01-01" });
  await assert.rejects(como(null, "select crear_reserva($1, 'Ana', $2, 'FUTURO')", [inicio, nuevoCel()]), /a partir del 01\/01/);
  // Cupón desactivado
  const id = await cupon({ nombre: "Apagado", tipo: "monto", valor: 5000, codigo: "APAGADO" });
  await cupon({ id, nombre: "Apagado", tipo: "monto", valor: 5000, activo: false });
  await assert.rejects(como(null, "select crear_reserva($1, 'Ana', $2, 'APAGADO')", [inicio, nuevoCel()]), /no está activo/);
  // Nada quedó reservado
  assert.equal((await db.query("select count(*)::int n from reservas where inicio = $1", [inicio])).rows[0].n, 0);
});

test("turno gratis: la reserva queda confirmada sin seña", async () => {
  await cupon({ nombre: "Turno de regalo", tipo: "turno", codigo: "REGALO", usos_max: 1 });
  const codigo = await como(null, "select crear_reserva($1, 'Ganador Sorteo', $2, 'REGALO')", [await turnoLibre(2), nuevoCel()]);
  const r = await reserva(codigo);
  assert.equal(r.precio, 0);
  assert.equal(r.sena, 0);
  assert.equal(r.estado, "confirmada");
  assert.equal(r.vence_at, null);
  assert.equal(r.confirmada_por, "cupón REGALO");
  // Sólo se podía usar 1 vez
  await assert.rejects(como(null, "select crear_reserva($1, 'Otro', $2, 'REGALO')", [await turnoLibre(3), nuevoCel()]),
    /todas las veces permitidas \(1\)/);
});

test("límite por persona (celular) y uso liberado si la reserva se cancela", async () => {
  await cupon({ nombre: "Bienvenida", tipo: "monto", valor: 5000, codigo: "BIENVENIDA", limite_persona: 1, periodo: "total" });
  const miCel = nuevoCel();
  const codigo = await como(null, "select crear_reserva($1, 'Nuevo Cliente', $2, 'BIENVENIDA')", [await turnoLibre(0, 3), miCel]);
  assert.equal((await reserva(codigo)).precio, 25000);
  // Ya tiene una pendiente → cancela y vuelve a probar en otro horario con el mismo celular: el uso se liberó.
  await como(null, "select cancelar_reserva($1)", [codigo]);
  const codigo2 = await como(null, "select crear_reserva($1, 'Nuevo Cliente', $2, 'BIENVENIDA')", [await turnoLibre(1, 3), "11 " + miCel.slice(2)]);
  assert.equal((await reserva(codigo2)).descuento, 5000);
  // Confirmado ese, otro intento con el mismo celular ya no puede
  await db.query("update reservas set estado = 'confirmada' where codigo = $1", [codigo2]);
  await assert.rejects(como(null, "select crear_reserva($1, 'Nuevo Cliente', $2, 'BIENVENIDA')", [await turnoLibre(2, 3), miCel]),
    /ya se usó 1 vez con ese celular \(máximo 1 por persona\)/);
  // Otro celular sí
  await como(null, "select crear_reserva($1, 'Otra Persona', $2, 'BIENVENIDA')", [await turnoLibre(2, 3), nuevoCel()]);
});

test("cupón del equipo: 15 % máximo 2 veces por día por empleado, y no lo usa un cliente", async () => {
  await cupon({ nombre: "Descuento empleados", para: "equipo", tipo: "porcentaje", valor: 15, aplica_a: "ventas",
                codigo: "EQUIPO15", limite_persona: 2, periodo: "dia" });
  const items = [{ producto_id: gaseosa, cantidad: 2 }];      // $4.000
  const v1 = await vender(empleado, items, "EQUIPO15");
  assert.equal((await venta(v1)).total, 3400);
  assert.equal((await venta(v1)).descuento, 600);
  const mios = await como(empleado, "select mis_cupones_equipo()");
  assert.equal(mios.find((c) => c.codigo === "EQUIPO15").quedan, 1);

  await vender(empleado, items, "EQUIPO15");
  await assert.rejects(vender(empleado, items, "EQUIPO15"), /ya se usó 2 veces hoy \(máximo 2 por día\)/);
  // Otra empleada tiene sus propios 2 usos
  await vender(empleada, items, "EQUIPO15");
  // Si se anula una venta, ese uso vuelve a estar disponible
  await como(socio, "select admin_anular_venta($1)", [v1]);
  await vender(empleado, items, "EQUIPO15");
  // Ayer no cuenta para hoy
  await db.query("update cupon_usos set creado_at = creado_at - interval '1 day' where persona = $1", [EMPLEADO]);
  await vender(empleado, items, "EQUIPO15");
  // Un cliente no puede usarlo en la web
  await cupon({ nombre: "Equipo turnos", para: "equipo", tipo: "porcentaje", valor: 15, codigo: "EQUIPOTURNO" });
  await assert.rejects(como(null, "select crear_reserva($1, 'Cliente', $2, 'EQUIPOTURNO')", [await turnoLibre(4), nuevoCel()]),
    /sólo para el equipo/);
});

test("artículo gratis: una bebida (la más barata) y un producto puntual", async () => {
  await cupon({ nombre: "Bebida de regalo", tipo: "articulo", valor: 1, rubro_id: await rubro("Bebidas"), codigo: "BEBIDA" });
  const v = await vender(empleado, [{ producto_id: gaseosa, cantidad: 1 }, { producto_id: agua, cantidad: 2 }, { producto_id: pelotas, cantidad: 1 }], "BEBIDA");
  const vv = await venta(v);
  assert.equal(vv.descuento, 1500);                    // un agua
  assert.equal(vv.total, 2000 + 3000 + 9000 - 1500);
  const items = (await db.query("select nombre, subtotal, descuento from venta_items where venta_id = $1 order by nombre", [v])).rows;
  assert.deepEqual(items.find((i) => i.nombre === "Agua"), { nombre: "Agua", subtotal: 1500, descuento: 1500 });
  // Las ventas por rubro suman lo cobrado de verdad
  assert.equal(items.reduce((a, i) => a + i.subtotal, 0), vv.total);

  await cupon({ nombre: "Tubo gratis", tipo: "articulo", valor: 1, producto_id: pelotas, codigo: "TUBO" });
  await assert.rejects(vender(empleado, [{ producto_id: gaseosa, cantidad: 1 }], "TUBO"), /es para Tubo de pelotas/);
  assert.equal((await venta(await vender(empleado, [{ producto_id: pelotas, cantidad: 2 }], "TUBO"))).total, 9000);
  // No sirve para turnos
  await assert.rejects(como(null, "select ver_cupon('TUBO', $1)", [await turnoLibre(5)]), /se usa en el buffet/);
});

test("porcentaje con tope y monto fijo en ventas, repartido entre las líneas", async () => {
  await cupon({ nombre: "10 % hasta $500", tipo: "porcentaje", valor: 10, tope: 500, aplica_a: "ventas", codigo: "TOPE500" });
  const v = await venta(await vender(socio, [{ producto_id: pelotas, cantidad: 1 }], "TOPE500"));
  assert.equal(v.descuento, 500);
  await cupon({ nombre: "$1000 menos", tipo: "monto", valor: 1000, aplica_a: "ventas", codigo: "MIL" });
  const id = await vender(socio, [{ producto_id: gaseosa, cantidad: 1 }, { producto_id: agua, cantidad: 1 }], "MIL");
  const items = (await db.query("select descuento from venta_items where venta_id = $1", [id])).rows;
  assert.equal(items.reduce((a, i) => a + i.descuento, 0), 1000);
  assert.equal((await venta(id)).total, 2500);
  // Un cupón sólo de turnos no se usa en el buffet
  await assert.rejects(vender(socio, [{ producto_id: gaseosa, cantidad: 1 }], "VERANO20"), /es para turnos/);
});

test("códigos únicos: cada uno sirve una vez", async () => {
  const id = await cupon({ nombre: "Sorteo Instagram", tipo: "monto", valor: 3000, codigos_unicos: true, cantidad: 3, prefijo: "ig" });
  const det = await como(socio, "select admin_cupon_detalle($1)", [id]);
  assert.equal(det.codigos.length, 3);
  assert.match(det.codigos[0].codigo, /^IG-[A-Z2-9]{6}$/);
  const cod = det.codigos[0].codigo;
  await como(null, "select crear_reserva($1, 'Sorteado', $2, $3)", [await turnoLibre(0, 4), nuevoCel(), cod]);
  await assert.rejects(como(null, "select crear_reserva($1, 'Otro', $2, $3)", [await turnoLibre(1, 4), nuevoCel(), cod]), /ya se usó/);
  await como(null, "select crear_reserva($1, 'Otro', $2, $3)", [await turnoLibre(1, 4), nuevoCel(), det.codigos[1].codigo]);
  assert.equal(await como(socio, "select admin_cupon_agregar_codigos($1, 2)", [id]), 2);
  const lista = await como(socio, "select admin_cupones()");
  const c = lista.find((x) => x.id === id);
  assert.equal(c.codigos, 5);
  assert.equal(c.codigos_usados, 2);
  assert.equal(c.usos, 2);
  assert.equal(c.descontado, 6000);
});

test("panel: aplicar y quitar un cupón a una reserva, y cargar una reserva con cupón", async () => {
  await cupon({ nombre: "Amigos", tipo: "monto", valor: 4000, codigo: "AMIGOS" });
  const inicio = await turnoLibre(0, 5);
  const codigo = await como(null, "select crear_reserva($1, 'Pedro', $2)", [inicio, nuevoCel()]);
  const r = await reserva(codigo);
  await como(empleado, "select admin_confirmar($1, 30000, 'transferencia')", [r.id]);
  const res = await como(empleado, "select admin_aplicar_cupon($1, 'amigos')", [r.id]);
  assert.deepEqual(res, { descuento: 4000, precio: 26000, a_devolver: 4000 });
  await assert.rejects(como(empleado, "select admin_aplicar_cupon($1, 'VERANO20')", [r.id]), /ya tiene el cupón AMIGOS/);
  await como(empleado, "select admin_quitar_cupon($1)", [r.id]);
  const r2 = await reserva(codigo);
  assert.equal(r2.precio, 30000);
  assert.equal(r2.cupon, null);
  assert.equal((await db.query("select count(*)::int n from cupon_usos where reserva_id = $1 and anulado_at is null", [r.id])).rows[0].n, 0);

  // Reserva cargada a mano por un empleado con cupón
  const inicio2 = await turnoLibre(1, 5);
  await como(empleado, "select admin_reservar($1, 'Laura', '11 5555-1234', null, 26000, 'efectivo', '', 'AMIGOS')", [inicio2]);
  const r3 = (await db.query("select * from reservas where inicio = $1 and estado = 'confirmada'", [inicio2])).rows[0];
  assert.equal(r3.precio, 26000);
  assert.equal(r3.cobrado, 26000);
  assert.equal(r3.cupon, "AMIGOS");
});

test("permisos: sólo socios crean y ven cupones; códigos repetidos o inválidos", async () => {
  await assert.rejects(como(empleado, "select admin_guardar_cupon($1)", [{ nombre: "x", tipo: "monto", valor: 1, codigo: "XXX" }]), /sólo un socio/);
  await assert.rejects(como(empleado, "select admin_cupones()"), /sólo un socio/);
  await assert.rejects(como(null, "select mis_cupones_equipo()"), /permiso|permission/);
  await assert.rejects(cupon({ nombre: "Repetido", tipo: "monto", valor: 1, codigo: "verano20" }), /Ya existe un cupón con el código VERANO20/);
  await assert.rejects(cupon({ nombre: "Ñandú", tipo: "monto", valor: 1, codigo: "ÑANDÚ" }), /sin acentos ni ñ/);
  await assert.rejects(cupon({ nombre: "Mucho", tipo: "porcentaje", valor: 150, codigo: "MUCHO" }), /de 1 a 100/);
  await assert.rejects(cupon({ nombre: "Sin producto", tipo: "articulo", valor: 1, codigo: "SINPROD" }), /producto o el rubro/);
  // Un cupón usado no se borra (se desactiva); uno sin usar sí
  const usado = (await db.query("select cupon_id from cupon_codigos where codigo = 'VERANO20'")).rows[0].cupon_id;
  await assert.rejects(como(socio, "select admin_borrar_cupon($1)", [usado]), /desactivalo/);
  const nuevo = await cupon({ nombre: "Borrar", tipo: "monto", valor: 1, codigo: "BORRAR" });
  await como(socio, "select admin_borrar_cupon($1)", [nuevo]);
  // El alta quedó en el registro de cambios
  assert.ok((await db.query("select 1 from cambios where tabla = 'cupones' and referencia = 'Cupón Verano 20 %'")).rows.length);
});
