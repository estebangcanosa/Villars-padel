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

-- Reservas, turnos fijos generados y bloqueos: todo vive acá,
-- así la regla "no se pisan dos turnos" vale para todo.
create table if not exists public.reservas (
  id             uuid primary key default gen_random_uuid(),
  codigo         uuid not null unique default gen_random_uuid(),   -- va en el link del cliente
  tipo           text not null default 'cliente' check (tipo in ('cliente', 'fijo', 'bloqueo')),
  estado         text not null default 'pendiente' check (estado in ('pendiente', 'confirmada', 'cancelada', 'vencida')),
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

-- Socios que pueden entrar al panel.
create table if not exists public.admins (
  email     text primary key check (email = lower(email)),
  nombre    text not null default '',
  creado_at timestamptz not null default now()
);

-- Registro de eventos. Preparado para el futuro bot de WhatsApp y la cerradura:
-- un servicio externo puede leer los eventos sin procesar (procesado_at vacío)
-- o recibirlos al instante con un "Database Webhook" de Supabase.
create table if not exists public.eventos (
  id           bigint generated always as identity primary key,
  tipo         text not null,   -- reserva_creada | reserva_confirmada | reserva_cancelada | reserva_vencida
  reserva_id   uuid,
  datos        jsonb not null default '{}',
  creado_at    timestamptz not null default now(),
  procesado_at timestamptz
);


-- ---------------------------------------------------------------------
-- 2. FUNCIONES AUXILIARES
-- ---------------------------------------------------------------------

-- Fecha de hoy en Argentina.
create or replace function public.hoy_ar() returns date
language sql stable as $$ select (now() at time zone 'America/Argentina/Buenos_Aires')::date $$;

-- Fecha + hora local argentina -> instante exacto.
create or replace function public.instante_ar(p_fecha date, p_hora time) returns timestamptz
language sql immutable as $$ select (p_fecha + p_hora) at time zone 'America/Argentina/Buenos_Aires' $$;

-- ¿El usuario logueado es socio administrador?
create or replace function public.es_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where email = lower(coalesce(auth.jwt() ->> 'email', '')))
$$;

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
    'aviso', c.aviso)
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
    t := case when new.tipo = 'cliente' then 'reserva_creada' else null end;
  elsif new.estado is distinct from old.estado then
    t := 'reserva_' || new.estado;   -- reserva_confirmada / reserva_cancelada / reserva_vencida
  end if;
  if t is not null then
    insert into public.eventos (tipo, reserva_id, datos)
    values (t, new.id, json_build_object(
      'tipo', new.tipo, 'nombre', new.nombre, 'celular', new.celular,
      'inicio', new.inicio, 'fin', new.fin, 'codigo', new.codigo)::jsonb);
  end if;
  return new;
end $$;

drop trigger if exists reservas_eventos on public.reservas;
create trigger reservas_eventos after insert or update of estado on public.reservas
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
  foreach t in array array['configuracion','horarios','tarifas','turnos_fijos','reservas','admins','eventos'] loop
    execute format('drop policy if exists socios_todo on public.%I', t);
    execute format('create policy socios_todo on public.%I for all to authenticated using (public.es_admin()) with check (public.es_admin())', t);
  end loop;
end $$;

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke all on all tables in schema public from anon;
grant execute on function public.turnos_del_dia(date), public.info_publica(), public.hoy_ar() to anon, authenticated;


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

create or replace function public.crear_reserva(p_inicio timestamptz, p_nombre text, p_celular text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  cfg     public.configuracion;
  v_fecha date := (p_inicio at time zone 'America/Argentina/Buenos_Aires')::date;
  v_turno record;
  v_nombre text := trim(regexp_replace(coalesce(p_nombre, ''), '\s+', ' ', 'g'));
  v_cel   text := normalizar_celular(p_celular);
  v_codigo uuid;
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

  insert into public.reservas (tipo, estado, inicio, fin, nombre, celular, precio, sena, vence_at)
  values ('cliente', 'pendiente', v_turno.inicio, v_turno.fin, v_nombre, v_cel,
          v_turno.precio, least(cfg.sena, v_turno.precio),
          now() + make_interval(mins => cfg.minutos_vencimiento))
  returning codigo into v_codigo;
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
  update public.reservas set estado = 'cancelada', cancelada_at = now(), cancelada_por = 'cliente'
   where codigo = p_codigo;
  return ver_reserva(p_codigo);
end $$;

grant execute on function public.crear_reserva(timestamptz, text, text),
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
