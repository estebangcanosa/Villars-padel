"use client";

// Barra inferior para el público cuando la web se usa como app instalada (pantalla de inicio).
// En el navegador común no se ve: la muestra el CSS sólo con "display-mode: standalone".
// No aparece en el panel (/admin), que tiene su propia barra.
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { supabase } from "@/lib/supabase";

const ICONOS = {
  reservar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4M9 15l2 2 4-4" /></>,
  partidos: <><circle cx="9" cy="8" r="3" /><circle cx="17" cy="9" r="2.5" /><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M15 14.5c3 0 5.5 2 5.5 5" /></>,
  ranking: <><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z" /><path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4" /></>,
  reservas: <><path d="M6 3h12v18l-6-4-6 4z" /></>,
};

export default function BarraApp() {
  const ruta = usePathname() ?? "/";
  // ¿Hay sesión? (null = todavía no se sabe). Sólo se lee; las demás tareas de la sesión las hace useSesion.
  const [conSesion, setConSesion] = useState<boolean | null>(null);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setConSesion(!!data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setConSesion(!!s));
    return () => sub.subscription.unsubscribe();
  }, []);
  if (ruta.startsWith("/admin")) return null;

  // Sin sesión, "Mis reservas" lleva a ingresar y después vuelve a Mis reservas.
  const misReservas = conSesion === false ? `/ingresar?volver=${encodeURIComponent("/mis-reservas")}` : "/mis-reservas";
  const items = [
    { href: "/", texto: "Reservar", icono: ICONOS.reservar, activo: ruta === "/" },
    { href: "/partidos", texto: "Partidos", icono: ICONOS.partidos, activo: ruta.startsWith("/partidos") },
    { href: "/ranking", texto: "Ranking", icono: ICONOS.ranking, activo: ruta.startsWith("/ranking") },
    { href: misReservas, texto: "Mis reservas", icono: ICONOS.reservas,
      activo: ruta.startsWith("/mis-reservas") || ruta.startsWith("/reserva/") || ruta.startsWith("/ingresar") },
  ];

  return (
    <nav className="barra-app" aria-label="Secciones">
      {items.map((i) => (
        <Link key={i.texto} href={i.href} aria-current={i.activo ? "page" : undefined}>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{i.icono}</svg>
          <span>{i.texto}</span>
        </Link>
      ))}
    </nav>
  );
}
