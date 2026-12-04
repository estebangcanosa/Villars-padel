import Link from "next/link";
import { fechaCortaDeInstante, horaDeInstante, pesos } from "@/lib/formato";
import { ESTADOS_PARTIDO, faltan, generoTexto, nivelTexto, Partido, rangoNiveles, textoResultado } from "@/lib/partidos";

// Tarjeta resumida de un partido (listas). Lleva al detalle.
export default function TarjetaPartido({ p, extra }: { p: Partido; extra?: React.ReactNode }) {
  const f = faltan(p);
  const e = ESTADOS_PARTIDO[p.estado];
  const lugares = [1, 2].flatMap((eq) => {
    const js = p.jugadores.filter((j) => j.equipo === eq);
    return [js[0] ?? null, js[1] ?? null];
  });
  return (
    <Link href={`/partidos/${p.codigo}`} className="tarjeta-partido">
      <div className="tarjeta-partido-cabeza">
        <div>
          <div className="turno-hora" style={{ fontSize: 19 }}>
            {fechaCortaDeInstante(p.inicio)} <small>{horaDeInstante(p.inicio)} a {horaDeInstante(p.fin)}</small>
          </div>
          <div className="mini" style={{ marginTop: 4 }}>{rangoNiveles(p.nivel_min, p.nivel_max)} · {generoTexto(p.genero)} · {pesos(Math.round(p.precio / 4))} c/u</div>
        </div>
        {p.estado === "abierto" || (p.estado === "confirmado" && f > 0)
          ? <span className="insignia pendiente">Falta{f === 1 ? "" : "n"} {f}</span>
          : <span className={`insignia ${e.clase}`}>{e.texto}</span>}
      </div>
      <div className="lugares-mini">
        {lugares.map((j, i) => (
          <span key={i} className={"lugar-mini" + (j ? " ocupado" : "")}>
            {j ? <>{j.nombre} <small>{nivelTexto(j.nivel)}{j.verificado ? " ✓" : ""}</small></> : "Libre"}
          </span>
        ))}
      </div>
      {p.sets ? <div className="mini" style={{ marginTop: 6 }}>Resultado: <b>{textoResultado(p.sets)}</b></div> : null}
      {p.nota ? <div className="mini" style={{ marginTop: 6 }}>📝 {p.nota}</div> : null}
      {extra}
    </Link>
  );
}
