"use client";

import { useEffect, useRef, useState } from "react";
import { crearAntirrebote, limpiarCodigo } from "@/lib/lector";

// Formatos de los productos del buffet: EAN/UPC (supermercado) y los más comunes de distribuidoras.
const FORMATOS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf"];

type BarcodeDetectorTipo = { detect: (fuente: CanvasImageSource) => Promise<{ rawValue: string }[]> };
type BarcodeDetectorClase = {
  new (op: { formats: string[] }): BarcodeDetectorTipo;
  getSupportedFormats?: () => Promise<string[]>;
};

/* ---------- vibración y sonido al leer ---------- */

let audio: AudioContext | null = null;

// Llamarla en un toque (botón "Escanear"): iPhone sólo deja sonar si el audio se activó con un toque.
export function prepararSonido() {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    audio ??= new AC();
    if (audio.state === "suspended") audio.resume();
  } catch { /* sin sonido */ }
}

// Pitido corto y vibración: agudo si se leyó bien, grave y doble si hubo un problema.
export function senalLectura(ok = true) {
  try { navigator.vibrate?.(ok ? 40 : [70, 50, 70]); } catch { /* sin vibración (iPhone) */ }
  try {
    if (!audio) prepararSonido();
    if (!audio) return;
    const t = audio.currentTime;
    const tonos = ok ? [[1760, 0]] : [[330, 0], [260, 0.16]];
    for (const [f, d] of tonos) {
      const osc = audio.createOscillator();
      const vol = audio.createGain();
      osc.type = ok ? "sine" : "square";
      osc.frequency.value = f;
      vol.gain.setValueAtTime(0.0001, t + d);
      vol.gain.exponentialRampToValueAtTime(0.25, t + d + 0.01);
      vol.gain.exponentialRampToValueAtTime(0.0001, t + d + (ok ? 0.09 : 0.13));
      osc.connect(vol).connect(audio.destination);
      osc.start(t + d);
      osc.stop(t + d + 0.15);
    }
  } catch { /* sin sonido */ }
}

/* ---------- cámara ---------- */

type Estado = "iniciando" | "camara" | "denegado" | "sin-camara" | "error";

function plataforma(): "iphone" | "android" | "otro" {
  if (typeof navigator === "undefined") return "otro";
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iphone";
  if (/Android/.test(ua)) return "android";
  return "otro";
}
const instalada = () => typeof window !== "undefined" && window.matchMedia?.("(display-mode: standalone)").matches;

// Cámara trasera que lee códigos (BarcodeDetector donde existe; si no, @zxing/browser, que se carga recién acá)
// y SIEMPRE un campo para escribir el código, que también sirve para lectoras USB o Bluetooth (tipean y mandan Enter).
// onCodigo recibe cada código leído (ya limpio). La señal de lectura (sonido/vibración) la da quien lo usa,
// porque depende de si el código existe o no.
export default function Escaner({ onCodigo, ayuda = "Apuntá al código de barras", camara = true }: {
  onCodigo: (codigo: string) => void; ayuda?: string; camara?: boolean;
}) {
  const refVideo = useRef<HTMLVideoElement>(null);
  const refManual = useRef<HTMLInputElement>(null);
  const refOnCodigo = useRef(onCodigo);
  refOnCodigo.current = onCodigo;
  const [estado, setEstado] = useState<Estado>(camara ? "iniciando" : "sin-camara");
  const [detalle, setDetalle] = useState("");
  const [leido, setLeido] = useState("");
  const [manual, setManual] = useState("");
  const [intento, setIntento] = useState(0);

  // Con mouse/teclado (compu con lectora USB) el campo queda listo para recibir el código; en el celular no
  // (si no, el teclado tapa la cámara).
  useEffect(() => {
    if (window.matchMedia?.("(pointer: fine)").matches) refManual.current?.focus();
  }, []);

  useEffect(() => {
    if (!camara) return;
    let cancelado = false;
    let stream: MediaStream | null = null;
    let controles: { stop: () => void } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const nuevo = crearAntirrebote();
    const leer = (texto: string) => {
      const c = limpiarCodigo(texto);
      if (!c || cancelado || !nuevo(c, performance.now())) return;
      setLeido(c);
      refOnCodigo.current(c);
    };
    const fallo = (e: unknown) => {
      if (cancelado) return;
      const nombre = (e as { name?: string })?.name ?? "";
      if (nombre === "NotAllowedError" || nombre === "SecurityError" || nombre === "PermissionDeniedError") setEstado("denegado");
      else if (nombre === "NotFoundError" || nombre === "OverconstrainedError" || nombre === "DevicesNotFoundError" || nombre === "NotSupportedError") setEstado("sin-camara");
      else if (nombre === "NotReadableError" || nombre === "TrackStartError") { setEstado("error"); setDetalle("La cámara la está usando otra app. Cerrala y probá de nuevo."); }
      else { setEstado("error"); setDetalle((e as Error)?.message ?? String(e)); }
    };

    (async () => {
      setEstado("iniciando");
      if (!navigator.mediaDevices?.getUserMedia) { setEstado("sin-camara"); setDetalle(window.isSecureContext ? "" : "inseguro"); return; }
      const video = refVideo.current!;
      const restricciones: MediaStreamConstraints = {
        audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      };
      try {
        const BD = (window as unknown as { BarcodeDetector?: BarcodeDetectorClase }).BarcodeDetector;
        const soportados = BD ? await BD.getSupportedFormats?.().catch(() => []) ?? [] : [];
        const formatos = FORMATOS.filter((f) => soportados.includes(f));
        if (BD && formatos.length) {
          // Android / Chrome: lector nativo, rápido y sin descargar nada.
          stream = await navigator.mediaDevices.getUserMedia(restricciones);
          if (cancelado) return;
          video.srcObject = stream;
          video.setAttribute("playsinline", "true");
          await video.play();
          setEstado("camara");
          const detector = new BD({ formats: formatos });
          const ciclo = async () => {
            if (cancelado) return;
            try {
              if (video.readyState >= 2) (await detector.detect(video)).forEach((r) => leer(r.rawValue));
            } catch { /* cuadro sin imagen */ }
            timer = setTimeout(ciclo, 120);
          };
          ciclo();
        } else {
          // iPhone / Safari y navegadores sin BarcodeDetector: ZXing (se descarga sólo si hace falta).
          const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
            import("@zxing/browser"), import("@zxing/library"),
          ]);
          if (cancelado) return;
          const pistas = new Map();
          pistas.set(DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A,
            BarcodeFormat.UPC_E, BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.ITF]);
          const lector = new BrowserMultiFormatReader(pistas, { delayBetweenScanAttempts: 120, delayBetweenScanSuccess: 300 });
          controles = await lector.decodeFromConstraints(restricciones, video, (r) => { if (r) leer(r.getText()); });
          if (cancelado) { controles.stop(); return; }
          setEstado("camara");
        }
      } catch (e) { fallo(e); }
    })();

    return () => {
      cancelado = true;
      clearTimeout(timer);
      controles?.stop();
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [camara, intento]);

  function enviarManual(e: React.FormEvent) {
    e.preventDefault();
    const c = limpiarCodigo(manual);
    if (!c) return;
    setManual("");
    setLeido(c);
    onCodigo(c);
  }

  const p = plataforma();
  return (
    <div>
      {camara ? (
        <div className="escaner-video" style={estado === "denegado" || estado === "sin-camara" ? { display: "none" } : undefined}>
          <video ref={refVideo} muted playsInline autoPlay aria-label="Cámara" />
          {estado === "camara" ? <div className="escaner-guia" aria-hidden="true" /> : null}
          {estado === "iniciando" ? <div className="escaner-estado">Abriendo la cámara…</div> : null}
          {estado === "error" ? (
            <div className="escaner-estado">
              <div>No pudimos usar la cámara.{detalle ? <div className="mini" style={{ marginTop: 6 }}>{detalle}</div> : null}
                <div><button type="button" className="btn btn-chico" style={{ marginTop: 10 }} onClick={() => setIntento((n) => n + 1)}>Probar de nuevo</button></div>
              </div>
            </div>
          ) : null}
          {estado === "camara" && leido ? <div className="escaner-leido" aria-live="polite">Leído: {leido}</div> : null}
          {estado === "camara" && !leido ? <div className="escaner-leido" style={{ background: "rgba(0,0,0,.6)", color: "var(--blanco)", fontWeight: 600 }}>{ayuda}</div> : null}
        </div>
      ) : null}

      {camara && estado === "denegado" ? (
        <div className="escaner-permiso" role="alert">
          <b style={{ color: "var(--blanco)" }}>📷 La cámara está bloqueada para esta página</b>
          <p className="ayuda" style={{ margin: "6px 0 0" }}>Para escanear hay que darle permiso. Mientras tanto podés escribir el código abajo o usar una lectora.</p>
          {p === "iphone" ? (
            <ol className="ayuda">
              {instalada()
                ? <li>Abrí <b>Ajustes</b> del iPhone → <b>Safari</b> → <b>Cámara</b> → elegí <b>Preguntar</b> o <b>Permitir</b>.</li>
                : <li>Tocá <b>aA</b> (o el ícono a la izquierda de la dirección) → <b>Configuración del sitio web</b> → <b>Cámara</b> → <b>Permitir</b>.</li>}
              <li>Si no aparece: <b>Ajustes</b> → <b>Safari</b> → <b>Cámara</b> → <b>Permitir</b>.</li>
              <li>Volvé acá y tocá <b>Probar de nuevo</b>.</li>
            </ol>
          ) : p === "android" ? (
            <ol className="ayuda">
              {instalada()
                ? <li>Mantené apretado el ícono de la app → <b>Información de la app</b> → <b>Permisos</b> → <b>Cámara</b> → <b>Permitir</b>.</li>
                : <li>Tocá el ícono a la izquierda de la dirección (candado o ajustes) → <b>Permisos</b> → <b>Cámara</b> → <b>Permitir</b>.</li>}
              <li>Si sigue bloqueada: <b>Ajustes</b> del teléfono → <b>Apps</b> → <b>Chrome</b> → <b>Permisos</b> → <b>Cámara</b>.</li>
              <li>Volvé acá y tocá <b>Probar de nuevo</b>.</li>
            </ol>
          ) : (
            <ol className="ayuda">
              <li>Hacé clic en el ícono de la izquierda de la dirección → <b>Cámara</b> → <b>Permitir</b>.</li>
              <li>Volvé acá y tocá <b>Probar de nuevo</b>.</li>
            </ol>
          )}
          <button type="button" className="btn btn-chico" style={{ marginTop: 8 }} onClick={() => setIntento((n) => n + 1)}>Probar de nuevo</button>
        </div>
      ) : null}

      {camara && estado === "sin-camara" ? (
        <p className="ayuda" style={{ marginTop: 0 }}>
          {detalle === "inseguro" ? "La cámara sólo funciona con la página en https." : "No encontramos una cámara en este dispositivo."} Escribí el código o usá una lectora.
        </p>
      ) : null}

      <form className="escaner-manual" onSubmit={enviarManual}>
        <input ref={refManual} value={manual} onChange={(e) => setManual(e.target.value)} inputMode="numeric" autoComplete="off"
          autoCorrect="off" spellCheck={false} enterKeyHint="go" placeholder="Código a mano o con lectora" aria-label="Código de barras" />
        <button className="btn btn-chico" disabled={!limpiarCodigo(manual)}>Buscar</button>
      </form>
    </div>
  );
}
