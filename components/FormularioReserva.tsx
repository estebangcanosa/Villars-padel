"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { fechaLarga, InfoPublica, pesos, Turno } from "@/lib/formato";
import { guardarReservaLocal } from "@/lib/misReservas";
import { datosDe, useSesion } from "@/lib/sesion";

type Props = {
  turno: Turno;
  fecha: string;
  info: InfoPublica;
  onCerrar: () => void;
  onTurnoTomado: () => void;
};

export default function FormularioReserva({ turno, fecha, info, onCerrar, onTurnoTomado }: Props) {
  const router = useRouter();
  const [nombre, setNombre] = useState("");
  const [celular, setCelular] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState("");
  const { user } = useSesion();
  // Cupón de descuento (opcional)
  const [verCupon, setVerCupon] = useState(false);
  const [codigo, setCodigo] = useState("");
  const [cupon, setCupon] = useState<{ codigo: string; nombre: string; descuento: number; precio_final: number } | null>(null);
  const [errorCupon, setErrorCupon] = useState("");
  const [probando, setProbando] = useState(false);

  // Si tiene cuenta, completa nombre y celular solos
  useEffect(() => {
    if (!user) return;
    const d = datosDe(user);
    setNombre((n) => n || d.nombre);
    setCelular((c) => c || d.celular);
  }, [user]);

  const precio = cupon ? cupon.precio_final : turno.precio;
  const sena = Math.min(info.sena, precio);

  async function aplicarCupon() {
    setErrorCupon("");
    setProbando(true);
    const { data, error } = await supabase.rpc("ver_cupon", { p_codigo: codigo, p_inicio: turno.inicio, p_celular: celular });
    setProbando(false);
    if (error) { setCupon(null); setErrorCupon(error.message); return; }
    setCupon(data);
  }

  async function reservar(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setEnviando(true);
    const { data, error } = await supabase.rpc("crear_reserva", {
      p_inicio: turno.inicio,
      p_nombre: nombre,
      p_celular: celular,
      p_cupon: cupon?.codigo ?? null,
    });
    if (error || !data) {
      setEnviando(false);
      setError(error?.message ?? "No se pudo reservar. Probá de nuevo.");
      if (error?.message?.includes("turno") && !error.message.includes("cupón")) onTurnoTomado();
      return;
    }
    guardarReservaLocal(String(data));
    if (user) {
      const d = datosDe(user);
      if (d.nombre !== nombre.trim() || d.celular !== celular.trim())
        await supabase.auth.updateUser({ data: { nombre: nombre.trim(), celular: celular.trim() } });
    }
    router.push(`/reserva/${data}`);
  }

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="titulo-reserva">
        <div className="hoja-cabeza">
          <div>
            <h2 id="titulo-reserva" style={{ fontSize: 26 }}>
              {turno.hora} a {turno.hora_fin}
            </h2>
            <div className="ayuda" style={{ marginTop: 4 }}>{fechaLarga(fecha)}</div>
          </div>
          <button className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>

        <div className="caja" style={{ marginBottom: 16 }}>
          <div className="fila"><span>Turno</span><b style={cupon ? { textDecoration: "line-through", opacity: 0.6 } : undefined}>{pesos(turno.precio)}</b></div>
          {cupon ? (
            <>
              <div className="fila"><span>Cupón {cupon.codigo}</span><b style={{ color: "var(--lima)" }}>−{pesos(cupon.descuento)}</b></div>
              <div className="fila"><span>Total</span><b>{precio === 0 ? "Gratis" : pesos(precio)}</b></div>
            </>
          ) : null}
          {sena > 0 && sena < precio ? (
            <>
              <div className="fila"><span>Seña ahora (transferencia)</span><b>{pesos(sena)}</b></div>
              <div className="fila"><span>Resto en la cancha</span><b>{pesos(precio - sena)}</b></div>
            </>
          ) : null}
        </div>

        <form onSubmit={reservar}>
          <div className="campo">
            <label htmlFor="nombre">Tu nombre</label>
            <input id="nombre" autoComplete="name" required minLength={2} maxLength={60}
              value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Ej. Juan Pérez" />
          </div>
          <div className="campo">
            <label htmlFor="celular">Tu celular (WhatsApp)</label>
            <input id="celular" type="tel" inputMode="tel" autoComplete="tel" required
              value={celular} onChange={(e) => setCelular(e.target.value)} placeholder="Ej. 11 1234-5678" />
          </div>

          {!verCupon && !cupon ? (
            <button type="button" className="link" style={{ fontSize: 14, marginBottom: 12 }} onClick={() => setVerCupon(true)}>¿Tenés un cupón de descuento?</button>
          ) : cupon ? (
            <p className="ayuda" style={{ marginTop: -4 }}>
              <span className="insignia ok">✓ {cupon.nombre}</span>
              <button type="button" className="link" style={{ fontSize: 13 }} onClick={() => { setCupon(null); setCodigo(""); }}>Quitar</button>
            </p>
          ) : (
            <div className="campo">
              <label htmlFor="cupon">Cupón de descuento</label>
              <div style={{ display: "flex", gap: 8 }}>
                <input id="cupon" autoCapitalize="characters" value={codigo} onChange={(e) => setCodigo(e.target.value.toUpperCase())} placeholder="Ej. VERANO20" />
                <button type="button" className="btn btn-chico btn-secundario" disabled={!codigo.trim() || probando} onClick={aplicarCupon}>
                  {probando ? "…" : "Aplicar"}
                </button>
              </div>
              {errorCupon ? <span className="error" role="alert" style={{ display: "block", marginTop: 6 }}>{errorCupon}</span> : null}
            </div>
          )}

          {error ? <p className="error" role="alert">{error}</p> : null}

          {!user ? (
            <p className="ayuda" style={{ marginTop: -4 }}>
              No necesitás cuenta. Si querés guardar tu historial, <a href={`/ingresar?volver=/`} style={{ color: "var(--lima)" }}>ingresá</a>.
            </p>
          ) : (
            <p className="ayuda" style={{ marginTop: -4 }}>La reserva queda guardada en tu cuenta ({user.email}).</p>
          )}

          <p className="ayuda" style={{ textAlign: "center" }}>
            {info.horas_cancelacion > 0
              ? `Cancelación gratis hasta ${info.horas_cancelacion} h antes del turno.`
              : "Cancelación gratis hasta el horario del turno."}{" "}
            Si llueve, te devolvemos la seña.
          </p>

          <button className="btn btn-bloque" disabled={enviando}>
            {enviando ? "Reservando…" : precio === 0 ? "Reservar gratis" : "Reservar y ver datos de pago"}
          </button>
          <p className="ayuda" style={{ textAlign: "center", marginBottom: 0 }}>
            Te guardamos el turno {info.minutos_vencimiento} minutos para que mandes la seña.
          </p>
        </form>

        <p className="ayuda" style={{ textAlign: "center", margin: "16px 0 0", paddingTop: 14, borderTop: "1px solid var(--linea)" }}>
          ¿Te faltan jugadores? <a href={`/partidos/nuevo?fecha=${fecha}&inicio=${encodeURIComponent(turno.inicio)}`} style={{ color: "var(--lima)" }}>Armá un partido en este horario</a> y compartilo en el grupo Falta 1.
        </p>
      </div>
    </div>
  );
}
