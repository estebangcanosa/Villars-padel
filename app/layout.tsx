import type { Metadata, Viewport } from "next";
import "./globals.css";
import RegistrarSW from "@/components/RegistrarSW";
import Dialogos from "@/components/Dialogos";
import BarraApp from "@/components/BarraApp";

export const metadata: Metadata = {
  title: "Villars Padel Club · Reservá tu turno",
  description: "Cancha de pádel al aire libre en Villars. Mirá los turnos libres y reservá en un minuto.",
  applicationName: "Villars Padel Club",
  // iPhone: app instalada en la pantalla de inicio (pantalla completa, ícono y nombre)
  appleWebApp: { capable: true, title: "Villars Padel", statusBarStyle: "black-translucent" },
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
    <html lang="es-AR">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Poppins:ital,wght@1,800&display=swap"
        />
      </head>
      <body>
        {children}
        <RegistrarSW />
        <BarraApp />
        <Dialogos />
      </body>
    </html>
  );
}
