// Pantalla de entrada animada (splash) de la web y de la app instalada.
//
// - <EntradaHead /> va en el <head> del layout: CSS de la animación + un script muy chico que,
//   ANTES del primer pintado, decide si se muestra (agrega la clase "entrada" a <html>).
// - <Entrada /> va al principio del <body>: el overlay. Sin la clase "entrada" no se ve (display: none),
//   así no hay destello ni de la web antes de la animación ni de la animación cuando no corresponde.
//
// Se muestra una vez por sesión (sessionStorage), nunca si se entra directo a /reserva/* o /partidos/*.
// No bloquea: la página carga por debajo. Tocar la pantalla la saltea.
// Sólo CSS (transform y opacity), sin librerías ni imágenes.
//
// Para ajustarla: DURACION_MS (todas las etapas son proporcionales a ese total).
// Para desactivarla: ENTRADA_ACTIVA = false.

/** Interruptor general. En false no se muestra nunca. */
export const ENTRADA_ACTIVA = true;
/** Duración total de la animación: 0–50 % rebotes, 50–75 % logo, 75–100 % fundido. */
export const DURACION_MS = 1200;
/** Con "reducir movimiento": logo quieto 0,4 s y un fundido de 0,3 s. */
export const DURACION_QUIETA_MS = 700;

const AZUL = "#0060d0"; // var(--azul)
const NOCHE = "#03102E"; // theme-color normal (var(--profundo))
const CLAVE = "vpc-entrada"; // sessionStorage
const SIN_ENTRADA = "^/(reserva|partidos)/"; // links compartidos: van directo a lo suyo

const SCRIPT = `(function(){try{
var h=document.documentElement,k=${JSON.stringify(CLAVE)};
if(sessionStorage.getItem(k)||new RegExp(${JSON.stringify(SIN_ENTRADA)}).test(location.pathname))return;
sessionStorage.setItem(k,"1");h.classList.add("entrada");
var tema=function(c){var m=document.querySelector('meta[name="theme-color"]');if(!m){m=document.createElement("meta");m.name="theme-color";document.head.appendChild(m)}m.setAttribute("content",c)};
tema(${JSON.stringify(AZUL)});
var fin=function(){if(!h.classList.contains("entrada"))return;h.classList.remove("entrada");tema(${JSON.stringify(NOCHE)})};
document.addEventListener("animationend",function(e){if(e.target&&e.target.id==="entrada")fin()});
document.addEventListener("click",function(e){if(e.target.closest&&e.target.closest("#entrada"))fin()},true);
setTimeout(fin,${DURACION_MS + 1500});
}catch(e){}})();`;

// Curvas: caer acelerando / subir frenando (como una pelota de verdad).
const CAE = "cubic-bezier(.5,0,1,.6)";
const SUBE = "cubic-bezier(0,.4,.5,1)";

const CSS = `
#entrada{--d:${DURACION_MS}ms;--dq:${DURACION_QUIETA_MS}ms;display:none;position:fixed;inset:0;z-index:2147483000;
  background:${AZUL};flex-direction:column;align-items:center;justify-content:center;
  -webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none;
  animation:entrada-fuera var(--d) linear both}
html.entrada #entrada{display:flex}
.ent-piso{position:relative;width:120px;height:120px}
.ent-caida{position:absolute;inset:0;will-change:transform;animation:ent-caida var(--d) both}
.ent-pelota{width:120px;height:120px;transform-origin:50% 100%;will-change:transform;animation:ent-pelota var(--d) both}
.ent-pelota svg{display:block;width:100%;height:100%}
.ent-sombra{position:absolute;left:50%;bottom:-7px;width:64px;height:12px;margin-left:-32px;border-radius:50%;
  background:rgba(3,16,46,.4);will-change:transform,opacity;animation:ent-sombra var(--d) both}
.ent-texto{margin-top:26px;color:#fff;font-size:min(30px,8vw);white-space:nowrap;will-change:transform,opacity;
  animation:ent-texto var(--d) both}
@keyframes entrada-fuera{0%,75%{opacity:1}100%{opacity:0}}
@keyframes ent-caida{
  0%{transform:translateY(-75vh);animation-timing-function:${CAE}}
  17%{transform:translateY(0);animation-timing-function:${SUBE}}
  28%{transform:translateY(-22vh);animation-timing-function:${CAE}}
  39%{transform:translateY(0);animation-timing-function:${SUBE}}
  45%{transform:translateY(-7vh);animation-timing-function:${CAE}}
  50%,100%{transform:translateY(0)}}
@keyframes ent-pelota{
  0%,15%{transform:scale(.46,.56)}
  17%{transform:scale(.64,.36)}
  20%{transform:scale(.47,.54)}
  24%,35%{transform:scale(.5,.5)}
  37%{transform:scale(.47,.54)}
  39%{transform:scale(.6,.4)}
  42%,48%{transform:scale(.5,.5)}
  50%{transform:scale(.56,.44)}
  53%{transform:scale(.5,.5);animation-timing-function:cubic-bezier(.3,0,.4,1)}
  64%{transform:scale(1.15)}
  72%,100%{transform:scale(1)}}
@keyframes ent-sombra{
  0%{transform:scale(.15);opacity:0;animation-timing-function:${CAE}}
  17%{transform:scale(1.15);opacity:1;animation-timing-function:${SUBE}}
  28%{transform:scale(.6);opacity:.5;animation-timing-function:${CAE}}
  39%{transform:scale(1.1);opacity:1;animation-timing-function:${SUBE}}
  45%{transform:scale(.85);opacity:.8;animation-timing-function:${CAE}}
  50%{transform:scale(1.05);opacity:1}
  53%{transform:scale(1);animation-timing-function:cubic-bezier(.3,0,.4,1)}
  64%{transform:scale(2.1)}
  72%,100%{transform:scale(1.9);opacity:1}}
@keyframes ent-texto{
  0%,52%{transform:scale(0);opacity:0;animation-timing-function:cubic-bezier(.3,0,.4,1)}
  64%{transform:scale(1.15);opacity:1}
  72%,100%{transform:scale(1);opacity:1}}
@keyframes entrada-quieta{0%,57%{opacity:1}100%{opacity:0}}
@media (prefers-reduced-motion:reduce){
  #entrada{animation:entrada-quieta var(--dq) linear both}
  .ent-caida,.ent-pelota,.ent-texto{animation:none}
  .ent-sombra{animation:none;transform:scale(1.9)}}
`;

/** CSS + script de decisión. Va en el <head>, después del <meta name="theme-color">. */
export function EntradaHead() {
  if (!ENTRADA_ACTIVA) return null;
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />
    </>
  );
}

/** El overlay. Va primero dentro del <body>. */
export default function Entrada() {
  if (!ENTRADA_ACTIVA) return null;
  return (
    <div id="entrada" aria-hidden="true">
      <div className="ent-piso">
        <div className="ent-sombra" />
        <div className="ent-caida">
          <div className="ent-pelota">
            {/* El mismo dibujo que public/pelota.svg, en línea para que no espere ninguna descarga. */}
            <svg viewBox="0 0 32 32" focusable="false">
              <circle cx="16" cy="16" r="15" fill="#B4F80A" />
              <path
                d="M5 7.5c5 2.5 7.5 6 7.5 8.5S10 22 5 24.5M27 7.5c-5 2.5-7.5 6-7.5 8.5s2.5 6 7.5 8.5"
                fill="none"
                stroke="#03102E"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
            </svg>
          </div>
        </div>
      </div>
      <div className="ent-texto logo-texto">
        Villars <span>Padel</span> Club
      </div>
    </div>
  );
}
