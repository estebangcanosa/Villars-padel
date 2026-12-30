"use client";

import { useEffect, useState } from "react";
import { rpc } from "@/lib/admin";
import { fechaCortaDeInstante, horaDeInstante, pesos } from "@/lib/formato";
import { avisarError } from "@/components/Dialogos";

type Cambio = {
  id: number; creado_at: string; quien: string; tabla: string; operacion: "alta" | "cambio" | "baja";
  registro: string; referencia: string; detalle: Record<string, unknown>;
};

const TABLAS: Record<string, string> = {
  reservas: "Reserva", pagos: "Cobro", configuracion: "Configuración", horarios: "Horario",
  tarifas: "Tarifa", turnos_fijos: "Turno fijo", admins: "Socio",
  productos: "Producto", rubros: "Rubro", ventas: "Venta", movimientos_stock: "Stock",
  partidos: "Partido", jugadores: "Jugador", cupones: "Cupón", cupon_usos: "Uso de cupón", ads: "Publicidad",
  gastos: "Gasto", costos_fijos: "Costo fijo", liquidaciones: "Rendición", reintegros: "Reintegro", categorias_gasto: "Categoría de gasto", pagos_cuenta_socio: "Pago de cuenta de socio", senas_fijos: "Seña de turno fijo", cuentas: "Cuenta de un turno", cuenta_items: "Consumo en un turno",
};
const CAMPOS: Record<string, string> = {
  estado: "Estado", precio: "Precio", sena: "Seña", nombre: "Nombre", celular: "Celular", nota: "Nota", tipo: "Tipo",
  inicio: "Inicio", fin: "Fin", inicio_original: "Horario original", monto: "Monto", metodo: "Método", cobrado_por: "Cobró", anulado_por: "Anulado por",
  confirmada_por: "Confirmó", cancelada_por: "Canceló", precio_base: "Precio base", duracion_min: "Duración (min)",
  dias_anticipacion: "Días para reservar", minutos_vencimiento: "Minutos para pagar", horas_cancelacion: "Horas para cancelar",
  alias: "Alias", titular: "Titular", whatsapp: "WhatsApp", aviso: "Aviso", texto_cancelacion: "Texto de cancelación",
  abierto: "Abierto", apertura: "Apertura", cierre: "Cierre", dias: "Días", desde: "Desde", hasta: "Hasta",
  activa: "Activa", activo: "Activo", categoria: "Categoría", stock: "Stock", stock_minimo: "Stock mínimo",
  controla_stock: "Controla stock", costo: "Costo", cantidad: "Cantidad", motivo: "Motivo", quien: "Quién", total: "Total",
  vendido_por: "Vendió", anulada_por: "Anulada por", rubro_id: "Rubro", padre_id: "Rubro padre", orden: "Orden",
  articulo: "Artículo", marca: "Marca", tamano: "Tamaño", unidad: "Unidad", codigo_barras: "Código de barras", costo_unit: "Costo unitario", rubros: "Rubros", tope_unidades: "Tope de unidades", tope_monto: "Tope en $",
  verificacion: "Confirmación", verificada_por: "Revisó", verificada_at: "Revisada", deuda: "Deuda", precio_unit: "Precio unitario", abierta_por: "Abrió", cerrada_por: "Cerró",
  consumo_socio: "Consumo de socio", ads_activos: "Mostrar publicidad", codigo_anuncio: "Código del anuncio", formato: "Formato", frecuencia: "Frecuencia", concepto: "Concepto", medio: "Quién pagó", pagado_por: "Pagó", persona: "Persona", socio: "Socio", caja_de: "De la caja de", clave: "Clave", fecha: "Fecha", vigente_desde: "Desde", para: "Para", periodo: "Período", dia: "Día", hora: "Hora", email: "Email", instagram: "Instagram",
};
const MONEDA = new Set(["precio", "sena", "monto", "precio_base", "total", "costo", "costo_unit", "precio_unit", "deuda", "tope_monto"]);
const OPERACION = { alta: "Alta", cambio: "Cambio", baja: "Baja" };

function valor(campo: string, v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (MONEDA.has(campo) && typeof v === "number") return pesos(v);
  if ((campo === "inicio" || campo === "fin" || campo === "inicio_original" || campo === "verificada_at") && typeof v === "string") return `${fechaCortaDeInstante(v)} ${horaDeInstante(v)}`;
  if (campo === "verificacion" && v === "no_aplica") return "no hace falta";
  if (typeof v === "boolean") return v ? "sí" : "no";
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "string" && /^\d{2}:\d{2}:\d{2}$/.test(v)) return v.slice(0, 5);
  return String(v);
}

export default function Cambios() {
  const [cambios, setCambios] = useState<Cambio[] | null>(null);
  const [hayMas, setHayMas] = useState(false);
  const [filtro, setFiltro] = useState("");

  async function cargar(antes?: number) {
    const nuevos = await rpc<Cambio[]>("admin_cambios", { p_antes: antes ?? null, p_limite: 100 });
    setCambios((c) => (antes ? [...(c ?? []), ...nuevos] : nuevos));
    setHayMas(nuevos.length === 100);
  }
  useEffect(() => { cargar().catch(avisarError); }, []);

  const visibles = (cambios ?? []).filter((c) => !filtro || c.tabla === filtro);

  return (
    <>
      <div className="cabecera-admin">
        <h1>Cambios</h1>
        <select value={filtro} onChange={(e) => setFiltro(e.target.value)} className="btn btn-chico btn-secundario" aria-label="Filtrar">
          <option value="">Todo</option>
          {Object.entries(TABLAS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <p className="ayuda" style={{ marginTop: -8 }}>Todo lo que se modifica queda anotado acá solo: quién, cuándo y qué cambió. No se puede borrar.</p>

      {cambios === null ? <div className="esqueleto" style={{ height: 300 }} /> : null}
      {cambios && !visibles.length ? <div className="vacio">Todavía no hay cambios.</div> : null}

      <div style={{ display: "grid", gap: 8 }}>
        {visibles.map((c) => {
          const campos = Object.entries(c.detalle).filter(([, v]) => c.operacion !== "alta" || (v !== null && v !== ""));
          return (
            <div key={c.id} className="cambio">
              <div className="cambio-cabeza">
                <span>{fechaCortaDeInstante(c.creado_at)} {horaDeInstante(c.creado_at)} · <b style={{ color: "var(--blanco)" }}>{c.quien.split("@")[0]}</b></span>
                <span className="insignia">{OPERACION[c.operacion]}</span>
              </div>
              <div style={{ marginTop: 4 }}><b>{TABLAS[c.tabla] ?? c.tabla}</b>{c.referencia ? ` · ${c.referencia}` : ""}</div>
              {c.operacion === "cambio" ? (
                <ul>
                  {campos.map(([k, v]) => {
                    const d = v as { antes: unknown; despues: unknown };
                    return <li key={k}>{CAMPOS[k] ?? k}: <del>{valor(k, d.antes)}</del> → <ins>{valor(k, d.despues)}</ins></li>;
                  })}
                </ul>
              ) : (
                <div className="mini" style={{ marginTop: 4 }}>
                  {campos.filter(([k]) => !["fin", "tipo", "cancelada_por", "anulado_por"].includes(k)).slice(0, 6)
                    .map(([k, v]) => `${CAMPOS[k] ?? k}: ${valor(k, v)}`).join(" · ")}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {hayMas ? (
        <button className="btn btn-chico btn-secundario" style={{ marginTop: 16 }} onClick={() => cargar(cambios?.at(-1)?.id)}>Ver más viejos</button>
      ) : null}
    </>
  );
}
