// Tests de los cálculos de estadísticas, contra un Postgres de prueba.
// Uso: npm test   (necesita un Postgres local; ver README → "Tests")
// Variable opcional TEST_DATABASE_URL (por defecto postgres://postgres:postgres@localhost:5432/postgres).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import pg from "pg";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_tests_" + process.pid;
let db;

const SOCIO_A = "ana@club.com";
const EMPLEADO_B = "beto@club.com";

before(async () => {
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`create database ${DB}`);
  await admin.end();
  db = new pg.Client({ connectionString: BASE.replace(/\/[^/]*$/, "/" + DB) });
  await db.connect();
  await db.query(readFileSync(new URL("./supabase_stub.sql", import.meta.url), "utf8"));
  await db.query(readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8"));
  await cargarDatos();
});

after(async () => {
  await db?.end();
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`drop database if exists ${DB}`);
  await admin.end();
});

// Llama a una función como socio (como lo hace el panel).
async function comoSocio(sql, params = []) {
  await db.query("begin");
  try {
    await db.query("set local role authenticated");
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ email: SOCIO_A, role: "authenticated" })]);
    const r = await db.query(sql, params);
    await db.query("commit");
    return r.rows[0] ? Object.values(r.rows[0])[0] : null;
  } catch (e) {
    await db.query("rollback");
    throw e;
  }
}

// Semana de prueba: lunes 2/3/2026 a domingo 8/3/2026 (grilla 9:00–00:00 = 10 turnos por día = 70 turnos).
async function cargarDatos() {
  await db.query(`
    insert into admins (email, nombre, rol) values ('${SOCIO_A}', 'Ana', 'socio'), ('${EMPLEADO_B}', 'Beto', 'empleado');
    update configuracion set precio_base = 30000 where id = 1;

    create temp table t (n int, nombre text, celular text, fecha date, hora time, estado text, motivo text);
    insert into t values
      (1, 'Juan', '1111111111', '2026-03-02', '19:30', 'confirmada', null),
      (2, 'Juan', '1111111111', '2026-03-03', '19:30', 'confirmada', null),
      (3, 'Luz',  '2222222222', '2026-03-04', '21:00', 'confirmada', null),
      (4, 'Luz',  '2222222222', '2026-03-05', '21:00', 'confirmada', null),
      (5, 'Mario','3333333333', '2026-03-06', '18:00', 'confirmada', null),
      (6, 'Mario','3333333333', '2026-03-07', '18:00', 'confirmada', null),
      (7, 'Nora', '4444444444', '2026-03-08', '10:30', 'confirmada', null),
      (8, 'Juan', '1111111111', '2026-03-02', '21:00', 'cancelada', 'cliente'),
      (9, 'Pepe', '5555555555', '2026-03-03', '21:00', 'ausente', null);
    insert into reservas (tipo, estado, inicio, fin, nombre, celular, precio, sena, motivo, cancelada_at, cancelada_por)
    select 'cliente', estado, instante_ar(fecha, hora), instante_ar(fecha, hora) + interval '90 min', nombre, celular,
           30000, 10000, motivo,
           case when estado = 'cancelada' then instante_ar(fecha, hora) - interval '3 hours' end,
           case when estado = 'cancelada' then 'cliente' end
      from t;

    -- Bloqueos: 2 por lluvia (no cuentan como disponibles) y 1 torneo (cuenta como uso).
    insert into reservas (tipo, estado, inicio, fin, nombre, motivo) values
      ('bloqueo', 'confirmada', instante_ar('2026-03-04', '09:00'), instante_ar('2026-03-04', '10:30'), 'Lluvia', 'lluvia'),
      ('bloqueo', 'confirmada', instante_ar('2026-03-04', '10:30'), instante_ar('2026-03-04', '12:00'), 'Lluvia', 'lluvia'),
      ('bloqueo', 'confirmada', instante_ar('2026-03-08', '15:00'), instante_ar('2026-03-08', '16:30'), 'Torneo', 'torneo');
  `);

  // Pagos con fecha de cobro dentro de la semana.
  const id = async (nombre, fecha) =>
    (await db.query("select id from reservas where nombre = $1 and (inicio at time zone 'America/Argentina/Buenos_Aires')::date = $2", [nombre, fecha])).rows[0].id;
  const pago = (reserva, monto, metodo, quien, cuando) =>
    db.query("insert into pagos (reserva_id, monto, metodo, cobrado_por, creado_at) values ($1, $2, $3, $4, $5)", [reserva, monto, metodo, quien, cuando]);

  const r1 = await id("Juan", "2026-03-02");
  const r2 = await id("Juan", "2026-03-03");
  const r3 = await id("Luz", "2026-03-04");
  const r8 = (await db.query("select id from reservas where nombre = 'Juan' and estado = 'cancelada'")).rows[0].id;
  await pago(r1, 10000, "transferencia", SOCIO_A, "2026-03-02 12:00-03");
  await pago(r1, 20000, "efectivo", SOCIO_A, "2026-03-02 21:00-03");
  await pago(r2, 30000, "transferencia", SOCIO_A, "2026-03-03 10:00-03");
  await pago(r3, 10000, "efectivo", SOCIO_A, "2026-03-04 22:00-03");
  await pago(r3, 8000, "efectivo", EMPLEADO_B, "2026-03-04 22:30-03");
  await pago(r8, 10000, "transferencia", SOCIO_A, "2026-03-01 10:00-03"); // seña de la cancelada, antes del rango
  await pago(r8, -10000, "transferencia", SOCIO_A, "2026-03-02 18:00-03"); // devolución dentro del rango
  await db.query("select recalcular_cobrado(id) from reservas");

  // Venta del buffet en efectivo, gasto pagado con la caja de Ana y una liquidación de Ana.
  await db.query(`
    insert into ventas (vendido_por, metodo, total, creado_at) values ('${SOCIO_A}', 'efectivo', 5000, '2026-03-05 20:00-03');
    insert into gastos (fecha, concepto, categoria, monto, medio, pagado_por) values
      ('2026-03-05', 'Pelotas', 'insumos', 2000, 'caja', '${SOCIO_A}'),
      ('2026-03-06', 'Luz febrero', 'luz', 50000, 'cuenta', '${SOCIO_A}');
    insert into liquidaciones (persona, monto, recibido_por, creado_at) values ('${SOCIO_A}', 20000, '${SOCIO_A}', '2026-03-07 10:00-03');

    -- Costos fijos por tramos: el alquiler sube en marzo.
    insert into costos_fijos (concepto, categoria, monto, vigente_desde) values
      ('Alquiler', 'alquiler', 300000, '2026-01-01'),
      ('Alquiler', 'alquiler', 360000, '2026-03-01'),
      ('Seguro', 'otros', 60000, '2026-01-01');
  `);
}

test("v_turnos: una sola definición de turno alquilado", async () => {
  const r = (await db.query(`select estado_est, alquilado, count(*)::int n from v_turnos
                              where fecha between '2026-03-02' and '2026-03-08' group by 1, 2 order by 1`)).rows;
  assert.deepEqual(r, [
    { estado_est: "cancelada", alquilado: false, n: 1 },
    { estado_est: "jugada", alquilado: true, n: 7 },
    { estado_est: "no_presento", alquilado: false, n: 1 },
  ]);
});

test("ocupación: (alquilados + eventos) / (grilla − bloqueos por lluvia)", async () => {
  const u = await comoSocio("select est_uso('2026-03-02', '2026-03-08')");
  assert.equal(u.disponibles, 68); // 70 turnos − 2 bloqueados por lluvia
  assert.equal(u.alquilados, 7);
  assert.equal(u.eventos, 1); // torneo
  assert.equal(u.ocupados, 8);
  assert.equal(u.ocupacion, 11.8); // 8 / 68
  assert.equal(u.no_presentados, 1);
  const lunes = u.por_dia.find((d) => d.dow === 1);
  assert.deepEqual([lunes.disponibles, lunes.ocupados], [10, 1]);
  const franja1930 = u.por_franja.find((f) => f.hora === "19:30");
  assert.deepEqual([franja1930.disponibles, franja1930.ocupados], [7, 2]);
  const miercoles9 = u.mapa_calor.find((c) => c.dow === 3 && c.hora === "09:00");
  assert.equal(miercoles9.disponibles, 0); // bloqueado por lluvia
});

test("ingresos por medio de pago (con devolución y buffet)", async () => {
  const i = await comoSocio("select est_ingresos('2026-03-02', '2026-03-08', 'semana')");
  assert.equal(i.turnos_transferencia, 30000); // 10.000 + 30.000 − 10.000 devueltos
  assert.equal(i.turnos_efectivo, 38000); // 20.000 + 10.000 + 8.000
  assert.equal(i.ventas_efectivo, 5000);
  assert.equal(i.turnos, 68000);
  assert.equal(i.ventas, 5000);
  assert.equal(i.total, 73000);
  assert.equal(i.efectivo, 43000);
  assert.equal(i.transferencia, 30000);
  assert.equal(i.serie.length, 1);
  assert.equal(i.serie[0].periodo, "2026-03-02"); // semanas de lunes a domingo
  const beto = i.por_quien.find((q) => q.quien === EMPLEADO_B);
  assert.equal(beto.efectivo, 8000);
  // Por persona sólo el efectivo: las transferencias van todas a la cuenta del club.
  const ana = i.por_quien.find((q) => q.quien === SOCIO_A);
  assert.equal(ana.efectivo, 35000); // 20.000 + 10.000 de turnos + 5.000 del buffet
  assert.equal("transferencia" in ana, false);
  assert.equal(i.por_quien.reduce((t, q) => t + q.efectivo, 0), i.efectivo);
});

test("caja por persona: efectivo cobrado − gastos con caja − liquidado", async () => {
  const caja = await comoSocio("select est_caja()");
  const ana = caja.find((c) => c.persona === SOCIO_A);
  const beto = caja.find((c) => c.persona === EMPLEADO_B);
  assert.equal(ana.cobros_turnos, 30000);
  assert.equal(ana.ventas, 5000);
  assert.equal(ana.gastos, 2000);
  assert.equal(ana.liquidado, 20000);
  assert.equal(ana.saldo, 13000); // 30.000 + 5.000 − 2.000 − 20.000
  assert.equal(beto.saldo, 8000);
});

test("costos fijos por tramos y punto de equilibrio", async () => {
  assert.equal((await db.query("select costos_fijos_mes('2026-02-15') v")).rows[0].v, 360000); // 300.000 + 60.000
  assert.equal((await db.query("select costos_fijos_mes('2026-03-20') v")).rows[0].v, 420000); // 360.000 + 60.000
  const r = await comoSocio("select est_resultado('2026-03-01', '2026-03-31')");
  // Los turnos de prueba tienen más de 90 días: se usa el precio base (30.000).
  assert.equal(r.equilibrio.costos_fijos, 420000);
  assert.equal(r.equilibrio.ingreso_promedio_turno, 30000);
  assert.equal(r.equilibrio.turnos_necesarios, 14);
  assert.equal(r.equilibrio.turnos_mes, 7);
  assert.equal(r.equilibrio.faltan, 7);
  assert.equal(r.gastos, 52000);
  assert.equal(r.gastos_por_categoria.luz, 50000);
});

test("cancelaciones y plata perdida", async () => {
  const c = await comoSocio("select est_cancelaciones('2026-03-02', '2026-03-08')");
  assert.equal(c.reservas, 9);
  assert.equal(c.cancelaciones, 1);
  assert.equal(c.menos_24h, 1);
  assert.equal(c.por_quien.cliente, 1);
  assert.equal(c.perdido_cancelaciones, 30000); // devolvió la seña: se pierde el turno entero
  assert.equal(c.no_presentados, 1);
  assert.equal(c.perdido_no_presentados, 30000); // Pepe no pagó nada
});

test("clientes: ranking, nuevos y deuda", async () => {
  const c = await comoSocio("select est_clientes('2026-03-02', '2026-03-08')");
  const juan = c.clientes.find((x) => x.cliente_id === "1111111111");
  assert.equal(juan.turnos, 2);
  assert.equal(juan.cancelados, 1);
  assert.equal(juan.pct_cancelacion, 33.3);
  assert.equal(juan.gastado, 60000);
  assert.equal(juan.deuda, 0);
  const luz = c.clientes.find((x) => x.cliente_id === "2222222222");
  assert.equal(luz.deuda, 42000); // turno 1: pagó 18.000 de 30.000 · turno 2: nada
  assert.equal(c.nuevos, 5);
  // Jugaron hace más de 30 días y no tienen nada reservado: Juan, Luz, Mario y Nora (Pepe nunca jugó).
  assert.equal(c.dejaron_de_venir.length, 4);
});

test("los empleados no pueden ver estadísticas", async () => {
  await db.query("begin");
  await db.query("set local role authenticated");
  await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ email: EMPLEADO_B })]);
  await assert.rejects(db.query("select est_resumen('2026-03-01', '2026-03-31')"), /sólo un socio/);
  await db.query("rollback");
});

test("cambiar fecha/hora: mueve la reserva con sus cobros y no pisa otras", async () => {
  const { rows: [r] } = await db.query(`
    insert into reservas (tipo, estado, inicio, fin, nombre, celular, precio, sena)
    values ('cliente', 'confirmada', instante_ar(hoy_ar() + 2, '09:00'), instante_ar(hoy_ar() + 2, '10:30'), 'Moverme', '6666666666', 30000, 10000)
    returning id, codigo`);
  await db.query("insert into pagos (reserva_id, monto, metodo, cobrado_por) values ($1, 10000, 'transferencia', $2)", [r.id, SOCIO_A]);
  await db.query("select recalcular_cobrado($1)", [r.id]);
  await db.query(`insert into reservas (tipo, estado, inicio, fin, nombre, celular, precio)
                  values ('cliente', 'confirmada', instante_ar(hoy_ar() + 2, '12:00'), instante_ar(hoy_ar() + 2, '13:30'), 'Ocupa', '7777777777', 30000)`);

  // A un turno ocupado: no.
  await assert.rejects(comoSocio("select admin_reprogramar($1, instante_ar(hoy_ar() + 2, '12:00'))", [r.id]), /no está libre/);
  // Un empleado: no.
  await db.query("begin");
  await db.query("set local role authenticated");
  await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ email: EMPLEADO_B })]);
  await assert.rejects(db.query("select admin_reprogramar($1, instante_ar(hoy_ar() + 3, '21:00'))", [r.id]), /sólo un socio/);
  await db.query("rollback");

  // A un turno libre: sí, con el mismo código y lo cobrado.
  await comoSocio("select admin_reprogramar($1, instante_ar(hoy_ar() + 3, '21:00'))", [r.id]);
  const { rows: [m] } = await db.query(`select codigo, cobrado, precio, to_char(inicio at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI') hora,
                                               inicio_original = instante_ar(hoy_ar() + 2, '09:00') guardo_original
                                          from reservas where id = $1`, [r.id]);
  assert.equal(m.codigo, r.codigo);
  assert.equal(m.cobrado, 10000);
  assert.equal(m.precio, 30000); // mantiene el precio salvo que se pida el del nuevo horario
  assert.equal(m.hora, "21:00");
  assert.equal(m.guardo_original, true);
  const evento = await db.query("select count(*)::int n from eventos where tipo = 'reserva_reprogramada' and reserva_id = $1", [r.id]);
  assert.equal(evento.rows[0].n, 1);
});

test("cambiar fecha/hora de un turno fijo: no se vuelve a crear en el horario original", async () => {
  const dia = (await db.query("select extract(dow from hoy_ar() + 7)::int d")).rows[0].d;
  await db.query(`insert into turnos_fijos (dia, hora, nombre, celular, desde) values ($1, '15:00', 'Fijo Mover', '8888888888', hoy_ar())`, [dia]);
  await db.query("select generar_fijos(10)");
  const { rows: [f] } = await db.query("select id from reservas where nombre = 'Fijo Mover' and inicio = instante_ar(hoy_ar() + 7, '15:00')");
  await comoSocio("select admin_reprogramar($1, instante_ar(hoy_ar() + 7, '16:30'))", [f.id]);
  await db.query("select generar_fijos(10)");
  const { rows: [c] } = await db.query(`select count(*)::int n from reservas where nombre = 'Fijo Mover'
                                          and (inicio at time zone 'America/Argentina/Buenos_Aires')::date = hoy_ar() + 7`);
  assert.equal(c.n, 1); // sólo la movida (16:30), no se regeneró la de las 15:00
});

test("precio de costo: ganancia del buffet y los empleados no lo ven", async () => {
  const rubroBebidas = (await db.query("select id from rubros where nombre = 'Bebidas' and padre_id is null")).rows[0].id;
  const id = await comoSocio(`select admin_guardar_producto('{"nombre":"Agua test","rubro_id":"${rubroBebidas}","precio":2000,"costo":800,"stock_inicial":10}')`);
  await comoSocio("select admin_vender(jsonb_build_array(jsonb_build_object('producto_id', $1::text, 'cantidad', 3)), 'efectivo')", [id]);
  const hoy = (await db.query("select extract(year from hoy_ar())::int a, extract(month from hoy_ar())::int m")).rows[0];
  const r = await comoSocio("select admin_resumen_ventas($1, $2)", [hoy.a, hoy.m]);
  assert.equal(r.costo, 2400); // 3 × 800
  assert.equal(r.ganancia, 3600); // 3 × (2.000 − 800)
  assert.equal(r.valor_stock, 5600); // quedan 7 × 800
  // Si después cambia el costo, la ganancia de esa venta no cambia (se guardó el costo del momento).
  await comoSocio(`select admin_guardar_producto(jsonb_build_object('id', $1::text, 'nombre', 'Agua test', 'rubro_id', $2::text, 'precio', 2000, 'costo', 1500))`, [id, rubroBebidas]);
  assert.equal((await comoSocio("select admin_resumen_ventas($1, $2)", [hoy.a, hoy.m])).ganancia, 3600);
  // Empleados: ven el producto pero no el costo.
  await db.query("begin");
  await db.query("set local role authenticated");
  await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ email: EMPLEADO_B })]);
  const { rows: [{ v }] } = await db.query("select admin_productos() v");
  await db.query("rollback");
  const agua = v.find((p) => p.nombre === "Agua test");
  assert.equal(agua.precio, 2000);
  assert.equal("costo" in agua, false);
});

test("seña en garantía de turnos fijos: no se descuenta del turno, se usa si no vino, pasa por la caja", async () => {
  const dia = (await db.query("select extract(dow from hoy_ar() + 3)::int d")).rows[0].d;
  const { rows: [f] } = await db.query(
    "insert into turnos_fijos (dia, hora, nombre, celular, desde, sena) values ($1, '10:30', 'Fijo Seña', '9999999999', hoy_ar(), 10000) returning id", [dia]);
  await db.query("select generar_fijos(10)");
  const cajaAntes = (await comoSocio("select est_caja()")).find((c) => c.persona === SOCIO_A).saldo;

  // Deja la seña en efectivo: queda en garantía y entra en la caja de quien la cobró, pero no es ingreso.
  await comoSocio("select admin_sena_fijo($1, 'cobro', 10000, 'efectivo')", [f.id]);
  assert.equal(await comoSocio("select sena_fijo_saldo($1)", [f.id]), 10000);
  const ana = (await comoSocio("select est_caja()")).find((c) => c.persona === SOCIO_A);
  assert.equal(ana.saldo - cajaAntes, 10000);
  assert.equal(ana.senas_fijos >= 10000, true);

  // El turno de esta semana se cobra completo: la seña no se descuenta.
  const { rows: [r] } = await db.query("select id, precio, cobrado, sena from reservas where turno_fijo_id = $1 order by inicio limit 1", [f.id]);
  assert.equal(r.cobrado, 0);
  assert.equal(r.sena, 0);
  const { rows: [{ reserva_en: turno }] } = await db.query("select reserva_en(inicio, fin) from reservas where id = $1", [r.id]); // interna: sólo la usan las funciones del panel
  assert.equal(turno.sena_fijo, 10000);

  // No vino: se cobra el turno con la seña (hasta lo que falte) y el fijo queda con seña a reponer.
  await db.query("update reservas set inicio = now() - interval '2 hours', fin = now() - interval '30 minutes' where id = $1", [r.id]);
  assert.equal(await comoSocio("select admin_usar_sena_fijo($1)", [r.id]), 10000);
  await comoSocio("select admin_marcar_ausente($1)", [r.id]);
  const usado = (await db.query("select cobrado, estado from reservas where id = $1", [r.id])).rows[0];
  assert.deepEqual([usado.cobrado, usado.estado], [10000, "ausente"]);
  assert.equal(await comoSocio("select sena_fijo_saldo($1)", [f.id]), 0);
  // Usar la seña no vuelve a sumar en la caja (la plata ya había entrado).
  assert.equal((await comoSocio("select est_caja()")).find((c) => c.persona === SOCIO_A).saldo - cajaAntes, 10000);

  // Repone la seña y al darse de baja se la devolvemos por transferencia.
  await comoSocio("select admin_sena_fijo($1, 'cobro', 10000, 'transferencia')", [f.id]);
  await comoSocio("select admin_sena_fijo($1, 'devolucion', 10000, 'transferencia')", [f.id]);
  assert.equal(await comoSocio("select sena_fijo_saldo($1)", [f.id]), 0);
  await assert.rejects(comoSocio("select admin_sena_fijo($1, 'devolucion', 1, 'transferencia')", [f.id]), /más de lo que tiene/);

  // Un empleado puede registrar que dejó la seña, pero no devolverla.
  await db.query("begin");
  await db.query("set local role authenticated");
  await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ email: EMPLEADO_B })]);
  await db.query("select admin_sena_fijo($1, 'cobro', 10000, 'efectivo')", [f.id]);
  await assert.rejects(db.query("select admin_sena_fijo($1, 'devolucion', 10000, 'efectivo')", [f.id]), /sólo un socio/);
  await db.query("rollback");
});

test("turno fijo con varios días (martes y jueves 19:30) y una sola seña", async () => {
  // (Ningún otro test usa martes/jueves 19:30, así que no hay conflictos sea cual sea el día en que se corra.)
  const r = await comoSocio(`select admin_guardar_fijo('{"nombre":"Mauro","celular":"1123456789","sena":10000,
    "horarios":[{"dia":2,"hora":"19:30"},{"dia":4,"hora":"19:30"}]}')`);
  assert.equal(r.conflictos.length, 0);
  const fijos = await comoSocio("select admin_fijos()");
  const mauro = fijos.find((f) => f.nombre === "Mauro");
  assert.deepEqual(mauro.horarios, [{ dia: 2, hora: "19:30" }, { dia: 4, hora: "19:30" }]);
  const dias = (await db.query(`select distinct extract(dow from inicio at time zone 'America/Argentina/Buenos_Aires')::int d
                                  from reservas where turno_fijo_id = $1 order by 1`, [mauro.id])).rows.map((x) => x.d);
  assert.deepEqual(dias, [2, 4]);
  // Una sola seña para los dos días.
  await comoSocio("select admin_sena_fijo($1, 'cobro', 10000, 'transferencia')", [mauro.id]);
  assert.equal(await comoSocio("select sena_fijo_saldo($1)", [mauro.id]), 10000);
  // Si deja los jueves, se borran los jueves futuros sin cobrar y la seña sigue.
  await comoSocio(`select admin_guardar_fijo(jsonb_build_object('id', $1::text, 'nombre', 'Mauro', 'celular', '1123456789',
    'horarios', '[{"dia":2,"hora":"19:30"}]'::jsonb))`, [mauro.id]);
  const quedan = (await db.query(`select distinct extract(dow from inicio at time zone 'America/Argentina/Buenos_Aires')::int d
                                    from reservas where turno_fijo_id = $1 and inicio > now()`, [mauro.id])).rows.map((x) => x.d);
  assert.deepEqual(quedan, [2]);
  assert.equal(await comoSocio("select sena_fijo_saldo($1)", [mauro.id]), 10000);
});

test("rendir el efectivo: a la cuenta (pendiente hasta que un socio confirma) o a un socio (pasa a su caja)", async () => {
  const comoEmpleado = async (sql, params = []) => {
    await db.query("begin");
    try {
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ email: EMPLEADO_B })]);
      const r = await db.query(sql, params);
      await db.query("commit");
      return r.rows[0] ? Object.values(r.rows[0])[0] : null;
    } catch (e) { await db.query("rollback"); throw e; }
  };
  const caja = async (quien) => (await comoSocio("select est_caja()")).find((c) => c.persona === quien);
  const betoAntes = (await caja(EMPLEADO_B)).saldo; // tiene 8.000 cobrados en efectivo
  const anaAntes = (await caja(SOCIO_A)).saldo;

  // El empleado avisa que transfirió 5.000 a la cuenta: queda pendiente, todavía no baja su caja.
  assert.equal((await comoEmpleado("select rendir_efectivo(5000, 'cuenta', null, 'comprobante 123')")).estado, "pendiente");
  let beto = await caja(EMPLEADO_B);
  assert.equal(beto.saldo, betoAntes);
  assert.equal(beto.pendiente_confirmar, 5000);
  // Un socio confirma que llegó: baja de su caja.
  const { rows: [pend] } = await db.query("select id from liquidaciones where persona = $1 and estado = 'pendiente'", [EMPLEADO_B]);
  await comoSocio("select admin_confirmar_rendicion($1)", [pend.id]);
  beto = await caja(EMPLEADO_B);
  assert.equal(beto.saldo, betoAntes - 5000);
  assert.equal(beto.pendiente_confirmar, 0);

  // Le da 3.000 a Ana (socia): pendiente hasta que Ana confirme; después pasa a la caja de Ana.
  await comoEmpleado(`select rendir_efectivo(3000, 'socio', '${SOCIO_A}')`);
  const { rows: [aAna] } = await db.query("select id from liquidaciones where persona = $1 and estado = 'pendiente'", [EMPLEADO_B]);
  await comoSocio("select admin_confirmar_rendicion($1)", [aAna.id]);
  assert.equal((await caja(EMPLEADO_B)).saldo, betoAntes - 8000);
  assert.equal((await caja(SOCIO_A)).saldo, anaAntes + 3000);
  assert.equal((await caja(SOCIO_A)).recibido, 3000);

  // Ana (socia) transfiere a la cuenta: queda confirmado al instante.
  assert.equal((await comoSocio("select rendir_efectivo(3000, 'cuenta')")).estado, "confirmada");
  assert.equal((await caja(SOCIO_A)).saldo, anaAntes);

  // Un empleado no puede confirmar rendiciones.
  await comoEmpleado("select rendir_efectivo(100, 'cuenta')");
  const { rows: [otra] } = await db.query("select id from liquidaciones where persona = $1 and estado = 'pendiente'", [EMPLEADO_B]);
  await assert.rejects(comoEmpleado("select admin_confirmar_rendicion($1)", [otra.id]), /sólo un socio/);
  // Pero puede retirar la suya mientras está pendiente.
  await comoEmpleado("select admin_rechazar_rendicion($1)", [otra.id]);
});
