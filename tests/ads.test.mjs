// Tests de Ads (publicidad emergente de la portada): vigencia, interruptores, permisos, Cambios y el documento aislado.
// Uso: npm test (necesita un Postgres local; ver README → "Tests").
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { avisosAd, documentoAd, SANDBOX_AD } from "../lib/ads.ts";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_ads_" + process.pid;
const sql = (archivo) => readFileSync(new URL(archivo, import.meta.url), "utf8");
let db;
const socio = { email: "ana@club.com" }, empleado = { email: "beto@club.com" }, cliente = { email: "cli@x.com" };

// Con todas las migraciones, en orden (así se prueba también la nueva), y schema.sql encima.
before(async () => {
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`create database ${DB}`);
  await admin.end();
  db = new pg.Client({ connectionString: BASE.replace(/\/[^/]*$/, "/" + DB) });
  await db.connect();
  await db.query(sql("./supabase_stub.sql"));
  for (const f of readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((x) => x.endsWith(".sql")).sort()) await db.query(sql(`../supabase/migrations/${f}`));
  await db.query("insert into admins (email, nombre, rol) values ('ana@club.com', 'Ana', 'socio'), ('beto@club.com', 'Beto', 'empleado')");
});
after(async () => {
  await db?.end();
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`drop database if exists ${DB}`);
  await admin.end();
});
beforeEach(async () => {
  await db.query("delete from ads");
  await db.query("update configuracion set ads_activos = true");
  await db.query("delete from cambios");
});

// quien = null: visitante sin sesión (anon).
async function como(quien, consulta, params = []) {
  await db.query("begin");
  try {
    await db.query(`set local role ${quien ? "authenticated" : "anon"}`);
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(quien ? { sub: randomUUID(), email: quien.email, role: "authenticated" } : { role: "anon" })]);
    const r = await db.query(consulta, params);
    await db.query("commit");
    return r.rows[0] ? Object.values(r.rows[0])[0] : null;
  } catch (e) { await db.query("rollback"); throw e; }
}
const dia = async (n) => (await db.query("select (hoy_ar() + $1::int)::text d", [n])).rows[0].d;
// desde y hasta: días respecto de hoy (hasta null = sin vencimiento).
async function crear(desde, hasta, mas = {}, quien = socio) {
  return como(quien, "select admin_guardar_ad($1)", [{ nombre: "Paletas Pérez", codigo: "<b>Hola</b>", desde: await dia(desde), hasta: hasta === null ? "" : await dia(hasta), ...mas }]);
}
const vigente = (quien = null) => como(quien, "select ad_vigente()");

test("el interruptor general viene apagado y manda sobre todo", async () => {
  const porDefecto = await db.query("select column_default from information_schema.columns where table_name = 'configuracion' and column_name = 'ads_activos'");
  assert.equal(porDefecto.rows[0].column_default, "false");
  await crear(0, null);
  assert.ok(await vigente());
  await como(socio, "select admin_ads_activos(false)");
  assert.equal(await vigente(), null);
  await como(socio, "select admin_ads_activos(true)");
  assert.ok(await vigente());
});

test("fechas inclusive: primer y último día sí; día anterior y posterior no; sin fecha de fin sigue", async () => {
  for (const [desde, hasta, se, que] of [
    [0, 5, true, "primer día"], [-5, 0, true, "último día"], [0, 0, true, "un solo día"],
    [1, 5, false, "día anterior al inicio"], [-5, -1, false, "día posterior al fin"],
    [-400, null, true, "sin fecha de fin"], [1, null, false, "sin fin, todavía no empezó"],
  ]) {
    await db.query("delete from ads");
    await crear(desde, hasta);
    assert.equal(!!(await vigente()), se, que);
  }
});

test("un aviso apagado no se muestra; se enciende y se apaga", async () => {
  const id = await crear(0, null, { activa: false });
  assert.equal(await vigente(), null);
  await como(socio, "select admin_encender_ad($1, true)", [id]);
  assert.equal((await vigente()).id, id);
  await como(socio, "select admin_encender_ad($1, false)", [id]);
  assert.equal(await vigente(), null);
});

test("varios vigentes: uno solo, al azar entre los vigentes, y sin datos internos", async () => {
  const a = await crear(0, null), b = await crear(-1, 1);
  await crear(1, 2); await crear(-3, -1); await crear(0, null, { activa: false });
  const vistos = new Set();
  for (let i = 0; i < 60; i++) {
    const v = await vigente();
    assert.deepEqual(Object.keys(v).sort(), ["codigo", "formato", "frecuencia", "hoy", "id"]);
    vistos.add(v.id);
  }
  assert.deepEqual([...vistos].sort(), [a, b].sort());
});

test("permisos: sólo los socios administran; el público y los empleados ven sólo ad_vigente", async () => {
  const id = await crear(0, null);
  const llamadas = [["select admin_ads()"], ["select admin_guardar_ad($1)", [{ nombre: "x", codigo: "x", desde: "2026-01-01" }]],
    ["select admin_encender_ad($1, false)", [id]], ["select admin_borrar_ad($1)", [id]], ["select admin_ads_activos(false)"]];
  for (const quien of [cliente, empleado]) {
    for (const [q, p] of llamadas) await assert.rejects(como(quien, q, p), /sólo un socio/);
    assert.equal(await como(quien, "select count(*)::int from ads"), 0);
    await assert.rejects(como(quien, "insert into ads (nombre, codigo, desde) values ('x', 'x', current_date)"), /row-level security/);
    assert.ok(await vigente(quien));
  }
  for (const [q, p] of llamadas) await assert.rejects(como(null, q, p), /permission denied/);
  await assert.rejects(como(null, "select count(*) from ads"), /permission denied/);
  assert.equal((await como(socio, "select admin_ads()")).ads.length, 1);
  await como(socio, "select admin_borrar_ad($1)", [id]);
  assert.equal(await vigente(), null);
});

test("validaciones: fechas al revés, código vacío o de más de 50.000", async () => {
  await assert.rejects(crear(2, 1), /no puede ser anterior/);
  await assert.rejects(crear(0, 1, { codigo: "  " }), /Pegá el código/);
  await assert.rejects(crear(0, 1, { codigo: "a".repeat(50001) }), /demasiado largo/);
  await crear(0, 1, { codigo: "a".repeat(50000) });
});

test("estado de cada publicidad en el panel", async () => {
  for (const [d, h, m] of [[0, null], [2, null], [-3, -1], [0, 1, { activa: false }]]) await crear(d, h, m);
  assert.deepEqual((await como(socio, "select admin_ads()")).ads.map((x) => x.estado), ["activa", "programada", "apagada", "vencida"]);
});

test("Cambios: anota alta, cambio y baja, sin guardar nunca el código", async () => {
  const id = await crear(0, null, { codigo: "SECRETO-1" });
  await crear(0, null, { id, codigo: "SECRETO-2", nombre: "Otro" });
  await crear(0, null, { id, codigo: "SECRETO-2", nombre: "Otro" }); // sin cambios: no se anota
  await como(socio, "select admin_ads_activos(false)");
  await como(socio, "select admin_borrar_ad($1)", [id]);
  const filas = (await db.query("select tabla, operacion, referencia, quien, detalle from cambios order by id")).rows;
  assert.deepEqual(filas.map((f) => [f.tabla, f.operacion]), [["ads", "alta"], ["ads", "cambio"], ["configuracion", "cambio"], ["ads", "baja"]]);
  assert.ok(!JSON.stringify(filas).includes("SECRETO"));
  assert.deepEqual(filas[1].detalle, { nombre: { antes: "Paletas Pérez", despues: "Otro" }, codigo_anuncio: { antes: "anterior", despues: "cambiado" } });
  assert.equal(filas[0].referencia, "Paletas Pérez");
  assert.equal(filas[0].quien, "ana@club.com");
});

test("la migración y schema.sql se pueden volver a correr y dejan lo mismo", async () => {
  await crear(0, null);
  const def = async () => (await db.query("select string_agg(pg_get_functiondef(p.oid), '' order by proname) d from pg_proc p where pronamespace = 'public'::regnamespace and (proname like '%ad\\_%' or proname like '%ads%' or proname = 'registrar_cambio')")).rows[0].d;
  const antes = await def();
  await db.query(sql("../supabase/schema.sql"));
  assert.equal(await def(), antes);
  await db.query(sql("../supabase/migrations/20261230120000_ads.sql"));
  assert.ok(await vigente());
});

test("el código se muestra aislado: sandbox sin allow-same-origin ni navegación de la página", () => {
  assert.equal(SANDBOX_AD, "allow-scripts allow-popups allow-popups-to-escape-sandbox");
  const d = documentoAd("<b>hola</b>");
  assert.ok(d.includes('<base target="_blank">') && d.includes('content="no-referrer"') && d.includes("<b>hola</b>"));
});

test("avisos al escribir: http:// y AdSense (los espacios de nombres de SVG no cuentan)", () => {
  assert.deepEqual(avisosAd('<img src="https://a.com/x.jpg"><svg xmlns="http://www.w3.org/2000/svg">'), []);
  assert.match(avisosAd('<img src="http://a.com/x.jpg">')[0], /https:\/\//);
  assert.match(avisosAd('<ins class="adsbygoogle"></ins>')[0], /Google/);
});
