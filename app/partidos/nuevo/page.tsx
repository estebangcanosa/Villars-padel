"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { Barra, Pie } from "@/components/Marco";
import Calendario from "@/components/Calendario";
import PerfilJugador, { SelectorGenero, SelectorNivel, SelectorSexo } from "@/components/partidos/PerfilJugador";
import { usePerfil } from "@/lib/sesion";
import { fechaLarga, InfoPublica, pesos, Turno } from "@/lib/formato";
import { Genero, nivelTexto, Perfil, Sexo } from "@/lib/partidos";

type Eleccion = { turno: Turno; fecha: string; info: InfoPublica } | null;

export default function PaginaNuevoPartido() {
  return <Suspense fallback={null}><NuevoPartido /></Suspense>;
}

function NuevoPartido() {
  const { user, perfil, setPerfil, cargando } = usePerfil();
  const [eleccion, setEleccion] = useState<Eleccion>(null);
  const [recargar, setRecargar] = useState(0);
  const params = useSearchParams();

  // Viene desde "Reservar" con un turno ya elegido (?fecha=…&inicio=…)
  useEffect(() => {
    const fecha = params.get("fecha"), inicio = params.get("inicio");
    if (!perfil || !fecha || !inicio) return;
    Promise.all([supabase.rpc("info_publica"), supabase.rpc("turnos_del_dia", { p_fecha: fecha })]).then(([i, t]) => {
      const turno = ((t.data as Turno[]) ?? []).find((x) => new Date(x.inicio).getTime() === new Date(inicio).getTime());
      if (turno?.estado === "libre" && i.data) setEleccion({ turno, fecha, info: i.data as InfoPublica });
    });
  }, [perfil, params]);

  return (
    <>
      <Barra />
      <main>
        <div className="contenedor" style={{ paddingTop: 24 }}>
          <p className="mini"><Link href="/partidos" style={{ color: "var(--texto-suave)" }}>‹ Partidos</Link></p>
          <h1 style={{ fontSize: 30 }}>Armar un partido</h1>
          <p className="ayuda">Elegí un turno libre. Queda reservado mientras se suman los otros 3 jugadores.</p>

          {cargando ? <div className="esqueleto" style={{ height: 200 }} /> : null}
          {!cargando && !user ? (
            <div className="vacio">
              Para armar un partido tenés que ingresar con tu cuenta.
              <div style={{ marginTop: 16 }}><Link className="btn" href="/ingresar?volver=/partidos/nuevo">Ingresar o crear cuenta</Link></div>
            </div>
          ) : null}
          {!cargando && user && !perfil ? (
            <PerfilJugador perfil={null} titulo="Primero, tu perfil de jugador" onGuardado={setPerfil} />
          ) : null}
          {perfil ? (
            <Calendario textoBoton="Elegir" recargar={recargar} onReservar={(turno, fecha, info) => setEleccion({ turno, fecha, info })} />
          ) : null}
        </div>
      </main>
      <Pie />
      {eleccion && perfil ? (
        <FormularioPartido {...eleccion} perfil={perfil} onPerfil={setPerfil}
          onCerrar={() => setEleccion(null)} onTurnoTomado={() => setRecargar((n) => n + 1)} />
      ) : null}
    </>
  );
}

function FormularioPartido({ turno, fecha, perfil, onPerfil, onCerrar, onTurnoTomado }: {
  turno: Turno; fecha: string; info: InfoPublica; perfil: Perfil; onPerfil: (p: Perfil) => void; onCerrar: () => void; onTurnoTomado: () => void;
}) {
  const router = useRouter();
  const miNivel = perfil.nivel_verificado ?? perfil.nivel;
  const [sexo, setSexo] = useState<Sexo | "">(perfil.sexo ?? "");
  // Por defecto: una categoría arriba y una abajo de la propia
  const [desde, setDesde] = useState<number | "">(Math.min(9, miNivel + 1));
  const [hasta, setHasta] = useState<number | "">(Math.max(1, miNivel - 1));
  const [nota, setNota] = useState("");
  const [genero, setGenero] = useState<Genero>("indistinto");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  async function crear(e: React.FormEvent) {
    e.preventDefault();
    const faltaSexo = genero !== "indistinto" && !perfil.sexo;
    if (faltaSexo && !sexo) return setError("Elegí si sos hombre o mujer.");
    setError(""); setEnviando(true);
    if (faltaSexo) {
      const r = await supabase.rpc("guardar_perfil", { p_nombre: perfil.nombre, p_celular: perfil.celular, p_nivel: perfil.nivel, p_sexo: sexo });
      if (r.error) { setEnviando(false); return setError(r.error.message); }
      onPerfil(r.data as Perfil);
    }
    const { data, error } = await supabase.rpc("crear_partido", {
      p_inicio: turno.inicio, p_nivel_min: hasta || null, p_nivel_max: desde || null, p_nota: nota, p_genero: genero,
    });
    if (error || !data) {
      setEnviando(false);
      setError(error?.message ?? "No se pudo crear el partido.");
      if (error?.message?.includes("turno")) onTurnoTomado();
      return;
    }
    router.push(`/partidos/${data}?nuevo=1`);
  }

  return (
    <div className="fondo-modal" onClick={onCerrar}>
      <div className="hoja" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="titulo-partido">
        <div className="hoja-cabeza">
          <div>
            <h2 id="titulo-partido" style={{ fontSize: 26 }}>{turno.hora} a {turno.hora_fin}</h2>
            <div className="ayuda" style={{ marginTop: 4 }}>{fechaLarga(fecha)}</div>
          </div>
          <button className="cerrar" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <div className="caja" style={{ marginBottom: 16 }}>
          <div className="fila"><span>Turno</span><b>{pesos(turno.precio)}</b></div>
          <div className="fila"><span>Cada jugador</span><b>{pesos(Math.round(turno.precio / 4))}</b></div>
          <p className="mini" style={{ margin: "6px 0 0" }}>Se paga en el club. No hace falta seña.</p>
        </div>
        <form onSubmit={crear}>
          <div className="campo">
            <label>¿Para qué categorías? <span className="mini">(vos sos {nivelTexto(miNivel)})</span></label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <div><label htmlFor="np-desde" className="mini">Desde</label>
                <SelectorNivel id="np-desde" valor={desde} onCambio={setDesde} vacio="Cualquiera" /></div>
              <div><label htmlFor="np-hasta" className="mini">Hasta</label>
                <SelectorNivel id="np-hasta" valor={hasta} onCambio={setHasta} vacio="Cualquiera" /></div>
            </div>
            <span className="ayuda">Sólo se pueden anotar jugadores de estas categorías.</span>
          </div>
          <div className="campo">
            <label>¿Quiénes juegan?</label>
            <div><SelectorGenero valor={genero} onCambio={setGenero} /></div>
            {genero === "mixto" ? <span className="ayuda">2 hombres y 2 mujeres.</span> : null}
          </div>
          {genero !== "indistinto" && !perfil.sexo ? (
            <div className="campo">
              <label>¿Vos sos hombre o mujer?</label>
              <div><SelectorSexo valor={sexo} onCambio={setSexo} /></div>
            </div>
          ) : null}
          <div className="campo">
            <label htmlFor="np-nota">Nota (opcional)</label>
            <input id="np-nota" maxLength={200} value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Ej. Partido tranqui, traigo pelotas" />
          </div>
          {error ? <p className="error" role="alert">{error}</p> : null}
          <button className="btn btn-bloque" disabled={enviando}>{enviando ? "Creando…" : "Crear partido y compartir"}</button>
        </form>
      </div>
    </div>
  );
}
