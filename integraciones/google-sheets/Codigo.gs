/**
 * VILLARS PADEL CLUB · Planilla de Google con totales y stock
 *
 * Baja de la base de Supabase (sólo lectura) y escribe en estas pestañas:
 *   Resumen   → hoy, este mes y el mes anterior: ingresos (transferencia / efectivo / turnos / buffet),
 *               turnos, ocupación, cancelaciones, no presentados, gastos, resultado y punto de equilibrio.
 *   Mensual   → los últimos 12 meses: ingresos turnos, buffet, gastos, resultado, costos fijos.
 *   Stock     → productos del buffet/tienda con stock, aviso de reposición, costo, margen y valor del stock.
 *   Caja      → efectivo en manos de cada persona del equipo.
 *
 * Instalación: ver README → "Planilla de Google (totales y stock)".
 * Datos de acceso: Configuración del proyecto (⚙️) → Propiedades del script:
 *   SUPABASE_URL       https://xxxxxxxx.supabase.co
 *   SUPABASE_ANON_KEY  la clave "anon public" (la misma que usa Vercel)
 *   PLANILLA_EMAIL     el email de la cuenta de la planilla (agregada como socio en Equipo)
 *   PLANILLA_PASSWORD  su contraseña
 */

const ZONA = "America/Argentina/Buenos_Aires";
const FORMATO_PESOS = '"$ "#,##0;"-$ "#,##0';

/* ------------------------------ menú y actualización automática ------------------------------ */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu("Villars Padel")
    .addItem("Actualizar ahora", "actualizarTodo")
    .addItem("Actualizar sola todas las mañanas", "crearActualizacionAutomatica")
    .addItem("Dejar de actualizar sola", "borrarActualizacionAutomatica")
    .addToUi();
}

function crearActualizacionAutomatica() {
  borrarActualizacionAutomatica();
  ScriptApp.newTrigger("actualizarTodo").timeBased().everyDays(1).atHour(7).inTimezone(ZONA).create();
  avisar("Listo: la planilla se va a actualizar sola todos los días a las 7.");
}

function borrarActualizacionAutomatica() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "actualizarTodo")
    .forEach((t) => ScriptApp.deleteTrigger(t));
}

function actualizarTodo() {
  const token = ingresar();
  const hoy = fechaAR(new Date());
  const primeroMes = hoy.slice(0, 8) + "01";
  const [a, m] = hoy.split("-").map(Number);
  const primeroAnt = fechaAR(new Date(Date.UTC(a, m - 2, 1, 15)));
  const finAnt = fechaAR(new Date(Date.UTC(a, m - 1, 0, 15)));
  const hace12 = fechaAR(new Date(Date.UTC(a, m - 12, 1, 15)));

  escribirResumen(token, [
    { nombre: "Hoy", desde: hoy, hasta: hoy },
    { nombre: "Este mes", desde: primeroMes, hasta: hoy },
    { nombre: "Mes anterior", desde: primeroAnt, hasta: finAnt },
  ]);
  escribirMensual(token, hace12, hoy);
  escribirStock(token);
  escribirCaja(token);
  SpreadsheetApp.getActive().toast("Planilla actualizada " + Utilities.formatDate(new Date(), ZONA, "dd/MM HH:mm"), "Villars Padel");
}

/* ------------------------------ pestañas ------------------------------ */

function escribirResumen(token, periodos) {
  const filas = [
    ["Concepto"].concat(periodos.map((p) => p.nombre)),
    ["Desde"].concat(periodos.map((p) => p.desde)),
    ["Hasta"].concat(periodos.map((p) => p.hasta)),
  ];
  const datos = periodos.map((p) => ({
    res: rpc(token, "est_resumen", { p_desde: p.desde, p_hasta: p.hasta }),
    ing: rpc(token, "est_ingresos", { p_desde: p.desde, p_hasta: p.hasta, p_agrupar: "mes" }),
  }));
  const linea = (titulo, fn) => filas.push([titulo].concat(datos.map(fn)));
  linea("Ingresos totales", (d) => d.ing.total);
  linea("  · por transferencia (cuenta)", (d) => d.ing.transferencia);
  linea("  · en efectivo (cajas)", (d) => d.ing.efectivo);
  linea("  · de turnos", (d) => d.ing.turnos);
  linea("  · del buffet", (d) => d.ing.ventas);
  linea("Gastos", (d) => d.res.actual.gastos);
  linea("Resultado (ingresos − gastos)", (d) => d.res.actual.resultado);
  linea("Turnos alquilados", (d) => d.res.actual.turnos);
  linea("Ocupación %", (d) => d.res.actual.ocupacion / 100);
  linea("Cancelaciones", (d) => d.res.actual.cancelaciones);
  linea("No se presentaron", (d) => d.res.actual.no_presentados);
  linea("Ticket promedio", (d) => d.ing.ticket_promedio);
  linea("Deuda de clientes (total)", (d) => d.ing.deuda_total);
  linea("Comprometido (reservas futuras)", (d) => d.ing.comprometido.total);

  const eq = rpc(token, "est_resultado", { p_desde: periodos[1].desde, p_hasta: periodos[1].hasta }).equilibrio;
  filas.push(["", "", "", ""].slice(0, filas[0].length));
  filas.push(["Punto de equilibrio (este mes)"].concat(Array(filas[0].length - 1).fill("")));
  filas.push(["Costos fijos del mes", eq.costos_fijos].concat(Array(filas[0].length - 2).fill("")));
  filas.push(["Precio promedio por turno", eq.ingreso_promedio_turno].concat(Array(filas[0].length - 2).fill("")));
  filas.push(["Turnos necesarios", eq.turnos_necesarios].concat(Array(filas[0].length - 2).fill("")));
  filas.push(["Turnos del mes", eq.turnos_mes].concat(Array(filas[0].length - 2).fill("")));
  filas.push(["Faltan", eq.faltan].concat(Array(filas[0].length - 2).fill("")));

  const hoja = hojaLimpia("Resumen");
  hoja.getRange(1, 1, filas.length, filas[0].length).setValues(filas);
  const pesos = [4, 5, 6, 7, 8, 9, 10, 15, 16, 17, 20, 21];
  pesos.forEach((f) => hoja.getRange(f, 2, 1, filas[0].length - 1).setNumberFormat(FORMATO_PESOS));
  hoja.getRange(12, 2, 1, filas[0].length - 1).setNumberFormat("0.0%");
  terminar(hoja, filas[0].length);
}

function escribirMensual(token, desde, hasta) {
  const r = rpc(token, "est_resultado", { p_desde: desde, p_hasta: hasta });
  const filas = [["Mes", "Ingresos turnos", "Ingresos buffet", "Ingresos totales", "Gastos", "Resultado", "Costos fijos"]];
  r.meses.forEach((m) => filas.push([m.mes.slice(0, 7), m.turnos, m.ventas, m.ingresos, m.gastos, m.resultado, m.costos_fijos]));
  const hoja = hojaLimpia("Mensual");
  hoja.getRange(1, 1, filas.length, filas[0].length).setValues(filas);
  if (filas.length > 1) hoja.getRange(2, 2, filas.length - 1, 6).setNumberFormat(FORMATO_PESOS);
  terminar(hoja, filas[0].length);
}

function escribirStock(token) {
  const productos = rpc(token, "admin_productos", {});
  const filas = [["Producto", "Categoría", "Precio", "Stock", "Avisar con", "Estado", "Activo", "Costo", "Margen %", "Stock a costo"]];
  productos.forEach((p) => filas.push([
    p.nombre, p.categoria, p.precio,
    p.controla_stock ? p.stock : "—",
    p.controla_stock ? p.stock_minimo : "—",
    !p.controla_stock ? "Sin control" : p.stock <= p.stock_minimo ? "REPONER" : "OK",
    p.activo ? "Sí" : "No",
    p.costo == null ? "" : p.costo,
    p.costo == null || !p.precio ? "" : (p.precio - p.costo) / p.precio,
    p.costo == null || !p.controla_stock ? "" : p.costo * Math.max(p.stock, 0),
  ]));
  const hoja = hojaLimpia("Stock");
  hoja.getRange(1, 1, filas.length, filas[0].length).setValues(filas);
  if (filas.length > 1) {
    hoja.getRange(2, 3, filas.length - 1, 1).setNumberFormat(FORMATO_PESOS);
    hoja.getRange(2, 8, filas.length - 1, 1).setNumberFormat(FORMATO_PESOS);
    hoja.getRange(2, 9, filas.length - 1, 1).setNumberFormat("0%");
    hoja.getRange(2, 10, filas.length - 1, 1).setNumberFormat(FORMATO_PESOS);
    const regla = SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo("REPONER").setBackground("#FFD7D7").setFontColor("#B00020")
      .setRanges([hoja.getRange(2, 6, filas.length - 1, 1)]).build();
    hoja.setConditionalFormatRules([regla]);
  }
  terminar(hoja, filas[0].length);
}

function escribirCaja(token) {
  const caja = rpc(token, "est_caja", {});
  const filas = [["Persona", "Rol", "Cobros turnos (efectivo)", "Buffet (efectivo)", "Señas de fijos", "Recibió de otros", "Devoluciones", "Gastos con su caja", "Rendido", "Saldo en mano", "Rendido sin confirmar"]];
  caja.forEach((c) => filas.push([c.nombre || c.persona, c.rol, c.cobros_turnos, c.ventas, c.senas_fijos || 0, c.recibido || 0,
    c.devoluciones, c.gastos, c.liquidado, c.saldo, c.pendiente_confirmar || 0]));
  const hoja = hojaLimpia("Caja");
  hoja.getRange(1, 1, filas.length, filas[0].length).setValues(filas);
  if (filas.length > 1) hoja.getRange(2, 3, filas.length - 1, 9).setNumberFormat(FORMATO_PESOS);
  terminar(hoja, filas[0].length);
}

/* ------------------------------ Supabase ------------------------------ */

function config() {
  const p = PropertiesService.getScriptProperties();
  const c = {
    url: (p.getProperty("SUPABASE_URL") || "").replace(/\/+$/, "").replace(/\/rest\/v1$/, ""),
    clave: p.getProperty("SUPABASE_ANON_KEY"),
    email: p.getProperty("PLANILLA_EMAIL"),
    password: p.getProperty("PLANILLA_PASSWORD"),
  };
  const faltan = Object.entries(c).filter(([, v]) => !v).map(([k]) => k);
  if (faltan.length) throw new Error("Faltan datos en Propiedades del script: " + faltan.join(", ") + " (ver README).");
  return c;
}

// Entra con la cuenta de la planilla y devuelve el token de acceso (dura 1 hora).
function ingresar() {
  const c = config();
  const r = UrlFetchApp.fetch(c.url + "/auth/v1/token?grant_type=password", {
    method: "post",
    contentType: "application/json",
    headers: { apikey: c.clave },
    payload: JSON.stringify({ email: c.email, password: c.password }),
    muteHttpExceptions: true,
  });
  const cuerpo = JSON.parse(r.getContentText() || "{}");
  if (r.getResponseCode() !== 200) {
    throw new Error("No pude entrar con la cuenta de la planilla: " + (cuerpo.error_description || cuerpo.msg || r.getResponseCode()));
  }
  return cuerpo.access_token;
}

function rpc(token, funcion, args) {
  const c = config();
  const r = UrlFetchApp.fetch(c.url + "/rest/v1/rpc/" + funcion, {
    method: "post",
    contentType: "application/json",
    headers: { apikey: c.clave, Authorization: "Bearer " + token },
    payload: JSON.stringify(args || {}),
    muteHttpExceptions: true,
  });
  const texto = r.getContentText();
  if (r.getResponseCode() >= 300) {
    let msg = texto;
    try { msg = JSON.parse(texto).message || texto; } catch (e) {}
    throw new Error(funcion + ": " + msg);
  }
  return JSON.parse(texto);
}

/* ------------------------------ utilidades ------------------------------ */

function fechaAR(d) {
  return Utilities.formatDate(d, ZONA, "yyyy-MM-dd");
}

function hojaLimpia(nombre) {
  const libro = SpreadsheetApp.getActive();
  const hoja = libro.getSheetByName(nombre) || libro.insertSheet(nombre);
  hoja.clear();
  hoja.clearConditionalFormatRules();
  return hoja;
}

function terminar(hoja, columnas) {
  hoja.getRange(1, 1, 1, columnas).setFontWeight("bold").setBackground("#061A47").setFontColor("#FFFFFF");
  hoja.setFrozenRows(1);
  hoja.autoResizeColumns(1, columnas);
  const ultima = hoja.getLastRow() + 2;
  hoja.getRange(ultima, 1).setValue("Actualizado: " + Utilities.formatDate(new Date(), ZONA, "dd/MM/yyyy HH:mm")).setFontColor("#888888");
}

function avisar(texto) {
  try { SpreadsheetApp.getUi().alert(texto); } catch (e) { Logger.log(texto); }
}
