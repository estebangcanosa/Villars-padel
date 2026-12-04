"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { primerNombre, useSesion } from "@/lib/sesion";

// Arriba a la derecha: "Ingresar" o "Hola, Juan" con su menú.
export default function MenuUsuario() {
  const { user, cargando } = useSesion();
  const [abierto, setAbierto] = useState(false);
  const [esSocio, setEsSocio] = useState(false);
  const ruta = usePathname();
  const caja = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!user) return setEsSocio(false);
    supabase.rpc("es_admin").then(({ data }) => setEsSocio(Boolean(data)));
  }, [user]);

  useEffect(() => {
    const cerrar = (e: MouseEvent) => caja.current && !caja.current.contains(e.target as Node) && setAbierto(false);
    document.addEventListener("click", cerrar);
    return () => document.removeEventListener("click", cerrar);
  }, []);

  if (cargando) return <span style={{ width: 80 }} />;

  if (!user) {
    return (
      <Link href={`/ingresar?volver=${encodeURIComponent(ruta)}`} className="btn btn-chico btn-secundario">
        Ingresar
      </Link>
    );
  }

  const nombre = primerNombre(user);
  return (
    <div className="menu-usuario" ref={caja}>
      <button className="btn btn-chico btn-secundario" aria-expanded={abierto} onClick={() => setAbierto(!abierto)}>
        <span className="avatar" aria-hidden="true">{nombre.charAt(0).toUpperCase()}</span>
        Hola, {nombre} <span aria-hidden="true">▾</span>
      </button>
      {abierto ? (
        <div className="menu-desplegable" role="menu">
          <Link href="/mis-reservas" role="menuitem" onClick={() => setAbierto(false)}>Mis reservas</Link>
          <Link href="/partidos" role="menuitem" onClick={() => setAbierto(false)}>Partidos</Link>
          <Link href="/ranking" role="menuitem" onClick={() => setAbierto(false)}>Ranking</Link>
          <Link href="/" role="menuitem" onClick={() => setAbierto(false)}>Reservar turno</Link>
          {esSocio ? <Link href="/admin" role="menuitem" onClick={() => setAbierto(false)}>Panel del club</Link> : null}
          <button role="menuitem" onClick={() => { setAbierto(false); supabase.auth.signOut(); }}>Salir</button>
        </div>
      ) : null}
    </div>
  );
}
