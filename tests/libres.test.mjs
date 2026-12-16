// Tests de libres_por_dia(): turnos libres de cada día que se puede reservar (tira de días de la portada).
// Uso: npm test (necesita un Postgres local; ver README → "Tests").
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import pg from "pg";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_libres_" + process.pid;
let db;

before(async () => {
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`create database ${DB}`);
  await admin.end();
  db = new pg.Client({ connectionString: BASE.replace(/\/[^/]*$/, "/" + DB) });
  await db.connect();
  await db.query(readFileSync(new URL("./supabase_stub.sql", import.meta.url), "utf8"));
  await db.query(readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8"));
});

after(async () => {
  await db?.end();
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`drop database if exists ${DB}`);
  await admin.end();
});

const libres = async () => (await db.query("select fecha::text, libres, total from libres_por_dia()")).rows;
const delDia = async (dias) =>
  (await db.query("select estado from turnos_del_dia(hoy_ar() + $1::int)", [dias])).rows;

test("devuelve un día por cada día que se puede reservar, igual que turnos_del_dia", async () => {
  const dias = (await db.query("select dias_anticipacion from configuracion where id = 1")).rows[0].dias_anticipacion;
  const r = await libres();
  assert.equal(r.length, dias + 1);
  const hoy = (await db.query("select hoy_ar()::text h")).rows[0].h;
  assert.equal(r[0].fecha, hoy);
  for (let i = 0; i <= dias; i++) {
    const t = await delDia(i);
    assert.equal(r[i].libres, t.filter((x) => x.estado === "libre").length, `día ${i}`);
    assert.equal(r[i].total, t.filter((x) => x.estado !== "pasado").length, `día ${i}`);
  }
});

test("una reserva o un bloqueo restan un libre; un día cerrado da 0 y 0", async () => {
  const antes = (await libres())[2];
  const [a, b] = (await db.query(
    "select inicio, fin from turnos_del_dia(hoy_ar() + 2) where estado = 'libre' order by inicio limit 2")).rows;
  await db.query("select crear_reserva($1, 'Juan Prueba', '11 4000-1234')", [a.inicio]);
  await db.query("insert into reservas (inicio, fin, nombre, tipo, estado, precio) values ($1, $2, 'Lluvia', 'bloqueo', 'confirmada', 0)", [b.inicio, b.fin]);
  const despues = (await libres())[2];
  assert.equal(despues.libres, antes.libres - 2);
  assert.equal(despues.total, antes.total);

  await db.query("update horarios set abierto = false where dia = extract(dow from hoy_ar() + 3)");
  const cerrado = (await libres())[3];
  assert.deepEqual([cerrado.libres, cerrado.total], [0, 0]);
});

test("se puede llamar sin cuenta (anon)", async () => {
  await db.query("begin");
  await db.query("set local role anon");
  const r = await db.query("select count(*)::int n from libres_por_dia()");
  await db.query("rollback");
  assert.ok(r.rows[0].n > 0);
});
