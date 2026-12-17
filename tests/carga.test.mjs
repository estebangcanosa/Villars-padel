// Tests de la carga de productos y de mercadería por código de barras (Ventas → Productos → Escanear):
// alta con código, código único, ingreso con costo (y pack), último costo, precio que no cambia solo,
// historial de costos, Cambios, permisos y la migración sobre la base anterior.
// Uso: npm test (necesita un Postgres local; ver README → "Tests").
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_carga_" + process.pid;
const MIGRACION = "20261217150000_carga_por_codigo.sql";
const sql = (archivo) => readFileSync(new URL(archivo, import.meta.url), "utf8");
let db;
const SOCIO = "ana@club.com";
const EMPLEADO = "beto@club.com";
const socio = { email: SOCIO };
const empleado = { email: EMPLEADO };
let bebidas, agua;

// Arranca con la base de antes de esta migración (todas las anteriores) y le aplica la nueva.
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
  await db.query(`insert into admins (email, nombre, rol) values ('${SOCIO}', 'Ana', 'socio'), ('${EMPLEADO}', 'Beto', 'empleado')`);
  // Un movimiento viejo, sin costo.
  bebidas = (await db.query("select id from rubros where nombre = 'Bebidas'")).rows[0].id;
  await db.query(`insert into productos (nombre, rubro_id, precio, stock) values ('Viejo', $1, 100, 0)`, [bebidas]);
  await db.query(sql(`../supabase/migrations/${MIGRACION}`));
  await db.query(sql(`../supabase/migrations/${MIGRACION}`)); // idempotente
  await db.query(sql("../supabase/schema.sql"));               // y el schema completo encima, también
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
const uno = async (consulta, params = []) => (await db.query(consulta, params)).rows[0];
const ingresar = (quien, id, cantidad, costo, nota = "") =>
  como(quien, "select admin_ingresar_mercaderia($1, $2, $3, $4)", [id, cantidad, costo, nota]);

test("alta por código: el stock que entra queda como movimiento con su costo", async () => {
  agua = await como(socio, "select admin_guardar_producto($1)", [{
    articulo: "Agua sin gas", marca: "Villavicencio", tamano: "500", unidad: "ml", codigo_barras: "7790315001234",
    rubro_id: bebidas, precio: 2000, costo: 1200, controla_stock: true, stock_minimo: 6, stock_inicial: 24,
  }]);
  const p = await uno("select nombre, stock, costo, stock_minimo, codigo_barras from productos where id = $1", [agua]);
  assert.deepEqual(p, { nombre: "Agua sin gas Villavicencio 500 ml", stock: 24, costo: 1200, stock_minimo: 6, codigo_barras: "7790315001234" });
  const m = await uno("select cantidad, motivo, costo_unit, quien from movimientos_stock where producto_id = $1", [agua]);
  assert.deepEqual(m, { cantidad: 24, motivo: "inicial", costo_unit: 1200, quien: SOCIO });
});

test("un código no puede estar en dos productos (función y tabla)", async () => {
  await assert.rejects(como(socio, "select admin_guardar_producto($1)", [{ articulo: "Otra", codigo_barras: "7790315001234", rubro_id: bebidas, precio: 1 }]),
    /ya es de "Agua sin gas Villavicencio 500 ml"/);
  await assert.rejects(db.query("update productos set codigo_barras = '7790315001234' where nombre = 'Viejo'"), /duplicate key|unique/);
});

test("ingreso: suma stock, el costo pasa a ser el último y queda el movimiento con costo y quién", async () => {
  const r = await ingresar(socio, agua, 12, 1500, "2 packs × 6 u.");
  assert.deepEqual(r, { stock: 36, costo_anterior: 1200, costo: 1500, precio: 2000 });
  const p = await uno("select stock, costo, precio from productos where id = $1", [agua]);
  assert.deepEqual(p, { stock: 36, costo: 1500, precio: 2000 }); // el precio NO cambia solo
  const m = await uno("select cantidad, motivo, costo_unit, quien, nota from movimientos_stock where producto_id = $1 order by creado_at desc limit 1", [agua]);
  assert.deepEqual(m, { cantidad: 12, motivo: "ingreso", costo_unit: 1500, quien: SOCIO, nota: "2 packs × 6 u." });

  // Sin costo: suma stock y deja el último costo como estaba.
  const r2 = await ingresar(socio, agua, 4, null);
  assert.equal(r2.costo, 1500);
  assert.equal((await uno("select costo from productos where id = $1", [agua])).costo, 1500);

  await assert.rejects(ingresar(socio, agua, 0, 100), /cuántas unidades/);
  await assert.rejects(ingresar(socio, agua, 5, -1), /negativo/);
  const servicio = await como(socio, "select admin_guardar_producto($1)", [{ nombre: "Alquiler paleta", rubro_id: bebidas, precio: 3000, controla_stock: false }]);
  await assert.rejects(ingresar(socio, servicio, 1, 100), /no controla stock/);
});

test("actualizar sólo el precio de venta (lo ofrece la pantalla, nunca automático)", async () => {
  await como(socio, "select admin_precio_producto($1, $2)", [agua, 2500]);
  assert.equal((await uno("select precio from productos where id = $1", [agua])).precio, 2500);
  await assert.rejects(como(socio, "select admin_precio_producto($1, $2)", [agua, -5]), /precio/);
});

test("historial de costos: alta, ingresos y cambios a mano, sin repetir", async () => {
  // Cambio a mano en Editar
  await como(socio, "select admin_guardar_producto($1)", [{ id: agua, nombre: "Agua sin gas Villavicencio 500 ml", articulo: "Agua sin gas",
    marca: "Villavicencio", tamano: 500, unidad: "ml", codigo_barras: "7790315001234", rubro_id: bebidas, precio: 2500, costo: 1400 }]);
  const h = await como(socio, "select admin_historial_costos($1)", [agua]);
  assert.deepEqual(h.map((x) => [x.origen, x.costo, x.cantidad]), [
    ["edicion", 1400, null],
    ["ingreso", 1500, 12],
    ["inicial", 1200, 24],
  ]);
  assert.ok(h.every((x) => x.quien === SOCIO));
  assert.equal((await uno("select costo from productos where id = $1", [agua])).costo, 1400); // siempre el último
});

test("todo queda en Cambios: el ingreso (stock y costo), el movimiento y el precio", async () => {
  const cambios = (await db.query(`select tabla, operacion, detalle, quien from cambios
                                    where (tabla = 'productos' and registro = $1) or (tabla = 'movimientos_stock' and detalle ->> 'costo_unit' = '1500')
                                    order by id`, [agua])).rows;
  assert.ok(cambios.some((c) => c.tabla === "productos" && c.detalle.costo?.despues === 1500 && c.detalle.stock?.despues === 36 && c.quien === SOCIO));
  assert.ok(cambios.some((c) => c.tabla === "movimientos_stock" && c.operacion === "alta" && c.detalle.cantidad === 12));
  assert.ok(cambios.some((c) => c.tabla === "productos" && c.detalle.precio?.despues === 2500));
});

test("permisos: los empleados venden pero no cargan mercadería, costos ni precios", async () => {
  await assert.rejects(ingresar(empleado, agua, 1, 100), /sólo un socio/);
  await assert.rejects(como(empleado, "select admin_precio_producto($1, $2)", [agua, 1]), /sólo un socio/);
  await assert.rejects(como(empleado, "select admin_historial_costos($1)", [agua]), /sólo un socio/);
  await assert.rejects(como(empleado, "select admin_guardar_producto($1)", [{ articulo: "X", codigo_barras: "123456", rubro_id: bebidas, precio: 1 }]), /sólo un socio/);
  // Vender sí (y el escaneo en Vender usa los mismos productos).
  const venta = await como(empleado, "select admin_vender($1, 'efectivo')", [JSON.stringify([{ producto_id: agua, cantidad: 1 }])]);
  assert.ok(venta);
});
