// Sólo para el servidor (rutas /api/push/*). Nunca se importa desde una página.
import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import webpush from "web-push";

type Claves = { publica: string; privada: string; sujeto: string };

// "Remitente" de las notificaciones (VAPID subject). Tiene que ser https público:
// Apple rechaza los avisos firmados con localhost o http.
const SITIO_POR_DEFECTO = "https://villars-padel.vercel.app";
export function sujetoDe(origen: string): string {
  try {
    const u = new URL(origen);
    if (u.protocol === "https:" && u.hostname !== "localhost") return u.origin;
  } catch {}
  return SITIO_POR_DEFECTO;
}

// Cliente con la clave service_role: puede leer las suscripciones y las claves VAPID (tablas privadas).
export function supabaseServidor(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const clave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !clave) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY en las variables de entorno (ver README).");
  return createClient(url, clave, { auth: { persistSession: false, autoRefreshToken: false } });
}

// Claves VAPID: se generan la primera vez y quedan guardadas en la base (la privada nunca sale del servidor).
export async function clavesVapid(sb: SupabaseClient, origen: string): Promise<Claves> {
  const { data, error } = await sb.rpc("push_claves_obtener");
  if (error) throw new Error(error.message);
  if (data) return { ...(data as Claves), sujeto: sujetoDe((data as Claves).sujeto) };
  const sujeto = sujetoDe(origen);
  const nuevas = webpush.generateVAPIDKeys();
  const guardadas = await sb.rpc("push_claves_guardar", { p_publica: nuevas.publicKey, p_privada: nuevas.privateKey, p_sujeto: sujeto });
  if (guardadas.error || !guardadas.data) throw new Error(guardadas.error?.message ?? "No se pudieron guardar las claves");
  const c = guardadas.data as Claves; // si otro pedido las creó al mismo tiempo, vienen las suyas
  return { ...c, sujeto: sujetoDe(c.sujeto) };
}

type Aviso = {
  titulo: string; cuerpo: string; url: string; tag: string;
  suscripciones: { endpoint: string; p256dh: string; auth: string }[];
};

// Manda el aviso de un evento a todos los dispositivos. Devuelve cuántos salieron y cuántos se borraron.
export async function enviarEvento(sb: SupabaseClient, evento: number, origen: string) {
  const { data, error } = await sb.rpc("push_tomar_evento", { p_evento: evento });
  if (error) throw new Error(error.message);
  const aviso = data as Aviso | null;
  if (!aviso) return { enviados: 0, vencidas: 0, fallidos: 0, motivo: "evento inexistente, viejo o ya enviado" };

  const claves = await clavesVapid(sb, origen);
  webpush.setVapidDetails(claves.sujeto, claves.publica, claves.privada);
  const cuerpo = JSON.stringify({ titulo: aviso.titulo, cuerpo: aviso.cuerpo, url: aviso.url, tag: aviso.tag });

  const ok: string[] = [];
  const vencidas: string[] = [];
  let fallidos = 0;
  await Promise.all(
    aviso.suscripciones.map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, cuerpo, {
          TTL: 60 * 60 * 6, // si el teléfono está apagado, se entrega hasta 6 h después
          urgency: "high",
          timeout: 8000,
        });
        ok.push(s.endpoint);
      } catch (e) {
        const codigo = (e as { statusCode?: number }).statusCode;
        if (codigo === 404 || codigo === 410) vencidas.push(s.endpoint); // el navegador la dio de baja
        else fallidos++;
      }
    })
  );
  await sb.rpc("push_resultado", { p_ok: ok, p_vencidas: vencidas });
  return { enviados: ok.length, vencidas: vencidas.length, fallidos };
}
