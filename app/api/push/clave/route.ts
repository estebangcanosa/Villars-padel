// Clave pública VAPID para que el navegador se suscriba (la genera la primera vez).
import { NextResponse } from "next/server";
import { clavesVapid, supabaseServidor } from "@/lib/push-servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const { publica } = await clavesVapid(supabaseServidor(), new URL(req.url).origin);
    return NextResponse.json({ publica }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("push clave:", (e as Error).message);
    return NextResponse.json({ error: "Las notificaciones todavía no están configuradas en el servidor." }, { status: 503 });
  }
}
