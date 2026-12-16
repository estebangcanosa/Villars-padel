"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

type Estado =
  | "cargando"
  | "no-soportado"   // navegador sin notificaciones
  | "ios-instalar"   // iPhone/iPad en Safari: hay que agregarla a la pantalla de inicio
  | "bloqueadas"     // el usuario las bloqueó
  | "inactivas"
  | "activas";

const esIOS = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const instalada = () =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;

// La clave pública VAPID viene en base64url; el navegador la quiere en bytes.
function aBytes(base64: string) {
  const relleno = "=".repeat((4 - (base64.length % 4)) % 4);
  const b = atob((base64 + relleno).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

// Los errores del navegador vienen en inglés; los pasamos a algo entendible.
function mensajeError(e: unknown) {
  const m = (e as Error)?.message ?? "";
  if (/permission denied|NotAllowed/i.test(m)) return "El navegador no dejó activar las notificaciones (¿estás en modo incógnito?). Probá desde una ventana normal o desde la app instalada.";
  if (/push service|AbortError|network/i.test(m)) return "No se pudo conectar con el servicio de notificaciones del teléfono. Revisá la conexión y probá de nuevo.";
  return m || "No se pudieron activar.";
}

async function guardar(sub: PushSubscription) {
  const j = sub.toJSON();
  const { error } = await supabase.rpc("push_guardar", {
    p_endpoint: j.endpoint, p_p256dh: j.keys?.p256dh, p_auth: j.keys?.auth, p_user_agent: navigator.userAgent,
  });
  if (error) throw new Error(error.message);
}

// Estado de las notificaciones de este dispositivo (socios y empleados). Un dispositivo por vez; cada uno activa los suyos.
export function useNotificaciones(activo = true) {
  const [estado, setEstado] = useState<Estado>("cargando");
  const [error, setError] = useState("");
  const [ocupado, setOcupado] = useState(false);

  const revisar = useCallback(async () => {
    const soporta = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    if (!soporta) return setEstado(esIOS() && !instalada() ? "ios-instalar" : "no-soportado");
    if (esIOS() && !instalada()) return setEstado("ios-instalar");
    if (Notification.permission === "denied") return setEstado("bloqueadas");
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = await reg?.pushManager.getSubscription();
    if (sub && Notification.permission === "granted") {
      guardar(sub).catch(() => {}); // la renueva en la base (por si cambió o se había borrado)
      return setEstado("activas");
    }
    setEstado("inactivas");
  }, []);

  useEffect(() => { if (activo) revisar(); }, [revisar, activo]);

  async function activar() {
    setOcupado(true); setError("");
    try {
      // Tiene que pedirse desde el toque del botón (obligatorio en iPhone).
      const permiso = await Notification.requestPermission();
      if (permiso !== "granted") { setEstado(permiso === "denied" ? "bloqueadas" : "inactivas"); return; }
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
      const r = await fetch("/api/push/clave", { cache: "no-store" });
      const { publica, error: e } = await r.json();
      if (!publica) throw new Error(e || "El servidor no tiene configuradas las notificaciones.");
      const sub = (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: aBytes(publica) }));
      await guardar(sub);
      await reg.showNotification("🔔 Notificaciones activadas", {
        body: "Te vamos a avisar en este dispositivo de cada novedad de las reservas: altas, cambios y cancelaciones.",
        icon: "/iconos/icono-192.png", badge: "/iconos/badge-96.png", data: { url: "/admin" },
      });
      setEstado("activas");
    } catch (e) {
      setError(mensajeError(e));
    } finally { setOcupado(false); }
  }

  async function desactivar() {
    setOcupado(true); setError("");
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await supabase.rpc("push_borrar_mia", { p_endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
      setEstado("inactivas");
    } catch (e) { setError(mensajeError(e)); } finally { setOcupado(false); }
  }

  // Cuenta como pendiente si se pueden activar y todavía no están activas.
  const pendiente = estado === "inactivas" || estado === "ios-instalar";
  return { estado, error, ocupado, activar, desactivar, pendiente };
}

export type Notificaciones = ReturnType<typeof useNotificaciones>;

// Contenido de "Activar notificaciones" (se muestra en la hoja de pendientes del panel).
export default function ActivarNotificaciones({ n }: { n: Notificaciones }) {
  const { estado, error, ocupado, activar, desactivar } = n;
  if (estado === "cargando" || estado === "no-soportado") return null;

  if (estado === "activas") {
    return (
      <div className="aviso-notif ok">
        <span>🔔 Notificaciones activadas en este dispositivo</span>
        <button className="link" style={{ fontSize: 13 }} disabled={ocupado} onClick={desactivar}>Desactivar</button>
      </div>
    );
  }

  return (
    <div className="aviso-notif">
      {estado === "ios-instalar" ? (
        <span>
          🔔 Para recibir avisos de reservas en el iPhone, instalá la app: tocá <b>Compartir</b> <span aria-hidden="true">⎋</span> →
          <b> Agregar a pantalla de inicio</b>, abrila desde ese ícono y activá las notificaciones ahí.
        </span>
      ) : estado === "bloqueadas" ? (
        <span>🔕 Las notificaciones están bloqueadas para esta página. Habilitalas en los ajustes del navegador (o del teléfono) y volvé a entrar.</span>
      ) : (
        <>
          <span>🔔 Recibí en este dispositivo un aviso de cada novedad de las reservas: altas, cambios y cancelaciones.</span>
          <button className="btn btn-chico" disabled={ocupado} onClick={activar}>{ocupado ? "Activando…" : "Activar notificaciones"}</button>
        </>
      )}
      {error ? <span className="error" style={{ margin: 0, width: "100%" }}>{error}</span> : null}
    </div>
  );
}
