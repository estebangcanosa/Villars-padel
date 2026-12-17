// Genera las pantallas de inicio del iPhone (apple-touch-startup-image) en public/inicio/.
// Saca una foto del último cuadro de la entrada animada (fondo azul, pelota y "VILLARS PADEL CLUB"),
// así la imagen nativa y la animación son iguales.
//
// Uso (con la web corriendo, por ejemplo npm run build && npm start):
//   node scripts/pantallas-inicio.mjs [http://localhost:3000]
// Necesita Playwright con Chromium (npx playwright install chromium) — no es dependencia del proyecto.
// Los tamaños salen de los <link rel="apple-touch-startup-image"> que arma app/layout.tsx.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";

// require (y no import) para que también encuentre un Playwright instalado globalmente.
const { chromium } = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://localhost:3000";
const html = await (await fetch(base + "/")).text();
const tamaños = [...html.matchAll(/<link href="(\/inicio\/[^"]+\.png)" media="\(device-width: (\d+)px\) and \(device-height: (\d+)px\) and \(-webkit-device-pixel-ratio: (\d+)\)/g)]
  .map(([, url, w, h, e]) => ({ url, w: +w, h: +h, e: +e }));
if (!tamaños.length) throw new Error("No encontré apple-touch-startup-image en " + base);

mkdirSync("public/inicio", { recursive: true });
const navegador = await chromium.launch();
for (const t of tamaños) {
  const ctx = await navegador.newContext({ viewport: { width: t.w, height: t.h }, deviceScaleFactor: t.e });
  const pagina = await ctx.newPage();
  await pagina.goto(base + "/", { waitUntil: "domcontentloaded" });
  // Deja la entrada visible y congela todas sus animaciones en el último cuadro antes del fundido (74 %).
  await pagina.evaluate(() => {
    document.documentElement.classList.add("entrada");
    const total = parseFloat(getComputedStyle(document.getElementById("entrada")).getPropertyValue("--d"));
    for (const a of document.getAnimations()) {
      a.pause();
      a.currentTime = total * 0.74;
    }
  });
  await pagina.evaluate(() => document.fonts.ready);
  await pagina.waitForTimeout(300);
  await pagina.screenshot({ path: "public" + t.url });
  console.log("✓", t.url);
  await ctx.close();
}
await navegador.close();
