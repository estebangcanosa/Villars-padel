"use client";

import { useCallback, useEffect, useState } from "react";
import { rpc } from "@/lib/admin";
import { useSocio } from "@/components/admin/Panel";

type Socio = { email: string; nombre: string; creado_at: string };

export default function Socios() {
  const { email: yo } = useSocio();
  const [socios, setSocios] = useState<Socio[] | null>(null);
  const [email, setEmail] = useState("");
  const [nombre, setNombre] = useState("");
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  const cargar = useCallback(() => { rpc<Socio[]>("admin_socios").then(setSocios); }, []);
  useEffect(cargar, [cargar]);

  async function agregar(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setOk("");
    try {
      await rpc("admin_agregar_socio", { p_email: email, p_nombre: nombre });
      setOk(`Listo. Avisale a ${nombre || email} que entre a ${location.origin}/admin, entre con Google o toque “No tengo cuenta: crear una” usando ese mismo email.`);
      setEmail(""); setNombre(""); cargar();
    } catch (err) { setError((err as Error).message); }
  }

  async function quitar(s: Socio) {
    if (!confirm(`¿Quitarle el acceso al panel a ${s.nombre || s.email}?`)) return;
    try { await rpc("admin_quitar_socio", { p_email: s.email }); cargar(); } catch (e) { alert((e as Error).message); }
  }

  return (
    <>
      <div className="cabecera-admin"><h1>Socios</h1></div>
      <p className="ayuda" style={{ marginTop: -8 }}>Las personas de esta lista pueden entrar al panel y hacer todo.</p>

      <div style={{ display: "grid", gap: 8, marginBottom: 24 }}>
        {socios === null ? <div className="esqueleto" /> : socios.map((s) => (
          <div key={s.email} className="caja fila" style={{ alignItems: "center" }}>
            <span>
              <b style={{ color: "var(--blanco)" }}>{s.nombre || s.email.split("@")[0]}</b>
              {s.email === yo ? <span className="insignia ok" style={{ marginLeft: 8 }}>Vos</span> : null}
              <span className="mini" style={{ display: "block" }}>{s.email}</span>
            </span>
            {s.email !== yo ? <button className="btn btn-chico btn-peligro" onClick={() => quitar(s)}>Quitar</button> : null}
          </div>
        ))}
      </div>

      <form className="caja" onSubmit={agregar}>
        <h2 style={{ fontSize: 20, marginBottom: 12 }}>Agregar socio</h2>
        <div className="campo"><label htmlFor="s-e">Email</label><input id="s-e" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <div className="campo"><label htmlFor="s-n">Nombre</label><input id="s-n" value={nombre} onChange={(e) => setNombre(e.target.value)} /></div>
        {error ? <p className="error">{error}</p> : null}
        {ok ? <p className="ok-msj" style={{ marginBottom: 12 }}>{ok}</p> : null}
        <button className="btn btn-chico">Agregar</button>
      </form>
    </>
  );
}
