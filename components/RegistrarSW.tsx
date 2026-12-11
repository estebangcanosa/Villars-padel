"use client";

import { useEffect } from "react";

// Registra el service worker (necesario para instalar la app y recibir notificaciones).
export default function RegistrarSW() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  }, []);
  return null;
}
