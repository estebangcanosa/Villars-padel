// Exportar una tabla a CSV (se abre bien en Excel en castellano: separador ";" y BOM UTF-8).
export type Columna<T> = { clave: keyof T | ((fila: T) => unknown); titulo: string };

export function descargarCSV<T>(nombre: string, filas: T[], columnas: Columna<T>[]) {
  const celda = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lineas = [
    columnas.map((c) => celda(c.titulo)).join(";"),
    ...filas.map((f) => columnas.map((c) => celda(typeof c.clave === "function" ? c.clave(f) : f[c.clave])).join(";")),
  ];
  const blob = new Blob(["﻿" + lineas.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${nombre}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
