// Tests de partidos ("Falta 1"): anotarse, completar, bajarse, calificar, resultado y ranking.
// Uso: npm test (necesita un Postgres local; ver README → "Tests").
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_partidos_" + process.pid;
let db;

const SOCIO = "ana@club.com";
const EMPLEADO = "beto@club.com";
const J = {}; // jugadores de prueba: nombre -> { id, email }

before(async () => {
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`create database ${DB}`);
  await admin.end();
  db = new pg.Client({ connectionString: BASE.replace(/\/[^/]*$/, "/" + DB) });
  await db.connect();
  await db.query(readFileSync(new URL("./supabase_stub.sql", import.meta.url), "utf8"));
  await db.query(readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8"));
  await db.query(`insert into admins (email, nombre, rol) values ('${SOCIO}', 'Ana', 'socio'), ('${EMPLEADO}', 'Beto', 'empleado')`);
});

after(async () => {
  await db?.end();
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`drop database if exists ${DB}`);
  await admin.end();
});

// Ejecuta como un usuario logueado (o anónimo si quien = null) y devuelve el primer valor.
async function como(quien, sql, params = [], metadata = {}) {
  const claims = quien
    ? { sub: quien.id ?? randomUUID(), email: quien.email, role: "authenticated", user_metadata: metadata }
    : { role: "anon" };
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
const socio = { email: SOCIO };
const empleado = { email: EMPLEADO };

async function nuevoJugador(nombre, nivel, sexo = "hombre") {
  const j = { id: randomUUID(), email: `${nombre.toLowerCase()}@mail.com` };
  J[nombre] = j;
  await como(j, "select guardar_perfil($1, $2, $3, $4)", [`${nombre} Prueba`, "11 4000-" + String(1000 + Object.keys(J).length), nivel, sexo]);
  return j;
}

// Primer turno libre de pasado mañana (o el n-ésimo)
async function turnoLibre(n = 0, dias = 2) {
  const r = await db.query(
    "select inicio from turnos_del_dia(hoy_ar() + $1::int) where estado = 'libre' order by inicio offset $2 limit 1", [dias, n]);
  return r.rows[0].inicio;
}
const estadoReserva = async (codigo) =>
  (await db.query("select r.estado, r.vence_at from partidos p join reservas r on r.id = p.reserva_id where p.codigo = $1", [codigo])).rows[0];
// Mueve el partido en el tiempo (como superusuario): horas desde ahora hasta el inicio
async function moverA(codigo, horas) {
  await db.query(
    `update reservas set inicio = now() + make_interval(mins => ($2 * 60)::int),
                         fin = now() + make_interval(mins => ($2 * 60 + 90)::int)
      where id = (select reserva_id from partidos where codigo = $1)`, [codigo, horas]);
}

test("perfil: se crea solo con los datos de la cuenta, y valida el nivel", async () => {
  const u = { id: randomUUID(), email: "meta@mail.com" };
  const p = await como(u, "select mi_perfil()", [], { nombre: "Meta Datos", celular: "011 15 4444-5555", nivel: "6" });
  assert.equal(p.nivel, 6);
  assert.equal(p.celular, "1144445555");
  assert.equal(p.nivel_verificado, null);
  await assert.rejects(como(u, "select guardar_perfil('Meta', '1144445555', 10)"), /categoría/);
  assert.equal(await como({ id: randomUUID(), email: "x@mail.com" }, "select mi_perfil()"), null);
  assert.equal(await como(null, "select mi_perfil()").catch((e) => e.message), "permission denied for function mi_perfil");
});

test("crear, anotarse hasta 4 y confirmar el turno", async () => {
  for (const [n, nivel] of [["Juan", 5], ["Pedro", 5], ["Lucas", 6], ["Mati", 6], ["Nico", 5], ["Crack", 2]]) await nuevoJugador(n, nivel);
  const inicio = await turnoLibre();
  await assert.rejects(como(null, "select crear_partido($1)", [inicio]), /permission denied/);
  const codigo = await como(J.Juan, "select crear_partido($1, 4, 6, 'Partido tranqui')", [inicio]);
  assert.match(codigo, /^[0-9a-f]{8}$/);

  // El turno queda tomado (no se puede reservar encima)
  const t = (await db.query("select estado from turnos_del_dia(hoy_ar() + 2) where inicio = $1", [inicio])).rows[0];
  assert.equal(t.estado, "pendiente");
  await assert.rejects(como(J.Pedro, "select crear_partido($1)", [inicio]), /no está libre/);

  let v = await como(null, "select ver_partido($1)", [codigo]);
  assert.equal(v.estado, "abierto");
  assert.equal(v.jugadores.length, 1);
  assert.equal(v.jugadores[0].nombre, "Juan P.");
  assert.equal(v.jugadores[0].celular, null, "el público no ve celulares");
  assert.equal(v.hay_lugar, true);

  // Categoría fuera de rango
  await assert.rejects(como(J.Crack, "select anotarse_partido($1)", [codigo]), /categorías de 6ta a 4ta y tu categoría es 2da/);

  await como(J.Pedro, "select anotarse_partido($1)", [codigo]);
  await assert.rejects(como(J.Pedro, "select anotarse_partido($1)", [codigo]), /Ya estás anotado/);
  await como(J.Lucas, "select anotarse_partido($1, 2)", [codigo]);
  await assert.rejects(como(J.Mati, "select anotarse_partido($1, 1)", [codigo]), /pareja ya está completa/);
  v = await como(J.Mati, "select anotarse_partido($1)", [codigo]);
  assert.equal(v.estado, "confirmado");
  assert.deepEqual(v.jugadores.map((j) => j.equipo), [1, 1, 2, 2]);
  assert.equal((await estadoReserva(codigo)).estado, "confirmada");
  await assert.rejects(como(J.Nico, "select anotarse_partido($1)", [codigo]), /ya está completo/);

  // Ya no figura entre los que buscan jugadores
  const abiertos = await como(null, "select partidos_abiertos()");
  assert.ok(!abiertos.some((p) => p.codigo === codigo));

  // Eventos para el futuro bot de WhatsApp
  const ev = (await db.query("select tipo from eventos order by id")).rows.map((r) => r.tipo);
  assert.ok(ev.includes("partido_creado") && ev.includes("partido_anotado") && ev.includes("reserva_confirmada"));
});

test("bajarse: completo hasta 4 h antes; incompleto siempre; vacío se cancela", async () => {
  const codigo = await como(J.Juan, "select crear_partido($1)", [await turnoLibre(1)]);
  for (const n of ["Pedro", "Lucas", "Mati"]) await como(J[n], "select anotarse_partido($1)", [codigo]);
  assert.equal((await estadoReserva(codigo)).estado, "confirmada");

  // Faltan más de 4 h: se puede bajar y vuelve a buscar jugadores
  let v = await como(J.Mati, "select bajarse_partido($1)", [codigo]);
  assert.equal(v.estado, "abierto");
  const r = await estadoReserva(codigo);
  assert.equal(r.estado, "pendiente");
  assert.ok(r.vence_at, "vuelve a tener vencimiento");
  await como(J.Nico, "select anotarse_partido($1)", [codigo]);

  // Faltan 3 h y está completo: no se puede
  await moverA(codigo, 3);
  v = await como(J.Nico, "select ver_partido($1)", [codigo]);
  assert.equal(v.yo.puede_bajarse, false);
  await assert.rejects(como(J.Nico, "select bajarse_partido($1)", [codigo]), /menos de 4 horas/);

  // El club sí puede sacarlo
  const p = (await db.query("select id from partidos where codigo = $1", [codigo])).rows[0];
  await como(empleado, "select admin_partido_quitar($1, $2)", [p.id, J.Nico.id]);

  // Incompleto: se puede bajar aunque falten 3 h
  await como(J.Lucas, "select bajarse_partido($1)", [codigo]);
  await como(J.Pedro, "select bajarse_partido($1)", [codigo]);
  await como(J.Juan, "select bajarse_partido($1)", [codigo]);
  assert.equal((await estadoReserva(codigo)).estado, "cancelada", "sin jugadores se libera el turno");
  v = await como(null, "select ver_partido($1)", [codigo]);
  assert.equal(v.estado, "cancelado");
});

test("si no se completa, el turno se libera antes de empezar", async () => {
  const codigo = await como(J.Pedro, "select crear_partido($1)", [await turnoLibre(2)]);
  await moverA(codigo, 1);
  await db.query("update reservas set vence_at = now() - interval '1 minute' where id = (select reserva_id from partidos where codigo = $1)", [codigo]);
  await db.query("select vencer_pendientes()");
  assert.equal((await estadoReserva(codigo)).estado, "vencida");
  const v = await como(J.Pedro, "select ver_partido($1)", [codigo]);
  assert.equal(v.estado, "sin_completar");
  assert.equal(v.yo.puede_bajarse, false);
  await assert.rejects(como(J.Nico, "select anotarse_partido($1)", [codigo]), /ya no está disponible/);
});

test("calificaciones secretas, nivel verificado, resultado y ranking", async () => {
  const codigo = await como(J.Juan, "select crear_partido($1)", [await turnoLibre(3)]);
  for (const n of ["Pedro", "Lucas", "Mati"]) await como(J[n], "select anotarse_partido($1)", [codigo]);

  // Antes de jugar no se califica ni se carga resultado
  await assert.rejects(como(J.Juan, "select calificar_jugadores($1, $2)", [codigo, JSON.stringify([{ user_id: J.Pedro.id, nivel: 5 }])]), /cuando termina/);
  await assert.rejects(como(J.Juan, "select cargar_resultado($1, '[[6,4],[6,4]]')", [codigo]), /todavía no empezó/);

  await moverA(codigo, -3); // ya se jugó

  // Los otros 3 califican a Juan (declaró 5ta): 4ta, 4ta, 6ta -> mediana 4ta
  const califs = { Pedro: 4, Lucas: 4, Mati: 6 };
  for (const [n, nivel] of Object.entries(califs)) {
    await como(J[n], "select calificar_jugadores($1, $2)", [codigo, JSON.stringify([{ user_id: J.Juan.id, nivel }])]);
  }
  await assert.rejects(como(J.Juan, "select calificar_jugadores($1, $2)", [codigo, JSON.stringify([{ user_id: J.Juan.id, nivel: 1 }])]), /a vos mismo/);
  await assert.rejects(como(J.Nico, "select calificar_jugadores($1, $2)", [codigo, JSON.stringify([{ user_id: J.Juan.id, nivel: 1 }])]), /Sólo califican/);

  const perfil = await como(J.Juan, "select mi_perfil()");
  assert.equal(perfil.nivel, 5);
  assert.equal(perfil.nivel_verificado, 4);
  assert.equal(perfil.calificaciones, 3);

  // Juan no ve cómo lo calificaron (sólo ve las que él dio)
  const vj = await como(J.Juan, "select ver_partido($1)", [codigo]);
  assert.deepEqual(vj.yo.calificaciones, {});
  assert.equal(vj.yo.puede_calificar, true);
  const vp = await como(J.Pedro, "select ver_partido($1)", [codigo]);
  assert.deepEqual(vp.yo.calificaciones, { [J.Juan.id]: 4 });
  assert.equal(vp.jugadores.find((j) => j.user_id === J.Juan.id).nivel, 4);
  assert.equal(vp.jugadores.find((j) => j.user_id === J.Juan.id).verificado, true);
  // Nadie puede leer la tabla de calificaciones directamente
  // (sin permiso sobre la tabla, o con permiso pero sin ninguna fila visible por RLS)
  const leidas = await como(J.Juan, "select count(*) from calificaciones").catch((e) => e.message);
  assert.ok(/permission denied/.test(String(leidas)) || Number(leidas) === 0);

  // Resultado: con ganador, de los jugadores o del club
  await assert.rejects(como(J.Juan, "select cargar_resultado($1, '[[6,4],[4,6]]')", [codigo]), /ganador/);
  await assert.rejects(como(J.Juan, "select cargar_resultado($1, '[[6,6]]')", [codigo]), /empatado/);
  await assert.rejects(como(J.Nico, "select cargar_resultado($1, '[[6,4],[6,4]]')", [codigo]), /Sólo los jugadores/);
  // Jugaron Juan + Lucas contra Pedro + Mati, y ganaron Juan y Lucas
  const v = await como(J.Juan, "select cargar_resultado($1, '[[6,4],[3,6],[10,8]]', $2)", [codigo, [J.Juan.id, J.Lucas.id]]);
  assert.equal(v.ganador, 1);
  assert.equal(v.estado, "jugado");

  // Otro partido que ganan Pedro y Mati 6-0 6-0, cargado por el club
  const c2 = await como(J.Pedro, "select crear_partido($1)", [await turnoLibre(4)]);
  for (const n of ["Juan", "Lucas", "Mati"]) await como(J[n], "select anotarse_partido($1)", [c2]);
  await moverA(c2, -27);
  await como(socio, "select cargar_resultado($1, '[[6,0],[6,0]]', $2)", [c2, [J.Pedro.id, J.Mati.id]]);

  const rk = await como(null, "select ranking()");
  const fila = (n) => rk.find((x) => x.user_id === J[n].id);
  assert.equal(rk.length, 4);
  // Pedro y Mati: 1 ganado + 1 perdido = 4 pts; Juan y Lucas igual; desempata diferencia de sets/games
  assert.deepEqual([fila("Pedro").puntos, fila("Pedro").pj, fila("Pedro").pg], [4, 2, 1]);
  assert.equal(fila("Juan").sets_g, 2);
  assert.equal(fila("Juan").sets_p, 3);
  assert.equal(rk[0].user_id === J.Pedro.id || rk[0].user_id === J.Mati.id, true, "mejor diferencia de sets arriba");
  const quintas = await como(null, "select ranking(5)");
  assert.ok(quintas.every((x) => x.nivel === 5));
  assert.ok(!quintas.some((x) => x.user_id === J.Juan.id), "Juan ya es 4ta por sus calificaciones");
});

test("panel: socios y empleados administran; los clientes no", async () => {
  const inicio = await turnoLibre(5);
  await assert.rejects(como(J.Juan, "select admin_crear_partido($1)", [inicio]), /permiso/);
  const codigo = await como(empleado, "select admin_crear_partido($1, null, null, 'Cancha abierta')", [inicio]);
  const lista = await como(empleado, "select admin_partidos(hoy_ar(), hoy_ar() + 7)");
  const p = lista.find((x) => x.codigo === codigo);
  assert.ok(p);
  assert.equal(p.jugadores.length, 0);

  // El club anota sin controlar categoría
  await como(empleado, "select admin_partido_agregar($1, $2)", [p.id, J.Crack.id]);
  const conCelular = (await como(socio, "select admin_partidos(hoy_ar(), hoy_ar() + 7)")).find((x) => x.codigo === codigo);
  assert.equal(conCelular.jugadores[0].nombre, "Crack Prueba");
  assert.ok(conCelular.jugadores[0].celular);

  // Cancelar desde el panel libera el turno
  await como(empleado, "select admin_cancelar($1)", [p.reserva_id]);
  assert.equal((await como(null, "select ver_partido($1)", [codigo])).estado, "cancelado");
  const t = (await db.query("select estado from turnos_del_dia(hoy_ar() + 2) where inicio = $1", [inicio])).rows[0];
  assert.equal(t.estado, "libre");

  await assert.rejects(como(J.Juan, "select admin_jugadores()"), /permiso/);
  const js = await como(empleado, "select admin_jugadores('juan')");
  assert.equal(js.length, 1);
  assert.equal(js[0].nivel_verificado, 4);
  await como(empleado, "select admin_cambiar_nivel($1, 3)", [J.Juan.id]);
  assert.equal((await como(J.Juan, "select mi_perfil()")).nivel, 3);
});

test("estadísticas: el turno de un partido cuenta como alquilado", async () => {
  const n = await db.query("select count(*)::int n from v_turnos where tipo = 'partido' and alquilado");
  assert.ok(n.rows[0].n >= 2);
});

test("tipo de partido: indistinto, mixto, masculino o femenino", async () => {
  for (const n of ["Sofi", "Lu", "Caro"]) await nuevoJugador(n, 5, "mujer");
  await assert.rejects(como(J.Nico, "select crear_partido($1, null, null, '', 'femenino')", [await turnoLibre(6)]), /femenino/);
  const codigo = await como(J.Sofi, "select crear_partido($1, null, null, '', 'femenino')", [await turnoLibre(6)]);
  assert.equal((await como(null, "select ver_partido($1)", [codigo])).genero, "femenino");
  await assert.rejects(como(J.Nico, "select anotarse_partido($1)", [codigo]), /femenino/);
  await como(J.Lu, "select anotarse_partido($1)", [codigo]);
  await assert.rejects(como(J.Nico, "select crear_partido($1, null, null, '', 'otro')", [await turnoLibre(7)]), /indistinto, mixto, masculino o femenino/);
  const c2 = await como(J.Nico, "select crear_partido($1)", [await turnoLibre(7)]);
  assert.equal((await como(null, "select ver_partido($1)", [c2])).genero, "indistinto");

  // mixto: 2 hombres y 2 mujeres, nunca 3 y 1
  const mx = await como(J.Juan, "select crear_partido($1, null, null, '', 'mixto')", [await turnoLibre(0, 3)]);
  await como(J.Pedro, "select anotarse_partido($1)", [mx]);
  await assert.rejects(como(J.Lucas, "select anotarse_partido($1)", [mx]), /mixto y ya están los 2 lugares para hombres/);
  await assert.rejects(como(socio, "select admin_partido_agregar($1, $2)", [(await db.query("select id from partidos where codigo = $1", [mx])).rows[0].id, J.Lucas.id]), /2 lugares para hombres/);
  await como(J.Sofi, "select anotarse_partido($1)", [mx]);
  await como(J.Caro, "select anotarse_partido($1)", [mx]);
  const v = await como(null, "select ver_partido($1)", [mx]);
  assert.equal(v.estado, "confirmado");
  assert.deepEqual(v.jugadores.map((x) => x.sexo).sort(), ["hombre", "hombre", "mujer", "mujer"]);

  // sin sexo cargado no puede entrar a uno mixto; en indistinto sí
  const sin = { id: randomUUID(), email: "sin@mail.com" };
  await como(sin, "select guardar_perfil('Sin Dato', '1144440000', 5)");
  const mx2 = await como(J.Juan, "select crear_partido($1, null, null, '', 'mixto')", [await turnoLibre(1, 3)]);
  await assert.rejects(como(sin, "select anotarse_partido($1)", [mx2]), /hombre o mujer/);
  await como(sin, "select anotarse_partido($1)", [c2]);
  // guardar el perfil sin sexo no borra el que ya tenía; el club lo puede corregir
  await como(J.Sofi, "select guardar_perfil('Sofi Prueba', '1144449999', 5)");
  assert.equal((await como(J.Sofi, "select mi_perfil()")).sexo, "mujer");
  await como(socio, "select admin_cambiar_sexo($1, 'mujer')", [sin.id]);
  await como(sin, "select anotarse_partido($1)", [mx2]);
  await assert.rejects(como(J.Nico, "select admin_cambiar_sexo($1, 'hombre')", [sin.id]));
});
