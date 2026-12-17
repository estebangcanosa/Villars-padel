// Tests de rubros y subrubros de productos: migración desde las categorías fijas, alta/edición/orden/desactivar,
// nombre armado, código de barras, cupones por rubro, ventas por rubro, Cambios y permisos.
// Uso: npm test (necesita un Postgres local; ver README → "Tests").
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const DB = "villars_rubros_" + process.pid;
const MIGRACION = "20261217120000_rubros_productos.sql";
const sql = (archivo) => readFileSync(new URL(archivo, import.meta.url), "utf8");
let db;

const SOCIO = "ana@club.com";
const EMPLEADO = "beto@club.com";
const socio = { email: SOCIO };
const empleado = { email: EMPLEADO };

// Arranca desde la base como estaba antes de los rubros (todas las migraciones anteriores), con datos viejos.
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
  await db.query(`insert into productos (nombre, categoria, precio, stock, controla_stock) values
    ('Gatorade', 'bebidas', 2000, 10, true), ('Tubo Head', 'pelotas', 9000, 5, true), ('Alquiler de paleta', 'alquiler', 3000, 0, false)`);
  await db.query(`insert into cupones (nombre, tipo, valor, aplica_a, categoria) values ('Bebida gratis', 'articulo', 1, 'ventas', 'bebidas')`);
  await db.query(`insert into cupon_codigos (codigo, cupon_id) select 'BEBIDAVIEJA', id from cupones where nombre = 'Bebida gratis'`);
});

after(async () => {
  await db?.end();
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`drop database if exists ${DB}`);
  await admin.end();
});

// Ejecuta como un usuario logueado y devuelve el primer valor.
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
const rubro = async (nombre) => (await uno("select id from rubros where nombre = $1", [nombre])).id;
const guardarRubro = (p, quien = socio) => como(quien, "select admin_guardar_rubro($1)", [p]);
const guardarProducto = (p, quien = socio) => como(quien, "select admin_guardar_producto($1)", [p]);
const vender = (items, cupon = null) => como(empleado, "select admin_vender($1, 'efectivo', '', $2)", [JSON.stringify(items), cupon]);

test("migración: las categorías pasan a rubros, sin tocar Cambios, y se puede volver a correr", async () => {
  const cambiosAntes = Number((await uno("select count(*) n from cambios")).n);
  await db.query(sql(`../supabase/migrations/${MIGRACION}`));

  const rubros = (await db.query("select nombre, orden, activo, padre_id from rubros order by orden")).rows;
  assert.deepEqual(rubros.map((r) => r.nombre), ["Bebidas", "Alimentos", "Pelotas", "Paletas", "Alquiler", "Otros"]);
  assert.ok(rubros.every((r) => r.activo && r.padre_id === null));

  const prods = (await db.query(`select p.nombre, p.articulo, p.marca, p.tamano, p.unidad, p.codigo_barras, r.nombre rubro
                                   from productos p join rubros r on r.id = p.rubro_id order by p.nombre`)).rows;
  assert.deepEqual(prods, [
    { nombre: "Alquiler de paleta", articulo: "Alquiler de paleta", marca: "", tamano: null, unidad: null, codigo_barras: null, rubro: "Alquiler" },
    { nombre: "Gatorade", articulo: "Gatorade", marca: "", tamano: null, unidad: null, codigo_barras: null, rubro: "Bebidas" },
    { nombre: "Tubo Head", articulo: "Tubo Head", marca: "", tamano: null, unidad: null, codigo_barras: null, rubro: "Pelotas" },
  ]);
  const c = await uno("select r.nombre from cupones c join rubros r on r.id = c.rubro_id where c.nombre = 'Bebida gratis'");
  assert.equal(c.nombre, "Bebidas");
  // Las columnas viejas ya no existen.
  const viejas = await uno(`select count(*)::int n from information_schema.columns
                             where table_schema = 'public' and table_name in ('productos', 'cupones') and column_name = 'categoria'`);
  assert.equal(viejas.n, 0);
  assert.equal(Number((await uno("select count(*) n from cambios")).n), cambiosAntes);

  // Idempotente: la migración y el schema.sql completo se pueden volver a correr sin duplicar ni romper nada.
  await db.query(sql(`../supabase/migrations/${MIGRACION}`));
  await db.query(sql("../supabase/schema.sql"));
  assert.equal((await uno("select count(*)::int n from rubros")).n, 6);
  assert.equal((await uno("select count(*)::int n from productos where rubro_id is null")).n, 0);

  // El cupón migrado sigue funcionando: regala la bebida.
  const gatorade = (await uno("select id from productos where nombre = 'Gatorade'")).id;
  const tubo = (await uno("select id from productos where nombre = 'Tubo Head'")).id;
  const v = await vender([{ producto_id: gatorade, cantidad: 1 }, { producto_id: tubo, cantidad: 1 }], "BEBIDAVIEJA");
  assert.equal((await uno("select descuento, total from ventas where id = $1", [v])).descuento, 2000);
});

test("schema.sql en una base nueva crea los rubros de arranque", async () => {
  const nombre = DB + "_nueva";
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`create database ${nombre}`);
  const otra = new pg.Client({ connectionString: BASE.replace(/\/[^/]*$/, "/" + nombre) });
  try {
    await otra.connect();
    await otra.query(sql("./supabase_stub.sql"));
    await otra.query(sql("../supabase/schema.sql"));
    const r = await otra.query("select nombre from rubros order by orden");
    assert.deepEqual(r.rows.map((x) => x.nombre), ["Bebidas", "Alimentos", "Pelotas", "Paletas", "Alquiler", "Otros"]);
  } finally {
    await otra.end();
    await admin.query(`drop database if exists ${nombre}`);
    await admin.end();
  }
});

test("rubros y subrubros: crear, renombrar, ordenar y un solo nivel", async () => {
  const bebidas = await rubro("Bebidas");
  const aguas = await guardarRubro({ nombre: "  Aguas  ", padre_id: bebidas });
  const gaseosas = await guardarRubro({ nombre: "Gaseosas", padre_id: bebidas });
  assert.equal((await uno("select nombre, orden from rubros where id = $1", [aguas])).nombre, "Aguas");
  assert.equal((await uno("select orden from rubros where id = $1", [gaseosas])).orden, 2);

  await assert.rejects(guardarRubro({ nombre: "aguas", padre_id: bebidas }), /Ya hay un subrubro en ese rubro que se llama "aguas"/);
  await assert.rejects(guardarRubro({ nombre: "BEBIDAS" }), /Ya hay un rubro que se llama/);
  await assert.rejects(guardarRubro({ nombre: "Minerales", padre_id: aguas }), /Elegí un rubro para el subrubro/);
  await assert.rejects(guardarRubro({ nombre: "  " }), /Poné un nombre/);
  // El mismo nombre en otro rubro sí se puede.
  await guardarRubro({ nombre: "Aguas", padre_id: await rubro("Alimentos") });
  // Tampoco se puede armar un segundo nivel por la tabla.
  await assert.rejects(db.query("update rubros set padre_id = $1 where id = $2", [aguas, gaseosas]), /no puede tener subrubros/);

  // Renombrar
  await guardarRubro({ id: gaseosas, nombre: "Gaseosas y jugos" });
  assert.equal((await uno("select nombre from rubros where id = $1", [gaseosas])).nombre, "Gaseosas y jugos");

  // Ordenar: Pelotas sube un lugar (queda antes que Alimentos).
  await como(socio, "select admin_mover_rubro($1, -1)", [await rubro("Pelotas")]);
  const orden = (await db.query("select nombre from rubros where padre_id is null order by orden")).rows.map((r) => r.nombre);
  assert.deepEqual(orden.slice(0, 3), ["Bebidas", "Pelotas", "Alimentos"]);
  await como(socio, "select admin_mover_rubro($1, -1)", [await rubro("Bebidas")]); // ya es el primero: no cambia
  assert.equal((await db.query("select nombre from rubros where padre_id is null order by orden")).rows[0].nombre, "Bebidas");
  await como(socio, "select admin_mover_rubro($1, 1)", [aguas]);
  const subs = (await db.query("select nombre from rubros where padre_id = $1 order by orden", [bebidas])).rows.map((r) => r.nombre);
  assert.deepEqual(subs, ["Gaseosas y jugos", "Aguas"]);

  // admin_rubros: cada rubro seguido de sus subrubros, en orden.
  const lista = await como(empleado, "select admin_rubros()");
  const i = lista.findIndex((r) => r.nombre === "Bebidas");
  assert.deepEqual(lista.slice(i, i + 3).map((r) => r.nombre), ["Bebidas", "Gaseosas y jugos", "Aguas"]);
});

test("desactivar: no se borran; el rubro se lleva a sus subrubros", async () => {
  const pelotas = await rubro("Pelotas");
  const head = await guardarRubro({ nombre: "Head", padre_id: pelotas });
  await guardarRubro({ id: pelotas, nombre: "Pelotas", activo: false });
  assert.equal((await uno("select activo from rubros where id = $1", [pelotas])).activo, false);
  assert.equal((await uno("select activo from rubros where id = $1", [head])).activo, false);
  await assert.rejects(guardarRubro({ id: head, nombre: "Head", activo: true }), /Primero activá el rubro Pelotas/);
  await guardarRubro({ id: pelotas, nombre: "Pelotas", activo: true });
  await guardarRubro({ id: head, nombre: "Head", activo: true });
  assert.equal((await uno("select activo from rubros where id = $1", [head])).activo, true);
  // No hay forma de borrarlos desde el panel, y los productos siguen apuntando a su rubro.
  await assert.rejects(db.query("delete from rubros where id = $1", [pelotas]), /violates foreign key/);
});

test("producto: nombre armado, nombre a mano, rubro obligatorio y código de barras único", async () => {
  const aguas = (await uno("select id from rubros where nombre = 'Aguas' and padre_id = $1", [await rubro("Bebidas")])).id;
  const id = await guardarProducto({ articulo: "Agua sin gas", marca: "Villavicencio", tamano: "500", unidad: "ml",
                                     rubro_id: aguas, precio: 1500, codigo_barras: " 7790315001234 ", stock_inicial: 24 });
  let p = await uno("select * from productos where id = $1", [id]);
  assert.equal(p.nombre, "Agua sin gas Villavicencio 500 ml");
  assert.equal(p.codigo_barras, "7790315001234");
  assert.equal(p.stock, 24);

  const id2 = await guardarProducto({ articulo: "Agua con gas", marca: "Eco", tamano: "1,5", unidad: "l", rubro_id: aguas, precio: 2000 });
  assert.equal((await uno("select nombre, tamano from productos where id = $1", [id2])).nombre, "Agua con gas Eco 1,5 l");

  // Nombre editado a mano: se respeta.
  await guardarProducto({ id, nombre: "Agua chica Villa", articulo: "Agua sin gas", marca: "Villavicencio", tamano: 500, unidad: "ml",
                          rubro_id: aguas, precio: 1600, codigo_barras: "" });
  p = await uno("select * from productos where id = $1", [id]);
  assert.equal(p.nombre, "Agua chica Villa");
  assert.equal(p.codigo_barras, null); // vacío = sin código
  assert.equal(p.precio, 1600);

  await guardarProducto({ id, nombre: "", articulo: "Agua sin gas", marca: "Villavicencio", tamano: 500, unidad: "ml",
                          rubro_id: aguas, precio: 1600, codigo_barras: "7790315001234" });
  await assert.rejects(guardarProducto({ articulo: "Otra agua", rubro_id: aguas, precio: 1000, codigo_barras: "7790315001234" }),
    /El código de barras 7790315001234 ya es de "Agua sin gas Villavicencio 500 ml"/);
  await assert.rejects(guardarProducto({ articulo: "Algo", precio: 1000 }), /Elegí el rubro/);
  await assert.rejects(guardarProducto({ rubro_id: aguas, precio: 1000 }), /Poné un nombre o el artículo/);
  await assert.rejects(guardarProducto({ articulo: "Agua", tamano: "1", rubro_id: aguas, precio: 1000 }), /Elegí la unidad/);
  await assert.rejects(guardarProducto({ articulo: "Agua", tamano: "0", unidad: "l", rubro_id: aguas, precio: 1000 }), /mayor a 0/);
});

test("cupón de un rubro vale para sus subrubros; uno de subrubro, sólo para ese", async () => {
  const bebidas = await rubro("Bebidas");
  const aguas = (await uno("select id from rubros where nombre = 'Aguas' and padre_id = $1", [bebidas])).id;
  const agua = (await uno("select id from productos where codigo_barras = '7790315001234'")).id;
  const gatorade = (await uno("select id from productos where nombre = 'Gatorade'")).id;
  const tubo = (await uno("select id from productos where nombre = 'Tubo Head'")).id;

  await como(socio, "select admin_guardar_cupon($1)", [{ nombre: "10 % bebidas", tipo: "porcentaje", valor: 10, aplica_a: "ventas", rubro_id: bebidas, codigo: "BEBIDAS10" }]);
  let v = await vender([{ producto_id: agua, cantidad: 2 }, { producto_id: tubo, cantidad: 1 }], "BEBIDAS10");
  assert.equal((await uno("select descuento from ventas where id = $1", [v])).descuento, 320); // 10 % de 2 × 1.600

  await como(socio, "select admin_guardar_cupon($1)", [{ nombre: "Agua gratis", tipo: "articulo", valor: 1, rubro_id: aguas, codigo: "AGUAGRATIS" }]);
  await assert.rejects(vender([{ producto_id: gatorade, cantidad: 1 }], "AGUAGRATIS"), /sólo para productos de Bebidas › Aguas/);
  v = await vender([{ producto_id: gatorade, cantidad: 1 }, { producto_id: agua, cantidad: 1 }], "AGUAGRATIS");
  assert.equal((await uno("select descuento from ventas where id = $1", [v])).descuento, 1600);

  const lista = await como(socio, "select admin_cupones()");
  assert.equal(lista.find((c) => c.nombre === "Agua gratis").rubro, "Bebidas › Aguas");
});

test("resumen de ventas por rubro y subrubro", async () => {
  const hoy = await uno("select extract(year from hoy_ar())::int a, extract(month from hoy_ar())::int m");
  const r = await como(socio, "select admin_resumen_ventas($1, $2)", [hoy.a, hoy.m]);
  const total = r.por_rubro.reduce((a, x) => a + x.total, 0);
  assert.equal(total, r.total);
  const aguas = r.por_rubro.find((x) => x.subrubro === "Aguas");
  assert.equal(aguas.rubro, "Bebidas");
  assert.equal(aguas.total, 2 * 1600 - 320 + 1600 - 1600); // las dos ventas con cupón
  assert.ok(r.por_rubro.find((x) => x.rubro === "Bebidas" && x.subrubro === null)); // Gatorade, directo en Bebidas
});

test("Cambios: los rubros quedan registrados, y en productos se ve el nombre del rubro", async () => {
  const altas = (await db.query("select referencia, quien from cambios where tabla = 'rubros' and operacion = 'alta' order by id")).rows;
  assert.ok(altas.some((c) => c.referencia === "Bebidas › Aguas" && c.quien === SOCIO));
  const renombre = await uno(`select detalle from cambios where tabla = 'rubros' and operacion = 'cambio'
                               and detalle ? 'nombre' order by id limit 1`);
  assert.deepEqual(renombre.detalle.nombre, { antes: "Gaseosas", despues: "Gaseosas y jugos" });
  const orden = await uno("select count(*)::int n from cambios where tabla = 'rubros' and detalle ? 'orden'");
  assert.ok(orden.n >= 2);
  const prod = await uno("select detalle from cambios where tabla = 'productos' and operacion = 'alta' order by id desc limit 1");
  assert.equal(prod.detalle.rubro_id, "Bebidas › Aguas");
});

test("permisos: los empleados venden y ven rubros, pero no editan productos ni rubros", async () => {
  const bebidas = await rubro("Bebidas");
  assert.ok((await como(empleado, "select admin_rubros()")).length > 0);
  assert.ok((await como(empleado, "select admin_productos()")).every((p) => !("costo" in p)));
  await assert.rejects(guardarRubro({ nombre: "Snacks" }, empleado), /sólo un socio/);
  await assert.rejects(guardarRubro({ id: bebidas, nombre: "Bebidas", activo: false }, empleado), /sólo un socio/);
  await assert.rejects(como(empleado, "select admin_mover_rubro($1, 1)", [bebidas]), /sólo un socio/);
  await assert.rejects(guardarProducto({ articulo: "Agua", rubro_id: bebidas, precio: 1 }, empleado), /sólo un socio/);
  // Ni directo contra la tabla.
  await assert.rejects(como(empleado, "insert into rubros (nombre) values ('Truco') returning id"), /row-level security/);
});
