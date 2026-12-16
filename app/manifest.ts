import type { MetadataRoute } from "next";

// Manifest de la app (PWA): permite "Agregar a la pantalla de inicio" con el logo y los colores del club.
// En iPhone, las notificaciones sólo funcionan con la web instalada así (iOS 16.4 o más nuevo).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Villars Padel Club",
    short_name: "Villars Padel",
    description: "Reservá tu turno en Villars Padel Club.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#061A47",
    theme_color: "#03102E",
    lang: "es-AR",
    icons: [
      { src: "/iconos/icono-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/iconos/icono-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/iconos/icono-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Reservar un turno", short_name: "Reservar", url: "/", icons: [{ src: "/iconos/icono-192.png", sizes: "192x192" }] },
      { name: "Panel del club", short_name: "Panel", url: "/admin", icons: [{ src: "/iconos/icono-192.png", sizes: "192x192" }] },
    ],
  };
}
