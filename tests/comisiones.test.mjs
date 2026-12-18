// Tests de las comisiones semanales de la empleada: qué turnos cuentan, ausentes según la configuración, límites
// de la semana en hora Argentina, cierre con foto que no cambia, pago (gasto en Sueldos), anulación y permisos.
// Uso: npm test (necesita un Postgres local; ver README → "Tests").
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_comisiones_" + process.pid;
const MIGRACION = "20261218120000_comisiones.sql";
const sql = (archivo) => readFileSync(new URL(archivo, import.meta.url), "utf8");
let db;
const ANA = "ana@club.com", LU = "lu@club.com";
const ana = { email: ANA }, lu = { email: LU };
// Las semanas se arman relativas a hoy, así el test no depende de la fecha en que se corra:
// A = hace dos semanas, B = la semana pasada (las dos ya terminadas).
let A, B, ACTUAL;
const mas = (fecha, dias) => new Date(Date.parse(fecha + "T12:00:00Z") + dias * 864e5).toISOString().slice(0, 10);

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
  await db.query(`insert into admins (email, nombre, rol) values ('${ANA}', 'Ana', 'socio'), ('${LU}', 'Lu', 'empleado')`);
  await db.query(sql(`../supabase/migrations/${MIGRACION}`));
  await db.query(sql(`../supabase/migrations/${MIGRACION}`)); // idempotente
  await db.query(sql("../supabase/schema.sql"));               // y el schema completo encima, también

  ACTUAL = (await db.query("select to_char(lunes_de(hoy_ar()), 'YYYY-MM-DD') l")).rows[0].l;
  A = mas(ACTUAL, -14);
  B = mas(ACTUAL, -7);
  const turno = (tipo, estado, dia, hora, min, nombre, celular) =>
    db.query(`insert into reservas (tipo, estado, inicio, fin, nombre, celular, precio)
              values ($1, $2, instante_ar($3::date, $4::time), instante_ar($3::date, $4::time) + make_interval(mins => $5), $6, $7, 30000)`,
      [tipo, estado, dia, hora, min, nombre, celular]);
  // Semana A (lunes A … domingo A+6)
  await turno("cliente", "confirmada", mas(A, 0), "19:00", 90, "Cliente", "1111111111");   // cuenta
  await turno("fijo", "confirmada", mas(A, 1), "19:00", 90, "Fijo", "2222222222");         // cuenta
  await turno("partido", "confirmada", mas(A, 2), "19:00", 90, "Partido", "");             // cuenta
  await turno("bloqueo", "confirmada", mas(A, 3), "19:00", 90, "Lluvia", "");              // no: bloqueo
  await turno("cliente", "cancelada", mas(A, 3), "21:00", 90, "Cancelado", "3333333333");  // no
  await turno("cliente", "vencida", mas(A, 4), "19:00", 90, "Vencido", "4444444444");      // no
  await turno("cliente", "pendiente", mas(A, 4), "21:00", 90, "Pendiente", "5555555555");  // no
  await turno("cliente", "ausente", mas(A, 5), "19:00", 90, "Ausente", "6666666666");      // según la configuración
  await turno("cliente", "confirmada", mas(A, 6), "23:30", 30, "Domingo tarde", "7777777777"); // domingo 23:30: semana A
  // Semana B: lunes 00:00 en punto
  await turno("cliente", "confirmada", B, "00:00", 90, "Lunes temprano", "8888888888");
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
const semana = (lunes, quien = ana) => como(quien, "select comisiones_semana($1)", [lunes]);
const config = (p, quien = ana) => como(quien, "select admin_guardar_config($1)", [p]);
const cerrar = (lunes, quien = ana) => como(quien, "select admin_cerrar_comisiones($1)", [lunes]);
const pagar = (lunes, medio, quien = ana) => como(quien, "select admin_pagar_comisiones($1, $2)", [lunes, medio]);
const anular = (lunes, quien = ana) => como(quien, "select admin_anular_comisiones($1)", [lunes]);

test("comisión por turno: arranca en 0 y la cambian sólo los socios", async () => {
  assert.equal((await semana(A)).comision_turno, 0);
  await assert.rejects(config({ comision_turno: 2000 }, lu), /sólo un socio/);
  await assert.rejects(config({ comision_turno: -1 }), /negativa/);
  await config({ comision_turno: 2000 });
  assert.equal((await semana(A)).comision_turno, 2000);
});

test("qué cuenta: cliente, fijo y partido confirmados y terminados; no bloqueos, cancelados, vencidos ni pendientes", async () => {
  const s = await semana(A);
  assert.deepEqual(s.detalle.map((t) => t.nombre), ["Cliente", "Fijo", "Partido", "Domingo tarde"]);
  assert.deepEqual({ cantidad: s.cantidad, horas: Number(s.horas), total: s.total, estado: s.estado },
    { cantidad: 4, horas: 5, total: 8000, estado: "abierta" });
  assert.deepEqual(s.detalle.map((t) => t.tipo), ["cliente", "fijo", "partido", "cliente"]);
  // Cualquier día de la semana sirve para pedirla: se toma su lunes.
  assert.equal((await semana(mas(A, 3))).semana, A);
});

test("ausentes: no cuentan con el campo en false y sí con el campo en true", async () => {
  assert.equal((await semana(A)).cantidad, 4);
  await config({ comision_cuenta_ausentes: true });
  const s = await semana(A);
  assert.deepEqual({ cantidad: s.cantidad, horas: Number(s.horas), total: s.total }, { cantidad: 5, horas: 6.5, total: 10000 });
  assert.ok(s.detalle.some((t) => t.nombre === "Ausente" && t.estado === "ausente"));
  await config({ comision_cuenta_ausentes: false });
  assert.equal((await semana(A)).cantidad, 4);
});

test("límites de la semana en hora Argentina: domingo 23:30 es de una semana y lunes 00:00 de la siguiente", async () => {
  const domingo = (await semana(A)).detalle.at(-1);
  assert.deepEqual({ fecha: domingo.fecha, hora: domingo.hora, hora_fin: domingo.hora_fin }, { fecha: mas(A, 6), hora: "23:30", hora_fin: "00:00" });
  const b = await semana(B);
  assert.deepEqual(b.detalle.map((t) => [t.nombre, t.fecha, t.hora]), [["Lunes temprano", B, "00:00"]]);
  assert.equal(b.cantidad, 1);
  assert.equal(b.semana, B);
  assert.equal(b.hasta, mas(B, 6));
});

test("un turno que todavía no terminó no cuenta, y la semana en curso no se puede cerrar", async () => {
  const antes = (await semana(ACTUAL)).cantidad;
  await db.query(`insert into reservas (tipo, estado, inicio, fin, nombre, celular)
                  values ('cliente', 'confirmada', now() - interval '10 min', now() + interval '80 min', 'Jugando', '9999999999')`);
  const ahora = await semana(ACTUAL);
  assert.equal(ahora.cantidad, antes);
  assert.equal(ahora.terminada, false);
  await assert.rejects(cerrar(ACTUAL), /todavía no terminó/);
});

test("la empleada ve sus números y el detalle, pero no puede cerrar, pagar ni anular", async () => {
  assert.equal((await semana(A, lu)).total, 8000);
  const lista = await como(lu, "select comisiones_semanas()");
  assert.equal(lista.length, 12);
  assert.equal(lista[0].semana, B);
  assert.deepEqual(lista.find((x) => x.semana === A), { semana: A, hasta: mas(A, 6), cantidad: 4, horas: 5, total: 8000, estado: "abierta", liquidada: false });
  await assert.rejects(cerrar(A, lu), /sólo un socio/);
  await assert.rejects(pagar(A, "cuenta", lu), /sólo un socio/);
  await assert.rejects(anular(A, lu), /sólo un socio/);
  await assert.rejects(como({ email: "otro@x.com" }, "select comisiones_semana($1)", [A]), /No tenés permiso/);
});

test("cerrar guarda la foto: no cambia aunque después cambie la comisión o algún turno", async () => {
  await assert.rejects(pagar(A, "cuenta"), /Primero cerrá/);
  await cerrar(A);
  await assert.rejects(cerrar(A), /ya está cerrada/);
  const foto = await semana(A);
  assert.equal(foto.estado, "cerrada");

  await config({ comision_turno: 3000, comision_cuenta_ausentes: true });
  await db.query("update reservas set estado = 'cancelada' where nombre = 'Fijo'");
  await db.query(`insert into reservas (tipo, estado, inicio, fin, nombre, celular)
                  values ('cliente', 'confirmada', instante_ar($1::date, '10:00'), instante_ar($1::date, '11:30'), 'Nuevo', '1212121212')`, [mas(A, 4)]);

  const despues = await semana(A);
  assert.deepEqual(despues, foto);
  assert.deepEqual({ cantidad: despues.cantidad, total: despues.total, comision: despues.comision_turno },
    { cantidad: 4, total: 8000, comision: 2000 });
  assert.equal((await semana(B)).total, 3000); // las abiertas sí usan la comisión nueva
  const enLista = (await como(ana, "select comisiones_semanas()")).find((x) => x.semana === A);
  assert.deepEqual({ total: enLista.total, estado: enLista.estado, liquidada: enLista.liquidada }, { total: 8000, estado: "cerrada", liquidada: true });
});

test("marcar pagada crea un gasto en Sueldos (creando la categoría si no existe) con el medio elegido", async () => {
  await assert.rejects(pagar(A, "bolsillo"), /Elegí cómo se paga/);
  const sueldos = () => db.query("select clave, nombre from categorias_gasto where clave = 'sueldos'").then((r) => r.rows);
  assert.deepEqual(await sueldos(), []); // no existía: se crea con el primer pago
  const gasto = await pagar(A, "caja");
  assert.deepEqual(await sueldos(), [{ clave: "sueldos", nombre: "Sueldos" }]);
  await assert.rejects(pagar(A, "cuenta"), /ya está pagada/);
  const g = (await db.query("select * from gastos where id = $1", [gasto])).rows[0];
  assert.deepEqual({ categoria: g.categoria, monto: g.monto, medio: g.medio, pagado_por: g.pagado_por, anulado: g.anulado_at },
    { categoria: "sueldos", monto: 8000, medio: "caja", pagado_por: ANA, anulado: null });
  assert.match(g.concepto, /^Comisiones semana \d\d\/\d\d al \d\d\/\d\d \(4 turnos\)$/);
  const s = await semana(A);
  assert.deepEqual({ estado: s.estado, medio: s.medio_pago, pagada_por: s.pagada_por }, { estado: "pagada", medio: "caja", pagada_por: ANA });
});

test("anular deja la semana abierta (y anula el gasto); se puede volver a cerrar con los números nuevos", async () => {
  await anular(A);
  await assert.rejects(anular(A), /no está cerrada/);
  assert.equal((await db.query("select count(*)::int n from gastos where categoria = 'sueldos' and anulado_at is null")).rows[0].n, 0);
  // Ahora: Cliente, Partido, Nuevo, Ausente y Domingo tarde (el fijo se canceló) × $3000.
  const abierta = await semana(A);
  assert.deepEqual({ estado: abierta.estado, cantidad: abierta.cantidad, total: abierta.total }, { estado: "abierta", cantidad: 5, total: 15000 });
  await cerrar(A);
  const otra = await semana(A);
  assert.deepEqual({ estado: otra.estado, cantidad: otra.cantidad, total: otra.total, pagada_at: otra.pagada_at },
    { estado: "cerrada", cantidad: 5, total: 15000, pagada_at: null });
  assert.equal((await db.query("select count(*)::int n from liquidaciones_comision where semana = $1", [A])).rows[0].n, 1);
  await pagar(A, "cuenta");
  const g = (await db.query("select medio, pagado_por, monto from gastos where categoria = 'sueldos' and anulado_at is null")).rows;
  assert.deepEqual(g, [{ medio: "cuenta", pagado_por: "", monto: 15000 }]);
});

test("una semana sin turnos se puede cerrar pero no hay nada que pagar", async () => {
  const vacia = mas(A, -7 * 5);
  await cerrar(vacia);
  assert.equal((await semana(vacia)).total, 0);
  await assert.rejects(pagar(vacia, "cuenta"), /no tiene comisiones/);
});

test("todo queda en Cambios: la comisión configurada, el cierre, el pago y la anulación", async () => {
  const conf = (await db.query("select detalle from cambios where tabla = 'configuracion' and detalle ? 'comision_turno' order by id")).rows;
  assert.deepEqual(conf.map((c) => [c.detalle.comision_turno.antes, c.detalle.comision_turno.despues]), [[0, 2000], [2000, 3000]]);
  const filas = (await db.query(`select operacion, quien, referencia, detalle from cambios
                                  where tabla = 'liquidaciones_comision' and registro = (select id::text from liquidaciones_comision where semana = $1)
                                  order by id`, [A])).rows;
  assert.deepEqual(filas.map((f) => f.operacion), ["alta", "cambio", "cambio", "cambio", "cambio"]);
  assert.ok(filas.every((f) => f.quien === ANA));
  assert.match(filas[0].referencia, /^Comisiones semana \d\d\/\d\d al \d\d\/\d\d · 4 turnos · \$8000 · cerrada$/);
  assert.match(filas[1].referencia, / · pagada$/);
  assert.match(filas[2].referencia, / · anulada$/);
  assert.match(filas[3].referencia, /5 turnos · \$15000 · cerrada$/);
  assert.ok(filas.every((f) => !("detalle" in f.detalle)));
});
