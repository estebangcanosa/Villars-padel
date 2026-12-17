import { ordenarRubros, type Rubro } from "@/lib/productos";

// Opciones de un <select> de rubro: cada rubro con sus subrubros (sólo activos, más el que ya está elegido).
// vacio = texto de la opción sin rubro.
export default function OpcionesRubro({ rubros, actual, vacio = "Elegí…" }: { rubros: Rubro[]; actual: string; vacio?: string }) {
  const visibles = ordenarRubros(rubros).filter((r) => r.activo || r.id === actual);
  const nombre = (x: Rubro) => x.nombre + (x.activo ? "" : " (inactivo)");
  return (
    <>
      <option value="">{vacio}</option>
      {visibles.filter((r) => !r.padre_id).map((r) => {
        const subs = visibles.filter((s) => s.padre_id === r.id);
        if (!subs.length) return <option key={r.id} value={r.id}>{nombre(r)}</option>;
        return (
          <optgroup key={r.id} label={r.nombre}>
            <option value={r.id}>{nombre(r)} (todo el rubro)</option>
            {subs.map((s) => <option key={s.id} value={s.id}>{nombre(s)}</option>)}
          </optgroup>
        );
      })}
    </>
  );
}
