"use client";

import { useState } from "react";
import { faltan, linkPartido, mensajeFalta, Partido } from "@/lib/partidos";

// Botones para pasar el partido al grupo "Falta 1" de WhatsApp.
export default function Compartir({ p, grupo }: { p: Partido; grupo?: string }) {
  const [copiado, setCopiado] = useState("");
  const texto = mensajeFalta(p);

  async function copiar(que: string, aviso: string) {
    try { await navigator.clipboard.writeText(que); setCopiado(aviso); } catch { setCopiado(""); }
    setTimeout(() => setCopiado(""), 4000);
  }

  return (
    <div className="caja compartir">
      <h2 style={{ fontSize: 18, marginBottom: 4 }}>¿Falta{faltan(p) === 1 ? "" : "n"} {faltan(p)}? Compartilo</h2>
      <p className="ayuda" style={{ marginTop: 0 }}>Mandá el link al grupo <b>Falta 1</b> de WhatsApp: el que quiera jugar se anota desde ahí.</p>
      <div style={{ display: "grid", gap: 8 }}>
        <a className="btn btn-bloque btn-whatsapp" href={`https://wa.me/?text=${encodeURIComponent(texto)}`} target="_blank" rel="noopener">
          Mandar al grupo Falta 1
        </a>
        {grupo ? (
          <button className="btn btn-bloque btn-secundario" onClick={async () => {
            await copiar(texto, "Mensaje copiado: pegalo en el grupo.");
            window.open(grupo, "_blank", "noopener");
          }}>Copiar mensaje y abrir el grupo</button>
        ) : null}
        <button className="btn btn-bloque btn-secundario" onClick={() => copiar(linkPartido(p.codigo), "Link copiado.")}>Copiar link</button>
      </div>
      {copiado ? <p className="ok-msj" role="status">{copiado}</p> : null}
      <p className="mini" style={{ marginBottom: 0 }}>Al tocar “Mandar al grupo” elegí el grupo Falta 1 en WhatsApp: el mensaje ya va escrito.</p>
    </div>
  );
}
