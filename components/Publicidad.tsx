"use client";

// Publicidad emergente de la portada. Se administra en Panel → Club → Ads.
//
// - <VentanaAd /> muestra UN aviso: el código pegado va dentro de un iframe aislado (ver SANDBOX_AD en lib/ads.ts) y la cruz,
//   afuera, para que el aviso no pueda taparla. La usan la portada y la vista previa del panel.
// - <Publicidad /> decide en la portada si corresponde: una vez por carga de la página, después de la animación de entrada
//   y sólo si el aviso estuvo listo en 4 segundos. Ante cualquier problema no muestra nada.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AD_CERRAR, AD_LISTO, documentoAd, FORMATOS, SANDBOX_AD, type AdVigente, type FormatoAd } from "@/lib/ads";
import { supabase } from "@/lib/supabase";

const LIMITE_MS = 4000;
const CLAVE = "vpc-ad-visto"; // localStorage: { id del aviso: último día que se vio }

export function VentanaAd({ codigo, formato, puede = true, limite = LIMITE_MS, onMostrar, onCerrar, onFalla }: {
  codigo: string; formato: FormatoAd;
  puede?: boolean;           // false = carga oculto y espera (ej. la animación de entrada)
  limite?: number;           // si en estos ms no hay nada para ver, se descarta
  onMostrar?: () => void; onCerrar: () => void; onFalla: () => void;
}) {
  const [listo, setListo] = useState(false);
  const visible = listo && puede;
  const marco = useRef<HTMLIFrameElement>(null);
  const cruz = useRef<HTMLButtonElement>(null);
  const documento = useMemo(() => documentoAd(codigo), [codigo]);
  const fn = useRef({ onMostrar, onCerrar, onFalla });
  fn.current = { onMostrar, onCerrar, onFalla };

  useLayoutEffect(() => {
    const oir = (e: MessageEvent) => {
      if (!marco.current || e.source !== marco.current.contentWindow) return;
      if (e.data === AD_LISTO) setListo(true);
      if (e.data === AD_CERRAR) fn.current.onCerrar();
    };
    window.addEventListener("message", oir);
    return () => window.removeEventListener("message", oir);
  }, []);

  useEffect(() => {
    if (listo) return;
    const t = setTimeout(() => fn.current.onFalla(), limite);
    return () => clearTimeout(t);
  }, [listo, limite]);

  // Abierta: foco en la cruz, Escape cierra y el fondo no scrollea (sin que la página se corra al sacar la barra de scroll).
  useEffect(() => {
    if (!visible) return;
    fn.current.onMostrar?.();
    const antes = document.activeElement;
    const html = document.documentElement, { overflow } = html.style, { paddingRight } = document.body.style;
    const barra = window.innerWidth - html.clientWidth;
    html.style.overflow = "hidden";
    if (barra > 0) document.body.style.paddingRight = `${barra}px`;
    cruz.current?.focus({ preventScroll: true });
    const tecla = (e: KeyboardEvent) => { if (e.key === "Escape") fn.current.onCerrar(); };
    window.addEventListener("keydown", tecla);
    return () => {
      window.removeEventListener("keydown", tecla);
      html.style.overflow = overflow;
      document.body.style.paddingRight = paddingRight;
      if (antes instanceof HTMLElement && antes !== document.body) antes.focus({ preventScroll: true });
    };
  }, [visible]);

  const alaCruz = () => cruz.current?.focus();
  return (
    <div className={`ad-fondo ${visible ? "visible" : ""}`} aria-hidden={!visible} onClick={() => onCerrar()}>
      {/* Los dos <span> con foco dejan el Tab dentro del aviso. */}
      <span tabIndex={visible ? 0 : -1} onFocus={alaCruz} />
      <div className="ad" role="dialog" aria-modal="true" aria-label="Publicidad" onClick={(e) => e.stopPropagation()}
        style={{ "--proporcion": FORMATOS[formato].proporcion } as React.CSSProperties}>
        <button ref={cruz} type="button" className="ad-cerrar" onClick={onCerrar} aria-label="Cerrar publicidad"><span aria-hidden="true">×</span></button>
        <iframe ref={marco} title="Publicidad" sandbox={SANDBOX_AD} srcDoc={documento} referrerPolicy="no-referrer" />
        <span className="ad-etiqueta" aria-hidden="true">Publicidad</span>
      </div>
      <span tabIndex={visible ? 0 : -1} onFocus={alaCruz} />
    </div>
  );
}

let decidido = false; // una vez por carga de la página: no vuelve al cerrar una reserva ni al volver desde otra pantalla

function vistos(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(CLAVE) ?? "{}") ?? {}; } catch { return {}; }
}

// ocupado = la persona ya abrió el formulario de reserva.
export default function Publicidad({ ocupado }: { ocupado: boolean }) {
  const [ad, setAd] = useState<(AdVigente & { limite: number }) | null>(null);
  const [entrando, setEntrando] = useState(true); // animación de entrada (components/Entrada.tsx)

  useEffect(() => {
    const html = document.documentElement;
    const mirar = () => setEntrando(html.classList.contains("entrada"));
    mirar();
    const o = new MutationObserver(mirar);
    o.observe(html, { attributes: true, attributeFilter: ["class"] });
    return () => o.disconnect();
  }, []);

  useEffect(() => {
    if (decidido) return;
    let vale = true;
    const inicio = performance.now();
    const t = setTimeout(() => { vale = false; decidido = true; }, LIMITE_MS);
    supabase.rpc("ad_vigente").then(({ data }) => {
      clearTimeout(t);
      if (!vale || decidido) return;
      const a = data as AdVigente | null;
      if (!a?.codigo || !FORMATOS[a.formato] || (a.frecuencia === "dia" && vistos()[a.id] === a.hoy)) { decidido = true; return; }
      setAd({ ...a, limite: LIMITE_MS - (performance.now() - inicio) });
    }, () => { decidido = true; });
    return () => { vale = false; clearTimeout(t); };
  }, []);

  const soltar = () => { decidido = true; setAd(null); };
  useEffect(() => { if (ocupado) soltar(); }, [ocupado]);

  if (!ad || ocupado) return null;
  return (
    <VentanaAd codigo={ad.codigo} formato={ad.formato} limite={ad.limite} puede={!entrando} onCerrar={soltar} onFalla={soltar}
      onMostrar={() => {
        decidido = true;
        if (ad.frecuencia !== "dia") return;
        // Sólo lo visto hoy: lo de otros días ya no hace falta.
        const hoy = Object.entries(vistos()).filter(([, d]) => d === ad.hoy);
        try { localStorage.setItem(CLAVE, JSON.stringify({ ...Object.fromEntries(hoy), [ad.id]: ad.hoy })); } catch { /* sin memoria: se vuelve a ver */ }
      }} />
  );
}
