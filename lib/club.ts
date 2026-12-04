// =====================================================================
//  DATOS Y TEXTOS DEL CLUB
//  Este es el único archivo de código que hace falta tocar para cambiar
//  textos de la página, el WhatsApp o el Instagram del pie.
//  (Precio, seña, horarios, alias y titular se cambian desde el panel /admin.)
// =====================================================================

export const CLUB = {
  nombre: "Villars Padel Club",

  // WhatsApp con código de país, sin espacios ni signos: 54 9 + característica + número
  whatsapp: "5491176585684",
  whatsappVisible: "11 7658-5684",
  instagram: "villarspadelclub",

  // Portada
  tituloLinea1: "Reservá tu turno",
  tituloLinea2: "en", // seguido de la palabra resaltada
  tituloResaltado: "Villars",
  bajada: "Elegí día y horario, dejá tu nombre y celular, y listo. Sin crear cuenta.",
  chips: ["Turnos de 1 h 30", "Cancha al aire libre", "Seña por transferencia"],

  // Dirección y mapa (van en el mensaje de los partidos para el grupo Falta 1).
  // Para usar el link exacto: Google Maps → buscar el club → Compartir → Copiar vínculo, y pegarlo acá.
  direccion: "Independencia y Circunvalacion, Villars.",
  mapa: "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent("Independencia y Circunvalación, Villars, Buenos Aires"),

  // Pie
  textoPie: "Villars Padel, un club de amigos.",
};
