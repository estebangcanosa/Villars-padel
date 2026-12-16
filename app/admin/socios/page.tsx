"use client";

import { useCallback, useEffect, useState } from "react";
import { rpc } from "@/lib/admin";
import { useSocio } from "@/components/admin/Panel";
import { avisarError, confirmar } from "@/components/Dialogos";

type Miembro = { email: string; nombre: string; rol: "socio" | "empleado"; creado_at: string };

export default function Equipo() {
  const { email: yo } = useSocio();
  const [equipo, setEquipo] = useState<Miembro[] | null>(null);
  const [email, setEmail] = useState("");
  const [nombre, setNombre] = useState("");
  const [rol, setRol] = useState<"socio" | "empleado">("empleado");
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  const cargar = useCallback(() => { rpc<Miembro[]>("admin_socios").then(setEquipo); }, []);
  useEffect(cargar, [cargar]);

  async function agregar(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setOk("");
    try {
      await rpc("admin_agregar_socio", { p_email: email, p_nombre: nombre, p_rol: rol });
      setOk(`Listo. Avisale a ${nombre || email} que entre a ${location.origin}/admin con Google o tocando “No tengo cuenta: crear una” con ese mismo email.`);
      setEmail(""); setNombre(""); cargar();
    } catch (err) { setError((err as Error).message); }
  }

  async function quitar(m: Miembro) {
    if (!(await confirmar({ titulo: `¿Quitarle el acceso a ${m.nombre || m.email}?`, texto: "Ya no va a poder entrar al panel.", si: "Quitar acceso", no: "Mantener acceso", peligro: true }))) return;
    try { await rpc("admin_quitar_socio", { p_email: m.email }); cargar(); } catch (e) { avisarError(e); }
  }

  async function cambiarRol(m: Miembro) {
    const nuevo = m.rol === "socio" ? "empleado" : "socio";
    if (!(await confirmar({ titulo: `¿Pasar a ${m.nombre || m.email} a ${nuevo}?`, texto: nuevo === "socio" ? "Va a poder hacer también lo que sólo pueden los socios." : "Deja de poder hacer lo que sólo pueden los socios.", si: `Pasar a ${nuevo}`, no: `Dejar como ${m.rol}` }))) return;
    try { await rpc("admin_cambiar_rol", { p_email: m.email, p_rol: nuevo }); cargar(); } catch (e) { avisarError(e); }
  }

  const grupos: { rol: Miembro["rol"]; titulo: string }[] = [
    { rol: "socio", titulo: "Socios" },
    { rol: "empleado", titulo: "Empleados" },
  ];

  return (
    <>
      <div className="cabecera-admin"><h1>Equipo</h1></div>

      <div className="caja" style={{ marginBottom: 20 }}>
        <div className="fila"><span><b style={{ color: "var(--blanco)" }}>Socio</b></span><span className="mini">Acceso total</span></div>
        <div className="fila">
          <span><b style={{ color: "var(--blanco)" }}>Empleado</b></span>
          <span className="mini" style={{ textAlign: "right" }}>Agenda (confirmar, cobrar, cargar reservas, bloquear) y Ventas (vender, ver el día)</span>
        </div>
        <p className="ayuda" style={{ marginBottom: 0 }}>
          Un empleado <b>no puede</b>: modificar stock ni productos, cambiar precios, cargar turnos gratis, anular cobros o ventas,
          tocar horarios, tarifas o turnos fijos, ver Ingresos o Cambios, ni agregar gente al equipo.
        </p>
      </div>

      {equipo === null ? <div className="esqueleto" /> : grupos.map((g) => {
        const lista = equipo.filter((m) => (m.rol ?? "socio") === g.rol);
        return (
          <section key={g.rol} style={{ marginBottom: 20 }}>
            <h2 style={{ fontSize: 20, marginBottom: 8 }}>{g.titulo}</h2>
            {!lista.length ? <div className="vacio" style={{ padding: 14 }}>Ninguno todavía.</div> : null}
            <div style={{ display: "grid", gap: 8 }}>
              {lista.map((m) => (
                <div key={m.email} className="caja">
                  <div className="fila" style={{ alignItems: "center" }}>
                    <span>
                      <b style={{ color: "var(--blanco)" }}>{m.nombre || m.email.split("@")[0]}</b>
                      {m.email === yo ? <span className="insignia ok" style={{ marginLeft: 8 }}>Vos</span> : null}
                      <span className="mini" style={{ display: "block" }}>{m.email}</span>
                    </span>
                  </div>
                  {m.email !== yo ? (
                    <div className="acciones" style={{ display: "flex", gap: 8, marginTop: 8 }}>
                      <button className="btn btn-chico btn-secundario" onClick={() => cambiarRol(m)}>
                        Pasar a {m.rol === "socio" ? "empleado" : "socio"}
                      </button>
                      <button className="btn btn-chico btn-peligro" onClick={() => quitar(m)}>Quitar</button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </section>
        );
      })}

      <form className="caja" onSubmit={agregar}>
        <h2 style={{ fontSize: 20, marginBottom: 12 }}>Agregar al equipo</h2>
        <div className="campo"><label htmlFor="s-e">Email</label><input id="s-e" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <div className="campo"><label htmlFor="s-n">Nombre</label><input id="s-n" value={nombre} onChange={(e) => setNombre(e.target.value)} /></div>
        <div className="campo">
          <label>Rol</label>
          <div className="segmentado" role="group" aria-label="Rol" style={{ width: "fit-content" }}>
            <button type="button" aria-pressed={rol === "empleado"} onClick={() => setRol("empleado")}>Empleado</button>
            <button type="button" aria-pressed={rol === "socio"} onClick={() => setRol("socio")}>Socio</button>
          </div>
        </div>
        {error ? <p className="error">{error}</p> : null}
        {ok ? <p className="ok-msj" style={{ marginBottom: 12 }}>{ok}</p> : null}
        <button className="btn btn-chico">Agregar</button>
      </form>
    </>
  );
}
