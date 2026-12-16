// Arma un archivo .ics (iCalendar) con un turno, para "Agregar al calendario".
// Formato: RFC 5545 (líneas terminadas en CRLF, de 75 bytes como máximo).

const fechaIcs = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); // 20261216T190000Z

// Texto: se escapan \ ; , y los saltos de línea.
const texto = (t: string) => t.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

// Corta las líneas largas (las siguientes empiezan con un espacio), sin partir caracteres.
function plegar(linea: string) {
  const enc = new TextEncoder();
  const partes: string[] = [];
  let actual = "";
  for (const c of linea) {
    const max = partes.length ? 74 : 75; // las continuaciones llevan un espacio adelante
    if (enc.encode(actual + c).length > max) { partes.push(actual); actual = c; }
    else actual += c;
  }
  partes.push(actual);
  return partes.join("\r\n ");
}

export function archivoIcs(t: {
  uid: string; inicio: string; fin: string; titulo: string; lugar: string; descripcion: string; url: string;
}) {
  const lineas = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Villars Padel Club//Reservas//ES",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${t.uid}`,
    `DTSTAMP:${fechaIcs(new Date().toISOString())}`,
    `DTSTART:${fechaIcs(t.inicio)}`,
    `DTEND:${fechaIcs(t.fin)}`,
    `SUMMARY:${texto(t.titulo)}`,
    `LOCATION:${texto(t.lugar)}`,
    `DESCRIPTION:${texto(t.descripcion)}`,
    `URL:${t.url}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${texto(t.titulo)}`,
    "TRIGGER:-PT1H",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lineas.map(plegar).join("\r\n") + "\r\n";
}
