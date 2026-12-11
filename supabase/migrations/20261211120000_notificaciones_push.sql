-- Notificaciones Web Push para socios y empleados (reserva creada / cancelada). Idempotente.

-- ---------------------------------------------------------------------
-- 19. NOTIFICACIONES (Web Push) PARA SOCIOS Y EMPLEADOS
--     Cada dispositivo que activa las notificaciones queda en push_suscripciones.
--     Cuando se crea o se cancela una reserva, la base le avisa a la web (pg_net) y la web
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
create or replace function public.push_tomar_evento(p_evento bigint) returns json
language plpgsql security definer set search_path = public as $$
declare
  e public.eventos;
  r public.reservas;
  v_dia text;
  v_cuerpo text;
begin
  update public.eventos set push_enviado_at = now()
   where id = p_evento and push_enviado_at is null
     and creado_at > now() - interval '15 minutes'
     and tipo in ('reserva_creada', 'reserva_cancelada')
     and coalesce(datos ->> 'tipo', '') in ('cliente', 'fijo', 'partido')
  returning * into e;
  if not found then return null; end if;

  select * into r from public.reservas where id = e.reserva_id;
  if not found then return null; end if;

  v_dia := (array['dom','lun','mar','mié','jue','vie','sáb'])[extract(dow from r.inicio at time zone 'America/Argentina/Buenos_Aires')::int + 1]
           || ' ' || to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'DD/MM');
  v_cuerpo := r.nombre || ' · ' || v_dia || ' · '
              || to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI') || ' a '
              || to_char(r.fin at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI');
  if e.tipo = 'reserva_creada' and r.estado = 'pendiente' then v_cuerpo := v_cuerpo || ' · falta la seña'; end if;
  if e.tipo = 'reserva_cancelada' then
    v_cuerpo := v_cuerpo || case r.motivo when 'lluvia' then ' · por lluvia' when 'cliente' then ' · la canceló el cliente'
                                          when 'club' then ' · la canceló el club' else '' end;
  end if;

  return json_build_object(
    'titulo', case e.tipo when 'reserva_creada' then 'Nueva reserva' else 'Reserva cancelada' end
              || case r.tipo when 'fijo' then ' (turno fijo)' when 'partido' then ' (partido)' else '' end,
    'cuerpo', v_cuerpo,
    'url', '/admin?fecha=' || to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') || '&reserva=' || r.id,
    'tag', 'reserva-' || r.id,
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

-- Cuando se crea o se cancela una reserva: pedirle a la web que mande la notificación.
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
  for each row when (new.tipo in ('reserva_creada', 'reserva_cancelada'))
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

