// Recuerda en este celular las últimas reservas hechas, para mostrar
// "Tenés una reserva" en la portada. Si el navegador no deja guardar, no pasa nada.
const CLAVE = "villars-mis-reservas";

export function leerReservasLocales(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(CLAVE) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function guardarReservaLocal(codigo: string) {
  try {
    const lista = [codigo, ...leerReservasLocales().filter((c) => c !== codigo)].slice(0, 5);
    localStorage.setItem(CLAVE, JSON.stringify(lista));
  } catch {}
}
