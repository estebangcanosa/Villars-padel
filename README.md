# Villars Padel Club · Reserva de turnos

Web para reservar la cancha de pádel de Villars desde el celular, sin crear cuenta.
Hecha para **cubrir costos**: todo corre en planes gratuitos (Supabase + Vercel).

> **Estado:** ✅ Etapa 1 (turnos públicos) · ✅ Etapa 2 (reservas y vencimiento) · ✅ Etapa 3 (panel de socios) · ✅ Partidos "Falta 1" y ranking · ⏳ Etapa 4 (publicación)

---

## 1. Dónde se cambia cada cosa

Primero buscá acá lo que querés cambiar. La mayoría **no requiere tocar código**.

| Quiero cambiar… | Dónde | ¿Código? |
|---|---|---|
| Precio base del turno ($30.000) | Panel `/admin` → Configuración. (o Supabase → Table Editor → `configuracion` → `precio_base`) | No |
| Seña ($10.000) | Panel → Precios y horarios · tabla `configuracion` → `sena` | No |
| Precios distintos por día u horario (ej. nocturno, fin de semana) | Panel → Precios y horarios → Tarifas · tabla `tarifas` | No |
| Horario de apertura y cierre | Panel → Precios y horarios → Horarios · tabla `horarios` (una fila por día) | No |
| Cerrar un día de la semana | Panel → Precios y horarios → Horarios · tabla `horarios` → `abierto` = false | No |
| Duración del turno (1 h 30 = 90) | Panel → Precios y horarios · `configuracion` → `duracion_min` | No |
| Con cuántos días se puede reservar (6) | Panel → Precios y horarios · `configuracion` → `dias_anticipacion` | No |
| Minutos para pagar antes de que se libere (30) | Panel → Precios y horarios · `configuracion` → `minutos_vencimiento` | No |
| Horas mínimas para cancelar (24); también se muestra en el formulario de reserva | Panel → Precios y horarios · `configuracion` → `horas_cancelacion` | No |
| Alias y titular para transferir | Panel → Precios y horarios · `configuracion` → `alias`, `titular` | No |
| WhatsApp que recibe los comprobantes | Panel → Precios y horarios · `configuracion` → `whatsapp` (formato `5491176585684`) **y** `lib/club.ts` (pie de página) | Sí, 1 línea |
| Cartel de aviso arriba de los turnos ("Hoy llueve, cerramos") | Panel → Precios y horarios · `configuracion` → `aviso` (vacío = no se muestra) | No |
| Texto que ve el cliente al cancelar (devolución de seña) | Panel → Precios y horarios · `configuracion` → `texto_cancelacion` | No |
| Bloquear turnos (lluvia, torneo, socios) | Panel → Agenda | No |
| Turnos fijos semanales | Panel → Turnos fijos | No |
| Socios y empleados que entran al panel | Panel → Equipo | No |
| Cupones de descuento (clientes y empleados): códigos, tipo, límites y vencimiento | Panel → Cupones | No |
| Publicidad emergente de la portada: encenderla, cargar avisos y fechas | Panel → Club → Ads | No |
| Partidos: horas antes para bajarse (4) y para liberar el turno si no se completó (2) | Panel → Precios y horarios → Partidos · `configuracion` → `partido_horas_baja`, `partido_horas_limite` | No |
| Dirección y link de Google Maps (franja "Cómo llegar" de la portada y mensaje de partidos) | `lib/club.ts` → `direccion`, `mapa` | Sí, 1 línea |
| Comisión de la empleada por turno efectivo ($0) y si cuentan los turnos ausentes (no) | Panel → Precios y horarios → Comisión de la empleada · `configuracion` → `comision_turno`, `comision_cuenta_ausentes` | No |
| Link del grupo de WhatsApp "Falta 1" | Panel → Precios y horarios → Partidos · `configuracion` → `grupo_whatsapp` | No |
| Categoría de un jugador (corregirla) | Panel → Partidos → Jugadores | No |
| Rubros y subrubros de productos (crear, renombrar, ordenar, desactivar) | Panel → Ventas → Productos → Rubros | No |
| Cargar productos o mercadería escaneando el código de barras | Panel → Ventas → Productos → 📷 Escanear | No |
| Puntos del ranking (3 ganado, 1 perdido) o mínimo de calificaciones para verificar (3) | `supabase/schema.sql`, funciones `ranking` y `nivel_verificado` (+ migración nueva) | Sí |
| Títulos y textos de la portada, Instagram, texto del pie | `lib/club.ts` | Sí, textos |
| Colores | `app/globals.css`, arriba de todo (`--azul`, `--noche`, `--profundo`, `--lima`) | Sí, 1 línea |
| Tipografías | `app/layout.tsx` (link de Google Fonts) y `app/globals.css` (`--titulos`, `--cuerpo`) | Sí |
| Ícono / logo | `public/pelota.svg` (reemplazar el archivo, mismo nombre) | No |
| Ícono de la app instalada en el teléfono | `public/iconos/` (PNG de 192, 512, 180 y maskable; mismos nombres) | No |
| Nombre y colores de la app instalada | `app/manifest.ts` | Sí, textos |
| Texto de las notificaciones ("Nueva reserva", "Reserva cancelada") | `supabase/schema.sql`, función `push_tomar_evento` (+ migración nueva) | Sí, textos |
| Dirección de la web que usan las notificaciones | Supabase → Table Editor → `configuracion` → `sitio_url` | No |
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
| `/` | Portada: días (debajo de cada fecha, cuántos turnos libres tiene, o un punto gris si está completo o cerrado; función `libres_por_dia`), turnos libres/ocupados y formulario de reserva. Si el celular ya tiene una reserva activa, muestra un cartel para volver a verla. |
| `/ingresar` | Ingreso de clientes y socios (Google o email + contraseña). Es opcional para reservar. |
| `/mis-reservas` | Historial del cliente logueado y sus datos (nombre y celular). |
| `/reserva/<código>` | La reserva del cliente: cuenta regresiva, datos para transferir (con **Copiar alias** y **Copiar monto**), botón de WhatsApp, cancelar. Confirmada: **Agregar al calendario** (archivo .ics con fecha, hora, dirección y link de la reserva, que sale de `/api/reserva/<código>/calendario`). Este link es único y secreto. |
| `/admin` | Panel de socios: **Agenda** (día/semana). En la vista Día, arriba, un resumen en chips: cuántos esperan seña, cuánto falta cobrar y a qué hora es el próximo turno; tocar uno despliega ese turno. |
| `/admin/fijos` | Turnos fijos semanales |
| `/admin/configuracion` | Precio, seña, tarifas, horarios, reglas, alias y textos |
| `/admin/ads` | **Ads**: publicidad emergente de la portada (sólo socios) |
| `/admin/ingresos` | Resumen del mes y quién debe plata |
| `/admin/socios` | **Equipo**: quién puede entrar al panel y con qué rol (socio o empleado) |
| `/partidos` | Partidos que buscan jugadores, tus próximos partidos y los que tenés para calificar / cargar resultado |
| `/partidos/nuevo` | Armar un partido: elegir turno libre, categorías y nota |
| `/partidos/<código>` | El partido (link para compartir): las 2 parejas, anotarse, bajarse, compartir en el grupo Falta 1, calificar y resultado |
| `/ranking` | Ranking de jugadores, por categoría y período |
| `/admin/partidos` | **Partidos** (socios y empleados): anotar o sacar jugadores, confirmar, cancelar, cargar resultados · **Jugadores**: categorías declaradas y verificadas |

**Con la web instalada como app** (pantalla de inicio), el público tiene una barra inferior fija: **Reservar · Partidos · Ranking · Mis reservas** (sin sesión, *Mis reservas* lleva a ingresar). En el navegador común no aparece. Está en `components/BarraApp.tsx`. Al mantener apretado el ícono de la app aparecen los accesos directos **Reservar** y **Panel** (`app/manifest.ts`).

---

## 3 bis. Cuentas de clientes (opcionales)

- Arriba a la derecha hay un botón **Ingresar**. Con sesión iniciada muestra **Hola, <nombre>** y un menú: *Mis reservas*, *Partidos*, *Ranking*, *Reservar turno*, *Panel de socios* (sólo socios) y *Salir*.
- Se puede reservar **con o sin cuenta**. Con cuenta, el nombre y el celular se completan solos y la reserva queda en *Mis reservas*.
- Si alguien reservó sin cuenta y después ingresa desde el mismo celular, esas reservas se suman solas a su historial.
- Los datos del cliente (nombre, celular) se guardan en su cuenta de Supabase Auth; se editan en *Mis reservas → Mis datos*.
- **Límite de mails:** Supabase gratis manda pocos mails por hora (confirmaciones y "olvidé mi contraseña"). Por eso conviene activar **Google** (sin mails). Si se registran muchos con email, se puede conectar un servicio de mails gratis (ej. Resend) en *Authentication → Emails → SMTP Settings*.

---

## 3 bis bis. Partidos ("Falta 1") y ranking

- **Cuenta obligatoria.** Para anotarse hay que tener cuenta. Al crearla con email se pide nombre, celular y **categoría (9na a 1ra)**. Si entra con Google, la primera vez que quiere jugar completa el *perfil de jugador*. Se cambia en *Mis reservas → Perfil de jugador*.
- **Armar un partido.** Cualquier jugador registrado elige un turno libre (`/partidos/nuevo`), opcionalmente las categorías aceptadas y una nota. El turno queda **reservado para el partido** (nadie más lo puede reservar) y el que lo armó queda anotado. Se puede tener hasta 2 partidos propios buscando jugadores a la vez.
- **Compartir.** El partido tiene un link propio. El botón **Mandar al grupo Falta 1** abre WhatsApp con el mensaje armado (día, hora, categorías, quiénes van y el link); se elige el grupo y se manda. Si en el panel se carga el link de invitación del grupo, aparece además *Copiar mensaje y abrir el grupo*. En la portada, el turno muestra **Faltan N · Sumate**.
- **Anotarse.** Se anotan de a uno, sin elegir pareja: las parejas se arman en la cancha. Sólo pueden anotarse jugadores de las categorías del partido (se usa la categoría verificada si la hay). Con **4 anotados el partido se confirma** solo.
- **Si no se completa**, el turno se libera solo **2 horas antes** (configurable). Los empleados pueden *Confirmar igual* con menos jugadores.
- **Bajarse.** Mientras falte gente, cualquiera se baja cuando quiera. Si ya son 4, **hasta 4 horas antes** (configurable); después, sólo el club lo puede sacar. Si el que lo armó se queda solo y se baja, se cancela y se libera el turno.
- **Pago.** No hay seña: la cancha se paga en el club (se muestra el precio por jugador) y se cobra desde la Agenda como cualquier turno.
- **Calificar el nivel.** Cuando termina el partido, cada jugador califica la categoría de los otros 3 (durante 7 días; puede cambiar su calificación). **Nadie ve quién ni cómo lo calificó**: no hay ninguna pantalla ni función que muestre las calificaciones una por una, ni siquiera en el panel. Con **3 o más** calificaciones, la categoría *verificada* (✓) es la mediana de las últimas 20, y es la que se muestra y la que cuenta para anotarse y para el ranking.
- **Resultado.** Lo carga cualquiera de los 4 (hasta 7 días después) o el club (siempre). Se marca quiénes jugaron juntos y los games de cada set (el 3.º puede ser súper tie-break). Se puede corregir; el club también lo puede borrar. Queda en *Cambios*.
- **Ranking** (`/ranking`): 3 puntos por partido ganado y 1 por partido perdido; desempatan partidos ganados, diferencia de sets y de games. Se filtra por categoría y por período (siempre, este año, este mes).
- **Panel → Partidos** (socios y empleados): semana a semana, con nombre completo y celular de cada jugador (link a WhatsApp). Anotar a cualquier jugador registrado (sin control de categoría), sacarlo (sin el límite de horas), *Confirmar igual*, cargar/corregir/borrar resultado y **Cancelar partido** (libera el turno; si se cobró algo y hay que devolverlo, cancelarlo desde la Agenda). *Armar partido* crea uno sin jugadores (sirve para la futura **cancha abierta**). Pestaña **Jugadores**: categoría declarada (editable) y la de los compañeros.
- En la **Agenda** el turno de un partido aparece como *Partido · buscando jugadores* o *Partido*, con link a los jugadores. Cuenta como turno alquilado en estadísticas. *Suspender por lluvia* también cancela los partidos.

---

## 3 ter. Cómo se usa el panel (`/admin`)

**Entrar por primera vez**
1. Otro socio te agrega en *Socios* con tu email (el primer socio se carga a mano, ver Puesta en marcha).
2. Entrás a `/admin` → **Entrar con Google** (si está activado) o **No tengo cuenta: crear una** → tu email y una contraseña.
3. Te llega un mail de confirmación: tocás el link y listo. Desde ahí entrás con email y contraseña.
4. ¿Te olvidaste la contraseña? **Me olvidé la contraseña** y te llega un link por mail.

**Agenda** (lo de todos los días)
- Arriba elegís **Día** o **Semana** y te movés con las flechas (**Hoy** vuelve al día de hoy).
- **Cada turno es un renglón**: hora, nombre y **un solo estado**, el más urgente: *Esperando seña · 12 min*, *Debe $X* (turno + consumos), *Sin cerrar*, *Cerrada con deuda*, *Pagado* o *Cerrada ✓*. Un turno que todavía no se jugó y no tiene pagos dice *A cobrar $X*.
- **Tocá el renglón para desplegarlo** (uno por vez): celular con WhatsApp, horario de fin, nota, cupón, lo cobrado y los botones. Todo lo demás está en **⋯ Más**. Al entrar en hoy se abre solo el que está en juego. La pantalla se actualiza cada 30 segundos sin cerrar nada (con una hoja abierta espera).
- **Ya pasaron (N)**: hoy, los horarios terminados sin nada pendiente se juntan en un renglón; tocalo para verlos o cargar un turno alquilado. Los que tienen saldo, están sin cerrar o figuran *No vino* o *Venció sin pagar* quedan siempre a la vista.
- Colores: 🟧 esperando seña · 🟦 reserva confirmada · 🟩 turno fijo · rayado = bloqueado.
- **Confirmar pago**: cuando llega el comprobante por WhatsApp. Se abre una hoja para poner **cuánto pagó** (por defecto, la seña; se puede poner otro monto o 0), **cómo** (transferencia o efectivo) y una nota.
- **Avisar por WhatsApp**: le manda al cliente "tu turno quedó confirmado" con su link.
- **Registrar cobro**: cada vez que entra plata (ej. el resto en la cancha). Monto libre + efectivo/transferencia + nota. Queda guardado **quién lo cobró y cuándo**.
- **Ver cobros**: lista de cobros de esa reserva. Si uno se cargó mal, **Corregir** (monto, medio y nota; ver *Corregir un cobro* más abajo) o, sólo socios, **Anular** (no se borra: queda en *Cambios*).
- **Corregir un cobro**: lo hace quien lo cargó, sin esperar a un socio, y queda en *Cambios* con el valor anterior y el nuevo. No cambia la fecha ni quién cobró.
  - **Transferencia**: mientras dice *Esperando confirmación*. Cuando un socio toca *Llegó* o *No llegó*, no se toca más (tampoco un socio).
  - **Efectivo**: sólo el mismo día en que se cargó, hasta las 00:00 (hora argentina). Si ese efectivo ya se rindió, lo tiene que corregir un socio.
  - Los **socios** corrigen los de cualquiera, sin límite de día. Nadie corrige anulados, devoluciones, lo pagado con la seña de un fijo ni lo cargado a la cuenta de un socio.
  - En cada cobro suyo el empleado ve el estado: *Esperando confirmación*, *Confirmada*, *Se puede corregir hasta las 00:00* o *🔒 Cerrado*.
  - Las señas de turnos fijos se ven y corrigen en el turno fijo, con *⋯ Más → Ver señas cobradas* (el empleado ve las que cargó él); los socios también en *Turnos fijos*, en el historial de la seña.
- **Cuenta del turno** (bebidas y artículos que se pagan al final):
  - **+ Consumo** en el turno desplegado: elegís productos con el mismo buscador, rubros y escáner de *Vender*. Se anotan **sin cobrar** y el **stock baja en ese momento**. También desde *Ventas → Vender*, con **Anotar en un turno** (primero aparece el que está en juego).
  - **Debe $X** en el renglón = lo que falta del turno + los consumos sin cobrar. **Ver cuenta** (botón principal o *⋯ Más*) abre la cuenta: consumos, cobros hechos y resumen. **Quitar 1** saca un consumo sin cobrar y lo devuelve al stock.
  - **Cobrar**: *Todo* o *Una parte* (cuánto del turno y qué consumos, ej. 2 de 4 aguas), en efectivo o transferencia. Si otro cobró o anotó algo mientras tanto, no cobra: muestra la cuenta como quedó.
  - **Cerrar cancha**: sólo con saldo $0 (*✓ Todo pago*). Si hay transferencias sin confirmar avisa, pero deja cerrar. **Cerrar con deuda** es sólo de socios y pide el motivo. Cerrada no admite consumos; la reabre un socio, o se reabre sola si una corrección, una anulación o una transferencia que no llegó deja saldo.
  - Un consumo sin cobrar **no es ingreso ni caja**. Al cobrarlo se crea la venta con el precio y el costo del momento en que se anotó.
  - Si se anula la venta o no llega la transferencia, los consumos vuelven a *sin cobrar* y **el stock no se devuelve** (ya se consumieron).
  - Un turno con consumos sin cobrar **no se puede cancelar ni marcar *No vino***: antes hay que cobrarlos o quitarlos. *Suspender por lluvia* lo saltea y avisa cuáles quedaron.
  - Arriba de la Agenda, **N canchas sin cerrar** incluye las de otros días. Los turnos que terminaron antes de instalar esta versión no aparecen, salvo que se les anote un consumo.
- **Cambiar precio**: otro monto para esa reserva (descuento, precio especial) o **0 = gratis**.
- **Cambiar fecha/hora** (sólo socios, turnos que todavía no empezaron): elegís otro día y un turno libre. Se mueve la misma reserva: cliente, link, código y lo cobrado. Mantiene el precio salvo que tildes "usar el precio del nuevo horario". En un turno fijo mueve sólo esa fecha (no se vuelve a crear en el horario original). Queda en *Cambios* y hay botón para avisarle al cliente por WhatsApp.
- **Cancelar**: libera el turno. En un fijo dice **Liberar esta fecha** (sólo esa semana). Si ya había pagado algo, pregunta qué hacer con esa plata:
  - **Retener**: queda como ingreso (ej. canceló tarde).
  - **Devolver** (sólo socios): se registra una **devolución** (monto, efectivo/transferencia, quién) y se descuenta de los ingresos.
- **No vino**: aparece cuando el turno ya empezó y todavía no está pagado por completo. Lo marca **ausente**: se queda con lo cobrado (la seña) y **no se le reclama el resto** (no figura como deuda). Se puede **Deshacer** si fue un error.
- En *Canceladas, vencidas y ausentes* de cada día: **Registrar devolución** (socios) para devolver plata de una cancelación que se había retenido.
- **+ Reserva**: cargar a mano a alguien que pidió por teléfono, o un uso de socios. Se puede poner **otro precio** o tocar **Gratis**, cuánto pagó ya, cómo, y una nota (ej. "partido entre socios"). Queda confirmada.
- **Turnos que ya pasaron** (socios y empleados): un horario pasado que quedó sin reserva tiene **+ Cargar turno alquilado** para registrarlo después. Si había una reserva que venció sin pagar o quedó como *No vino*, en la misma tarjeta está **Se jugó** / **Sí vino** para corregirla. Cuentan como turno alquilado en la fecha del turno; el cobro queda con la fecha en que se carga.
- **Bloquear**: botón **⋯** de arriba → **Bloquear turnos** → tildá uno o varios libres → *Bloquear* → escribí el motivo (lluvia, torneo, socios); *Listo* sale sin bloquear. O **⋯ → Bloquear todo el día**. Para volver atrás: tocá el turno → *Desbloquear*.
- Abajo de todo, **Canceladas y vencidas**: si alguien pagó tarde y el turno sigue libre, *Confirmar igual*. Si ese horario ya lo tiene otro, dice quién y no ofrece el botón.

**Turnos fijos**: uno o **varios días y horarios por semana** (ej. martes y jueves 19:30, con *+ Agregar otro día u horario*), nombre, desde/hasta, precio especial opcional y **seña en garantía** (por defecto la seña de la configuración, $ 10.000). La seña se paga **una sola vez** y queda guardada mientras dure el fijo: **cada semana pagan el turno completo**. En cada fijo: *Registrar seña* (monto, transferencia/efectivo), *Devolver seña* y su historial. En la Agenda, el turno del fijo muestra "Seña en garantía" o "Seña pendiente". Si **no vino**, al tocar *No vino* se puede **cobrar ese turno con la seña** (el fijo queda con la seña a reponer). La seña no cuenta como ingreso mientras está en garantía (sí cuando se usa) y, si se cobró en efectivo, está en la caja de quien la recibió. Se agendan solos para las próximas 4 semanas. Si un fijo choca con una reserva existente, te avisa qué fechas no pudo cargar.

**Precios y horarios**: precio, seña, tarifas especiales, horario de cada día, reglas (duración, días para reservar, minutos para pagar, horas para cancelar), alias, titular, WhatsApp, cartel de aviso y texto de cancelación. Cada bloque tiene su botón *Guardar*.

**Ingresos**: cobrado en el mes (ya descontadas las devoluciones), cuántos **no vinieron**, **señas retenidas** (ausentes y cancelaciones sin devolver), **devoluciones**, (web y fijos), **cuánto por transferencia y cuánto en efectivo**, **cuánto cobró cada socio**, lo que falta cobrar de turnos ya jugados, los **consumos sin cobrar** y **quién debe** (turno + consumos, con su WhatsApp y el motivo si se cerró con deuda), ocupación, turnos gratis, cancelados, vencidos y bloqueados.

**Ventas** (buffet y tienda, sólo socios):
- **Buscador** (arriba de *Vender* y de *Productos*): filtra mientras escribís, con coincidencia parcial y sin importar mayúsculas ni acentos ("sandw" encuentra *Sándwich*). Busca en nombre, artículo, marca, rubro, subrubro y código de barras; con varias palabras tienen que estar todas ("agua villa"). La **×** (o Escape) lo limpia. En las tres pantallas el árbol muestra sólo las ramas con coincidencias, ya abiertas y con cuántas hay en cada una; al borrar el texto vuelve a quedar como estaba. Si lo escrito es **exactamente un código de barras**, aparece ese producto aunque su rama esté cerrada (para el lector).
- **Vender**: los productos están en un **árbol** rubro → subrubro → productos, en el orden de la pestaña *Rubros* (lo que no tiene rubro, al final en *Sin rubro*). Al entrar está todo cerrado: tocá un renglón para abrirlo o cerrarlo, o **Expandir todo / Contraer todo**. En gris, cuántos productos hay; en lima, cuántas unidades elegiste adentro, también con la rama cerrada. Las ramas abiertas se recuerdan mientras no cierres la pestaña, por separado para *Vender* y *+ Consumo*. Tocar el nombre o el **+** suma 1; con − y + ajustás. El stock se muestra sólo si está en el mínimo o por debajo (*quedan 2*); lo que no tiene stock va al final de su rama. El botón **⋯** al lado de la cámara tiene la lista de **stock bajo** y, para socios, el consumo al costo. Si el buscador deja **un solo producto**, **Enter** lo suma y limpia el texto para seguir. **Con lectora USB o Bluetooth** (tipea el código y manda Enter) se escanea directo en el buscador: suma el producto, o avisa si el código no está cargado o el producto está desactivado. El botón **📷** al lado del buscador abre la cámara y **cada lectura suma 1** al carrito (con sonido y vibración; el mismo código vuelve a contar recién cuando deja de verse un momento, así no se suma dos veces sin querer). Abajo aparece la barra con el total → **Ver y cobrar** → elegís **Efectivo** o **Transferencia** → **Cobrar**. Si hace falta, *cambiar precio* de un producto sólo para esa venta (ej. promo). Si no alcanza el stock, no deja vender.
- **Historial**: ventas del día con total en efectivo y en transferencia, quién vendió y qué. **Corregir** cambia el medio y la nota (el total sale de los productos), con las mismas reglas que los cobros de turnos. **Anular venta** (sólo socios) devuelve el stock (no se borra: queda tachada y en *Cambios*).
- **Productos** (sólo socios): el mismo **árbol** que en *Vender*, con su propia memoria de ramas abiertas. Cada rama dice cuántos productos tiene y cuántos hay **a reponer** (activos con stock en el mínimo o por debajo). Cada producto muestra precio, stock y margen; al tocarlo se despliegan el código, el costo y los botones **Stock** y **Editar** (uno por vez). Los inactivos van al final de su rama. Los filtros **A reponer (N)** y **Sin costo (N)** (productos activos) se combinan con el buscador. *Editar* abre el formulario en el lugar del producto; si se cierra su rama con cambios sin guardar, pregunta, y si se filtra, el formulario pasa arriba con lo escrito. Al guardar, se abre la rama donde quedó y se resalta. Al final de cada rama abierta, **+ Producto en …** abre el alta con ese rubro ya elegido.
- **Alta y edición de productos** (sólo socios): **+ Nuevo producto** con **artículo** (genérico, ej. *Agua sin gas*), **marca**, **tamaño** y **unidad** (unidades, ml, l, g, kg): el **nombre se arma solo** como "Artículo Marca Tamaño unidad" (*Agua sin gas Villavicencio 500 ml*) y se puede editar a mano (*Usar "…"* vuelve al armado). Además **rubro o subrubro** (obligatorio), **código de barras** (opcional, no se puede repetir), **precio de venta**, **precio de costo** opcional, stock inicial y "avisar con" N unidades). Con el costo se ve cuánto se gana por unidad y el margen. **El costo lo ven sólo los socios**; cada venta guarda el costo de ese momento, así la ganancia no cambia si después se actualiza. Para alquileres o servicios se destilda *Controlar stock*. Botón **Stock** → *Entró mercadería* (suma, con costo unitario opcional que pasa a ser el costo del producto) o *Ajuste* (ej. −2 por roturas), con el **historial de costos** (cada ingreso, el stock inicial y los cambios a mano, con quién y cuándo, y cuánto subió o bajó) y los movimientos. En productos sin control de stock el botón se llama **Costos**. En *Editar*, el código de barras se puede escribir, pasar con la lectora (el Enter no guarda el formulario) o escanear con 📷. Un producto que ya no se vende se desactiva en *Editar* (no se borra, para no perder el historial). **Descargar CSV** baja lo filtrado, o todo si no hay filtro, sin importar qué ramas estén abiertas (nombre, rubro, subrubro, artículo, marca, tamaño, unidad, código, precio, costo, stock).
- **Productos → 📷 Escanear** (sólo socios): carga por código de barras, pensada para **recibir un pedido entero**. Abre la cámara trasera (en Android/Chrome usa el lector nativo `BarcodeDetector`; en iPhone/Safari, que no lo tiene, la librería **ZXing**, que se descarga sólo en ese momento) y siempre hay un campo para escribir el código, que también sirve con **lectoras USB o Bluetooth**. Al leer suena un pitido corto y vibra (en iPhone no vibra). Si se negó el permiso de la cámara, la pantalla explica cómo activarlo (iPhone, Android o compu) y mientras tanto se puede seguir con el campo.
  - **Código nuevo → alta**: formulario con el código ya cargado, artículo, marca, tamaño, unidad, rubro/subrubro, precio de venta, costo, **cantidad que entra** y stock mínimo.
  - **Código existente → ingreso de mercadería**: muestra el producto, su stock y su **último costo**. Se carga la **cantidad** (con − y +) y el **costo unitario** (viene con el último). Con **Viene en pack**: cantidad de packs, unidades por pack y costo del pack, y calcula las unidades y el costo unitario. Al guardar suma el stock, el costo del producto pasa a ser el nuevo (siempre se muestra el último) y queda el movimiento con cantidad, costo unitario y quién lo cargó.
  - Si el **costo subió**, muestra cuánto bajó el margen y ofrece **Actualizar precio de venta** con el precio que devuelve el margen anterior (redondeado hacia arriba a $10, editable). **El precio nunca cambia solo.**
  - Después de guardar **vuelve a la cámara** para el siguiente artículo (el que se acaba de cargar se ignora unos segundos, por si sigue enfocado). **Terminar** muestra el resumen: artículos, unidades, total gastado y el detalle.
  - La cámara necesita la página en **https** (en Vercel ya lo está).
- **Productos → Rubros** (sólo socios): el árbol de rubros y subrubros, con los vacíos y los inactivos, y cuántos productos activos tiene cada uno. **+ Nuevo rubro** arriba; en el **⋯** de cada uno: **Ver productos**, **Renombrar**, **+ Subrubro** (un solo nivel), **Subir / Bajar** (no cierran la hoja; ese orden se usa en todos los árboles) y **Desactivar / Activar**. Los rubros **no se borran**: desactivado, deja de aparecer al cargar productos, pero sus productos se siguen vendiendo (el rubro sigue en el árbol de *Vender* mientras tenga productos activos). Desactivar un rubro desactiva también sus subrubros; un subrubro se puede volver a activar cuando su rubro está activo. Todo queda en *Cambios*. Los rubros de arranque son los de las categorías de antes: Bebidas, Alimentos, Pelotas, Paletas, Alquiler y Otros.
- Arriba avisa los productos con **stock bajo**.
- En **Ingresos** se suman las ventas del mes: total, efectivo/transferencia, **ganancia (ventas − costo)**, **mercadería en stock valuada a costo**, **por rubro** (con el detalle por subrubro y botón **CSV**), lo más vendido, quién vendió y qué reponer.

**Cambios**: registro automático de **todo** lo que se modifica (reservas, cobros, precios, horarios, tarifas, turnos fijos, socios, productos, rubros): quién, cuándo y qué valor tenía antes y después. Lo escribe la base de datos sola; nadie lo puede editar ni borrar. Se puede filtrar por tipo. "cliente (web)" = lo hizo un cliente desde la web; "sistema" = algo automático (ej. una reserva que venció).

**Equipo** (antes "Socios"): agregar gente como **Socio** o **Empleado**, cambiar el rol o quitarla. Nadie se puede quitar ni cambiar el rol a sí mismo, y siempre tiene que quedar al menos un socio.

| Puede… | Socio | Empleado |
|---|---|---|
| Agenda: ver, confirmar pagos, registrar cobros, cancelar, bloquear, avisar por WhatsApp | ✅ | ✅ |
| Cargar reservas a mano a precio normal | ✅ | ✅ |
| Reservas gratis o con otro precio, cambiar precio de una reserva | ✅ | ❌ |
| Cambiar fecha u hora de una reserva | ✅ | ❌ |
| Corregir una transferencia que todavía no confirmó un socio | ✅ (de cualquiera) | ✅ (sólo lo que cargó) |
| Corregir un cobro o venta en efectivo | ✅ (de cualquiera, sin límite de día) | ✅ (sólo lo que cargó, ese mismo día y si no lo rindió) |
| Corregir una transferencia ya confirmada o rechazada | ❌ | ❌ |
| Cuenta del turno: anotar y quitar consumos, cobrar, cerrar la cancha con saldo $0 | ✅ | ✅ |
| Cerrar la cancha con deuda, reabrir la cuenta | ✅ | ❌ |
| Anular cobros, registrar devoluciones | ✅ | ❌ |
| Marcar "No vino" y cancelar reteniendo la seña | ✅ | ✅ |
| Ventas: vender y ver el historial del día | ✅ | ✅ |
| Cambiar el precio de un producto en una venta, anular ventas | ✅ | ❌ |
| Productos y stock (alta, edición, ingresos, ajustes, carga por código, costos) | ✅ | ❌ |
| Escanear para sumar al carrito en Vender | ✅ | ✅ |
| Rubros y subrubros (crear, renombrar, ordenar, desactivar) | ✅ | ❌ (los ven sólo para filtrar al vender) |
| Turnos fijos, Precios y horarios, Ingresos, Cambios, Equipo | ✅ | ❌ |

Estas reglas las controla la **base de datos** (funciones `exigir_socio`), no sólo la pantalla: un empleado no puede saltearlas. Para cambiar qué puede hacer un empleado, en `supabase/schema.sql` se cambia `exigir_socio()` por `exigir_admin()` (o al revés) en la función correspondiente, y en `components/admin/Panel.tsx` la lista `GRUPOS` (`soloSocio`: los grupos "Club" y "Números" sólo los ven los socios).

---

## 3 quater. Estadísticas, caja y gastos (sólo socios)

### Cancelaciones, lluvia y bloqueos
- Al **cancelar** se elige el **motivo**: *lo pidió el cliente*, *decisión del club*, *lluvia* u *otro*. Si cancela el cliente desde la web queda "cliente".
- **Lluvia devuelve siempre la seña** (lo puede hacer cualquiera del equipo). En la Agenda, **⋯ → 🌧️ Lluvia** suspende el día desde un horario: cancela todos los turnos con motivo lluvia, devuelve las señas y bloquea los turnos libres.
- Al **bloquear** se elige el motivo: *lluvia*, *torneo*, *cancha abierta*, *uso de socios* u *otro*. **Torneo y cancha abierta cuentan como uso de la cancha**; los demás bloqueos se restan de los turnos disponibles.
- El **celular es obligatorio** en turnos fijos y en reservas cargadas a mano (así cada cliente queda identificado).

### Caja y gastos (`/admin/caja`)
- **Caja**: cuánto efectivo tiene cada persona del equipo = cobros en efectivo (turnos, buffet y señas de fijos) + lo que recibió de otros − devoluciones en efectivo − gastos y reintegros pagados con su caja − lo que ya **rindió**. Lo que entra por transferencia va directo a la cuenta del club.
- **Rendir el efectivo**: cada uno (socio o empleado) toca el ícono 🔔 de la barra superior (muestra un número cuando hay algo pendiente) y ve *Efectivo en tu caja* y el botón **Rendir**: *La transferí a la cuenta del club* (con n° de comprobante) o *Se la di en mano a un socio*. Queda **pendiente** hasta que un socio confirma (*Llegó a la cuenta* / *Lo recibí*, o *No llegó*); recién ahí baja de su caja. Lo que se le da a un socio pasa a la caja de ese socio, que después lo rinde a la cuenta. La rendición de un socio a la cuenta queda confirmada directo. En *Caja y gastos → Caja* aparecen las rendiciones *Para confirmar* y el historial; *Me lo dio en mano* registra que un socio recibió efectivo de alguien.
- **Transferencias por confirmar** (arriba de *Caja*, sólo socios; un cobro de la cuenta de un turno —turno + consumos— es una sola línea y se confirma o rechaza entero): cuando un **empleado** registra algo cobrado por transferencia (cobro o seña de un turno, seña de un turno fijo, venta del buffet), un socio mira la cuenta del club y toca **Llegó** o **No llegó**. El cobro cuenta igual desde que se carga, y el empleado ve si está *Esperando confirmación* o *Confirmada*. Mientras está pendiente lo puede **corregir**: el socio ve *Corregido: antes $ X* y, si el monto cambió mientras tenía la lista abierta, la base no confirma ni rechaza y le pide que la actualice. Si un cobro en efectivo de un empleado se corrige a transferencia, aparece acá; si pasa a efectivo, sale de la lista. *No llegó* anula el registro (el turno vuelve a deber esa plata, la venta se anula y devuelve el stock, la seña del fijo deja de contar) y queda en *Cambios*. Las transferencias que carga un socio, el efectivo y las devoluciones no se confirman. Las pendientes suman al número del ícono 🔔 de los socios y se marcan *Transferencia por confirmar* en los cobros de la Agenda y en Ventas (sólo las ven los socios).
- **Gastos**: fecha, concepto, categoría, monto y **¿quién pagó?** (elegido por defecto: la primera):
  1. **Efectivo de mi caja**: la de quien lo carga (un socio puede elegir la caja de otro). Descuenta de esa caja.
  2. **Cuenta del club** (sólo socios).
  3. **De su bolsillo**: quien lo carga (un socio puede elegir a otro). Queda como deuda del club con esa persona, en *A reintegrar*.

  **Historial**: mes con flechas, filtros por categoría, quién pagó y medio, y buscador en concepto o nota (sin acentos ni mayúsculas). Arriba el **total filtrado** (sin anulados) y **Descargar CSV** con lo filtrado. Los anulados se ven tachados. Se anulan, no se borran.
- **Permisos** (los controla la base con `exigir_admin` / `exigir_socio`, no sólo la pantalla): los **empleados** entran desde *Gastos* en la barra de abajo, cargan gastos pagados con **su** caja o de **su** bolsillo, y ven sólo los suyos y lo que el club les debe. Los **socios** ven todo, cargan a nombre de cualquiera y son los únicos que **anulan**, reintegran y editan categorías.
- **A reintegrar**: lo que el club le debe a cada uno (gastos de su bolsillo − reintegros). **Reintegrar** (socios): monto (no más de lo que se debe), desde la **cuenta del club** o desde el **efectivo de una caja** (descuenta de esa caja), con nota. Cuando el saldo llega a 0 sale de pendientes. Debajo, el historial de reintegros (se anulan, no se borran; un gasto de bolsillo ya reintegrado no se puede anular sin anular antes el reintegro).
- **Categorías** (Gastos → *Categorías*, sólo socios): agregar, renombrar, ordenar ↑↓ y desactivar (no se borran; los gastos viejos conservan la suya). Arrancan con las de siempre (alquiler, luz, mantenimiento, insumos, otros). Se usan también en costos fijos y en Estadísticas.
- **Balance** (sólo socios): mes con flechas; ingresos (turnos + buffet), gastos por categoría, resultado del mes y saldo acumulado desde el primer movimiento; lista de los últimos 12 meses con su resultado (tocar uno lo abre). Sale de `est_resultado`, la misma función de Estadísticas (no se repiten cálculos).
- Todo (gastos, anulaciones, reintegros y categorías) queda en **Cambios**.
- La categoría **Sueldos** la usan los pagos de comisiones (ver abajo).
- **Costos fijos**: lo que cuesta mantener el club por mes, **por tramos**. Cuando el alquiler aumenta, se carga un tramo nuevo "desde" ese mes; los meses anteriores quedan con el valor viejo. Sólo se usan para el punto de equilibrio (si se paga el alquiler, cargalo también como gasto).

### Comisiones de la empleada (`/admin/comisiones`)
Parte del sueldo de la empleada es una **comisión fija por cada turno efectivo** (`configuracion.comision_turno`, la cambian sólo los socios en *Precios y horarios*).
- **Turno efectivo**: reserva de **cliente, fijo o partido**, **confirmada** y **ya terminada** (fin ≤ ahora). No cuentan los bloqueos ni los turnos cancelados, vencidos o pendientes. Los **ausentes** (el cliente no vino) cuentan sólo si está tildado *También cuentan los turnos en que el cliente no vino* (`comision_cuenta_ausentes`, por defecto no).
- **Semana**: de lunes 00:00 a domingo 23:59, **hora Argentina**, según el inicio del turno (un turno del domingo 23:30 es de esa semana; uno del lunes 00:00, de la siguiente).
- **Pantalla**: arriba la **semana en curso** (turnos efectivos hasta ahora, horas y total estimado); debajo las **últimas 12 semanas** con su cantidad, horas, total y estado (*Abierta*, *Cerrada*, *Pagada*). *Ver detalle* muestra cada turno (fecha, hora, tipo, nombre) y **⬇ CSV** lo descarga.
- **Cerrar semana** (socios, sólo con la semana terminada y sus turnos ya jugados): guarda una **foto** (cantidad, horas, comisión, total y detalle) en `liquidaciones_comision`. Aunque después cambie la comisión o algún turno, la semana cerrada no cambia. **Anular** la deja abierta otra vez (con los números en vivo) y se puede volver a cerrar.
- **Marcar pagada** (socios): carga un **gasto** en la categoría *Sueldos* por el total, desde la **cuenta del club** o el **efectivo de la caja** del socio que lo registra. Anular una semana pagada anula también ese gasto.
- **Permisos** (en la base): los empleados ven la pantalla en **modo lectura** (sus números y el detalle, sin botones; la entrada *Comisiones* de su barra). Los socios la ven en *Números* y son los únicos que cierran, pagan, anulan y cambian la comisión. Todo queda en **Cambios**.
- Funciones: `comisiones_semana(lunes)` (cualquier día sirve: se toma su lunes; si la semana está cerrada devuelve la foto) y `comisiones_semanas()`; `admin_cerrar_comisiones`, `admin_pagar_comisiones`, `admin_anular_comisiones`. Migración `20261218120000_comisiones.sql`.

### Estadísticas (`/admin/estadisticas`)
Selector de período (hoy, esta semana de lunes a domingo, este mes, mes anterior o fechas a elección) que se aplica a todo. Cada tabla tiene **⬇ CSV** (se abre en Excel).

| Sección | Qué muestra |
|---|---|
| **Resumen** | Ingresos, ocupación, turnos, cancelaciones, no presentados y resultado, con **variación %** contra el período anterior del mismo largo; resultado del mes en curso; **punto de equilibrio**. |
| **Uso de la cancha** | Ocupación total, por horario y por día; **mapa de calor** día × horario; **horas muertas**; bloqueos por motivo. |
| **Clientes** | Ranking por turnos o por monto (turnos, gastado, cancelaciones, no presentados, deuda, último turno); nuevos vs recurrentes; **dejaron de venir** (con botón de WhatsApp); **ficha de cliente** con todo su historial. |
| **Cancelaciones** | Cantidad y %, con y sin lluvia; por motivo; con menos o más de 24 h; quién canceló; **plata que no entró** por cancelaciones, lluvia y no presentados. |
| **Ingresos y caja** | Transferencia, efectivo y total (turnos y buffet por separado); serie diaria, semanal o mensual; **dónde está la plata**: las transferencias en una sola línea (cuenta del club) y el efectivo por persona; efectivo en manos de cada uno; ticket promedio y promedios por día y por turno; **comprometido** (reservas futuras) y **deudores**. |
| **Resultado** | Ingresos − gastos por mes con variación; gastos por categoría; punto de equilibrio. |

**Definiciones (están en un solo lugar, en la base de datos):**
- **Turno alquilado** = reserva *confirmada* (futura) o *jugada* (confirmada que ya terminó). Nunca cancelada ni "no se presentó". Lo define la vista `v_turnos` (columna `alquilado`) y todas las métricas la usan.
- **No se presentó** = turno marcado "No vino": cuenta aparte. Para el club, el ingreso es la seña retenida; lo perdido es el resto.
- **Ocupación** = (turnos alquilados + torneos/cancha abierta) ÷ (turnos de la grilla − bloqueos por lluvia, socios u otros). La grilla de cada día es la que estaba vigente ese día (historial de horarios).
- **Horas muertas** = día + horario con al menos 2 turnos disponibles en el período y menos de 20 % de ocupación.
- **Ingresos** = por **fecha de cobro**: cobros de turnos (menos devoluciones) + ventas del buffet.
- **Ticket promedio** = ingresos por turnos ÷ reservas con algún cobro. **Promedio por turno** = lo cobrado de los turnos jugados ÷ turnos jugados.
- **Plata perdida** = precio del turno − lo que quedó cobrado.
- **Punto de equilibrio** = costos fijos del mes ÷ precio promedio de los turnos jugados de los últimos 90 días (si no hay datos, el precio base). "Faltan" = turnos necesarios − turnos alquilados del mes.
- **Cliente** = se identifica por su celular (los registros viejos sin celular, por nombre). **Nuevo** = su primer turno cae en el período. **Dejó de venir** = jugó por última vez hace 30 días o más y no tiene nada reservado.
- **Deudores** = turnos jugados con saldo pendiente (de siempre, no depende del período).

---

## 3 quinquies. Planilla de Google (totales y stock)

Un Google Sheet que baja solo (todas las mañanas o con un botón) los números del club. Programa: `integraciones/google-sheets/Codigo.gs`. Pestañas:

| Pestaña | Qué tiene |
|---|---|
| **Resumen** | Hoy, este mes y mes anterior: ingresos (transferencia, efectivo, turnos, buffet), gastos, resultado, turnos, ocupación, cancelaciones, no presentados, ticket promedio, deuda, comprometido y punto de equilibrio. |
| **Mensual** | Últimos 12 meses: ingresos de turnos, buffet, gastos, resultado y costos fijos. |
| **Stock** | Productos con precio, stock, mínimo, "REPONER" en rojo, **costo, margen y valor del stock a costo**. |
| **Caja** | Efectivo en manos de cada persona del equipo. |

**Instalación (una vez, mejor desde una computadora):**
1. **Cuenta de la planilla.** En la web → *Ingresar* → *No tengo cuenta: crear una*, con un email propio con alias, por ejemplo `tuemail+planilla@gmail.com` (llega a tu mismo Gmail), y una contraseña larga. Confirmá el mail.
2. **Dale acceso.** Panel → *Equipo* → agregá ese email como **Socio** (las estadísticas son sólo para socios).
3. **Planilla.** Creá un Google Sheet nuevo → *Archivo → Configuración* → Configuración regional **Argentina** y zona horaria **(GMT-03:00) Buenos Aires**.
4. **Programa.** *Extensiones → Apps Script* → borrá lo que haya → pegá todo `integraciones/google-sheets/Codigo.gs` → 💾 Guardar.
5. **Datos de acceso.** En Apps Script, ⚙️ *Configuración del proyecto* → *Propiedades del script* → agregá:
   - `SUPABASE_URL` = la dirección del proyecto (la misma que `NEXT_PUBLIC_SUPABASE_URL` de Vercel)
   - `SUPABASE_ANON_KEY` = la clave `anon public` (la misma que `NEXT_PUBLIC_SUPABASE_ANON_KEY`)
   - `PLANILLA_EMAIL` y `PLANILLA_PASSWORD` = los de la cuenta del paso 1
6. **Primera vez.** Volvé al editor (`< >`), elegí la función `actualizarTodo` arriba → **Ejecutar** → *Revisar permisos* → tu cuenta → *Configuración avanzada → Ir a … (no seguro)* → *Permitir* (es tu propio programa).
7. **Automático.** Volvé a la planilla y recargala: aparece el menú **Villars Padel** → *Actualizar sola todas las mañanas* (a las 7). También *Actualizar ahora*.

**Cuidado:** quien pueda **editar** la planilla puede ver esos datos de acceso. Compartila con los demás sólo como **lector**. Si un día cambia la contraseña de esa cuenta, actualizá `PLANILLA_PASSWORD`.

---

## 3 sexies. App en el teléfono y notificaciones

La web se puede **instalar como app** (PWA): ícono en la pantalla de inicio, se abre a pantalla completa con los colores del club.

### Pantalla de entrada animada (splash)

Al abrir la web (o la app instalada) aparece un instante el **fondo azul cancha con la pelota que cae, rebota dos veces y se agranda**, y debajo *VILLARS PADEL CLUB*; después se desvanece y se ve la página, que ya cargó por debajo. Dura 1,2 s y **tocar la pantalla la saltea**.

- Se ve **una sola vez por sesión** (pestaña o app abierta), en la primera carga; no en cada cambio de página.
- **No aparece** si se entra directo por un link compartido (`/reserva/…`, `/partidos/…`).
- Con *Reducir movimiento* activado en el teléfono: sólo el logo quieto 0,4 s y un fundido.
- Durante la animación la barra de estado / del navegador queda azul; al terminar vuelve a `#03102E`. En Android la pantalla nativa de la app ya es azul (`background_color` en `app/manifest.ts`) y en iPhone hay imágenes de inicio (`public/inicio/`), así empalman sin salto de color.

**Dónde se ajusta o se desactiva:** `components/Entrada.tsx`, arriba de todo: `DURACION_MS` (duración total; las etapas son proporcionales), `DURACION_QUIETA_MS` (con reducir movimiento) y `ENTRADA_ACTIVA = false` para apagarla. Ahí también están los colores y las rutas donde no se muestra. Las imágenes de inicio del iPhone se regeneran (si cambia el diseño o se agrega un tamaño en `IPHONES`, en `app/layout.tsx`) con la web corriendo: `node scripts/pantallas-inicio.mjs http://localhost:3000` (usa Playwright con Chromium).

**Para volver a verla** (se guarda en `sessionStorage`, clave `vpc-entrada`): cerrar la pestaña y abrir la web en una nueva; en la app instalada, cerrarla del todo (deslizarla en el selector de apps) y volver a abrirla. Si no: iPhone → *Ajustes → Apps → Safari → Avanzado → Datos de sitios web* → borrar el del club; Android → Chrome → candado de la barra de direcciones → *Configuración del sitio → Borrar datos*. En la computadora: herramientas de desarrollo (F12) → *Application/Almacenamiento → Session Storage* → borrar `vpc-entrada` y recargar.

**Notificaciones (socios y empleados, los dos perfiles reciben lo mismo):** llega un aviso a todos los dispositivos activados con cada novedad de una reserva (de cliente, turno fijo o partido), con nombre, día y horario. Al tocarlo se abre el panel en ese día con la reserva resaltada.

| Novedad | Aviso (ejemplo) |
|---|---|
| Alta de reserva | *Nueva reserva* — Juan Pérez · sáb 13/12 · 19:30 a 21:00 · falta la seña |
| Partido nuevo | *Nuevo partido* — Partido de Nico · vie 18/12 · 19:30 a 21:00 · buscando jugadores |
| Cambio de fecha u horario | *Reserva cambiada de horario* — Lucía · ahora jue 17/12 · 21:00 (antes mié 16/12 · 18:00) |
| Seña recibida / partido completo | *Reserva confirmada* — Lucía · mié 16/12 · 18:00 a 19:30 · seña recibida |
| Cancelación | *Reserva cancelada (turno fijo)* — Mauro · mar 15/12 · 19:30 a 21:00 · por lluvia |
| Vencida sin pagar | *Reserva vencida* — … · no pagó la seña, el turno quedó libre |

No se avisan: los bloqueos, los turnos fijos que se generan solos cada semana, los "no vino" ni los cambios de precio o cobros.

**Activarlas en cada dispositivo** (cada socio/empleado en el suyo; se pueden tener varios):
- **iPhone / iPad** (iOS 16.4 o más nuevo): abrir la web en **Safari** → botón **Compartir** → **Agregar a pantalla de inicio** → abrir la app desde ese ícono → entrar a `/admin` → **Activar notificaciones** → *Permitir*. En Safari sin instalar no funciona (Apple no lo permite); el panel muestra estas instrucciones.
- **Android / computadora** (Chrome, Edge, Firefox): entrar a `/admin` → **Activar notificaciones** → *Permitir*. (Opcional en Android: menú ⋮ → *Instalar app*.)
- Para dejar de recibirlas en ese dispositivo: **Desactivar**, en el mismo cartel.

**Cómo funciona:** al guardarse la reserva, la base anota un evento y le avisa a la web (`/api/push/evento`, con la extensión `pg_net` de Supabase); la web manda los avisos. Si algo falla (sin internet, sin configurar, teléfono apagado), **la reserva se guarda igual**: el aviso sale después y cualquier error se ignora. Cada evento se avisa una sola vez. Si un teléfono dio de baja la suscripción (desinstaló la app, borró datos), se borra sola de la base.

**Configuración necesaria (una sola vez):** en Vercel, la variable `SUPABASE_SERVICE_ROLE_KEY` (ver *Puesta en marcha*). Las claves VAPID (las "firmas" de las notificaciones) **no hay que cargarlas**: la web las genera sola la primera vez y las guarda en la tabla privada `push_claves`; la privada nunca sale del servidor. Si alguna vez cambia la dirección de la web, actualizar `configuracion` → `sitio_url`.

**Si no llegan:** revisar que la variable esté en Vercel (y que se haya hecho *Redeploy*); en Vercel → *Logs* buscar `push:`; en Supabase → Table Editor → `push_suscripciones` tiene que haber una fila por dispositivo; en el iPhone, *Ajustes → Notificaciones → Villars Padel* tiene que estar permitido. Para cambiar qué se avisa o los textos: función `push_tomar_evento` y trigger `avisar_push` en `supabase/schema.sql` (+ migración nueva).

---

## 3 septies. Cupones de descuento (`/admin/cupones`, sólo socios)

Los socios crean los cupones; los usan los **clientes** (al reservar por la web, o se los aplican en la agenda o en Ventas), el **equipo** (cada empleado para sí mismo) y los **socios** (compras al costo, ver abajo).

**Tipos:** porcentaje (con tope opcional en $) · monto fijo · turno gratis · artículo gratis (un producto puntual, ej. *Tubo de pelotas*, o cualquiera de un rubro, ej. *una bebida*; se regala la unidad más barata de la venta). Porcentaje y monto pueden valer para turnos, para el buffet o para los dos; en el buffet se pueden limitar a un **rubro** (vale también para sus subrubros) o a un **subrubro**.

**Códigos:** *un código para todos* (ej. `VERANO20`) o *códigos únicos* generados (ej. `SORTEO-K7M2QX`, cada uno se usa una vez; cantidad y prefijo a elección, se pueden agregar más). No distinguen mayúsculas.

**Límites (todos opcionales):** usos en total · veces por persona **por día, por semana, por mes o en total** · válido desde / vence (último día). La persona es el **celular** del cliente o el **usuario del panel** en los cupones del equipo. Un uso deja de contar si la reserva se cancela o vence, o si la venta se anula. Un cupón usado no se borra: se desactiva (queda el historial en *Códigos y usos*).

**Descuento de empleados (ejemplo pedido):** Cupones → *+ Nuevo cupón* → plantilla **"Empleados: 15 %, 2 veces por día"** → Guardar. En Ventas (y en la agenda) cada empleado ve el botón *Descuento empleados · 15 % — te quedan 2 hoy*; al tercero del día la base lo rechaza. El porcentaje, las veces y el período se cambian con *Editar*.

**Dónde se aplican:**
- **Web:** en el formulario de reserva, *¿Tenés un cupón de descuento?* → muestra el descuento antes de reservar. Baja el precio y la seña; si el turno queda gratis se confirma solo.
- **Agenda:** en cada reserva, **Aplicar cupón** / **Quitar cupón** (socios y empleados); también al cargar una reserva a mano. Si ya había pagado de más, un socio registra la devolución con **Devolver $…**.
- **Ventas:** en el ticket, *+ Aplicar cupón o descuento de empleado*. Si el cupón de cliente tiene límite por persona, pide el celular. El descuento se reparte entre las líneas, así las ventas por rubro y la ganancia quedan bien.

**Socios al costo (tipo *Al costo*, para *Socios*):** los socios compran en el buffet/tienda pagando el **costo actual** de cada producto (nunca más que el precio de venta).
- Crear: Cupones → *+ Nuevo cupón* → plantilla **"Socios: compras al costo"** (o tipo *Al costo (socios)*). Opcional: **sólo ciertos rubros/subrubros** (un rubro incluye sus subrubros; sin elegir = todo), **tope de unidades** y **tope en $** (lo que paga al costo) por socio **por día, semana, mes o en total**, y vencimiento.
- Usar: Ventas → Vender → **⋯** → **Consumo de socio (al costo)**. Cada producto pasa a costar su costo; los que no tienen costo cargado (o son de otro rubro) no se pueden agregar y se avisa cuál. Arriba se ve cuánto queda de los topes. Los socios **no pagan en efectivo**: por **transferencia** o **a su cuenta** (método `cuenta_socio`, que no entra en ninguna caja y se ve en *Consumos de socios* e *Ingresos*). La base rechaza el efectivo en un consumo de socio y "a su cuenta" en cualquier otra venta.
- Sólo lo aplica un **socio, para sí mismo**: la base lo exige (`exigir_socio`) y el uso queda a nombre de quien está en el panel. Los empleados no ven ni el botón ni la vista.
- La venta queda marcada como **consumo de socio** (`ventas.consumo_socio`). Cada línea guarda precio de venta, descuento y lo pagado; `costo_unit` = lo pagado, así en la ganancia del buffet cuenta como **margen 0**, no como pérdida.
- **Anular la venta** (Historial) anula el uso del cupón (no se borra; libera los topes) y queda en Cambios.
- **Cupones → Consumos de socios**: por mes (con flechas) y por socio; cada consumo con fecha, socio, productos, cantidades, precio de venta, costo pagado y descuento obtenido; los anulados se ven tachados y no suman. Totales por socio (con lo pagado por transferencia y lo cargado a su cuenta) y **CSV** (una fila por producto).
- **Cupones → Cuentas**: lo que cada socio debe por lo que cargó *a su cuenta*, con sus movimientos. **Registrar pago** (cualquier socio, a nombre de cualquiera): por **transferencia** a la cuenta del club o **compensando** con lo que el club le debe reintegrar por gastos de su bolsillo (baja las dos deudas a la vez y aparece en *Caja → A reintegrar*). Nunca más que la deuda ni, al compensar, más que lo que el club le debe; en efectivo, no. Los pagos se anulan (vuelve a quedar la deuda) y todo queda en Cambios. En Vender, en modo al costo, cada socio ve cuánto debe ya en su cuenta. Tabla `pagos_cuenta_socio`, migración `20261217220000_cuentas_socios.sql`.

Todas las reglas las controla la base (`cupon_controlar`, `cupon_al_costo` y `admin_vender` en `supabase/schema.sql`), así no se pueden saltear desde el navegador. Tests en `tests/cupones.test.mjs` y `tests/al_costo.test.mjs`.

---

## 3 octies. Ads: publicidad emergente (`/admin/ads`, sólo socios)

Un recuadro centrado sobre la portada de reservas, con una cruz para cerrar arriba a la izquierda. Se administra en **Panel → Club → Ads**.

- **Mostrar publicidad** (arriba): interruptor general. Viene **apagado**; apagado no se muestra ninguna.
- **+ Nueva publicidad**: nombre interno (no lo ve el cliente), **código del anuncio** (HTML, hasta 50.000 caracteres), desde y hasta (las dos inclusive, en hora argentina; *Sin vencimiento* si no termina), formato (vertical 4:5, cuadrado 1:1 u horizontal 16:9), frecuencia (cada vez que se abre la página, o una vez por día por persona) y mostrar sí/no.
- **Insertar ejemplo**: una imagen a todo el recuadro con link; se cambian las dos direcciones. La imagen tiene que estar subida en algún sitio con `https://`.
- **Vista previa**: igual que la ve el cliente, sin guardar. Si en 4 segundos no hay nada para ver, avisa: en ese caso al cliente no le aparece nada.
- **Estados**: *Activa*, *Programada* (todavía no empezó), *Vencida* y *Apagada*. **Duplicar** abre una copia para cambiarle las fechas.
- Si hay **varias activas**, en cada visita se elige una al azar. Si justo toca una de "una vez por día" que la persona ya vio, esa vez no se muestra ninguna.
- Avisa (sin impedir guardar) si hay direcciones `http://` o código de **Google AdSense**: Google no permite sus anuncios en ventanas emergentes.

**Cuándo aparece:** sólo en `/`, una vez por carga de la página, después de la animación de entrada. No aparece si la persona ya abrió el formulario de reserva, ni si el aviso falla o tarda más de 4 segundos. Los turnos cargan por debajo sin esperarla. Se cierra con la cruz, con Escape o tocando afuera.

**Seguridad:** el código pegado se muestra sólo dentro de un `<iframe>` aislado (`SANDBOX_AD` en `lib/ads.ts`): no puede leer la sesión, tocar la página ni redirigirla. **Nunca agregar** `allow-same-origin` ni `allow-top-navigation`. La cruz está fuera del iframe. El público sólo puede llamar a `ad_vigente()`, que devuelve un aviso vigente o nada; la fecha la decide la base. En *Cambios* queda quién y qué cambió, pero no el código. Tests en `tests/ads.test.mjs`.

---

## 4. Archivos del proyecto

```
README.md                      ← este archivo
lib/club.ts                    ← textos de la portada, WhatsApp e Instagram del pie
app/globals.css                ← colores y estilos
app/layout.tsx                 ← tipografías y título de la pestaña
app/page.tsx                   ← portada
app/reserva/[codigo]/page.tsx  ← pantalla de la reserva (pago / cancelar)
app/admin/                     ← pantallas del panel de socios (app/admin/ventas = buffet y tienda)
components/admin/Panel.tsx     ← login del panel, barra inferior (celular) / lateral (pantalla ancha) y el ícono de caja y notificaciones
lib/admin.ts                   ← funciones comunes del panel
app/ingresar/page.tsx          ← ingreso de clientes
app/mis-reservas/page.tsx      ← historial del cliente
components/Ingreso.tsx         ← formulario de ingreso (Google / email)
components/Entrada.tsx         ← pantalla de entrada animada (duración, activarla o no)
scripts/pantallas-inicio.mjs   ← genera las imágenes de inicio del iPhone (public/inicio/)
components/MenuUsuario.tsx     ← botón "Ingresar" / "Hola, …" de arriba
lib/sesion.ts                  ← sesión del usuario
app/admin/estadisticas/        ← sección Estadísticas
app/admin/caja/                ← caja, gastos (quién pagó, filtros, CSV), a reintegrar, balance, categorías y costos fijos
lib/gastos.ts                  ← historial de gastos: filtros, buscador, total sin anulados, quién pagó
components/admin/Graficos.tsx  ← gráficos livianos (barras, mapa de calor, columnas)
lib/csv.ts                     ← exportar tablas a CSV
tests/                         ← tests de los cálculos (npm test)
integraciones/google-sheets/   ← programa de la planilla de Google (Apps Script)
app/partidos/                  ← partidos: lista, armar (nuevo) y cada partido ([codigo])
app/ranking/page.tsx           ← ranking de jugadores
app/admin/partidos/page.tsx    ← panel: partidos y jugadores
app/admin/cupones/page.tsx     ← panel: cupones de descuento (alta, códigos y usos)
app/admin/ads/page.tsx         ← panel: publicidades (Ads)
components/Publicidad.tsx      ← el recuadro de publicidad (portada y vista previa) y cuándo aparece
lib/ads.ts                     ← formatos, documento aislado del aviso y avisos al cargar el código
components/admin/Cupon.tsx     ← campo para aplicar un cupón (y botones del descuento del equipo)
components/admin/ConsumosSocios.tsx ← Cupones → Consumos de socios (al costo): filtros, detalle, totales y CSV
lib/alCosto.ts                 ← consumo de socio al costo: precio al costo, rubros del cupón, resumen y topes
components/admin/OpcionesRubro.tsx ← opciones de rubro/subrubro para un <select> (productos y cupones)
lib/productos.ts               ← rubros, nombre armado ("Artículo Marca Tamaño unidad") y buscador de productos
lib/lector.ts                  ← lector de códigos: limpiar y buscar el código, pack, margen, resumen de la carga
components/admin/Escaner.tsx   ← cámara (BarcodeDetector o ZXing) + campo para lectora, permiso denegado, pitido y vibración
components/admin/CargaPorCodigo.tsx ← Productos → Escanear: alta o ingreso de mercadería, margen y resumen
components/partidos/           ← perfil de jugador, tarjeta, compartir por WhatsApp, cargar resultado
lib/partidos.ts                ← categorías, estados y mensaje para el grupo Falta 1
components/Dialogos.tsx         ← hojas de confirmación, pedir un monto y avisos abajo (en lugar de alert/confirm/prompt)
components/                    ← piezas de las pantallas (calendario, formulario, pie)
lib/formato.ts                 ← formato de fechas y precios
public/pelota.svg              ← ícono
public/iconos/                 ← íconos de la app instalada (PWA)
app/manifest.ts                ← nombre, colores e íconos de la app instalada
public/sw.js                   ← service worker: muestra las notificaciones y abre la reserva al tocarlas
components/admin/Notificaciones.tsx ← "Activar notificaciones" (dentro del ícono 🔔 de la barra superior)
lib/push-servidor.ts           ← envío de notificaciones (sólo servidor)
app/api/push/                  ← evento (lo llama la base) y clave (clave pública VAPID)
supabase/schema.sql            ← TODA la base de datos (tablas, reglas, funciones)
.env.example                   ← modelo de las variables de entorno
```

---

## 5. Base de datos (Supabase)

Todo está en `supabase/schema.sql`. Se pega entero en **Supabase → SQL Editor → Run**. Se puede volver a correr sin perder datos.

> ✅ **Las actualizaciones de la base se aplican solas.** El proyecto de Supabase (*supabase-aureolin-ribbon*, organización *Villars*) está conectado a GitHub en **Project Settings → Integrations → GitHub** con *Deploy to production* en la rama `main`. Cada archivo nuevo en `supabase/migrations/` se aplica una sola vez, en orden, cuando llega a `main`. Para ver si se aplicó: en Supabase, **Database → Migrations** (o el estado de la integración en GitHub, en el commit).
>
> **Cómo se trabaja:** `supabase/schema.sql` es la foto completa de la base (sirve para instalar de cero a mano). Cada cambio en la base se agrega **además** como un archivo nuevo `supabase/migrations/AAAAMMDDHHMMSS_descripcion.sql`. Nunca se editan migraciones ya aplicadas.
>
> **Plan B (a mano):** copiar `supabase/schema.sql` → Supabase → SQL Editor → New query → pegar → Run. Se puede correr las veces que haga falta sin perder datos.

| Tabla | Para qué |
|---|---|
| `configuracion` | Una sola fila: precio base, seña, duración, días de anticipación, vencimiento, horas para cancelar, alias, titular, WhatsApp, aviso, texto de cancelación, comisión por turno de la empleada y si cuentan los ausentes. |
| `horarios` | Una fila por día (0 = domingo … 6 = sábado): abierto, apertura, cierre. |
| `tarifas` | Precios especiales: nombre, días, desde, hasta, precio, activa. |
| `turnos_fijos_horarios` | Días y horarios de cada turno fijo (uno o varios por semana). |
| `turnos_fijos` | Turnos semanales fijos: día, hora, nombre, celular, desde/hasta. |
| `reservas` | Reservas de clientes, turnos fijos generados y bloqueos. Estados: `pendiente`, `confirmada`, `cancelada`, `vencida`, `ausente` (no vino). |
| `admins` | Equipo que puede entrar al panel: email, nombre y **rol** (`socio` o `empleado`). |
| `rubros` | Rubros y subrubros de productos: nombre, `padre_id` (vacío = rubro; con padre = subrubro, un solo nivel), orden, activo. No se borran: se desactivan. Sin nombres repetidos entre hermanos. |
| `productos` | Productos del buffet/tienda: nombre, `rubro_id` (rubro o subrubro), artículo, marca, tamaño, unidad (unidades, ml, l, g, kg), código de barras (opcional, único), precio, **costo**, stock, stock mínimo, si controla stock, activo. |
| `cuentas` | La cuenta de un turno (una por reserva): abierta o cerrada, quién y cuándo, deuda y motivo si se cerró debiendo. |
| `cuenta_items` | Consumos anotados en una cuenta: producto, cantidad, precio y costo del momento, quién. `venta_id` vacío = sin cobrar. |
| `ventas` / `venta_items` | Cada venta (quién, efectivo/transferencia, total, nota, anulada) y sus productos con el precio del momento. |
| `movimientos_stock` | Cada entrada o salida de stock: venta, ingreso de mercadería, ajuste, anulación, stock inicial; quién y, en ingresos y stock inicial, el **costo unitario** (`costo_unit`, con eso se arma el historial de costos). |
| `cupones` / `cupon_codigos` / `cupon_usos` | Cupones de descuento (tipo, valor, para clientes, equipo o socios, `rubro_id` en el buffet, límites, fechas; al costo: `rubros`, `tope_unidades`, `tope_monto`), sus códigos y cada uso (persona, descuento, reserva o venta, quién lo aplicó, anulado). Las reservas y ventas guardan `cupon` y `descuento`; `ventas.consumo_socio` marca los consumos al costo. Un uso anulado queda en Cambios. |
| `senas_fijos` | Seña en garantía de cada turno fijo: cobro, devolución o uso (para pagar un turno al que no vino), con monto, método y quién. |
| `pagos` | Cada cobro (monto positivo) o **devolución** (monto negativo); método `sena_fijo` = pagado con la seña en garantía de un fijo: reserva, monto, método (efectivo/transferencia), quién cobró, cuándo, nota. Se anulan, no se borran. `reservas.cobrado` es la suma de los pagos. `cobro_grupo` une el pago y la venta de un mismo cobro de la cuenta del turno. |
| `ads` | Publicidades de la portada: nombre interno, código, desde, hasta, formato, frecuencia, activa, quién y cuándo. El interruptor general es `configuracion` → `ads_activos`. |
| `cambios` | Registro de cambios: quién, cuándo, qué tabla, qué campo, valor anterior y nuevo. Sólo lectura. |
| `gastos` | Gastos: fecha, concepto, categoría (clave de `categorias_gasto`), monto, medio (`caja` de alguien / `cuenta` del club / `bolsillo` de alguien / `otro` viejo), `pagado_por`, quién lo cargó. |
| `categorias_gasto` | Categorías de gastos y costos fijos, editables por los socios (clave fija, nombre, orden, activa). |
| `reintegros` | Lo que el club le devuelve a alguien por gastos de su bolsillo: monto, desde la cuenta o la caja de alguien (`caja_de`), quién lo cargó, anulado. |
| `costos_fijos` | Costos fijos mensuales por tramos (concepto, monto, vigente desde un mes). |
| `liquidaciones_comision` | Comisiones de la empleada cerradas, una fila por semana (`semana` = lunes, única): foto de cantidad, horas, comisión por turno, si contaban los ausentes, total y detalle de turnos; quién y cuándo cerró, pagó (con el `gasto_id` en Sueldos) o anuló. Al anular y volver a cerrar se reusa la fila (el historial queda en Cambios). |
| `liquidaciones` | Rendiciones de efectivo: quién, cuánto, a dónde (cuenta del club o un socio), estado (pendiente / confirmada) y quién confirmó. |
| `horarios_historial` | Foto de la grilla de horarios cada vez que cambia (para la ocupación de meses pasados). |
| `v_turnos` (vista) | **Definición única de turno** para estadísticas: estado normalizado, alquilado, cliente, estado de pago, anticipación de la cancelación. |
| `v_caja` / `v_movimientos` (vistas) | Movimientos de efectivo por persona / todos los cobros por fecha. Funciones `est_*` calculan las estadísticas. |
| `eventos` | Registro automático (reserva creada / confirmada / cancelada / vencida; partido creado, jugador anotado / se bajó). Base para el bot de WhatsApp y la cerradura. |
| `jugadores` | Perfil de jugador de cada cuenta: nombre, celular, email y categoría declarada (1 = 1ra … 9 = 9na). |
| `partidos` | Cada partido: su reserva (tipo `partido`), código del link, quién lo armó, categorías aceptadas, nota y resultado (sets y pareja ganadora). `tipo` = `partido` o `cancha_abierta` (preparado). El estado sale de la reserva: pendiente = buscando jugadores, confirmada = completo. |
| `partido_jugadores` | Anotados de cada partido y su pareja (1 o 2). |
| `calificaciones` | Categoría que cada jugador le puso a cada compañero. **Secreta**: sin acceso directo; sólo se usa para calcular la categoría verificada. |

**Seguridad:** el público no puede leer las tablas (no ve nombres ni celulares de otros). Sólo usa funciones que devuelven lo necesario: `turnos_del_dia`, `info_publica`, `crear_reserva`, `ver_reserva`, `cancelar_reserva`, `ver_cupon`. Los socios logueados (tabla `admins`) ven y editan todo, siempre a través de funciones `admin_*` que primero verifican que seas socio.

**Liberación automática:** la función `vencer_pendientes` corre cada minuto con `pg_cron` (incluido en Supabase). Aunque no corriera, los turnos vencidos igual aparecen libres y se pueden reservar.

---

## 6. Puesta en marcha

*(El paso a paso completo, con capturas de qué tocar, se agrega en la etapa 4.)*

1. Crear cuenta en **GitHub** y subir este proyecto.
2. Crear cuenta y proyecto en **Supabase** (región São Paulo) → SQL Editor → pegar `supabase/schema.sql` → Run.
   - Cargar el primer socio (en SQL Editor, con tu email): `insert into public.admins (email, nombre) values ('tu-email@ejemplo.com', 'Tu nombre');`
   - Authentication → Sign In / Providers → Email: dejar **Confirm email activado** (viene así). Es lo que impide que alguien se haga pasar por un socio.
   - Authentication → URL Configuration → **Site URL** = `https://villars-padel.vercel.app` y en **Redirect URLs** agregar `https://villars-padel.vercel.app/**`. Si no se hace, los mails de confirmación llevan a "localhost" y no funcionan.
3. Crear cuenta en **Vercel** con GitHub → importar el proyecto → cargar las variables de entorno:
   - `NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_ANON_KEY` (Supabase → Project Settings → API).
   - `SUPABASE_SERVICE_ROLE_KEY` (para las notificaciones): Supabase → Project Settings → **API Keys** → clave **`service_role`** (o **secret**) → *Reveal* → copiar. En Vercel → proyecto → Settings → **Environment Variables** → Key `SUPABASE_SERVICE_ROLE_KEY`, Value la clave, entorno **Production** (y Preview si querés), marcar **Sensitive** → Save. Después: Deployments → último → ⋯ → **Redeploy**. **Es secreta**: no lleva `NEXT_PUBLIC_`, no se comparte por chat ni se sube a GitHub.
4. Deploy → queda en `https://<nombre>.vercel.app`.


### Ingreso con Google (opcional, recomendado)

Así los clientes y los socios entran con su cuenta de Google, sin contraseñas ni mails de confirmación. El email de Google tiene que estar en *Socios*.

**A. En Google (una sola vez, ~10 minutos)**
1. Entrá a **https://console.cloud.google.com** con tu cuenta de Google y aceptá los términos.
2. Arriba, en el selector de proyectos → **Proyecto nuevo** → nombre `villars-padel` → **Crear**. Asegurate de que quede seleccionado.
3. Menú ☰ → **APIs y servicios** → **Pantalla de consentimiento de OAuth** (o "Google Auth Platform") → **Comenzar**:
   - Nombre de la app: `Villars Padel Club` · Correo de asistencia: el tuyo → Siguiente.
   - Público: **Externo** → Siguiente · Contacto: tu email → Siguiente → aceptar → **Crear**.
4. Ir a **Clientes** (o "Credenciales") → **Crear cliente** (o "Crear credenciales → ID de cliente de OAuth"):
   - Tipo de aplicación: **Aplicación web** · Nombre: `Villars web`.
   - **Orígenes autorizados de JavaScript** → Agregar URI: `https://villars-padel.vercel.app`
   - **URI de redireccionamiento autorizados** → Agregar URI: `https://bvganamcngehrbxpptsb.supabase.co/auth/v1/callback`
     (es la Project URL de Supabase + `/auth/v1/callback`; también la muestra Supabase en el paso B).
   - **Crear**. Copiá el **ID de cliente** y el **Secreto del cliente** (este último no se comparte con nadie).
5. En **Público** (Audience) tocá **Publicar app** → Confirmar, así puede entrar cualquier socio y no sólo usuarios de prueba.

**B. En Supabase**
1. **Authentication → Sign In / Providers → Google** → activar **Enable Sign in with Google**.
2. Pegar **Client ID** y **Client Secret** → **Save**.

Listo: en `/admin` aparece **Entrar con Google** y funciona.

---

### Tests

Los cálculos principales (ocupación, ingresos por medio de pago, caja por persona, punto de equilibrio, cancelaciones y clientes) tienen tests con datos de ejemplo en `tests/estadisticas.test.mjs`; las reglas de partidos (anotarse, completar, bajarse, calificar, resultado, ranking y permisos), en `tests/partidos.test.mjs`; las notificaciones (quién puede activarlas, texto, una sola vez por evento, suscripciones vencidas y que la reserva se guarde aunque el aviso falle), en `tests/push.test.mjs`; los cupones (tipos, límites por persona y por día, vencimiento, códigos únicos, equipo, turnos, ventas y permisos), en `tests/cupones.test.mjs`; los turnos libres por día de la portada (`libres_por_dia`), en `tests/libres.test.mjs`; las transferencias por confirmar (quién las genera, confirmar, rechazar, ventas, señas de fijos y permisos), en `tests/transferencias.test.mjs`; la cuenta por turno (stock, cobro total y por partes, dos personas a la vez, rechazo, cierre, permisos y que Caja e Ingresos den igual que una venta directa), en `tests/cuentas.test.mjs`; corregir cobros (dueño y no dueño, transferencia pendiente y confirmada, efectivo a las 23:59 y 00:01, cambio de medio, efectivo ya rendido, socios, ventas, señas, el monto que cambió mientras el socio confirmaba y la migración), en `tests/corregir.test.mjs`; los rubros (migración desde las categorías fijas partiendo de la base como estaba antes, idempotencia, alta/orden/desactivar, nombre armado, código de barras, cupones por rubro, ventas por rubro, Cambios y permisos), en `tests/rubros.test.mjs`; la carga por código de barras (alta con stock y costo, código único, ingreso con costo, último costo, el precio que no cambia solo, historial de costos, Cambios, permisos y la migración sobre la base anterior), en `tests/carga.test.mjs`; el cupón al costo para socios (que un empleado no pueda usarlo, sin efectivo, cálculo al costo, productos sin costo o de otro rubro, topes, ganancia con margen 0, consumos de socios, anulación y Cambios), en `tests/al_costo.test.mjs`; caja y gastos (quién pagó, la caja, reintegros parciales y totales, anulaciones, permisos de empleados y socios, categorías editables, balance con `est_resultado`, Cambios y la migración), en `tests/caja.test.mjs`; las cuentas de los socios (lo cargado a su cuenta, pagos por transferencia o compensación, topes, anulaciones, permisos y Cambios), en `tests/cuentas_socios.test.mjs`; las comisiones de la empleada (qué turnos cuentan, ausentes con el campo en true y en false, límites de la semana domingo 23:30 / lunes 00:00, turnos sin terminar, foto que no cambia después de cerrar, pago en Sueldos, anulación, permisos y Cambios), en `tests/comisiones.test.mjs`. Crean una base temporal, cargan `supabase/schema.sql` (o las migraciones) y la borran al terminar. El buscador de productos y el nombre armado se prueban sin base en `tests/busqueda.test.mjs`, y la lógica del lector (código, pack, margen y precio sugerido, resumen, antirrebote de la cámara) en `tests/lector.test.mjs`, las cuentas del consumo al costo en `tests/al_costo_lib.test.mjs`, y los filtros del historial de gastos en `tests/gastos.test.mjs` (importa `lib/productos.ts` directo: hace falta **Node 22.18 o más nuevo**).

```bash
npm install
# con un Postgres local (usuario postgres / clave postgres), o indicando otro:
TEST_DATABASE_URL=postgres://usuario:clave@localhost:5432/postgres npm test
```

---

## 7. Registro de decisiones

| Fecha | Decisión |
|---|---|
| 26/12/2026 | **Turnos pasados corregibles**: desde la Agenda se puede cargar un turno alquilado en un horario que ya pasó y dar por jugada una reserva vencida o marcada *No vino*. Sin cambios en la base: `admin_reservar`, `admin_confirmar` y `admin_deshacer_ausente` ya lo permitían. |
| 30/12/2026 | **Ads**: publicidad emergente en la portada, administrable en Club → Ads. Migración `20261230120000_ads.sql`. El código pegado va en un iframe con `sandbox` sin `allow-same-origin`. `ad_vigente()` devuelve además la fecha de la base (`hoy`), para que "una vez por día" no dependa del reloj del celular. |
| 30/12/2026 | **Árbol también en Ventas → Productos y Rubros**, en lugar de la lista y de los chips de rubros (borrados). Sólo interfaz. Las piezas comunes están en `components/admin/ArbolProductos.tsx`; `armarArbol` suma las opciones `inactivos` y `vacias`, apagadas por defecto para que *Vender* y *+ Consumo* no cambien. |
| 30/12/2026 | **Árbol de productos** en *Vender* y *+ Consumo* (rubro → subrubro → productos) en lugar de los chips. Sólo interfaz. Se arma con `armarArbol` en `lib/productos.ts` (función pura, tests en `tests/busqueda.test.mjs`). Las ramas abiertas van en `sessionStorage`; lo que se cierra durante una búsqueda no se guarda. |
| 30/12/2026 | **Listas compactas** en Agenda, Vender, *+ Consumo* y portada: un renglón por turno (56 px) y por producto (48 px), con áreas tocables de 44 px. Sólo interfaz, sin cambios en la base. El renglón muestra un único estado (`estadoTurno`); una cancha cerrada con saldo dice *Cerrada con deuda* y no *Debe*. Los turnos se dibujan en una sola lista con clave fija para que la recarga no cierre el turno abierto ni sus hojas, y no se recarga con una hoja abierta. |
| 29/12/2026 | **Cuenta por turno**: consumos anotados sin cobrar, cobro total o por partes y cierre de la cancha. El stock baja al anotar; recién al cobrar se crea la venta, así Caja, Ingresos y Estadísticas no cambian sus cálculos. El saldo tiene una sola definición en la base (`cuenta_saldo`). Pago y venta de un mismo cobro comparten `cobro_grupo`: se confirman, rechazan y corrigen de medio juntos. Orden de bloqueo: pagos → ventas → reserva → cuenta → consumos → productos. `configuracion.cuentas_desde` guarda desde cuándo se piden cerrar las canchas. Se quitó el permiso para llamar `reserva_en` desde afuera (devuelve nombre y celular; sólo la usa el panel). Migración `20261229180000_cuentas_turno.sql`. |
| 29/12/2026 | **Corregir cobros**: el empleado corrige lo que cargó él (transferencia hasta que un socio la revisa; efectivo, sólo ese día en hora argentina y si no lo rindió) y los socios lo de cualquiera. La regla vive en una sola función de la base (`motivo_no_corregir`); las listas devuelven `puede_corregir` y el motivo, y la pantalla sólo los muestra. *Corregido: antes $ X* sale de la tabla `cambios`, sin columnas nuevas. Si un socio corrige efectivo ya rendido, la caja de esa persona puede quedar en negativo: es la diferencia a arreglar. Migración `20261229120000_corregir_cobros.sql`. |
| 18/12/2026 | **Comisiones de la empleada**: comisión fija (`comision_turno`) por turno efectivo = cliente, fijo o partido confirmado y terminado; ausentes opcionales (`comision_cuenta_ausentes`). Semana lunes–domingo en hora Argentina por el inicio del turno. Cerrar guarda una foto en `liquidaciones_comision` (no la tocan cambios posteriores); sólo con la semana terminada y sin turnos en juego. Pagar = gasto en la nueva categoría *Sueldos* (cuenta o caja del socio); anular revierte también ese gasto. La empleada lo ve en modo lectura. Migración `20261218120000_comisiones.sql`. |
| 17/12/2026 | **Cuentas de los socios**: lo cargado *a su cuenta* (ventas `cuenta_socio` de su cupón al costo, sin anular) menos los pagos de `pagos_cuenta_socio`. Se paga por transferencia o compensando con lo que el club le debe reintegrar (`saldo_reintegro` ahora descuenta las compensaciones, así una sola cuenta manda); nunca en efectivo. Sólo socios. Anular una venta ya pagada deja saldo a favor. Migración `20261217220000_cuentas_socios.sql` (y la referencia en Cambios, en la de caja y gastos, todavía sin aplicar). |
| 17/12/2026 | **Pantalla de entrada animada**: sólo CSS (transform y opacity) en `components/Entrada.tsx`, con el overlay en el HTML del layout y un script inline en el `<head>` que decide antes del primer pintado (sin destellos ni librerías). Una vez por sesión (`sessionStorage`), nunca en `/reserva/*` ni `/partidos/*`, no bloquea y se saltea tocando. `background_color`/`theme_color` del manifest en azul `#0060d0`; el `<meta theme-color>` pasa a azul durante la animación y vuelve a `#03102E`. Imágenes de inicio del iPhone sacadas del último cuadro de la animación. |
| 17/12/2026 | **Caja y gastos**: ¿quién pagó? (efectivo de una caja, cuenta del club o **de su bolsillo**, que queda *a reintegrar*); **reintegros** desde la cuenta o el efectivo de una caja, con historial; los empleados cargan con su caja o de su bolsillo y ven sólo lo suyo (entran desde *Gastos*), los socios ven todo y son los únicos que anulan; **categorías de gastos editables** (tabla `categorias_gasto`, la clave no cambia así los gastos y costos fijos viejos la conservan); historial con filtros, buscador, total filtrado y CSV; pestaña **Balance** armada con `est_resultado` (nueva `est_balance`, sin repetir cálculos). Migración `20261217200000_caja_gastos.sql`. |
| 17/12/2026 | **Cupón al costo para socios**: tipo `al_costo` y destinatario `socios` (en una migración nueva; la de cupones ya aplicada no se toca). Sólo lo aplica un socio para sí mismo (`exigir_socio` en la base). Precio = costo actual, nunca más que el de venta; productos sin costo o fuera de los rubros elegidos se rechazan nombrándolos. Topes opcionales de unidades y de $ pagados por socio y período. Se paga por transferencia o a la cuenta del socio (`ventas.metodo = 'cuenta_socio'`), nunca en efectivo. `costo_unit` = lo pagado para que la ganancia dé margen 0. Anular la venta anula el uso (queda en Cambios con un trigger de `cupon_usos` sólo para cambios). Vista *Consumos de socios* con CSV. Migración `20261217180000_cupon_al_costo.sql`. |
| 17/12/2026 | **Carga por código de barras** en Ventas → Productos → 📷 Escanear (socios): cámara con `BarcodeDetector` y, donde no existe (iPhone), `@zxing/browser` cargado sólo al abrir la cámara; siempre un campo que sirve con lectoras USB/Bluetooth. Código nuevo → alta con stock y costo; código existente → ingreso de mercadería con cantidad, costo unitario o pack. El costo del producto es siempre el último y cada ingreso guarda su `costo_unit` (historial de costos). Si sube el costo se ofrece actualizar el precio con el margen anterior, nunca automático. Carga continua con resumen. En Vender, 📷 suma al carrito y la lectora funciona en el buscador. El código ya era único en la base. Migración `20261217150000_carga_por_codigo.sql`. |
| 17/12/2026 | **Rubros y subrubros de productos** en lugar de las categorías fijas: tabla `rubros` (un solo nivel, orden, se desactivan, no se borran); `productos.categoria` → `productos.rubro_id` y `cupones.categoria` → `cupones.rubro_id` (cada categoría vieja pasa al rubro del mismo nombre; la migración no deja registros en Cambios). Productos con artículo, marca, tamaño, unidad y código de barras (único, para el lector del próximo paso); el nombre se arma solo y se puede editar. Un cupón de un rubro vale para sus subrubros. Buscador en tiempo real (sin acentos ni mayúsculas, todas las palabras) con chips de rubro/subrubro en Vender y Productos; Enter suma si queda uno; un código de barras exacto gana sobre los filtros. Ingresos agrupa las ventas por rubro y subrubro (con CSV). Migración `20261217120000_rubros_productos.sql`. |
| 16/12/2026 | **Transferencias por confirmar**: lo que un empleado cobra por transferencia queda pendiente hasta que un socio confirma que llegó a la cuenta; si no llegó, se anula. Transparente para el empleado. Migración `20261216150000_transferencias_por_confirmar.sql` (lo anterior queda como ya verificado). |
| 16/12/2026 | **Turnos libres por día en la portada** con una sola llamada (`libres_por_dia`, migración `20261216120000_libres_por_dia.sql`), en vez de pedir cada día por separado. |
| 15/12/2026 | **Cupones de descuento** para clientes y equipo: porcentaje (con tope), monto fijo, turno gratis o artículo gratis; un código para todos o códigos únicos; límites de usos en total y por persona por día/semana/mes/total; fechas de validez. Se usan en la web al reservar, en la agenda y en Ventas. Persona = celular (clientes) o usuario del panel (equipo). Turno gratis por cupón en la web = confirmado sin seña. Un uso se libera si la reserva se cancela/vence o la venta se anula. El precio guardado ya es con descuento (`reservas.descuento`, `ventas.descuento`, `venta_items.descuento`). Migración `20261215120000_cupones.sql`. |
| 13/12/2026 | **Notificaciones de todas las novedades** para socios y empleados: además de altas y cancelaciones, partidos nuevos, cambios de fecha/hora (con el horario anterior), seña recibida/partido completo y reservas vencidas sin pagar. Cada novedad es un aviso aparte en el teléfono. Migración `20261213120000_push_novedades.sql`. |
| 11/12/2026 | **App instalable (PWA) y notificaciones Web Push** para socios y empleados: aviso al crear una reserva de cliente y al cancelar cualquier reserva (cliente, fijo o partido), con nombre, día y horario; al tocarlo abre el día con la reserva resaltada. Un dispositivo por persona o varios. La base avisa a la web con `pg_net` después de guardar (un error nunca frena la reserva); cada evento se avisa una vez y sólo si tiene menos de 15 minutos; suscripciones vencidas (404/410) se borran. Claves VAPID generadas y guardadas por la web (tabla privada), así la única variable nueva en Vercel es `SUPABASE_SERVICE_ROLE_KEY`. En iPhone requiere instalarla en la pantalla de inicio (iOS 16.4+). Migración `20261211120000_notificaciones_push.sql`. |
| 04/12/2026 | **Mensaje del grupo Falta 1** con formato propio (día, hora, duración, nivel, mixto/masculino/femenino, anotados y lugares libres, dirección con mapa y link). Quien arma el partido elige indistinto (por defecto), mixto, masculino o femenino. Sin parejas a la vista: se arman en la cancha. Se abre una ventana para compartir apenas se crea el partido o alguien se suma. Dirección y link del mapa en `lib/club.ts`. |
| 05/12/2026 | **Hombre o mujer en el perfil** (se pide al crear la cuenta; a los que ya tenían cuenta se les pide la primera vez que entran a un partido que no es indistinto). **Mixto = 2 hombres y 2 mujeres**, nunca 3 y 1; masculino = sólo hombres; femenino = sólo mujeres. Lo controla la base (`controlar_genero`), también cuando el club anota a alguien. En los lugares libres de un mixto se ve si falta hombre o mujer (en la página y en el mensaje del grupo). El club puede cargar o corregir el dato en Partidos → Jugadores. |
| 04/12/2026 | **Partidos "Falta 1"**: cuenta obligatoria con categoría 9na–1ra; el partido reserva el turno mientras se completa (se libera solo 2 h antes si no llegan a 4); se confirma con 4; bajarse libre si falta gente y hasta 4 h antes si está completo; sin seña (se paga en el club); calificación secreta de nivel entre compañeros (categoría verificada = mediana con mínimo 3); resultado por los jugadores o el club; ranking 3/1 puntos. Socios y empleados administran y cancelan. Compartir por WhatsApp con mensaje armado. Base para la futura cancha abierta. |
| 27/11/2026 | Stack: Next.js + Supabase + Vercel, todo gratis. Se descartó Google Sheets porque no puede garantizar que no haya dos reservas en el mismo turno. |
| 27/11/2026 | Horario 9:00 a 00:00, turnos de 1 h 30 (10 por día), todos los días. |
| 27/11/2026 | Precio $30.000, seña $10.000 por transferencia (alias `villars.padel`, titular Esteban Canosa). Se pueden crear tarifas por día y horario. |
| 27/11/2026 | Se reserva con hasta 6 días de anticipación. Pago en 30 minutos o se libera. Cancelación hasta 24 h antes. |
| 27/11/2026 | Una sola reserva pendiente por celular. |
| 27/11/2026 | Los socios del panel se administran desde el mismo panel. Dirección inicial: `.vercel.app`. |
| 27/11/2026 | Panel: los socios crean su propia contraseña ("Es mi primera vez") y confirman su email; sólo entran si están en la tabla `admins`. No hace falta ninguna clave secreta en Vercel. |
| 04/12/2026 | **Rendir el efectivo**: cada uno rinde lo cobrado en efectivo a la cuenta del club o a un socio; un socio confirma. Lo dado a un socio pasa a su caja. Migración `20261204190000_rendir_efectivo.sql`. |
| 04/12/2026 | **Transferencias a una sola cuenta**: no se reparten por quién registró el cobro; por persona sólo se discrimina el efectivo (Estadísticas, Ingresos y buffet). Migración `20261204170000_transferencias_cuenta_unica.sql`. |
| 04/12/2026 | **Turnos fijos con varios días u horarios** (ej. martes y jueves 19:30) y **una sola seña**. Migración `20261204150000_fijos_varios_horarios.sql`; los fijos existentes pasan con su día y hora. |
| 04/12/2026 | **Seña en garantía de turnos fijos**: se paga una vez y no se descuenta; cada semana se cobra el turno completo. Si no vino, se puede cobrar el turno con la seña. Devolver seña sólo socios; registrar seña cualquiera del equipo. Migración `20261204130000_sena_turnos_fijos.sql`. |
| 03/12/2026 | **Precio de costo** en productos (sólo socios), costo guardado en cada venta, ganancia del buffet y valor del stock. |
| 03/12/2026 | **Planilla de Google** con Apps Script (sólo lectura vía las funciones de estadísticas): Resumen, Mensual, Stock y Caja; actualización diaria. Entra con una cuenta propia agregada como socio. |
| 03/12/2026 | **Actualización automática de la base**: integración GitHub de Supabase con *Deploy to production* (rama `main`) sobre `supabase/migrations/`. La primera migración es el esquema completo (idempotente). Se descarta el GitHub Action con contraseña. |
| 03/12/2026 | **Cambiar fecha/hora de una reserva** (sólo socios): mueve la misma reserva a otro turno libre, con sus cobros; guarda el horario original (`inicio_original`) para que los turnos fijos no se regeneren; evento `reserva_reprogramada` para integraciones. |
| 02/12/2026 | **Estadísticas y reportes** para socios. Decisiones: "no se presentó" se cuenta aparte (ingreso = seña retenida); cancelación por **lluvia** devuelve la seña y hay "Suspender por lluvia"; **torneo** y **cancha abierta** son bloqueos que cuentan como uso; sin distinción diurno/nocturno; buffet aparte; efectivo en la **caja** de quien cobra y transferencias a la **cuenta**; **liquidaciones** de caja para socios y empleados; **celular obligatorio** en fijos y reservas a mano; costos fijos por tramos; montos con formato `$ 20.000`. |
| 02/12/2026 | **No vino (ausente)**: se retiene la seña y no se reclama el resto. **Cancelar con devolución o retención** de lo cobrado; devoluciones registradas como pagos negativos (sólo socios). Ingresos muestra ausentes, señas retenidas y devoluciones. |
| 02/12/2026 | Perfiles de acceso: **socio** (todo) y **empleado** (agenda y ventas, sin stock, precios, anulaciones, números ni equipo). Pestaña *Socios* pasa a llamarse *Equipo*. |
| 29/11/2026 | Sector de **Ventas** para socios: productos con stock, ventas en efectivo/transferencia, anulación, ingresos de mercadería y ajustes; resumen en Ingresos. |
| 29/11/2026 | Cobros con monto libre, método (efectivo/transferencia) y socio que cobró; anulación de cobros; cambio de precio por reserva; reservas gratis desde el panel; registro de cambios automático (pestaña *Cambios*). Los cobros anteriores se migraron con método "otro". |
| 28/11/2026 | Cuentas opcionales para clientes (Google o email): saludo arriba, historial en *Mis reservas*, datos que se autocompletan. Se sigue pudiendo reservar sin cuenta. |
| 27/11/2026 | Se agrega ingreso al panel con Google (opcional). Web publicada en `https://villars-padel.vercel.app`. |
| 27/11/2026 | El link de la reserva se le muestra al cliente en pantalla y viaja dentro del mensaje de WhatsApp con el comprobante (no hay emails). |

---

## 8. A futuro (preparado, sin implementar)

- **Bot de WhatsApp** y **cerradura/apertura remota**: cada cambio de una reserva queda en la tabla `eventos`. Un servicio externo puede leer los eventos con `procesado_at` vacío, o recibirlos al instante con *Supabase → Database → Webhooks* sobre la tabla `eventos`. Detalle en la etapa 4.
