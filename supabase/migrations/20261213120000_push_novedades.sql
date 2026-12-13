-- Notificaciones de todas las novedades de reservas (socios y empleados):
-- altas (reserva o partido nuevo), cambios (de fecha/hora y seña recibida) y bajas (cancelada o vencida). Idempotente.

-- Los eventos de cambio de horario guardan también el horario anterior.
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

-- "sáb 13/12 19:30" en hora argentina.
create or replace function public.push_dia_hora(p timestamptz) returns text
language sql immutable set search_path = public as $$
  select (array['dom','lun','mar','mié','jue','vie','sáb'])[extract(dow from p at time zone 'America/Argentina/Buenos_Aires')::int + 1]
         || ' ' || to_char(p at time zone 'America/Argentina/Buenos_Aires', 'DD/MM')
         || ' · ' || to_char(p at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI')
$$;

-- Texto de cada aviso. Devuelve null si el evento no se avisa, es viejo o ya se avisó.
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


drop trigger if exists avisar_push on public.eventos;
create trigger avisar_push after insert on public.eventos
  for each row when (new.tipo in ('reserva_creada', 'partido_creado', 'reserva_reprogramada', 'reserva_confirmada',
                                  'reserva_cancelada', 'reserva_vencida'))
  execute function public.avisar_push();

revoke execute on function public.push_tomar_evento(bigint) from public, anon, authenticated;
grant execute on function public.push_tomar_evento(bigint) to service_role;
