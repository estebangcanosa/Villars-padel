"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { Barra, Pie } from "@/components/Marco";
import { datosDe, primerNombre, usePerfil, useSesion } from "@/lib/sesion";
import PerfilJugador from "@/components/partidos/PerfilJugador";
import { celularLindo, fechaCortaDeInstante, horaDeInstante, pesos } from "@/lib/formato";

type Item = { codigo: string; estado: string; inicio: string; fin: string; precio: number; cobrado: number };

const ESTADOS: Record<string, { texto: string; clase: string }> = {
  pendiente: { texto: "Falta la seña", clase: "pendiente" },
  confirmada: { texto: "Confirmada", clase: "ok" },
  cancelada: { texto: "Cancelada", clase: "" },
  vencida: { texto: "Venció sin pagar", clase: "" },
  ausente: { texto: "No asistió", clase: "" },
};

export default function MisReservas() {
  const { user, cargando } = useSesion();
  const [items, setItems] = useState<Item[] | null>(null);

  useEffect(() => {
    if (!user) return;
    supabase.rpc("mis_reservas").then(({ data }) => setItems((data as Item[]) ?? []));
  }, [user]);

  const ahora = Date.now();
  const proximas = (items ?? []).filter((r) => new Date(r.fin).getTime() > ahora && ["pendiente", "confirmada"].includes(r.estado)).reverse();
  const anteriores = (items ?? []).filter((r) => !proximas.includes(r));
  const jugadas = anteriores.filter((r) => r.estado === "confirmada").length;

  return (
    <>
      <Barra />
      <main>
        <div className="contenedor" style={{ paddingTop: 24 }}>
          {cargando ? <div className="esqueleto" style={{ height: 200 }} /> : null}
          {!cargando && !user ? (
            <div className="vacio">
              Para ver tu historial tenés que ingresar con tu cuenta.
              <div style={{ marginTop: 16 }}><Link className="btn" href="/ingresar?volver=/mis-reservas">Ingresar</Link></div>
            </div>
          ) : null}

          {user ? (
            <>
              <h1 style={{ fontSize: 30 }}>Hola, {primerNombre(user)} 👋</h1>
              <p className="ayuda">
                {jugadas ? `Ya jugaste ${jugadas} ${jugadas === 1 ? "turno" : "turnos"} con nosotros.` : "Acá vas a ver todas tus reservas."}
              </p>

              <h2 style={{ fontSize: 20, margin: "22px 0 10px" }}>Próximos turnos</h2>
              {items === null ? <div className="esqueleto" /> : null}
              {items && !proximas.length ? (
                <div className="vacio" style={{ padding: 20 }}>
                  No tenés turnos reservados.
                  <div style={{ marginTop: 12 }}><Link className="btn" href="/">Reservar</Link></div>
                </div>
              ) : null}
              <div style={{ display: "grid", gap: 10 }}>
                {proximas.map((r) => <Fila key={r.codigo} r={r} />)}
              </div>

              {anteriores.length ? (
                <>
                  <h2 style={{ fontSize: 20, margin: "28px 0 10px" }}>Historial</h2>
                  <div style={{ display: "grid", gap: 8 }}>
                    {anteriores.map((r) => <Fila key={r.codigo} r={r} />)}
                  </div>
                </>
              ) : null}

              <MisDatos />
              <PerfilDeJugador />
            </>
          ) : null}
        </div>
      </main>
      <Pie />
    </>
  );
}

function Fila({ r }: { r: Item }) {
  const e = ESTADOS[r.estado] ?? { texto: r.estado, clase: "" };
  return (
    <Link href={`/reserva/${r.codigo}`} className="turno" style={{ textDecoration: "none", opacity: ["cancelada", "vencida", "ausente"].includes(r.estado) ? 0.6 : 1 }}>
      <div>
        <div className="turno-hora" style={{ fontSize: 19 }}>
          {fechaCortaDeInstante(r.inicio)} <small>{horaDeInstante(r.inicio)} a {horaDeInstante(r.fin)}</small>
        </div>
        <div className="turno-precio">{pesos(r.precio)}</div>
      </div>
      <span className={`insignia ${e.clase}`}>{e.texto}</span>
    </Link>
  );
}

function MisDatos() {
  const { user } = useSesion();
  const inicial = datosDe(user);
  const [nombre, setNombre] = useState(inicial.nombre);
  const [celular, setCelular] = useState(inicial.celular);
  const [ok, setOk] = useState(false);

  useEffect(() => { const d = datosDe(user); setNombre(d.nombre); setCelular(d.celular); }, [user]);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    await supabase.auth.updateUser({ data: { nombre: nombre.trim(), celular: celular.trim() } });
    setOk(true); setTimeout(() => setOk(false), 2500);
  }

  return (
    <form className="caja" style={{ marginTop: 32 }} onSubmit={guardar}>
      <h2 style={{ fontSize: 20, marginBottom: 4 }}>Mis datos</h2>
      <p className="ayuda" style={{ marginTop: 0 }}>Se completan solos cuando reservás. Cuenta: {inicial.email}</p>
      <div className="campo"><label htmlFor="md-n">Nombre</label><input id="md-n" value={nombre} onChange={(e) => setNombre(e.target.value)} /></div>
      <div className="campo">
        <label htmlFor="md-c">Celular (WhatsApp)</label>
        <input id="md-c" type="tel" value={celular} onChange={(e) => setCelular(e.target.value)} placeholder="Ej. 11 7658-5684" />
        {celular ? <span className="ayuda">{celularLindo(celular)}</span> : null}
      </div>
      <button className="btn btn-chico">Guardar</button>
      {ok ? <p className="ok-msj">Guardado ✓</p> : null}
    </form>
  );
}

function PerfilDeJugador() {
  const { perfil, setPerfil, cargando } = usePerfil();
  if (cargando) return null;
  return (
    <div id="perfil" style={{ marginTop: 16 }}>
      <PerfilJugador perfil={perfil} titulo="Perfil de jugador (partidos)"
        bajada="Tu categoría para anotarte en partidos y aparecer en el ranking." onGuardado={setPerfil} />
      <p className="mini" style={{ marginTop: 8 }}><Link href="/partidos" style={{ color: "var(--texto-suave)" }}>Ver partidos ›</Link></p>
    </div>
  );
}
