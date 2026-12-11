// La llama la base de datos (pg_net) cuando se crea o se cancela una reserva: { "evento": 123 }.
// Sólo manda avisos de eventos recientes y una sola vez por evento (lo controla la base).
import { NextResponse } from "next/server";
import { enviarEvento, supabaseServidor } from "@/lib/push-servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const { evento } = (await req.json()) as { evento?: number };
    if (!Number.isInteger(evento)) return NextResponse.json({ error: "evento inválido" }, { status: 400 });
    const r = await enviarEvento(supabaseServidor(), evento as number, new URL(req.url).origin);
    return NextResponse.json(r);
  } catch (e) {
    // Nunca afecta a la reserva: ya está guardada. Sólo queda el error en los logs de Vercel.
    console.error("push:", (e as Error).message);
    return NextResponse.json({ error: "no se pudo enviar" }, { status: 500 });
  }
}
