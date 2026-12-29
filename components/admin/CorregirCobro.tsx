"use client";

// Corregir un cobro mal cargado (cobro de un turno, venta o seña de un turno fijo).
// Quién puede y hasta cuándo lo decide la base (motivo_no_corregir): acá sólo se muestra lo que devuelve.

import HojaCobro from "@/components/admin/HojaCobro";
import { avisar } from "@/components/Dialogos";
import { rpc, type Correccion } from "@/lib/admin";
import { fechaCortaDeInstante, horaDeInstante, pesos } from "@/lib/formato";

export type ACorregir = {
  tipo: "turno" | "venta" | "sena_fijo"; id: string; monto: number; metodo: string; nota: string; creado_at: string;
  detalle: string; // de qué es: nombre del cliente o productos
  junto_con?: number | null; // lo otro que se cobró en el mismo cobro de una cuenta (cambia de medio junto)
};

const TITULOS = { turno: "Corregir cobro", venta: "Corregir venta", sena_fijo: "Corregir seña" };
const LISTO = { turno: "✓ Cobro corregido", venta: "✓ Venta corregida", sena_fijo: "✓ Seña corregida" };

export function HojaCorregir({ c, onCerrar, onListo }: { c: ACorregir; onCerrar: () => void; onListo: () => void }) {
  return (
    <HojaCobro
      titulo={TITULOS[c.tipo]}
      bajada={`${c.detalle} · cargado el ${fechaCortaDeInstante(c.creado_at)} ${horaDeInstante(c.creado_at)}`}
      aviso={c.junto_con ? `Se cobró junto con ${c.tipo === "venta" ? "el turno" : "consumos"} por ${pesos(c.junto_con)}: si cambiás cómo pagó, cambia todo el cobro (${pesos(c.monto + c.junto_con)}).` : undefined}
      sugerido={c.monto}
      metodoInicial={c.metodo}
      notaInicial={c.nota}
      montoFijo={c.tipo === "venta"}
      etiquetaMonto={c.tipo === "venta" ? "Total de la venta" : c.tipo === "sena_fijo" ? "Monto de la seña" : c.junto_con ? "Monto cobrado del turno" : "Monto cobrado"}
      textoGuardar="Guardar corrección"
      onCerrar={onCerrar}
      onGuardar={async (monto, metodo, nota) => {
        await rpc("admin_corregir_cobro", { p_tipo: c.tipo, p_id: c.id, p_monto: monto, p_metodo: metodo, p_nota: nota });
        avisar(`${LISTO[c.tipo]}: ${pesos(monto)}.`);
        window.dispatchEvent(new Event("caja-cambio")); // la campana muestra el efectivo en caja
        onListo();
      }}
    />
  );
}

// Estado del cobro para el empleado que lo cargó (para los demás la base no lo manda).
export function EstadoCobro({ c }: { c: Correccion }) {
  if (!c.estado_cobro) return null;
  const { clase, texto } = {
    esperando: { clase: "pendiente", texto: "Esperando confirmación" },
    confirmada: { clase: "ok", texto: "Confirmada" },
    hasta_medianoche: { clase: "", texto: "Se puede corregir hasta las 00:00" },
    cerrado: { clase: "", texto: "🔒 Cerrado" },
  }[c.estado_cobro];
  return (
    <span className="mini" style={{ display: "block", marginTop: 4 }}>
      <span className={`insignia ${clase}`}>{texto}</span>
      {c.estado_cobro === "cerrado" ? c.motivo_no_corregir : null}
    </span>
  );
}
