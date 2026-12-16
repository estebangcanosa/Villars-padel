"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { Barra, Pie } from "@/components/Marco";
import { fechaCortaDeInstante, fechaDeInstante, fechaLarga, horaDeInstante, linkWhatsApp, pesos } from "@/lib/formato";
import { guardarReservaLocal } from "@/lib/misReservas";
import { avisarError, confirmar } from "@/components/Dialogos";

type Reserva = {
  codigo: string;
  estado: "pendiente" | "confirmada" | "cancelada" | "vencida" | "ausente";
  inicio: string;
  fin: string;
  nombre: string;
  precio: number;
  sena: number;
  cobrado: number;
  descuento: number;
  cupon: string | null;
  vence_at: string | null;
  puede_cancelar: boolean;
  horas_cancelacion: number;
  texto_cancelacion: string;
  alias: string;
  titular: string;
  whatsapp: string;
};

function useCuentaRegresiva(hasta: string | null) {
  const [resta, setResta] = useState(0);
  useEffect(() => {
    if (!hasta) return;
    const calc = () => setResta(Math.max(0, new Date(hasta).getTime() - Date.now()));
    calc();
    const t = setInterval(calc, 1000);
    return () => clearInterval(t);
  }, [hasta]);
  const m = Math.floor(resta / 60000);
  const s = Math.floor((resta % 60000) / 1000);
  return { resta, texto: `${m}:${String(s).padStart(2, "0")}` };
}

function BotonCopiar({ texto, etiqueta }: { texto: string; etiqueta: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-chico btn-secundario"
      onClick={async () => {
        try { await navigator.clipboard.writeText(texto); setOk(true); setTimeout(() => setOk(false), 2000); } catch {}
      }}
    >
      {ok ? "¡Copiado!" : etiqueta}
    </button>
  );
}

export default function PaginaReserva() {
  const { codigo } = useParams<{ codigo: string }>();
  const [r, setR] = useState<Reserva | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [cancelando, setCancelando] = useState(false);
  const { resta, texto: reloj } = useCuentaRegresiva(r?.estado === "pendiente" ? r.vence_at : null);

  const cargar = useCallback(async () => {
    const { data, error } = await supabase.rpc("ver_reserva", { p_codigo: codigo });
    setCargando(false);
    if (error) return setError("No pudimos cargar la reserva. Revisá el link.");
    setR((data as Reserva) ?? null);
  }, [codigo]);

  useEffect(() => {
    guardarReservaLocal(codigo);
    cargar();
  }, [codigo, cargar]);

  // Mientras está pendiente, revisa cada 20 s si ya la confirmaron
  useEffect(() => {
    if (r?.estado !== "pendiente") return;
    const t = setInterval(cargar, 20_000);
    return () => clearInterval(t);
  }, [r?.estado, cargar]);

  // Cuando llega a cero, recarga para mostrar "vencida"
  useEffect(() => {
    if (r?.estado === "pendiente" && r.vence_at && resta === 0 && new Date(r.vence_at).getTime() <= Date.now()) cargar();
  }, [resta, r, cargar]);

  async function cancelar() {
    if (!r) return;
    // Qué pasa con la seña depende del estado de la reserva
    const sena = r.estado === "pendiente"
      ? "Todavía no registramos tu seña, así que no hay nada que devolver. Si ya la transferiste, escribinos por WhatsApp antes de cancelar."
      : r.cobrado > 0
        ? `Pagaste ${pesos(r.cobrado)}. ${r.texto_cancelacion}`
        : "No pagaste nada todavía, así que no hay nada que devolver.";
    const ok = await confirmar({
      titulo: "¿Cancelar tu turno?",
      texto: `${fechaLarga(fechaDeInstante(r.inicio))} a las ${horaDeInstante(r.inicio)}. El turno se libera para otra persona.\n\n${sena}`,
      si: "Cancelar mi turno", no: "Mantener mi turno", peligro: true,
    });
    if (!ok) return;
    setCancelando(true);
    const { data, error } = await supabase.rpc("cancelar_reserva", { p_codigo: codigo });
    setCancelando(false);
    if (error) return avisarError(error);
    setR(data as Reserva);
  }

  const link = typeof window !== "undefined" ? window.location.href : "";

  return (
    <>
      <Barra />
      <main>
        <div className="contenedor" style={{ paddingTop: 24 }}>
          {cargando ? <div className="esqueleto" style={{ height: 200 }} /> : null}
          {!cargando && (error || !r) ? (
            <div className="vacio">
              {error || "No encontramos esta reserva."}
              <div style={{ marginTop: 16 }}><Link className="btn" href="/">Ver turnos</Link></div>
            </div>
          ) : null}

          {r ? <DetalleReserva r={r} reloj={reloj} link={link} cancelando={cancelando} onCancelar={cancelar} /> : null}
        </div>
      </main>
      <Pie />
    </>
  );
}

function DetalleReserva({ r, reloj, link, cancelando, onCancelar }: {
  r: Reserva; reloj: string; link: string; cancelando: boolean; onCancelar: () => void;
}) {
  const fecha = fechaLarga(fechaDeInstante(r.inicio));
  const hora = horaDeInstante(r.inicio);
  const horaFin = horaDeInstante(r.fin);
  const aPagar = r.sena > 0 ? r.sena : r.precio;

  const mensaje =
    `¡Hola! Soy ${r.nombre}. Reservé el turno del ${fechaCortaDeInstante(r.inicio)} a las ${hora}. ` +
    `Te mando el comprobante de la seña (${pesos(aPagar)}).\nMi reserva: ${link}`;

  const titulos = {
    pendiente: "¡Turno reservado! Falta la seña",
    confirmada: "¡Listo, turno confirmado!",
    cancelada: "Reserva cancelada",
    vencida: "Se venció el tiempo para pagar",
    ausente: "Turno no utilizado",
  };

  return (
    <>
      <h1 style={{ fontSize: 30 }}>{titulos[r.estado]}</h1>

      <div className="caja" style={{ marginTop: 18 }}>
        <div className="turno-hora" style={{ fontSize: 28 }}>
          {hora} <small>a {horaFin}</small>
        </div>
        <div style={{ marginTop: 6 }}>{fecha}</div>
        <div className="ayuda" style={{ marginTop: 2 }}>A nombre de {r.nombre}</div>
        {r.cupon && r.descuento > 0 ? (
          <div className="ayuda" style={{ marginTop: 6 }}>
            <span className="insignia ok">Cupón {r.cupon}</span>
            {r.precio === 0 ? "Turno gratis 🎉" : <>Descuento de {pesos(r.descuento)} · turno {pesos(r.precio)}</>}
          </div>
        ) : null}
      </div>

      {r.estado === "pendiente" ? (
        <>
          <div className="aviso" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>Te guardamos el turno por</span>
            <b className="titulo" style={{ fontSize: 26, color: "var(--alerta)" }}>{reloj}</b>
          </div>

          <h2 style={{ fontSize: 20, marginTop: 24 }}>1. Transferí la seña</h2>
          <div className="caja" style={{ marginTop: 10 }}>
            <div className="fila" style={{ alignItems: "center" }}>
              <span>Alias</span>
              <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                <b>{r.alias}</b><BotonCopiar texto={r.alias} etiqueta="Copiar alias" />
              </span>
            </div>
            <div className="fila" style={{ alignItems: "center" }}>
              <span>Monto</span>
              <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {/* Sólo números: es lo que piden las apps del banco */}
                <b>{pesos(aPagar)}</b><BotonCopiar texto={String(aPagar)} etiqueta="Copiar monto" />
              </span>
            </div>
            <div className="fila"><span>Titular</span><b>{r.titular}</b></div>
            {r.sena < r.precio ? (
              <>
                <div className="separador" />
                <div className="fila"><span>Resto en la cancha</span><b>{pesos(r.precio - r.sena)}</b></div>
              </>
            ) : null}
          </div>

          <h2 style={{ fontSize: 20, marginTop: 24 }}>2. Mandanos el comprobante</h2>
          <a className="btn btn-whatsapp btn-bloque" style={{ marginTop: 10 }} href={linkWhatsApp(r.whatsapp, mensaje)} target="_blank" rel="noopener">
            Enviar comprobante por WhatsApp
          </a>
          <p className="ayuda">Cuando lo veamos, confirmamos el turno y esta pantalla cambia sola.</p>
        </>
      ) : null}

      {r.estado === "confirmada" ? (
        <a className="btn btn-secundario btn-bloque" style={{ marginTop: 16 }} href={`/api/reserva/${r.codigo}/calendario`} download="turno-villars-padel.ics">
          📅 Agregar al calendario
        </a>
      ) : null}

      {r.estado === "confirmada" && r.precio > 0 ? (
        <div className="caja" style={{ marginTop: 16 }}>
          <div className="fila"><span>Turno</span><b>{pesos(r.precio)}</b></div>
          <div className="fila"><span>Ya pagaste</span><b>{pesos(r.cobrado)}</b></div>
          {r.precio > r.cobrado ? (
            <div className="fila"><span>Resto en la cancha</span><b>{pesos(r.precio - r.cobrado)}</b></div>
          ) : null}
        </div>
      ) : null}

      {r.estado === "vencida" ? (
        <>
          <p>No nos llegó la seña a tiempo y el turno se liberó. Si ya transferiste, escribinos por WhatsApp y lo vemos.</p>
          <div style={{ display: "grid", gap: 10 }}>
            <Link className="btn btn-bloque" href="/">Elegir otro turno</Link>
            <a className="btn btn-whatsapp btn-bloque" href={linkWhatsApp(r.whatsapp, mensaje)} target="_blank" rel="noopener">Ya transferí, escribir por WhatsApp</a>
          </div>
        </>
      ) : null}

      {r.estado === "cancelada" ? (
        <>
          <p>El turno quedó libre para otra persona.</p>
          <Link className="btn btn-bloque" href="/">Ver turnos</Link>
        </>
      ) : null}

      {r.estado === "pendiente" || r.estado === "confirmada" ? (
        <div className="caja" style={{ marginTop: 24 }}>
          <b>Guardá este link</b>
          <p className="ayuda" style={{ margin: "4px 0 10px" }}>Con él podés ver o cancelar tu reserva. También queda en el mensaje de WhatsApp.</p>
          <BotonCopiar texto={link} etiqueta="Copiar link de mi reserva" />
        </div>
      ) : null}

      {(r.estado === "pendiente" || r.estado === "confirmada") ? (
        <div style={{ marginTop: 24 }}>
          {r.puede_cancelar ? (
            <>
              <button className="btn btn-peligro btn-bloque" onClick={onCancelar} disabled={cancelando}>
                {cancelando ? "Cancelando…" : "Cancelar turno"}
              </button>
              {r.estado === "confirmada" ? <p className="ayuda">{r.texto_cancelacion}</p> : null}
            </>
          ) : (
            <p className="ayuda">
              Faltan menos de {r.horas_cancelacion} h para el turno: ya no se puede cancelar desde acá. Si te surge algo, escribinos por WhatsApp.
            </p>
          )}
        </div>
      ) : null}
    </>
  );
}
