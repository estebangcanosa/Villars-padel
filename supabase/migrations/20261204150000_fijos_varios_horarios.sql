-- Turnos fijos con varios días u horarios por semana (una sola seña). Idempotente.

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
                       'sena_movimientos', coalesce((select jsonb_agg(jsonb_build_object('tipo', m.tipo, 'monto', m.monto,
                          'metodo', m.metodo, 'quien', m.quien, 'creado_at', m.creado_at, 'nota', m.nota) order by m.creado_at desc)
                          from public.senas_fijos m where m.turno_fijo_id = f.id and m.anulado_at is null), '[]'::jsonb))
                     order by f.dia, f.hora)
                     from public.turnos_fijos f where f.activo), '[]');
end $$;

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
    when 'turnos_fijos_horarios' then (select nombre from public.turnos_fijos where id = (v_fila ->> 'turno_fijo_id')::uuid)
                                      || ' · ' || (array['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'])[(v_fila ->> 'dia')::int + 1]
                                      || ' ' || left(v_fila ->> 'hora', 5)
    when 'admins' then v_fila ->> 'email'
    when 'partidos' then 'Partido · ' || (select to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI')
                                           from public.reservas r where r.id = (v_fila ->> 'reserva_id')::uuid)
    when 'jugadores' then v_fila ->> 'nombre'
    when 'productos' then v_fila ->> 'nombre'
    when 'ventas' then 'Venta $' || (v_fila ->> 'total') || ' · ' || (v_fila ->> 'metodo')
    when 'gastos' then (v_fila ->> 'concepto') || ' · $' || (v_fila ->> 'monto')
    when 'senas_fijos' then 'Seña del fijo de ' || (select nombre from public.turnos_fijos where id = (v_fila ->> 'turno_fijo_id')::uuid)
                            || ' · ' || (v_fila ->> 'tipo') || ' $' || (v_fila ->> 'monto')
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

-- Días/horarios de turnos fijos: sólo socios (se manejan con admin_guardar_fijo) y registro de cambios.
grant select, insert, update, delete on public.turnos_fijos_horarios to authenticated;
revoke all on public.turnos_fijos_horarios from anon;
alter table public.turnos_fijos_horarios enable row level security;
drop policy if exists socios_todo on public.turnos_fijos_horarios;
create policy socios_todo on public.turnos_fijos_horarios for all to authenticated using (public.es_socio()) with check (public.es_socio());
drop trigger if exists registrar_cambio on public.turnos_fijos_horarios;
create trigger registrar_cambio after insert or update or delete on public.turnos_fijos_horarios
  for each row execute function public.registrar_cambio();
