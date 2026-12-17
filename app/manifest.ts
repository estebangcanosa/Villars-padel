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
    // Azul cancha: la pantalla nativa de Android empalma sin salto con la entrada animada (components/Entrada.tsx).
    // Ya con la página cargada manda el <meta name="theme-color">, que vuelve a #03102E al terminar la animación.
    background_color: "#0060d0",
    theme_color: "#0060d0",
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
