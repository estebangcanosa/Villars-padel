"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { fechaCortaDeInstante, horaDeInstante } from "@/lib/formato";
import { leerReservasLocales } from "@/lib/misReservas";

type Resumen = { codigo: string; estado: string; inicio: string };

// Cartel en la portada: "Tenés un turno el sáb 29/11 a las 19:30 → Ver"
export default function AvisoMisReservas() {
  const [activas, setActivas] = useState<Resumen[]>([]);

  useEffect(() => {
    const codigos = leerReservasLocales();
    if (!codigos.length) return;
    Promise.all(codigos.map((c) => supabase.rpc("ver_reserva", { p_codigo: c }))).then((rs) => {
      const ahora = Date.now();
      setActivas(
        rs
          .map((r) => r.data as Resumen | null)
          .filter((r): r is Resumen => !!r && ["pendiente", "confirmada"].includes(r.estado) && new Date(r.inicio).getTime() > ahora)
      );
    });
  }, []);

  if (!activas.length) return null;
  return (
    <div style={{ display: "grid", gap: 8, marginTop: 16 }}>
      {activas.map((r) => (
        <Link key={r.codigo} href={`/reserva/${r.codigo}`} className="caja" style={{ textDecoration: "none", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, borderColor: r.estado === "pendiente" ? "var(--alerta)" : "var(--lima)" }}>
          <span>
            {r.estado === "pendiente" ? "Falta la seña de tu turno" : "Tenés turno"} el <b>{fechaCortaDeInstante(r.inicio)}</b> a las <b>{horaDeInstante(r.inicio)}</b>
          </span>
          <span style={{ color: "var(--lima)", fontWeight: 700 }}>Ver →</span>
        </Link>
      ))}
    </div>
  );
}
