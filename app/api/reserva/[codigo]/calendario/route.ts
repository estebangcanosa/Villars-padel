// "Agregar al calendario" de la pantalla de la reserva: devuelve un .ics con el turno confirmado.
// Usa la misma función pública que la pantalla (ver_reserva), así que sólo hace falta el link de la reserva.
import { supabase } from "@/lib/supabase";
import { archivoIcs } from "@/lib/calendario";
import { CLUB } from "@/lib/club";

export const dynamic = "force-dynamic";

type Reserva = { codigo: string; estado: string; inicio: string; fin: string; nombre: string; precio: number; cobrado: number };

export async function GET(req: Request, { params }: { params: Promise<{ codigo: string }> }) {
  const { codigo } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(codigo)) return new Response("Reserva inválida.", { status: 400 });
  const { data, error } = await supabase.rpc("ver_reserva", { p_codigo: codigo });
  const r = data as Reserva | null;
  if (error || !r) return new Response("No encontramos esa reserva.", { status: 404 });
  if (r.estado !== "confirmada") return new Response("La reserva no está confirmada.", { status: 409 });

  const link = `${new URL(req.url).origin}/reserva/${r.codigo}`;
  const resto = r.precio - r.cobrado;
  const ics = archivoIcs({
    uid: `${r.codigo}@villars-padel`,
    inicio: r.inicio,
    fin: r.fin,
    titulo: `Pádel en ${CLUB.nombre}`,
    lugar: CLUB.direccion,
    descripcion: `Turno a nombre de ${r.nombre}.${resto > 0 ? ` Resto a pagar en la cancha: $ ${resto.toLocaleString("es-AR")}.` : ""}\nMapa: ${CLUB.mapa}\nTu reserva: ${link}`,
    url: link,
  });
  return new Response(ics, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="turno-villars-padel.ics"',
      "Cache-Control": "no-store",
    },
  });
}
