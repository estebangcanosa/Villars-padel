// Tests de las notificaciones push (parte de la base), contra un Postgres de prueba.
// Uso: npm test   (ver README → "Tests")
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import pg from "pg";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_push_" + process.pid;
let db;

const SOCIO = "ana@club.com";
const EMPLEADO = "beto@club.com";

before(async () => {
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`create database ${DB}`);
  await admin.end();
  db = new pg.Client({ connectionString: BASE.replace(/\/[^/]*$/, "/" + DB) });
  await db.connect();
  await db.query(readFileSync(new URL("./supabase_stub.sql", import.meta.url), "utf8"));
  await db.query(readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8"));
  // pg_net de mentira: anota los pedidos en vez de mandarlos.
  await db.query(`
    create schema if not exists net;
    create table net.pedidos (url text, body jsonb);
    create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int) returns bigint
    language sql as $$ insert into net.pedidos values (url, body); select 1::bigint $$;
    insert into admins (email, nombre, rol) values ('${SOCIO}', 'Ana', 'socio'), ('${EMPLEADO}', 'Beto', 'empleado');
  `);
});

after(async () => {
  await db?.end();
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`drop database if exists ${DB}`);
  await admin.end();
});

async function como(rol, email, sql, params = []) {
  await db.query("begin");
  try {
    await db.query(`set local role ${rol}`);
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(email ? { email, role: rol } : { role: rol })]);
    const r = await db.query(sql, params);
    await db.query("commit");
    return r.rows[0] ? Object.values(r.rows[0])[0] : null;
  } catch (e) {
    await db.query("rollback");
    throw e;
  }
}

let celulares = 1122330000;
async function nuevaReserva(nombre, fecha, hora, tipo = "cliente", estado = "pendiente") {
  celulares++;
  return (await db.query(
    `insert into reservas (tipo, estado, inicio, fin, nombre, celular, precio, sena)
     values ($1, $2, instante_ar($3, $4), instante_ar($3, $4) + interval '90 min', $5, $6, 30000, 10000) returning id`,
    [tipo, estado, fecha, hora, nombre, String(celulares)])).rows[0].id;
}
const eventoDe = async (reserva, tipo) =>
  (await db.query("select id from eventos where reserva_id = $1 and tipo = $2", [reserva, tipo])).rows[0]?.id;

test("guardar suscripción: socios y empleados sí, clientes y anónimos no", async () => {
  await como("authenticated", SOCIO, "select push_guardar($1, 'clave', 'auth', 'iPhone')", ["https://push.example/ana"]);
  await como("authenticated", EMPLEADO, "select push_guardar($1, 'clave', 'auth', 'Android')", ["https://push.example/beto"]);
  // Renovar la misma suscripción no la duplica.
  await como("authenticated", SOCIO, "select push_guardar($1, 'clave2', 'auth2', 'iPhone')", ["https://push.example/ana"]);
  const r = (await db.query("select email, p256dh from push_suscripciones order by email")).rows;
  assert.deepEqual(r, [{ email: SOCIO, p256dh: "clave2" }, { email: EMPLEADO, p256dh: "clave" }]);

  await assert.rejects(como("authenticated", "cliente@gmail.com", "select push_guardar('https://push.example/x', 'a', 'b')"));
  await assert.rejects(como("anon", null, "select push_guardar('https://push.example/x', 'a', 'b')"));
  await assert.rejects(como("authenticated", SOCIO, "select push_guardar('http://inseguro/x', 'a', 'b')"), /inválida/);
  const resumen = await como("authenticated", EMPLEADO, "select push_resumen()");
  assert.deepEqual(resumen, { mios: 1, total: 2 });
});

test("las tablas y funciones privadas no se pueden usar desde la web", async () => {
  await assert.rejects(como("authenticated", SOCIO, "select count(*) from push_suscripciones"));
  await assert.rejects(como("authenticated", SOCIO, "select count(*) from push_claves"));
  await assert.rejects(como("authenticated", SOCIO, "select push_claves_obtener()"));
  await assert.rejects(como("anon", null, "select push_tomar_evento(1)"));
  await assert.rejects(como("authenticated", SOCIO, "select push_resultado('{}', '{}')"));
  // La clave pública sí (la necesita el navegador).
  assert.equal(await como("anon", null, "select push_clave_publica()"), null);
});

test("claves VAPID: se guardan una vez y nunca se pisan", async () => {
  const a = await como("service_role", null, "select push_claves_guardar('pub1', 'priv1', 'https://villars')");
  const b = await como("service_role", null, "select push_claves_guardar('pub2', 'priv2', 'https://otro')");
  assert.deepEqual(a, { publica: "pub1", privada: "priv1", sujeto: "https://villars" });
  assert.deepEqual(b, a);
  assert.equal(await como("anon", null, "select push_clave_publica()"), "pub1");
});

test("nueva reserva: la base avisa a la web y el texto tiene nombre, día y horario", async () => {
  await db.query("delete from net.pedidos");
  const id = await nuevaReserva("Juan Pérez", "2026-12-12", "19:30");
  const ev = await eventoDe(id, "reserva_creada");
  const pedidos = (await db.query("select url, body from net.pedidos")).rows;
  assert.deepEqual(pedidos, [{ url: "https://villars-padel.vercel.app/api/push/evento", body: { evento: Number(ev) } }]);

  const aviso = await como("service_role", null, "select push_tomar_evento($1)", [ev]);
  assert.equal(aviso.titulo, "Nueva reserva");
  assert.equal(aviso.cuerpo, "Juan Pérez · sáb 12/12 · 19:30 a 21:00 · falta la seña");
  assert.equal(aviso.url, `/admin?fecha=2026-12-12&reserva=${id}`);
  assert.equal(aviso.suscripciones.length, 2);
  // Una sola vez: si el aviso llega repetido, no se manda de nuevo.
  assert.equal(await como("service_role", null, "select push_tomar_evento($1)", [ev]), null);
});

test("cancelación: avisa con el motivo; turnos fijos y partidos también", async () => {
  const id = await nuevaReserva("Mauro", "2026-12-15", "19:30", "fijo", "confirmada");
  assert.equal(await eventoDe(id, "reserva_creada"), undefined); // crear un fijo no avisa (lo carga el club)
  await db.query("update reservas set estado = 'cancelada', motivo = 'lluvia', cancelada_at = now(), cancelada_por = 'club' where id = $1", [id]);
  const aviso = await como("service_role", null, "select push_tomar_evento($1)", [await eventoDe(id, "reserva_cancelada")]);
  assert.equal(aviso.titulo, "Reserva cancelada (turno fijo)");
  assert.equal(aviso.cuerpo, "Mauro · mar 15/12 · 19:30 a 21:00 · por lluvia");
});

test("otros eventos o eventos viejos no se notifican", async () => {
  const id = await nuevaReserva("Viejo", "2026-12-13", "10:30", "cliente", "confirmada");
  const ev = await eventoDe(id, "reserva_creada");
  await db.query("update eventos set creado_at = now() - interval '1 hour' where id = $1", [ev]);
  assert.equal(await como("service_role", null, "select push_tomar_evento($1)", [ev]), null);
  await db.query("update reservas set estado = 'ausente' where id = $1", [id]);
  assert.equal(await como("service_role", null, "select push_tomar_evento($1)", [await eventoDe(id, "reserva_ausente")]), null);
});

test("novedades: cambio de horario, seña recibida, vencida y partido nuevo", async () => {
  const id = await nuevaReserva("Lucía", "2026-12-16", "18:00");
  await db.query("update reservas set estado = 'confirmada' where id = $1", [id]);
  let aviso = await como("service_role", null, "select push_tomar_evento($1)", [await eventoDe(id, "reserva_confirmada")]);
  assert.equal(aviso.titulo, "Reserva confirmada");
  assert.equal(aviso.cuerpo, "Lucía · mié 16/12 · 18:00 a 19:30 · seña recibida");

  await db.query("update reservas set inicio = instante_ar('2026-12-17', '21:00'), fin = instante_ar('2026-12-17', '22:30') where id = $1", [id]);
  aviso = await como("service_role", null, "select push_tomar_evento($1)", [await eventoDe(id, "reserva_reprogramada")]);
  assert.equal(aviso.titulo, "Reserva cambiada de horario");
  assert.equal(aviso.cuerpo, "Lucía · ahora jue 17/12 · 21:00 (antes mié 16/12 · 18:00)");
  assert.equal(aviso.url, `/admin?fecha=2026-12-17&reserva=${id}`);

  const v = await nuevaReserva("Sin pagar", "2026-12-16", "21:00");
  await db.query("update reservas set estado = 'vencida' where id = $1", [v]);
  aviso = await como("service_role", null, "select push_tomar_evento($1)", [await eventoDe(v, "reserva_vencida")]);
  assert.equal(aviso.titulo, "Reserva vencida");
  assert.equal(aviso.cuerpo, "Sin pagar · mié 16/12 · 21:00 a 22:30 · no pagó la seña, el turno quedó libre");

  const p = await nuevaReserva("Partido de Nico", "2026-12-18", "19:30", "partido");
  aviso = await como("service_role", null, "select push_tomar_evento($1)", [await eventoDe(p, "partido_creado")]);
  assert.equal(aviso.titulo, "Nuevo partido");
  assert.equal(aviso.cuerpo, "Partido de Nico · vie 18/12 · 19:30 a 21:00 · buscando jugadores");
  // Cada novedad es un aviso aparte (no pisa a la anterior en el teléfono).
  assert.notEqual(aviso.tag, `reserva-${p}`);
});

test("suscripciones vencidas se borran; las que funcionaron quedan anotadas", async () => {
  await como("service_role", null, "select push_resultado(array['https://push.example/ana'], array['https://push.example/beto'])");
  const r = (await db.query("select endpoint, ultimo_envio_at is not null as enviado from push_suscripciones")).rows;
  assert.deepEqual(r, [{ endpoint: "https://push.example/ana", enviado: true }]);
});

test("si el aviso falla, la reserva se guarda igual", async () => {
  await db.query(`create or replace function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int)
                  returns bigint language plpgsql as $$ begin raise exception 'sin red'; end $$`);
  const id = await nuevaReserva("Con falla", "2026-12-14", "21:00");
  assert.ok(await eventoDe(id, "reserva_creada"));
  // Y sin pg_net instalado, tampoco frena.
  await db.query("drop schema net cascade");
  const id2 = await nuevaReserva("Sin pg_net", "2026-12-14", "22:30");
  assert.ok(id2);
  assert.ok(await eventoDe(id2, "reserva_creada"));
});
