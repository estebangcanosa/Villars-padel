// Publicidad emergente de la portada: formatos, documento aislado y avisos al cargar el código.

export type FormatoAd = "vertical" | "cuadrado" | "horizontal";
export type AdVigente = { id: string; codigo: string; formato: FormatoAd; frecuencia: "siempre" | "dia"; hoy: string };

export const MAX_CODIGO = 50000;
// proporcion = ancho / alto. medida = tamaño de imagen recomendado.
export const FORMATOS: Record<FormatoAd, { texto: string; proporcion: number; medida: string }> = {
  vertical: { texto: "Vertical 4:5", proporcion: 4 / 5, medida: "1080 × 1350" },
  cuadrado: { texto: "Cuadrado 1:1", proporcion: 1, medida: "1080 × 1080" },
  horizontal: { texto: "Horizontal 16:9", proporcion: 16 / 9, medida: "1280 × 720" },
};

// SEGURIDAD: nunca agregar allow-same-origin (leería la sesión) ni allow-top-navigation (podría redirigir la página).
export const SANDBOX_AD = "allow-scripts allow-popups allow-popups-to-escape-sandbox";

// Mensajes del recuadro aislado a la página. El código pegado podría mandarlos también: a lo sumo se muestra o se cierra solo.
export const AD_LISTO = "vpc-ad:listo";
export const AD_CERRAR = "vpc-ad:cerrar";

// Avisa cuando hay algo para ver (una imagen rota o un código vacío no avisan, y la publicidad no aparece) y reenvía Escape.
// Va antes del código pegado, para que uno roto o sin cerrar no lo anule.
const GUION = `(function(){var d=document;
function hay(){if(!d.body)return false;if(d.body.innerText.trim())return true;
return [].some.call(d.body.querySelectorAll("*"),function(e){var t=e.tagName.toLowerCase();
if(t==="img")return e.naturalWidth>1;if(/^(video|canvas|svg|iframe|object|embed)$/.test(t))return true;
return e.offsetHeight>0&&getComputedStyle(e).backgroundImage!=="none"})}
function ver(){if(hay())parent.postMessage("${AD_LISTO}","*");else setTimeout(ver,150)}
addEventListener("load",ver);
addEventListener("keydown",function(e){if(e.key==="Escape")parent.postMessage("${AD_CERRAR}","*")})})()`;

// :where() = sin peso: los estilos del código pegado ganan. Las imágenes de 1 px son de medición: no se agrandan.
const ESTILO = `html,body{margin:0;padding:0;height:100%;overflow-x:hidden}
:where(body){font-family:system-ui,sans-serif;color:#111;background:#fff}
:where(a:has(>img)){display:block;width:100%;height:100%}
:where(img){display:block;width:100%;height:100%;object-fit:cover}
img[width="1"],img[height="1"]{position:absolute;width:1px;height:1px}`;

export const documentoAd = (codigo: string) => `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><base target="_blank">
<style>${ESTILO}</style><script>${GUION}</script></head><body>${codigo}</body></html>`;

// Imagen a todo el recuadro con link. Arranca con el ícono del club para que la vista previa ya muestre algo.
export const ejemploAd = (origen: string) => `<!-- Cambiá las dos direcciones: a dónde lleva y cuál es la imagen -->
<a href="https://www.ejemplo.com">
  <img src="${origen}/iconos/icono-512.png" alt="Publicidad">
</a>`;

// No impiden guardar.
export function avisosAd(codigo: string): string[] {
  const avisos: string[] = [];
  if (/http:\/\/(?!www\.w3\.org\/)/i.test(codigo)) avisos.push("Hay direcciones http://: usá https://, si no el navegador puede no mostrarlas.");
  if (/adsbygoogle|googlesyndication|ca-pub-\d/i.test(codigo)) avisos.push("Parece código de Google AdSense: Google no permite sus anuncios en ventanas emergentes.");
  return avisos;
}
