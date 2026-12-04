-- Partidos: mixto / masculino / femenino (para el mensaje del grupo Falta 1).
-- Misma lógica que supabase/schema.sql, sección 15.

alter table public.partidos add column if not exists genero text not null default 'mixto'
  check (genero in ('mixto', 'masculino', 'femenino'));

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
               'equipo', pj.equipo,
               'creador', pj.user_id = p.creado_por)
             order by pj.equipo, pj.anotado_at)
        from public.partido_jugadores pj join public.jugadores j on j.user_id = pj.user_id
       where pj.partido_id = p.id), '[]'::jsonb))
  from public.partidos p join public.reservas r on r.id = p.reserva_id
  where p.id = p_id
$$;

drop function if exists public.crear_partido_interno(timestamptz, int, int, text, uuid, text);
create or replace function public.crear_partido_interno(p_inicio timestamptz, p_nivel_min int, p_nivel_max int,
                                                        p_nota text, p_creador uuid, p_quien text,
                                                        p_genero text default 'mixto') returns text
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
  if coalesce(p_genero, 'mixto') not in ('mixto', 'masculino', 'femenino') then
    raise exception 'Elegí si el partido es mixto, masculino o femenino.';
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
  values (v_res, p_creador, coalesce(p_quien, ''), v_min, v_max, trim(coalesce(p_nota, '')), coalesce(p_genero, 'mixto'))
  returning id, codigo into v_id, v_codigo;

  if p_creador is not null then
    insert into public.partido_jugadores (partido_id, user_id, equipo, anotado_por) values (v_id, p_creador, 1, 'creador');
  end if;
  return v_codigo;
exception when exclusion_violation then
  raise exception 'Uy, alguien reservó ese turno recién. Elegí otro.';
end $$;

drop function if exists public.crear_partido(timestamptz, int, int, text);
create or replace function public.crear_partido(p_inicio timestamptz, p_nivel_min int default null,
                                                p_nivel_max int default null, p_nota text default '',
                                                p_genero text default 'mixto') returns text
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Ingresá con tu cuenta para armar un partido.'; end if;
  return crear_partido_interno(p_inicio, p_nivel_min, p_nivel_max, p_nota, auth.uid(), lower(coalesce(auth.jwt() ->> 'email', '')), p_genero);
end $$;

drop function if exists public.admin_crear_partido(timestamptz, int, int, text);
create or replace function public.admin_crear_partido(p_inicio timestamptz, p_nivel_min int default null,
                                                      p_nivel_max int default null, p_nota text default '',
                                                      p_genero text default 'mixto') returns text
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  return crear_partido_interno(p_inicio, p_nivel_min, p_nivel_max, p_nota, null, v_email, p_genero);
end $$;

grant execute on function public.crear_partido(timestamptz, int, int, text, text),
  public.admin_crear_partido(timestamptz, int, int, text, text) to authenticated;
revoke execute on function public.crear_partido(timestamptz, int, int, text, text),
  public.admin_crear_partido(timestamptz, int, int, text, text) from public, anon;
revoke execute on function public.partido_json(uuid, boolean),
  public.crear_partido_interno(timestamptz, int, int, text, uuid, text, text) from public, anon, authenticated;

-- Link de invitación al grupo "Falta 1" (sólo si todavía no se cargó uno desde el panel).
update public.configuracion set grupo_whatsapp = 'https://chat.whatsapp.com/KjLxiLYTia60VHVwV8Jasv'
 where id = 1 and grupo_whatsapp = '';
