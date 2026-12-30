-- =====================================================================
--  VILLARS PADEL CLUB · Base de datos (Supabase / Postgres)
--  Pegá TODO este archivo en Supabase > SQL Editor > New query > Run.
--  Se puede volver a correr sin romper nada (no borra datos).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. TABLAS
-- ---------------------------------------------------------------------

-- Configuración general (una sola fila). Se edita desde el panel.
create table if not exists public.configuracion (
  id                  int primary key default 1 check (id = 1),
  duracion_min        int  not null default 90  check (duracion_min between 30 and 240),
  dias_anticipacion   int  not null default 6   check (dias_anticipacion between 0 and 60),
  minutos_vencimiento int  not null default 30  check (minutos_vencimiento between 5 and 1440),
  horas_cancelacion   int  not null default 24  check (horas_cancelacion between 0 and 168),
  precio_base         int  not null default 30000 check (precio_base >= 0),
  sena                int  not null default 10000 check (sena >= 0),
  alias               text not null default 'villars.padel',
  titular             text not null default 'Esteban Canosa',
  whatsapp            text not null default '5491176585684',
  instagram           text not null default 'villarspadelclub',
  aviso               text not null default '',   -- cartel opcional arriba de los turnos ("Hoy llueve, cerramos")
  texto_cancelacion   text not null default 'Si cancelás con más de 24 h de anticipación te devolvemos la seña. Escribinos por WhatsApp.',
  actualizado_at      timestamptz not null default now()
);
insert into public.configuracion (id) values (1) on conflict (id) do nothing;
-- Partidos ("Falta 1"): horas antes del partido hasta las que se puede bajar un jugador si ya son 4;
-- horas antes en que se libera el turno si no se completó; link de invitación al grupo de WhatsApp.
alter table public.configuracion add column if not exists partido_horas_baja int not null default 4 check (partido_horas_baja between 0 and 72);
alter table public.configuracion add column if not exists partido_horas_limite int not null default 2 check (partido_horas_limite between 0 and 72);
alter table public.configuracion add column if not exists grupo_whatsapp text not null default '';
-- Comisión de la empleada: $ por turno efectivo y si cuentan los turnos 'ausente' (ver sección 22).
alter table public.configuracion add column if not exists comision_turno int not null default 0;
alter table public.configuracion drop constraint if exists configuracion_comision_turno_check;
alter table public.configuracion add constraint configuracion_comision_turno_check check (comision_turno >= 0);
alter table public.configuracion add column if not exists comision_cuenta_ausentes boolean not null default false;
-- Cuenta por turno: los turnos que terminaron antes de esta fecha (cuando se instaló) no aparecen como "sin cerrar".
alter table public.configuracion add column if not exists cuentas_desde timestamptz not null default now();
-- Publicidad emergente de la portada (sección 24): interruptor general, apagado por defecto.
alter table public.configuracion add column if not exists ads_activos boolean not null default false;

-- Horario de cada día de la semana (0 = domingo ... 6 = sábado).
-- Si "cierre" es menor o igual que "apertura" se toma como del día siguiente (ej. 00:00 = medianoche).
create table if not exists public.horarios (
  dia      smallint primary key check (dia between 0 and 6),
  abierto  boolean not null default true,
  apertura time    not null default '09:00',
  cierre   time    not null default '00:00'
);
insert into public.horarios (dia) select g from generate_series(0, 6) g on conflict (dia) do nothing;

-- Tarifas especiales por día y franja. Si ninguna aplica, se usa configuracion.precio_base.
-- Si se superponen, gana la creada más recientemente.
create table if not exists public.tarifas (
  id        bigint generated always as identity primary key,
  nombre    text     not null,                       -- ej. "Nocturno", "Fin de semana"
  dias      smallint[] not null default '{0,1,2,3,4,5,6}',
  desde     time     not null,                       -- hora de inicio del turno, incluida
  hasta     time     not null,                       -- excluida; 00:00 = hasta el final del día
  precio    int      not null check (precio >= 0),
  activa    boolean  not null default true,
  creada_at timestamptz not null default now()
);

-- Turnos fijos semanales (ej. "todos los martes 20:30, Juan").
create table if not exists public.turnos_fijos (
  id        uuid primary key default gen_random_uuid(),
  dia       smallint not null check (dia between 0 and 6),
  hora      time     not null,
  nombre    text     not null,
  celular   text     not null default '',
  desde     date     not null default current_date,
  hasta     date,
  precio    int      check (precio >= 0),            -- vacío = tarifa normal
  activo    boolean  not null default true,
  creado_at timestamptz not null default now()
);
-- Seña en garantía del turno fijo (se paga una vez; cada semana se paga el turno completo).
alter table public.turnos_fijos add column if not exists sena int not null default 10000 check (sena >= 0);

-- Días y horarios de cada turno fijo (uno o varios por semana, ej. martes y jueves 19:30).
-- La seña es del turno fijo, no de cada día. turnos_fijos.dia/hora guardan el primero (compatibilidad).
create table if not exists public.turnos_fijos_horarios (
  id            uuid primary key default gen_random_uuid(),
  turno_fijo_id uuid not null references public.turnos_fijos(id) on delete cascade,
  dia           smallint not null check (dia between 0 and 6),
  hora          time not null,
  unique (turno_fijo_id, dia, hora)
);
-- Los fijos que ya existían pasan con su único día y horario.
insert into public.turnos_fijos_horarios (turno_fijo_id, dia, hora)
select f.id, f.dia, f.hora from public.turnos_fijos f
 where not exists (select 1 from public.turnos_fijos_horarios h where h.turno_fijo_id = f.id);

-- Reservas, turnos fijos generados y bloqueos: todo vive acá,
-- así la regla "no se pisan dos turnos" vale para todo.
create table if not exists public.reservas (
  id             uuid primary key default gen_random_uuid(),
  codigo         uuid not null unique default gen_random_uuid(),   -- va en el link del cliente
  tipo           text not null default 'cliente' check (tipo in ('cliente', 'fijo', 'bloqueo', 'partido')),
  estado         text not null default 'pendiente',   -- pendiente | confirmada | cancelada | vencida | ausente (no vino)
  inicio         timestamptz not null,
  fin            timestamptz not null,
  nombre         text not null,
  celular        text not null default '',
  precio         int  not null default 0,
  sena           int  not null default 0,
  cobrado        int  not null default 0,            -- lo que efectivamente entró
  vence_at       timestamptz,                         -- sólo para pendientes
  turno_fijo_id  uuid references public.turnos_fijos(id) on delete set null,
  nota           text not null default '',
  creada_at      timestamptz not null default now(),
  confirmada_at  timestamptz,
  confirmada_por text,
  cancelada_at   timestamptz,
  cancelada_por  text,
  check (fin > inicio)
);

alter table public.reservas drop constraint if exists reservas_estado_check;
alter table public.reservas add constraint reservas_estado_check
  check (estado in ('pendiente', 'confirmada', 'cancelada', 'vencida', 'ausente'));

-- Motivo: de una cancelación (lluvia, cliente, club, otro) o de un bloqueo (lluvia, torneo, cancha_abierta, socios, otro).
alter table public.reservas add column if not exists motivo text;
alter table public.reservas drop constraint if exists reservas_motivo_check;
alter table public.reservas add constraint reservas_motivo_check
  check (motivo is null or motivo in ('lluvia', 'cliente', 'club', 'otro', 'torneo', 'cancha_abierta', 'socios'));

-- Cuenta del cliente (si reservó logueado). Vacío = reservó sin cuenta.
alter table public.reservas add column if not exists user_id uuid;
-- Si la reserva se cambió de fecha/hora: el horario en que estaba originalmente (para turnos fijos).
alter table public.reservas add column if not exists inicio_original timestamptz;
create index if not exists reservas_user_idx on public.reservas (user_id);
-- Cupón de descuento aplicado: código y cuánto se descontó (precio ya es el precio con descuento).
alter table public.reservas add column if not exists descuento int not null default 0 check (descuento >= 0);
alter table public.reservas add column if not exists cupon text;

-- *** LA REGLA CLAVE ***: dos reservas activas nunca se pueden superponer.
-- La valida la base de datos, aunque dos personas reserven en el mismo segundo.
do $$ begin
  alter table public.reservas add constraint reservas_sin_superposicion
    exclude using gist (tstzrange(inicio, fin, '[)') with &&)
    where (estado in ('pendiente', 'confirmada'));
exception when duplicate_object or duplicate_table then null; end $$;

-- Anti-chistosos: un mismo celular sólo puede tener UNA reserva pendiente de pago.
create unique index if not exists reservas_una_pendiente_por_celular
  on public.reservas (celular) where (estado = 'pendiente' and tipo = 'cliente');

-- Un turno fijo genera como máximo una reserva por fecha (aunque se cancele).
create unique index if not exists reservas_fijo_unico
  on public.reservas (turno_fijo_id, inicio) where (turno_fijo_id is not null);

create index if not exists reservas_inicio_idx on public.reservas (inicio);

-- Equipo que puede entrar al panel. rol: 'socio' (todo) o 'empleado' (operación del día a día).
create table if not exists public.admins (
  email     text primary key check (email = lower(email)),
  nombre    text not null default '',
  creado_at timestamptz not null default now()
);
alter table public.admins add column if not exists rol text not null default 'socio';
do $$ begin
  alter table public.admins add constraint admins_rol_valido check (rol in ('socio', 'empleado'));
exception when duplicate_object then null; end $$;

-- Registro de eventos. Preparado para el futuro bot de WhatsApp y la cerradura:
-- un servicio externo puede leer los eventos sin procesar (procesado_at vacío)
-- o recibirlos al instante con un "Database Webhook" de Supabase.
create table if not exists public.eventos (
  id           bigint generated always as identity primary key,
  tipo         text not null,   -- reserva_creada | reserva_confirmada | reserva_cancelada | reserva_vencida | partido_creado | partido_anotado | partido_baja
  reserva_id   uuid,
  datos        jsonb not null default '{}',
  creado_at    timestamptz not null default now(),
  procesado_at timestamptz
);


-- Cobros: cada pago de una reserva queda registrado con monto, método y quién lo cobró.
-- reservas.cobrado es siempre la suma de los pagos no anulados.
create table if not exists public.pagos (
  id          uuid primary key default gen_random_uuid(),
  reserva_id  uuid not null references public.reservas(id) on delete cascade,
  monto       int  not null,               -- positivo = cobro · negativo = devolución
  metodo      text not null default 'transferencia' check (metodo in ('efectivo', 'transferencia', 'otro')),
  cobrado_por text not null default '',
  nota        text not null default '',
  creado_at   timestamptz not null default now(),
  anulado_at  timestamptz,
  anulado_por text
);
create index if not exists pagos_reserva_idx on public.pagos (reserva_id);
alter table public.pagos drop constraint if exists pagos_monto_check;
alter table public.pagos add constraint pagos_monto_check check (monto <> 0);
-- sena_fijo = turno pagado con la seña en garantía de un turno fijo (cuando no vino)
alter table public.pagos drop constraint if exists pagos_metodo_check;
alter table public.pagos add constraint pagos_metodo_check check (metodo in ('efectivo', 'transferencia', 'otro', 'sena_fijo'));
-- Transferencias que carga un empleado: un socio confirma que llegaron a la cuenta (ver sección 21).
--   no_aplica: efectivo, o lo cargó un socio · pendiente: falta que un socio confirme
--   confirmada: un socio vio que llegó · rechazada: no llegó (el registro queda anulado)
alter table public.pagos add column if not exists verificacion text not null default 'no_aplica'
  check (verificacion in ('no_aplica', 'pendiente', 'confirmada', 'rechazada'));
alter table public.pagos add column if not exists verificada_por text;
alter table public.pagos add column if not exists verificada_at timestamptz;

-- Movimientos de la seña en garantía de cada turno fijo.
--   cobro: la deja · devolucion: se le devuelve · uso: se usa para pagar un turno al que no vino.
create table if not exists public.senas_fijos (
  id            uuid primary key default gen_random_uuid(),
  turno_fijo_id uuid not null references public.turnos_fijos(id) on delete cascade,
  tipo          text not null check (tipo in ('cobro', 'devolucion', 'uso')),
  monto         int  not null check (monto > 0),
  metodo        text not null default 'transferencia' check (metodo in ('efectivo', 'transferencia', 'otro')),
  reserva_id    uuid references public.reservas(id) on delete set null,  -- en "uso": el turno que pagó
  quien         text not null default '',
  nota          text not null default '',
  creado_at     timestamptz not null default now(),
  anulado_at    timestamptz,
  anulado_por   text
);
create index if not exists senas_fijos_fijo_idx on public.senas_fijos (turno_fijo_id);
alter table public.senas_fijos add column if not exists verificacion text not null default 'no_aplica'
  check (verificacion in ('no_aplica', 'pendiente', 'confirmada', 'rechazada'));
alter table public.senas_fijos add column if not exists verificada_por text;
alter table public.senas_fijos add column if not exists verificada_at timestamptz;

-- Cuánto tiene hoy en garantía un turno fijo.
create or replace function public.sena_fijo_saldo(p_fijo uuid) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(case when tipo = 'cobro' then monto else -monto end), 0)::int
    from public.senas_fijos where turno_fijo_id = p_fijo and anulado_at is null
$$;

-- Cuenta por turno (sección 23): una por reserva. Se crea sola con el primer consumo, el primer cobro o al cerrar.
create table if not exists public.cuentas (
  id          uuid primary key default gen_random_uuid(),
  reserva_id  uuid not null unique references public.reservas(id) on delete cascade,
  estado      text not null default 'abierta' check (estado in ('abierta', 'cerrada')),
  abierta_por text not null default '',
  abierta_at  timestamptz not null default now(),
  cerrada_por text,
  cerrada_at  timestamptz,
  deuda       int  not null default 0 check (deuda >= 0),  -- lo que quedó debiendo si un socio la cerró con deuda
  nota        text not null default ''                     -- al cerrar con deuda: el motivo
);
-- Pago y venta de un mismo cobro de la cuenta.
alter table public.pagos add column if not exists cobro_grupo uuid;
create index if not exists pagos_cobro_grupo_idx on public.pagos (cobro_grupo) where cobro_grupo is not null;

-- Registro de cambios: lo completa la base sola (no se puede editar ni borrar desde el panel).
create table if not exists public.cambios (
  id         bigint generated always as identity primary key,
  creado_at  timestamptz not null default now(),
  quien      text not null,          -- email del socio/cliente, "cliente (web)" o "sistema"
  tabla      text not null,          -- reservas, pagos, configuracion, horarios, tarifas, turnos_fijos, admins
  operacion  text not null,          -- alta | cambio | baja
  registro   text not null default '',
  referencia text not null default '', -- ej. "Ana · 29/11 19:30"
  detalle    jsonb not null default '{}' -- campo: {antes, despues}
);
create index if not exists cambios_fecha_idx on public.cambios (creado_at desc);


-- ---------------------------------------------------------------------
-- 2. FUNCIONES AUXILIARES
-- ---------------------------------------------------------------------

-- Fecha de hoy en Argentina.
create or replace function public.hoy_ar() returns date
language sql stable as $$ select (now() at time zone 'America/Argentina/Buenos_Aires')::date $$;

-- Fecha + hora local argentina -> instante exacto.
create or replace function public.instante_ar(p_fecha date, p_hora time) returns timestamptz
language sql immutable as $$ select (p_fecha + p_hora) at time zone 'America/Argentina/Buenos_Aires' $$;

-- ¿El usuario logueado es parte del equipo (socio o empleado)?
create or replace function public.es_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where email = lower(coalesce(auth.jwt() ->> 'email', '')))
$$;

-- ¿Es socio? (acceso total: stock, precios, equipo, números)
create or replace function public.es_socio() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where email = lower(coalesce(auth.jwt() ->> 'email', '')) and rol = 'socio')
$$;

-- Rol del usuario logueado: 'socio', 'empleado' o null.
create or replace function public.mi_rol() returns text
language sql stable security definer set search_path = public as $$
  select rol from public.admins where email = lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

-- ¿Puede quien está logueado corregir este cobro? Devuelve null si puede, o el motivo si no.
-- *** REGLA ÚNICA para corregir cobros *** (la usan admin_corregir_cobro y las listas; la pantalla no la recalcula).
--   p_clase: cobro | devolucion | uso (de la seña de un fijo). Se evalúa sobre los datos guardados, antes del cambio.
create or replace function public.motivo_no_corregir(p_clase text, p_quien text, p_metodo text, p_verificacion text,
                                                     p_creado_at timestamptz, p_anulado boolean) returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if not es_admin() then return 'No tenés permiso para hacer esto.'; end if;
  if p_anulado then return 'Está anulado: no se puede corregir.'; end if;
  if p_clase = 'devolucion' then return 'Las devoluciones no se corrigen.'; end if;
  if p_clase <> 'cobro' or p_metodo = 'sena_fijo' then return 'Se pagó con la seña del turno fijo: no se corrige.'; end if;
  if p_metodo = 'cuenta_socio' then return 'Está cargado a la cuenta de un socio: no se corrige.'; end if;
  if p_verificacion = 'confirmada' then return 'Un socio ya confirmó esta transferencia.'; end if;
  if p_verificacion = 'rechazada' then return 'Un socio ya marcó que esta transferencia no llegó.'; end if;
  if es_socio() then return null; end if;
  -- De acá para abajo, empleados.
  if p_quien <> lower(auth.jwt() ->> 'email') then return 'Lo cargó otra persona: sólo lo corrige quien lo cargó o un socio.'; end if;
  if p_metodo = 'transferencia' and p_verificacion = 'pendiente' then return null; end if;
  if p_metodo = 'efectivo' then
    if (p_creado_at at time zone 'America/Argentina/Buenos_Aires')::date = hoy_ar() then return null; end if;
    return 'El efectivo se corrige sólo el día en que se cargó. Pedile a un socio que lo corrija.';
  end if;
  return 'Este cobro ya está cerrado. Pedile a un socio que lo corrija.';
end $$;

-- Lo que las listas de cobros y ventas agregan a cada uno:
--   puede_corregir, motivo_no_corregir y estado_cobro. El estado es sólo para el empleado, en lo que cargó él:
--   esperando (que un socio confirme) | confirmada | hasta_medianoche (efectivo de hoy) | cerrado.
create or replace function public.estado_correccion(p_clase text, p_quien text, p_metodo text, p_verificacion text,
                                                    p_creado_at timestamptz, p_anulado boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_motivo text := motivo_no_corregir(p_clase, p_quien, p_metodo, p_verificacion, p_creado_at, p_anulado);
  v_estado text;
begin
  if es_admin() and not es_socio() and p_quien = lower(auth.jwt() ->> 'email')
     and p_clase = 'cobro' and p_metodo not in ('sena_fijo', 'cuenta_socio') and not p_anulado then
    v_estado := case when p_verificacion = 'pendiente' then 'esperando'
                     when p_verificacion = 'confirmada' then 'confirmada'
                     when v_motivo is null then 'hasta_medianoche'
                     else 'cerrado' end;
  end if;
  return jsonb_build_object('puede_corregir', v_motivo is null, 'motivo_no_corregir', v_motivo, 'estado_cobro', v_estado);
end $$;
revoke execute on function public.motivo_no_corregir(text, text, text, text, timestamptz, boolean),
  public.estado_correccion(text, text, text, text, timestamptz, boolean) from public, anon, authenticated;

-- Precio de un turno según día y hora de inicio.
create or replace function public.precio_turno(p_fecha date, p_hora time) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select t.precio from public.tarifas t
      where t.activa
        and extract(dow from p_fecha)::smallint = any (t.dias)
        and p_hora >= t.desde
        and (p_hora < t.hasta or t.hasta = '00:00')
      order by t.id desc limit 1),
    (select precio_base from public.configuracion where id = 1))
$$;

-- Libera las reservas pendientes vencidas. La corre un reloj cada minuto
-- y también cada vez que alguien reserva, así nunca queda un turno trabado.
create or replace function public.vencer_pendientes() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.reservas set estado = 'vencida'
   where estado = 'pendiente' and vence_at is not null and vence_at <= now();
  get diagnostics n = row_count;
  return n;
end $$;

-- Grilla de turnos de un día con su estado (sin datos personales).
-- estado: libre | pendiente | ocupado | bloqueado | pasado
create or replace function public.turnos_del_dia(p_fecha date)
returns table (inicio timestamptz, fin timestamptz, hora text, hora_fin text, estado text, precio int)
language sql stable security definer set search_path = public as $$
  with cfg as (select * from public.configuracion where id = 1),
  h as (
    select instante_ar(p_fecha, ho.apertura) as abre,
           case when ho.cierre <= ho.apertura then instante_ar(p_fecha + 1, ho.cierre)
                else instante_ar(p_fecha, ho.cierre) end as cierra
      from public.horarios ho
     where ho.dia = extract(dow from p_fecha) and ho.abierto
  ),
  grilla as (
    select g as inicio, g + make_interval(mins => cfg.duracion_min) as fin
      from h, cfg,
           generate_series(h.abre, h.cierra - make_interval(mins => cfg.duracion_min),
                           make_interval(mins => cfg.duracion_min)) g
  )
  select gr.inicio, gr.fin,
         to_char(gr.inicio at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI'),
         to_char(gr.fin    at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI'),
         case
           when r.tipo = 'bloqueo' then 'bloqueado'
           when r.estado = 'confirmada' then 'ocupado'
           when r.estado = 'pendiente' then 'pendiente'
           when gr.inicio <= now() then 'pasado'
           else 'libre'
         end,
         precio_turno(p_fecha, (gr.inicio at time zone 'America/Argentina/Buenos_Aires')::time)
    from grilla gr
    left join lateral (
      select x.tipo, x.estado from public.reservas x
       where tstzrange(x.inicio, x.fin, '[)') && tstzrange(gr.inicio, gr.fin, '[)')
         and (x.estado = 'confirmada'
              or (x.estado = 'pendiente' and (x.vence_at is null or x.vence_at > now())))
       order by (x.tipo = 'bloqueo') desc, (x.estado = 'confirmada') desc
       limit 1
    ) r on true
   order by gr.inicio
$$;

-- Datos públicos para la página (precio, seña, días que se pueden reservar, etc.)
create or replace function public.info_publica() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'hoy', hoy_ar(),
    'dias_anticipacion', c.dias_anticipacion,
    'duracion_min', c.duracion_min,
    'minutos_vencimiento', c.minutos_vencimiento,
    'horas_cancelacion', c.horas_cancelacion,
    'precio_base', c.precio_base,
    'sena', c.sena,
    'alias', c.alias,
    'titular', c.titular,
    'whatsapp', c.whatsapp,
    'instagram', c.instagram,
    'aviso', c.aviso,
    'partido_horas_baja', c.partido_horas_baja,
    'partido_horas_limite', c.partido_horas_limite,
    'grupo_whatsapp', c.grupo_whatsapp)
  from public.configuracion c where c.id = 1
$$;


-- ---------------------------------------------------------------------
-- 3. EVENTOS AUTOMÁTICOS (preparado para bot de WhatsApp / cerradura)
-- ---------------------------------------------------------------------
create or replace function public.registrar_evento() returns trigger
language plpgsql security definer set search_path = public as $$
declare t text;
begin
  if tg_op = 'INSERT' then
    t := case new.tipo when 'cliente' then 'reserva_creada' when 'partido' then 'partido_creado' else null end;
  elsif new.estado is distinct from old.estado then
    t := 'reserva_' || new.estado;   -- reserva_confirmada / reserva_cancelada / reserva_vencida / reserva_ausente
  elsif new.inicio is distinct from old.inicio then
    t := 'reserva_reprogramada';
  end if;
  if t is not null then
    insert into public.eventos (tipo, reserva_id, datos)
    values (t, new.id, json_build_object(
      'tipo', new.tipo, 'nombre', new.nombre, 'celular', new.celular,
      'inicio', new.inicio, 'fin', new.fin, 'codigo', new.codigo,
      'inicio_anterior', case when tg_op = 'UPDATE' and new.inicio is distinct from old.inicio then old.inicio end)::jsonb);
  end if;
  return new;
end $$;

drop trigger if exists reservas_eventos on public.reservas;
create trigger reservas_eventos after insert or update of estado, inicio on public.reservas
  for each row execute function public.registrar_evento();


-- ---------------------------------------------------------------------
-- 4. SEGURIDAD (Row Level Security)
--    El público NO lee tablas directamente: sólo usa las funciones de arriba.
--    Los socios (tabla admins) pueden ver y editar todo.
-- ---------------------------------------------------------------------
alter table public.configuracion enable row level security;
alter table public.horarios      enable row level security;
alter table public.tarifas       enable row level security;
alter table public.turnos_fijos  enable row level security;
alter table public.reservas      enable row level security;
alter table public.admins        enable row level security;
alter table public.eventos       enable row level security;

do $$
declare t text;
begin
  foreach t in array array['configuracion','horarios','tarifas','turnos_fijos','reservas','admins','eventos','pagos'] loop
    execute format('drop policy if exists socios_todo on public.%I', t);
    execute format('create policy socios_todo on public.%I for all to authenticated using (public.es_socio()) with check (public.es_socio())', t);
  end loop;
end $$;

alter table public.pagos   enable row level security;
alter table public.cambios enable row level security;
drop policy if exists socios_leen on public.cambios;
create policy socios_leen on public.cambios for select to authenticated using (public.es_socio());

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke all on all tables in schema public from anon;
-- Turnos libres de hoy y de los próximos días que se pueden reservar, en una sola llamada
-- (tira de días de la portada). total = turnos que todavía no pasaron (0 = cerrado o ya terminó el día).
create or replace function public.libres_por_dia()
returns table (fecha date, libres int, total int)
language sql stable security definer set search_path = public as $$
  select d::date,
         count(*) filter (where t.estado = 'libre')::int,
         count(t.inicio) filter (where t.estado <> 'pasado')::int
    from public.configuracion c,
         generate_series(hoy_ar(), hoy_ar() + c.dias_anticipacion, interval '1 day') d
    left join lateral turnos_del_dia(d::date) t on true
   where c.id = 1
   group by d
   order by d
$$;

grant execute on function public.turnos_del_dia(date), public.info_publica(), public.hoy_ar(), public.libres_por_dia() to anon, authenticated;


-- ---------------------------------------------------------------------
-- 5. RESERVAS DEL PÚBLICO (sin cuenta, con link único)
-- ---------------------------------------------------------------------

-- Deja el celular en 10 dígitos (ej. 1176585684), venga como venga escrito.
create or replace function public.normalizar_celular(p text) returns text
language plpgsql immutable as $$
declare d text := regexp_replace(coalesce(p, ''), '\D', '', 'g');
begin
  d := regexp_replace(d, '^54', '');
  d := regexp_replace(d, '^9', '');
  d := regexp_replace(d, '^0', '');
  -- "11 15 7658-5684" -> saca el 15 después de la característica de 2, 3 o 4 dígitos
  if length(d) = 12 then
    if substr(d, 3, 2) = '15' then d := substr(d, 1, 2) || substr(d, 5);
    elsif substr(d, 4, 2) = '15' then d := substr(d, 1, 3) || substr(d, 6);
    elsif substr(d, 5, 2) = '15' then d := substr(d, 1, 4) || substr(d, 7);
    end if;
  end if;
  return d;
end $$;

-- p_cupon: código de descuento opcional. Si el turno queda gratis, se confirma directamente.
drop function if exists public.crear_reserva(timestamptz, text, text);
create or replace function public.crear_reserva(p_inicio timestamptz, p_nombre text, p_celular text, p_cupon text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  cfg     public.configuracion;
  v_fecha date := (p_inicio at time zone 'America/Argentina/Buenos_Aires')::date;
  v_turno record;
  v_nombre text := trim(regexp_replace(coalesce(p_nombre, ''), '\s+', ' ', 'g'));
  v_cel   text := normalizar_celular(p_celular);
  v_codigo uuid;
  v_id    uuid;
  v_cupon record;
  v_cod   text := nullif(upper(trim(coalesce(p_cupon, ''))), '');
  v_desc  int := 0;
  v_precio int;
  v_gratis boolean;
begin
  select * into cfg from public.configuracion where id = 1;
  perform vencer_pendientes();

  if length(v_nombre) < 2 or length(v_nombre) > 60 then
    raise exception 'Poné tu nombre (y apellido si querés).';
  end if;
  if length(v_cel) <> 10 then
    raise exception 'Revisá el celular: tiene que tener característica y número, ej. 11 7658-5684.';
  end if;
  if v_fecha < hoy_ar() or v_fecha > hoy_ar() + cfg.dias_anticipacion then
    raise exception 'Ese día todavía no se puede reservar.';
  end if;

  select * into v_turno from turnos_del_dia(v_fecha) t where t.inicio = p_inicio;
  if not found then
    raise exception 'Ese horario no existe. Actualizá la página y elegí de nuevo.';
  end if;
  if v_turno.estado <> 'libre' then
    raise exception 'Uy, ese turno ya no está libre. Elegí otro.';
  end if;

  if v_cod is not null then
    select * into v_cupon from cupon_controlar(v_cod, 'turnos', v_cel);
    v_desc := cupon_descuento_turno(v_cupon.tipo, v_cupon.valor, v_cupon.tope, v_turno.precio);
  end if;
  v_precio := v_turno.precio - v_desc;
  v_gratis := v_cod is not null and v_precio = 0;   -- turno gratis por cupón: no hay seña que esperar

  insert into public.reservas (tipo, estado, inicio, fin, nombre, celular, precio, sena, vence_at, user_id,
                               descuento, cupon, confirmada_at, confirmada_por)
  values ('cliente', case when v_gratis then 'confirmada' else 'pendiente' end,
          v_turno.inicio, v_turno.fin, v_nombre, v_cel,
          v_precio, least(cfg.sena, v_precio),
          case when not v_gratis then now() + make_interval(mins => cfg.minutos_vencimiento) end, auth.uid(),
          v_desc, v_cod,
          case when v_gratis then now() end, case when v_gratis then 'cupón ' || v_cod end)
  returning id, codigo into v_id, v_codigo;

  if v_cod is not null then
    perform cupon_registrar_uso(v_cupon.id, v_cod, cupon_persona(v_cupon.para, v_cel), v_desc, v_id, null);
  end if;
  return v_codigo;

exception
  when exclusion_violation then
    raise exception 'Uy, alguien reservó ese turno recién. Elegí otro.';
  when unique_violation then
    raise exception 'Ya tenés una reserva pendiente de pago con ese celular. Pagala o cancelala antes de hacer otra.';
end $$;

-- Datos de una reserva a partir de su código (el link que tiene el cliente).
create or replace function public.ver_reserva(p_codigo uuid) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'codigo', r.codigo,
    'tipo', r.tipo,
    'estado', case when r.estado = 'pendiente' and r.vence_at <= now() then 'vencida' else r.estado end,
    'inicio', r.inicio,
    'fin', r.fin,
    'nombre', r.nombre,
    'precio', r.precio,
    'sena', r.sena,
    'cobrado', r.cobrado,
    'descuento', r.descuento,
    'cupon', r.cupon,
    'vence_at', r.vence_at,
    'puede_cancelar',
      r.inicio > now() and (
        (r.estado = 'pendiente' and r.vence_at > now())
        or (r.estado = 'confirmada' and r.inicio - now() >= make_interval(hours => c.horas_cancelacion))),
    'horas_cancelacion', c.horas_cancelacion,
    'texto_cancelacion', c.texto_cancelacion,
    'alias', c.alias,
    'titular', c.titular,
    'whatsapp', c.whatsapp)
  from public.reservas r, public.configuracion c
  where r.codigo = p_codigo and c.id = 1 and r.tipo = 'cliente'
$$;

create or replace function public.cancelar_reserva(p_codigo uuid) returns json
language plpgsql security definer set search_path = public as $$
declare v json;
begin
  v := ver_reserva(p_codigo);
  if v is null then raise exception 'No encontramos esa reserva.'; end if;
  if not (v ->> 'puede_cancelar')::boolean then
    raise exception 'Esta reserva ya no se puede cancelar desde la web. Escribinos por WhatsApp.';
  end if;
  update public.reservas set estado = 'cancelada', cancelada_at = now(), cancelada_por = 'cliente', motivo = 'cliente'
   where codigo = p_codigo;
  return ver_reserva(p_codigo);
end $$;

grant execute on function public.crear_reserva(timestamptz, text, text, text),
                          public.ver_reserva(uuid),
                          public.cancelar_reserva(uuid) to anon, authenticated;


-- ---------------------------------------------------------------------
-- 6. RELOJ AUTOMÁTICO (pg_cron): libera pendientes vencidas cada minuto.
--    Si pg_cron no está disponible no pasa nada: igual se liberan solas
--    al consultar los turnos o al hacer una reserva nueva.
-- ---------------------------------------------------------------------
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('vencer-pendientes', '* * * * *', 'select public.vencer_pendientes()');
exception when others then
  raise notice 'pg_cron no disponible (%). No es grave.', sqlerrm;
end $$;


-- ---------------------------------------------------------------------
-- 7. PANEL DE SOCIOS
--    Todas estas funciones exigen estar logueado con un email de la tabla admins.
-- ---------------------------------------------------------------------

create or replace function public.exigir_admin() returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if not es_admin() then raise exception 'No tenés permiso para hacer esto.'; end if;
  return lower(auth.jwt() ->> 'email');
end $$;

-- Para lo que sólo pueden hacer los socios (no empleados).
create or replace function public.exigir_socio() returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if not es_socio() then raise exception 'Esto lo puede hacer sólo un socio.'; end if;
  return lower(auth.jwt() ->> 'email');
end $$;

-- Lo otro que se cobró en el mismo cobro de una cuenta: 'consumos' (la venta) o 'turno' (el pago). null = nada.
create or replace function public.cobro_junto_con(p_grupo uuid, p_que text) returns int
language plpgsql stable security definer set search_path = public as $$
begin
  if p_grupo is null then return null; end if;
  if p_que = 'consumos' then return (select total from public.ventas where cobro_grupo = p_grupo and anulada_at is null); end if;
  return (select monto from public.pagos where cobro_grupo = p_grupo and anulado_at is null);
end $$;
revoke execute on function public.cobro_junto_con(uuid, text) from public, anon, authenticated;

-- Lo que muestra la tarjeta de la Agenda.
create or replace function public.cuenta_resumen(p_reserva uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  return jsonb_build_object(
    'estado', coalesce((select estado from public.cuentas where reserva_id = p_reserva), 'abierta'),
    'saldo', cuenta_saldo(p_reserva), 'consumos', cuenta_consumos(p_reserva), 'sin_cerrar', cuenta_sin_cerrar(p_reserva));
end $$;

-- Reserva activa (o bloqueo) que ocupa un horario, con todos sus datos.
create or replace function public.reserva_en(p_inicio timestamptz, p_fin timestamptz) returns json
language sql stable security definer set search_path = public as $$
  select row_to_json(x) from (
    select r.id, r.codigo, r.tipo, r.estado, r.inicio, r.fin, r.nombre, r.celular, r.precio, r.sena,
           r.cobrado, r.vence_at, r.nota, r.turno_fijo_id, r.creada_at, r.confirmada_por, r.descuento, r.cupon,
           case when r.turno_fijo_id is not null then sena_fijo_saldo(r.turno_fijo_id) end as sena_fijo,
           (select f.sena from public.turnos_fijos f where f.id = r.turno_fijo_id) as sena_fijo_acordada,
           coalesce((select json_agg(jsonb_build_object('id', p.id, 'monto', p.monto, 'metodo', p.metodo,
                       'cobrado_por', p.cobrado_por, 'nota', p.nota, 'creado_at', p.creado_at,
                       -- aviso para los socios (el empleado ve estado_cobro en lo que cargó él)
                       'por_confirmar', p.verificacion = 'pendiente' and es_socio())
                       || estado_correccion(case when p.monto < 0 then 'devolucion' else 'cobro' end,
                                            p.cobrado_por, p.metodo, p.verificacion, p.creado_at, false)
                       -- cobrado junto con consumos de la cuenta (se corrige y se confirma entero)
                       || jsonb_build_object('junto_con', cobro_junto_con(p.cobro_grupo, 'consumos')) order by p.creado_at)
                       from public.pagos p where p.reserva_id = r.id and p.anulado_at is null), '[]') as pagos,
           cuenta_resumen(r.id) as cuenta,
           -- Señas cobradas de ese turno fijo: el empleado ve las que cargó él; los socios, todas.
           coalesce((select json_agg(jsonb_build_object('id', s.id, 'monto', s.monto, 'metodo', s.metodo,
                       'cobrado_por', s.quien, 'nota', s.nota, 'creado_at', s.creado_at,
                       'por_confirmar', s.verificacion = 'pendiente' and es_socio())
                       || estado_correccion(s.tipo, s.quien, s.metodo, s.verificacion, s.creado_at, false) order by s.creado_at)
                       from public.senas_fijos s
                      where s.turno_fijo_id = r.turno_fijo_id and s.tipo = 'cobro' and s.anulado_at is null
                        and (es_socio() or s.quien = lower(auth.jwt() ->> 'email'))), '[]') as senas
      from public.reservas r
     where tstzrange(r.inicio, r.fin, '[)') && tstzrange(p_inicio, p_fin, '[)')
       and (r.estado = 'confirmada' or (r.estado = 'pendiente' and r.vence_at > now()))
     order by (r.tipo = 'bloqueo') desc, r.inicio
     limit 1) x
$$;

-- Agenda de un día: la grilla de turnos con la reserva de cada uno + historial.
create or replace function public.admin_dia(p_fecha date) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  return json_build_object(
    'fecha', p_fecha,
    'sin_cerrar', canchas_sin_cerrar(), -- de cualquier día
    'turnos', coalesce((
      select json_agg(json_build_object(
               'inicio', t.inicio, 'fin', t.fin, 'hora', t.hora, 'hora_fin', t.hora_fin,
               'estado', t.estado, 'precio', t.precio, 'reserva', reserva_en(t.inicio, t.fin))
             order by t.inicio)
        from turnos_del_dia(p_fecha) t), '[]'),
    'historial', coalesce((
      select json_agg(json_build_object(
               'id', r.id, 'tipo', r.tipo, 'estado',
               case when r.estado = 'pendiente' then 'vencida' else r.estado end,
               'inicio', r.inicio, 'nombre', r.nombre, 'celular', r.celular, 'cancelada_por', r.cancelada_por,
               'precio', r.precio, 'cobrado', r.cobrado)
             order by r.inicio)
        from public.reservas r
       where (r.inicio at time zone 'America/Argentina/Buenos_Aires')::date = p_fecha
         and (r.estado in ('cancelada', 'vencida', 'ausente') or (r.estado = 'pendiente' and r.vence_at <= now()))
         and r.tipo <> 'bloqueo'), '[]'));
end $$;

-- Vista semanal compacta: 7 días a partir de p_desde.
create or replace function public.admin_semana(p_desde date) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  return (
    select json_agg(json_build_object(
             'fecha', d::date,
             'turnos', coalesce((
               select json_agg(json_build_object(
                        'hora', t.hora, 'estado', t.estado,
                        'tipo', r ->> 'tipo', 'nombre', r ->> 'nombre',
                        'pagado', (r ->> 'cobrado')::int >= (r ->> 'precio')::int)
                      order by t.inicio)
                 from turnos_del_dia(d::date) t
                 left join lateral (select reserva_en(t.inicio, t.fin)::jsonb as r) rr on true), '[]'))
           order by d)
      from generate_series(p_desde, p_desde + 6, interval '1 day') d);
end $$;

drop function if exists public.admin_confirmar(uuid, int);
drop function if exists public.admin_cobrar(uuid, int);
drop function if exists public.admin_reservar(timestamptz, text, text, int);

-- Recalcula el total cobrado de una reserva a partir de sus pagos.
create or replace function public.recalcular_cobrado(p_reserva uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  -- Primero bloquea la reserva: si otro está cobrando a la vez, la suma se hace con lo que guardó.
  -- ("no key": el otro ya la tiene tomada por la clave foránea de su cobro; con "for update" se trabarían los dos.)
  perform 1 from public.reservas where id = p_reserva for no key update;
  update public.reservas
     set cobrado = coalesce((select sum(monto) from public.pagos where reserva_id = p_reserva and anulado_at is null), 0)
   where id = p_reserva;
end $$;

-- Registra un cobro. p_metodo: efectivo | transferencia | otro
create or replace function public.admin_registrar_pago(p_reserva uuid, p_monto int, p_metodo text, p_nota text default '')
returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  if coalesce(p_monto, 0) <= 0 then raise exception 'Poné un monto mayor a 0.'; end if;
  if p_metodo not in ('efectivo', 'transferencia', 'otro') then raise exception 'Elegí efectivo o transferencia.'; end if;
  if not exists (select 1 from public.reservas where id = p_reserva and tipo <> 'bloqueo') then
    raise exception 'No encontramos esa reserva.';
  end if;
  insert into public.pagos (reserva_id, monto, metodo, cobrado_por, nota)
  values (p_reserva, p_monto, p_metodo, v_email, coalesce(trim(p_nota), ''));
  perform recalcular_cobrado(p_reserva);
end $$;

-- Anula un cobro cargado por error (queda en el registro de cambios).
create or replace function public.admin_anular_pago(p_pago uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio(); v_reserva uuid;
begin
  update public.pagos set anulado_at = now(), anulado_por = v_email
   where id = p_pago and anulado_at is null
  returning reserva_id into v_reserva;
  if v_reserva is null then raise exception 'Ese cobro ya estaba anulado.'; end if;
  perform recalcular_cobrado(v_reserva);
end $$;

-- Cambia el precio de una reserva (descuento, precio especial o 0 = gratis).
create or replace function public.admin_cambiar_precio(p_id uuid, p_precio int) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
  if p_precio is null or p_precio < 0 then raise exception 'El precio no puede ser negativo.'; end if;
  update public.reservas set precio = p_precio, sena = least(sena, p_precio) where id = p_id and tipo <> 'bloqueo';
end $$;

-- Confirma una reserva pendiente (o vencida, si el turno sigue libre) y registra el cobro si hubo.
create or replace function public.admin_confirmar(p_id uuid, p_cobrado int default 0, p_metodo text default 'transferencia', p_nota text default '')
returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  update public.reservas
     set estado = 'confirmada', vence_at = null, confirmada_at = now(), confirmada_por = v_email
   where id = p_id and estado in ('pendiente', 'vencida');
  if not found then raise exception 'Esa reserva ya no está pendiente.'; end if;
  if coalesce(p_cobrado, 0) > 0 then
    perform admin_registrar_pago(p_id, p_cobrado, p_metodo, p_nota);
  end if;
exception when exclusion_violation then
  raise exception 'No se puede: ese horario ya lo ocupó otra reserva.';
end $$;

drop function if exists public.admin_cancelar(uuid);

-- Devolución (interna): pago negativo con quién y cómo. La usan las funciones de abajo.
create or replace function public.registrar_devolucion_interna(p_reserva uuid, p_monto int, p_metodo text, p_quien text, p_nota text)
returns void
language plpgsql security definer set search_path = public as $$
declare v_cobrado int;
begin
  select cobrado into v_cobrado from public.reservas where id = p_reserva;
  if not found then raise exception 'No encontramos esa reserva.'; end if;
  if coalesce(p_monto, 0) <= 0 then raise exception 'Poné un monto mayor a 0.'; end if;
  if p_monto > v_cobrado then raise exception 'No podés devolver más de lo cobrado (%).', v_cobrado; end if;
  if p_metodo not in ('efectivo', 'transferencia', 'otro') then raise exception 'Elegí efectivo o transferencia.'; end if;
  insert into public.pagos (reserva_id, monto, metodo, cobrado_por, nota)
  values (p_reserva, -p_monto, p_metodo, p_quien, coalesce(nullif(trim(p_nota), ''), 'Devolución'));
  perform recalcular_cobrado(p_reserva);
end $$;
revoke execute on function public.registrar_devolucion_interna(uuid, int, text, text, text) from public, anon, authenticated;

-- Devolución manual. Sólo socios.
create or replace function public.admin_registrar_devolucion(p_reserva uuid, p_monto int, p_metodo text, p_nota text default '')
returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  perform registrar_devolucion_interna(p_reserva, p_monto, p_metodo, v_email, p_nota);
end $$;

-- Cancelar. p_motivo: lluvia | cliente | club | otro.
--   lluvia: devuelve siempre lo cobrado (la puede hacer cualquiera del equipo).
--   otros: p_devolver = true devuelve lo cobrado (sólo socios); false = se retiene.
drop function if exists public.admin_cancelar(uuid, boolean, text);
create or replace function public.admin_cancelar(p_id uuid, p_devolver boolean default false,
                                                 p_metodo text default 'transferencia', p_motivo text default 'club')
returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin(); v_cobrado int; v_tipo text;
begin
  if p_motivo not in ('lluvia', 'cliente', 'club', 'otro') then raise exception 'Elegí un motivo.'; end if;
  select tipo into v_tipo from public.reservas where id = p_id;
  update public.reservas
     set estado = 'cancelada', cancelada_at = now(), cancelada_por = v_email,
         motivo = case when v_tipo = 'bloqueo' then motivo else p_motivo end
   where id = p_id and estado in ('pendiente', 'confirmada')
  returning cobrado into v_cobrado;
  if not found then raise exception 'Esa reserva ya no está activa.'; end if;
  if v_cobrado > 0 and (p_motivo = 'lluvia' or p_devolver) then
    if p_motivo <> 'lluvia' then perform exigir_socio(); end if;
    perform registrar_devolucion_interna(p_id, v_cobrado, p_metodo,  v_email,
      case when p_motivo = 'lluvia' then 'Devolución por lluvia' else 'Devolución por cancelación' end);
  end if;
end $$;

-- Suspender por lluvia: cancela (y devuelve la seña de) todos los turnos del día desde una hora,
-- y bloquea los turnos libres que quedan, con motivo lluvia.
create or replace function public.admin_suspender_lluvia(p_fecha date, p_desde time default '00:00',
                                                         p_metodo text default 'transferencia') returns json
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  r record;
  n_cancel int := 0;
  v_devuelto int := 0;
  v_libres timestamptz[];
  v_bloq json;
  v_quedan text[] := '{}';
begin
  for r in select id, cobrado, nombre, inicio from public.reservas
            where tipo in ('cliente', 'fijo', 'partido') and estado in ('pendiente', 'confirmada')
              and (inicio at time zone 'America/Argentina/Buenos_Aires')::date = p_fecha
              and inicio >= instante_ar(p_fecha, p_desde) loop
    -- Con consumos sin cobrar no se puede cancelar: se avisa y se sigue con los demás.
    if cuenta_consumos(r.id) > 0 then
      v_quedan := v_quedan || (to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI') || ' ' || r.nombre);
      continue;
    end if;
    perform admin_cancelar(r.id, true, p_metodo, 'lluvia');
    n_cancel := n_cancel + 1;
    v_devuelto := v_devuelto + greatest(r.cobrado, 0);
  end loop;
  select array_agg(t.inicio) into v_libres from turnos_del_dia(p_fecha) t
   where t.estado = 'libre' and t.inicio >= instante_ar(p_fecha, p_desde);
  v_bloq := case when v_libres is null then '{"bloqueados":0}'::json
                 else admin_bloquear(v_libres, 'Lluvia', 'lluvia') end;
  return json_build_object('cancelados', n_cancel, 'devuelto', v_devuelto, 'bloqueados', (v_bloq ->> 'bloqueados')::int,
                           'con_consumos', to_json(v_quedan));
end $$;

-- No vino: se queda con lo cobrado (la seña) y no se le reclama el resto.
create or replace function public.admin_marcar_ausente(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_admin();
  update public.reservas set estado = 'ausente'
   where id = p_id and estado = 'confirmada' and tipo <> 'bloqueo' and inicio <= now();
  if not found then raise exception 'Sólo se puede marcar ausente un turno confirmado que ya empezó.'; end if;
end $$;

-- Deshacer "no vino" (si se marcó por error).
create or replace function public.admin_deshacer_ausente(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_admin();
  update public.reservas set estado = 'confirmada' where id = p_id and estado = 'ausente';
  if not found then raise exception 'Esa reserva no estaba como ausente.'; end if;
exception when exclusion_violation then
  raise exception 'No se puede: ese horario ya lo ocupó otra reserva.';
end $$;

-- Reserva cargada a mano por un socio (alguien que llamó o escribió). Queda confirmada.
-- p_precio: vacío = precio normal del turno; 0 = gratis. p_cupon: código de descuento opcional.
drop function if exists public.admin_reservar(timestamptz, text, text, int, int, text, text);
create or replace function public.admin_reservar(p_inicio timestamptz, p_nombre text, p_celular text,
                                                 p_precio int default null, p_cobrado int default 0,
                                                 p_metodo text default 'efectivo', p_nota text default '',
                                                 p_cupon text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  v_turno record;
  v_id uuid;
  v_cupon record;
  v_cod text := nullif(upper(trim(coalesce(p_cupon, ''))), '');
  v_desc int := 0;
  v_precio int;
begin
  select * into v_turno from turnos_del_dia((p_inicio at time zone 'America/Argentina/Buenos_Aires')::date) t
   where t.inicio = p_inicio;
  if not found then raise exception 'Ese horario no existe.'; end if;
  if coalesce(trim(p_nombre), '') = '' then raise exception 'Poné un nombre.'; end if;
  if length(normalizar_celular(p_celular)) <> 10 then
    raise exception 'El celular es obligatorio (característica y número, ej. 11 7658-5684).';
  end if;
  if p_precio is not null and p_precio < 0 then raise exception 'El precio no puede ser negativo.'; end if;
  if p_precio is not null and p_precio <> v_turno.precio and not es_socio() then
    raise exception 'Sólo un socio puede cargar reservas gratis o con otro precio.';
  end if;
  v_precio := coalesce(p_precio, v_turno.precio);
  if v_cod is not null then
    select * into v_cupon from cupon_controlar(v_cod, 'turnos', normalizar_celular(p_celular));
    v_desc := cupon_descuento_turno(v_cupon.tipo, v_cupon.valor, v_cupon.tope, v_precio);
    v_precio := v_precio - v_desc;
  end if;
  if v_cod is not null and coalesce(p_cobrado, 0) > v_precio then
    raise exception 'Lo cobrado (%) es más que el precio del turno (%).', p_cobrado, v_precio;
  end if;
  insert into public.reservas (tipo, estado, inicio, fin, nombre, celular, precio, sena, nota,
                               confirmada_at, confirmada_por, descuento, cupon)
  values ('cliente', 'confirmada', v_turno.inicio, v_turno.fin, trim(p_nombre), normalizar_celular(p_celular),
          v_precio, 0, coalesce(trim(p_nota), ''), now(), v_email, v_desc, v_cod)
  returning id into v_id;
  if v_cod is not null then
    perform cupon_registrar_uso(v_cupon.id, v_cod, cupon_persona(v_cupon.para, p_celular), v_desc, v_id, null);
  end if;
  if coalesce(p_cobrado, 0) > 0 then
    perform admin_registrar_pago(v_id, p_cobrado, p_metodo);
  end if;
exception when exclusion_violation then
  raise exception 'Ese turno ya está ocupado.';
end $$;

-- Bloquear uno o varios turnos (lluvia, torneo, uso de socios).
drop function if exists public.admin_bloquear(timestamptz[], text);
-- p_categoria: lluvia | torneo | cancha_abierta | socios | otro (torneo y cancha abierta cuentan como uso de la cancha)
create or replace function public.admin_bloquear(p_inicios timestamptz[], p_motivo text, p_categoria text default 'otro') returns json
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  v_ini timestamptz;
  v_turno record;
  n_ok int := 0;
  n_ocupados int := 0;
begin
  if p_categoria not in ('lluvia', 'torneo', 'cancha_abierta', 'socios', 'otro') then
    raise exception 'Elegí un motivo de bloqueo.';
  end if;
  foreach v_ini in array p_inicios loop
    select * into v_turno from turnos_del_dia((v_ini at time zone 'America/Argentina/Buenos_Aires')::date) t
     where t.inicio = v_ini;
    continue when not found;
    begin
      insert into public.reservas (tipo, estado, inicio, fin, nombre, motivo, confirmada_at, confirmada_por)
      values ('bloqueo', 'confirmada', v_turno.inicio, v_turno.fin,
              coalesce(nullif(trim(p_motivo), ''), 'Bloqueado'), p_categoria, now(), v_email);
      n_ok := n_ok + 1;
    exception when exclusion_violation then
      n_ocupados := n_ocupados + 1;
    end;
  end loop;
  return json_build_object('bloqueados', n_ok, 'ocupados', n_ocupados);
end $$;

-- Genera las reservas de los turnos fijos para los próximos días.
-- La corre el reloj todas las mañanas y el panel cada vez que se abre.
drop function if exists public.generar_fijos(int);
create or replace function public.generar_fijos(p_dias int default 28, p_solo uuid default null) returns json
language plpgsql security definer set search_path = public as $$
declare
  f public.turnos_fijos;
  h record;
  d date;
  v_ini timestamptz;
  v_dur int := (select duracion_min from public.configuracion where id = 1);
  n_ok int := 0;
  v_conflictos json[] := '{}';
begin
  for f in select * from public.turnos_fijos where activo and (p_solo is null or id = p_solo) loop
   -- Sus días/horarios; si no tiene cargados, el día y hora del propio fijo.
   for h in select x.dia, x.hora from public.turnos_fijos_horarios x where x.turno_fijo_id = f.id
            union all
            select f.dia, f.hora where not exists (select 1 from public.turnos_fijos_horarios x where x.turno_fijo_id = f.id) loop
    for d in select g::date from generate_series(greatest(hoy_ar(), f.desde), hoy_ar() + p_dias, interval '1 day') g loop
      continue when extract(dow from d) <> h.dia or (f.hasta is not null and d > f.hasta);
      v_ini := instante_ar(d, h.hora);
      continue when v_ini <= now();
      continue when exists (select 1 from public.reservas where turno_fijo_id = f.id
                              and (inicio = v_ini or inicio_original = v_ini));
      begin
        insert into public.reservas (tipo, estado, inicio, fin, nombre, celular, precio, turno_fijo_id, confirmada_at, confirmada_por)
        values ('fijo', 'confirmada', v_ini, v_ini + make_interval(mins => v_dur), f.nombre, f.celular,
                coalesce(f.precio, precio_turno(d, h.hora)), f.id, now(), 'turno fijo');
        n_ok := n_ok + 1;
      exception when exclusion_violation then
        v_conflictos := v_conflictos || json_build_object('fecha', d, 'hora', to_char(h.hora, 'HH24:MI'), 'nombre', f.nombre);
      end;
    end loop;
   end loop;
  end loop;
  return json_build_object('creados', n_ok, 'conflictos', to_json(v_conflictos));
end $$;

create or replace function public.admin_fijos() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(to_jsonb(f) || jsonb_build_object('sena_saldo', sena_fijo_saldo(f.id),
                       'horarios', coalesce((select jsonb_agg(jsonb_build_object('dia', h.dia, 'hora', to_char(h.hora, 'HH24:MI'))
                          order by (h.dia + 6) % 7, h.hora) from public.turnos_fijos_horarios h where h.turno_fijo_id = f.id), '[]'::jsonb),
                       'sena_movimientos', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'tipo', m.tipo, 'monto', m.monto,
                          'metodo', m.metodo, 'quien', m.quien, 'creado_at', m.creado_at, 'nota', m.nota)
                          || estado_correccion(m.tipo, m.quien, m.metodo, m.verificacion, m.creado_at, false) order by m.creado_at desc)
                          from public.senas_fijos m where m.turno_fijo_id = f.id and m.anulado_at is null), '[]'::jsonb))
                     order by f.dia, f.hora)
                     from public.turnos_fijos f where f.activo), '[]');
end $$;

-- Crea o modifica un turno fijo. p = {id?, dia, hora, nombre, celular, desde, hasta, precio}
-- Crea o modifica un turno fijo.
-- p = {id?, horarios: [{dia, hora}, ...], nombre, celular, desde, hasta, precio, sena}
-- (también acepta dia/hora sueltos, como antes). Una sola seña para todos sus días.
create or replace function public.admin_guardar_fijo(p jsonb) returns json
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_horarios jsonb := coalesce(p -> 'horarios', jsonb_build_array(jsonb_build_object('dia', p ->> 'dia', 'hora', p ->> 'hora')));
  v_primero record;
begin
  perform exigir_socio();
  if coalesce(trim(p ->> 'nombre'), '') = '' then raise exception 'Poné un nombre.'; end if;
  if length(normalizar_celular(p ->> 'celular')) <> 10 then
    raise exception 'El celular es obligatorio (característica y número, ej. 11 7658-5684).';
  end if;
  if jsonb_typeof(v_horarios) <> 'array' or jsonb_array_length(v_horarios) = 0
     or exists (select 1 from jsonb_array_elements(v_horarios) x where coalesce(x ->> 'dia', '') = '' or coalesce(x ->> 'hora', '') = '') then
    raise exception 'Elegí al menos un día y horario.';
  end if;
  select (x ->> 'dia')::smallint as dia, (x ->> 'hora')::time as hora into v_primero
    from jsonb_array_elements(v_horarios) x order by ((x ->> 'dia')::int + 6) % 7, (x ->> 'hora')::time limit 1;

  if v_id is null then
    insert into public.turnos_fijos (dia, hora, nombre, celular, desde, hasta, precio, sena)
    values (v_primero.dia, v_primero.hora, trim(p ->> 'nombre'), normalizar_celular(p ->> 'celular'),
            coalesce(nullif(p ->> 'desde', '')::date, hoy_ar()), nullif(p ->> 'hasta', '')::date,
            nullif(p ->> 'precio', '')::int,
            coalesce(nullif(p ->> 'sena', '')::int, (select sena from public.configuracion where id = 1)))
    returning id into v_id;
  else
    -- Se borran las próximas fechas que generó (sin cobrar) y se vuelven a generar con los datos nuevos.
    delete from public.reservas where turno_fijo_id = v_id and inicio > now() and cobrado = 0;
    update public.turnos_fijos
       set dia = v_primero.dia, hora = v_primero.hora, nombre = trim(p ->> 'nombre'),
           celular = normalizar_celular(p ->> 'celular'),
           desde = coalesce(nullif(p ->> 'desde', '')::date, desde), hasta = nullif(p ->> 'hasta', '')::date,
           precio = nullif(p ->> 'precio', '')::int,
           sena = coalesce(nullif(p ->> 'sena', '')::int, sena)
     where id = v_id;
    delete from public.turnos_fijos_horarios where turno_fijo_id = v_id;
  end if;
  insert into public.turnos_fijos_horarios (turno_fijo_id, dia, hora)
  select distinct v_id, (x ->> 'dia')::smallint, (x ->> 'hora')::time from jsonb_array_elements(v_horarios) x;
  return generar_fijos(28, v_id);
end $$;

create or replace function public.admin_baja_fijo(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
  update public.turnos_fijos set activo = false where id = p_id;
  delete from public.reservas where turno_fijo_id = p_id and inicio > now() and cobrado = 0;
end $$;

-- Configuración, horarios y tarifas en un solo pedido.
create or replace function public.admin_config() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return json_build_object(
    'config', (select row_to_json(c) from public.configuracion c where id = 1),
    'horarios', (select json_agg(row_to_json(h) order by h.dia) from public.horarios h),
    'tarifas', coalesce((select json_agg(row_to_json(t) order by t.id desc) from public.tarifas t), '[]'));
end $$;

create or replace function public.admin_guardar_config(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
  if (p ->> 'comision_turno') is not null and (p ->> 'comision_turno')::int < 0 then
    raise exception 'La comisión por turno no puede ser negativa.';
  end if;
  update public.configuracion set
    precio_base         = coalesce((p ->> 'precio_base')::int, precio_base),
    sena                = coalesce((p ->> 'sena')::int, sena),
    duracion_min        = coalesce((p ->> 'duracion_min')::int, duracion_min),
    dias_anticipacion   = coalesce((p ->> 'dias_anticipacion')::int, dias_anticipacion),
    minutos_vencimiento = coalesce((p ->> 'minutos_vencimiento')::int, minutos_vencimiento),
    horas_cancelacion   = coalesce((p ->> 'horas_cancelacion')::int, horas_cancelacion),
    alias               = coalesce(trim(p ->> 'alias'), alias),
    titular             = coalesce(trim(p ->> 'titular'), titular),
    whatsapp            = coalesce(nullif(regexp_replace(p ->> 'whatsapp', '\D', '', 'g'), ''), whatsapp),
    aviso               = coalesce(trim(p ->> 'aviso'), aviso),
    texto_cancelacion   = coalesce(trim(p ->> 'texto_cancelacion'), texto_cancelacion),
    partido_horas_baja  = coalesce((p ->> 'partido_horas_baja')::int, partido_horas_baja),
    partido_horas_limite = coalesce((p ->> 'partido_horas_limite')::int, partido_horas_limite),
    grupo_whatsapp      = coalesce(trim(p ->> 'grupo_whatsapp'), grupo_whatsapp),
    comision_turno      = coalesce((p ->> 'comision_turno')::int, comision_turno),
    comision_cuenta_ausentes = coalesce((p ->> 'comision_cuenta_ausentes')::boolean, comision_cuenta_ausentes),
    actualizado_at      = now()
  where id = 1;
end $$;

-- p = [{dia, abierto, apertura, cierre}, ...]
create or replace function public.admin_guardar_horarios(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare h jsonb;
begin
  perform exigir_socio();
  for h in select * from jsonb_array_elements(p) loop
    update public.horarios
       set abierto = (h ->> 'abierto')::boolean, apertura = (h ->> 'apertura')::time, cierre = (h ->> 'cierre')::time
     where dia = (h ->> 'dia')::smallint;
  end loop;
end $$;

-- p = {id?, nombre, dias: [..], desde, hasta, precio, activa}
create or replace function public.admin_guardar_tarifa(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_dias smallint[] := array(select jsonb_array_elements_text(p -> 'dias')::smallint);
begin
  perform exigir_socio();
  if coalesce(trim(p ->> 'nombre'), '') = '' then raise exception 'Poné un nombre a la tarifa.'; end if;
  if cardinality(v_dias) = 0 then raise exception 'Elegí al menos un día.'; end if;
  if nullif(p ->> 'id', '') is null then
    insert into public.tarifas (nombre, dias, desde, hasta, precio, activa)
    values (trim(p ->> 'nombre'), v_dias, (p ->> 'desde')::time, (p ->> 'hasta')::time, (p ->> 'precio')::int,
            coalesce((p ->> 'activa')::boolean, true));
  else
    update public.tarifas set nombre = trim(p ->> 'nombre'), dias = v_dias, desde = (p ->> 'desde')::time,
           hasta = (p ->> 'hasta')::time, precio = (p ->> 'precio')::int,
           activa = coalesce((p ->> 'activa')::boolean, true)
     where id = (p ->> 'id')::bigint;
  end if;
end $$;

create or replace function public.admin_borrar_tarifa(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
  delete from public.tarifas where id = p_id;
end $$;

-- Socios
create or replace function public.admin_socios() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(row_to_json(a) order by a.creado_at) from public.admins a), '[]');
end $$;

drop function if exists public.admin_agregar_socio(text, text);
create or replace function public.admin_agregar_socio(p_email text, p_nombre text default '', p_rol text default 'socio') returns void
language plpgsql security definer set search_path = public as $$
declare v text := lower(trim(p_email));
begin
  perform exigir_socio();
  if v !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Ese email no parece válido.'; end if;
  if p_rol not in ('socio', 'empleado') then raise exception 'Elegí socio o empleado.'; end if;
  insert into public.admins (email, nombre, rol) values (v, coalesce(trim(p_nombre), ''), p_rol)
  on conflict (email) do update set nombre = excluded.nombre, rol = excluded.rol;
end $$;

create or replace function public.admin_cambiar_rol(p_email text, p_rol text) returns void
language plpgsql security definer set search_path = public as $$
declare v_yo text := exigir_socio();
begin
  if p_rol not in ('socio', 'empleado') then raise exception 'Elegí socio o empleado.'; end if;
  if lower(p_email) = v_yo then raise exception 'No podés cambiar tu propio rol. Pedíselo a otro socio.'; end if;
  update public.admins set rol = p_rol where email = lower(p_email);
end $$;

create or replace function public.admin_quitar_socio(p_email text) returns void
language plpgsql security definer set search_path = public as $$
declare v_yo text := exigir_socio();
begin
  if lower(p_email) = v_yo then raise exception 'No te podés quitar a vos mismo. Pedíselo a otro socio.'; end if;
  if (select count(*) from public.admins where rol = 'socio' and email <> lower(p_email)) = 0 then
    raise exception 'Tiene que quedar al menos un socio.';
  end if;
  delete from public.admins where email = lower(p_email);
end $$;

-- Resumen de ingresos de un mes.
create or replace function public.admin_resumen_mes(p_anio int, p_mes int) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_desde date := make_date(p_anio, p_mes, 1);
  v_hasta date := (make_date(p_anio, p_mes, 1) + interval '1 month')::date;
  v_turnos_totales int;
begin
  perform exigir_socio();
  select count(*) into v_turnos_totales
    from generate_series(v_desde, v_hasta - 1, interval '1 day') d, lateral turnos_del_dia(d::date);

  return (
    with r as (
      select * from public.reservas
       where inicio >= instante_ar(v_desde, '00:00') and inicio < instante_ar(v_hasta, '00:00')
         and tipo <> 'bloqueo')
    select json_build_object(
      'cobrado',          coalesce((select sum(cobrado) from r), 0),
      'cobrado_web',      coalesce((select sum(cobrado) from r where tipo = 'cliente'), 0),
      'cobrado_fijos',    coalesce((select sum(cobrado) from r where tipo = 'fijo'), 0),
      'por_cobrar',       coalesce((select sum(precio - cobrado) from r where estado = 'confirmada' and inicio < now() and precio > cobrado), 0),
      'turnos_jugados',   (select count(*) from r where estado = 'confirmada' and inicio < now()),
      'turnos_reservados',(select count(*) from r where estado = 'confirmada'),
      'turnos_fijos',     (select count(*) from r where estado = 'confirmada' and tipo = 'fijo'),
      'cancelados',       (select count(*) from r where estado = 'cancelada'),
      'vencidos',         (select count(*) from r where estado = 'vencida'),
      'turnos_totales',   v_turnos_totales,
      'bloqueados',       (select count(*) from public.reservas
                            where tipo = 'bloqueo' and estado = 'confirmada'
                              and inicio >= instante_ar(v_desde, '00:00') and inicio < instante_ar(v_hasta, '00:00')),
      'por_metodo',       coalesce((select json_object_agg(metodo, total) from (
                             select p.metodo, sum(p.monto) total from public.pagos p join r on r.id = p.reserva_id
                              where p.anulado_at is null group by p.metodo) x), '{}'),
      -- Por persona sólo el EFECTIVO (lo que tiene en mano). Las transferencias van todas a la cuenta del club.
      'por_socio',        coalesce((select json_agg(json_build_object('socio', cobrado_por, 'total', total) order by total desc) from (
                             select p.cobrado_por, sum(p.monto) total from public.pagos p join r on r.id = p.reserva_id
                              where p.anulado_at is null and p.metodo = 'efectivo' group by p.cobrado_por) x where total <> 0), '[]'),
      'gratis',           (select count(*) from r where estado = 'confirmada' and precio = 0),
      'ausentes',         (select count(*) from r where estado = 'ausente'),
      'senas_retenidas',  coalesce((select sum(cobrado) from r where estado in ('ausente', 'cancelada') and cobrado > 0), 0),
      'devoluciones',     coalesce((select -sum(p.monto) from public.pagos p join r on r.id = p.reserva_id
                                     where p.monto < 0 and p.anulado_at is null), 0),
      -- Consumos cargados en turnos de este mes que todavía no se cobraron (no son ingreso hasta que se cobran).
      'consumos_sin_cobrar', coalesce((select sum(cuenta_consumos(id)) from r), 0),
      -- Deben: lo que falta del turno (ya jugado) + consumos sin cobrar. motivo = por qué un socio cerró con deuda.
      'deudas',           coalesce((select json_agg(json_build_object('id', id, 'inicio', inicio, 'nombre', nombre, 'celular', celular,
                                      'falta', turno + consumos, 'consumos', consumos, 'motivo', motivo) order by inicio)
                                      from (select r.id, r.inicio, r.nombre, r.celular, cuenta_consumos(r.id) consumos,
                                                   case when r.estado = 'confirmada' and r.inicio < now() then greatest(r.precio - r.cobrado, 0) else 0 end turno,
                                                   case when c.deuda > 0 then c.nota else '' end motivo
                                              from r left join public.cuentas c on c.reserva_id = r.id) d
                                     where turno + consumos > 0), '[]'))
  );
end $$;

grant execute on function
  public.es_admin(), public.admin_dia(date), public.admin_semana(date), public.admin_confirmar(uuid, int, text, text),
  public.admin_registrar_pago(uuid, int, text, text), public.admin_anular_pago(uuid), public.admin_cambiar_precio(uuid, int),
  public.admin_cancelar(uuid, boolean, text, text), public.admin_registrar_devolucion(uuid, int, text, text),
  public.admin_suspender_lluvia(date, time, text),
  public.admin_marcar_ausente(uuid), public.admin_deshacer_ausente(uuid), public.admin_reservar(timestamptz, text, text, int, int, text, text, text),
  public.admin_bloquear(timestamptz[], text, text), public.generar_fijos(int, uuid), public.admin_fijos(),
  public.admin_guardar_fijo(jsonb), public.admin_baja_fijo(uuid), public.admin_config(),
  public.admin_guardar_config(jsonb), public.admin_guardar_horarios(jsonb), public.admin_guardar_tarifa(jsonb),
  public.admin_borrar_tarifa(bigint), public.admin_socios(), public.admin_agregar_socio(text, text, text),
  public.admin_cambiar_rol(text, text), public.mi_rol(), public.es_socio(),
  public.admin_quitar_socio(text), public.admin_resumen_mes(int, int)
to authenticated;
revoke execute on function public.generar_fijos(int, uuid) from public, anon;

do $$
begin
  perform cron.schedule('generar-fijos', '10 6 * * *', 'select public.generar_fijos()');
exception when others then null;
end $$;


-- ---------------------------------------------------------------------
-- 8. CUENTAS DE CLIENTES (opcionales)
--    El nombre y el celular del cliente se guardan en su cuenta (Supabase Auth).
--    Acá sólo se vinculan las reservas a la cuenta para mostrar el historial.
-- ---------------------------------------------------------------------

-- Historial de reservas de quien está logueado.
create or replace function public.mis_reservas() returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object(
           'codigo', r.codigo,
           'estado', case when r.estado = 'pendiente' and r.vence_at <= now() then 'vencida' else r.estado end,
           'inicio', r.inicio, 'fin', r.fin, 'nombre', r.nombre,
           'precio', r.precio, 'cobrado', r.cobrado)
         order by r.inicio desc), '[]')
    from public.reservas r
   where auth.uid() is not null and r.user_id = auth.uid() and r.tipo = 'cliente'
$$;

-- Al iniciar sesión, suma a la cuenta las reservas hechas desde ese celular sin cuenta.
-- Sólo se pueden reclamar con el código secreto de cada reserva (el del link).
create or replace function public.reclamar_reservas(p_codigos uuid[]) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if auth.uid() is null then return 0; end if;
  update public.reservas set user_id = auth.uid()
   where codigo = any (p_codigos) and user_id is null and tipo = 'cliente';
  get diagnostics n = row_count;
  return n;
end $$;

grant execute on function public.mis_reservas(), public.reclamar_reservas(uuid[]) to authenticated;
revoke execute on function public.mis_reservas(), public.reclamar_reservas(uuid[]) from public, anon;


-- ---------------------------------------------------------------------
-- 9. REGISTRO DE CAMBIOS (automático)
--    Cada alta, cambio o baja en estas tablas queda anotado con quién y qué cambió.
-- ---------------------------------------------------------------------
create or replace function public.registrar_cambio() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_viejo jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_nuevo jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_fila  jsonb := coalesce(v_nuevo, v_viejo);
  v_ignorar text[] := array['id','codigo','user_id','creada_at','creado_at','actualizado_at','confirmada_at',
                            'cancelada_at','anulado_at','anulada_at','vence_at','reserva_id','turno_fijo_id',
                            'producto_id','venta_id','cuenta_id','cobro_grupo','cuenta_item_id','abierta_at','cerrada_at'];
  v_detalle jsonb;
  v_quien text;
  v_ref text;
  k text;
begin
  -- El rubro se anota con su nombre ("Bebidas › Aguas"), no con el id.
  if tg_table_name in ('productos', 'cupones', 'rubros') then
    foreach k in array array['rubro_id', 'padre_id'] loop
      if v_viejo ? k then v_viejo := jsonb_set(v_viejo, array[k], coalesce(to_jsonb(rubro_ruta((v_viejo ->> k)::uuid)), 'null')); end if;
      if v_nuevo ? k then v_nuevo := jsonb_set(v_nuevo, array[k], coalesce(to_jsonb(rubro_ruta((v_nuevo ->> k)::uuid)), 'null')); end if;
    end loop;
    -- Varios rubros (cupón al costo): "Bebidas, Golosinas › Chocolates".
    if jsonb_typeof(v_viejo -> 'rubros') = 'array' then v_viejo := jsonb_set(v_viejo, '{rubros}', coalesce(to_jsonb(
         (select string_agg(rubro_ruta(x::uuid), ', ') from jsonb_array_elements_text(v_viejo -> 'rubros') x)), 'null')); end if;
    if jsonb_typeof(v_nuevo -> 'rubros') = 'array' then v_nuevo := jsonb_set(v_nuevo, '{rubros}', coalesce(to_jsonb(
         (select string_agg(rubro_ruta(x::uuid), ', ') from jsonb_array_elements_text(v_nuevo -> 'rubros') x)), 'null')); end if;
    v_fila := coalesce(v_nuevo, v_viejo);
  end if;
  -- La categoría de un gasto o costo fijo, con su nombre.
  if tg_table_name in ('gastos', 'costos_fijos') then
    if v_viejo ? 'categoria' then v_viejo := jsonb_set(v_viejo, '{categoria}', to_jsonb(coalesce(
         (select nombre from public.categorias_gasto where clave = v_viejo ->> 'categoria'), v_viejo ->> 'categoria'))); end if;
    if v_nuevo ? 'categoria' then v_nuevo := jsonb_set(v_nuevo, '{categoria}', to_jsonb(coalesce(
         (select nombre from public.categorias_gasto where clave = v_nuevo ->> 'categoria'), v_nuevo ->> 'categoria'))); end if;
    v_fila := coalesce(v_nuevo, v_viejo);
  end if;
  -- En reservas, el total cobrado se ve en los pagos: no se repite acá.
  if tg_table_name = 'reservas' then v_ignorar := v_ignorar || array['cobrado']; end if;
  -- En las comisiones, el detalle de turnos está en la pantalla; acá van los números.
  if tg_table_name = 'liquidaciones_comision' then v_ignorar := v_ignorar || array['detalle', 'gasto_id']; end if;
  -- En las publicidades, el código pegado no se guarda ('codigo' ya se ignora): sólo queda anotado que cambió.
  if tg_table_name = 'ads' then
    v_ignorar := v_ignorar || array['creado_por', 'actualizado_por'];
    if tg_op = 'UPDATE' and v_viejo ->> 'codigo' is distinct from v_nuevo ->> 'codigo' then
      v_viejo := v_viejo || '{"codigo_anuncio": "anterior"}';
      v_nuevo := v_nuevo || '{"codigo_anuncio": "cambiado"}';
    end if;
  end if;

  if tg_op = 'UPDATE' then
    v_detalle := '{}';
    for k in select jsonb_object_keys(v_nuevo) loop
      continue when k = any (v_ignorar) or (v_viejo -> k) is not distinct from (v_nuevo -> k);
      v_detalle := v_detalle || jsonb_build_object(k, jsonb_build_object('antes', v_viejo -> k, 'despues', v_nuevo -> k));
    end loop;
    if v_detalle = '{}' then return new; end if;
  else
    v_detalle := v_fila - v_ignorar;
  end if;

  v_quien := coalesce(nullif(auth.jwt() ->> 'email', ''),
                      case when coalesce(auth.jwt() ->> 'role', '') = 'anon' then 'cliente (web)' else 'sistema' end);
  -- Las reservas que vencen solas las libera el sistema, no quien estaba usando la web en ese momento.
  if tg_table_name = 'reservas' and tg_op = 'UPDATE' and v_nuevo ->> 'estado' = 'vencida' then v_quien := 'sistema'; end if;

  v_ref := case tg_table_name
    when 'reservas' then (v_fila ->> 'nombre') || ' · ' ||
                         to_char((v_fila ->> 'inicio')::timestamptz at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI')
    when 'pagos' then (select r.nombre || ' · ' || to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI')
                         from public.reservas r where r.id = (v_fila ->> 'reserva_id')::uuid)
    when 'horarios' then (array['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'])[(v_fila ->> 'dia')::int + 1]
    when 'tarifas' then v_fila ->> 'nombre'
    when 'turnos_fijos' then v_fila ->> 'nombre'
    when 'turnos_fijos_horarios' then (select nombre from public.turnos_fijos where id = (v_fila ->> 'turno_fijo_id')::uuid)
                                      || ' · ' || (array['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'])[(v_fila ->> 'dia')::int + 1]
                                      || ' ' || left(v_fila ->> 'hora', 5)
    when 'admins' then v_fila ->> 'email'
    when 'partidos' then 'Partido · ' || (select to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI')
                                           from public.reservas r where r.id = (v_fila ->> 'reserva_id')::uuid)
    when 'jugadores' then v_fila ->> 'nombre'
    when 'productos' then v_fila ->> 'nombre'
    when 'rubros' then coalesce((v_fila ->> 'padre_id') || ' › ', '') || (v_fila ->> 'nombre')
    when 'cupones' then 'Cupón ' || (v_fila ->> 'nombre')
    when 'cupon_usos' then 'Uso del cupón ' || (v_fila ->> 'codigo') || ' · ' || (v_fila ->> 'persona')
                           || coalesce((select ' · venta $' || v.total from public.ventas v where v.id = (v_fila ->> 'venta_id')::uuid), '')
    when 'ventas' then 'Venta $' || (v_fila ->> 'total') || ' · ' || (v_fila ->> 'metodo')
                       || case when (v_fila ->> 'consumo_socio')::boolean then ' · consumo de socio' else '' end
    when 'gastos' then (v_fila ->> 'concepto') || ' · $' || (v_fila ->> 'monto')
                       || case v_fila ->> 'medio' when 'caja' then ' · caja de ' || (v_fila ->> 'pagado_por')
                                                  when 'bolsillo' then ' · de su bolsillo: ' || (v_fila ->> 'pagado_por')
                                                  when 'cuenta' then ' · cuenta del club' else '' end
    when 'reintegros' then 'Reintegro a ' || (v_fila ->> 'persona') || ' · $' || (v_fila ->> 'monto')
                           || case when v_fila ->> 'medio' = 'caja' then ' · de la caja de ' || (v_fila ->> 'caja_de') else ' · de la cuenta del club' end
    when 'categorias_gasto' then 'Categoría de gasto ' || (v_fila ->> 'nombre')
    when 'pagos_cuenta_socio' then 'Pago de la cuenta de ' || (v_fila ->> 'socio') || ' · $' || (v_fila ->> 'monto')
                                   || case when v_fila ->> 'medio' = 'compensacion' then ' · compensado con lo que el club le debe' else ' · transferencia' end
    when 'liquidaciones_comision' then 'Comisiones semana ' || to_char((v_fila ->> 'semana')::date, 'DD/MM')
                                       || ' al ' || to_char((v_fila ->> 'semana')::date + 6, 'DD/MM')
                                       || ' · ' || (v_fila ->> 'cantidad') || ' turnos · $' || (v_fila ->> 'total')
                                       || case when v_fila ->> 'anulada_at' is not null then ' · anulada'
                                               when v_fila ->> 'pagada_at' is not null then ' · pagada'
                                               else ' · cerrada' end
    when 'senas_fijos' then 'Seña del fijo de ' || (select nombre from public.turnos_fijos where id = (v_fila ->> 'turno_fijo_id')::uuid)
                            || ' · ' || (v_fila ->> 'tipo') || ' $' || (v_fila ->> 'monto')
    when 'cuentas' then 'Cuenta de ' || (select r.nombre || ' · ' || to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI')
                                           from public.reservas r where r.id = (v_fila ->> 'reserva_id')::uuid)
    when 'cuenta_items' then (v_fila ->> 'cantidad') || ' × ' || (v_fila ->> 'nombre') || coalesce((
                               select ' · ' || r.nombre || ' ' || to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI')
                                 from public.cuentas c join public.reservas r on r.id = c.reserva_id where c.id = (v_fila ->> 'cuenta_id')::uuid), '')
    when 'ads' then v_fila ->> 'nombre'
    when 'costos_fijos' then (v_fila ->> 'concepto') || ' desde ' || (v_fila ->> 'vigente_desde')
    when 'liquidaciones' then 'Liquidación de ' || (v_fila ->> 'persona') || ' · $' || (v_fila ->> 'monto')
    when 'movimientos_stock' then (select nombre from public.productos where id = (v_fila ->> 'producto_id')::uuid)
                                  || ' · ' || (v_fila ->> 'motivo')
    else 'Configuración'
  end;

  insert into public.cambios (quien, tabla, operacion, registro, referencia, detalle)
  values (v_quien, tg_table_name,
          case tg_op when 'INSERT' then 'alta' when 'UPDATE' then 'cambio' else 'baja' end,
          coalesce(v_fila ->> 'id', v_fila ->> 'dia', v_fila ->> 'email', v_fila ->> 'clave', ''), coalesce(v_ref, ''), v_detalle);
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['reservas','pagos','configuracion','horarios','tarifas','turnos_fijos','admins'] loop
    execute format('drop trigger if exists registrar_cambio on public.%I', t);
    execute format('create trigger registrar_cambio after insert or update or delete on public.%I
                    for each row execute function public.registrar_cambio()', t);
  end loop;
end $$;

-- Lista de cambios para el panel (más nuevos primero). p_antes = para ver más viejos.
create or replace function public.admin_cambios(p_antes bigint default null, p_limite int default 100) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(row_to_json(c) order by c.id desc) from (
            select * from public.cambios
             where p_antes is null or id < p_antes
             order by id desc limit least(p_limite, 500)) c), '[]');
end $$;

grant execute on function public.admin_cambios(bigint, int) to authenticated;
revoke execute on function public.admin_cambios(bigint, int) from anon;

-- Migración: cobros anteriores a esta versión pasan a la tabla de pagos (método "otro").
insert into public.pagos (reserva_id, monto, metodo, cobrado_por, nota)
select r.id, r.cobrado, 'otro', coalesce(r.confirmada_por, ''), 'Cobro cargado antes del registro de pagos'
  from public.reservas r
 where r.cobrado > 0 and not exists (select 1 from public.pagos p where p.reserva_id = r.id);


-- ---------------------------------------------------------------------
-- 10. VENTAS DEL BUFFET Y TIENDA (sólo socios)
--     Productos con precio y stock, ordenados en rubros y subrubros,
--     ventas con efectivo/transferencia, y cada movimiento de stock registrado.
-- ---------------------------------------------------------------------

-- Rubros y subrubros (un solo nivel: un subrubro es un rubro con padre_id).
-- No se borran: se desactivan. Los edita un socio; los empleados sólo los ven para filtrar.
create table if not exists public.rubros (
  id        uuid primary key default gen_random_uuid(),
  nombre    text not null check (trim(nombre) <> ''),
  padre_id  uuid references public.rubros(id) on delete restrict,   -- null = rubro; con padre = subrubro
  orden     int  not null default 0,
  activo    boolean not null default true,
  creado_at timestamptz not null default now()
);
-- Sin nombres repetidos entre hermanos (sin importar mayúsculas).
create unique index if not exists rubros_nombre_idx
  on public.rubros (coalesce(padre_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(nombre));
create index if not exists rubros_padre_idx on public.rubros (padre_id, orden);

-- Un solo nivel: el padre tiene que ser un rubro (no un subrubro) y un rubro con subrubros no puede pasar a ser subrubro.
create or replace function public.rubros_un_nivel() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.padre_id is not null then
    if new.padre_id = new.id then raise exception 'Un rubro no puede ser subrubro de sí mismo.'; end if;
    if exists (select 1 from public.rubros where id = new.padre_id and padre_id is not null) then
      raise exception 'Un subrubro no puede tener subrubros (hay un solo nivel).';
    end if;
    if exists (select 1 from public.rubros where padre_id = new.id) then
      raise exception 'Un rubro que tiene subrubros no puede pasar a ser subrubro.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists rubros_un_nivel on public.rubros;
create trigger rubros_un_nivel before insert or update of padre_id on public.rubros
  for each row execute function public.rubros_un_nivel();

-- Rubros de arranque (los de las categorías fijas de antes). Sólo si todavía no hay ninguno.
insert into public.rubros (nombre, orden)
select v.nombre, v.orden
  from (values ('Bebidas', 1), ('Alimentos', 2), ('Pelotas', 3), ('Paletas', 4), ('Alquiler', 5), ('Otros', 6)) v(nombre, orden)
 where not exists (select 1 from public.rubros);

-- "Bebidas › Aguas" (o sólo "Bebidas" si es un rubro).
create or replace function public.rubro_ruta(p_id uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(p.nombre || ' › ', '') || r.nombre
    from public.rubros r left join public.rubros p on p.id = r.padre_id
   where r.id = p_id
$$;

create table if not exists public.productos (
  id             uuid primary key default gen_random_uuid(),
  nombre         text not null,
  precio         int  not null default 0 check (precio >= 0),
  controla_stock boolean not null default true,   -- false para alquileres y servicios
  stock          int  not null default 0,
  stock_minimo   int  not null default 0,         -- avisa cuando queda esto o menos
  activo         boolean not null default true,
  creado_at      timestamptz not null default now()
);
-- Precio de costo (lo que le cuesta al club cada unidad). Vacío = sin dato. Sólo lo ven los socios.
alter table public.productos add column if not exists costo int check (costo >= 0);
-- Rubro o subrubro del producto, y los datos con los que se arma el nombre:
-- "Artículo Marca Tamaño unidad" (ej. "Agua sin gas Villavicencio 500 ml"). El nombre se puede editar a mano.
alter table public.productos add column if not exists rubro_id uuid references public.rubros(id) on delete restrict;
alter table public.productos add column if not exists articulo text not null default '';   -- genérico, ej. "Agua sin gas"
alter table public.productos add column if not exists marca text not null default '';
alter table public.productos add column if not exists tamano numeric check (tamano > 0);
alter table public.productos add column if not exists unidad text check (unidad in ('unidades', 'ml', 'l', 'g', 'kg'));
alter table public.productos add column if not exists codigo_barras text unique;            -- opcional, para el lector
create index if not exists productos_rubro_idx on public.productos (rubro_id);

-- Migración desde las categorías fijas (bebidas, alimentos, ...): cada categoría pasa a ser un rubro.
-- Sólo corre si todavía existe la columna vieja; no deja registros en Cambios.
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'productos' and column_name = 'categoria') then
    insert into public.rubros (nombre, orden)
    select initcap(c.categoria), (select coalesce(max(orden), 0) from public.rubros where padre_id is null) + row_number() over (order by c.categoria)
      from (select distinct categoria from public.productos) c
     where not exists (select 1 from public.rubros r where r.padre_id is null and lower(r.nombre) = lower(c.categoria));
    alter table public.productos disable trigger user;
    update public.productos p set rubro_id = r.id
      from public.rubros r
     where r.padre_id is null and lower(r.nombre) = lower(p.categoria) and p.rubro_id is null;
    update public.productos set articulo = nombre where articulo = '';
    alter table public.productos enable trigger user;
    alter table public.productos drop column categoria;
  end if;
end $$;

create table if not exists public.ventas (
  id          uuid primary key default gen_random_uuid(),
  creado_at   timestamptz not null default now(),
  vendido_por text not null default '',
  metodo      text not null check (metodo in ('efectivo', 'transferencia', 'cuenta_socio')),
  total       int  not null check (total >= 0),
  nota        text not null default '',
  anulada_at  timestamptz,
  anulada_por text
);
create index if not exists ventas_fecha_idx on public.ventas (creado_at desc);
-- Cupón de descuento: total ya es el total con descuento.
alter table public.ventas add column if not exists descuento int not null default 0 check (descuento >= 0);
alter table public.ventas add column if not exists cupon text;
alter table public.ventas add column if not exists verificacion text not null default 'no_aplica'
  check (verificacion in ('no_aplica', 'pendiente', 'confirmada', 'rechazada'));
alter table public.ventas add column if not exists verificada_por text;
alter table public.ventas add column if not exists verificada_at timestamptz;
-- Consumo de un socio con un cupón al costo (se paga el costo: en la ganancia cuenta como margen 0).
alter table public.ventas add column if not exists consumo_socio boolean not null default false;
-- Los socios no pagan sus consumos en efectivo: transferencia o "a su cuenta" (cuenta_socio, sólo en consumos de socio).
alter table public.ventas drop constraint if exists ventas_metodo_check;
alter table public.ventas add constraint ventas_metodo_check check (metodo in ('efectivo', 'transferencia', 'cuenta_socio'));

-- Venta que cobró consumos de la cuenta de un turno, y el cobro del que forma parte.
alter table public.ventas add column if not exists cuenta_id uuid references public.cuentas(id) on delete set null;
alter table public.ventas add column if not exists cobro_grupo uuid;
create index if not exists ventas_cuenta_idx on public.ventas (cuenta_id) where cuenta_id is not null;
create index if not exists ventas_cobro_grupo_idx on public.ventas (cobro_grupo) where cobro_grupo is not null;

create table if not exists public.venta_items (
  id          uuid primary key default gen_random_uuid(),
  venta_id    uuid not null references public.ventas(id) on delete cascade,
  producto_id uuid references public.productos(id) on delete set null,
  nombre      text not null,                -- copia del nombre al momento de vender
  cantidad    int  not null check (cantidad > 0),
  precio_unit int  not null check (precio_unit >= 0),
  subtotal    int  not null
);
create index if not exists venta_items_venta_idx on public.venta_items (venta_id);
-- Costo unitario al momento de vender (para calcular la ganancia aunque después cambie el costo).
alter table public.venta_items add column if not exists costo_unit int;
-- Parte del descuento del cupón que le toca a esta línea (subtotal = cantidad × precio_unit − descuento).
alter table public.venta_items add column if not exists descuento int not null default 0 check (descuento >= 0);

-- Historial de stock: ventas, ingresos de mercadería, ajustes (roturas, vencidos) y anulaciones.
create table if not exists public.movimientos_stock (
  id          uuid primary key default gen_random_uuid(),
  producto_id uuid not null references public.productos(id) on delete cascade,
  cantidad    int  not null,                -- + entra, - sale
  motivo      text not null check (motivo in ('venta', 'ingreso', 'ajuste', 'anulacion', 'inicial')),
  venta_id    uuid references public.ventas(id) on delete set null,
  quien       text not null default '',
  nota        text not null default '',
  creado_at   timestamptz not null default now()
);
create index if not exists movimientos_producto_idx on public.movimientos_stock (producto_id, creado_at desc);
-- Costo unitario de la mercadería que entró (ingresos y stock inicial). Con esto se arma el historial de costos.
alter table public.movimientos_stock add column if not exists costo_unit int check (costo_unit >= 0);

-- Consumos de la cuenta de un turno: precio y costo del momento en que se cargaron. venta_id vacío = sin cobrar.
create table if not exists public.cuenta_items (
  id          uuid primary key default gen_random_uuid(),
  cuenta_id   uuid not null references public.cuentas(id) on delete cascade,
  producto_id uuid references public.productos(id) on delete set null,
  nombre      text not null,
  cantidad    int  not null check (cantidad > 0),
  precio_unit int  not null check (precio_unit >= 0),
  costo_unit  int,
  quien       text not null default '',
  creado_at   timestamptz not null default now(),
  venta_id    uuid references public.ventas(id) on delete set null,
  anulado_at  timestamptz,
  anulado_por text
);
create index if not exists cuenta_items_cuenta_idx on public.cuenta_items (cuenta_id);
create index if not exists cuenta_items_venta_idx on public.cuenta_items (venta_id) where venta_id is not null;
alter table public.movimientos_stock add column if not exists cuenta_item_id uuid references public.cuenta_items(id) on delete set null;
create index if not exists movimientos_cuenta_item_idx on public.movimientos_stock (cuenta_item_id) where cuenta_item_id is not null;

-- Seguridad: sólo socios
grant select, insert, update, delete on public.rubros, public.productos, public.ventas, public.venta_items, public.movimientos_stock to authenticated;
revoke all on public.rubros, public.productos, public.ventas, public.venta_items, public.movimientos_stock from anon;
do $$
declare t text;
begin
  foreach t in array array['rubros','productos','ventas','venta_items','movimientos_stock'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists socios_todo on public.%I', t);
    execute format('create policy socios_todo on public.%I for all to authenticated using (public.es_socio()) with check (public.es_socio())', t);
  end loop;
  -- Registro de cambios
  foreach t in array array['rubros','productos','ventas','movimientos_stock'] loop
    execute format('drop trigger if exists registrar_cambio on public.%I', t);
    execute format('create trigger registrar_cambio after insert or update or delete on public.%I
                    for each row execute function public.registrar_cambio()', t);
  end loop;
end $$;

create or replace function public.admin_productos() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  -- Los empleados ven el producto sin el precio de costo.
  return coalesce((select json_agg(case when es_socio() then to_jsonb(p) else to_jsonb(p) - 'costo' end
                                   order by p.activo desc, p.nombre)
                     from public.productos p), '[]');
end $$;

-- Rubros y subrubros (también los inactivos), en orden. Los ven los empleados para filtrar al vender.
-- productos = cuántos productos activos tiene directamente.
create or replace function public.admin_rubros() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  return coalesce((
    select json_agg(json_build_object('id', r.id, 'nombre', r.nombre, 'padre_id', r.padre_id, 'orden', r.orden,
                                      'activo', r.activo,
                                      'productos', (select count(*) from public.productos p where p.rubro_id = r.id and p.activo))
                    order by coalesce(p.orden, r.orden), coalesce(p.nombre, r.nombre), r.padre_id nulls first, r.orden, r.nombre)
      from public.rubros r left join public.rubros p on p.id = r.padre_id), '[]');
end $$;

-- Alta o edición de un rubro o subrubro (sólo socios). p = {id?, nombre, padre_id? (sólo al crear), activo?}
-- No se borran: se desactivan. Desactivar un rubro desactiva también sus subrubros.
create or replace function public.admin_guardar_rubro(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_nombre text := regexp_replace(trim(coalesce(p ->> 'nombre', '')), '\s+', ' ', 'g');
  v_padre uuid;
  v_activo boolean;
  r public.rubros;
begin
  if v_nombre = '' then raise exception 'Poné un nombre.'; end if;
  if length(v_nombre) > 40 then raise exception 'El nombre puede tener hasta 40 letras.'; end if;
  if v_id is null then
    v_padre := nullif(p ->> 'padre_id', '')::uuid;
    if v_padre is not null and not exists (select 1 from public.rubros where id = v_padre and padre_id is null) then
      raise exception 'Elegí un rubro para el subrubro.';
    end if;
  else
    select * into r from public.rubros where id = v_id;
    if not found then raise exception 'No encontramos ese rubro.'; end if;
    v_padre := r.padre_id;
  end if;
  if exists (select 1 from public.rubros where padre_id is not distinct from v_padre and lower(nombre) = lower(v_nombre)
                                             and id is distinct from v_id) then
    raise exception 'Ya hay un % que se llama "%".', case when v_padre is null then 'rubro' else 'subrubro en ese rubro' end, v_nombre;
  end if;

  if v_id is null then
    insert into public.rubros (nombre, padre_id, orden)
    values (v_nombre, v_padre, (select coalesce(max(orden), 0) + 1 from public.rubros where padre_id is not distinct from v_padre))
    returning id into v_id;
  else
    v_activo := coalesce((p ->> 'activo')::boolean, r.activo);
    if v_activo and not r.activo and v_padre is not null
       and not (select activo from public.rubros where id = v_padre) then
      raise exception 'Primero activá el rubro %.', (select nombre from public.rubros where id = v_padre);
    end if;
    update public.rubros set nombre = v_nombre, activo = v_activo
     where id = v_id and (nombre, activo) is distinct from (v_nombre, v_activo);
    if not v_activo then
      update public.rubros set activo = false where padre_id = v_id and activo;
    end if;
  end if;
  return v_id;
end $$;

-- Sube (p_direccion = -1) o baja (+1) un rubro entre sus hermanos (sólo socios).
create or replace function public.admin_mover_rubro(p_id uuid, p_direccion int) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_padre uuid;
  v_ids uuid[];
  v_pos int;
  v_otro int;
begin
  select padre_id into v_padre from public.rubros where id = p_id;
  if not found then raise exception 'No encontramos ese rubro.'; end if;
  select array_agg(id order by orden, nombre) into v_ids from public.rubros where padre_id is not distinct from v_padre;
  v_pos := array_position(v_ids, p_id);
  v_otro := v_pos + sign(coalesce(p_direccion, 0))::int;
  if v_otro < 1 or v_otro > array_length(v_ids, 1) or v_otro = v_pos then return; end if;
  v_ids[v_pos] := v_ids[v_otro];
  v_ids[v_otro] := p_id;
  -- Reordena 1, 2, 3... tocando sólo los que cambian (así Cambios muestra sólo lo que se movió).
  update public.rubros r set orden = x.n
    from unnest(v_ids) with ordinality x(id, n)
   where r.id = x.id and r.orden <> x.n;
end $$;

-- Arma el nombre "Artículo Marca Tamaño unidad" (ej. "Agua sin gas Villavicencio 500 ml"; 1.5 → "1,5").
create or replace function public.producto_nombre(p_articulo text, p_marca text, p_tamano numeric, p_unidad text) returns text
language sql immutable as $$
  select nullif(regexp_replace(trim(concat_ws(' ', nullif(trim(p_articulo), ''), nullif(trim(p_marca), ''),
                case when p_tamano is not null then replace(trim_scale(p_tamano)::text, '.', ',') ||
                     coalesce(' ' || nullif(p_unidad, ''), '') end)), '\s+', ' ', 'g'), '')
$$;

-- Alta o edición (sólo socios).
-- p = {id?, nombre?, articulo?, marca?, tamano?, unidad?, codigo_barras?, rubro_id, precio, costo?,
--      controla_stock, stock_minimo, activo, stock_inicial?}
-- Sin nombre, se arma con artículo, marca, tamaño y unidad.
-- El stock no se edita acá: se mueve con admin_mover_stock (así queda registrado).
create or replace function public.admin_guardar_producto(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_inicial int := coalesce(nullif(p ->> 'stock_inicial', '')::int, 0);
  v_rubro uuid := nullif(p ->> 'rubro_id', '')::uuid;
  v_articulo text := trim(coalesce(p ->> 'articulo', ''));
  v_marca text := trim(coalesce(p ->> 'marca', ''));
  v_tamano numeric := nullif(replace(trim(coalesce(p ->> 'tamano', '')), ',', '.'), '')::numeric;
  v_unidad text := nullif(trim(coalesce(p ->> 'unidad', '')), '');
  v_codigo text := nullif(regexp_replace(coalesce(p ->> 'codigo_barras', ''), '\s', '', 'g'), '');
  v_nombre text;
  v_otro text;
begin
  if v_tamano is not null and v_tamano <= 0 then raise exception 'El tamaño tiene que ser mayor a 0.'; end if;
  if v_unidad is not null and v_unidad not in ('unidades', 'ml', 'l', 'g', 'kg') then raise exception 'Unidad inválida.'; end if;
  if v_tamano is not null and v_unidad is null then raise exception 'Elegí la unidad del tamaño (ml, l, g, kg o unidades).'; end if;
  v_nombre := coalesce(nullif(regexp_replace(trim(coalesce(p ->> 'nombre', '')), '\s+', ' ', 'g'), ''),
                       producto_nombre(v_articulo, v_marca, v_tamano, v_unidad));
  if v_nombre is null then raise exception 'Poné un nombre o el artículo.'; end if;
  if coalesce((p ->> 'precio')::int, -1) < 0 then raise exception 'Poné un precio (0 o más).'; end if;
  if coalesce(nullif(p ->> 'costo', '')::int, 0) < 0 then raise exception 'El costo no puede ser negativo.'; end if;
  if v_rubro is null then raise exception 'Elegí el rubro.'; end if;
  if not exists (select 1 from public.rubros where id = v_rubro) then raise exception 'Ese rubro no existe. Actualizá la página.'; end if;
  if v_codigo is not null then
    select nombre into v_otro from public.productos where codigo_barras = v_codigo and id is distinct from v_id;
    if found then raise exception 'El código de barras % ya es de "%".', v_codigo, v_otro; end if;
  end if;
  if v_id is null then
    insert into public.productos (nombre, rubro_id, articulo, marca, tamano, unidad, codigo_barras, precio, costo,
                                  controla_stock, stock_minimo, activo)
    values (v_nombre, v_rubro, v_articulo, v_marca, v_tamano, v_unidad, v_codigo, (p ->> 'precio')::int,
            nullif(p ->> 'costo', '')::int,
            coalesce((p ->> 'controla_stock')::boolean, true), coalesce(nullif(p ->> 'stock_minimo', '')::int, 0),
            coalesce((p ->> 'activo')::boolean, true))
    returning id into v_id;
    if v_inicial <> 0 then
      update public.productos set stock = stock + v_inicial where id = v_id;
      insert into public.movimientos_stock (producto_id, cantidad, motivo, quien, nota, costo_unit)
      values (v_id, v_inicial, 'inicial', v_email, 'Stock inicial', nullif(p ->> 'costo', '')::int);
    end if;
  else
    update public.productos set
      nombre = v_nombre, rubro_id = v_rubro, precio = (p ->> 'precio')::int,
      articulo = case when p ? 'articulo' then v_articulo else articulo end,
      marca = case when p ? 'marca' then v_marca else marca end,
      tamano = case when p ? 'tamano' then v_tamano else tamano end,
      unidad = case when p ? 'unidad' then v_unidad else unidad end,
      codigo_barras = case when p ? 'codigo_barras' then v_codigo else codigo_barras end,
      costo = case when p ? 'costo' then nullif(p ->> 'costo', '')::int else costo end,
      controla_stock = coalesce((p ->> 'controla_stock')::boolean, controla_stock),
      stock_minimo = coalesce(nullif(p ->> 'stock_minimo', '')::int, stock_minimo),
      activo = coalesce((p ->> 'activo')::boolean, activo)
    where id = v_id;
    if not found then raise exception 'No encontramos ese producto.'; end if;
  end if;
  return v_id;
end $$;

-- Ingreso de mercadería (+), ajuste (+/-, ej. rotura o vencido).
create or replace function public.admin_mover_stock(p_producto uuid, p_cantidad int, p_motivo text, p_nota text default '')
returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  if coalesce(p_cantidad, 0) = 0 then raise exception 'Poné una cantidad distinta de 0.'; end if;
  if p_motivo not in ('ingreso', 'ajuste', 'inicial') then raise exception 'Motivo inválido.'; end if;
  if p_motivo = 'ingreso' and p_cantidad < 0 then raise exception 'Un ingreso tiene que ser positivo. Para descontar usá "Ajuste".'; end if;
  update public.productos set stock = stock + p_cantidad where id = p_producto;
  if not found then raise exception 'No encontramos ese producto.'; end if;
  insert into public.movimientos_stock (producto_id, cantidad, motivo, quien, nota)
  values (p_producto, p_cantidad, p_motivo, v_email, coalesce(trim(p_nota), ''));
end $$;

-- Ingreso de mercadería con su costo (carga por código de barras y botón Stock). Sólo socios.
-- Suma el stock, el costo del producto pasa a ser el de esta compra (siempre se muestra el último)
-- y queda el movimiento con cantidad, costo unitario y quién lo cargó. p_costo_unit vacío = no cambia el costo.
-- Devuelve el stock nuevo, el costo anterior y el nuevo, y el precio (para avisar si bajó el margen).
create or replace function public.admin_ingresar_mercaderia(p_producto uuid, p_cantidad int, p_costo_unit int default null,
                                                           p_nota text default '') returns json
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_prod public.productos;
begin
  if coalesce(p_cantidad, 0) <= 0 then raise exception 'Poné cuántas unidades entraron (1 o más).'; end if;
  if p_cantidad > 100000 then raise exception 'Revisá la cantidad: % unidades es demasiado.', p_cantidad; end if;
  if p_costo_unit is not null and p_costo_unit < 0 then raise exception 'El costo no puede ser negativo.'; end if;
  select * into v_prod from public.productos where id = p_producto for update;
  if not found then raise exception 'No encontramos ese producto. Actualizá la página.'; end if;
  if not v_prod.controla_stock then raise exception '% no controla stock: activalo en Editar para cargarle mercadería.', v_prod.nombre; end if;
  update public.productos set stock = stock + p_cantidad, costo = coalesce(p_costo_unit, costo) where id = p_producto;
  insert into public.movimientos_stock (producto_id, cantidad, motivo, quien, nota, costo_unit)
  values (p_producto, p_cantidad, 'ingreso', v_email, coalesce(trim(p_nota), ''), p_costo_unit);
  return json_build_object('stock', v_prod.stock + p_cantidad, 'costo_anterior', v_prod.costo,
                           'costo', coalesce(p_costo_unit, v_prod.costo), 'precio', v_prod.precio);
end $$;

-- Cambia sólo el precio de venta (ej. después de un ingreso con costo más alto). Sólo socios. Queda en Cambios.
create or replace function public.admin_precio_producto(p_producto uuid, p_precio int) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  if coalesce(p_precio, -1) < 0 then raise exception 'Poné un precio (0 o más).'; end if;
  update public.productos set precio = p_precio where id = p_producto;
  if not found then raise exception 'No encontramos ese producto.'; end if;
end $$;

-- Historial de costos de un producto, más nuevo primero (sólo socios):
-- cada ingreso de mercadería con costo, el stock inicial, y los cambios de costo hechos a mano en Editar.
create or replace function public.admin_historial_costos(p_producto uuid) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(x order by x.fecha desc) from (
    select m.creado_at fecha, m.costo_unit costo, m.motivo origen, m.cantidad, m.quien
      from public.movimientos_stock m
     where m.producto_id = p_producto and m.costo_unit is not null and m.motivo in ('ingreso', 'inicial')
    union all
    -- Costo cargado o cambiado en el formulario (los que vienen de un ingreso ya están arriba: misma transacción).
    select c.creado_at, case when c.operacion = 'alta' then (c.detalle ->> 'costo')::int
                             else (c.detalle -> 'costo' ->> 'despues')::int end, 'edicion', null, c.quien
      from public.cambios c
     where c.tabla = 'productos' and c.registro = p_producto::text and c.detalle ? 'costo'
       and case when c.operacion = 'alta' then c.detalle ->> 'costo' else c.detalle -> 'costo' ->> 'despues' end is not null
       and not exists (select 1 from public.movimientos_stock m
                        where m.producto_id = p_producto and m.creado_at = c.creado_at and m.costo_unit is not null)
  ) x), '[]');
end $$;

-- Registra una venta. p_items = [{producto_id, cantidad, precio_unit?}]  (precio_unit vacío = precio del producto)
-- p_cupon: código de descuento opcional · p_celular: de quien lo usa (clientes con límite por persona).
drop function if exists public.admin_vender(jsonb, text, text);
create or replace function public.admin_vender(p_items jsonb, p_metodo text, p_nota text default '',
                                               p_cupon text default null, p_celular text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  v_venta uuid;
  v_item jsonb;
  v_prod public.productos;
  v_cant int;
  v_precio int;
  v_total int := 0;
  v_lineas jsonb := '[]';
  v_descs jsonb;
  v_desc int;
  v_desc_total int := 0;
  v_cupon record;
  v_cod text := nullif(upper(regexp_replace(coalesce(p_cupon, ''), '\s', '', 'g')), '');
  v_al_costo boolean := false;
  v_costo int;
  n int := 0;
begin
  if p_metodo not in ('efectivo', 'transferencia', 'cuenta_socio') then raise exception 'Elegí efectivo o transferencia.'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Agregá al menos un producto.'; end if;
  if v_cod is not null then
    select cu.tipo = 'al_costo' into v_al_costo
      from public.cupon_codigos cc join public.cupones cu on cu.id = cc.cupon_id where cc.codigo = v_cod;
    v_al_costo := coalesce(v_al_costo, false);
    if v_al_costo then perform exigir_socio(); end if;
  end if;
  -- Consumo de socio: por transferencia o a su cuenta, nunca en efectivo. "A su cuenta" es sólo para eso.
  if v_al_costo and p_metodo = 'efectivo' then
    raise exception 'Los consumos de socio no se pagan en efectivo: elegí transferencia o cargarlo a tu cuenta.';
  end if;
  if not v_al_costo and p_metodo = 'cuenta_socio' then
    raise exception 'Cargar a la cuenta del socio es sólo para consumos de socio al costo.';
  end if;

  -- 1) Controla cada producto (precio, stock) y arma las líneas.
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_prod from public.productos where id = (v_item ->> 'producto_id')::uuid for update;
    if not found then raise exception 'Un producto ya no existe. Actualizá la página.'; end if;
    v_cant := (v_item ->> 'cantidad')::int;
    if coalesce(v_cant, 0) <= 0 then raise exception 'Cantidad inválida para %.', v_prod.nombre; end if;
    -- Al costo, el precio de venta es siempre el de lista (el descuento es la diferencia con el costo).
    v_precio := case when v_al_costo then v_prod.precio else coalesce(nullif(v_item ->> 'precio_unit', '')::int, v_prod.precio) end;
    if v_precio < 0 then raise exception 'Precio inválido para %.', v_prod.nombre; end if;
    if v_precio <> v_prod.precio and not es_socio() then
      raise exception 'Sólo un socio puede cambiar el precio de %.', v_prod.nombre;
    end if;
    if v_prod.controla_stock and v_prod.stock < v_cant then
      raise exception 'No alcanza el stock de % (quedan %).', v_prod.nombre, v_prod.stock;
    end if;
    v_lineas := v_lineas || jsonb_build_object('producto_id', v_prod.id, 'nombre', v_prod.nombre, 'rubro_id', v_prod.rubro_id,
                                               'rubro_padre', (select padre_id from public.rubros where id = v_prod.rubro_id),
                                               'cantidad', v_cant, 'precio', v_precio, 'costo', v_prod.costo);
  end loop;

  -- 2) Cupón: cuánto se descuenta en cada línea.
  if v_cod is not null then
    select * into v_cupon from cupon_controlar(v_cod, 'ventas', normalizar_celular(p_celular));
    if v_al_costo then
      v_descs := cupon_al_costo(v_cupon.id, cupon_persona(v_cupon.para, null), v_lineas) -> 'lineas';
    else
      v_descs := cupon_descuento_lineas(v_cupon.tipo, v_cupon.valor, v_cupon.tope, v_cupon.rubro_id, v_cupon.producto_id, v_lineas);
    end if;
  end if;

  insert into public.ventas (vendido_por, metodo, total, nota, cupon, consumo_socio)
  values (v_email, p_metodo, 0, coalesce(trim(p_nota), ''), v_cod, v_al_costo)
  returning id into v_venta;

  -- 3) Guarda las líneas y descuenta el stock.
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_prod from public.productos where id = (v_item ->> 'producto_id')::uuid;
    v_cant := (v_item ->> 'cantidad')::int;
    v_precio := (v_lineas -> n ->> 'precio')::int;
    v_desc := coalesce((v_descs ->> n)::int, 0);
    n := n + 1;
    -- Al costo, el costo de la línea es lo que pagó el socio: margen 0.
    v_costo := case when v_al_costo then v_precio - v_desc / v_cant else v_prod.costo end;

    insert into public.venta_items (venta_id, producto_id, nombre, cantidad, precio_unit, subtotal, costo_unit, descuento)
    values (v_venta, v_prod.id, v_prod.nombre, v_cant, v_precio, v_cant * v_precio - v_desc, v_costo, v_desc);
    v_total := v_total + v_cant * v_precio - v_desc;
    v_desc_total := v_desc_total + v_desc;

    if v_prod.controla_stock then
      update public.productos set stock = stock - v_cant where id = v_prod.id;
      insert into public.movimientos_stock (producto_id, cantidad, motivo, venta_id, quien)
      values (v_prod.id, -v_cant, 'venta', v_venta, v_email);
    end if;
  end loop;

  update public.ventas set total = v_total, descuento = v_desc_total where id = v_venta;
  if v_cod is not null then
    perform cupon_registrar_uso(v_cupon.id, v_cod, cupon_persona(v_cupon.para, p_celular), v_desc_total, null, v_venta);
  end if;
  return v_venta;
end $$;

-- Anula una venta y devuelve el stock (salvo que sea de la cuenta de un turno). Queda registrada (no se borra), y el uso del cupón queda anulado.
create or replace function public.admin_anular_venta(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio(); m record; v_cuenta uuid; v_reserva uuid;
begin
  update public.ventas set anulada_at = now(), anulada_por = v_email where id = p_id and anulada_at is null
  returning cuenta_id into v_cuenta;
  if not found then raise exception 'Esa venta ya estaba anulada.'; end if;
  -- Consumos de la cuenta de un turno: vuelven a "sin cobrar" y el stock no se devuelve (ya se consumieron).
  if v_cuenta is not null then
    select reserva_id into v_reserva from public.cuentas where id = v_cuenta;
    perform 1 from public.reservas where id = v_reserva for no key update;
    update public.movimientos_stock set venta_id = null where venta_id = p_id;
    update public.cuenta_items set venta_id = null where venta_id = p_id;
    perform cuenta_revisar(v_reserva);
    return;
  end if;
  for m in select producto_id, cantidad from public.movimientos_stock where venta_id = p_id and motivo = 'venta' loop
    update public.productos set stock = stock - m.cantidad where id = m.producto_id;
    insert into public.movimientos_stock (producto_id, cantidad, motivo, venta_id, quien, nota)
    values (m.producto_id, -m.cantidad, 'anulacion', p_id, v_email, 'Venta anulada');
  end loop;
  update public.cupon_usos set anulado_at = now(), anulado_por = v_email where venta_id = p_id and anulado_at is null;
end $$;

-- Ventas de un día (hora argentina), con sus productos.
create or replace function public.admin_ventas_dia(p_fecha date) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  return coalesce((
    select json_agg(jsonb_build_object(
             'id', v.id, 'creado_at', v.creado_at, 'vendido_por', v.vendido_por, 'metodo', v.metodo,
             'total', v.total, 'nota', v.nota, 'anulada_at', v.anulada_at, 'anulada_por', v.anulada_por,
             'descuento', v.descuento, 'cupon', v.cupon, 'consumo_socio', v.consumo_socio,
             'por_confirmar', v.verificacion = 'pendiente' and es_socio(),
             'items', (select json_agg(json_build_object('nombre', i.nombre, 'cantidad', i.cantidad,
                                                         'precio_unit', i.precio_unit, 'subtotal', i.subtotal))
                         from public.venta_items i where i.venta_id = v.id))
             || estado_correccion('cobro', v.vendido_por, v.metodo, v.verificacion, v.creado_at, v.anulada_at is not null)
             || jsonb_build_object('junto_con', cobro_junto_con(v.cobro_grupo, 'turno'),
                  'turno', (select r.nombre || ' · ' || to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI')
                              from public.cuentas c join public.reservas r on r.id = c.reserva_id where c.id = v.cuenta_id))
           order by v.creado_at desc)
      from public.ventas v
     where (v.creado_at at time zone 'America/Argentina/Buenos_Aires')::date = p_fecha), '[]');
end $$;

-- Movimientos de stock de un producto (los últimos 50).
create or replace function public.admin_movimientos(p_producto uuid) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(row_to_json(m) order by m.creado_at desc) from (
            select * from public.movimientos_stock where producto_id = p_producto
             order by creado_at desc limit 50) m), '[]');
end $$;

-- Resumen de ventas del mes.
create or replace function public.admin_resumen_ventas(p_anio int, p_mes int) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_desde timestamptz := instante_ar(make_date(p_anio, p_mes, 1), '00:00');
  v_hasta timestamptz := instante_ar((make_date(p_anio, p_mes, 1) + interval '1 month')::date, '00:00');
begin
  perform exigir_socio();
  return (
    with v as (select * from public.ventas where creado_at >= v_desde and creado_at < v_hasta and anulada_at is null)
    select json_build_object(
      'total',      coalesce((select sum(total) from v), 0),
      'cantidad',   (select count(*) from v),
      'por_metodo', coalesce((select json_object_agg(metodo, t) from (select metodo, sum(total) t from v group by metodo) x), '{}'),
      -- Por persona sólo el efectivo; las transferencias van a la cuenta del club.
      'por_socio',  coalesce((select json_agg(json_build_object('socio', vendido_por, 'total', t) order by t desc)
                                from (select vendido_por, sum(total) t from v where metodo = 'efectivo' group by vendido_por) x), '[]'),
      -- Por rubro y subrubro (subrubro vacío = productos cargados directo en el rubro).
      'por_rubro', coalesce((select json_agg(json_build_object('rubro', rubro, 'subrubro', subrubro, 'total', t)
                                             order by orden_rubro, rubro, subrubro nulls first) from (
                              select coalesce(pa.nombre, r.nombre, 'Sin rubro') rubro,
                                     case when pa.id is not null then r.nombre end subrubro,
                                     min(coalesce(pa.orden, r.orden, 999999)) orden_rubro, sum(i.subtotal) t
                                from v join public.venta_items i on i.venta_id = v.id
                                left join public.productos p on p.id = i.producto_id
                                left join public.rubros r on r.id = p.rubro_id
                                left join public.rubros pa on pa.id = r.padre_id
                               group by 1, 2) x), '[]'),
      'top',        coalesce((select json_agg(json_build_object('nombre', nombre, 'cantidad', c, 'total', t) order by c desc) from (
                                  select i.nombre, sum(i.cantidad) c, sum(i.subtotal) t
                                    from v join public.venta_items i on i.venta_id = v.id
                                   group by i.nombre order by sum(i.cantidad) desc limit 5) x), '[]'),
      -- Ganancia = ventas − costo, sólo sobre lo vendido que tiene costo cargado.
      'costo', coalesce((select sum(i.cantidad * i.costo_unit) from v join public.venta_items i on i.venta_id = v.id
                          where i.costo_unit is not null), 0),
      'ganancia', coalesce((select sum(i.subtotal - i.cantidad * i.costo_unit) from v join public.venta_items i on i.venta_id = v.id
                             where i.costo_unit is not null), 0),
      'vendido_sin_costo', coalesce((select sum(i.subtotal) from v join public.venta_items i on i.venta_id = v.id
                                      where i.costo_unit is null), 0),
      'valor_stock', coalesce((select sum(stock * costo) from public.productos
                                where activo and controla_stock and costo is not null and stock > 0), 0),
      'stock_bajo', coalesce((select json_agg(json_build_object('nombre', nombre, 'stock', stock) order by stock)
                                from public.productos where activo and controla_stock and stock <= stock_minimo), '[]')));
end $$;

grant execute on function public.admin_productos(), public.admin_guardar_producto(jsonb),
  public.admin_ingresar_mercaderia(uuid, int, int, text), public.admin_precio_producto(uuid, int), public.admin_historial_costos(uuid),
  public.admin_rubros(), public.admin_guardar_rubro(jsonb), public.admin_mover_rubro(uuid, int),
  public.admin_mover_stock(uuid, int, text, text), public.admin_vender(jsonb, text, text, text, text),
  public.admin_anular_venta(uuid), public.admin_ventas_dia(date), public.admin_movimientos(uuid),
  public.admin_resumen_ventas(int, int) to authenticated;
revoke execute on function public.admin_productos(), public.admin_guardar_producto(jsonb),
  public.admin_ingresar_mercaderia(uuid, int, int, text), public.admin_precio_producto(uuid, int), public.admin_historial_costos(uuid),
  public.admin_rubros(), public.admin_guardar_rubro(jsonb), public.admin_mover_rubro(uuid, int),
  public.rubro_ruta(uuid),
  public.admin_mover_stock(uuid, int, text, text), public.admin_vender(jsonb, text, text, text, text),
  public.admin_anular_venta(uuid), public.admin_ventas_dia(date), public.admin_movimientos(uuid),
  public.admin_resumen_ventas(int, int) from public, anon;


-- ---------------------------------------------------------------------
-- 11. DATOS PARA ESTADÍSTICAS: gastos, costos fijos, liquidaciones de caja,
--     historial de horarios y las definiciones únicas de "turno" y "caja".
-- ---------------------------------------------------------------------

-- Gastos del club. medio: caja (efectivo de la caja de pagado_por) | cuenta (cuenta del club) |
-- bolsillo (lo puso pagado_por de su bolsillo: queda a reintegrarle) | otro (gastos viejos)
create table if not exists public.gastos (
  id          uuid primary key default gen_random_uuid(),
  fecha       date not null default hoy_ar(),
  concepto    text not null,
  categoria   text not null,                    -- clave de categorias_gasto
  monto       int  not null check (monto > 0),
  medio       text not null default 'cuenta',   -- ver gastos_medio_check
  pagado_por  text not null default '',
  nota        text not null default '',
  creado_por  text not null default '',
  creado_at   timestamptz not null default now(),
  anulado_at  timestamptz,
  anulado_por text
);
create index if not exists gastos_fecha_idx on public.gastos (fecha);

-- Costos fijos mensuales por tramos: cada fila vale desde ese mes hasta que otra del mismo concepto la reemplace.
create table if not exists public.costos_fijos (
  id            uuid primary key default gen_random_uuid(),
  concepto      text not null,                  -- ej. "Alquiler del terreno"
  categoria     text not null default 'alquiler', -- clave de categorias_gasto
  monto         int  not null check (monto >= 0), -- 0 = deja de existir desde ese mes
  vigente_desde date not null,                  -- primer día del mes
  creado_por    text not null default '',
  creado_at     timestamptz not null default now(),
  check (extract(day from vigente_desde) = 1)
);
create unique index if not exists costos_fijos_tramo on public.costos_fijos (lower(concepto), vigente_desde);

-- Liquidaciones: alguien del equipo entrega el efectivo de su caja.
create table if not exists public.liquidaciones (
  id           uuid primary key default gen_random_uuid(),
  persona      text not null,                   -- quien entrega (email)
  monto        int  not null check (monto > 0),
  recibido_por text not null,                   -- socio que recibe / registra
  nota         text not null default '',
  creado_at    timestamptz not null default now(),
  anulado_at   timestamptz,
  anulado_por  text
);
-- Rendición del efectivo: a la cuenta del club o a un socio; queda pendiente hasta que un socio la confirma.
alter table public.liquidaciones add column if not exists destino text not null default 'cuenta';
alter table public.liquidaciones add column if not exists estado text not null default 'confirmada';
alter table public.liquidaciones add column if not exists confirmado_por text;
alter table public.liquidaciones add column if not exists confirmado_at timestamptz;
alter table public.liquidaciones add column if not exists creado_por text not null default '';
alter table public.liquidaciones drop constraint if exists liquidaciones_destino_check;
alter table public.liquidaciones add constraint liquidaciones_destino_check check (destino in ('cuenta', 'socio'));
alter table public.liquidaciones drop constraint if exists liquidaciones_estado_check;
alter table public.liquidaciones add constraint liquidaciones_estado_check check (estado in ('pendiente', 'confirmada'));

-- Categorías de gastos (editables por los socios), quién pagó y reintegros.
-- 1) Categorías de gastos ----------------------------------------------------------------------------
create table if not exists public.categorias_gasto (
  clave     text primary key check (clave ~ '^[a-z0-9_-]{1,40}$'),
  nombre    text not null check (trim(nombre) <> ''),
  orden     int  not null default 0,
  activo    boolean not null default true,
  creado_at timestamptz not null default now()
);
create unique index if not exists categorias_gasto_nombre on public.categorias_gasto (lower(nombre));
insert into public.categorias_gasto (clave, nombre, orden) values
  ('alquiler', 'Alquiler', 1), ('luz', 'Luz', 2), ('mantenimiento', 'Mantenimiento', 3), ('insumos', 'Insumos', 4), ('otros', 'Otros', 5)
on conflict (clave) do nothing;
-- Por las dudas, cualquier categoría que ya estuviera usada y no esté en la lista.
insert into public.categorias_gasto (clave, nombre, orden)
select c, initcap(c), 100 from (select categoria c from public.gastos union select categoria from public.costos_fijos) x
 where c ~ '^[a-z0-9_-]{1,40}$' and not exists (select 1 from public.categorias_gasto k where k.clave = x.c)
on conflict do nothing;

alter table public.gastos drop constraint if exists gastos_categoria_check;
alter table public.gastos drop constraint if exists gastos_categoria_fk;
alter table public.gastos add constraint gastos_categoria_fk foreign key (categoria) references public.categorias_gasto(clave) on update cascade;
alter table public.costos_fijos drop constraint if exists costos_fijos_categoria_check;
alter table public.costos_fijos drop constraint if exists costos_fijos_categoria_fk;
alter table public.costos_fijos add constraint costos_fijos_categoria_fk foreign key (categoria) references public.categorias_gasto(clave) on update cascade;

-- 2) Quién pagó y reintegros ----------------------------------------------------------------------
alter table public.gastos drop constraint if exists gastos_medio_check;
alter table public.gastos add constraint gastos_medio_check check (medio in ('caja', 'cuenta', 'bolsillo', 'otro'));
create index if not exists gastos_pagado_por_idx on public.gastos (pagado_por) where medio = 'bolsillo';

create table if not exists public.reintegros (
  id          uuid primary key default gen_random_uuid(),
  persona     text not null,                     -- a quién se le devuelve (email)
  monto       int  not null check (monto > 0),
  medio       text not null check (medio in ('cuenta', 'caja')),
  caja_de     text not null default '',          -- medio caja: de qué caja salió el efectivo
  nota        text not null default '',
  creado_por  text not null default '',
  creado_at   timestamptz not null default now(),
  anulado_at  timestamptz,
  anulado_por text,
  constraint reintegros_caja check (medio = 'cuenta' or caja_de <> '')
);
create index if not exists reintegros_persona_idx on public.reintegros (persona);

-- Seguridad: sólo socios leen las tablas; lo demás pasa por las funciones de abajo. Todo queda en Cambios.
revoke all on public.categorias_gasto, public.reintegros from anon;
do $$
declare t text;
begin
  foreach t in array array['categorias_gasto', 'reintegros'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists socios_todo on public.%I', t);
    execute format('create policy socios_todo on public.%I for all to authenticated using (public.es_socio()) with check (public.es_socio())', t);
    execute format('drop trigger if exists registrar_cambio on public.%I', t);
    execute format('create trigger registrar_cambio after insert or update or delete on public.%I
                    for each row execute function public.registrar_cambio()', t);
  end loop;
end $$;

-- Cuentas de los socios: pagos de lo que cargaron "a su cuenta" en el buffet (transferencia o compensación con reintegros).
create table if not exists public.pagos_cuenta_socio (
  id          uuid primary key default gen_random_uuid(),
  socio       text not null,                      -- email del socio que paga
  monto       int  not null check (monto > 0),
  medio       text not null check (medio in ('transferencia', 'compensacion')),
  nota        text not null default '',
  creado_por  text not null default '',
  creado_at   timestamptz not null default now(),
  anulado_at  timestamptz,
  anulado_por text
);
create index if not exists pagos_cuenta_socio_socio_idx on public.pagos_cuenta_socio (socio);

revoke all on public.pagos_cuenta_socio from anon;
alter table public.pagos_cuenta_socio enable row level security;
drop policy if exists socios_todo on public.pagos_cuenta_socio;
create policy socios_todo on public.pagos_cuenta_socio for all to authenticated using (public.es_socio()) with check (public.es_socio());
drop trigger if exists registrar_cambio on public.pagos_cuenta_socio;
create trigger registrar_cambio after insert or update or delete on public.pagos_cuenta_socio
  for each row execute function public.registrar_cambio();



-- Historial de la grilla de horarios, para calcular la ocupación de meses pasados con la grilla de ese momento.
create table if not exists public.horarios_historial (
  desde        date not null,
  dia          smallint not null check (dia between 0 and 6),
  abierto      boolean not null,
  apertura     time not null,
  cierre       time not null,
  duracion_min int not null,
  primary key (desde, dia)
);

create or replace function public.guardar_historial_horarios() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.horarios_historial where desde = hoy_ar();
  insert into public.horarios_historial (desde, dia, abierto, apertura, cierre, duracion_min)
  select hoy_ar(), h.dia, h.abierto, h.apertura, h.cierre, c.duracion_min
    from public.horarios h, public.configuracion c where c.id = 1;
  return null;
end $$;
drop trigger if exists historial_horarios on public.horarios;
create trigger historial_horarios after update on public.horarios
  for each statement execute function public.guardar_historial_horarios();
drop trigger if exists historial_duracion on public.configuracion;
create trigger historial_duracion after update of duracion_min on public.configuracion
  for each statement execute function public.guardar_historial_horarios();

-- Punto de partida del historial: la grilla actual vale "desde siempre".
insert into public.horarios_historial (desde, dia, abierto, apertura, cierre, duracion_min)
select date '2000-01-01', h.dia, h.abierto, h.apertura, h.cierre, c.duracion_min
  from public.horarios h, public.configuracion c
 where c.id = 1 and not exists (select 1 from public.horarios_historial);

-- Grilla de un día según el historial (sin mirar reservas): para contar turnos disponibles.
create or replace function public.grilla_historica(p_fecha date)
returns table (inicio timestamptz, hora text)
language sql stable security definer set search_path = public as $$
  with h as (
    select * from public.horarios_historial
     where dia = extract(dow from p_fecha) and desde <= p_fecha
     order by desde desc limit 1
  ), r as (
    select instante_ar(p_fecha, h.apertura) as abre,
           case when h.cierre <= h.apertura then instante_ar(p_fecha + 1, h.cierre)
                else instante_ar(p_fecha, h.cierre) end as cierra,
           make_interval(mins => h.duracion_min) as paso
      from h where h.abierto
  )
  select g, to_char(g at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI')
    from r, generate_series(r.abre, r.cierra - r.paso, r.paso) g
$$;

-- *** DEFINICIÓN ÚNICA DE TURNO PARA ESTADÍSTICAS ***
-- estado_est: confirmada (futura) | jugada (confirmada que ya terminó) | cancelada | no_presento | otro (pendiente/vencida)
-- alquilado:  confirmada o jugada (nunca cancelada ni no_presento). TODAS las métricas usan esta columna.
create or replace view public.v_turnos as
select r.id, r.codigo, r.tipo, r.inicio, r.fin,
       (r.inicio at time zone 'America/Argentina/Buenos_Aires')::date          as fecha,
       extract(dow from r.inicio at time zone 'America/Argentina/Buenos_Aires')::int as dow,
       to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI') as hora,
       round(extract(epoch from r.fin - r.inicio) / 60)::int                   as duracion_min,
       case when r.estado = 'cancelada' then 'cancelada'
            when r.estado = 'ausente' then 'no_presento'
            when r.estado = 'confirmada' and r.fin <= now() then 'jugada'
            when r.estado = 'confirmada' then 'confirmada'
            else 'otro' end                                                     as estado_est,
       (r.estado = 'confirmada')                                                as alquilado,
       coalesce(nullif(r.celular, ''), 'nombre:' || lower(trim(r.nombre)))      as cliente_id,
       r.nombre, r.celular, r.precio, r.sena, r.cobrado,
       case when r.precio = 0 or r.cobrado >= r.precio then 'pagado'
            when r.cobrado <= 0 then 'pendiente' else 'parcial' end              as estado_pago,
       r.motivo, r.creada_at, r.cancelada_at,
       case when r.cancelada_por = 'cliente' then 'cliente'
            when r.cancelada_por is not null then 'club' end                    as cancelada_por_tipo,
       extract(epoch from r.inicio - r.cancelada_at) / 3600                     as anticipacion_horas
  from public.reservas r
 where r.tipo in ('cliente', 'fijo', 'partido');

-- *** DEFINICIÓN ÚNICA DE CAJA (efectivo en manos de cada persona) ***
-- + cobros en efectivo de turnos y ventas · − devoluciones en efectivo · − gastos pagados con la caja · − liquidaciones
-- − reintegros pagados con el efectivo de la caja
create or replace view public.v_caja as
select p.cobrado_por as persona, p.monto, p.creado_at as fecha,
       case when p.monto > 0 then 'cobro_turno' else 'devolucion' end as concepto, p.id::text as ref
  from public.pagos p where p.metodo = 'efectivo' and p.anulado_at is null and p.cobrado_por <> ''
union all
select v.vendido_por, v.total, v.creado_at, 'venta', v.id::text
  from public.ventas v where v.metodo = 'efectivo' and v.anulada_at is null and v.total > 0
union all
select g.pagado_por, -g.monto, g.creado_at, 'gasto', g.id::text
  from public.gastos g where g.medio = 'caja' and g.anulado_at is null and g.pagado_por <> ''
union all
select l.persona, -l.monto, coalesce(l.confirmado_at, l.creado_at), 'liquidacion', l.id::text
  from public.liquidaciones l where l.anulado_at is null and l.estado = 'confirmada'
union all
-- Efectivo que un socio recibió de otro: pasa a su caja (después lo rinde a la cuenta).
select l.recibido_por, l.monto, coalesce(l.confirmado_at, l.creado_at), 'recibido', l.id::text
  from public.liquidaciones l where l.anulado_at is null and l.estado = 'confirmada' and l.destino = 'socio'
union all
select sf.quien, case when sf.tipo = 'cobro' then sf.monto else -sf.monto end, sf.creado_at, 'sena_fijo', sf.id::text
  from public.senas_fijos sf
 where sf.metodo = 'efectivo' and sf.tipo in ('cobro', 'devolucion') and sf.anulado_at is null and sf.quien <> ''
union all
select r.caja_de, -r.monto, r.creado_at, 'reintegro', r.id::text
  from public.reintegros r where r.medio = 'caja' and r.anulado_at is null;

-- Las vistas sólo se usan desde funciones (no se leen directo desde la web).
revoke all on public.v_turnos, public.v_caja from anon, authenticated;

-- Seguridad y registro de cambios de las tablas nuevas
grant select, insert, update, delete on public.gastos, public.costos_fijos, public.liquidaciones, public.horarios_historial to authenticated;
revoke all on public.gastos, public.costos_fijos, public.liquidaciones, public.horarios_historial from anon;
do $$
declare t text;
begin
  foreach t in array array['gastos','costos_fijos','liquidaciones','horarios_historial'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists socios_todo on public.%I', t);
    execute format('create policy socios_todo on public.%I for all to authenticated using (public.es_socio()) with check (public.es_socio())', t);
  end loop;
  foreach t in array array['gastos','costos_fijos','liquidaciones'] loop
    execute format('drop trigger if exists registrar_cambio on public.%I', t);
    execute format('create trigger registrar_cambio after insert or update or delete on public.%I
                    for each row execute function public.registrar_cambio()', t);
  end loop;
end $$;

-- Migración: motivo para cancelaciones y bloqueos que ya existían.
update public.reservas set motivo = case when cancelada_por = 'cliente' then 'cliente' else 'club' end
 where estado = 'cancelada' and tipo <> 'bloqueo' and motivo is null;
update public.reservas set motivo = case when nombre ilike '%lluv%' then 'lluvia'
                                         when nombre ilike '%torneo%' then 'torneo'
                                         when nombre ilike '%abierta%' then 'cancha_abierta'
                                         when nombre ilike '%socio%' then 'socios' else 'otro' end
 where tipo = 'bloqueo' and motivo is null;


-- ---------------------------------------------------------------------
-- 12. ESTADÍSTICAS Y REPORTES (sólo socios)
--     Todo se calcula acá con consultas agregadas. Rangos de fechas inclusive,
--     en hora argentina. "Alquilado" sale siempre de v_turnos.alquilado.
-- ---------------------------------------------------------------------

-- Estado de cada turno de la grilla en un rango: libre | alquilado | evento (torneo/cancha abierta) | bloqueado (lluvia/socios/otro)
create or replace function public.est_slots(p_desde date, p_hasta date)
returns table (fecha date, dow int, hora text, inicio timestamptz, estado text)
language sql stable security definer set search_path = public as $$
  with g as (
    select d::date as fecha, extract(dow from d)::int as dow, s.hora, s.inicio,
           s.inicio + make_interval(mins => (select duracion_min from public.horarios_historial h
                                               where h.dia = extract(dow from d) and h.desde <= d::date
                                               order by h.desde desc limit 1)) as fin
      from generate_series(p_desde, p_hasta, interval '1 day') d, lateral grilla_historica(d::date) s
  )
  select g.fecha, g.dow, g.hora, g.inicio,
         case
           when exists (select 1 from public.reservas b where b.tipo = 'bloqueo' and b.estado = 'confirmada'
                          and b.motivo in ('torneo', 'cancha_abierta')
                          and tstzrange(b.inicio, b.fin, '[)') && tstzrange(g.inicio, g.fin, '[)')) then 'evento'
           when exists (select 1 from public.reservas b where b.tipo = 'bloqueo' and b.estado = 'confirmada'
                          and tstzrange(b.inicio, b.fin, '[)') && tstzrange(g.inicio, g.fin, '[)')) then 'bloqueado'
           when exists (select 1 from public.v_turnos t where t.alquilado
                          and tstzrange(t.inicio, t.fin, '[)') && tstzrange(g.inicio, g.fin, '[)')) then 'alquilado'
           else 'libre'
         end
    from g
$$;
revoke execute on function public.est_slots(date, date) from public, anon, authenticated;

-- Uso de la cancha: ocupación total, por franja, por día, mapa de calor y horas muertas.
-- disponibles = turnos de la grilla − bloqueados (lluvia/socios/otro) · ocupados = alquilados + eventos
create or replace function public.est_uso(p_desde date, p_hasta date) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return (
    with s as (select * from est_slots(p_desde, p_hasta)),
    agg as (
      select count(*) filter (where estado <> 'bloqueado') as disponibles,
             count(*) filter (where estado in ('alquilado', 'evento')) as ocupados,
             count(*) filter (where estado = 'alquilado') as alquilados,
             count(*) filter (where estado = 'evento') as eventos,
             count(*) filter (where estado = 'bloqueado') as bloqueados
        from s)
    select json_build_object(
      'disponibles', agg.disponibles, 'ocupados', agg.ocupados, 'alquilados', agg.alquilados,
      'eventos', agg.eventos, 'bloqueados', agg.bloqueados,
      'ocupacion', case when agg.disponibles > 0 then round(agg.ocupados * 100.0 / agg.disponibles, 1) else 0 end,
      'no_presentados', (select count(*) from v_turnos where estado_est = 'no_presento' and fecha between p_desde and p_hasta),
      'bloqueos_por_motivo', coalesce((select json_object_agg(coalesce(motivo, 'otro'), n) from (
          select b.motivo, count(*) n from public.reservas b
           where b.tipo = 'bloqueo' and b.estado = 'confirmada'
             and (b.inicio at time zone 'America/Argentina/Buenos_Aires')::date between p_desde and p_hasta
           group by b.motivo) x), '{}'),
      'por_franja', coalesce((select json_agg(json_build_object('hora', hora, 'disponibles', d, 'ocupados', o,
                         'ocupacion', case when d > 0 then round(o * 100.0 / d, 1) else 0 end) order by hora) from (
          select hora, count(*) filter (where estado <> 'bloqueado') d,
                 count(*) filter (where estado in ('alquilado', 'evento')) o from s group by hora) x), '[]'),
      'por_dia', coalesce((select json_agg(json_build_object('dow', dow, 'disponibles', d, 'ocupados', o,
                         'ocupacion', case when d > 0 then round(o * 100.0 / d, 1) else 0 end) order by (dow + 6) % 7) from (
          select dow, count(*) filter (where estado <> 'bloqueado') d,
                 count(*) filter (where estado in ('alquilado', 'evento')) o from s group by dow) x), '[]'),
      'mapa_calor', coalesce((select json_agg(json_build_object('dow', dow, 'hora', hora, 'disponibles', d, 'ocupados', o,
                         'ocupacion', case when d > 0 then round(o * 100.0 / d, 1) else 0 end)) from (
          select dow, hora, count(*) filter (where estado <> 'bloqueado') d,
                 count(*) filter (where estado in ('alquilado', 'evento')) o from s group by dow, hora) x), '[]'),
      -- Horas muertas: día+horario con al menos 2 turnos disponibles en el período y menos de 20 % de ocupación.
      'horas_muertas', coalesce((select json_agg(json_build_object('dow', dow, 'hora', hora, 'disponibles', d, 'ocupados', o,
                         'ocupacion', round(o * 100.0 / d, 1)) order by o * 1.0 / d, (dow + 6) % 7, hora) from (
          select dow, hora, count(*) filter (where estado <> 'bloqueado') d,
                 count(*) filter (where estado in ('alquilado', 'evento')) o from s group by dow, hora) x
          where d >= 2 and o * 100.0 / d < 20), '[]'))
    from agg);
end $$;

-- Clientes del período (con actividad): turnos, cancelaciones, no presentados, gastado, último turno y deuda.
create or replace function public.est_clientes(p_desde date, p_hasta date) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return (
    with per as (
      select cliente_id,
             (array_agg(nombre order by inicio desc))[1] as nombre,
             (array_agg(celular order by inicio desc))[1] as celular,
             count(*) filter (where alquilado) as turnos,
             count(*) filter (where estado_est = 'cancelada') as cancelados,
             count(*) filter (where estado_est = 'no_presento') as no_presentados,
             coalesce(sum(cobrado) filter (where alquilado or estado_est in ('cancelada', 'no_presento')), 0) as gastado
        from v_turnos where fecha between p_desde and p_hasta and estado_est <> 'otro'
       group by cliente_id),
    hist as (
      select cliente_id,
             min(inicio) filter (where alquilado or estado_est = 'no_presento') as primer_turno,
             max(inicio) filter (where alquilado and inicio <= now()) as ultimo_turno,
             bool_or(alquilado and inicio > now()) as tiene_futuro,
             coalesce(sum(precio - cobrado) filter (where estado_est = 'jugada' and cobrado < precio), 0) as deuda
        from v_turnos group by cliente_id)
    select json_build_object(
      'clientes', coalesce((select json_agg(json_build_object(
          'cliente_id', per.cliente_id, 'nombre', per.nombre, 'celular', per.celular,
          'turnos', per.turnos, 'cancelados', per.cancelados, 'no_presentados', per.no_presentados,
          'pct_cancelacion', case when per.turnos + per.cancelados + per.no_presentados > 0
                                  then round(per.cancelados * 100.0 / (per.turnos + per.cancelados + per.no_presentados), 1) else 0 end,
          'gastado', per.gastado, 'ultimo_turno', hist.ultimo_turno, 'deuda', hist.deuda,
          'nuevo', (hist.primer_turno at time zone 'America/Argentina/Buenos_Aires')::date between p_desde and p_hasta)
          order by per.turnos desc, per.gastado desc)
        from per join hist using (cliente_id)), '[]'),
      'nuevos', (select count(*) from per join hist using (cliente_id)
                  where per.turnos + per.no_presentados > 0
                    and (hist.primer_turno at time zone 'America/Argentina/Buenos_Aires')::date between p_desde and p_hasta),
      'recurrentes', (select count(*) from per join hist using (cliente_id)
                  where per.turnos + per.no_presentados > 0
                    and (hist.primer_turno at time zone 'America/Argentina/Buenos_Aires')::date < p_desde),
      -- Dejaron de venir: último turno jugado hace 30 días o más y nada reservado a futuro.
      'dejaron_de_venir', coalesce((select json_agg(json_build_object('cliente_id', h.cliente_id, 'nombre', n.nombre,
                          'celular', n.celular, 'ultimo_turno', h.ultimo_turno, 'turnos', n.turnos) order by n.turnos desc, h.ultimo_turno desc)
          from hist h
          join lateral (select (array_agg(t.nombre order by t.inicio desc))[1] nombre,
                               (array_agg(t.celular order by t.inicio desc))[1] celular,
                               count(*) filter (where t.alquilado) turnos
                          from v_turnos t where t.cliente_id = h.cliente_id) n on true
         where h.ultimo_turno < now() - interval '30 days' and not coalesce(h.tiene_futuro, false)), '[]')));
end $$;

-- Ficha de un cliente: totales de siempre e historial.
create or replace function public.est_cliente(p_cliente text) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return (
    select json_build_object(
      'cliente_id', p_cliente,
      'nombre', (array_agg(nombre order by inicio desc))[1],
      'celular', (array_agg(celular order by inicio desc))[1],
      'turnos', count(*) filter (where alquilado),
      'jugados', count(*) filter (where estado_est = 'jugada'),
      'cancelados', count(*) filter (where estado_est = 'cancelada'),
      'no_presentados', count(*) filter (where estado_est = 'no_presento'),
      'gastado', coalesce(sum(cobrado) filter (where estado_est <> 'otro'), 0),
      'deuda', coalesce(sum(precio - cobrado) filter (where estado_est = 'jugada' and cobrado < precio), 0),
      'primer_turno', min(inicio) filter (where alquilado or estado_est = 'no_presento'),
      'ultimo_turno', max(inicio) filter (where alquilado and inicio <= now()),
      'historial', coalesce(json_agg(json_build_object('codigo', codigo, 'inicio', inicio, 'estado', estado_est,
                    'precio', precio, 'cobrado', cobrado, 'motivo', motivo, 'tipo', tipo) order by inicio desc)
                    filter (where estado_est <> 'otro'), '[]'))
    from v_turnos where cliente_id = p_cliente);
end $$;

-- Cancelaciones del período: por motivo, por anticipación, por quién, y plata perdida.
create or replace function public.est_cancelaciones(p_desde date, p_hasta date) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return (
    with t as (select * from v_turnos where fecha between p_desde and p_hasta and estado_est <> 'otro')
    select json_build_object(
      'reservas', count(*),
      'cancelaciones', count(*) filter (where estado_est = 'cancelada'),
      'pct_cancelacion', case when count(*) > 0 then round(count(*) filter (where estado_est = 'cancelada') * 100.0 / count(*), 1) else 0 end,
      'por_lluvia', count(*) filter (where estado_est = 'cancelada' and motivo = 'lluvia'),
      'sin_lluvia', count(*) filter (where estado_est = 'cancelada' and coalesce(motivo, '') <> 'lluvia'),
      'pct_sin_lluvia', case when count(*) > 0 then round(count(*) filter (where estado_est = 'cancelada' and coalesce(motivo, '') <> 'lluvia') * 100.0 / count(*), 1) else 0 end,
      'por_motivo', coalesce((select json_object_agg(coalesce(motivo, 'otro'), n) from (
          select motivo, count(*) n from t where estado_est = 'cancelada' group by motivo) x), '{}'),
      'por_quien', coalesce((select json_object_agg(coalesce(cancelada_por_tipo, 'club'), n) from (
          select cancelada_por_tipo, count(*) n from t where estado_est = 'cancelada' group by cancelada_por_tipo) x), '{}'),
      'menos_24h', count(*) filter (where estado_est = 'cancelada' and anticipacion_horas < 24),
      'mas_24h', count(*) filter (where estado_est = 'cancelada' and anticipacion_horas >= 24),
      'no_presentados', count(*) filter (where estado_est = 'no_presento'),
      -- Perdido = precio del turno menos lo que quedó cobrado (seña retenida).
      'perdido_cancelaciones', coalesce(sum(precio - greatest(cobrado, 0)) filter (where estado_est = 'cancelada' and coalesce(motivo, '') <> 'lluvia'), 0),
      'perdido_lluvia', coalesce(sum(precio - greatest(cobrado, 0)) filter (where estado_est = 'cancelada' and motivo = 'lluvia'), 0),
      'perdido_no_presentados', coalesce(sum(precio - greatest(cobrado, 0)) filter (where estado_est = 'no_presento'), 0),
      'retenido_no_presentados', coalesce(sum(greatest(cobrado, 0)) filter (where estado_est = 'no_presento'), 0))
    from t);
end $$;

-- Movimientos de plata (fecha de cobro): turnos (pagos, devoluciones en negativo) y ventas del buffet.
create or replace view public.v_movimientos as
select 'turno'::text as origen, p.reserva_id::text as ref, p.monto, p.metodo,
       (p.creado_at at time zone 'America/Argentina/Buenos_Aires')::date as fecha, p.cobrado_por as quien
  from public.pagos p where p.anulado_at is null
union all
select 'venta', v.id::text, v.total, v.metodo,
       (v.creado_at at time zone 'America/Argentina/Buenos_Aires')::date, v.vendido_por
  from public.ventas v where v.anulada_at is null and v.total > 0;
revoke all on public.v_movimientos from anon, authenticated;

-- Ingresos: por medio de pago (transferencia va a la cuenta, efectivo a la caja de quien cobró),
-- serie diaria / semanal (lunes a domingo) / mensual, por quién cobró, promedios, deudores y comprometido.
create or replace function public.est_ingresos(p_desde date, p_hasta date, p_agrupar text default 'dia') returns json
language plpgsql stable security definer set search_path = public as $$
declare v_dias int := p_hasta - p_desde + 1;
begin
  perform exigir_socio();
  if p_agrupar not in ('dia', 'semana', 'mes') then raise exception 'Agrupación inválida.'; end if;
  return (
    with m as (select * from v_movimientos where fecha between p_desde and p_hasta),
    tot as (
      select coalesce(sum(monto) filter (where origen = 'turno' and metodo = 'transferencia'), 0) as turnos_transferencia,
             coalesce(sum(monto) filter (where origen = 'turno' and metodo = 'efectivo'), 0) as turnos_efectivo,
             coalesce(sum(monto) filter (where origen = 'turno' and metodo = 'otro'), 0) as turnos_otro,
             coalesce(sum(monto) filter (where origen = 'turno' and metodo = 'sena_fijo'), 0) as turnos_sena_fijo,
             coalesce(sum(monto) filter (where origen = 'venta' and metodo = 'transferencia'), 0) as ventas_transferencia,
             coalesce(sum(monto) filter (where origen = 'venta' and metodo = 'efectivo'), 0) as ventas_efectivo,
             coalesce(sum(monto) filter (where origen = 'turno'), 0) as turnos,
             coalesce(sum(monto) filter (where origen = 'venta'), 0) as ventas,
             coalesce(sum(monto), 0) as total,
             count(distinct ref) filter (where origen = 'turno' and monto > 0) as reservas_cobradas,
             count(*) filter (where origen = 'venta') as cantidad_ventas
        from m),
    jug as (select count(*) as n, coalesce(sum(cobrado), 0) as cobrado
              from v_turnos where estado_est = 'jugada' and fecha between p_desde and p_hasta)
    select json_build_object(
      'turnos_transferencia', tot.turnos_transferencia, 'turnos_efectivo', tot.turnos_efectivo, 'turnos_otro', tot.turnos_otro,
      'turnos_sena_fijo', tot.turnos_sena_fijo,
      'ventas_transferencia', tot.ventas_transferencia, 'ventas_efectivo', tot.ventas_efectivo,
      'turnos', tot.turnos, 'ventas', tot.ventas, 'total', tot.total,
      'transferencia', tot.turnos_transferencia + tot.ventas_transferencia,
      'efectivo', tot.turnos_efectivo + tot.ventas_efectivo,
      'ticket_promedio', case when tot.reservas_cobradas > 0 then round(tot.turnos::numeric / tot.reservas_cobradas) else 0 end,
      'promedio_por_dia', round(tot.total::numeric / v_dias),
      'promedio_por_turno', case when jug.n > 0 then round(jug.cobrado::numeric / jug.n) else 0 end,
      'turnos_jugados', jug.n,
      'serie', coalesce((select json_agg(json_build_object('periodo', periodo, 'transferencia', tr, 'efectivo', ef,
                          'turnos', tu, 'ventas', ve, 'total', tt) order by periodo) from (
          select case p_agrupar when 'dia' then fecha
                                when 'semana' then date_trunc('week', fecha)::date
                                else date_trunc('month', fecha)::date end as periodo,
                 sum(monto) filter (where metodo = 'transferencia') tr, sum(monto) filter (where metodo = 'efectivo') ef,
                 sum(monto) filter (where origen = 'turno') tu, sum(monto) filter (where origen = 'venta') ve, sum(monto) tt
            from m group by 1) x), '[]'),
      -- Efectivo cobrado por cada persona (turnos y buffet). Las transferencias no se reparten: van todas a la cuenta del club.
      'por_quien', coalesce((select json_agg(json_build_object('quien', quien, 'nombre', coalesce(a.nombre, ''),
                          'efectivo', ef, 'turnos', tu, 'ventas', ve) order by ef desc) from (
          select quien, sum(monto) ef, sum(monto) filter (where origen = 'turno') tu, sum(monto) filter (where origen = 'venta') ve
            from m where metodo = 'efectivo' group by quien) x left join public.admins a on a.email = x.quien
          where x.ef <> 0), '[]'),
      'deudores', coalesce((select json_agg(json_build_object('cliente_id', cliente_id, 'nombre', nombre, 'celular', celular,
                          'inicio', inicio, 'precio', precio, 'cobrado', cobrado, 'falta', precio - cobrado) order by inicio)
          from v_turnos where estado_est = 'jugada' and cobrado < precio), '[]'),
      'deuda_total', (select coalesce(sum(precio - cobrado), 0) from v_turnos where estado_est = 'jugada' and cobrado < precio),
      'comprometido', (select json_build_object('turnos', count(*), 'total', coalesce(sum(precio), 0),
                          'cobrado', coalesce(sum(cobrado), 0), 'a_cobrar', coalesce(sum(precio - cobrado), 0))
                         from v_turnos where estado_est = 'confirmada'))
    from tot, jug);
end $$;

-- Caja: efectivo en manos de cada persona del equipo (de siempre, no depende del período).
create or replace function public.est_caja() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(json_build_object(
            'persona', x.persona, 'nombre', coalesce(a.nombre, ''), 'rol', coalesce(a.rol, ''),
            'cobros_turnos', x.cobros, 'ventas', x.ventas, 'devoluciones', x.devoluciones,
            'gastos', x.gastos, 'liquidado', x.liquidado, 'senas_fijos', x.senas_fijos, 'recibido', x.recibido,
            'reintegros', x.reintegros, 'saldo', x.saldo,
            'pendiente_confirmar', coalesce((select sum(l.monto) from public.liquidaciones l
                                              where l.persona = x.persona and l.estado = 'pendiente' and l.anulado_at is null), 0),
            'ultima_liquidacion', (select max(creado_at) from public.liquidaciones l where l.persona = x.persona and l.anulado_at is null))
          order by x.saldo desc)
    from (select persona,
                 coalesce(sum(monto) filter (where concepto = 'cobro_turno'), 0) cobros,
                 coalesce(sum(monto) filter (where concepto = 'venta'), 0) ventas,
                 coalesce(-sum(monto) filter (where concepto = 'devolucion'), 0) devoluciones,
                 coalesce(-sum(monto) filter (where concepto = 'gasto'), 0) gastos,
                 coalesce(-sum(monto) filter (where concepto = 'liquidacion'), 0) liquidado,
                 coalesce(sum(monto) filter (where concepto = 'sena_fijo'), 0) senas_fijos,
                 coalesce(sum(monto) filter (where concepto = 'recibido'), 0) recibido,
                 coalesce(-sum(monto) filter (where concepto = 'reintegro'), 0) reintegros,
                 sum(monto) saldo
            from v_caja group by persona) x
    left join public.admins a on a.email = x.persona), '[]');
end $$;

-- Lo que tiene en su caja quien está logueado (también para empleados).
create or replace function public.mi_caja() returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(monto), 0)::int from public.v_caja
   where persona = lower(coalesce(auth.jwt() ->> 'email', '')) and public.es_admin()
$$;

-- Liquidar: alguien entrega efectivo de su caja a un socio.
create or replace function public.admin_liquidar(p_persona text, p_monto int, p_nota text default '') returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  if coalesce(p_monto, 0) <= 0 then raise exception 'Poné un monto mayor a 0.'; end if;
  if lower(trim(p_persona)) = v_email then raise exception 'Para tu propio efectivo usá "Rendir" (arriba del panel).'; end if;
  -- El socio que lo registra recibió el efectivo: pasa a su caja hasta que lo rinda a la cuenta.
  insert into public.liquidaciones (persona, monto, recibido_por, nota, destino, estado, confirmado_por, confirmado_at, creado_por)
  values (lower(trim(p_persona)), p_monto, v_email, coalesce(trim(p_nota), ''), 'socio', 'confirmada', v_email, now(), v_email);
end $$;

create or replace function public.admin_anular_liquidacion(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  update public.liquidaciones set anulado_at = now(), anulado_por = v_email where id = p_id and anulado_at is null;
  if not found then raise exception 'Esa liquidación ya estaba anulada.'; end if;
end $$;

-- Costos fijos vigentes en un mes (último tramo de cada concepto con vigente_desde <= ese mes).
create or replace function public.costos_fijos_mes(p_mes date) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(monto), 0)::int from (
    select distinct on (lower(concepto)) monto from public.costos_fijos
     where vigente_desde <= date_trunc('month', p_mes)::date
     order by lower(concepto), vigente_desde desc) x
$$;

-- Resultado: ingresos − gastos por mes, gastos por categoría y punto de equilibrio.
-- Punto de equilibrio del mes de p_hasta: costos fijos del mes / precio promedio de los turnos jugados (últimos 90 días,
-- sin contar gratis; si no hay datos, el precio base). Turnos del mes = alquilados (jugados + confirmados a futuro).
create or replace function public.est_resultado(p_desde date, p_hasta date) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_mes date := date_trunc('month', p_hasta)::date;
  v_costos int;
  v_prom numeric;
  v_turnos_mes int;
  v_necesarios int;
begin
  perform exigir_socio();
  v_costos := costos_fijos_mes(v_mes);
  select avg(precio) into v_prom
    from v_turnos where estado_est = 'jugada' and precio > 0 and inicio >= now() - interval '90 days';
  v_prom := coalesce(v_prom, (select precio_base from public.configuracion where id = 1));
  select count(*) into v_turnos_mes from v_turnos where alquilado and date_trunc('month', fecha) = v_mes;
  v_necesarios := case when v_prom > 0 then ceil(v_costos / v_prom)::int else 0 end;
  return json_build_object(
    'meses', coalesce((select json_agg(json_build_object('mes', mes, 'ingresos', ing, 'turnos', tur, 'ventas', ven,
                         'gastos', gas, 'resultado', ing - gas, 'costos_fijos', costos_fijos_mes(mes)) order by mes) from (
        select mes,
               coalesce((select sum(monto) from v_movimientos where date_trunc('month', fecha) = mes), 0) ing,
               coalesce((select sum(monto) from v_movimientos where origen = 'turno' and date_trunc('month', fecha) = mes), 0) tur,
               coalesce((select sum(monto) from v_movimientos where origen = 'venta' and date_trunc('month', fecha) = mes), 0) ven,
               coalesce((select sum(monto) from public.gastos where anulado_at is null and date_trunc('month', fecha) = mes), 0) gas
          from (select g::date as mes from generate_series(date_trunc('month', p_desde), date_trunc('month', p_hasta), interval '1 month') g) meses) x), '[]'),
    'ingresos', (select coalesce(sum(monto), 0) from v_movimientos where fecha between p_desde and p_hasta),
    'gastos', (select coalesce(sum(monto), 0) from public.gastos where anulado_at is null and fecha between p_desde and p_hasta),
    'gastos_por_categoria', coalesce((select json_object_agg(categoria, total) from (
        select categoria, sum(monto) total from public.gastos
         where anulado_at is null and fecha between p_desde and p_hasta group by categoria) x), '{}'),
    'equilibrio', json_build_object('mes', v_mes, 'costos_fijos', v_costos, 'ingreso_promedio_turno', round(v_prom),
        'turnos_necesarios', v_necesarios, 'turnos_mes', v_turnos_mes, 'faltan', greatest(v_necesarios - v_turnos_mes, 0)));
end $$;

-- Tarjetas de arriba: período elegido y el anterior de igual duración, con variación %.
create or replace function public.est_resumen(p_desde date, p_hasta date) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_largo int := p_hasta - p_desde + 1;
  v_a date := p_desde - v_largo;
  v_b date := p_desde - 1;
  act json; ant json;
begin
  perform exigir_socio();
  select json_build_object(
    'ingresos', (select coalesce(sum(monto), 0) from v_movimientos where fecha between p_desde and p_hasta),
    'gastos', (select coalesce(sum(monto), 0) from public.gastos where anulado_at is null and fecha between p_desde and p_hasta),
    'turnos', (select count(*) from v_turnos where alquilado and fecha between p_desde and p_hasta),
    'cancelaciones', (select count(*) from v_turnos where estado_est = 'cancelada' and fecha between p_desde and p_hasta),
    'no_presentados', (select count(*) from v_turnos where estado_est = 'no_presento' and fecha between p_desde and p_hasta),
    'ocupacion', (est_uso(p_desde, p_hasta) ->> 'ocupacion')::numeric) into act;
  select json_build_object(
    'ingresos', (select coalesce(sum(monto), 0) from v_movimientos where fecha between v_a and v_b),
    'gastos', (select coalesce(sum(monto), 0) from public.gastos where anulado_at is null and fecha between v_a and v_b),
    'turnos', (select count(*) from v_turnos where alquilado and fecha between v_a and v_b),
    'cancelaciones', (select count(*) from v_turnos where estado_est = 'cancelada' and fecha between v_a and v_b),
    'no_presentados', (select count(*) from v_turnos where estado_est = 'no_presento' and fecha between v_a and v_b),
    'ocupacion', (est_uso(v_a, v_b) ->> 'ocupacion')::numeric) into ant;
  return json_build_object('desde', p_desde, 'hasta', p_hasta, 'anterior_desde', v_a, 'anterior_hasta', v_b,
    'actual', (act::jsonb || jsonb_build_object('resultado', (act ->> 'ingresos')::int - (act ->> 'gastos')::int))::json,
    'anterior', (ant::jsonb || jsonb_build_object('resultado', (ant ->> 'ingresos')::int - (ant ->> 'gastos')::int))::json,
    'mes', (select json_build_object('ingresos', coalesce(sum(monto), 0)) from v_movimientos
             where date_trunc('month', fecha) = date_trunc('month', hoy_ar())),
    'mes_gastos', (select coalesce(sum(monto), 0) from public.gastos where anulado_at is null
                    and date_trunc('month', fecha) = date_trunc('month', hoy_ar())));
end $$;

grant execute on function public.est_uso(date, date), public.est_clientes(date, date), public.est_cliente(text),
  public.est_cancelaciones(date, date), public.est_ingresos(date, date, text), public.est_caja(), public.mi_caja(),
  public.admin_liquidar(text, int, text), public.admin_anular_liquidacion(uuid), public.est_resultado(date, date),
  public.est_resumen(date, date) to authenticated;
revoke execute on function public.est_uso(date, date), public.est_clientes(date, date), public.est_cliente(text),
  public.est_cancelaciones(date, date), public.est_ingresos(date, date, text), public.est_caja(), public.mi_caja(),
  public.admin_liquidar(text, int, text), public.admin_anular_liquidacion(uuid), public.est_resultado(date, date),
  public.est_resumen(date, date), public.costos_fijos_mes(date) from public, anon;


-- ---------------------------------------------------------------------
-- 13. CARGA DE GASTOS, COSTOS FIJOS Y LIQUIDACIONES (sólo socios)
-- ---------------------------------------------------------------------
create or replace function public.admin_gastos(p_desde date, p_hasta date) returns json
language plpgsql stable security definer set search_path = public as $$
declare v_email text := exigir_admin(); v_socio boolean := es_socio();
begin
  return coalesce((select json_agg(json_build_object('id', g.id, 'fecha', g.fecha, 'concepto', g.concepto,
            'categoria', g.categoria, 'categoria_nombre', coalesce(k.nombre, g.categoria), 'monto', g.monto, 'medio', g.medio,
            'pagado_por', g.pagado_por, 'pagado_por_nombre', coalesce(a.nombre, ''), 'nota', g.nota,
            'creado_por', g.creado_por, 'creado_at', g.creado_at, 'anulado_at', g.anulado_at, 'anulado_por', g.anulado_por)
          order by g.fecha desc, g.creado_at desc)
    from public.gastos g
    left join public.admins a on a.email = g.pagado_por
    left join public.categorias_gasto k on k.clave = g.categoria
   where g.fecha between p_desde and p_hasta
     and (v_socio or g.creado_por = v_email or g.pagado_por = v_email)), '[]');
end $$;

-- Carga un gasto. p = {fecha, concepto, categoria (clave), monto, medio (caja|cuenta|bolsillo), pagado_por, nota}
--   caja: efectivo de la caja de pagado_por · cuenta: cuenta del club (sólo socios) · bolsillo: queda a reintegrarle.
-- Un empleado sólo carga con su caja o de su bolsillo, y sólo a su nombre.
drop function if exists public.admin_guardar_gasto(jsonb);
create or replace function public.admin_guardar_gasto(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  v_medio text := coalesce(nullif(p ->> 'medio', ''), 'caja');
  v_quien text := lower(trim(coalesce(nullif(p ->> 'pagado_por', ''), v_email)));
  v_cat text := coalesce(nullif(p ->> 'categoria', ''), 'otros');
  v_monto int := nullif(regexp_replace(coalesce(p ->> 'monto', ''), '\D', '', 'g'), '')::int;
  v_id uuid;
begin
  if coalesce(trim(p ->> 'concepto'), '') = '' then raise exception 'Poné un concepto.'; end if;
  if coalesce(v_monto, 0) <= 0 then raise exception 'Poné un monto mayor a 0.'; end if;
  if v_medio not in ('caja', 'cuenta', 'bolsillo') then raise exception 'Elegí quién pagó.'; end if;
  if not exists (select 1 from public.categorias_gasto where clave = v_cat and activo) then
    raise exception 'Elegí una categoría.';
  end if;
  if not es_socio() then
    if v_medio = 'cuenta' then raise exception 'Los gastos de la cuenta del club los carga un socio.'; end if;
    if v_quien <> v_email then raise exception 'Sólo un socio puede cargar un gasto a nombre de otro.'; end if;
  end if;
  if v_medio = 'cuenta' then v_quien := '';
  elsif not exists (select 1 from public.admins where email = v_quien) then
    raise exception 'Elegí a alguien del equipo.';
  end if;
  insert into public.gastos (fecha, concepto, categoria, monto, medio, pagado_por, nota, creado_por)
  values (coalesce(nullif(p ->> 'fecha', '')::date, hoy_ar()), trim(p ->> 'concepto'), v_cat, v_monto, v_medio, v_quien,
          coalesce(trim(p ->> 'nota'), ''), v_email)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.admin_anular_gasto(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio(); g public.gastos;
begin
  select * into g from public.gastos where id = p_id and anulado_at is null for update;
  if not found then raise exception 'Ese gasto ya estaba anulado.'; end if;
  if g.medio = 'bolsillo' and saldo_reintegro(g.pagado_por) < g.monto then
    raise exception 'A % ya se le reintegró este gasto: anulá primero el reintegro.',
      coalesce(nullif((select nombre from public.admins where email = g.pagado_por), ''), g.pagado_por);
  end if;
  update public.gastos set anulado_at = now(), anulado_por = v_email where id = p_id;
end $$;

create or replace function public.admin_costos_fijos() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return json_build_object(
    'tramos', coalesce((select json_agg(row_to_json(c) order by lower(c.concepto), c.vigente_desde desc) from public.costos_fijos c), '[]'),
    'total_mes', costos_fijos_mes(hoy_ar()),
    'total_mes_siguiente', costos_fijos_mes((date_trunc('month', hoy_ar()) + interval '1 month')::date));
end $$;

-- Nuevo tramo (o corrige el de ese mismo mes). p_desde: cualquier día del mes desde el que vale.
create or replace function public.admin_guardar_costo_fijo(p_concepto text, p_categoria text, p_monto int, p_desde date)
returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio(); v_mes date := date_trunc('month', p_desde)::date;
begin
  if coalesce(trim(p_concepto), '') = '' then raise exception 'Poné un concepto.'; end if;
  if coalesce(p_monto, -1) < 0 then raise exception 'El monto no puede ser negativo.'; end if;
  update public.costos_fijos set monto = p_monto, categoria = p_categoria
   where lower(concepto) = lower(trim(p_concepto)) and vigente_desde = v_mes;
  if not found then
    insert into public.costos_fijos (concepto, categoria, monto, vigente_desde, creado_por)
    values (trim(p_concepto), p_categoria, p_monto, v_mes, v_email);
  end if;
end $$;

create or replace function public.admin_borrar_costo_fijo(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
  delete from public.costos_fijos where id = p_id;
end $$;

create or replace function public.admin_liquidaciones() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(json_build_object('id', l.id, 'persona', l.persona, 'nombre', coalesce(a.nombre, ''),
            'monto', l.monto, 'recibido_por', l.recibido_por, 'recibido_nombre', coalesce(b.nombre, ''), 'nota', l.nota,
            'creado_at', l.creado_at, 'anulado_at', l.anulado_at, 'destino', l.destino, 'estado', l.estado,
            'confirmado_por', l.confirmado_por, 'confirmado_at', l.confirmado_at)
          order by l.creado_at desc)
    from (select * from public.liquidaciones order by (estado = 'pendiente' and anulado_at is null) desc, creado_at desc limit 50) l
    left join public.admins a on a.email = l.persona
    left join public.admins b on b.email = l.recibido_por), '[]');
end $$;

-- Reintegros, categorías de gastos, balance y equipo (ver Caja y gastos).
create or replace function public.saldo_reintegro(p_persona text) returns int
language sql stable security definer set search_path = public as $$
  select (coalesce((select sum(monto) from public.gastos
                     where medio = 'bolsillo' and pagado_por = p_persona and anulado_at is null), 0)
        - coalesce((select sum(monto) from public.reintegros where persona = p_persona and anulado_at is null), 0)
        - coalesce((select sum(monto) from public.pagos_cuenta_socio
                     where socio = p_persona and medio = 'compensacion' and anulado_at is null), 0))::int
$$;

create or replace function public.admin_reintegros() returns json
language plpgsql stable security definer set search_path = public as $$
declare v_email text := exigir_admin(); v_socio boolean := es_socio();
begin
  return json_build_object(
    'pendientes', coalesce((select json_agg(json_build_object('persona', x.persona, 'nombre', coalesce(a.nombre, ''),
                     'gastado', x.gastado, 'reintegrado', x.gastado - x.saldo, 'saldo', x.saldo,
                     'gastos', (select json_agg(json_build_object('id', g.id, 'fecha', g.fecha, 'concepto', g.concepto, 'monto', g.monto)
                                                order by g.fecha desc)
                                  from public.gastos g where g.medio = 'bolsillo' and g.pagado_por = x.persona and g.anulado_at is null))
                   order by x.saldo desc)
      from (select p persona,
                   coalesce((select sum(monto) from public.gastos where medio = 'bolsillo' and pagado_por = p and anulado_at is null), 0)::int gastado,
                   saldo_reintegro(p) saldo
              from (select distinct pagado_por p from public.gastos where medio = 'bolsillo') q) x
      left join public.admins a on a.email = x.persona
     where x.saldo > 0 and (v_socio or x.persona = v_email)), '[]'),
    'historial', coalesce((select json_agg(json_build_object('id', r.id, 'persona', r.persona, 'nombre', coalesce(a.nombre, ''),
                     'monto', r.monto, 'medio', r.medio, 'caja_de', r.caja_de, 'caja_nombre', coalesce(b.nombre, ''), 'nota', r.nota,
                     'creado_por', r.creado_por, 'creado_at', r.creado_at, 'anulado_at', r.anulado_at, 'anulado_por', r.anulado_por)
                   order by r.creado_at desc)
      from (select * from (
              select id, persona, monto, medio, caja_de, nota, creado_por, creado_at, anulado_at, anulado_por from public.reintegros
              union all
              select id, socio, monto, 'compensacion', '', nota, creado_por, creado_at, anulado_at, anulado_por
                from public.pagos_cuenta_socio where medio = 'compensacion') t
             where v_socio or t.persona = v_email order by t.creado_at desc limit 200) r
      left join public.admins a on a.email = r.persona
      left join public.admins b on b.email = r.caja_de), '[]'));
end $$;

create or replace function public.admin_reintegrar(p_persona text, p_monto int, p_medio text, p_caja text default null,
                                                   p_nota text default '') returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_persona text := lower(trim(coalesce(p_persona, '')));
  v_caja text := lower(trim(coalesce(p_caja, '')));
  v_saldo int;
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('reintegro:' || v_persona));
  v_saldo := saldo_reintegro(v_persona);
  if coalesce(p_monto, 0) <= 0 then raise exception 'Poné un monto mayor a 0.'; end if;
  if v_saldo <= 0 then raise exception 'No hay nada para reintegrarle.'; end if;
  if p_monto > v_saldo then raise exception 'Se le deben % : no se le puede reintegrar más.', '$' || v_saldo; end if;
  if p_medio not in ('cuenta', 'caja') then raise exception 'Elegí desde dónde se le paga.'; end if;
  if p_medio = 'caja' and not exists (select 1 from public.admins where email = v_caja) then
    raise exception 'Elegí de qué caja sale el efectivo.';
  end if;
  insert into public.reintegros (persona, monto, medio, caja_de, nota, creado_por)
  values (v_persona, p_monto, p_medio, case when p_medio = 'caja' then v_caja else '' end, coalesce(trim(p_nota), ''), v_email)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.admin_anular_reintegro(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  update public.reintegros set anulado_at = now(), anulado_por = v_email where id = p_id and anulado_at is null;
  if not found then raise exception 'Ese reintegro ya estaba anulado.'; end if;
end $$;

create or replace function public.admin_categorias_gasto() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  return coalesce((select json_agg(json_build_object('clave', k.clave, 'nombre', k.nombre, 'orden', k.orden, 'activo', k.activo,
            'usos', (select count(*) from public.gastos g where g.categoria = k.clave)
                    + (select count(*) from public.costos_fijos c where c.categoria = k.clave))
          order by k.orden, k.nombre) from public.categorias_gasto k), '[]');
end $$;

create or replace function public.admin_guardar_categoria_gasto(p jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_clave text := nullif(trim(coalesce(p ->> 'clave', '')), '');
  v_nombre text := regexp_replace(trim(coalesce(p ->> 'nombre', '')), '\s+', ' ', 'g');
  v_base text;
  n int := 1;
begin
  perform exigir_socio();
  if v_nombre = '' then raise exception 'Poné un nombre.'; end if;
  if length(v_nombre) > 40 then raise exception 'El nombre puede tener hasta 40 letras.'; end if;
  if exists (select 1 from public.categorias_gasto where lower(nombre) = lower(v_nombre) and clave is distinct from v_clave) then
    raise exception 'Ya hay una categoría "%".', v_nombre;
  end if;
  if v_clave is null then
    v_base := left(trim(both '-' from regexp_replace(lower(translate(v_nombre, 'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun')), '[^a-z0-9]+', '-', 'g')), 30);
    if v_base = '' then v_base := 'categoria'; end if;
    v_clave := v_base;
    while exists (select 1 from public.categorias_gasto where clave = v_clave) loop
      n := n + 1; v_clave := v_base || '-' || n;
    end loop;
    insert into public.categorias_gasto (clave, nombre, orden)
    values (v_clave, v_nombre, (select coalesce(max(orden), 0) + 1 from public.categorias_gasto));
  else
    update public.categorias_gasto set nombre = v_nombre, activo = coalesce((p ->> 'activo')::boolean, activo) where clave = v_clave;
    if not found then raise exception 'Esa categoría ya no existe. Actualizá la página.'; end if;
  end if;
  return v_clave;
end $$;

create or replace function public.admin_mover_categoria_gasto(p_clave text, p_dir int) returns void
language plpgsql security definer set search_path = public as $$
declare k public.categorias_gasto; o public.categorias_gasto;
begin
  perform exigir_socio();
  -- Primero se numeran en orden, así no hay empates.
  update public.categorias_gasto c set orden = x.n
    from (select clave, row_number() over (order by orden, nombre) n from public.categorias_gasto) x
   where x.clave = c.clave and c.orden is distinct from x.n;
  select * into k from public.categorias_gasto where clave = p_clave;
  if not found then raise exception 'Esa categoría ya no existe. Actualizá la página.'; end if;
  select * into o from public.categorias_gasto where orden = k.orden + sign(p_dir)::int;
  if not found then return; end if;
  update public.categorias_gasto set orden = o.orden where clave = k.clave;
  update public.categorias_gasto set orden = k.orden where clave = o.clave;
end $$;

create or replace function public.est_balance(p_mes date) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_mes date := date_trunc('month', p_mes)::date;
  v_fin date := (date_trunc('month', p_mes) + interval '1 month - 1 day')::date;
  v_inicio date;
  r_mes json; r_doce json; r_todo json;
begin
  perform exigir_socio();
  v_inicio := least(v_mes, (select min(fecha) from v_movimientos), (select min(fecha) from public.gastos where anulado_at is null));
  r_mes := est_resultado(v_mes, v_fin);
  r_doce := est_resultado((v_mes - interval '11 months')::date, v_fin);
  r_todo := est_resultado(v_inicio, v_fin);
  return json_build_object(
    'mes', v_mes,
    'ingresos', r_mes -> 'meses' -> 0 -> 'ingresos', 'turnos', r_mes -> 'meses' -> 0 -> 'turnos', 'ventas', r_mes -> 'meses' -> 0 -> 'ventas',
    'gastos', r_mes -> 'meses' -> 0 -> 'gastos', 'resultado', r_mes -> 'meses' -> 0 -> 'resultado',
    'gastos_por_categoria', coalesce((select json_agg(json_build_object('categoria', e.key, 'nombre', coalesce(k.nombre, e.key),
                                                                        'monto', e.value::int) order by e.value::int desc)
                                        from json_each_text(r_mes -> 'gastos_por_categoria') e
                                        left join public.categorias_gasto k on k.clave = e.key), '[]'),
    'acumulado', (r_todo ->> 'ingresos')::int - (r_todo ->> 'gastos')::int,
    'desde', v_inicio,
    'meses', r_doce -> 'meses');
end $$;

create or replace function public.admin_equipo() returns json
language plpgsql stable security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  return coalesce((select json_agg(json_build_object('email', email, 'nombre', nombre, 'rol', rol) order by nombre, email)
                     from public.admins where es_socio() or email = v_email), '[]');
end $$;


grant execute on function public.admin_gastos(date, date), public.admin_guardar_gasto(jsonb), public.admin_anular_gasto(uuid),
  public.admin_costos_fijos(), public.admin_guardar_costo_fijo(text, text, int, date), public.admin_borrar_costo_fijo(uuid),
  public.admin_liquidaciones() to authenticated;
revoke execute on function public.admin_gastos(date, date), public.admin_guardar_gasto(jsonb), public.admin_anular_gasto(uuid),
  public.admin_costos_fijos(), public.admin_guardar_costo_fijo(text, text, int, date), public.admin_borrar_costo_fijo(uuid),
  public.admin_liquidaciones() from public, anon;
grant execute on function public.mi_caja() to authenticated;


-- ---------------------------------------------------------------------
-- 14. CAMBIAR FECHA U HORA DE UNA RESERVA (sólo socios)
--     Mueve la misma reserva (cliente, código, link y cobros) a otro turno libre.
--     p_precio_nuevo = true usa el precio del nuevo horario; si no, mantiene el que tenía.
-- ---------------------------------------------------------------------
create or replace function public.admin_reprogramar(p_id uuid, p_nuevo_inicio timestamptz, p_precio_nuevo boolean default false)
returns json
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  r public.reservas;
  v_turno record;
begin
  select * into r from public.reservas where id = p_id;
  if not found or r.tipo = 'bloqueo' then raise exception 'No encontramos esa reserva.'; end if;
  if r.estado not in ('pendiente', 'confirmada') then raise exception 'Sólo se pueden mover reservas activas.'; end if;
  if r.inicio = p_nuevo_inicio then raise exception 'Elegí un horario distinto al actual.'; end if;
  if p_nuevo_inicio <= now() then raise exception 'El nuevo horario ya pasó.'; end if;

  select * into v_turno from turnos_del_dia((p_nuevo_inicio at time zone 'America/Argentina/Buenos_Aires')::date) t
   where t.inicio = p_nuevo_inicio;
  if not found then raise exception 'Ese horario no existe en la grilla.'; end if;
  if v_turno.estado <> 'libre' then raise exception 'Ese turno no está libre.'; end if;

  update public.reservas
     set inicio = v_turno.inicio,
         fin = v_turno.fin,
         inicio_original = coalesce(inicio_original, r.inicio),
         precio = case when p_precio_nuevo then greatest(v_turno.precio - descuento, 0) else precio end,
         sena = case when p_precio_nuevo then least(sena, greatest(v_turno.precio - descuento, 0)) else sena end
   where id = p_id;

  return json_build_object('codigo', r.codigo, 'nombre', r.nombre, 'celular', r.celular,
                           'inicio_anterior', r.inicio, 'inicio', v_turno.inicio,
                           'precio', case when p_precio_nuevo then greatest(v_turno.precio - r.descuento, 0) else r.precio end);
exception when exclusion_violation then
  raise exception 'Ese turno ya está ocupado.';
end $$;

grant execute on function public.admin_reprogramar(uuid, timestamptz, boolean) to authenticated;
revoke execute on function public.admin_reprogramar(uuid, timestamptz, boolean) from public, anon;


-- ---------------------------------------------------------------------
-- 15. PARTIDOS ("Falta 1")
--     Un jugador con cuenta arma un partido en un turno libre y comparte el link.
--     Se anotan de a uno hasta ser 4: ahí el turno queda confirmado.
--     El turno del partido es una reserva más (tipo 'partido'), así nunca se
--     pisa con otra reserva y aparece en la Agenda, las estadísticas y la caja.
--       · Buscando jugadores  = reserva 'pendiente' (vence partido_horas_limite antes
--                               de empezar: si no se completó, el turno se libera solo).
--       · Completo (4)        = reserva 'confirmada'.
--     Bajarse: siempre si faltan jugadores; si está completo, hasta
--     partido_horas_baja horas antes.
--     Después de jugar: cada uno califica el nivel de los otros 3 (nadie ve cómo
--     lo calificaron: sólo se muestra el nivel que resulta) y se carga el
--     resultado, que suma al ranking.
--     Preparado para "cancha abierta": partidos.tipo = 'cancha_abierta'.
-- ---------------------------------------------------------------------

alter table public.reservas drop constraint if exists reservas_tipo_check;
alter table public.reservas add constraint reservas_tipo_check
  check (tipo in ('cliente', 'fijo', 'bloqueo', 'partido'));

-- Perfil de jugador (uno por cuenta). nivel = categoría declarada: 1 = 1ra (la mejor) … 9 = 9na.
create table if not exists public.jugadores (
  user_id        uuid primary key,
  email          text not null default '',
  nombre         text not null check (length(nombre) between 2 and 60),
  celular        text not null default '',
  nivel          smallint not null check (nivel between 1 and 9),
  creado_at      timestamptz not null default now(),
  actualizado_at timestamptz not null default now()
);

-- Hombre o mujer: hace falta para los partidos mixtos (2 y 2), masculinos y femeninos.
alter table public.jugadores add column if not exists sexo text check (sexo in ('hombre', 'mujer'));

create table if not exists public.partidos (
  id               uuid primary key default gen_random_uuid(),
  codigo           text not null unique default substr(md5(gen_random_uuid()::text), 1, 8),  -- va en el link
  reserva_id       uuid not null unique references public.reservas(id) on delete cascade,
  tipo             text not null default 'partido' check (tipo in ('partido', 'cancha_abierta')),
  creado_por       uuid,                       -- jugador que lo armó (vacío = lo armó el club)
  creado_por_email text not null default '',
  nivel_min        smallint check (nivel_min between 1 and 9),   -- mejor categoría aceptada (vacío = sin límite)
  nivel_max        smallint check (nivel_max between 1 and 9),   -- peor categoría aceptada (vacío = sin límite)
  nota             text not null default '',
  sets             jsonb,                      -- resultado visto desde la pareja 1: [[6,4],[3,6],[10,8]]
  ganador          smallint check (ganador in (1, 2)),
  resultado_por    text,
  resultado_at     timestamptz,
  creado_at        timestamptz not null default now(),
  check (nivel_min is null or nivel_max is null or nivel_min <= nivel_max)
);
create index if not exists partidos_creado_por_idx on public.partidos (creado_por);
-- Indistinto, mixto, masculino o femenino (lo elige quien arma el partido; va en el mensaje del grupo).
alter table public.partidos add column if not exists genero text not null default 'indistinto';
alter table public.partidos alter column genero set default 'indistinto';
alter table public.partidos drop constraint if exists partidos_genero_check;
alter table public.partidos add constraint partidos_genero_check
  check (genero in ('indistinto', 'mixto', 'masculino', 'femenino'));

-- Anotados. equipo: 1 = pareja 1 (lugares 1 y 2), 2 = pareja 2 (lugares 3 y 4).
create table if not exists public.partido_jugadores (
  partido_id  uuid not null references public.partidos(id) on delete cascade,
  user_id     uuid not null references public.jugadores(user_id),
  equipo      smallint not null check (equipo in (1, 2)),
  anotado_por text not null default '',
  anotado_at  timestamptz not null default now(),
  primary key (partido_id, user_id)
);
create index if not exists partido_jugadores_user_idx on public.partido_jugadores (user_id);

-- Calificaciones de nivel entre compañeros. Son secretas: ninguna función las devuelve una por una.
create table if not exists public.calificaciones (
  partido_id uuid not null references public.partidos(id) on delete cascade,
  de_user    uuid not null,
  a_user     uuid not null,
  nivel      smallint not null check (nivel between 1 and 9),
  creado_at  timestamptz not null default now(),
  primary key (partido_id, de_user, a_user),
  check (de_user <> a_user)
);
create index if not exists calificaciones_a_idx on public.calificaciones (a_user, creado_at desc);

alter table public.jugadores         enable row level security;
alter table public.partidos          enable row level security;
alter table public.partido_jugadores enable row level security;
alter table public.calificaciones    enable row level security;   -- sin políticas: nadie las lee directo
do $$
declare t text;
begin
  foreach t in array array['jugadores','partidos','partido_jugadores'] loop
    execute format('drop policy if exists socios_todo on public.%I', t);
    execute format('create policy socios_todo on public.%I for all to authenticated using (public.es_socio()) with check (public.es_socio())', t);
  end loop;
  -- Registro de cambios (resultados, niveles corregidos, etc.)
  foreach t in array array['partidos','jugadores'] loop
    execute format('drop trigger if exists registrar_cambio on public.%I', t);
    execute format('create trigger registrar_cambio after insert or update or delete on public.%I
                    for each row execute function public.registrar_cambio()', t);
  end loop;
end $$;

-- "5" -> "5ta"
create or replace function public.nivel_texto(n int) returns text
language sql immutable as $$
  select case n when 1 then '1ra' when 2 then '2da' when 3 then '3ra' when 4 then '4ta' when 5 then '5ta'
                when 6 then '6ta' when 7 then '7ma' when 8 then '8va' when 9 then '9na' end
$$;

-- "Juan Pérez" -> "Juan P." (lo que ve el público)
create or replace function public.nombre_corto(p text) returns text
language sql immutable as $$
  select case when array_length(regexp_split_to_array(trim(p), '\s+'), 1) > 1
              then split_part(trim(p), ' ', 1) || ' ' || upper(left((regexp_split_to_array(trim(p), '\s+'))[2], 1)) || '.'
              else trim(p) end
$$;

-- Nivel según los compañeros: mediana de las últimas 20 calificaciones recibidas.
-- Hacen falta al menos 3 para que cuente; si no, vale el nivel declarado.
create or replace function public.nivel_verificado(p_user uuid) returns smallint
language sql stable security definer set search_path = public as $$
  select case when count(*) >= 3 then round(percentile_cont(0.5) within group (order by nivel))::smallint end
    from (select c.nivel from public.calificaciones c where c.a_user = p_user order by c.creado_at desc limit 20) x
$$;

-- Estado del partido, a partir de su reserva:
-- abierto (buscando jugadores) | confirmado | jugado | sin_completar | cancelado
create or replace function public.partido_estado(p_estado text, p_vence timestamptz, p_fin timestamptz) returns text
language sql stable as $$
  select case
    when p_estado = 'pendiente' and (p_vence is null or p_vence > now()) then 'abierto'
    when p_estado in ('pendiente', 'vencida') then 'sin_completar'
    when p_estado = 'confirmada' and p_fin > now() then 'confirmado'
    when p_estado = 'confirmada' then 'jugado'
    else 'cancelado' end
$$;

-- Datos de un partido. p_staff = true agrega nombre completo, celular y lo cobrado (sólo para el panel).
create or replace function public.partido_json(p_id uuid, p_staff boolean default false) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', p.id, 'codigo', p.codigo, 'tipo', p.tipo, 'reserva_id', r.id,
    'inicio', r.inicio, 'fin', r.fin,
    'estado', partido_estado(r.estado, r.vence_at, r.fin),
    'vence_at', case when r.estado = 'pendiente' then r.vence_at end,
    'precio', r.precio,
    'cobrado', case when p_staff then r.cobrado end,
    'nivel_min', p.nivel_min, 'nivel_max', p.nivel_max, 'nota', p.nota, 'genero', p.genero,
    'creado_por', p.creado_por,
    'sets', p.sets, 'ganador', p.ganador,
    'resultado_por', case when p_staff then p.resultado_por end,
    'jugadores', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', j.user_id,
               'nombre', case when p_staff then j.nombre else nombre_corto(j.nombre) end,
               'celular', case when p_staff then j.celular end,
               'nivel', coalesce(nivel_verificado(j.user_id), j.nivel),
               'verificado', nivel_verificado(j.user_id) is not null,
               'sexo', j.sexo,
               'equipo', pj.equipo,
               'creador', pj.user_id = p.creado_por)
             order by pj.anotado_at)
        from public.partido_jugadores pj join public.jugadores j on j.user_id = pj.user_id
       where pj.partido_id = p.id), '[]'::jsonb))
  from public.partidos p join public.reservas r on r.id = p.reserva_id
  where p.id = p_id
$$;

-- Después de cada alta o baja: 4 anotados = confirmado; si se baja uno, vuelve a buscar jugadores;
-- si un partido armado por un jugador queda vacío, se cancela y se libera el turno.
create or replace function public.sincronizar_partido(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  p public.partidos;
  r public.reservas;
  n int;
  v_vence timestamptz;
begin
  select * into p from public.partidos where id = p_id;
  select * into r from public.reservas where id = p.reserva_id;
  select count(*) into n from public.partido_jugadores where partido_id = p_id;

  if r.estado = 'pendiente' and r.vence_at > now() and n >= 4 then
    update public.reservas set estado = 'confirmada', vence_at = null, confirmada_at = now(),
                               confirmada_por = 'partido completo'
     where id = r.id;
  elsif r.estado = 'pendiente' and n = 0 and p.creado_por is not null then
    update public.reservas set estado = 'cancelada', cancelada_at = now(), cancelada_por = 'jugadores', motivo = 'cliente'
     where id = r.id;
  elsif r.estado = 'confirmada' and n < 4 and r.inicio > now() and r.confirmada_por = 'partido completo' then
    -- (si lo confirmó a mano alguien del club, queda confirmado aunque falte gente)
    select r.inicio - make_interval(hours => c.partido_horas_limite) into v_vence from public.configuracion c where c.id = 1;
    update public.reservas set estado = 'pendiente', confirmada_at = null, confirmada_por = null,
                               vence_at = case when v_vence > now() then v_vence else r.inicio end
     where id = r.id;
  end if;
end $$;

-- Controla que un jugador pueda entrar según el tipo de partido:
-- masculino = sólo hombres, femenino = sólo mujeres, mixto = 2 hombres y 2 mujeres, indistinto = cualquiera.
-- p_quien: 'vos' (el que se anota o arma) o el nombre del jugador (cuando lo anota el club).
create or replace function public.controlar_genero(p_genero text, p_partido uuid, p_sexo text, p_quien text) returns void
language plpgsql stable security definer set search_path = public as $$
declare n int;
begin
  if coalesce(p_genero, 'indistinto') = 'indistinto' then return; end if;
  if p_sexo is null then
    raise exception '%', case when p_quien = 'vos'
      then 'Para este partido hace falta saber si sos hombre o mujer: completalo en tu perfil de jugador.'
      else p_quien || ' no tiene cargado si es hombre o mujer: cargalo en Partidos → Jugadores.' end;
  end if;
  if p_genero = 'masculino' and p_sexo <> 'hombre' then raise exception 'Este partido es masculino.'; end if;
  if p_genero = 'femenino' and p_sexo <> 'mujer' then raise exception 'Este partido es femenino.'; end if;
  if p_genero = 'mixto' and p_partido is not null then
    select count(*) into n from public.partido_jugadores pj join public.jugadores j on j.user_id = pj.user_id
     where pj.partido_id = p_partido and j.sexo = p_sexo;
    if n >= 2 then
      raise exception 'Este partido es mixto y ya están los 2 lugares para %.', case p_sexo when 'hombre' then 'hombres' else 'mujeres' end;
    end if;
  end if;
end $$;

-- Crea el turno del partido. p_creador = jugador que lo arma (queda anotado) o null si lo arma el club.
drop function if exists public.crear_partido_interno(timestamptz, int, int, text, uuid, text);
create or replace function public.crear_partido_interno(p_inicio timestamptz, p_nivel_min int, p_nivel_max int,
                                                        p_nota text, p_creador uuid, p_quien text,
                                                        p_genero text default 'indistinto') returns text
language plpgsql security definer set search_path = public as $$
declare
  cfg      public.configuracion;
  yo       public.jugadores;
  v_fecha  date := (p_inicio at time zone 'America/Argentina/Buenos_Aires')::date;
  v_turno  record;
  v_min    smallint := least(p_nivel_min, p_nivel_max);
  v_max    smallint := greatest(p_nivel_min, p_nivel_max);
  v_nivel  smallint;
  v_vence  timestamptz;
  v_res    uuid;
  v_id     uuid;
  v_codigo text;
begin
  select * into cfg from public.configuracion where id = 1;
  perform vencer_pendientes();

  -- un solo límite: vale como "desde" o "hasta"
  if p_nivel_min is null or p_nivel_max is null then
    v_min := p_nivel_min; v_max := p_nivel_max;
  end if;
  if (v_min is not null and v_min not between 1 and 9) or (v_max is not null and v_max not between 1 and 9) then
    raise exception 'Las categorías van de 1ra a 9na.';
  end if;
  if length(coalesce(p_nota, '')) > 200 then raise exception 'La nota es muy larga (máximo 200 letras).'; end if;
  if coalesce(p_genero, 'indistinto') not in ('indistinto', 'mixto', 'masculino', 'femenino') then
    raise exception 'Elegí si el partido es indistinto, mixto, masculino o femenino.';
  end if;

  if p_creador is not null then
    if v_fecha < hoy_ar() or v_fecha > hoy_ar() + cfg.dias_anticipacion then
      raise exception 'Ese día todavía no se puede reservar.';
    end if;
    select * into yo from public.jugadores where user_id = p_creador;
    if not found then raise exception 'Completá tu perfil de jugador (nombre, celular y nivel) para armar un partido.'; end if;
    v_nivel := coalesce(nivel_verificado(yo.user_id), yo.nivel);
    if (v_min is not null and v_nivel < v_min) or (v_max is not null and v_nivel > v_max) then
      raise exception 'Tu categoría (%) tiene que estar dentro de las categorías del partido.', nivel_texto(v_nivel);
    end if;
    perform controlar_genero(coalesce(p_genero, 'indistinto'), null, yo.sexo, 'vos');
    if (select count(*) from public.partidos p join public.reservas r on r.id = p.reserva_id
         where p.creado_por = p_creador and r.estado = 'pendiente' and r.vence_at > now()) >= 2 then
      raise exception 'Ya tenés 2 partidos buscando jugadores. Esperá a que se completen antes de armar otro.';
    end if;
  end if;

  select * into v_turno from turnos_del_dia(v_fecha) t where t.inicio = p_inicio;
  if not found then raise exception 'Ese horario no existe. Actualizá la página y elegí de nuevo.'; end if;
  if v_turno.estado <> 'libre' then raise exception 'Uy, ese turno ya no está libre. Elegí otro.'; end if;

  v_vence := v_turno.inicio - make_interval(hours => cfg.partido_horas_limite);
  if v_vence <= now() then v_vence := v_turno.inicio; end if;

  insert into public.reservas (tipo, estado, inicio, fin, nombre, celular, precio, sena, vence_at, user_id, nota)
  values ('partido', 'pendiente', v_turno.inicio, v_turno.fin,
          case when p_creador is not null then 'Partido de ' || yo.nombre else 'Partido abierto' end,
          coalesce(yo.celular, ''), v_turno.precio, 0, v_vence, p_creador, trim(coalesce(p_nota, '')))
  returning id into v_res;

  insert into public.partidos (reserva_id, creado_por, creado_por_email, nivel_min, nivel_max, nota, genero)
  values (v_res, p_creador, coalesce(p_quien, ''), v_min, v_max, trim(coalesce(p_nota, '')), coalesce(p_genero, 'indistinto'))
  returning id, codigo into v_id, v_codigo;

  if p_creador is not null then
    insert into public.partido_jugadores (partido_id, user_id, equipo, anotado_por) values (v_id, p_creador, 1, 'creador');
  end if;
  return v_codigo;
exception when exclusion_violation then
  raise exception 'Uy, alguien reservó ese turno recién. Elegí otro.';
end $$;

-- Anota a un jugador. p_forzar = true (club): no controla categoría.
create or replace function public.agregar_jugador_interno(p_partido uuid, p_user uuid, p_equipo int,
                                                          p_forzar boolean, p_quien text) returns void
language plpgsql security definer set search_path = public as $$
declare
  p public.partidos;
  r public.reservas;
  j public.jugadores;
  n int;
  v_nivel smallint;
  v_eq smallint;
begin
  select * into p from public.partidos where id = p_partido for update;   -- de a uno: nunca 5 anotados
  if not found then raise exception 'No encontramos ese partido.'; end if;
  select * into r from public.reservas where id = p.reserva_id;
  select * into j from public.jugadores where user_id = p_user;
  if not found then raise exception 'Ese jugador no tiene perfil.'; end if;

  if r.inicio <= now() then raise exception 'Este partido ya empezó.'; end if;
  if not (r.estado = 'confirmada' or (r.estado = 'pendiente' and r.vence_at > now())) then
    raise exception 'Este partido ya no está disponible.';
  end if;
  if exists (select 1 from public.partido_jugadores where partido_id = p.id and user_id = p_user) then
    raise exception '%', case when p_forzar then j.nombre || ' ya está anotado en este partido.' else 'Ya estás anotado en este partido.' end;
  end if;
  select count(*) into n from public.partido_jugadores where partido_id = p.id;
  if n >= 4 then raise exception 'El partido ya está completo.'; end if;
  perform controlar_genero(p.genero, p.id, j.sexo, case when p_forzar then j.nombre else 'vos' end);

  if not p_forzar then
    v_nivel := coalesce(nivel_verificado(p_user), j.nivel);
    if (p.nivel_min is not null and v_nivel < p.nivel_min) or (p.nivel_max is not null and v_nivel > p.nivel_max) then
      raise exception 'Este partido es para % y tu categoría es %.',
        case when p.nivel_min is not null and p.nivel_max is not null then 'categorías de ' || nivel_texto(p.nivel_max) || ' a ' || nivel_texto(p.nivel_min)
             when p.nivel_min is not null then 'hasta ' || nivel_texto(p.nivel_min)
             else 'desde ' || nivel_texto(p.nivel_max) end,
        nivel_texto(v_nivel);
    end if;
  end if;

  if p_equipo is not null then
    if p_equipo not in (1, 2) then raise exception 'Elegí la pareja 1 o la 2.'; end if;
    if (select count(*) from public.partido_jugadores where partido_id = p.id and equipo = p_equipo) >= 2 then
      raise exception 'Esa pareja ya está completa. Elegí un lugar libre.';
    end if;
    v_eq := p_equipo;
  else
    v_eq := case when (select count(*) from public.partido_jugadores where partido_id = p.id and equipo = 1) < 2 then 1 else 2 end;
  end if;

  insert into public.partido_jugadores (partido_id, user_id, equipo, anotado_por) values (p.id, p_user, v_eq, coalesce(p_quien, ''));
  insert into public.eventos (tipo, reserva_id, datos)
  values ('partido_anotado', r.id, jsonb_build_object('codigo', p.codigo, 'nombre', j.nombre, 'celular', j.celular,
                                                      'inicio', r.inicio, 'anotados', n + 1));
  perform sincronizar_partido(p.id);
end $$;

create or replace function public.quitar_jugador_interno(p_partido uuid, p_user uuid, p_quien text) returns void
language plpgsql security definer set search_path = public as $$
declare
  p public.partidos;
  r public.reservas;
  j public.jugadores;
  n int;
begin
  select * into p from public.partidos where id = p_partido for update;
  select * into r from public.reservas where id = p.reserva_id;
  select * into j from public.jugadores where user_id = p_user;
  delete from public.partido_jugadores where partido_id = p_partido and user_id = p_user;
  if not found then raise exception 'Ese jugador no está anotado en este partido.'; end if;
  select count(*) into n from public.partido_jugadores where partido_id = p_partido;
  insert into public.eventos (tipo, reserva_id, datos)
  values ('partido_baja', r.id, jsonb_build_object('codigo', p.codigo, 'nombre', j.nombre, 'celular', j.celular,
                                                   'inicio', r.inicio, 'anotados', n, 'quien', p_quien));
  perform sincronizar_partido(p_partido);
end $$;


-- ----- Jugadores (con cuenta) -----

-- Perfil de quien está logueado. Si no existe y al crear la cuenta cargó nombre, celular y nivel, se crea solo.
create or replace function public.mi_perfil() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  m jsonb := coalesce(auth.jwt() -> 'user_metadata', '{}');
  v_nombre text;
  v_cel text;
begin
  if v_uid is null then return null; end if;
  if not exists (select 1 from public.jugadores where user_id = v_uid) then
    v_nombre := trim(regexp_replace(coalesce(m ->> 'nombre', m ->> 'full_name', m ->> 'name', ''), '\s+', ' ', 'g'));
    v_cel := normalizar_celular(m ->> 'celular');
    if length(v_nombre) between 2 and 60 and length(v_cel) = 10 and coalesce(m ->> 'nivel', '') ~ '^[1-9]$' then
      insert into public.jugadores (user_id, email, nombre, celular, nivel, sexo)
      values (v_uid, lower(coalesce(auth.jwt() ->> 'email', '')), v_nombre, v_cel, (m ->> 'nivel')::smallint,
              case when m ->> 'sexo' in ('hombre', 'mujer') then m ->> 'sexo' end)
      on conflict (user_id) do nothing;
    end if;
  end if;
  return (select jsonb_build_object(
            'user_id', j.user_id, 'nombre', j.nombre, 'celular', j.celular, 'nivel', j.nivel, 'sexo', j.sexo,
            'nivel_verificado', nivel_verificado(j.user_id),
            'calificaciones', (select count(*) from public.calificaciones c where c.a_user = j.user_id))
            from public.jugadores j where j.user_id = v_uid);
end $$;

drop function if exists public.guardar_perfil(text, text, int);
-- p_sexo: 'hombre' o 'mujer'; vacío = deja el que tenía.
create or replace function public.guardar_perfil(p_nombre text, p_celular text, p_nivel int, p_sexo text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_nombre text := trim(regexp_replace(coalesce(p_nombre, ''), '\s+', ' ', 'g'));
  v_cel text := normalizar_celular(p_celular);
begin
  if v_uid is null then raise exception 'Ingresá con tu cuenta.'; end if;
  if length(v_nombre) < 2 or length(v_nombre) > 60 then raise exception 'Poné tu nombre y apellido.'; end if;
  if length(v_cel) <> 10 then raise exception 'Revisá el celular: tiene que tener característica y número, ej. 11 7658-5684.'; end if;
  if p_nivel is null or p_nivel not between 1 and 9 then raise exception 'Elegí tu categoría (de 9na a 1ra).'; end if;
  if p_sexo is not null and p_sexo not in ('hombre', 'mujer') then raise exception 'Elegí hombre o mujer.'; end if;
  insert into public.jugadores (user_id, email, nombre, celular, nivel, sexo)
  values (v_uid, lower(coalesce(auth.jwt() ->> 'email', '')), v_nombre, v_cel, p_nivel, p_sexo)
  on conflict (user_id) do update
    set email = excluded.email, nombre = excluded.nombre, celular = excluded.celular,
        nivel = excluded.nivel, sexo = coalesce(excluded.sexo, jugadores.sexo), actualizado_at = now()
    where (jugadores.email, jugadores.nombre, jugadores.celular, jugadores.nivel, jugadores.sexo)
          is distinct from (excluded.email, excluded.nombre, excluded.celular, excluded.nivel, coalesce(excluded.sexo, jugadores.sexo));
  return mi_perfil();
end $$;

-- Un partido por su código (lo que se comparte). Cualquiera lo puede ver; si está logueado, dice qué puede hacer.
create or replace function public.ver_partido(p_codigo text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  p public.partidos;
  r public.reservas;
  cfg public.configuracion;
  v jsonb;
  n int;
  v_activo boolean;
  v_soy boolean;
  v_admin boolean := es_admin();
begin
  select * into p from public.partidos where codigo = lower(trim(p_codigo));
  if not found then return null; end if;
  select * into r from public.reservas where id = p.reserva_id;
  select * into cfg from public.configuracion where id = 1;
  v := partido_json(p.id, false);
  n := jsonb_array_length(v -> 'jugadores');
  v_activo := r.inicio > now() and (r.estado = 'confirmada' or (r.estado = 'pendiente' and r.vence_at > now()));
  v_soy := v_uid is not null and exists (select 1 from public.partido_jugadores where partido_id = p.id and user_id = v_uid);

  v := v || jsonb_build_object(
    'hay_lugar', v_activo and n < 4,
    'horas_baja', cfg.partido_horas_baja,
    'grupo_whatsapp', cfg.grupo_whatsapp);

  if v_uid is not null then
    v := v || jsonb_build_object('yo', jsonb_build_object(
      'user_id', v_uid,
      'jugador', v_soy,
      'perfil', exists (select 1 from public.jugadores where user_id = v_uid),
      'admin', v_admin,
      'puede_anotarse', not v_soy and v_activo and n < 4,
      'puede_bajarse', v_soy and v_activo and (n < 4 or r.inicio - now() >= make_interval(hours => cfg.partido_horas_baja)),
      'puede_calificar', v_soy and r.estado = 'confirmada' and r.fin <= now() and now() <= r.fin + interval '7 days',
      'calificaciones', coalesce((select jsonb_object_agg(c.a_user, c.nivel) from public.calificaciones c
                                   where c.partido_id = p.id and c.de_user = v_uid), '{}'),
      'puede_cargar_resultado', (v_soy or v_admin) and r.estado = 'confirmada' and r.inicio <= now() and n = 4
                                and (v_admin or now() <= r.fin + interval '7 days')));
  end if;
  return v;
end $$;

-- Partidos que buscan jugadores (próximos, con lugar).
create or replace function public.partidos_abiertos() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(partido_json(p.id, false) order by r.inicio), '[]')
    from public.partidos p join public.reservas r on r.id = p.reserva_id
   where r.inicio > now()
     and (r.estado = 'confirmada' or (r.estado = 'pendiente' and r.vence_at > now()))
     and (select count(*) from public.partido_jugadores pj where pj.partido_id = p.id) < 4
$$;

-- Partidos de quien está logueado (los últimos 50). pendiente_calificar = ya jugó y no calificó a todos.
create or replace function public.mis_partidos() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(partido_json(p.id, false) || jsonb_build_object(
           'pendiente_calificar',
             r.estado = 'confirmada' and r.fin <= now() and now() <= r.fin + interval '7 days'
             and (select count(*) from public.calificaciones c where c.partido_id = p.id and c.de_user = auth.uid())
                 < (select count(*) - 1 from public.partido_jugadores x where x.partido_id = p.id))
         order by r.inicio desc), '[]')
    from (select pj.partido_id from public.partido_jugadores pj where pj.user_id = auth.uid()) mine
    join public.partidos p on p.id = mine.partido_id
    join public.reservas r on r.id = p.reserva_id
   where auth.uid() is not null
     and r.inicio > now() - interval '120 days'
$$;

drop function if exists public.crear_partido(timestamptz, int, int, text);
create or replace function public.crear_partido(p_inicio timestamptz, p_nivel_min int default null,
                                                p_nivel_max int default null, p_nota text default '',
                                                p_genero text default 'indistinto') returns text
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Ingresá con tu cuenta para armar un partido.'; end if;
  return crear_partido_interno(p_inicio, p_nivel_min, p_nivel_max, p_nota, auth.uid(), lower(coalesce(auth.jwt() ->> 'email', '')), p_genero);
end $$;

create or replace function public.anotarse_partido(p_codigo text, p_equipo int default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'Ingresá con tu cuenta para anotarte.'; end if;
  if not exists (select 1 from public.jugadores where user_id = auth.uid()) then
    raise exception 'Completá tu perfil de jugador (nombre, celular y nivel) para anotarte.';
  end if;
  select id into v_id from public.partidos where codigo = lower(trim(p_codigo));
  if not found then raise exception 'No encontramos ese partido.'; end if;
  perform agregar_jugador_interno(v_id, auth.uid(), p_equipo, false, 'jugador');
  return ver_partido(p_codigo);
end $$;

-- Bajarse: siempre si el partido no está completo; si ya son 4, hasta partido_horas_baja horas antes.
create or replace function public.bajarse_partido(p_codigo text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  p public.partidos;
  r public.reservas;
  n int;
  v_horas int;
begin
  if auth.uid() is null then raise exception 'Ingresá con tu cuenta.'; end if;
  select * into p from public.partidos where codigo = lower(trim(p_codigo)) for update;
  if not found then raise exception 'No encontramos ese partido.'; end if;
  select * into r from public.reservas where id = p.reserva_id;
  if not exists (select 1 from public.partido_jugadores where partido_id = p.id and user_id = auth.uid()) then
    raise exception 'No estás anotado en este partido.';
  end if;
  if r.inicio <= now() then raise exception 'El partido ya empezó.'; end if;
  if r.estado not in ('pendiente', 'confirmada') then raise exception 'Este partido ya no está activo.'; end if;
  select count(*) into n from public.partido_jugadores where partido_id = p.id;
  select partido_horas_baja into v_horas from public.configuracion where id = 1;
  if n >= 4 and r.inicio - now() < make_interval(hours => v_horas) then
    raise exception 'El partido está completo y faltan menos de % horas: ya no te podés bajar. Conseguí un reemplazo o avisale al club.', v_horas;
  end if;
  perform quitar_jugador_interno(p.id, auth.uid(), 'jugador');
  return ver_partido(p_codigo);
end $$;

-- Calificar el nivel de los compañeros (hasta 7 días después). p_califs = [{user_id, nivel}, ...]
-- Se puede cambiar la calificación dentro del plazo. Nadie ve cómo lo calificaron.
create or replace function public.calificar_jugadores(p_codigo text, p_califs jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  p public.partidos;
  r public.reservas;
  c jsonb;
  v_a uuid;
  v_nivel int;
  n int := 0;
begin
  if v_uid is null then raise exception 'Ingresá con tu cuenta.'; end if;
  select * into p from public.partidos where codigo = lower(trim(p_codigo));
  if not found then raise exception 'No encontramos ese partido.'; end if;
  select * into r from public.reservas where id = p.reserva_id;
  if not exists (select 1 from public.partido_jugadores where partido_id = p.id and user_id = v_uid) then
    raise exception 'Sólo califican los que jugaron este partido.';
  end if;
  if r.estado <> 'confirmada' or r.fin > now() then raise exception 'Se califica cuando termina el partido.'; end if;
  if now() > r.fin + interval '7 days' then raise exception 'Pasó más de una semana: ya no se puede calificar este partido.'; end if;
  if jsonb_typeof(p_califs) <> 'array' then raise exception 'Calificaciones inválidas.'; end if;

  for c in select * from jsonb_array_elements(p_califs) loop
    v_a := (c ->> 'user_id')::uuid;
    v_nivel := (c ->> 'nivel')::int;
    if v_a = v_uid then raise exception 'No te podés calificar a vos mismo.'; end if;
    if not exists (select 1 from public.partido_jugadores where partido_id = p.id and user_id = v_a) then
      raise exception 'Ese jugador no estuvo en este partido.';
    end if;
    if v_nivel is null or v_nivel not between 1 and 9 then raise exception 'Las categorías van de 1ra a 9na.'; end if;
    insert into public.calificaciones (partido_id, de_user, a_user, nivel) values (p.id, v_uid, v_a, v_nivel)
    on conflict (partido_id, de_user, a_user) do update set nivel = excluded.nivel, creado_at = now();
    n := n + 1;
  end loop;
  return n;
end $$;

-- Resultado. p_sets = [[6,4],[3,6],[10,8]] (games de la pareja 1 primero).
-- p_pareja1 = los 2 jugadores de la pareja 1 (si jugaron distinto a como se anotaron).
-- Lo cargan los jugadores (hasta 7 días después) o el club (siempre). Se puede corregir.
create or replace function public.cargar_resultado(p_codigo text, p_sets jsonb, p_pareja1 uuid[] default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_admin boolean := es_admin();
  p public.partidos;
  r public.reservas;
  s jsonb;
  a int; b int;
  g1 int := 0; g2 int := 0;
begin
  select * into p from public.partidos where codigo = lower(trim(p_codigo)) for update;
  if not found then raise exception 'No encontramos ese partido.'; end if;
  select * into r from public.reservas where id = p.reserva_id;
  if not v_admin and (v_uid is null or not exists (
       select 1 from public.partido_jugadores where partido_id = p.id and user_id = v_uid)) then
    raise exception 'Sólo los jugadores del partido o el club pueden cargar el resultado.';
  end if;
  if r.estado <> 'confirmada' then raise exception 'Este partido no se jugó (se canceló o no se completó).'; end if;
  if r.inicio > now() then raise exception 'El partido todavía no empezó.'; end if;
  if not v_admin and now() > r.fin + interval '7 days' then
    raise exception 'Pasó más de una semana: pedile al club que cargue el resultado.';
  end if;
  if (select count(*) from public.partido_jugadores where partido_id = p.id) <> 4 then
    raise exception 'Para cargar el resultado tienen que estar los 4 jugadores anotados.';
  end if;

  if p_pareja1 is not null then
    if coalesce(array_length(p_pareja1, 1), 0) <> 2 or p_pareja1[1] = p_pareja1[2]
       or (select count(*) from public.partido_jugadores where partido_id = p.id and user_id = any (p_pareja1)) <> 2 then
      raise exception 'Elegí los 2 jugadores de la pareja 1.';
    end if;
    update public.partido_jugadores set equipo = case when user_id = any (p_pareja1) then 1 else 2 end
     where partido_id = p.id;
  end if;
  if (select count(*) from public.partido_jugadores where partido_id = p.id and equipo = 1) <> 2 then
    raise exception 'Cada pareja tiene que tener 2 jugadores.';
  end if;

  if jsonb_typeof(p_sets) <> 'array' or jsonb_array_length(p_sets) not between 1 and 3 then
    raise exception 'Cargá de 1 a 3 sets.';
  end if;
  for s in select * from jsonb_array_elements(p_sets) loop
    if jsonb_typeof(s) <> 'array' or jsonb_array_length(s) <> 2 then raise exception 'Cada set tiene que tener los games de las dos parejas.'; end if;
    a := (s ->> 0)::int; b := (s ->> 1)::int;
    if a is null or b is null or a < 0 or b < 0 or a > 99 or b > 99 then raise exception 'Revisá los games de cada set.'; end if;
    if a = b then raise exception 'Un set no puede terminar empatado (%-%).', a, b; end if;
    if a > b then g1 := g1 + 1; else g2 := g2 + 1; end if;
  end loop;
  if g1 = g2 then raise exception 'El resultado tiene que tener un ganador: cargá el set que define.'; end if;

  update public.partidos
     set sets = p_sets, ganador = case when g1 > g2 then 1 else 2 end,
         resultado_por = coalesce(nullif(lower(auth.jwt() ->> 'email'), ''), 'jugador'), resultado_at = now()
   where id = p.id;
  return ver_partido(p_codigo);
end $$;

-- Ranking: 3 puntos por partido ganado y 1 por partido jugado y perdido.
-- Desempatan: partidos ganados, diferencia de sets y diferencia de games.
-- p_nivel = sólo una categoría; p_desde = sólo partidos desde esa fecha.
create or replace function public.ranking(p_nivel int default null, p_desde date default null) returns jsonb
language sql stable security definer set search_path = public as $$
  with res as (
    select pj.user_id, (pj.equipo = p.ganador) as gano,
           (select count(*) filter (where ((s ->> 0)::int > (s ->> 1)::int) = (pj.equipo = 1))
              from jsonb_array_elements(p.sets) s) as sets_g,
           (select count(*) filter (where ((s ->> 0)::int > (s ->> 1)::int) <> (pj.equipo = 1))
              from jsonb_array_elements(p.sets) s) as sets_p,
           (select sum(case when pj.equipo = 1 then (s ->> 0)::int else (s ->> 1)::int end)
              from jsonb_array_elements(p.sets) s) as games_g,
           (select sum(case when pj.equipo = 1 then (s ->> 1)::int else (s ->> 0)::int end)
              from jsonb_array_elements(p.sets) s) as games_p
      from public.partido_jugadores pj
      join public.partidos p on p.id = pj.partido_id
      join public.reservas r on r.id = p.reserva_id
     where p.ganador is not null and r.estado = 'confirmada'
       and (p_desde is null or r.inicio >= instante_ar(p_desde, '00:00'))
  ),
  t as (
    select j.user_id, nombre_corto(j.nombre) as nombre,
           coalesce(nivel_verificado(j.user_id), j.nivel) as nivel,
           nivel_verificado(j.user_id) is not null as verificado,
           count(*)::int as pj, (count(*) filter (where gano))::int as pg,
           sum(sets_g)::int as sets_g, sum(sets_p)::int as sets_p,
           sum(games_g)::int as games_g, sum(games_p)::int as games_p
      from res join public.jugadores j on j.user_id = res.user_id
     group by j.user_id
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by x.puntos desc, x.pg desc, x.sets_g - x.sets_p desc,
                                                 x.games_g - x.games_p desc, x.nombre), '[]')
    from (select t.*, 3 * pg + (pj - pg) as puntos from t where p_nivel is null or t.nivel = p_nivel) x
$$;


-- ----- Panel (socios y empleados) -----

create or replace function public.admin_partidos(p_desde date, p_hasta date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  return coalesce((
    select jsonb_agg(partido_json(p.id, true) order by r.inicio)
      from public.partidos p join public.reservas r on r.id = p.reserva_id
     where r.inicio >= instante_ar(p_desde, '00:00') and r.inicio < instante_ar(p_hasta + 1, '00:00')), '[]');
end $$;

drop function if exists public.admin_crear_partido(timestamptz, int, int, text);
create or replace function public.admin_crear_partido(p_inicio timestamptz, p_nivel_min int default null,
                                                      p_nivel_max int default null, p_nota text default '',
                                                      p_genero text default 'indistinto') returns text
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  return crear_partido_interno(p_inicio, p_nivel_min, p_nivel_max, p_nota, null, v_email, p_genero);
end $$;

-- El club puede anotar a cualquiera (sin controlar categoría) y bajar a cualquiera (sin el límite de horas).
create or replace function public.admin_partido_agregar(p_partido uuid, p_user uuid, p_equipo int default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  perform agregar_jugador_interno(p_partido, p_user, p_equipo, true, v_email);
end $$;

create or replace function public.admin_partido_quitar(p_partido uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  perform quitar_jugador_interno(p_partido, p_user, v_email);
end $$;

create or replace function public.admin_borrar_resultado(p_partido uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_admin();
  update public.partidos set sets = null, ganador = null, resultado_por = null, resultado_at = null where id = p_partido;
end $$;

-- Jugadores registrados con su nivel declarado, el que surge de las calificaciones y sus partidos.
-- p_texto filtra por nombre, email o celular.
create or replace function public.admin_jugadores(p_texto text default '') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare q text := '%' || lower(trim(coalesce(p_texto, ''))) || '%';
begin
  perform exigir_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'user_id', j.user_id, 'nombre', j.nombre, 'email', j.email, 'celular', j.celular,
             'nivel', j.nivel, 'sexo', j.sexo, 'nivel_verificado', nivel_verificado(j.user_id),
             'calificaciones', (select count(*) from public.calificaciones c where c.a_user = j.user_id),
             'partidos', (select count(*) from public.partido_jugadores pj
                            join public.partidos p on p.id = pj.partido_id
                            join public.reservas r on r.id = p.reserva_id
                           where pj.user_id = j.user_id and r.estado = 'confirmada' and r.fin <= now()),
             'creado_at', j.creado_at)
           order by j.nombre)
      from public.jugadores j
     where lower(j.nombre) like q or lower(j.email) like q or j.celular like q), '[]');
end $$;

-- Cargar o corregir si un jugador es hombre o mujer.
create or replace function public.admin_cambiar_sexo(p_user uuid, p_sexo text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_admin();
  if p_sexo not in ('hombre', 'mujer') then raise exception 'Elegí hombre o mujer.'; end if;
  update public.jugadores set sexo = p_sexo, actualizado_at = now() where user_id = p_user;
  if not found then raise exception 'No encontramos ese jugador.'; end if;
end $$;

-- Corregir la categoría declarada de un jugador.
create or replace function public.admin_cambiar_nivel(p_user uuid, p_nivel int) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_admin();
  if p_nivel is null or p_nivel not between 1 and 9 then raise exception 'Las categorías van de 1ra a 9na.'; end if;
  update public.jugadores set nivel = p_nivel, actualizado_at = now() where user_id = p_user;
  if not found then raise exception 'No encontramos ese jugador.'; end if;
end $$;

-- Permisos: lo público se puede ver sin cuenta; lo interno no se llama desde afuera.
grant execute on function public.ver_partido(text), public.partidos_abiertos(), public.ranking(int, date)
  to anon, authenticated;
grant execute on function public.mi_perfil(), public.guardar_perfil(text, text, int, text), public.mis_partidos(),
  public.crear_partido(timestamptz, int, int, text, text), public.anotarse_partido(text, int), public.bajarse_partido(text),
  public.calificar_jugadores(text, jsonb), public.cargar_resultado(text, jsonb, uuid[]),
  public.admin_partidos(date, date), public.admin_crear_partido(timestamptz, int, int, text, text),
  public.admin_partido_agregar(uuid, uuid, int), public.admin_partido_quitar(uuid, uuid),
  public.admin_borrar_resultado(uuid), public.admin_jugadores(text), public.admin_cambiar_nivel(uuid, int),
  public.admin_cambiar_sexo(uuid, text)
  to authenticated;
revoke execute on function public.mi_perfil(), public.guardar_perfil(text, text, int, text), public.mis_partidos(),
  public.crear_partido(timestamptz, int, int, text, text), public.anotarse_partido(text, int), public.bajarse_partido(text),
  public.calificar_jugadores(text, jsonb), public.cargar_resultado(text, jsonb, uuid[]),
  public.admin_partidos(date, date), public.admin_crear_partido(timestamptz, int, int, text, text),
  public.admin_partido_agregar(uuid, uuid, int), public.admin_partido_quitar(uuid, uuid),
  public.admin_borrar_resultado(uuid), public.admin_jugadores(text), public.admin_cambiar_nivel(uuid, int),
  public.admin_cambiar_sexo(uuid, text)
  from public, anon;
revoke execute on function public.partido_json(uuid, boolean), public.sincronizar_partido(uuid),
  public.controlar_genero(text, uuid, text, text),
  public.crear_partido_interno(timestamptz, int, int, text, uuid, text, text),
  public.agregar_jugador_interno(uuid, uuid, int, boolean, text), public.quitar_jugador_interno(uuid, uuid, text),
  public.nivel_verificado(uuid)
  from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- 16. SEÑA EN GARANTÍA DE LOS TURNOS FIJOS
--     Se cobra una vez y queda guardada; cada semana se paga el turno completo.
--     No es ingreso mientras está en garantía: lo es cuando se usa para un turno al que no vino.
-- ---------------------------------------------------------------------

-- Registrar que dejó la seña (cualquiera del equipo) o devolvérsela (sólo socios).
create or replace function public.admin_sena_fijo(p_fijo uuid, p_tipo text, p_monto int, p_metodo text, p_nota text default '')
returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin(); v_saldo int;
begin
  if p_tipo not in ('cobro', 'devolucion') then raise exception 'Operación inválida.'; end if;
  if p_tipo = 'devolucion' then perform exigir_socio(); end if;
  if coalesce(p_monto, 0) <= 0 then raise exception 'Poné un monto mayor a 0.'; end if;
  if p_metodo not in ('efectivo', 'transferencia', 'otro') then raise exception 'Elegí efectivo o transferencia.'; end if;
  if not exists (select 1 from public.turnos_fijos where id = p_fijo) then raise exception 'No encontramos ese turno fijo.'; end if;
  v_saldo := sena_fijo_saldo(p_fijo);
  if p_tipo = 'devolucion' and p_monto > v_saldo then
    raise exception 'No podés devolver más de lo que tiene en garantía (%).', v_saldo;
  end if;
  insert into public.senas_fijos (turno_fijo_id, tipo, monto, metodo, quien, nota)
  values (p_fijo, p_tipo, p_monto, p_metodo, v_email, coalesce(trim(p_nota), ''));
end $$;

-- No vino: se cobra ese turno con la seña en garantía (hasta lo que falte pagar). El fijo queda con seña a reponer.
create or replace function public.admin_usar_sena_fijo(p_reserva uuid) returns int
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin(); r public.reservas; v_monto int;
begin
  select * into r from public.reservas where id = p_reserva;
  if not found or r.turno_fijo_id is null then raise exception 'Ese turno no es de un turno fijo.'; end if;
  if r.estado not in ('confirmada', 'ausente') then raise exception 'Ese turno no está activo.'; end if;
  if cuenta_consumos(p_reserva) > 0 then
    raise exception 'Este turno tiene % de consumos sin cobrar. Abrí la cuenta, cobralos o quitalos, y volvé a intentar.', pesos_txt(cuenta_consumos(p_reserva));
  end if;
  v_monto := least(sena_fijo_saldo(r.turno_fijo_id), greatest(r.precio - r.cobrado, 0));
  if v_monto <= 0 then raise exception 'No hay seña en garantía para usar (o el turno ya está pago).'; end if;
  insert into public.senas_fijos (turno_fijo_id, tipo, monto, metodo, reserva_id, quien, nota)
  values (r.turno_fijo_id, 'uso', v_monto, 'otro', p_reserva, v_email, 'No vino');
  insert into public.pagos (reserva_id, monto, metodo, cobrado_por, nota)
  values (p_reserva, v_monto, 'sena_fijo', v_email, 'Pagado con la seña del turno fijo');
  perform recalcular_cobrado(p_reserva);
  return v_monto;
end $$;

grant execute on function public.admin_sena_fijo(uuid, text, int, text, text), public.admin_usar_sena_fijo(uuid) to authenticated;
revoke execute on function public.admin_sena_fijo(uuid, text, int, text, text), public.admin_usar_sena_fijo(uuid),
  public.sena_fijo_saldo(uuid) from public, anon;
grant execute on function public.sena_fijo_saldo(uuid) to authenticated;

-- Seguridad y registro de cambios
grant select, insert, update, delete on public.senas_fijos to authenticated;
revoke all on public.senas_fijos from anon;
alter table public.senas_fijos enable row level security;
drop policy if exists socios_todo on public.senas_fijos;
create policy socios_todo on public.senas_fijos for all to authenticated using (public.es_socio()) with check (public.es_socio());
drop trigger if exists registrar_cambio on public.senas_fijos;
create trigger registrar_cambio after insert or update or delete on public.senas_fijos
  for each row execute function public.registrar_cambio();


-- ---------------------------------------------------------------------
-- 17. TURNOS FIJOS CON VARIOS DÍAS U HORARIOS
-- ---------------------------------------------------------------------
-- Días/horarios de turnos fijos: sólo socios (se manejan con admin_guardar_fijo) y registro de cambios.
grant select, insert, update, delete on public.turnos_fijos_horarios to authenticated;
revoke all on public.turnos_fijos_horarios from anon;
alter table public.turnos_fijos_horarios enable row level security;
drop policy if exists socios_todo on public.turnos_fijos_horarios;
create policy socios_todo on public.turnos_fijos_horarios for all to authenticated using (public.es_socio()) with check (public.es_socio());
drop trigger if exists registrar_cambio on public.turnos_fijos_horarios;
create trigger registrar_cambio after insert or update or delete on public.turnos_fijos_horarios
  for each row execute function public.registrar_cambio();


-- ---------------------------------------------------------------------
-- 18. RENDIR EL EFECTIVO
--     Quien cobró en efectivo lo rinde: lo transfiere a la cuenta del club o se lo da a un socio.
--     Queda pendiente hasta que un socio lo confirma (la rendición de un socio a la cuenta queda confirmada).
--     Recién confirmada baja de su caja; si fue a un socio, pasa a la caja de ese socio.
-- ---------------------------------------------------------------------
create or replace function public.rendir_efectivo(p_monto int, p_destino text, p_socio text default null, p_nota text default '')
returns json
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  v_socio text := lower(trim(coalesce(p_socio, '')));
  v_estado text;
begin
  if coalesce(p_monto, 0) <= 0 then raise exception 'Poné un monto mayor a 0.'; end if;
  if p_destino not in ('cuenta', 'socio') then raise exception 'Elegí si lo transferiste a la cuenta o se lo diste a un socio.'; end if;
  if p_destino = 'socio' then
    if not exists (select 1 from public.admins where email = v_socio and rol = 'socio') then raise exception 'Elegí a qué socio se lo diste.'; end if;
    if v_socio = v_email then raise exception 'No podés rendirte a vos mismo.'; end if;
  end if;
  v_estado := case when p_destino = 'cuenta' and es_socio() then 'confirmada' else 'pendiente' end;
  insert into public.liquidaciones (persona, monto, destino, recibido_por, estado, confirmado_por, confirmado_at, creado_por, nota)
  values (v_email, p_monto, p_destino,
          case when p_destino = 'socio' then v_socio when v_estado = 'confirmada' then v_email else '' end,
          v_estado, case when v_estado = 'confirmada' then v_email end, case when v_estado = 'confirmada' then now() end,
          v_email, coalesce(trim(p_nota), ''));
  return json_build_object('estado', v_estado);
end $$;

-- Un socio confirma que llegó la transferencia (cualquier socio) o que recibió el efectivo (sólo ese socio).
create or replace function public.admin_confirmar_rendicion(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio(); l public.liquidaciones;
begin
  select * into l from public.liquidaciones where id = p_id and estado = 'pendiente' and anulado_at is null;
  if not found then raise exception 'Esa rendición ya no está pendiente.'; end if;
  if l.destino = 'socio' and l.recibido_por <> v_email then
    raise exception 'La tiene que confirmar quien recibió el efectivo (%).', l.recibido_por;
  end if;
  if l.destino = 'cuenta' and l.persona = v_email then raise exception 'Una rendición tuya la confirma otro socio.'; end if;
  update public.liquidaciones
     set estado = 'confirmada', confirmado_por = v_email, confirmado_at = now(),
         recibido_por = case when destino = 'cuenta' then v_email else recibido_por end
   where id = p_id;
end $$;

-- Rechazar (no llegó) o retirar (quien la hizo, mientras esté pendiente).
create or replace function public.admin_rechazar_rendicion(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin(); l public.liquidaciones;
begin
  select * into l from public.liquidaciones where id = p_id and estado = 'pendiente' and anulado_at is null;
  if not found then raise exception 'Esa rendición ya no está pendiente.'; end if;
  if not es_socio() and l.persona <> v_email then raise exception 'Esto lo puede hacer sólo un socio.'; end if;
  update public.liquidaciones set anulado_at = now(), anulado_por = v_email where id = p_id;
end $$;

-- Mi caja: efectivo en mano, rendiciones pendientes y los socios a quienes se puede rendir.
create or replace function public.mi_caja_detalle() returns json
language plpgsql stable security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  return json_build_object(
    'saldo', (select coalesce(sum(monto), 0) from public.v_caja where persona = v_email),
    'pendientes', coalesce((select json_agg(json_build_object('id', l.id, 'monto', l.monto, 'destino', l.destino,
                     'recibido_por', l.recibido_por, 'nota', l.nota, 'creado_at', l.creado_at) order by l.creado_at desc)
                     from public.liquidaciones l where l.persona = v_email and l.estado = 'pendiente' and l.anulado_at is null), '[]'),
    'por_confirmar', case when es_socio() then (select count(*) from public.liquidaciones l
                       where l.estado = 'pendiente' and l.anulado_at is null and l.persona <> v_email
                         and (l.destino = 'cuenta' or l.recibido_por = v_email)) else 0 end,
    'transferencias_por_confirmar', case when es_socio() then transferencias_pendientes() else 0 end,
    'a_reintegrar', saldo_reintegro(v_email),
    'socios', coalesce((select json_agg(json_build_object('email', email, 'nombre', nombre) order by nombre)
                 from public.admins where rol = 'socio' and email <> v_email), '[]'));
end $$;

grant execute on function public.rendir_efectivo(int, text, text, text), public.admin_confirmar_rendicion(uuid),
  public.admin_rechazar_rendicion(uuid), public.mi_caja_detalle() to authenticated;
revoke execute on function public.rendir_efectivo(int, text, text, text), public.admin_confirmar_rendicion(uuid),
  public.admin_rechazar_rendicion(uuid), public.mi_caja_detalle() from public, anon;


-- ---------------------------------------------------------------------
-- 19. NOTIFICACIONES (Web Push) PARA SOCIOS Y EMPLEADOS
--     Cada dispositivo que activa las notificaciones queda en push_suscripciones.
--     Cuando hay una novedad en una reserva (alta, cambio de horario, seña, cancelación o vencimiento), la base le avisa a la web (pg_net) y la web
--     manda la notificación a todos los dispositivos. Si el envío falla, la reserva no se entera:
--     el aviso sale después de guardarla y cualquier error se ignora.
-- ---------------------------------------------------------------------

-- Dirección pública de la web (la base la llama para que mande las notificaciones).
alter table public.configuracion add column if not exists sitio_url text not null default 'https://villars-padel.vercel.app';

-- Para no mandar dos veces el aviso del mismo evento.
alter table public.eventos add column if not exists push_enviado_at timestamptz;

create table if not exists public.push_suscripciones (
  id              uuid primary key default gen_random_uuid(),
  endpoint        text not null unique,
  p256dh          text not null,
  auth            text not null,
  email           text not null,        -- de quién es el dispositivo (socio o empleado)
  user_agent      text not null default '',
  creado_at       timestamptz not null default now(),
  actualizado_at  timestamptz not null default now(),
  ultimo_envio_at timestamptz
);

-- Claves VAPID (una sola fila). Las genera la web la primera vez; la privada nunca sale del servidor.
create table if not exists public.push_claves (
  id        int primary key default 1 check (id = 1),
  publica   text not null,
  privada   text not null,
  sujeto    text not null,
  creado_at timestamptz not null default now()
);

-- Nadie las lee directo desde la web: sólo a través de las funciones de abajo.
alter table public.push_suscripciones enable row level security;
alter table public.push_claves enable row level security;
revoke all on public.push_suscripciones, public.push_claves from anon, authenticated;

-- Guardar (o renovar) la suscripción de este dispositivo. Cualquiera del equipo.
create or replace function public.push_guardar(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default '')
returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  if coalesce(p_endpoint, '') !~ '^https://' or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'Suscripción inválida.';
  end if;
  insert into public.push_suscripciones (endpoint, p256dh, auth, email, user_agent)
  values (p_endpoint, p_p256dh, p_auth, v_email, left(coalesce(p_user_agent, ''), 300))
  on conflict (endpoint) do update
     set p256dh = excluded.p256dh, auth = excluded.auth, email = excluded.email,
         user_agent = excluded.user_agent, actualizado_at = now();
end $$;

-- Desactivar las notificaciones de este dispositivo.
create or replace function public.push_borrar_mia(p_endpoint text) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  delete from public.push_suscripciones where endpoint = p_endpoint and (email = v_email or es_socio());
end $$;

-- Cuántos dispositivos tienen activadas las notificaciones (para el panel).
create or replace function public.push_resumen() returns json
language plpgsql stable security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  return json_build_object(
    'mios', (select count(*) from public.push_suscripciones where email = v_email),
    'total', (select count(*) from public.push_suscripciones));
end $$;

-- Clave pública VAPID (es pública por diseño; la necesita el navegador para suscribirse).
create or replace function public.push_clave_publica() returns text
language sql stable security definer set search_path = public as $$
  select publica from public.push_claves where id = 1
$$;

-- ---- Sólo para el servidor de la web (rol service_role) ----

create or replace function public.push_claves_obtener() returns json
language sql stable security definer set search_path = public as $$
  select row_to_json(c) from (select publica, privada, sujeto from public.push_claves where id = 1) c
$$;

-- Guarda las claves la primera vez; si ya había, devuelve las que estaban (nunca las pisa).
create or replace function public.push_claves_guardar(p_publica text, p_privada text, p_sujeto text) returns json
language plpgsql security definer set search_path = public as $$
begin
  insert into public.push_claves (id, publica, privada, sujeto) values (1, p_publica, p_privada, p_sujeto)
  on conflict (id) do nothing;
  return push_claves_obtener();
end $$;

-- Toma un evento para avisar (una sola vez, y sólo si es reciente) y devuelve el texto y los dispositivos.
-- "sáb 13/12 19:30" en hora argentina.
create or replace function public.push_dia_hora(p timestamptz) returns text
language sql immutable set search_path = public as $$
  select (array['dom','lun','mar','mié','jue','vie','sáb'])[extract(dow from p at time zone 'America/Argentina/Buenos_Aires')::int + 1]
         || ' ' || to_char(p at time zone 'America/Argentina/Buenos_Aires', 'DD/MM')
         || ' · ' || to_char(p at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI')
$$;

create or replace function public.push_tomar_evento(p_evento bigint) returns json
language plpgsql security definer set search_path = public as $$
declare
  e public.eventos;
  r public.reservas;
  v_titulo text;
  v_cuerpo text;
  v_ant timestamptz;
begin
  update public.eventos set push_enviado_at = now()
   where id = p_evento and push_enviado_at is null
     and creado_at > now() - interval '15 minutes'
     and tipo in ('reserva_creada', 'partido_creado', 'reserva_reprogramada', 'reserva_confirmada',
                  'reserva_cancelada', 'reserva_vencida')
     and coalesce(datos ->> 'tipo', '') in ('cliente', 'fijo', 'partido')
  returning * into e;
  if not found then return null; end if;

  select * into r from public.reservas where id = e.reserva_id;
  if not found then return null; end if;

  v_cuerpo := r.nombre || ' · ' || public.push_dia_hora(r.inicio) || ' a '
              || to_char(r.fin at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI');

  case e.tipo
    when 'reserva_creada' then
      v_titulo := 'Nueva reserva';
      if r.estado = 'pendiente' then v_cuerpo := v_cuerpo || ' · falta la seña'; end if;
    when 'partido_creado' then
      v_titulo := 'Nuevo partido';
      v_cuerpo := v_cuerpo || ' · buscando jugadores';
    when 'reserva_reprogramada' then
      v_titulo := 'Reserva cambiada de horario';
      v_ant := nullif(e.datos ->> 'inicio_anterior', '')::timestamptz;
      v_cuerpo := r.nombre || ' · ahora ' || public.push_dia_hora(r.inicio)
                  || coalesce(' (antes ' || public.push_dia_hora(v_ant) || ')', '');
    when 'reserva_confirmada' then
      v_titulo := 'Reserva confirmada';
      v_cuerpo := v_cuerpo || case when r.tipo = 'partido' then ' · partido completo' else ' · seña recibida' end;
    when 'reserva_vencida' then
      v_titulo := 'Reserva vencida';
      v_cuerpo := v_cuerpo || ' · no pagó la seña, el turno quedó libre';
    else
      v_titulo := 'Reserva cancelada';
      v_cuerpo := v_cuerpo || case r.motivo when 'lluvia' then ' · por lluvia' when 'cliente' then ' · la canceló el cliente'
                                            when 'club' then ' · la canceló el club' else '' end;
  end case;

  if e.tipo <> 'partido_creado' then
    v_titulo := v_titulo || case r.tipo when 'fijo' then ' (turno fijo)' when 'partido' then ' (partido)' else '' end;
  end if;

  return json_build_object(
    'titulo', v_titulo,
    'cuerpo', v_cuerpo,
    'url', '/admin?fecha=' || to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') || '&reserva=' || r.id,
    'tag', 'reserva-' || r.id || '-' || e.id,
    'suscripciones', coalesce((select json_agg(json_build_object('endpoint', endpoint, 'p256dh', p256dh, 'auth', auth))
                                 from public.push_suscripciones), '[]'));
end $$;

-- Borra una suscripción vencida (el navegador respondió 404/410) o anota el envío.
create or replace function public.push_resultado(p_ok text[], p_vencidas text[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.push_suscripciones where endpoint = any (coalesce(p_vencidas, '{}'));
  update public.push_suscripciones set ultimo_envio_at = now() where endpoint = any (coalesce(p_ok, '{}'));
end $$;

-- Cuando hay una novedad en una reserva: pedirle a la web que mande la notificación.
-- Va por pg_net (asincrónico, después de guardar). Si algo falla, se ignora: la reserva se guarda igual.
create or replace function public.avisar_push() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_url text;
begin
  begin
    select rtrim(sitio_url, '/') into v_url from public.configuracion where id = 1;
    if coalesce(v_url, '') <> '' and exists (select 1 from public.push_suscripciones) then
      perform net.http_post(
        url := v_url || '/api/push/evento',
        body := jsonb_build_object('evento', new.id),
        headers := '{"Content-Type": "application/json"}'::jsonb,
        timeout_milliseconds := 10000);
    end if;
  exception when others then
    null; -- sin pg_net, sin red o cualquier error: no frena la reserva
  end;
  return new;
end $$;

drop trigger if exists avisar_push on public.eventos;
create trigger avisar_push after insert on public.eventos
  for each row when (new.tipo in ('reserva_creada', 'partido_creado', 'reserva_reprogramada', 'reserva_confirmada',
                                  'reserva_cancelada', 'reserva_vencida'))
  execute function public.avisar_push();

do $$
begin
  create extension if not exists pg_net;
exception when others then
  raise notice 'pg_net no disponible (%): las notificaciones no se van a enviar.', sqlerrm;
end $$;

grant execute on function public.push_guardar(text, text, text, text), public.push_borrar_mia(text),
  public.push_resumen() to authenticated;
grant execute on function public.push_clave_publica() to anon, authenticated;
revoke execute on function public.push_guardar(text, text, text, text), public.push_borrar_mia(text),
  public.push_resumen() from public, anon;
revoke execute on function public.push_claves_obtener(), public.push_claves_guardar(text, text, text),
  public.push_tomar_evento(bigint), public.push_resultado(text[], text[]), public.avisar_push()
  from public, anon, authenticated;
grant execute on function public.push_claves_obtener(), public.push_claves_guardar(text, text, text),
  public.push_tomar_evento(bigint), public.push_resultado(text[], text[]) to service_role;


-- ---------------------------------------------------------------------
-- 20. CUPONES DE DESCUENTO (para clientes y para el equipo)
--     Tipos: porcentaje · monto fijo · turno gratis · artículo gratis (ej. una bebida, un tubo de pelotas).
--     Cada cupón tiene uno o varios códigos: un código para todos (ej. VERANO20) o códigos únicos que
--     se usan una sola vez (ej. VILLARS-K7M2QX). Límites configurables: usos en total, veces por persona
--     por día / semana / mes / en total, y fechas de validez.
--     "Persona" = el celular del cliente, o el email del empleado en los cupones del equipo.
--     Un uso deja de contar si la reserva se cancela o vence, o si la venta se anula.
-- ---------------------------------------------------------------------
create table if not exists public.cupones (
  id             uuid primary key default gen_random_uuid(),
  nombre         text not null,                                  -- ej. "Verano 20 %", "Descuento empleados"
  para           text not null default 'clientes' check (para in ('clientes', 'equipo', 'socios')),
  tipo           text not null check (tipo in ('porcentaje', 'monto', 'turno', 'articulo', 'al_costo')),
  valor          int  not null default 0 check (valor >= 0),     -- % (1 a 100) · $ · unidades gratis (artículo)
  tope           int  check (tope > 0),                          -- porcentaje: descuento máximo en $ (vacío = sin tope)
  aplica_a       text not null default 'ambos' check (aplica_a in ('turnos', 'ventas', 'ambos')),
  producto_id    uuid references public.productos(id) on delete set null, -- artículo: este producto
  usos_max       int  check (usos_max > 0),                      -- usos en total entre todos (vacío = sin límite)
  limite_persona int  check (limite_persona > 0),                -- veces por persona en el período (vacío = sin límite)
  periodo        text not null default 'total' check (periodo in ('dia', 'semana', 'mes', 'total')),
  desde          date,                                           -- primer día válido (vacío = desde ya)
  vence          date,                                           -- último día válido (vacío = no vence)
  codigos_unicos boolean not null default false,                 -- true = cada código sirve una sola vez
  prefijo        text not null default '',                       -- de los códigos únicos generados
  activo         boolean not null default true,
  creado_por     text not null default '',
  creado_at      timestamptz not null default now(),
  constraint cupones_valor_valido check (
    (tipo = 'porcentaje' and valor between 1 and 100) or (tipo = 'monto' and valor > 0)
    or (tipo = 'articulo' and valor > 0) or tipo in ('turno', 'al_costo'))
);
-- Ventas: sólo productos de este rubro (y sus subrubros) o de este subrubro. Vacío = todos.
alter table public.cupones add column if not exists rubro_id uuid references public.rubros(id) on delete set null;
-- Cupón al costo para socios (tipo 'al_costo', para 'socios'). En bases viejas, los checks se rehacen.
alter table public.cupones drop constraint if exists cupones_para_check;
alter table public.cupones add constraint cupones_para_check check (para in ('clientes', 'equipo', 'socios'));
alter table public.cupones drop constraint if exists cupones_tipo_check;
alter table public.cupones add constraint cupones_tipo_check check (tipo in ('porcentaje', 'monto', 'turno', 'articulo', 'al_costo'));
alter table public.cupones drop constraint if exists cupones_valor_valido;
alter table public.cupones add constraint cupones_valor_valido check (
  (tipo = 'porcentaje' and valor between 1 and 100) or (tipo = 'monto' and valor > 0)
  or (tipo = 'articulo' and valor > 0) or tipo in ('turno', 'al_costo'));
-- Al costo: sólo productos de estos rubros o subrubros (un rubro incluye sus subrubros). Vacío = todos.
alter table public.cupones add column if not exists rubros uuid[];
-- Al costo: máximo de unidades y de $ (lo que paga el socio) por persona en el período. Vacío = sin tope.
alter table public.cupones add column if not exists tope_unidades int check (tope_unidades > 0);
alter table public.cupones add column if not exists tope_monto int check (tope_monto > 0);


-- Migración desde la categoría fija vieja (texto) al rubro del mismo nombre. Sólo corre si existe la columna vieja.
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'cupones' and column_name = 'categoria') then
    insert into public.rubros (nombre, orden)
    select initcap(c.categoria), (select coalesce(max(orden), 0) from public.rubros where padre_id is null) + row_number() over (order by c.categoria)
      from (select distinct categoria from public.cupones where categoria is not null) c
     where not exists (select 1 from public.rubros r where r.padre_id is null and lower(r.nombre) = lower(c.categoria));
    alter table public.cupones disable trigger user;
    update public.cupones c set rubro_id = r.id
      from public.rubros r
     where r.padre_id is null and lower(r.nombre) = lower(c.categoria) and c.rubro_id is null;
    alter table public.cupones enable trigger user;
    alter table public.cupones drop column categoria;
  end if;
end $$;

create table if not exists public.cupon_codigos (
  codigo    text primary key check (codigo ~ '^[A-Z0-9-]{3,30}$'),
  cupon_id  uuid not null references public.cupones(id) on delete cascade,
  creado_at timestamptz not null default now()
);
create index if not exists cupon_codigos_cupon_idx on public.cupon_codigos (cupon_id);

create table if not exists public.cupon_usos (
  id           uuid primary key default gen_random_uuid(),
  cupon_id     uuid not null references public.cupones(id) on delete cascade,
  codigo       text not null,
  persona      text not null default '',     -- celular del cliente o email del empleado
  reserva_id   uuid references public.reservas(id) on delete set null,
  venta_id     uuid references public.ventas(id) on delete set null,
  descuento    int  not null default 0 check (descuento >= 0),
  aplicado_por text not null default '',     -- email de quien lo cargó, o "cliente (web)"
  creado_at    timestamptz not null default now(),
  anulado_at   timestamptz,
  anulado_por  text
);
create index if not exists cupon_usos_cupon_idx on public.cupon_usos (cupon_id, persona, creado_at);
create index if not exists cupon_usos_codigo_idx on public.cupon_usos (codigo);
create index if not exists cupon_usos_reserva_idx on public.cupon_usos (reserva_id);

-- Seguridad: sólo socios leen las tablas; todo lo demás pasa por las funciones de abajo.
revoke all on public.cupones, public.cupon_codigos, public.cupon_usos from anon;
do $$
declare t text;
begin
  foreach t in array array['cupones','cupon_codigos','cupon_usos'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists socios_todo on public.%I', t);
    execute format('create policy socios_todo on public.%I for all to authenticated using (public.es_socio()) with check (public.es_socio())', t);
  end loop;
end $$;
drop trigger if exists registrar_cambio on public.cupones;
create trigger registrar_cambio after insert or update or delete on public.cupones
  for each row execute function public.registrar_cambio();
-- Los usos de cupones quedan en Cambios cuando se anulan (al quitar el cupón o anular la venta).
-- El alta no: ya queda en la venta o la reserva.
drop trigger if exists registrar_cambio on public.cupon_usos;
create trigger registrar_cambio after update on public.cupon_usos
  for each row execute function public.registrar_cambio();

-- Quién "es" la persona que usa el cupón: el email de quien usa el panel (equipo y socios) o el celular del cliente.
create or replace function public.cupon_persona(p_para text, p_celular text) returns text
language sql stable security definer set search_path = public as $$
  select case when p_para in ('equipo', 'socios') then lower(coalesce(auth.jwt() ->> 'email', ''))
              else normalizar_celular(p_celular) end
$$;

-- Desde cuándo se cuentan los usos para el límite por persona (hora argentina).
create or replace function public.cupon_inicio_periodo(p_periodo text) returns timestamptz
language sql stable set search_path = public as $$
  select case p_periodo
    when 'dia'    then instante_ar(hoy_ar(), '00:00')
    when 'semana' then instante_ar(date_trunc('week', hoy_ar())::date, '00:00')   -- desde el lunes
    when 'mes'    then instante_ar(date_trunc('month', hoy_ar())::date, '00:00')
    else '-infinity'::timestamptz end
$$;

-- ¿Este uso cuenta? No si se anuló, si la reserva se canceló o venció, o si la venta se anuló.
create or replace function public.cupon_uso_vale(p_anulado timestamptz, p_reserva uuid, p_venta uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_anulado is null
     and not exists (select 1 from public.reservas r where r.id = p_reserva
                      and (r.estado in ('cancelada', 'vencida') or (r.estado = 'pendiente' and r.vence_at <= now())))
     and not exists (select 1 from public.ventas v where v.id = p_venta and v.anulada_at is not null)
$$;

-- Busca el cupón de un código y controla que se pueda usar ahora. Si no se puede, explica por qué.
-- p_ambito: 'turnos' | 'ventas'. p_vista = sólo para mostrar el descuento (sin celular todavía no controla el límite por persona).
create or replace function public.cupon_controlar(p_codigo text, p_ambito text, p_celular text, p_vista boolean default false)
returns public.cupones
language plpgsql security definer set search_path = public as $$
declare
  v_cod text := upper(regexp_replace(coalesce(p_codigo, ''), '\s', '', 'g'));
  c public.cupones;
  v_persona text;
  v_n int;
begin
  if v_cod = '' then raise exception 'Escribí el código del cupón.'; end if;
  select cu.* into c from public.cupon_codigos cc join public.cupones cu on cu.id = cc.cupon_id
   where cc.codigo = v_cod for update of cu;
  if not found or not c.activo then raise exception 'El cupón % no existe o ya no está activo.', v_cod; end if;
  -- Cupones de socios: sólo un socio, para sí mismo (la persona es siempre su propio usuario).
  if c.para = 'socios' then perform exigir_socio(); end if;
  if c.desde is not null and hoy_ar() < c.desde then
    raise exception 'El cupón % se puede usar a partir del %.', v_cod, to_char(c.desde, 'DD/MM');
  end if;
  if c.vence is not null and hoy_ar() > c.vence then
    raise exception 'El cupón % venció el %.', v_cod, to_char(c.vence, 'DD/MM/YYYY');
  end if;
  if p_ambito = 'turnos' and (c.tipo in ('articulo', 'al_costo') or c.aplica_a = 'ventas') then
    raise exception 'El cupón % no es para turnos: se usa en el buffet.', v_cod;
  end if;
  if p_ambito = 'ventas' and (c.tipo = 'turno' or c.aplica_a = 'turnos') then
    raise exception 'El cupón % es para turnos, no para el buffet.', v_cod;
  end if;
  if c.para = 'equipo' and not es_admin() then
    raise exception 'El cupón % es sólo para el equipo del club.', v_cod;
  end if;

  if c.codigos_unicos and exists (select 1 from public.cupon_usos u
                                   where u.codigo = v_cod and cupon_uso_vale(u.anulado_at, u.reserva_id, u.venta_id)) then
    raise exception 'El código % ya se usó.', v_cod;
  end if;
  if c.usos_max is not null then
    select count(*) into v_n from public.cupon_usos u
     where u.cupon_id = c.id and cupon_uso_vale(u.anulado_at, u.reserva_id, u.venta_id);
    if v_n >= c.usos_max then raise exception 'El cupón % ya se usó todas las veces permitidas (%).', v_cod, c.usos_max; end if;
  end if;

  if c.limite_persona is not null then
    v_persona := cupon_persona(c.para, p_celular);
    if v_persona = '' or (c.para = 'clientes' and length(v_persona) <> 10) then
      if p_vista then return c; end if;
      raise exception 'Para usar el cupón % hace falta el celular de quien lo usa.', v_cod;
    end if;
    select count(*) into v_n from public.cupon_usos u
     where u.cupon_id = c.id and u.persona = v_persona and u.creado_at >= cupon_inicio_periodo(c.periodo)
       and cupon_uso_vale(u.anulado_at, u.reserva_id, u.venta_id);
    if v_n >= c.limite_persona then
      raise exception '%', format('El cupón %s ya se usó %s %s %s (máximo %s).', v_cod, v_n,
        case when v_n = 1 then 'vez' else 'veces' end,
        case c.periodo when 'dia' then 'hoy' when 'semana' then 'esta semana' when 'mes' then 'este mes'
                       else 'con ' || case when c.para = 'clientes' then 'ese celular' else 'tu usuario' end end,
        c.limite_persona || case c.periodo when 'dia' then ' por día' when 'semana' then ' por semana'
                                           when 'mes' then ' por mes' else ' por persona' end);
    end if;
  end if;
  return c;
end $$;

-- Descuento sobre el precio de un turno.
create or replace function public.cupon_descuento_turno(p_tipo text, p_valor int, p_tope int, p_precio int) returns int
language sql immutable as $$
  select greatest(0, least(p_precio, case p_tipo
    when 'turno'      then p_precio
    when 'monto'      then p_valor
    when 'porcentaje' then least(round(p_precio * p_valor / 100.0)::int, coalesce(p_tope, p_precio))
    else 0 end))
$$;

-- Líneas de una venta que coinciden con el producto o el rubro del cupón (i = posición, desde 1).
-- Un cupón de un rubro vale también para los productos de sus subrubros.
drop function if exists public.cupon_lineas(jsonb, text, uuid);
create or replace function public.cupon_lineas(p_lineas jsonb, p_rubro uuid, p_producto uuid)
returns table (i int, precio int, cantidad int)
language sql immutable as $$
  select e.i::int, (e.v ->> 'precio')::int, (e.v ->> 'cantidad')::int
    from jsonb_array_elements(p_lineas) with ordinality e(v, i)
   where (p_producto is null or (e.v ->> 'producto_id')::uuid = p_producto)
     and (p_rubro is null or e.v ->> 'rubro_id' = p_rubro::text or e.v ->> 'rubro_padre' = p_rubro::text)
$$;

-- Descuento de cada línea de una venta. p_lineas = [{producto_id, rubro_id, rubro_padre, cantidad, precio}]
-- Devuelve un array con el descuento de cada línea, en el mismo orden.
--   artículo: las unidades gratis van a las más baratas que coincidan.
--   porcentaje / monto: sobre las líneas que coinciden, repartido en proporción a cada subtotal.
drop function if exists public.cupon_descuento_lineas(text, int, int, text, uuid, jsonb);
create or replace function public.cupon_descuento_lineas(p_tipo text, p_valor int, p_tope int, p_rubro uuid,
                                                         p_producto uuid, p_lineas jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_n int := jsonb_array_length(p_lineas);
  v_desc int[] := array_fill(0, array[greatest(v_n, 1)]);
  v_base int;
  v_total int;
  v_resto int;
  v_unid int;
  l record;
begin
  if p_tipo = 'articulo' then
    v_resto := greatest(p_valor, 1);
    for l in select * from cupon_lineas(p_lineas, p_rubro, p_producto) x where x.precio > 0 order by x.precio, x.i loop
      exit when v_resto = 0;
      v_unid := least(v_resto, l.cantidad);
      v_desc[l.i] := v_unid * l.precio;
      v_resto := v_resto - v_unid;
    end loop;
  elsif p_tipo in ('porcentaje', 'monto') then
    select coalesce(sum(x.cantidad * x.precio), 0) into v_base from cupon_lineas(p_lineas, p_rubro, p_producto) x;
    if v_base > 0 then
      v_total := case when p_tipo = 'porcentaje'
                      then least(round(v_base * p_valor / 100.0)::int, coalesce(p_tope, v_base))
                      else least(p_valor, v_base) end;
      v_resto := v_total;
      for l in select * from cupon_lineas(p_lineas, p_rubro, p_producto) x order by x.i loop
        v_desc[l.i] := floor(v_total::numeric * l.cantidad * l.precio / v_base);
        v_resto := v_resto - v_desc[l.i];
      end loop;
      -- Lo que quedó por redondeo, a las primeras líneas que tengan lugar.
      for l in select * from cupon_lineas(p_lineas, p_rubro, p_producto) x order by x.i loop
        exit when v_resto = 0;
        v_unid := least(v_resto, l.cantidad * l.precio - v_desc[l.i]);
        v_desc[l.i] := v_desc[l.i] + v_unid;
        v_resto := v_resto - v_unid;
      end loop;
    end if;
  end if;

  if (select coalesce(sum(x), 0) from unnest(v_desc) x) = 0 then
    if p_tipo = 'articulo' and p_producto is not null then
      raise exception 'Este cupón es para %: agregalo a la venta.', (select nombre from public.productos where id = p_producto);
    elsif p_rubro is not null then
      raise exception 'Este cupón es sólo para productos de %: agregá alguno a la venta.', rubro_ruta(p_rubro);
    end if;
    raise exception 'El cupón no descuenta nada en esta venta.';
  end if;
  return to_jsonb(v_desc[1:v_n]);
end $$;

-- Anota un uso del cupón.
create or replace function public.cupon_registrar_uso(p_cupon uuid, p_codigo text, p_persona text, p_descuento int,
                                                      p_reserva uuid, p_venta uuid) returns void
language sql security definer set search_path = public as $$
  insert into public.cupon_usos (cupon_id, codigo, persona, descuento, reserva_id, venta_id, aplicado_por)
  values (p_cupon, upper(regexp_replace(p_codigo, '\s', '', 'g')), coalesce(p_persona, ''), p_descuento, p_reserva, p_venta,
          coalesce(nullif(lower(auth.jwt() ->> 'email'), ''), 'cliente (web)'))
$$;

-- Para la web: cuánto descuenta un cupón en un turno, antes de reservar.
create or replace function public.ver_cupon(p_codigo text, p_inicio timestamptz, p_celular text default '') returns json
language plpgsql security definer set search_path = public as $$
declare
  c public.cupones;
  v_turno record;
  v_desc int;
begin
  c := cupon_controlar(p_codigo, 'turnos', p_celular, true);
  select * into v_turno from turnos_del_dia((p_inicio at time zone 'America/Argentina/Buenos_Aires')::date) t
   where t.inicio = p_inicio;
  if not found then raise exception 'Ese horario no existe. Actualizá la página y elegí de nuevo.'; end if;
  v_desc := cupon_descuento_turno(c.tipo, c.valor, c.tope, v_turno.precio);
  return json_build_object('codigo', upper(regexp_replace(p_codigo, '\s', '', 'g')), 'nombre', c.nombre,
                           'descuento', v_desc, 'precio', v_turno.precio, 'precio_final', v_turno.precio - v_desc);
end $$;

-- Para el panel: cuánto descuenta un cupón en un turno (p_precio) o en una venta (p_items, como en admin_vender).
create or replace function public.admin_ver_cupon(p_codigo text, p_celular text default '', p_precio int default null,
                                                  p_items jsonb default null) returns json
language plpgsql security definer set search_path = public as $$
declare
  c public.cupones;
  v_lineas jsonb := '[]';
  v_descs jsonb;
  v_item jsonb;
  v_prod public.productos;
begin
  perform exigir_admin();
  if p_items is null then
    c := cupon_controlar(p_codigo, 'turnos', p_celular, true);
    return json_build_object('nombre', c.nombre, 'para', c.para, 'tipo', c.tipo, 'limite_persona', c.limite_persona,
                             'descuento', cupon_descuento_turno(c.tipo, c.valor, c.tope, coalesce(p_precio, 0)));
  end if;
  c := cupon_controlar(p_codigo, 'ventas', p_celular, true);
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_prod from public.productos where id = (v_item ->> 'producto_id')::uuid;
    if not found then raise exception 'Un producto ya no existe. Actualizá la página.'; end if;
    v_lineas := v_lineas || jsonb_build_object('producto_id', v_prod.id, 'nombre', v_prod.nombre, 'rubro_id', v_prod.rubro_id,
                  'rubro_padre', (select padre_id from public.rubros where id = v_prod.rubro_id),
                  'cantidad', (v_item ->> 'cantidad')::int, 'costo', v_prod.costo,
                  'precio', case when c.tipo = 'al_costo' then v_prod.precio
                                 else coalesce(nullif(v_item ->> 'precio_unit', '')::int, v_prod.precio) end);
  end loop;
  if c.tipo = 'al_costo' then
    v_descs := cupon_al_costo(c.id, cupon_persona(c.para, null), v_lineas) -> 'lineas';
  else
    v_descs := cupon_descuento_lineas(c.tipo, c.valor, c.tope, c.rubro_id, c.producto_id, v_lineas);
  end if;
  return json_build_object('nombre', c.nombre, 'para', c.para, 'tipo', c.tipo, 'limite_persona', c.limite_persona,
                           'descuento', (select sum(x::int) from jsonb_array_elements_text(v_descs) x), 'lineas', v_descs);
end $$;

-- Aplica un cupón a una reserva que ya existe (cliente o turno fijo). Baja el precio.
-- Devuelve el descuento, el precio nuevo y cuánto hay que devolver si ya había pagado de más.
create or replace function public.admin_aplicar_cupon(p_reserva uuid, p_codigo text) returns json
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  r public.reservas;
  c public.cupones;
  v_cod text := upper(regexp_replace(coalesce(p_codigo, ''), '\s', '', 'g'));
  v_desc int;
begin
  select * into r from public.reservas where id = p_reserva for update;
  if not found or r.tipo not in ('cliente', 'fijo') then raise exception 'Los cupones se aplican a reservas de clientes o turnos fijos.'; end if;
  if r.estado not in ('pendiente', 'confirmada') then raise exception 'Esa reserva ya no está activa.'; end if;
  if r.cupon is not null then raise exception 'Esta reserva ya tiene el cupón %. Quitalo antes de aplicar otro.', r.cupon; end if;
  c := cupon_controlar(v_cod, 'turnos', r.celular);
  v_desc := cupon_descuento_turno(c.tipo, c.valor, c.tope, r.precio);
  if v_desc = 0 then raise exception 'Este turno no tiene nada para descontar.'; end if;
  update public.reservas
     set precio = precio - v_desc, sena = least(sena, precio - v_desc), descuento = v_desc, cupon = v_cod
   where id = r.id;
  perform cupon_registrar_uso(c.id, v_cod, cupon_persona(c.para, r.celular), v_desc, r.id, null);
  return json_build_object('descuento', v_desc, 'precio', r.precio - v_desc,
                           'a_devolver', greatest(r.cobrado - (r.precio - v_desc), 0));
end $$;

-- Saca el cupón de una reserva (vuelve al precio anterior y el uso deja de contar).
create or replace function public.admin_quitar_cupon(p_reserva uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  r public.reservas;
begin
  select * into r from public.reservas where id = p_reserva for update;
  if not found or r.cupon is null then raise exception 'Esta reserva no tiene cupón.'; end if;
  update public.cupon_usos set anulado_at = now(), anulado_por = v_email
   where reserva_id = r.id and anulado_at is null;
  update public.reservas set precio = precio + descuento, descuento = 0, cupon = null where id = r.id;
end $$;

-- Cupones del equipo vigentes, con cuántos usos le quedan a quien está usando el panel.
create or replace function public.mis_cupones_equipo() returns json
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  return coalesce((
    select json_agg(json_build_object(
             'id', c.id, 'nombre', c.nombre, 'tipo', c.tipo, 'valor', c.valor, 'tope', c.tope,
             'aplica_a', c.aplica_a, 'rubro', rubro_ruta(c.rubro_id), 'periodo', c.periodo, 'limite_persona', c.limite_persona,
             'codigo', (select min(codigo) from public.cupon_codigos where cupon_id = c.id),
             'usados', u.n,
             'quedan', case when c.limite_persona is null then null else greatest(c.limite_persona - u.n, 0) end)
           order by c.nombre)
      from public.cupones c
      cross join lateral (
        select count(*)::int n from public.cupon_usos x
         where x.cupon_id = c.id and x.persona = v_email and x.creado_at >= cupon_inicio_periodo(c.periodo)
           and cupon_uso_vale(x.anulado_at, x.reserva_id, x.venta_id)) u
     where c.para = 'equipo' and c.activo and not c.codigos_unicos
       and (c.desde is null or c.desde <= hoy_ar()) and (c.vence is null or c.vence >= hoy_ar())), '[]');
end $$;

-- Lista de cupones para la sección Cupones (sólo socios).
create or replace function public.admin_cupones() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((
    select json_agg(to_jsonb(c) || jsonb_build_object(
             'producto', (select nombre from public.productos where id = c.producto_id),
             'rubro', rubro_ruta(c.rubro_id),
             'rubros', coalesce(to_jsonb(c.rubros), '[]'),
             'rubros_nombres', (select string_agg(rubro_ruta(x), ', ') from unnest(c.rubros) x),
             'codigo', case when not c.codigos_unicos then (select min(codigo) from public.cupon_codigos where cupon_id = c.id) end,
             'codigos', k.total, 'codigos_usados', k.usados,
             'usos', u.n, 'descontado', u.total,
             'estado', case
                when not c.activo then 'inactivo'
                when c.vence is not null and c.vence < hoy_ar() then 'vencido'
                when c.desde is not null and c.desde > hoy_ar() then 'programado'
                when c.usos_max is not null and u.n >= c.usos_max then 'agotado'
                when c.codigos_unicos and k.usados >= k.total then 'agotado'
                else 'activo' end)
           order by c.activo desc, c.creado_at desc)
      from public.cupones c
      cross join lateral (
        select count(*)::int n, coalesce(sum(x.descuento), 0)::int total from public.cupon_usos x
         where x.cupon_id = c.id and cupon_uso_vale(x.anulado_at, x.reserva_id, x.venta_id)) u
      cross join lateral (
        select count(*)::int total,
               count(*) filter (where exists (select 1 from public.cupon_usos x where x.codigo = cc.codigo
                                               and cupon_uso_vale(x.anulado_at, x.reserva_id, x.venta_id)))::int usados
          from public.cupon_codigos cc where cc.cupon_id = c.id) k), '[]');
end $$;

-- Genera p_cantidad códigos únicos nuevos para un cupón (ej. VILLARS-K7M2QX).
create or replace function public.cupon_generar_codigos(p_cupon uuid, p_prefijo text, p_cantidad int) returns int
language plpgsql security definer set search_path = public as $$
declare
  v_letras text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   -- sin 0/O ni 1/I para que no se confundan
  v_hechos int := 0;
  v_intentos int := 0;
  v_cod text;
begin
  while v_hechos < p_cantidad loop
    v_intentos := v_intentos + 1;
    if v_intentos > p_cantidad * 20 then raise exception 'No se pudieron generar tantos códigos. Probá con otro prefijo.'; end if;
    select (case when p_prefijo <> '' then p_prefijo || '-' else '' end)
           || string_agg(substr(v_letras, 1 + floor(random() * length(v_letras))::int, 1), '')
      into v_cod from generate_series(1, 6);
    insert into public.cupon_codigos (codigo, cupon_id) values (v_cod, p_cupon) on conflict do nothing;
    if found then v_hechos := v_hechos + 1; end if;
  end loop;
  return v_hechos;
end $$;

-- Alta o edición de un cupón (sólo socios).
-- p = {id?, nombre, para, tipo, valor, tope?, aplica_a, rubro_id?, producto_id?, usos_max?, limite_persona?, periodo,
--      desde?, vence?, activo, codigos_unicos, codigo (si es un código para todos) | cantidad + prefijo (si son únicos)}
-- Los códigos no se cambian al editar: se agregan más con admin_cupon_agregar_codigos.
create or replace function public.admin_guardar_cupon(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_tipo text := p ->> 'tipo';
  v_para text := coalesce(nullif(p ->> 'para', ''), 'clientes');
  v_aplica text := coalesce(nullif(p ->> 'aplica_a', ''), 'ambos');
  v_valor int := coalesce(nullif(p ->> 'valor', '')::int, 0);
  v_unicos boolean := coalesce((p ->> 'codigos_unicos')::boolean, false);
  v_cod text := upper(regexp_replace(coalesce(p ->> 'codigo', ''), '\s', '', 'g'));
  v_prefijo text := upper(regexp_replace(coalesce(p ->> 'prefijo', ''), '[^A-Za-z0-9]', '', 'g'));
  v_cant int := coalesce(nullif(p ->> 'cantidad', '')::int, 0);
  v_desde date := nullif(p ->> 'desde', '')::date;
  v_vence date := nullif(p ->> 'vence', '')::date;
  v_cat uuid := nullif(p ->> 'rubro_id', '')::uuid;
  v_prod uuid := nullif(p ->> 'producto_id', '')::uuid;
  v_rubros uuid[];
  v_tope_u int := nullif(p ->> 'tope_unidades', '')::int;
  v_tope_m int := nullif(p ->> 'tope_monto', '')::int;
begin
  if coalesce(trim(p ->> 'nombre'), '') = '' then raise exception 'Poné un nombre (ej. "Verano 20 %%").'; end if;
  if v_tipo is null or v_tipo not in ('porcentaje', 'monto', 'turno', 'articulo', 'al_costo') then raise exception 'Elegí el tipo de descuento.'; end if;
  if v_para not in ('clientes', 'equipo', 'socios') then raise exception 'Elegí para quién es el cupón.'; end if;
  if v_tipo = 'porcentaje' and v_valor not between 1 and 100 then raise exception 'El porcentaje tiene que ser de 1 a 100.'; end if;
  if v_tipo = 'monto' and v_valor <= 0 then raise exception 'Poné el monto a descontar.'; end if;
  if v_tipo = 'articulo' then
    v_valor := greatest(v_valor, 1);
    if v_prod is null and v_cat is null then raise exception 'Elegí el producto o el rubro que se regala.'; end if;
  end if;
  if v_tipo = 'turno' then v_aplica := 'turnos'; v_valor := 0; v_cat := null; v_prod := null; end if;
  if v_tipo = 'articulo' then v_aplica := 'ventas'; end if;
  if v_tipo in ('porcentaje', 'monto') then v_prod := null; end if;
  if v_aplica = 'turnos' then v_cat := null; end if;
  -- Al costo: sólo para socios, en el buffet, con los rubros elegidos (o todos).
  if v_tipo = 'al_costo' then
    v_para := 'socios'; v_aplica := 'ventas'; v_valor := 0; v_cat := null; v_prod := null; v_unicos := false;
    select array_agg(distinct x::uuid) into v_rubros from jsonb_array_elements_text(coalesce(p -> 'rubros', '[]')) x where x <> '';
    if exists (select 1 from unnest(v_rubros) x where not exists (select 1 from public.rubros r where r.id = x)) then
      raise exception 'Uno de los rubros ya no existe. Actualizá la página.';
    end if;
    if coalesce(v_tope_u, 1) <= 0 or coalesce(v_tope_m, 1) <= 0 then
      raise exception 'Los topes tienen que ser mayores a 0 (o quedar vacíos = sin tope).';
    end if;
  else
    v_tope_u := null; v_tope_m := null;
  end if;
  if v_cat is not null and not exists (select 1 from public.rubros where id = v_cat) then
    raise exception 'Ese rubro no existe. Actualizá la página.';
  end if;
  if v_desde is not null and v_vence is not null and v_vence < v_desde then
    raise exception 'La fecha de vencimiento es anterior a la de inicio.';
  end if;
  if coalesce(nullif(p ->> 'limite_persona', '')::int, 1) <= 0 or coalesce(nullif(p ->> 'usos_max', '')::int, 1) <= 0 then
    raise exception 'Los límites tienen que ser mayores a 0 (o quedar vacíos = sin límite).';
  end if;

  if v_id is null then
    if v_unicos then
      if v_cant not between 1 and 1000 then raise exception 'Poné cuántos códigos generar (1 a 1000).'; end if;
      if length(v_prefijo) > 12 then raise exception 'El prefijo puede tener hasta 12 letras o números.'; end if;
    else
      if v_cod !~ '^[A-Z0-9-]{3,30}$' then
        raise exception 'El código tiene que tener de 3 a 30 letras (sin acentos ni ñ), números o guiones.';
      end if;
      if exists (select 1 from public.cupon_codigos where codigo = v_cod) then
        raise exception 'Ya existe un cupón con el código %.', v_cod;
      end if;
    end if;
    insert into public.cupones (nombre, para, tipo, valor, tope, aplica_a, rubro_id, producto_id, usos_max,
                                limite_persona, periodo, desde, vence, codigos_unicos, prefijo, activo, creado_por,
                                rubros, tope_unidades, tope_monto)
    values (trim(p ->> 'nombre'), v_para, v_tipo, v_valor,
            nullif(p ->> 'tope', '')::int, v_aplica, v_cat, v_prod,
            case when v_unicos then null else nullif(p ->> 'usos_max', '')::int end,
            nullif(p ->> 'limite_persona', '')::int, coalesce(nullif(p ->> 'periodo', ''), 'total'),
            v_desde, v_vence, v_unicos, v_prefijo, coalesce((p ->> 'activo')::boolean, true), v_email,
            v_rubros, v_tope_u, v_tope_m)
    returning id into v_id;
    if v_unicos then perform cupon_generar_codigos(v_id, v_prefijo, v_cant);
    else insert into public.cupon_codigos (codigo, cupon_id) values (v_cod, v_id);
    end if;
  else
    if v_tipo = 'al_costo' and exists (select 1 from public.cupones where id = v_id and codigos_unicos) then
      raise exception 'Un cupón con códigos únicos no puede pasar a ser al costo: creá uno nuevo.';
    end if;
    update public.cupones set
      nombre = trim(p ->> 'nombre'), para = v_para, tipo = v_tipo, valor = v_valor,
      tope = nullif(p ->> 'tope', '')::int, aplica_a = v_aplica, rubro_id = v_cat, producto_id = v_prod,
      usos_max = case when codigos_unicos then null else nullif(p ->> 'usos_max', '')::int end,
      limite_persona = nullif(p ->> 'limite_persona', '')::int, periodo = coalesce(nullif(p ->> 'periodo', ''), periodo),
      desde = v_desde, vence = v_vence, activo = coalesce((p ->> 'activo')::boolean, activo),
      rubros = v_rubros, tope_unidades = v_tope_u, tope_monto = v_tope_m
    where id = v_id;
    if not found then raise exception 'No encontramos ese cupón.'; end if;
  end if;
  return v_id;
end $$;

-- Más códigos únicos para un cupón que ya existe.
create or replace function public.admin_cupon_agregar_codigos(p_id uuid, p_cantidad int) returns int
language plpgsql security definer set search_path = public as $$
declare c public.cupones;
begin
  perform exigir_socio();
  select * into c from public.cupones where id = p_id;
  if not found or not c.codigos_unicos then raise exception 'Este cupón no usa códigos únicos.'; end if;
  if coalesce(p_cantidad, 0) not between 1 and 1000 then raise exception 'Poné cuántos códigos agregar (1 a 1000).'; end if;
  return cupon_generar_codigos(p_id, c.prefijo, p_cantidad);
end $$;

-- Códigos (y si ya se usaron) y últimos usos de un cupón.
create or replace function public.admin_cupon_detalle(p_id uuid) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return json_build_object(
    'codigos', coalesce((
      select json_agg(json_build_object('codigo', cc.codigo, 'usado', exists (
               select 1 from public.cupon_usos x where x.codigo = cc.codigo
                  and cupon_uso_vale(x.anulado_at, x.reserva_id, x.venta_id))) order by cc.creado_at, cc.codigo)
        from public.cupon_codigos cc where cc.cupon_id = p_id), '[]'),
    'usos', coalesce((
      select json_agg(json_build_object(
               'id', u.id, 'creado_at', u.creado_at, 'codigo', u.codigo, 'persona', u.persona,
               'descuento', u.descuento, 'aplicado_por', u.aplicado_por,
               'vale', cupon_uso_vale(u.anulado_at, u.reserva_id, u.venta_id),
               'detalle', coalesce(
                  (select 'Turno ' || r.nombre || ' · ' || to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI')
                          || case when r.estado in ('cancelada', 'vencida') then ' (' || r.estado || ')' else '' end
                     from public.reservas r where r.id = u.reserva_id),
                  (select 'Venta $' || v.total || case when v.anulada_at is not null then ' (anulada)' else '' end
                     from public.ventas v where v.id = u.venta_id),
                  case when u.anulado_at is not null then 'quitado' else '' end))
             order by u.creado_at desc)
        from (select * from public.cupon_usos where cupon_id = p_id order by creado_at desc limit 300) u), '[]'));
end $$;

-- Borra un cupón que nunca se usó (si ya se usó, desactivalo así queda el historial).
create or replace function public.admin_borrar_cupon(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
  if exists (select 1 from public.cupon_usos where cupon_id = p_id) then
    raise exception 'Este cupón ya se usó: desactivalo en vez de borrarlo, así queda el historial.';
  end if;
  delete from public.cupones where id = p_id;
end $$;

-- Cupón al costo (socios): lo consumido en el período, el cálculo, los cupones del socio y el detalle de consumos.
create or replace function public.cupon_consumido(p_cupon uuid, p_persona text, p_periodo text)
returns table (unidades int, monto int)
language sql stable security definer set search_path = public as $$
  select coalesce(sum((select sum(i.cantidad) from public.venta_items i where i.venta_id = u.venta_id)), 0)::int,
         coalesce(sum((select v.total from public.ventas v where v.id = u.venta_id)), 0)::int
    from public.cupon_usos u
   where u.cupon_id = p_cupon and u.persona = p_persona and u.creado_at >= cupon_inicio_periodo(p_periodo)
     and cupon_uso_vale(u.anulado_at, u.reserva_id, u.venta_id)
$$;

create or replace function public.cupon_al_costo(p_cupon_id uuid, p_persona text, p_lineas jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  p_cupon public.cupones;
  v_falta text;
  v_fuera text;
  v_desc jsonb := '[]';
  v_pagado int := 0;
  v_unid int := 0;
  v_usado record;
  l jsonb;
  v_pago int;
begin
  select * into p_cupon from public.cupones where id = p_cupon_id;
  select string_agg(distinct e ->> 'nombre', ', ') into v_falta
    from jsonb_array_elements(p_lineas) e where e ->> 'costo' is null;
  if v_falta is not null then
    raise exception 'Para comprar al costo falta cargar el costo de: %.', v_falta;
  end if;
  if coalesce(cardinality(p_cupon.rubros), 0) > 0 then
    select string_agg(distinct e ->> 'nombre', ', ') into v_fuera
      from jsonb_array_elements(p_lineas) e
     where not (coalesce((e ->> 'rubro_id')::uuid = any (p_cupon.rubros), false)
                or coalesce((e ->> 'rubro_padre')::uuid = any (p_cupon.rubros), false));
    if v_fuera is not null then
      raise exception 'El cupón % es sólo para %. No entra: %.', p_cupon.nombre,
        (select string_agg(rubro_ruta(x), ', ') from unnest(p_cupon.rubros) x), v_fuera;
    end if;
  end if;

  for l in select * from jsonb_array_elements(p_lineas) loop
    v_pago := least((l ->> 'costo')::int, (l ->> 'precio')::int);
    v_desc := v_desc || to_jsonb((l ->> 'cantidad')::int * ((l ->> 'precio')::int - v_pago));
    v_pagado := v_pagado + (l ->> 'cantidad')::int * v_pago;
    v_unid := v_unid + (l ->> 'cantidad')::int;
  end loop;

  if p_cupon.tope_unidades is not null or p_cupon.tope_monto is not null then
    select * into v_usado from cupon_consumido(p_cupon.id, p_persona, p_cupon.periodo);
    if p_cupon.tope_unidades is not null and v_usado.unidades + v_unid > p_cupon.tope_unidades then
      raise exception '%', format('Te pasás del tope de %s unidades %s: ya llevás %s y esta compra suma %s.',
        p_cupon.tope_unidades,
        case p_cupon.periodo when 'dia' then 'por día' when 'semana' then 'por semana' when 'mes' then 'por mes' else 'en total' end,
        v_usado.unidades, v_unid);
    end if;
    if p_cupon.tope_monto is not null and v_usado.monto + v_pagado > p_cupon.tope_monto then
      raise exception '%', format('Te pasás del tope de $%s %s: ya llevás $%s y esta compra suma $%s.',
        p_cupon.tope_monto,
        case p_cupon.periodo when 'dia' then 'por día' when 'semana' then 'por semana' when 'mes' then 'por mes' else 'en total' end,
        v_usado.monto, v_pagado);
    end if;
  end if;
  return jsonb_build_object('lineas', v_desc, 'pagado', v_pagado, 'unidades', v_unid);
end $$;

create or replace function public.mis_cupones_socio() returns json
language plpgsql stable security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  return coalesce((
    select json_agg(json_build_object(
             'id', c.id, 'nombre', c.nombre, 'codigo', (select min(codigo) from public.cupon_codigos where cupon_id = c.id),
             'rubros', coalesce(to_json(c.rubros), '[]'),
             'rubros_nombres', (select string_agg(rubro_ruta(x), ', ') from unnest(c.rubros) x),
             'periodo', c.periodo, 'tope_unidades', c.tope_unidades, 'tope_monto', c.tope_monto,
             'limite_persona', c.limite_persona, 'vence', c.vence,
             'usos', (select count(*) from public.cupon_usos x where x.cupon_id = c.id and x.persona = v_email
                         and x.creado_at >= cupon_inicio_periodo(c.periodo)
                         and cupon_uso_vale(x.anulado_at, x.reserva_id, x.venta_id)),
             'unidades', u.unidades, 'monto', u.monto)
           order by c.nombre)
      from public.cupones c
      cross join lateral cupon_consumido(c.id, v_email, c.periodo) u
     where c.tipo = 'al_costo' and c.para = 'socios' and c.activo and not c.codigos_unicos
       and (c.desde is null or c.desde <= hoy_ar()) and (c.vence is null or c.vence >= hoy_ar())), '[]');
end $$;

create or replace function public.admin_consumos_socios(p_anio int, p_mes int, p_socio text default null) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_desde timestamptz := instante_ar(make_date(p_anio, p_mes, 1), '00:00');
  v_hasta timestamptz := instante_ar((make_date(p_anio, p_mes, 1) + interval '1 month')::date, '00:00');
  v_socio text := nullif(lower(trim(coalesce(p_socio, ''))), '');
begin
  perform exigir_socio();
  return (
    with c as (
      select u.id uso_id, u.creado_at, u.persona socio, coalesce(nullif(a.nombre, ''), split_part(u.persona, '@', 1)) nombre,
             u.codigo, cu.nombre cupon, v.id venta_id, v.metodo, v.total pagado, v.descuento,
             v.total + v.descuento precio_venta,
             not cupon_uso_vale(u.anulado_at, u.reserva_id, u.venta_id) anulado,
             coalesce(v.anulada_por, u.anulado_por) anulado_por
        from public.cupon_usos u
        join public.cupones cu on cu.id = u.cupon_id and cu.tipo = 'al_costo'
        join public.ventas v on v.id = u.venta_id
        left join public.admins a on a.email = u.persona
       where u.creado_at >= v_desde and u.creado_at < v_hasta and (v_socio is null or u.persona = v_socio))
    select json_build_object(
      'socios', coalesce((select json_agg(json_build_object('email', email, 'nombre', coalesce(nullif(nombre, ''), split_part(email, '@', 1)))
                                           order by nombre, email)
                            from public.admins where rol = 'socio'), '[]'),
      'consumos', coalesce((select json_agg(json_build_object(
                     'id', c.uso_id, 'venta_id', c.venta_id, 'creado_at', c.creado_at, 'socio', c.socio, 'nombre', c.nombre,
                     'codigo', c.codigo, 'cupon', c.cupon, 'metodo', c.metodo, 'precio_venta', c.precio_venta,
                     'pagado', c.pagado, 'descuento', c.descuento, 'anulado', c.anulado, 'anulado_por', c.anulado_por,
                     'items', (select json_agg(json_build_object('nombre', i.nombre, 'cantidad', i.cantidad,
                                 'precio_unit', i.precio_unit, 'pagado', i.subtotal, 'descuento', i.descuento) order by i.nombre)
                                 from public.venta_items i where i.venta_id = c.venta_id))
                     order by c.creado_at desc) from c), '[]'),
      'totales', coalesce((select json_agg(json_build_object('socio', socio, 'nombre', nombre, 'consumos', n, 'unidades', unid,
                                                             'precio_venta', pv, 'pagado', pg, 'descuento', d,
                                                             'transferencia', tr, 'a_cuenta', ac) order by pg desc)
                             from (select c.socio, min(c.nombre) nombre, count(*) n,
                                          sum((select sum(i.cantidad) from public.venta_items i where i.venta_id = c.venta_id)) unid,
                                          sum(c.precio_venta) pv, sum(c.pagado) pg, sum(c.descuento) d,
                                          coalesce(sum(c.pagado) filter (where c.metodo = 'transferencia'), 0) tr,
                                          coalesce(sum(c.pagado) filter (where c.metodo = 'cuenta_socio'), 0) ac
                                     from c where not c.anulado group by c.socio) t), '[]')));
end $$;


grant execute on function public.ver_cupon(text, timestamptz, text) to anon, authenticated;
grant execute on function public.admin_ver_cupon(text, text, int, jsonb), public.admin_aplicar_cupon(uuid, text),
  public.admin_quitar_cupon(uuid), public.mis_cupones_equipo(), public.admin_cupones(), public.admin_guardar_cupon(jsonb),
  public.admin_cupon_agregar_codigos(uuid, int), public.admin_cupon_detalle(uuid), public.admin_borrar_cupon(uuid)
  to authenticated;
revoke execute on function public.admin_ver_cupon(text, text, int, jsonb), public.admin_aplicar_cupon(uuid, text),
  public.admin_quitar_cupon(uuid), public.mis_cupones_equipo(), public.admin_cupones(), public.admin_guardar_cupon(jsonb),
  public.admin_cupon_agregar_codigos(uuid, int), public.admin_cupon_detalle(uuid), public.admin_borrar_cupon(uuid)
  from public, anon;
-- Funciones internas: sólo las usan las de arriba.
revoke execute on function public.cupon_controlar(text, text, text, boolean), public.cupon_registrar_uso(uuid, text, text, int, uuid, uuid),
  public.cupon_generar_codigos(uuid, text, int), public.cupon_descuento_lineas(text, int, int, uuid, uuid, jsonb),
  public.cupon_persona(text, text), public.cupon_uso_vale(timestamptz, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.mis_cupones_socio(), public.admin_consumos_socios(int, int, text) to authenticated;
revoke execute on function public.mis_cupones_socio(), public.admin_consumos_socios(int, int, text) from public, anon;
revoke execute on function public.cupon_al_costo(uuid, text, jsonb), public.cupon_consumido(uuid, text, text)
  from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- 21. TRANSFERENCIAS POR CONFIRMAR
--     Cuando un empleado registra un cobro por transferencia (cobro o seña de un turno, seña de un
--     turno fijo o venta del buffet), queda "pendiente" hasta que un socio confirma que llegó a la
--     cuenta. El cobro cuenta igual desde que se carga, y el empleado ve si ya se lo confirmaron.
--     Mientras está pendiente, quien lo cargó (o un socio) lo puede corregir: ver admin_corregir_cobro.
--     Si no llegó, el socio lo rechaza y el registro queda anulado (como "Anular" de siempre):
--     el turno vuelve a deber esa plata, la venta se anula y devuelve el stock.
--     Las transferencias que carga un socio, el efectivo y lo anterior a esta versión no se confirman.
-- ---------------------------------------------------------------------

-- Al guardar: si es una transferencia que entra y la carga un empleado, queda pendiente.
create or replace function public.marcar_transferencia_por_confirmar() returns trigger
language plpgsql security definer set search_path = public as $$
declare entra boolean := true;  -- ventas
begin
  -- (cada tabla tiene sus columnas: se revisan por separado)
  if tg_table_name = 'pagos' then entra := new.monto > 0; end if;            -- cobros, no devoluciones
  if tg_table_name = 'senas_fijos' then entra := new.tipo = 'cobro'; end if; -- la deja, no se le devuelve
  if new.metodo = 'transferencia' and entra and es_admin() and not es_socio() then
    new.verificacion := 'pendiente';
  else
    new.verificacion := 'no_aplica';
  end if;
  new.verificada_por := null;
  new.verificada_at := null;
  return new;
end $$;
revoke execute on function public.marcar_transferencia_por_confirmar() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['pagos', 'ventas', 'senas_fijos'] loop
    execute format('drop trigger if exists transferencia_por_confirmar on public.%I', t);
    execute format('create trigger transferencia_por_confirmar before insert on public.%I
                    for each row execute function public.marcar_transferencia_por_confirmar()', t);
  end loop;
end $$;

-- Todas las transferencias que faltan confirmar (interna: la usan las funciones de abajo).
create or replace view public.v_transferencias_pendientes with (security_invoker = true) as
  select 'turno'::text as tipo, p.id, p.monto, p.cobrado_por as registro, p.creado_at, p.nota,
         r.nombre || ' · turno del ' || to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI') as detalle
    from public.pagos p join public.reservas r on r.id = p.reserva_id
   where p.verificacion = 'pendiente' and p.anulado_at is null and p.cobro_grupo is null
  union all
  select 'venta', v.id, v.total, v.vendido_por, v.creado_at, v.nota,
         'Venta: ' || coalesce((select string_agg(i.cantidad || ' × ' || i.nombre, ', ' order by i.nombre)
                                 from public.venta_items i where i.venta_id = v.id), '')
    from public.ventas v
   where v.verificacion = 'pendiente' and v.anulada_at is null and v.total > 0 and v.cobro_grupo is null
  union all
  select 'sena_fijo', sf.id, sf.monto, sf.quien, sf.creado_at, sf.nota,
         'Seña en garantía del fijo de ' || f.nombre
    from public.senas_fijos sf join public.turnos_fijos f on f.id = sf.turno_fijo_id
   where sf.verificacion = 'pendiente' and sf.anulado_at is null
  union all
  -- Cobro de la cuenta de un turno: turno + consumos en una sola línea.
  select 'grupo', g.grupo, sum(g.monto)::int, min(g.registro), min(g.creado_at), min(g.nota),
         min(r.nombre || ' · turno del ' || to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI'))
         || ': ' || string_agg(g.parte, ' + ' order by g.orden)
    from (select p.cobro_grupo as grupo, p.monto, p.cobrado_por as registro, p.creado_at, p.nota, p.reserva_id, 1 as orden, 'turno'::text as parte
            from public.pagos p where p.verificacion = 'pendiente' and p.anulado_at is null and p.cobro_grupo is not null
          union all
          select v.cobro_grupo, v.total, v.vendido_por, v.creado_at, v.nota, c.reserva_id, 2,
                 (select string_agg(i.cantidad || ' × ' || i.nombre, ', ' order by i.nombre) from public.venta_items i where i.venta_id = v.id)
            from public.ventas v join public.cuentas c on c.id = v.cuenta_id
           where v.verificacion = 'pendiente' and v.anulada_at is null and v.cobro_grupo is not null and v.total > 0) g
    join public.reservas r on r.id = g.reserva_id
   group by g.grupo;
revoke all on public.v_transferencias_pendientes from public, anon, authenticated;

create or replace function public.transferencias_pendientes() returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from public.v_transferencias_pendientes
$$;
revoke execute on function public.transferencias_pendientes() from public, anon, authenticated;

-- Para buscar en Cambios si un cobro fue corregido.
create index if not exists cambios_registro_idx on public.cambios (tabla, registro);

-- Lista para los socios (Caja y gastos → Transferencias por confirmar).
-- Si le corrigieron el monto o el medio, monto_antes y metodo_antes dicen cómo estaba antes de la última corrección.
create or replace function public.admin_transferencias_por_confirmar() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(json_build_object(
            'tipo', t.tipo, 'id', t.id, 'monto', t.monto, 'registro', t.registro,
            'registro_nombre', coalesce(nullif(a.nombre, ''), split_part(t.registro, '@', 1)),
            'creado_at', t.creado_at, 'nota', t.nota, 'detalle', t.detalle,
            'corregido', k.id is not null,
            'monto_antes', case when k.id is not null then t.monto + coalesce((k.detalle #>> '{monto,antes}')::int - (k.detalle #>> '{monto,despues}')::int, 0) end,
            'metodo_antes', case when k.id is not null then coalesce(k.detalle #>> '{metodo,antes}', 'transferencia') end)
          order by t.creado_at)
    from public.v_transferencias_pendientes t
    left join public.admins a on a.email = t.registro
    left join lateral (
      select c.id, c.detalle from public.cambios c
       where (c.tabla, c.registro) in (
               select case t.tipo when 'turno' then 'pagos' when 'venta' then 'ventas' else 'senas_fijos' end, t.id::text where t.tipo <> 'grupo'
               union all select 'pagos', p.id::text from public.pagos p where t.tipo = 'grupo' and p.cobro_grupo = t.id and p.anulado_at is null
               union all select 'ventas', v.id::text from public.ventas v where t.tipo = 'grupo' and v.cobro_grupo = t.id and v.anulada_at is null)
         and c.operacion = 'cambio'
         and (c.detalle ? 'monto' or c.detalle ? 'metodo')
       order by c.id desc limit 1) k on true), '[]');
end $$;

-- Un socio confirma (p_llego = true) o rechaza (false) una transferencia pendiente.
-- p_monto = el monto que vio en pantalla: si mientras tanto lo corrigieron, no se confirma ni se rechaza.
-- Rechazar anula el registro: el turno vuelve a deber esa plata · la venta se anula y devuelve el stock ·
-- la seña del fijo deja de contar.
drop function if exists public.admin_verificar_transferencia(text, uuid, boolean);
create or replace function public.admin_verificar_transferencia(p_tipo text, p_id uuid, p_llego boolean, p_monto int default null)
returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio(); v_estado text := case when p_llego then 'confirmada' else 'rechazada' end;
        v_reserva uuid; v_monto int; v_venta uuid; v_pago uuid; v_grupo uuid; v_total int;
begin
  if p_llego is null then raise exception 'Elegí si llegó o no.'; end if;
  if p_monto is null then raise exception 'Actualizá la página y volvé a intentar.'; end if; -- pantalla vieja abierta
  -- Cobro de la cuenta de un turno: siempre entero, aunque pidan una de sus partes.
  if p_tipo = 'turno' then select cobro_grupo into v_grupo from public.pagos where id = p_id;
  elsif p_tipo = 'venta' then select cobro_grupo into v_grupo from public.ventas where id = p_id; end if;
  if v_grupo is not null then p_tipo := 'grupo'; p_id := v_grupo; end if;
  -- Bloquea la fila: si la están corrigiendo, espera y lee el monto nuevo.
  if p_tipo = 'turno' then
    select monto, reserva_id into v_monto, v_reserva from public.pagos
     where id = p_id and verificacion = 'pendiente' and anulado_at is null for update;
  elsif p_tipo = 'venta' then
    select total into v_monto from public.ventas
     where id = p_id and verificacion = 'pendiente' and anulada_at is null for update;
  elsif p_tipo = 'sena_fijo' then
    select monto into v_monto from public.senas_fijos
     where id = p_id and verificacion = 'pendiente' and anulado_at is null for update;
  elsif p_tipo = 'grupo' then
    select id, reserva_id, monto into v_pago, v_reserva, v_monto from public.pagos
     where cobro_grupo = p_id and verificacion = 'pendiente' and anulado_at is null for update;
    select id, total + coalesce(v_monto, 0) into v_venta, v_total from public.ventas
     where cobro_grupo = p_id and verificacion = 'pendiente' and anulada_at is null for update;
    v_monto := coalesce(v_total, v_monto);
  else
    raise exception 'Tipo de transferencia inválido.';
  end if;
  if v_monto is null then raise exception 'Esa transferencia ya no está pendiente.'; end if;
  if v_monto <> p_monto then
    raise exception 'Corrigieron el monto: era % y ahora es %. Actualizá la lista y volvé a revisarla.', '$' || p_monto, '$' || v_monto;
  end if;

  if p_tipo = 'turno' then v_pago := p_id; elsif p_tipo = 'venta' then v_venta := p_id; end if;
  if v_pago is not null then
    update public.pagos set verificacion = v_estado, verificada_por = v_email, verificada_at = now() where id = v_pago;
  end if;
  if v_venta is not null then
    update public.ventas set verificacion = v_estado, verificada_por = v_email, verificada_at = now() where id = v_venta;
  end if;
  if not p_llego and v_pago is not null then
    update public.pagos set anulado_at = now(), anulado_por = v_email where id = v_pago;
    perform recalcular_cobrado(v_reserva);
  end if;
  if not p_llego and v_venta is not null then perform admin_anular_venta(v_venta); end if;
  if p_tipo = 'sena_fijo' then
    update public.senas_fijos set verificacion = v_estado, verificada_por = v_email, verificada_at = now(),
                                  anulado_at = case when p_llego then null else now() end,
                                  anulado_por = case when p_llego then null else v_email end
     where id = p_id;
  end if;
end $$;

-- Corregir un cobro mal cargado. p_tipo: turno | venta | sena_fijo.
--   Cobros de turnos y señas de fijos: monto, medio y nota. Ventas: medio y nota (el total sale de los productos).
--   Un cobro de la cuenta de un turno (cobro_grupo) cambia de medio entero; el monto, sólo en la parte del turno.
--   Quién puede y hasta cuándo: motivo_no_corregir (sobre los datos anteriores al cambio).
--   No cambia la fecha ni quién lo cobró. p_nota null = dejar la nota como está. Queda en Cambios.
create or replace function public.admin_corregir_cobro(p_tipo text, p_id uuid, p_monto int, p_metodo text, p_nota text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  p public.pagos; v public.ventas; sf public.senas_fijos;
  v_grupo uuid;
  v_quien text; v_metodo text; v_verif text; v_creado timestamptz; v_monto int; v_nota text;
  v_clase text; v_anulado boolean;
  v_motivo text;
  v_verif_nueva text;
  v_nota_nueva text;
  v_antes int; v_despues int;  -- total del cobro (el grupo entero)
begin
  perform exigir_admin();

  -- 1) Bloquea la fila (y la otra parte del mismo cobro): si un socio la está confirmando, espera y lee cómo quedó.
  if p_tipo = 'turno' then
    select cobro_grupo into v_grupo from public.pagos where id = p_id;
    select * into p from public.pagos where id = p_id for update;
    select * into v from public.ventas where cobro_grupo = v_grupo and anulada_at is null for update;
    select p.cobrado_por, p.metodo, p.verificacion, p.creado_at, p.monto, p.nota, p.anulado_at is not null,
           case when p.monto < 0 then 'devolucion' else 'cobro' end
      into v_quien, v_metodo, v_verif, v_creado, v_monto, v_nota, v_anulado, v_clase;
  elsif p_tipo = 'venta' then
    select cobro_grupo into v_grupo from public.ventas where id = p_id;
    select * into p from public.pagos where cobro_grupo = v_grupo and anulado_at is null for update;
    select * into v from public.ventas where id = p_id for update;
    select v.vendido_por, v.metodo, v.verificacion, v.creado_at, v.total, v.nota, v.anulada_at is not null, 'cobro'
      into v_quien, v_metodo, v_verif, v_creado, v_monto, v_nota, v_anulado, v_clase;
  elsif p_tipo = 'sena_fijo' then
    select * into sf from public.senas_fijos where id = p_id for update;
    select sf.quien, sf.metodo, sf.verificacion, sf.creado_at, sf.monto, sf.nota, sf.anulado_at is not null, sf.tipo
      into v_quien, v_metodo, v_verif, v_creado, v_monto, v_nota, v_anulado, v_clase;
  else
    raise exception 'Tipo de cobro inválido.';
  end if;
  if v_monto is null then raise exception 'No encontramos ese cobro.'; end if;

  -- 2) ¿Puede? (con el medio y el estado de antes)
  v_motivo := motivo_no_corregir(v_clase, v_quien, v_metodo, v_verif, v_creado, v_anulado);
  if v_motivo is not null then raise exception '%', v_motivo; end if;

  -- 3) Controla los datos nuevos. "Otro" (cobros viejos) sólo se puede dejar como estaba.
  if p_metodo is null or (p_metodo not in ('efectivo', 'transferencia') and p_metodo <> v_metodo) then
    raise exception 'Elegí efectivo o transferencia.';
  end if;
  if p_tipo = 'venta' then
    if p_monto is not null and p_monto <> v_monto then
      raise exception 'El total de una venta sale de los productos: no se puede corregir.';
    end if;
    if v.consumo_socio and p_metodo = 'efectivo' then raise exception 'Los consumos de socio no se pagan en efectivo.'; end if;
    p_monto := v_monto;
  elsif coalesce(p_monto, 0) <= 0 then
    raise exception 'Poné un monto mayor a 0.';
  end if;
  v_nota_nueva := coalesce(trim(p_nota), v_nota);
  v_antes := coalesce(p.monto, 0) + coalesce(v.total, 0) + coalesce(sf.monto, 0);
  v_despues := v_antes - v_monto + p_monto;

  -- 4) Si cambia el medio, se recalcula si falta que un socio confirme. Cuenta quién lo cobró, no quién lo corrige.
  v_verif_nueva := case
    when p_metodo = v_metodo then v_verif
    when p_metodo = 'transferencia' and not exists (select 1 from public.admins where email = v_quien and rol = 'socio') then 'pendiente'
    else 'no_aplica' end;

  -- Dos correcciones a la vez de la misma persona, reserva o turno fijo: de a una (abajo se miran los totales).
  perform pg_advisory_xact_lock(hashtext('caja:' || v_quien));
  if p.id is not null then perform 1 from public.reservas where id = p.reserva_id for no key update; end if;
  if sf.id is not null then perform 1 from public.turnos_fijos where id = sf.turno_fijo_id for update; end if;

  -- 5) Guarda. (El registro en Cambios lo hace el trigger; el pago va último: es el que tiene el monto anterior.)
  if v.id is not null then
    update public.ventas set metodo = p_metodo, nota = v_nota_nueva, verificacion = v_verif_nueva where id = v.id;
  end if;
  if p.id is not null then
    update public.pagos set monto = case when p_tipo = 'turno' then p_monto else monto end,
                            metodo = p_metodo, nota = v_nota_nueva, verificacion = v_verif_nueva where id = p.id;
    perform recalcular_cobrado(p.reserva_id);
    if v_despues < v_antes and (select cobrado from public.reservas where id = p.reserva_id) < 0 then
      raise exception 'No se puede bajar tanto: de esa reserva ya se devolvió más plata.';
    end if;
  end if;
  if sf.id is not null then
    update public.senas_fijos set monto = p_monto, metodo = p_metodo, nota = v_nota_nueva, verificacion = v_verif_nueva where id = sf.id;
    if p_monto < v_monto and sena_fijo_saldo(sf.turno_fijo_id) < 0 then
      raise exception 'No se puede bajar tanto: de esa seña ya se usó o se devolvió más plata.';
    end if;
  end if;

  -- 6) Efectivo ya rendido: si la corrección le saca efectivo a la caja, lo que queda tiene que cubrir las
  --    rendiciones pendientes. Un socio sí puede (la diferencia queda a la vista en Caja).
  if (case when p_metodo = 'efectivo' then v_despues else 0 end) < (case when v_metodo = 'efectivo' then v_antes else 0 end)
     and not es_socio()
     and (select coalesce(sum(c.monto), 0) from public.v_caja c where c.persona = v_quien)
       < (select coalesce(sum(l.monto), 0) from public.liquidaciones l
           where l.persona = v_quien and l.estado = 'pendiente' and l.anulado_at is null) then
    raise exception 'Ese efectivo ya lo rendiste. Pedile a un socio que lo corrija.';
  end if;
end $$;

grant execute on function public.admin_transferencias_por_confirmar(), public.admin_verificar_transferencia(text, uuid, boolean, int),
  public.admin_corregir_cobro(text, uuid, int, text, text) to authenticated;
revoke execute on function public.admin_transferencias_por_confirmar(), public.admin_verificar_transferencia(text, uuid, boolean, int),
  public.admin_corregir_cobro(text, uuid, int, text, text) from public, anon;

-- Caja y gastos: permisos de las funciones nuevas o cambiadas.
grant execute on function public.admin_gastos(date, date), public.admin_guardar_gasto(jsonb), public.admin_anular_gasto(uuid),
  public.admin_reintegros(), public.admin_reintegrar(text, int, text, text, text), public.admin_anular_reintegro(uuid),
  public.admin_categorias_gasto(), public.admin_guardar_categoria_gasto(jsonb), public.admin_mover_categoria_gasto(text, int),
  public.est_balance(date), public.est_caja(), public.mi_caja_detalle(), public.admin_equipo() to authenticated;
revoke execute on function public.admin_gastos(date, date), public.admin_guardar_gasto(jsonb), public.admin_anular_gasto(uuid),
  public.admin_reintegros(), public.admin_reintegrar(text, int, text, text, text), public.admin_anular_reintegro(uuid),
  public.admin_categorias_gasto(), public.admin_guardar_categoria_gasto(jsonb), public.admin_mover_categoria_gasto(text, int),
  public.est_balance(date), public.est_caja(), public.mi_caja_detalle(), public.admin_equipo() from public, anon;
revoke execute on function public.saldo_reintegro(text) from public, anon, authenticated;

-- Cuentas de los socios --------------------------------------------------------------------------------
create or replace function public.cargado_cuenta_socio(p_socio text) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(v.total), 0)::int
    from public.cupon_usos u
    join public.ventas v on v.id = u.venta_id
   where u.persona = p_socio and v.metodo = 'cuenta_socio' and v.anulada_at is null and u.anulado_at is null
$$;

create or replace function public.saldo_cuenta_socio(p_socio text) returns int
language sql stable security definer set search_path = public as $$
  select cargado_cuenta_socio(p_socio)
       - coalesce((select sum(monto) from public.pagos_cuenta_socio where socio = p_socio and anulado_at is null), 0)::int
$$;

create or replace function public.admin_cuentas_socios() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return json_build_object(
    'cuentas', coalesce((select json_agg(json_build_object(
                   'socio', s.email, 'nombre', coalesce(nullif(s.nombre, ''), split_part(s.email, '@', 1)),
                   'cargado', cargado_cuenta_socio(s.email),
                   'pagado', cargado_cuenta_socio(s.email) - saldo_cuenta_socio(s.email),
                   'saldo', saldo_cuenta_socio(s.email),
                   'a_reintegrar', greatest(saldo_reintegro(s.email), 0),
                   'movimientos', (select json_agg(m order by m.fecha desc) from (
                       select v.creado_at fecha, 'cargo' tipo, v.total monto, u.codigo detalle, v.id
                         from public.cupon_usos u join public.ventas v on v.id = u.venta_id
                        where u.persona = s.email and v.metodo = 'cuenta_socio' and v.anulada_at is null and u.anulado_at is null
                       union all
                       select p.creado_at, 'pago', p.monto, p.medio, p.id
                         from public.pagos_cuenta_socio p where p.socio = s.email and p.anulado_at is null) m))
                 order by saldo_cuenta_socio(s.email) desc, s.nombre)
      from public.admins s
     where s.rol = 'socio'
       and (cargado_cuenta_socio(s.email) > 0 or exists (select 1 from public.pagos_cuenta_socio p where p.socio = s.email))), '[]'),
    'pagos', coalesce((select json_agg(json_build_object('id', p.id, 'socio', p.socio,
                   'nombre', coalesce(nullif(a.nombre, ''), split_part(p.socio, '@', 1)), 'monto', p.monto, 'medio', p.medio,
                   'nota', p.nota, 'creado_por', p.creado_por, 'creado_at', p.creado_at, 'anulado_at', p.anulado_at,
                   'anulado_por', p.anulado_por) order by p.creado_at desc)
      from (select * from public.pagos_cuenta_socio order by creado_at desc limit 200) p
      left join public.admins a on a.email = p.socio), '[]'));
end $$;

create or replace function public.admin_pagar_cuenta_socio(p_socio text, p_monto int, p_medio text, p_nota text default '')
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_socio text := lower(trim(coalesce(p_socio, '')));
  v_saldo int;
  v_id uuid;
begin
  if not exists (select 1 from public.admins where email = v_socio and rol = 'socio') then
    raise exception 'Elegí el socio.';
  end if;
  -- Mismo candado que los reintegros: la compensación toca las dos cuentas.
  perform pg_advisory_xact_lock(hashtext('reintegro:' || v_socio));
  v_saldo := saldo_cuenta_socio(v_socio);
  if coalesce(p_monto, 0) <= 0 then raise exception 'Poné un monto mayor a 0.'; end if;
  if v_saldo <= 0 then raise exception 'Ese socio no debe nada en su cuenta.'; end if;
  if p_monto > v_saldo then raise exception 'Debe % : no se puede pagar más.', '$' || v_saldo; end if;
  if p_medio is null or p_medio not in ('transferencia', 'compensacion') then
    raise exception 'Elegí cómo paga: transferencia o compensar con lo que el club le debe (en efectivo, no).';
  end if;
  if p_medio = 'compensacion' and p_monto > saldo_reintegro(v_socio) then
    raise exception 'El club le debe % : no se puede compensar más.', '$' || greatest(saldo_reintegro(v_socio), 0);
  end if;
  insert into public.pagos_cuenta_socio (socio, monto, medio, nota, creado_por)
  values (v_socio, p_monto, p_medio, coalesce(trim(p_nota), ''), v_email)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.admin_anular_pago_cuenta_socio(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  update public.pagos_cuenta_socio set anulado_at = now(), anulado_por = v_email where id = p_id and anulado_at is null;
  if not found then raise exception 'Ese pago ya estaba anulado.'; end if;
end $$;

create or replace function public.mi_cuenta_socio() returns int
language plpgsql stable security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  return saldo_cuenta_socio(v_email);
end $$;


-- Permisos de cuentas de socios ------------------------------------------------------------------------------------------------
grant execute on function public.admin_cuentas_socios(), public.admin_pagar_cuenta_socio(text, int, text, text),
  public.admin_anular_pago_cuenta_socio(uuid), public.mi_cuenta_socio(), public.admin_reintegros() to authenticated;
revoke execute on function public.admin_cuentas_socios(), public.admin_pagar_cuenta_socio(text, int, text, text),
  public.admin_anular_pago_cuenta_socio(uuid), public.mi_cuenta_socio(), public.admin_reintegros() from public, anon;
revoke execute on function public.cargado_cuenta_socio(text), public.saldo_cuenta_socio(text), public.saldo_reintegro(text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 22. COMISIONES DE LA EMPLEADA (por turno efectivo, liquidadas por semana)
--     Turno efectivo: cliente/fijo/partido confirmado y terminado (y 'ausente' si
--     configuracion.comision_cuenta_ausentes). Semana lunes–domingo, hora Argentina.
-- ---------------------------------------------------------------------

-- Liquidaciones de comisiones (una fila por semana; al anular y volver a cerrar se reusa la misma fila) ---
create table if not exists public.liquidaciones_comision (
  id              uuid primary key default gen_random_uuid(),
  semana          date not null unique check (extract(isodow from semana) = 1),   -- lunes
  cantidad        int  not null check (cantidad >= 0),
  horas           numeric(8,2) not null default 0,
  comision_turno  int  not null check (comision_turno >= 0),
  cuenta_ausentes boolean not null default false,  -- cómo estaba la configuración al cerrar
  total           int  not null check (total >= 0),
  detalle         jsonb not null default '[]',
  cerrada_por     text not null,
  cerrada_at      timestamptz not null default now(),
  pagada_at       timestamptz,
  pagada_por      text,
  gasto_id        uuid references public.gastos(id) on delete set null,
  anulada_at      timestamptz,
  anulada_por     text
);

revoke all on public.liquidaciones_comision from anon;
alter table public.liquidaciones_comision enable row level security;
drop policy if exists socios_todo on public.liquidaciones_comision;
create policy socios_todo on public.liquidaciones_comision for all to authenticated using (public.es_socio()) with check (public.es_socio());
drop trigger if exists registrar_cambio on public.liquidaciones_comision;
create trigger registrar_cambio after insert or update or delete on public.liquidaciones_comision
  for each row execute function public.registrar_cambio();

-- Cálculo -----------------------------------------------------------------------------------------------
-- Lunes de la semana de una fecha (sin pasar por zonas horarias).
create or replace function public.lunes_de(p_fecha date) returns date
language sql immutable as $$ select p_fecha - (extract(isodow from p_fecha)::int - 1) $$;

-- Cálculo en vivo de una semana (sin permisos: lo usan las funciones de abajo).
create or replace function public.calcular_comisiones_semana(p_lunes date) returns jsonb
language sql stable security definer set search_path = public as $$
  with s as (
    select lunes_de(p_lunes) lunes,
           lunes_de(p_lunes)::timestamp at time zone 'America/Argentina/Buenos_Aires' desde,
           (lunes_de(p_lunes) + 7)::timestamp at time zone 'America/Argentina/Buenos_Aires' hasta),
  cfg as (select comision_turno, comision_cuenta_ausentes from public.configuracion where id = 1),
  t as (
    select r.* from public.reservas r, s, cfg
     where r.tipo in ('cliente', 'fijo', 'partido')
       and (r.estado = 'confirmada' or (r.estado = 'ausente' and cfg.comision_cuenta_ausentes))
       and r.fin <= now()
       and r.inicio >= s.desde and r.inicio < s.hasta)
  select jsonb_build_object(
    'semana', s.lunes, 'hasta', s.lunes + 6,
    'terminada', now() >= s.hasta,
    'cantidad', (select count(*) from t),
    'horas', coalesce((select round(sum(extract(epoch from t.fin - t.inicio)) / 3600.0, 2) from t), 0),
    'comision_turno', cfg.comision_turno,
    'cuenta_ausentes', cfg.comision_cuenta_ausentes,
    'total', (select count(*) from t) * cfg.comision_turno,
    'detalle', coalesce((select jsonb_agg(jsonb_build_object(
                  'id', t.id,
                  'fecha', (t.inicio at time zone 'America/Argentina/Buenos_Aires')::date,
                  'hora', to_char(t.inicio at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI'),
                  'hora_fin', to_char(t.fin at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI'),
                  'horas', round(extract(epoch from t.fin - t.inicio) / 3600.0, 2),
                  'tipo', t.tipo, 'estado', t.estado, 'nombre', t.nombre) order by t.inicio) from t), '[]'))
  from s, cfg
$$;

-- Una semana: la foto guardada si está cerrada; si no, el cálculo en vivo. La ven socios y empleados.
create or replace function public.comisiones_semana(p_lunes date) returns json
language plpgsql stable security definer set search_path = public as $$
declare l public.liquidaciones_comision; v_lunes date;
begin
  perform exigir_admin();
  if p_lunes is null then raise exception 'Elegí una semana.'; end if;
  v_lunes := lunes_de(p_lunes);
  select * into l from public.liquidaciones_comision where semana = v_lunes and anulada_at is null;
  if not found then
    return (calcular_comisiones_semana(v_lunes) || jsonb_build_object('estado', 'abierta'))::json;
  end if;
  return json_build_object(
    'semana', l.semana, 'hasta', l.semana + 6, 'terminada', true,
    'cantidad', l.cantidad, 'horas', l.horas, 'comision_turno', l.comision_turno, 'cuenta_ausentes', l.cuenta_ausentes,
    'total', l.total, 'detalle', l.detalle,
    'estado', case when l.pagada_at is null then 'cerrada' else 'pagada' end,
    'cerrada_por', l.cerrada_por, 'cerrada_at', l.cerrada_at, 'pagada_por', l.pagada_por, 'pagada_at', l.pagada_at,
    'medio_pago', (select g.medio from public.gastos g where g.id = l.gasto_id));
end $$;

-- Las últimas p_cantidad semanas ya terminadas (la más nueva primero), con cantidad, total y estado.
create or replace function public.comisiones_semanas(p_cantidad int default 12) returns json
language plpgsql stable security definer set search_path = public as $$
declare v_actual date := lunes_de(hoy_ar());
begin
  perform exigir_admin();
  return coalesce((select json_agg(json_build_object(
             'semana', x.lunes, 'hasta', x.lunes + 6,
             'cantidad', coalesce(l.cantidad, (c ->> 'cantidad')::int),
             'horas', coalesce(l.horas, (c ->> 'horas')::numeric),
             'total', coalesce(l.total, (c ->> 'total')::int),
             'estado', case when l.id is null then 'abierta' when l.pagada_at is null then 'cerrada' else 'pagada' end,
             'liquidada', l.id is not null)
           order by x.lunes desc)
    from (select (v_actual - 7 * g)::date lunes from generate_series(1, least(greatest(coalesce(p_cantidad, 12), 1), 52)) g) x
    left join public.liquidaciones_comision l on l.semana = x.lunes and l.anulada_at is null
    cross join lateral (select case when l.id is null then calcular_comisiones_semana(x.lunes) end c) k), '[]');
end $$;

-- Cerrar, pagar y anular (sólo socios) -------------------------------------------------------------------
create or replace function public.admin_cerrar_comisiones(p_lunes date) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_lunes date := lunes_de(p_lunes);
  v_hasta timestamptz := (lunes_de(p_lunes) + 7)::timestamp at time zone 'America/Argentina/Buenos_Aires';
  c jsonb;
  l public.liquidaciones_comision;
  v_existe boolean;
  v_id uuid;
begin
  if p_lunes is null then raise exception 'Elegí una semana.'; end if;
  if now() < v_hasta then raise exception 'La semana todavía no terminó: se puede cerrar desde el lunes.'; end if;
  if exists (select 1 from public.reservas r
              where r.tipo in ('cliente', 'fijo', 'partido') and r.estado = 'confirmada' and r.fin > now()
                and r.inicio >= v_lunes::timestamp at time zone 'America/Argentina/Buenos_Aires' and r.inicio < v_hasta) then
    raise exception 'Hay un turno de esa semana que todavía no terminó. Cerrala cuando termine.';
  end if;
  perform pg_advisory_xact_lock(hashtext('comisiones:' || v_lunes));
  select * into l from public.liquidaciones_comision where semana = v_lunes for update;
  v_existe := found;
  if v_existe and l.anulada_at is null then raise exception 'Esa semana ya está cerrada.'; end if;
  c := calcular_comisiones_semana(v_lunes);
  if v_existe then
    update public.liquidaciones_comision
       set cantidad = (c ->> 'cantidad')::int, horas = (c ->> 'horas')::numeric, comision_turno = (c ->> 'comision_turno')::int,
           cuenta_ausentes = (c ->> 'cuenta_ausentes')::boolean, total = (c ->> 'total')::int, detalle = c -> 'detalle',
           cerrada_por = v_email, cerrada_at = now(), pagada_at = null, pagada_por = null, gasto_id = null,
           anulada_at = null, anulada_por = null
     where id = l.id
    returning id into v_id;
  else
    insert into public.liquidaciones_comision (semana, cantidad, horas, comision_turno, cuenta_ausentes, total, detalle, cerrada_por)
    values (v_lunes, (c ->> 'cantidad')::int, (c ->> 'horas')::numeric, (c ->> 'comision_turno')::int,
            (c ->> 'cuenta_ausentes')::boolean, (c ->> 'total')::int, c -> 'detalle', v_email)
    returning id into v_id;
  end if;
  return v_id;
end $$;

-- Marca pagada una semana cerrada: crea el gasto (categoría Sueldos) desde la cuenta del club o la caja del socio.
create or replace function public.admin_pagar_comisiones(p_lunes date, p_medio text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_lunes date := lunes_de(p_lunes);
  l public.liquidaciones_comision;
  v_gasto uuid;
  v_cat text;
begin
  if p_medio is null or p_medio not in ('cuenta', 'caja') then
    raise exception 'Elegí cómo se paga: desde la cuenta del club o con el efectivo de tu caja.';
  end if;
  perform pg_advisory_xact_lock(hashtext('comisiones:' || v_lunes));
  select * into l from public.liquidaciones_comision where semana = v_lunes and anulada_at is null for update;
  if not found then raise exception 'Primero cerrá la semana.'; end if;
  if l.pagada_at is not null then raise exception 'Esa semana ya está pagada.'; end if;
  if l.total <= 0 then raise exception 'Esa semana no tiene comisiones para pagar.'; end if;
  -- Categoría Sueldos: la que ya exista (por clave o por nombre); si no hay, se crea.
  select clave into v_cat from public.categorias_gasto
   where clave = 'sueldos' or lower(nombre) = 'sueldos' order by (clave = 'sueldos') desc limit 1;
  if v_cat is null then
    insert into public.categorias_gasto (clave, nombre, orden)
    values ('sueldos', 'Sueldos', (select coalesce(max(orden), 0) + 1 from public.categorias_gasto))
    returning clave into v_cat;
  end if;
  insert into public.gastos (fecha, concepto, categoria, monto, medio, pagado_por, nota, creado_por)
  values (hoy_ar(),
          'Comisiones semana ' || to_char(l.semana, 'DD/MM') || ' al ' || to_char(l.semana + 6, 'DD/MM')
            || ' (' || l.cantidad || ' turnos)',
          v_cat, l.total, p_medio, case when p_medio = 'caja' then v_email else '' end, '', v_email)
  returning id into v_gasto;
  update public.liquidaciones_comision set pagada_at = now(), pagada_por = v_email, gasto_id = v_gasto where id = l.id;
  return v_gasto;
end $$;

-- Anula el cierre (vuelve a quedar abierta, con el cálculo en vivo). Si estaba pagada, anula también el gasto.
create or replace function public.admin_anular_comisiones(p_lunes date) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_lunes date := lunes_de(p_lunes);
  l public.liquidaciones_comision;
begin
  perform pg_advisory_xact_lock(hashtext('comisiones:' || v_lunes));
  select * into l from public.liquidaciones_comision where semana = v_lunes and anulada_at is null for update;
  if not found then raise exception 'Esa semana no está cerrada.'; end if;
  if l.gasto_id is not null then
    update public.gastos set anulado_at = now(), anulado_por = v_email where id = l.gasto_id and anulado_at is null;
  end if;
  update public.liquidaciones_comision set anulada_at = now(), anulada_por = v_email where id = l.id;
end $$;

-- Permisos ------------------------------------------------------------------------------------------------
grant execute on function public.comisiones_semana(date), public.comisiones_semanas(int), public.admin_cerrar_comisiones(date),
  public.admin_pagar_comisiones(date, text), public.admin_anular_comisiones(date), public.admin_guardar_config(jsonb) to authenticated;
revoke execute on function public.comisiones_semana(date), public.comisiones_semanas(int), public.admin_cerrar_comisiones(date),
  public.admin_pagar_comisiones(date, text), public.admin_anular_comisiones(date), public.admin_guardar_config(jsonb) from public, anon;
revoke execute on function public.calcular_comisiones_semana(date) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 23. CUENTA POR TURNO
--     Se cargan consumos en un turno sin cobrarlos; al final se cobra todo (o por partes) y se cierra la cancha.
--     · El stock baja al CARGAR el consumo. Sin cobrar no es ingreso ni caja: al cobrarlo se crea la venta
--       (ventas / venta_items) con el precio y costo guardados, así caja, ingresos y estadísticas no cambian.
--     · Cada cobro crea un pago (parte del turno) y/o una venta (consumos) unidos por cobro_grupo:
--       se confirma, se rechaza y se corrige entero.
--     · Orden de bloqueo en todas las funciones: pagos → ventas → reserva → cuenta → consumos → productos.
-- ---------------------------------------------------------------------

grant select, insert, update, delete on public.cuentas, public.cuenta_items to authenticated;
revoke all on public.cuentas, public.cuenta_items from anon;
do $$
declare t text;
begin
  foreach t in array array['cuentas', 'cuenta_items'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists socios_todo on public.%I', t);
    execute format('create policy socios_todo on public.%I for all to authenticated using (public.es_socio()) with check (public.es_socio())', t);
    execute format('drop trigger if exists registrar_cambio on public.%I', t);
    execute format('create trigger registrar_cambio after insert or update or delete on public.%I
                    for each row execute function public.registrar_cambio()', t);
  end loop;
end $$;

-- Consumos sin cobrar de un turno, en $.
create or replace function public.cuenta_consumos(p_reserva uuid) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(i.cantidad * i.precio_unit), 0)::int
    from public.cuentas c join public.cuenta_items i on i.cuenta_id = c.id
   where c.reserva_id = p_reserva and i.venta_id is null and i.anulado_at is null
$$;

-- *** DEFINICIÓN ÚNICA DEL SALDO *** lo que falta pagar del turno (sólo si está confirmado) + consumos sin cobrar.
create or replace function public.cuenta_saldo(p_reserva uuid) returns int
language sql stable security definer set search_path = public as $$
  select (select case when r.estado = 'confirmada' then greatest(r.precio - r.cobrado, 0) else 0 end
            from public.reservas r where r.id = p_reserva) + cuenta_consumos(p_reserva)
$$;

-- Terminó y falta cerrarla. Los turnos anteriores a esta versión (configuracion.cuentas_desde) no cuentan, salvo que
-- les hayan cargado consumos. Un turno cancelado o "no vino" cuenta sólo si le quedaron consumos sin cobrar.
create or replace function public.cuenta_sin_cerrar(p_reserva uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select r.tipo <> 'bloqueo' and coalesce(c.estado, 'abierta') = 'abierta'
         and case when r.estado = 'confirmada'
                  then r.fin <= now() and (r.fin > (select cuentas_desde from public.configuracion where id = 1)
                                             or exists (select 1 from public.cuenta_items i where i.cuenta_id = c.id))
                  else cuenta_consumos(r.id) > 0 end
    from public.reservas r left join public.cuentas c on c.reserva_id = r.id
   where r.id = p_reserva
$$;

create or replace function public.canchas_sin_cerrar() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'inicio', r.inicio, 'nombre', r.nombre, 'saldo', cuenta_saldo(r.id))
                            order by r.inicio), '[]')
    from public.reservas r
   where (r.id in (select reserva_id from public.cuentas where estado = 'abierta')
          or (r.fin <= now() and r.fin > (select cuentas_desde from public.configuracion where id = 1) and r.estado = 'confirmada'))
     and cuenta_sin_cerrar(r.id)
$$;

create or replace function public.pesos_txt(p_monto int) returns text
language sql immutable as $$ select '$ ' || replace(to_char(p_monto, 'FM999,999,999,990'), ',', '.') $$;

-- Bloquea la reserva y su cuenta (la crea si no existe).
create or replace function public.cuenta_bloquear(p_reserva uuid, p_email text) returns public.cuentas
language plpgsql security definer set search_path = public as $$
declare c public.cuentas;
begin
  perform 1 from public.reservas where id = p_reserva and tipo <> 'bloqueo' for no key update;
  if not found then raise exception 'No encontramos ese turno.'; end if;
  insert into public.cuentas (reserva_id, abierta_por) values (p_reserva, p_email) on conflict (reserva_id) do nothing;
  select * into c from public.cuentas where reserva_id = p_reserva for update;
  return c;
end $$;

-- Una cuenta cerrada a la que le aparece saldo se reabre sola. Si se cerró con deuda, se reabre sólo si la deuda
-- crece; si se va pagando, baja hasta $0 y queda cerrada.
create or replace function public.cuenta_revisar(p_reserva uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c public.cuentas; v_saldo int;
begin
  select * into c from public.cuentas where reserva_id = p_reserva and estado = 'cerrada' for update;
  if not found then return; end if;
  v_saldo := cuenta_saldo(p_reserva);
  if v_saldo > c.deuda then
    update public.cuentas set estado = 'abierta', cerrada_por = null, cerrada_at = null, deuda = 0 where id = c.id;
  elsif v_saldo < c.deuda then
    update public.cuentas set deuda = v_saldo where id = c.id;
  end if;
end $$;

-- Cualquier cambio en lo cobrado, el precio o el estado de la reserva revisa la cuenta (cobros, correcciones,
-- anulaciones, cupones, cambio de precio…).
create or replace function public.reserva_revisar_cuenta() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.cobrado, new.precio, new.estado) is distinct from (old.cobrado, old.precio, old.estado) then
    perform cuenta_revisar(new.id);
  end if;
  return new;
end $$;
drop trigger if exists cuenta_revisar on public.reservas;
create trigger cuenta_revisar after update of cobrado, precio, estado on public.reservas
  for each row execute function public.reserva_revisar_cuenta();

-- Un turno con consumos sin cobrar no se cancela, no se marca "No vino" ni vuelve a quedar pendiente.
create or replace function public.reserva_controlar_consumos() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_consumos int;
begin
  if old.estado = 'confirmada' and new.estado in ('cancelada', 'ausente', 'pendiente') then
    v_consumos := cuenta_consumos(new.id);
    if v_consumos > 0 then
      if not es_admin() then raise exception 'Este turno tiene consumos sin pagar. Hablá con el club.'; end if;
      raise exception 'Este turno tiene % de consumos sin cobrar. Abrí la cuenta, cobralos o quitalos, y volvé a intentar.', pesos_txt(v_consumos);
    end if;
  end if;
  return new;
end $$;
drop trigger if exists controlar_consumos on public.reservas;
create trigger controlar_consumos before update of estado on public.reservas
  for each row execute function public.reserva_controlar_consumos();

-- Separa p_cantidad unidades de un consumo en otra fila (con su movimiento de stock) y devuelve esa fila.
-- Si es todo el consumo, devuelve la misma. (interna)
create or replace function public.cuenta_partir_item(p_item uuid, p_cantidad int) returns uuid
language plpgsql security definer set search_path = public as $$
declare i public.cuenta_items; v_id uuid;
begin
  select * into i from public.cuenta_items where id = p_item for update;
  if p_cantidad = i.cantidad then return i.id; end if;
  update public.cuenta_items set cantidad = cantidad - p_cantidad where id = i.id;
  insert into public.cuenta_items (cuenta_id, producto_id, nombre, cantidad, precio_unit, costo_unit, quien, creado_at)
  values (i.cuenta_id, i.producto_id, i.nombre, p_cantidad, i.precio_unit, i.costo_unit, i.quien, i.creado_at)
  returning id into v_id;
  insert into public.movimientos_stock (producto_id, cantidad, motivo, quien, nota, creado_at, cuenta_item_id)
  select producto_id, -p_cantidad, motivo, quien, nota, creado_at, v_id
    from public.movimientos_stock where cuenta_item_id = i.id and motivo = 'venta';
  update public.movimientos_stock set cantidad = cantidad + p_cantidad where cuenta_item_id = i.id and motivo = 'venta';
  return v_id;
end $$;

-- Cargar consumos en un turno. p_items = [{producto_id, cantidad, precio_unit?}]. Mismos controles que admin_vender.
create or replace function public.admin_cargar_consumos(p_reserva uuid, p_items jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  c public.cuentas;
  v_item jsonb;
  v_prod public.productos;
  v_cant int;
  v_precio int;
  v_id uuid;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Agregá al menos un producto.'; end if;
  c := cuenta_bloquear(p_reserva, v_email);
  if c.estado = 'cerrada' then raise exception 'Esa cancha ya está cerrada. Un socio puede reabrir la cuenta.'; end if;
  if not exists (select 1 from public.reservas where id = p_reserva and estado = 'confirmada') then
    raise exception 'Sólo se cargan consumos en un turno confirmado.';
  end if;
  for v_item in select x from jsonb_array_elements(p_items) x order by x ->> 'producto_id' loop
    select * into v_prod from public.productos where id = (v_item ->> 'producto_id')::uuid for update;
    if not found then raise exception 'Un producto ya no existe. Actualizá la página.'; end if;
    v_cant := (v_item ->> 'cantidad')::int;
    if coalesce(v_cant, 0) <= 0 then raise exception 'Cantidad inválida para %.', v_prod.nombre; end if;
    v_precio := coalesce(nullif(v_item ->> 'precio_unit', '')::int, v_prod.precio);
    if v_precio < 0 then raise exception 'Precio inválido para %.', v_prod.nombre; end if;
    if v_precio <> v_prod.precio and not es_socio() then
      raise exception 'Sólo un socio puede cambiar el precio de %.', v_prod.nombre;
    end if;
    if v_prod.controla_stock and v_prod.stock < v_cant then
      raise exception 'No alcanza el stock de % (quedan %).', v_prod.nombre, v_prod.stock;
    end if;
    insert into public.cuenta_items (cuenta_id, producto_id, nombre, cantidad, precio_unit, costo_unit, quien)
    values (c.id, v_prod.id, v_prod.nombre, v_cant, v_precio, v_prod.costo, v_email) returning id into v_id;
    if v_prod.controla_stock then
      update public.productos set stock = stock - v_cant where id = v_prod.id;
      insert into public.movimientos_stock (producto_id, cantidad, motivo, cuenta_item_id, quien, nota)
      values (v_prod.id, -v_cant, 'venta', v_id, v_email, 'Consumo en un turno');
    end if;
  end loop;
end $$;

-- Quitar un consumo sin cobrar (o parte: p_cantidad). Devuelve el stock.
create or replace function public.admin_quitar_consumo(p_item uuid, p_cantidad int default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin(); c public.cuentas; i public.cuenta_items; v_id uuid; m record; v_reserva uuid;
begin
  select cu.reserva_id into v_reserva from public.cuenta_items ci join public.cuentas cu on cu.id = ci.cuenta_id where ci.id = p_item;
  if v_reserva is null then raise exception 'No encontramos ese consumo.'; end if;
  c := cuenta_bloquear(v_reserva, v_email);
  select * into i from public.cuenta_items where id = p_item for update;
  if i.anulado_at is not null then raise exception 'Ese consumo ya se había quitado.'; end if;
  if i.venta_id is not null then raise exception 'Ese consumo ya se cobró: no se puede quitar.'; end if;
  if c.estado = 'cerrada' then raise exception 'Esa cancha ya está cerrada. Un socio puede reabrir la cuenta.'; end if;
  if coalesce(p_cantidad, i.cantidad) not between 1 and i.cantidad then raise exception 'Cantidad inválida para %.', i.nombre; end if;
  v_id := cuenta_partir_item(i.id, coalesce(p_cantidad, i.cantidad));
  update public.cuenta_items set anulado_at = now(), anulado_por = v_email where id = v_id;
  for m in select producto_id, cantidad from public.movimientos_stock where cuenta_item_id = v_id and motivo = 'venta' loop
    update public.productos set stock = stock - m.cantidad where id = m.producto_id;
    insert into public.movimientos_stock (producto_id, cantidad, motivo, cuenta_item_id, quien, nota)
    values (m.producto_id, -m.cantidad, 'anulacion', v_id, v_email, 'Consumo quitado del turno');
  end loop;
end $$;

-- Cobrar todo o una parte: p_turno = cuánto del turno · p_items = [{id, cantidad}] consumos sin cobrar.
-- p_saldo = el saldo que se veía en pantalla: si cambió (cobró otro, sumaron algo), no cobra y pide revisar.
create or replace function public.admin_cobrar_cuenta(p_reserva uuid, p_metodo text, p_turno int, p_items jsonb, p_saldo int, p_nota text default '')
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  c public.cuentas;
  i public.cuenta_items;
  x record;
  v_nota text := coalesce(trim(p_nota), '');
  v_turno int := coalesce(p_turno, 0);
  v_saldo int;
  v_falta_turno int;
  v_grupo uuid := gen_random_uuid();
  v_venta uuid;
  v_id uuid;
  v_total int := 0;
begin
  if p_metodo is null or p_metodo not in ('efectivo', 'transferencia') then raise exception 'Elegí efectivo o transferencia.'; end if;
  if v_turno < 0 then raise exception 'El monto del turno no puede ser negativo.'; end if;
  c := cuenta_bloquear(p_reserva, v_email);
  if exists (select 1 from public.reservas where id = p_reserva and estado = 'pendiente') then
    raise exception 'Primero confirmá el pago de la seña de ese turno.';
  end if;
  v_saldo := cuenta_saldo(p_reserva);
  if p_saldo is distinct from v_saldo then
    raise exception 'La cuenta cambió mientras la mirabas: ahora el saldo es %. Revisala y volvé a cobrar.', pesos_txt(v_saldo);
  end if;
  v_falta_turno := v_saldo - cuenta_consumos(p_reserva);
  if v_turno > v_falta_turno then raise exception 'Del turno falta cobrar %: no se puede cobrar más.', pesos_txt(v_falta_turno); end if;

  -- 1) Controla los consumos elegidos.
  for x in select (e ->> 'id')::uuid id, sum((e ->> 'cantidad')::int)::int cantidad, bool_and((e ->> 'cantidad')::int > 0) ok
             from jsonb_array_elements(coalesce(p_items, '[]')) e group by 1 order by 1 loop
    select * into i from public.cuenta_items where id = x.id and cuenta_id = c.id and venta_id is null and anulado_at is null for update;
    if not found then raise exception 'Uno de los consumos ya se cobró o se quitó. Revisá la cuenta.'; end if;
    if x.ok is not true or x.cantidad > i.cantidad then raise exception 'Cantidad inválida para %.', i.nombre; end if;
    v_total := v_total + x.cantidad * i.precio_unit;
  end loop;
  if v_total + v_turno <= 0 then raise exception 'Elegí qué se cobra.'; end if;

  -- 2) La venta, con el precio y el costo del momento en que se cargó. El stock ya bajó: sólo se vinculan los movimientos.
  if jsonb_array_length(coalesce(p_items, '[]')) > 0 then
    insert into public.ventas (vendido_por, metodo, total, nota, cuenta_id, cobro_grupo)
    values (v_email, p_metodo, v_total, v_nota, c.id, v_grupo) returning id into v_venta;
    for x in select (e ->> 'id')::uuid id, sum((e ->> 'cantidad')::int)::int cantidad
               from jsonb_array_elements(p_items) e group by 1 order by 1 loop
      v_id := cuenta_partir_item(x.id, x.cantidad);
      update public.cuenta_items set venta_id = v_venta where id = v_id returning * into i;
      update public.movimientos_stock set venta_id = v_venta where cuenta_item_id = v_id and motivo = 'venta';
      insert into public.venta_items (venta_id, producto_id, nombre, cantidad, precio_unit, subtotal, costo_unit)
      values (v_venta, i.producto_id, i.nombre, i.cantidad, i.precio_unit, i.cantidad * i.precio_unit, i.costo_unit);
    end loop;
  end if;

  -- 3) La parte del turno.
  if v_turno > 0 then
    insert into public.pagos (reserva_id, monto, metodo, cobrado_por, nota, cobro_grupo)
    values (p_reserva, v_turno, p_metodo, v_email, v_nota, v_grupo);
    perform recalcular_cobrado(p_reserva);
  end if;
  perform cuenta_revisar(p_reserva); -- si estaba cerrada con deuda, la baja
  return v_grupo;
end $$;

-- Cerrar la cancha: con saldo $ 0, cualquiera del equipo. Con deuda, sólo un socio y con motivo.
create or replace function public.admin_cerrar_cuenta(p_reserva uuid, p_con_deuda boolean default false, p_nota text default '') returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin(); c public.cuentas; v_saldo int; r public.reservas;
begin
  c := cuenta_bloquear(p_reserva, v_email);
  if c.estado = 'cerrada' then raise exception 'Esa cancha ya está cerrada.'; end if;
  select * into r from public.reservas where id = p_reserva;
  if r.estado = 'pendiente' then raise exception 'Ese turno todavía no está confirmado.'; end if;
  if r.estado = 'confirmada' and r.inicio > now() then raise exception 'La cancha se cierra cuando el turno ya empezó.'; end if;
  v_saldo := cuenta_saldo(p_reserva);
  if v_saldo > 0 then
    if not coalesce(p_con_deuda, false) then raise exception 'Falta cobrar %.', pesos_txt(v_saldo); end if;
    perform exigir_socio();
    if coalesce(trim(p_nota), '') = '' then raise exception 'Escribí por qué se cierra con deuda.'; end if;
  end if;
  update public.cuentas set estado = 'cerrada', cerrada_por = v_email, cerrada_at = now(), deuda = v_saldo, nota = coalesce(trim(p_nota), '')
   where id = c.id;
end $$;

create or replace function public.admin_reabrir_cuenta(p_reserva uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
  update public.cuentas set estado = 'abierta', cerrada_por = null, cerrada_at = null, deuda = 0
   where reserva_id = p_reserva and estado = 'cerrada';
  if not found then raise exception 'Esa cuenta no está cerrada.'; end if;
end $$;

-- La cuenta completa de un turno: saldo, consumos sin cobrar, cobros hechos (cada grupo es una línea) y resumen.
create or replace function public.admin_cuenta(p_reserva uuid) returns json
language plpgsql stable security definer set search_path = public as $$
declare r public.reservas; c public.cuentas;
begin
  perform exigir_admin();
  select * into r from public.reservas where id = p_reserva and tipo <> 'bloqueo';
  if not found then raise exception 'No encontramos ese turno.'; end if;
  select * into c from public.cuentas where reserva_id = p_reserva;
  return (
    with p as (select * from public.pagos where reserva_id = p_reserva and anulado_at is null),
         v as (select * from public.ventas where cuenta_id = c.id and anulada_at is null),
         cobros as (
      select p.creado_at, jsonb_build_object('tipo', 'turno', 'id', p.id, 'turno', p.monto, 'consumos', coalesce(v.total, 0),
               'detalle', (select string_agg(i.cantidad || ' × ' || i.nombre, ', ' order by i.nombre) from public.venta_items i where i.venta_id = v.id),
               'metodo', p.metodo, 'cobrado_por', p.cobrado_por, 'creado_at', p.creado_at, 'nota', p.nota,
               'por_confirmar', p.verificacion = 'pendiente' and es_socio())
             || estado_correccion(case when p.monto < 0 then 'devolucion' else 'cobro' end, p.cobrado_por, p.metodo, p.verificacion, p.creado_at, false) j
        from p left join v on v.cobro_grupo = p.cobro_grupo
      union all
      select v.creado_at, jsonb_build_object('tipo', 'venta', 'id', v.id, 'turno', 0, 'consumos', v.total,
               'detalle', (select string_agg(i.cantidad || ' × ' || i.nombre, ', ' order by i.nombre) from public.venta_items i where i.venta_id = v.id),
               'metodo', v.metodo, 'cobrado_por', v.vendido_por, 'creado_at', v.creado_at, 'nota', v.nota,
               'por_confirmar', v.verificacion = 'pendiente' and es_socio())
             || estado_correccion('cobro', v.vendido_por, v.metodo, v.verificacion, v.creado_at, false)
        from v where not exists (select 1 from p where p.cobro_grupo = v.cobro_grupo)),
         medios as (select metodo, monto from p union all select metodo, total from v)
    select json_build_object(
      'id', r.id, 'nombre', r.nombre, 'inicio', r.inicio, 'fin', r.fin, 'reserva_estado', r.estado, 'precio', r.precio,
      'empezo', r.inicio <= now(), 'termino', r.fin <= now(),
      'estado', coalesce(c.estado, 'abierta'), 'cerrada_por', c.cerrada_por, 'cerrada_at', c.cerrada_at,
      'deuda', coalesce(c.deuda, 0), 'nota', coalesce(c.nota, ''),
      'saldo', cuenta_saldo(r.id), 'saldo_consumos', cuenta_consumos(r.id), 'saldo_turno', cuenta_saldo(r.id) - cuenta_consumos(r.id),
      'total_consumos', cuenta_consumos(r.id) + coalesce((select sum(total) from v), 0),
      'efectivo', coalesce((select sum(monto) from medios where metodo = 'efectivo'), 0),
      'transferencia', coalesce((select sum(monto) from medios where metodo = 'transferencia'), 0),
      'otros', coalesce((select sum(monto) from medios where metodo not in ('efectivo', 'transferencia')), 0),
      'sin_confirmar', coalesce((select sum(monto) from p where verificacion = 'pendiente'), 0)
                     + coalesce((select sum(total) from v where verificacion = 'pendiente'), 0),
      'items', coalesce((select json_agg(json_build_object('id', i.id, 'producto_id', i.producto_id, 'nombre', i.nombre, 'cantidad', i.cantidad,
                            'precio_unit', i.precio_unit, 'quien', i.quien, 'creado_at', i.creado_at) order by i.creado_at, i.id)
                          from public.cuenta_items i where i.cuenta_id = c.id and i.venta_id is null and i.anulado_at is null), '[]'),
      'cobros', coalesce((select json_agg(j order by creado_at desc) from cobros), '[]')));
end $$;

-- Turnos donde se puede anotar un consumo desde Ventas: primero el que está en juego, después los otros de hoy.
create or replace function public.admin_turnos_para_anotar() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  return coalesce((select json_agg(json_build_object('id', r.id, 'nombre', r.nombre, 'inicio', r.inicio, 'fin', r.fin,
                       'en_juego', r.inicio <= now() and r.fin > now(), 'consumos', cuenta_consumos(r.id))
                     order by (r.inicio <= now() and r.fin > now()) desc, r.inicio)
    from public.reservas r left join public.cuentas c on c.reserva_id = r.id
   where r.tipo <> 'bloqueo' and r.estado = 'confirmada' and coalesce(c.estado, 'abierta') = 'abierta'
     and ((r.inicio at time zone 'America/Argentina/Buenos_Aires')::date = hoy_ar() or (r.inicio <= now() and r.fin > now()))), '[]');
end $$;

grant execute on function public.admin_cargar_consumos(uuid, jsonb), public.admin_quitar_consumo(uuid, int),
  public.admin_cobrar_cuenta(uuid, text, int, jsonb, int, text), public.admin_cerrar_cuenta(uuid, boolean, text),
  public.admin_reabrir_cuenta(uuid), public.admin_cuenta(uuid), public.admin_turnos_para_anotar() to authenticated;
revoke execute on function public.admin_cargar_consumos(uuid, jsonb), public.admin_quitar_consumo(uuid, int),
  public.admin_cobrar_cuenta(uuid, text, int, jsonb, int, text), public.admin_cerrar_cuenta(uuid, boolean, text),
  public.admin_reabrir_cuenta(uuid), public.admin_cuenta(uuid), public.admin_turnos_para_anotar() from public, anon;
revoke execute on function public.cuenta_consumos(uuid), public.cuenta_saldo(uuid), public.cuenta_sin_cerrar(uuid),
  public.cuenta_resumen(uuid), public.canchas_sin_cerrar(), public.pesos_txt(int), public.cuenta_bloquear(uuid, text),
  public.cuenta_revisar(uuid), public.reserva_revisar_cuenta(), public.reserva_controlar_consumos(),
  public.cuenta_partir_item(uuid, int) from public, anon, authenticated;
-- Devuelve nombre, celular y cobros: sólo la usan las funciones del panel (antes se podía llamar sin iniciar sesión).
revoke execute on function public.reserva_en(timestamptz, timestamptz) from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- 24. ADS: PUBLICIDAD EMERGENTE DE LA PORTADA (la administran los socios)
-- ---------------------------------------------------------------------
create table if not exists public.ads (
  id              uuid primary key default gen_random_uuid(),
  nombre          text not null check (trim(nombre) <> ''),                     -- interno: no lo ve el cliente
  codigo          text not null check (char_length(codigo) between 1 and 50000), -- HTML; se muestra sólo en un iframe aislado
  desde           date not null,
  hasta           date check (hasta >= desde),                                  -- inclusive; vacío = sin vencimiento
  formato         text not null default 'vertical' check (formato in ('vertical', 'cuadrado', 'horizontal')),
  frecuencia      text not null default 'siempre' check (frecuencia in ('siempre', 'dia')),
  activa          boolean not null default true,
  creado_por      text not null default '',
  creado_at       timestamptz not null default now(),
  actualizado_por text not null default '',
  actualizado_at  timestamptz not null default now()
);

alter table public.ads enable row level security;
drop policy if exists socios_todo on public.ads;
create policy socios_todo on public.ads for all to authenticated using (public.es_socio()) with check (public.es_socio());
grant select, insert, update, delete on public.ads to authenticated;
revoke all on public.ads from anon;

drop trigger if exists registrar_cambio on public.ads;
create trigger registrar_cambio after insert or update or delete on public.ads
  for each row execute function public.registrar_cambio();

-- Lo único que ve el público: un aviso vigente (al azar si hay varios) o null. hoy = fecha de la base, para "una vez por día".
create or replace function public.ad_vigente() returns json
language sql volatile security definer set search_path = public as $$
  select json_build_object('id', a.id, 'codigo', a.codigo, 'formato', a.formato, 'frecuencia', a.frecuencia, 'hoy', hoy_ar())
    from public.ads a
   where a.activa and hoy_ar() between a.desde and coalesce(a.hasta, 'infinity')
     and exists (select 1 from public.configuracion where id = 1 and ads_activos)
   order by random() limit 1
$$;

create or replace function public.admin_ads() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return json_build_object(
    'activos', (select ads_activos from public.configuracion where id = 1),
    'hoy', hoy_ar(),
    'ads', coalesce((select json_agg(to_jsonb(x) - 'orden' order by x.orden, x.desde desc, x.creado_at desc) from (
      select a.*, e.estado, array_position(array['activa', 'programada', 'apagada', 'vencida'], e.estado) orden
        from public.ads a cross join lateral (select case
               when a.hasta < hoy_ar() then 'vencida' when not a.activa then 'apagada'
               when a.desde > hoy_ar() then 'programada' else 'activa' end estado) e) x), '[]'));
end $$;

-- p = {id (vacío = nueva), nombre, codigo, desde, hasta (vacío = sin vencimiento), formato, frecuencia, activa}
create or replace function public.admin_guardar_ad(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email  text := exigir_socio();
  v_id     uuid := nullif(p ->> 'id', '')::uuid;
  v_nombre text := trim(coalesce(p ->> 'nombre', ''));
  v_codigo text := trim(coalesce(p ->> 'codigo', ''));
  v_desde  date := nullif(p ->> 'desde', '')::date;
  v_hasta  date := nullif(p ->> 'hasta', '')::date;
begin
  if v_nombre = '' then raise exception 'Poné un nombre para reconocer la publicidad.'; end if;
  if v_codigo = '' then raise exception 'Pegá el código del anuncio.'; end if;
  if char_length(v_codigo) > 50000 then raise exception 'El código es demasiado largo (máximo 50.000 caracteres).'; end if;
  if v_desde is null then raise exception 'Elegí la fecha de inicio.'; end if;
  if v_hasta < v_desde then raise exception 'La fecha de fin no puede ser anterior a la de inicio.'; end if;
  if v_id is null then
    insert into public.ads (nombre, codigo, desde, hasta, formato, frecuencia, activa, creado_por, actualizado_por)
    values (v_nombre, v_codigo, v_desde, v_hasta, coalesce(p ->> 'formato', 'vertical'), coalesce(p ->> 'frecuencia', 'siempre'),
            coalesce((p ->> 'activa')::boolean, true), v_email, v_email)
    returning id into v_id;
  else
    update public.ads set nombre = v_nombre, codigo = v_codigo, desde = v_desde, hasta = v_hasta,
           formato = coalesce(p ->> 'formato', formato), frecuencia = coalesce(p ->> 'frecuencia', frecuencia),
           activa = coalesce((p ->> 'activa')::boolean, activa), actualizado_por = v_email, actualizado_at = now()
     where id = v_id;
    if not found then raise exception 'Esa publicidad ya no existe.'; end if;
  end if;
  return v_id;
end $$;

create or replace function public.admin_encender_ad(p_id uuid, p_activa boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  update public.ads set activa = p_activa, actualizado_por = v_email, actualizado_at = now() where id = p_id;
  if not found then raise exception 'Esa publicidad ya no existe.'; end if;
end $$;

create or replace function public.admin_borrar_ad(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
  delete from public.ads where id = p_id;
end $$;

-- Interruptor general.
create or replace function public.admin_ads_activos(p_activos boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
  update public.configuracion set ads_activos = p_activos, actualizado_at = now() where id = 1;
end $$;

revoke execute on function public.admin_ads(), public.admin_guardar_ad(jsonb), public.admin_encender_ad(uuid, boolean),
  public.admin_borrar_ad(uuid), public.admin_ads_activos(boolean) from public, anon;
grant execute on function public.admin_ads(), public.admin_guardar_ad(jsonb), public.admin_encender_ad(uuid, boolean),
  public.admin_borrar_ad(uuid), public.admin_ads_activos(boolean) to authenticated;
grant execute on function public.ad_vigente() to anon, authenticated;
