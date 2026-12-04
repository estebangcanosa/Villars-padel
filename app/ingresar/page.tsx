"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { Barra, Pie } from "@/components/Marco";
import Ingreso, { NuevaClave } from "@/components/Ingreso";

function Contenido() {
  const router = useRouter();
  const volver = useSearchParams().get("volver") || "/";
  const destino = volver.startsWith("/") && !volver.startsWith("//") ? volver : "/";
  const [nuevaClave, setNuevaClave] = useState(false);

  useEffect(() => {
    const ir = () => router.replace(destino === "/ingresar" ? "/" : destino);
    supabase.auth.getSession().then(({ data }) => { if (data.session && !location.hash.includes("type=recovery")) ir(); });
    const { data: sub } = supabase.auth.onAuthStateChange((evento) => {
      if (evento === "PASSWORD_RECOVERY") setNuevaClave(true);
      else if (evento === "SIGNED_IN" && !location.hash.includes("type=recovery")) ir();
    });
    return () => sub.subscription.unsubscribe();
  }, [router, destino]);

  return nuevaClave ? (
    <NuevaClave onListo={() => router.replace(destino)} />
  ) : (
    <Ingreso
      titulo="Ingresar"
      bajada="Con tu cuenta reservás más rápido, ves tus reservas y te anotás en partidos. Para reservar un turno no es obligatoria."
      datosJugador
      volverA={`/ingresar?volver=${encodeURIComponent(destino)}`}
    />
  );
}

export default function PaginaIngresar() {
  return (
    <>
      <Barra derecha={<span />} />
      <main>
        <div className="contenedor" style={{ paddingTop: 32, maxWidth: 420 }}>
          <Suspense fallback={<div className="esqueleto" style={{ height: 300 }} />}>
            <Contenido />
          </Suspense>
        </div>
      </main>
      <Pie />
    </>
  );
}
