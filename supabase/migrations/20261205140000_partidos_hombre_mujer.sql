-- Partidos: hombre o mujer en el perfil. Mixto = 2 hombres y 2 mujeres; masculino = sólo hombres;
-- femenino = sólo mujeres. Misma lógica que supabase/schema.sql, sección 15.

alter table public.jugadores add column if not exists sexo text check (sexo in ('hombre', 'mujer'));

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

create or replace function public.admin_cambiar_sexo(p_user uuid, p_sexo text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_admin();
  if p_sexo not in ('hombre', 'mujer') then raise exception 'Elegí hombre o mujer.'; end if;
  update public.jugadores set sexo = p_sexo, actualizado_at = now() where user_id = p_user;
  if not found then raise exception 'No encontramos ese jugador.'; end if;
end $$;

grant execute on function public.guardar_perfil(text, text, int, text), public.admin_cambiar_sexo(uuid, text) to authenticated;
revoke execute on function public.guardar_perfil(text, text, int, text), public.admin_cambiar_sexo(uuid, text) from public, anon;
revoke execute on function public.controlar_genero(text, uuid, text, text), public.partido_json(uuid, boolean),
  public.crear_partido_interno(timestamptz, int, int, text, uuid, text, text),
  public.agregar_jugador_interno(uuid, uuid, int, boolean, text) from public, anon, authenticated;
