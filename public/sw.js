// Service worker de Villars Padel Club.
// - Recibe las notificaciones (Web Push) y las muestra.
// - Al tocar una notificación, abre (o enfoca) la app en el detalle de la reserva.
// - No guarda páginas en caché: la agenda y los turnos tienen que estar siempre al día.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let datos = {};
  try {
    datos = event.data ? event.data.json() : {};
  } catch (e) {
    datos = { titulo: "Villars Padel Club", cuerpo: event.data ? event.data.text() : "" };
  }
  const titulo = datos.titulo || "Villars Padel Club";
  event.waitUntil(
    self.registration.showNotification(titulo, {
      body: datos.cuerpo || "",
      icon: "/iconos/icono-192.png",
      badge: "/iconos/badge-96.png",
      tag: datos.tag || undefined, // misma reserva = reemplaza la notificación anterior
      renotify: Boolean(datos.tag),
      data: { url: datos.url || "/admin" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const destino = new URL((event.notification.data && event.notification.data.url) || "/admin", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const ventanas = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const v of ventanas) {
        if (new URL(v.url).origin === self.location.origin && "navigate" in v) {
          await v.focus();
          return v.navigate(destino);
        }
      }
      return self.clients.openWindow(destino);
    })()
  );
});

// Si el navegador renueva la suscripción, avisarle al servidor (se vuelve a guardar al abrir el panel).
self.addEventListener("pushsubscriptionchange", () => {});
