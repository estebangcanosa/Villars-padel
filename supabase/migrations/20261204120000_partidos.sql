-- =====================================================================
--  Partidos ("Falta 1"): jugadores con cuenta y nivel, partidos de 4,
--  calificaciones de nivel entre compañeros, resultados y ranking.
--  Misma lógica que supabase/schema.sql (secciones 1, 2, 3, 7, 9, 12 y 15).
-- =====================================================================

-- Configuración nueva
-- Partidos ("Falta 1"): horas antes del partido hasta las que se puede bajar un jugador si ya son 4;
-- horas antes en que se libera el turno si no se completó; link de invitación al grupo de WhatsApp.
alter table public.configuracion add column if not exists partido_horas_baja int not null default 4 check (partido_horas_baja between 0 and 72);
alter table public.configuracion add column if not exists partido_horas_limite int not null default 2 check (partido_horas_limite between 0 and 72);
alter table public.configuracion add column if not exists grupo_whatsapp text not null default '';

-- Datos públicos: suma las reglas de partidos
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

-- Eventos: partido_creado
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
      'inicio', new.inicio, 'fin', new.fin, 'codigo', new.codigo)::jsonb);
  end if;
  return new;
end $$;

-- Suspender por lluvia también cancela los partidos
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
begin
  for r in select id, cobrado from public.reservas
            where tipo in ('cliente', 'fijo', 'partido') and estado in ('pendiente', 'confirmada')
              and (inicio at time zone 'America/Argentina/Buenos_Aires')::date = p_fecha
              and inicio >= instante_ar(p_fecha, p_desde) loop
    perform admin_cancelar(r.id, true, p_metodo, 'lluvia');
    n_cancel := n_cancel + 1;
    v_devuelto := v_devuelto + greatest(r.cobrado, 0);
  end loop;
  select array_agg(t.inicio) into v_libres from turnos_del_dia(p_fecha) t
   where t.estado = 'libre' and t.inicio >= instante_ar(p_fecha, p_desde);
  v_bloq := case when v_libres is null then '{"bloqueados":0}'::json
                 else admin_bloquear(v_libres, 'Lluvia', 'lluvia') end;
  return json_build_object('cancelados', n_cancel, 'devuelto', v_devuelto, 'bloqueados', (v_bloq ->> 'bloqueados')::int);
end $$;

-- Configuración: reglas de partidos y link del grupo
create or replace function public.admin_guardar_config(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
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
    actualizado_at      = now()
  where id = 1;
end $$;

-- Registro de cambios: referencias de partidos y jugadores
create or replace function public.registrar_cambio() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_viejo jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_nuevo jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_fila  jsonb := coalesce(v_nuevo, v_viejo);
  v_ignorar text[] := array['id','codigo','user_id','creada_at','creado_at','actualizado_at','confirmada_at',
                            'cancelada_at','anulado_at','anulada_at','vence_at','reserva_id','turno_fijo_id',
                            'producto_id','venta_id'];
  v_detalle jsonb;
  v_quien text;
  v_ref text;
  k text;
begin
  -- En reservas, el total cobrado se ve en los pagos: no se repite acá.
  if tg_table_name = 'reservas' then v_ignorar := v_ignorar || array['cobrado']; end if;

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
    when 'admins' then v_fila ->> 'email'
    when 'partidos' then 'Partido · ' || (select to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI')
                                           from public.reservas r where r.id = (v_fila ->> 'reserva_id')::uuid)
    when 'jugadores' then v_fila ->> 'nombre'
    when 'productos' then v_fila ->> 'nombre'
    when 'ventas' then 'Venta $' || (v_fila ->> 'total') || ' · ' || (v_fila ->> 'metodo')
    when 'gastos' then (v_fila ->> 'concepto') || ' · $' || (v_fila ->> 'monto')
    when 'costos_fijos' then (v_fila ->> 'concepto') || ' desde ' || (v_fila ->> 'vigente_desde')
    when 'liquidaciones' then 'Liquidación de ' || (v_fila ->> 'persona') || ' · $' || (v_fila ->> 'monto')
    when 'movimientos_stock' then (select nombre from public.productos where id = (v_fila ->> 'producto_id')::uuid)
                                  || ' · ' || (v_fila ->> 'motivo')
    else 'Configuración'
  end;

  insert into public.cambios (quien, tabla, operacion, registro, referencia, detalle)
  values (v_quien, tg_table_name,
          case tg_op when 'INSERT' then 'alta' when 'UPDATE' then 'cambio' else 'baja' end,
          coalesce(v_fila ->> 'id', v_fila ->> 'dia', v_fila ->> 'email', ''), coalesce(v_ref, ''), v_detalle);
  return coalesce(new, old);
end $$;

-- Estadísticas: el turno de un partido es un turno alquilado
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
    'nivel_min', p.nivel_min, 'nivel_max', p.nivel_max, 'nota', p.nota,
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
               'equipo', pj.equipo,
               'creador', pj.user_id = p.creado_por)
             order by pj.equipo, pj.anotado_at)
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

-- Crea el turno del partido. p_creador = jugador que lo arma (queda anotado) o null si lo arma el club.
create or replace function public.crear_partido_interno(p_inicio timestamptz, p_nivel_min int, p_nivel_max int,
                                                        p_nota text, p_creador uuid, p_quien text) returns text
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

  insert into public.partidos (reserva_id, creado_por, creado_por_email, nivel_min, nivel_max, nota)
  values (v_res, p_creador, coalesce(p_quien, ''), v_min, v_max, trim(coalesce(p_nota, '')))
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
      insert into public.jugadores (user_id, email, nombre, celular, nivel)
      values (v_uid, lower(coalesce(auth.jwt() ->> 'email', '')), v_nombre, v_cel, (m ->> 'nivel')::smallint)
      on conflict (user_id) do nothing;
    end if;
  end if;
  return (select jsonb_build_object(
            'user_id', j.user_id, 'nombre', j.nombre, 'celular', j.celular, 'nivel', j.nivel,
            'nivel_verificado', nivel_verificado(j.user_id),
            'calificaciones', (select count(*) from public.calificaciones c where c.a_user = j.user_id))
            from public.jugadores j where j.user_id = v_uid);
end $$;

create or replace function public.guardar_perfil(p_nombre text, p_celular text, p_nivel int) returns jsonb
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
  insert into public.jugadores (user_id, email, nombre, celular, nivel)
  values (v_uid, lower(coalesce(auth.jwt() ->> 'email', '')), v_nombre, v_cel, p_nivel)
  on conflict (user_id) do update
    set email = excluded.email, nombre = excluded.nombre, celular = excluded.celular,
        nivel = excluded.nivel, actualizado_at = now()
    where (jugadores.email, jugadores.nombre, jugadores.celular, jugadores.nivel)
          is distinct from (excluded.email, excluded.nombre, excluded.celular, excluded.nivel);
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

create or replace function public.crear_partido(p_inicio timestamptz, p_nivel_min int default null,
                                                p_nivel_max int default null, p_nota text default '') returns text
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Ingresá con tu cuenta para armar un partido.'; end if;
  return crear_partido_interno(p_inicio, p_nivel_min, p_nivel_max, p_nota, auth.uid(), lower(coalesce(auth.jwt() ->> 'email', '')));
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

create or replace function public.admin_crear_partido(p_inicio timestamptz, p_nivel_min int default null,
                                                      p_nivel_max int default null, p_nota text default '') returns text
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  return crear_partido_interno(p_inicio, p_nivel_min, p_nivel_max, p_nota, null, v_email);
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
             'nivel', j.nivel, 'nivel_verificado', nivel_verificado(j.user_id),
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
grant execute on function public.mi_perfil(), public.guardar_perfil(text, text, int), public.mis_partidos(),
  public.crear_partido(timestamptz, int, int, text), public.anotarse_partido(text, int), public.bajarse_partido(text),
  public.calificar_jugadores(text, jsonb), public.cargar_resultado(text, jsonb, uuid[]),
  public.admin_partidos(date, date), public.admin_crear_partido(timestamptz, int, int, text),
  public.admin_partido_agregar(uuid, uuid, int), public.admin_partido_quitar(uuid, uuid),
  public.admin_borrar_resultado(uuid), public.admin_jugadores(text), public.admin_cambiar_nivel(uuid, int)
  to authenticated;
revoke execute on function public.mi_perfil(), public.guardar_perfil(text, text, int), public.mis_partidos(),
  public.crear_partido(timestamptz, int, int, text), public.anotarse_partido(text, int), public.bajarse_partido(text),
  public.calificar_jugadores(text, jsonb), public.cargar_resultado(text, jsonb, uuid[]),
  public.admin_partidos(date, date), public.admin_crear_partido(timestamptz, int, int, text),
  public.admin_partido_agregar(uuid, uuid, int), public.admin_partido_quitar(uuid, uuid),
  public.admin_borrar_resultado(uuid), public.admin_jugadores(text), public.admin_cambiar_nivel(uuid, int)
  from public, anon;
revoke execute on function public.partido_json(uuid, boolean), public.sincronizar_partido(uuid),
  public.crear_partido_interno(timestamptz, int, int, text, uuid, text),
  public.agregar_jugador_interno(uuid, uuid, int, boolean, text), public.quitar_jugador_interno(uuid, uuid, text),
  public.nivel_verificado(uuid)
  from public, anon, authenticated;
