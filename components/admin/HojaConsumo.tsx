"use client";

import { useCallback, useEffect, useState } from "react";
import { avisar } from "@/components/Dialogos";
import { SelectorProductos, useCarrito } from "@/components/admin/SelectorProductos";
import { rpc } from "@/lib/admin";
import { horaDeInstante, pesos } from "@/lib/formato";
import type { ProductoVenta, Rubro } from "@/lib/productos";

// "+ Consumo": elegir productos y anotarlos en la cuenta del turno, sin cobrarlos.
export default function HojaConsumo({ turno, onCerrar, onListo }: {
  turno: { id: string; nombre: string; inicio: string }; onCerrar: () => void; onListo: () => void;
}) {
  const [productos, setProductos] = useState<ProductoVenta[] | null>(null);
  const [rubros, setRubros] = useState<Rubro[]>([]);
  const [enviando, setEnviando] = useState(false);
  const { carrito, error, setError, sumar } = useCarrito();
  const cargar = useCallback(() => Promise.all([rpc<ProductoVenta[]>("admin_productos"), rpc<Rubro[]>("admin_rubros")])
    .then(([p, r]) => { setRubros(r); setProductos(p); }).catch((e) => setError((e as Error).message)), [setError]);
  useEffect(() => { cargar(); }, [cargar]);

  const lineas = (productos ?? []).filter((p) => carrito[p.id]).map((p) => ({ p, cantidad: carrito[p.id] }));
  const unidades = lineas.reduce((a, l) => a + l.cantidad, 0);
  const total = lineas.reduce((a, l) => a + l.cantidad * l.p.precio, 0);

  async function anotar() {
    setEnviando(true); setError("");
    try {
      await rpc("admin_cargar_consumos", { p_reserva: turno.id, p_items: lineas.map((l) => ({ producto_id: l.p.id, cantidad: l.cantidad })) });
      avisar(`✓ Anotado en el turno de ${turno.nombre}: ${pesos(total)}.`);
      onListo();
    } catch (e) { setError((e as Error).message); setEnviando(false); cargar(); }
  }

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja hoja-grande hoja-con-pie hoja-consumo" role="dialog" aria-modal="true" aria-labelledby="hcon-titulo" onClick={(e) => e.stopPropagation()}>
        <div className="hoja-cabeza">
          <div>
            <h2 id="hcon-titulo" style={{ fontSize: 22 }}>+ Consumo</h2>
            <div className="ayuda" style={{ marginTop: 4 }}>{horaDeInstante(turno.inicio)} · {turno.nombre}. Se anota sin cobrar.</div>
          </div>
          <button type="button" className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        {productos ? (
          <SelectorProductos productos={productos} rubros={rubros} carrito={carrito} sumar={sumar} onError={setError}
            memoria="consumo" lugar="para anotar" resumen={`${unidades} ${unidades === 1 ? "producto" : "productos"} · ${pesos(total)}`} />
        ) : !error ? <div className="esqueleto" style={{ height: 300 }} /> : null}
        <div className="pie-hoja">
          {lineas.length ? <div className="mini" style={{ marginBottom: 6 }}>{lineas.map((l) => `${l.cantidad} × ${l.p.nombre}`).join(", ")}</div> : null}
          {error ? <p className="error" style={{ marginTop: 0 }}>{error}</p> : null}
          <button className="btn btn-bloque" disabled={enviando || !unidades} onClick={anotar}>
            {enviando ? "Anotando…" : unidades ? `Anotar ${pesos(total)}` : "Elegí los productos"}
          </button>
        </div>
      </div>
    </div>
  );
}
