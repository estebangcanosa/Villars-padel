import type { Metadata, Viewport } from "next";
import "./globals.css";
import RegistrarSW from "@/components/RegistrarSW";
import Dialogos from "@/components/Dialogos";
import BarraApp from "@/components/BarraApp";
import Entrada, { EntradaHead } from "@/components/Entrada";

// Pantallas de inicio del iPhone (app instalada): fondo azul y el logo centrado, como el final de la animación.
// Se regeneran con: node scripts/pantallas-inicio.mjs (ver README).
const IPHONES: [ancho: number, alto: number, escala: number][] = [
  [440, 956, 3], // 16 Pro Max
  [430, 932, 3], // 14/15 Pro Max, 15/16 Plus
  [402, 874, 3], // 16 Pro
  [393, 852, 3], // 14 Pro, 15, 15 Pro, 16
  [428, 926, 3], // 12/13 Pro Max, 14 Plus
  [390, 844, 3], // 12, 13, 14, 12/13 Pro
  [375, 812, 3], // X, XS, 11 Pro, 12/13 mini
  [414, 896, 3], // XS Max, 11 Pro Max
  [414, 896, 2], // XR, 11
  [375, 667, 2], // SE (2ª y 3ª), 8
];
const PANTALLAS_INICIO = IPHONES.map(([w, h, e]) => ({
  url: `/inicio/iphone-${w * e}x${h * e}.png`,
  media: `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${e}) and (orientation: portrait)`,
}));

export const metadata: Metadata = {
  title: "Villars Padel Club · Reservá tu turno",
  description: "Cancha de pádel al aire libre en Villars. Mirá los turnos libres y reservá en un minuto.",
  applicationName: "Villars Padel Club",
  // iPhone: app instalada en la pantalla de inicio (pantalla completa, ícono y nombre)
  appleWebApp: { capable: true, title: "Villars Padel", statusBarStyle: "black-translucent", startupImage: PANTALLAS_INICIO },
  icons: {
    icon: [{ url: "/pelota.svg", type: "image/svg+xml" }, { url: "/iconos/icono-192.png", sizes: "192x192", type: "image/png" }],
    apple: [{ url: "/iconos/apple-touch-icon.png", sizes: "180x180" }],
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#03102E",
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // suppressHydrationWarning: el script de la entrada agrega la clase "entrada" a <html> antes de React.
    <html lang="es-AR" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Poppins:ital,wght@1,800&display=swap"
        />
        <EntradaHead />
      </head>
      <body>
        <Entrada />
        {children}
        <RegistrarSW />
        <BarraApp />
        <Dialogos />
      </body>
    </html>
  );
}
