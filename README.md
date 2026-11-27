# Villars Padel Club · Reserva de turnos

Web para reservar la cancha de pádel de Villars desde el celular, sin crear cuenta.
Hecha para **cubrir costos**: todo corre en planes gratuitos (Supabase + Vercel).

> **Estado:** ✅ Etapa 1 (turnos públicos) · ✅ Etapa 2 (reservas y vencimiento) · ⏳ Etapa 3 (panel de socios) · ⏳ Etapa 4 (publicación)

---

## 1. Dónde se cambia cada cosa

Primero buscá acá lo que querés cambiar. La mayoría **no requiere tocar código**.

| Quiero cambiar… | Dónde | ¿Código? |
|---|---|---|
| Precio base del turno ($30.000) | Panel `/admin` → Configuración *(etapa 3)*. Mientras tanto: Supabase → Table Editor → `configuracion` → `precio_base` | No |
| Seña ($10.000) | Panel → Configuración · tabla `configuracion` → `sena` | No |
| Precios distintos por día u horario (ej. nocturno, fin de semana) | Panel → Tarifas · tabla `tarifas` | No |
| Horario de apertura y cierre | Panel → Horarios · tabla `horarios` (una fila por día) | No |
| Cerrar un día de la semana | Panel → Horarios · tabla `horarios` → `abierto` = false | No |
| Duración del turno (1 h 30 = 90) | Panel → Configuración · `configuracion` → `duracion_min` | No |
| Con cuántos días se puede reservar (6) | Panel → Configuración · `configuracion` → `dias_anticipacion` | No |
| Minutos para pagar antes de que se libere (30) | Panel → Configuración · `configuracion` → `minutos_vencimiento` | No |
| Horas mínimas para cancelar (24) | Panel → Configuración · `configuracion` → `horas_cancelacion` | No |
| Alias y titular para transferir | Panel → Configuración · `configuracion` → `alias`, `titular` | No |
| WhatsApp que recibe los comprobantes | Panel → Configuración · `configuracion` → `whatsapp` (formato `5491176585684`) **y** `lib/club.ts` (pie de página) | Sí, 1 línea |
| Cartel de aviso arriba de los turnos ("Hoy llueve, cerramos") | Panel → Configuración · `configuracion` → `aviso` (vacío = no se muestra) | No |
| Texto que ve el cliente al cancelar (devolución de seña) | Panel → Configuración · `configuracion` → `texto_cancelacion` | No |
| Bloquear turnos (lluvia, torneo, socios) | Panel → Agenda *(etapa 3)* | No |
| Turnos fijos semanales | Panel → Turnos fijos *(etapa 3)* | No |
| Socios que entran al panel | Panel → Socios *(etapa 3)* | No |
| Títulos y textos de la portada, Instagram, texto del pie | `lib/club.ts` | Sí, textos |
| Colores | `app/globals.css`, arriba de todo (`--azul`, `--noche`, `--profundo`, `--lima`) | Sí, 1 línea |
| Tipografías | `app/layout.tsx` (link de Google Fonts) y `app/globals.css` (`--titulos`, `--cuerpo`) | Sí |
| Ícono / logo | `public/pelota.svg` (reemplazar el archivo, mismo nombre) | No |
| Mensajes de error al reservar ("ese turno ya no está libre"…) | `supabase/schema.sql`, función `crear_reserva` | Sí, textos |

**Cómo editar un archivo de código sin programar:** en GitHub abrís el archivo → ícono del lápiz ✏️ → cambiás el texto (sólo lo que está entre comillas) → *Commit changes*. Vercel publica la web actualizada sola en 1–2 minutos.

---

## 2. Cómo funciona (reglas)

- **Turnos de 1 h 30**, todos los días de **9:00 a 00:00** → 10 turnos por día: 9:00, 10:30, 12:00, 13:30, 15:00, 16:30, 18:00, 19:30, 21:00 y 22:30.
- Si el cierre es menor o igual que la apertura (ej. `00:00`), se entiende que es del día siguiente (medianoche).
- **Precio:** si una tarifa especial coincide con el día y la hora de inicio, vale esa; si no, el precio base. Si dos tarifas se superponen, gana la creada más recientemente.
- **Seña:** $10.000 por transferencia; el resto se paga en la cancha.
- **Reserva:** el cliente pone nombre y celular → el turno queda **pendiente de pago** por 30 minutos → ve alias, titular y un botón para mandar el comprobante por WhatsApp con el mensaje armado (fecha, hora, nombre y link de su reserva).
- **Vencimiento:** si en 30 minutos nadie confirma el pago, el turno se libera solo.
- **Confirmación:** un socio confirma el pago desde el panel; la pantalla del cliente cambia sola a "confirmado".
- **Cancelación:** desde el link de la reserva. Las pendientes se pueden cancelar siempre; las confirmadas, hasta 24 h antes.
- **Anti-chistosos:** un mismo celular sólo puede tener **una** reserva pendiente de pago a la vez.
- **Nunca dos reservas en el mismo horario:** lo controla la base de datos (regla `reservas_sin_superposicion`), no sólo la página. Vale para reservas, turnos fijos y bloqueos.
- **Zona horaria:** todo se calcula en hora de Argentina (`America/Argentina/Buenos_Aires`).
- El celular se guarda en 10 dígitos (ej. `1176585684`) aunque lo escriban con 0, 15, +54, espacios o guiones.

---

## 3. Pantallas

| Dirección | Qué es |
|---|---|
| `/` | Portada: días, turnos libres/ocupados y formulario de reserva. Si el celular ya tiene una reserva activa, muestra un cartel para volver a verla. |
| `/reserva/<código>` | La reserva del cliente: cuenta regresiva, datos para transferir, botón de WhatsApp, cancelar. Este link es único y secreto. |
| `/admin` | Panel de socios *(etapa 3)* |

---

## 4. Archivos del proyecto

```
README.md                      ← este archivo
lib/club.ts                    ← textos de la portada, WhatsApp e Instagram del pie
app/globals.css                ← colores y estilos
app/layout.tsx                 ← tipografías y título de la pestaña
app/page.tsx                   ← portada
app/reserva/[codigo]/page.tsx  ← pantalla de la reserva (pago / cancelar)
components/                    ← piezas de las pantallas (calendario, formulario, pie)
lib/formato.ts                 ← formato de fechas y precios
public/pelota.svg              ← ícono
supabase/schema.sql            ← TODA la base de datos (tablas, reglas, funciones)
.env.example                   ← modelo de las variables de entorno
```

---

## 5. Base de datos (Supabase)

Todo está en `supabase/schema.sql`. Se pega entero en **Supabase → SQL Editor → Run**. Se puede volver a correr sin perder datos (por ejemplo, después de una actualización).

| Tabla | Para qué |
|---|---|
| `configuracion` | Una sola fila: precio base, seña, duración, días de anticipación, vencimiento, horas para cancelar, alias, titular, WhatsApp, aviso, texto de cancelación. |
| `horarios` | Una fila por día (0 = domingo … 6 = sábado): abierto, apertura, cierre. |
| `tarifas` | Precios especiales: nombre, días, desde, hasta, precio, activa. |
| `turnos_fijos` | Turnos semanales fijos: día, hora, nombre, celular, desde/hasta. |
| `reservas` | Reservas de clientes, turnos fijos generados y bloqueos. Estados: `pendiente`, `confirmada`, `cancelada`, `vencida`. |
| `admins` | Emails de los socios que pueden entrar al panel. |
| `eventos` | Registro automático (reserva creada / confirmada / cancelada / vencida). Base para el bot de WhatsApp y la cerradura. |

**Seguridad:** el público no puede leer las tablas (no ve nombres ni celulares de otros). Sólo usa funciones que devuelven lo necesario: `turnos_del_dia`, `info_publica`, `crear_reserva`, `ver_reserva`, `cancelar_reserva`. Los socios logueados (tabla `admins`) ven y editan todo.

**Liberación automática:** la función `vencer_pendientes` corre cada minuto con `pg_cron` (incluido en Supabase). Aunque no corriera, los turnos vencidos igual aparecen libres y se pueden reservar.

---

## 6. Puesta en marcha

*(El paso a paso completo, con capturas de qué tocar, se agrega en la etapa 4.)*

1. Crear cuenta en **GitHub** y subir este proyecto.
2. Crear cuenta y proyecto en **Supabase** (región São Paulo) → SQL Editor → pegar `supabase/schema.sql` → Run.
3. Crear cuenta en **Vercel** con GitHub → importar el proyecto → cargar las variables de entorno:
   - `NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_ANON_KEY` (Supabase → Project Settings → API).
4. Deploy → queda en `https://<nombre>.vercel.app`.

---

## 7. Registro de decisiones

| Fecha | Decisión |
|---|---|
| 27/11/2026 | Stack: Next.js + Supabase + Vercel, todo gratis. Se descartó Google Sheets porque no puede garantizar que no haya dos reservas en el mismo turno. |
| 27/11/2026 | Horario 9:00 a 00:00, turnos de 1 h 30 (10 por día), todos los días. |
| 27/11/2026 | Precio $30.000, seña $10.000 por transferencia (alias `villars.padel`, titular Esteban Canosa). Se pueden crear tarifas por día y horario. |
| 27/11/2026 | Se reserva con hasta 6 días de anticipación. Pago en 30 minutos o se libera. Cancelación hasta 24 h antes. |
| 27/11/2026 | Una sola reserva pendiente por celular. |
| 27/11/2026 | Los socios del panel se administran desde el mismo panel. Dirección inicial: `.vercel.app`. |
| 27/11/2026 | El link de la reserva se le muestra al cliente en pantalla y viaja dentro del mensaje de WhatsApp con el comprobante (no hay emails). |

---

## 8. A futuro (preparado, sin implementar)

- **Bot de WhatsApp** y **cerradura/apertura remota**: cada cambio de una reserva queda en la tabla `eventos`. Un servicio externo puede leer los eventos con `procesado_at` vacío, o recibirlos al instante con *Supabase → Database → Webhooks* sobre la tabla `eventos`. Detalle en la etapa 4.
