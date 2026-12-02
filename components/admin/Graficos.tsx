"use client";

// Gráficos livianos (HTML + CSS, sin librerías). Paleta validada contra el fondo oscuro (#0B2560):
// serie única y transferencia = azul #4C8DFF · efectivo = lima #72AC00.
// Cada barra/celda muestra su valor al pasar el dedo o el mouse (y con el teclado), y cada gráfico tiene su tabla.

export const COLOR_SERIE = "#4C8DFF";
export const COLOR_TRANSFERENCIA = "#4C8DFF";
export const COLOR_EFECTIVO = "#72AC00";

type Barra = { etiqueta: string; valor: number; texto: string; detalle?: string };

// Barras horizontales de una sola serie (el título del gráfico nombra la serie: no lleva leyenda).
export function BarrasH({ datos, maximo }: { datos: Barra[]; maximo?: number }) {
  const max = maximo ?? Math.max(1, ...datos.map((d) => d.valor));
  if (!datos.length) return <div className="vacio" style={{ padding: 14 }}>Sin datos en este período.</div>;
  return (
    <div className="barras-h" role="list">
      {datos.map((d) => (
        <div key={d.etiqueta} className="barra-fila" role="listitem">
          <span className="barra-etiqueta">{d.etiqueta}</span>
          <span className="barra-pista">
            <span className="barra-relleno con-tip" tabIndex={0} data-tip={`${d.etiqueta}: ${d.texto}${d.detalle ? " · " + d.detalle : ""}`}
              style={{ width: `${Math.max(d.valor > 0 ? 2 : 0, (d.valor / max) * 100)}%`, background: COLOR_SERIE }} />
          </span>
          <span className="barra-valor">{d.texto}</span>
        </div>
      ))}
    </div>
  );
}

// Mapa de calor día × horario: un solo tono (más intenso = más ocupado).
export function MapaCalor({ dias, horas, valor }: {
  dias: { dow: number; nombre: string }[]; horas: string[];
  valor: (dow: number, hora: string) => { pct: number; texto: string } | null;
}) {
  return (
    <div className="mapa-calor" style={{ gridTemplateColumns: `44px repeat(${dias.length}, 1fr)` }}>
      <span />
      {dias.map((d) => <span key={d.dow} className="mc-dia">{d.nombre}</span>)}
      {horas.map((h) => (
        <div key={h} style={{ display: "contents" }}>
          <span className="mc-hora">{h}</span>
          {dias.map((d) => {
            const v = valor(d.dow, h);
            if (!v) return <span key={d.dow} className="mc-celda vacia" />;
            const a = 0.1 + 0.9 * Math.min(1, v.pct / 100);
            return (
              <span key={d.dow} className="mc-celda con-tip" tabIndex={0} data-tip={`${d.nombre} ${h}: ${v.texto}`}
                style={{ background: `rgba(76, 141, 255, ${a})`, color: v.pct >= 55 ? "#03102E" : "var(--texto-suave)" }}>
                {Math.round(v.pct)}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// Columnas apiladas transferencia + efectivo por período. Dos series: leyenda siempre visible.
export function ColumnasIngresos({ datos, formato }: {
  datos: { etiqueta: string; transferencia: number; efectivo: number }[]; formato: (n: number) => string;
}) {
  const max = Math.max(1, ...datos.map((d) => Math.max(0, d.transferencia) + Math.max(0, d.efectivo)));
  if (!datos.length) return <div className="vacio" style={{ padding: 14 }}>Sin ingresos en este período.</div>;
  return (
    <>
      <div className="leyenda" style={{ margin: "0 0 8px" }}>
        <span><span className="clave" style={{ background: COLOR_TRANSFERENCIA }} /> Transferencia</span>
        <span><span className="clave" style={{ background: COLOR_EFECTIVO }} /> Efectivo</span>
      </div>
      <div className="columnas" style={{ gridTemplateColumns: `repeat(${datos.length}, minmax(14px, 1fr))` }}>
        {datos.map((d) => {
          const tr = Math.max(0, d.transferencia), ef = Math.max(0, d.efectivo);
          return (
            <div key={d.etiqueta} className="columna con-tip" tabIndex={0}
              data-tip={`${d.etiqueta}: ${formato(tr + ef)} (transf. ${formato(tr)} · efectivo ${formato(ef)})`}>
              <div className="columna-pila">
                {ef > 0 ? <span style={{ height: `${(ef / max) * 100}%`, background: COLOR_EFECTIVO }} /> : null}
                {tr > 0 ? <span style={{ height: `${(tr / max) * 100}%`, background: COLOR_TRANSFERENCIA }} /> : null}
              </div>
              <span className="columna-etiqueta">{d.etiqueta}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}

// Variación contra el período anterior.
export function Variacion({ actual, anterior, invertir = false }: { actual: number; anterior: number; invertir?: boolean }) {
  if (!anterior) return <small className="variacion">sin datos del período anterior</small>;
  const v = ((actual - anterior) / Math.abs(anterior)) * 100;
  const bueno = invertir ? v <= 0 : v >= 0;
  return (
    <small className="variacion" style={{ color: v === 0 ? undefined : bueno ? "var(--lima)" : "var(--peligro)" }}>
      {v > 0 ? "▲" : v < 0 ? "▼" : "="} {Math.abs(v).toLocaleString("es-AR", { maximumFractionDigits: 1 })} % vs. período anterior
    </small>
  );
}
