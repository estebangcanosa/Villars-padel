import Link from "next/link";
import { CLUB } from "@/lib/club";
import MenuUsuario from "@/components/MenuUsuario";

const WHATSAPP = CLUB.whatsapp;
const INSTAGRAM = CLUB.instagram;

export function Barra({ derecha, ancha = false }: { derecha?: React.ReactNode; ancha?: boolean }) {
  return (
    <header className="barra">
      <div className={ancha ? "contenedor-ancho" : "contenedor"}>
        <Link href="/" className="logo" aria-label="Villars Padel Club, inicio">
          <img src="/pelota.svg" alt="" className="logo-pelota" />
          <span className="logo-texto">
            Villars <span>Padel</span> Club
          </span>
        </Link>
        {derecha ?? (
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <Link href="/partidos" className="barra-link">Partidos</Link>
            <MenuUsuario />
          </div>
        )}
      </div>
    </header>
  );
}

export function Pie() {
  return (
    <footer className="pie">
      <div className="contenedor">
        <div className="logo-texto" style={{ color: "#fff" }}>
          Villars <span>Padel</span> Club
        </div>
        <div className="pie-redes">
          <a href={`https://wa.me/${WHATSAPP}`} target="_blank" rel="noopener">
            <svg viewBox="0 0 24 24" fill="#25D366" aria-hidden="true">
              <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2c-1.5 0-3-.4-4.3-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.4.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.4.1-.7.3-.2.3-.9.9-.9 2.2s1 2.5 1.1 2.7c.1.2 1.8 2.8 4.4 3.9 1.7.7 2.3.8 3.1.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2l-.4-.2Z" />
            </svg>
            {CLUB.whatsappVisible}
          </a>
          <a href={`https://instagram.com/${INSTAGRAM}`} target="_blank" rel="noopener">
            <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="5" />
              <circle cx="12" cy="12" r="4" />
              <circle cx="17.5" cy="6.5" r="1" fill="#fff" />
            </svg>
            @{INSTAGRAM}
          </a>
        </div>
        <p style={{ margin: 0 }}>{CLUB.textoPie}</p>
        <p style={{ margin: "14px 0 0", fontSize: 12 }}>
          <Link href="/admin" style={{ color: "var(--texto-suave)" }}>Acceso socios</Link>
        </p>
      </div>
    </footer>
  );
}
