-- Seña en garantía de los turnos fijos. Idempotente. Va después de la migración de partidos.

alter table public.turnos_fijos add column if not exists sena int not null default 10000 check (sena >= 0);

alter table public.pagos drop constraint if exists pagos_metodo_check;
alter table public.pagos add constraint pagos_metodo_check check (metodo in ('efectivo', 'transferencia', 'otro', 'sena_fijo'));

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

-- Cuánto tiene hoy en garantía un turno fijo.
create or replace function public.sena_fijo_saldo(p_fijo uuid) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(case when tipo = 'cobro' then monto else -monto end), 0)::int
    from public.senas_fijos where turno_fijo_id = p_fijo and anulado_at is null
$$;

create or replace function public.reserva_en(p_inicio timestamptz, p_fin timestamptz) returns json
language sql stable security definer set search_path = public as $$
  select row_to_json(x) from (
    select r.id, r.codigo, r.tipo, r.estado, r.inicio, r.fin, r.nombre, r.celular, r.precio, r.sena,
           r.cobrado, r.vence_at, r.nota, r.turno_fijo_id, r.creada_at, r.confirmada_por,
           case when r.turno_fijo_id is not null then sena_fijo_saldo(r.turno_fijo_id) end as sena_fijo,
           (select f.sena from public.turnos_fijos f where f.id = r.turno_fijo_id) as sena_fijo_acordada,
           coalesce((select json_agg(json_build_object('id', p.id, 'monto', p.monto, 'metodo', p.metodo,
                       'cobrado_por', p.cobrado_por, 'nota', p.nota, 'creado_at', p.creado_at) order by p.creado_at)
                       from public.pagos p where p.reserva_id = r.id and p.anulado_at is null), '[]') as pagos
      from public.reservas r
     where tstzrange(r.inicio, r.fin, '[)') && tstzrange(p_inicio, p_fin, '[)')
       and (r.estado = 'confirmada' or (r.estado = 'pendiente' and r.vence_at > now()))
     order by (r.tipo = 'bloqueo') desc, r.inicio
     limit 1) x
$$;

create or replace function public.admin_fijos() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(to_jsonb(f) || jsonb_build_object('sena_saldo', sena_fijo_saldo(f.id),
                       'sena_movimientos', coalesce((select jsonb_agg(jsonb_build_object('tipo', m.tipo, 'monto', m.monto,
                          'metodo', m.metodo, 'quien', m.quien, 'creado_at', m.creado_at, 'nota', m.nota) order by m.creado_at desc)
                          from public.senas_fijos m where m.turno_fijo_id = f.id and m.anulado_at is null), '[]'::jsonb))
                     order by f.dia, f.hora)
                     from public.turnos_fijos f where f.activo), '[]');
end $$;

create or replace function public.admin_guardar_fijo(p jsonb) returns json
language plpgsql security definer set search_path = public as $$
declare v_id uuid := nullif(p ->> 'id', '')::uuid;
begin
  perform exigir_socio();
  if coalesce(trim(p ->> 'nombre'), '') = '' then raise exception 'Poné un nombre.'; end if;
  if length(normalizar_celular(p ->> 'celular')) <> 10 then
    raise exception 'El celular es obligatorio (característica y número, ej. 11 7658-5684).';
  end if;
  if v_id is null then
    insert into public.turnos_fijos (dia, hora, nombre, celular, desde, hasta, precio, sena)
    values ((p ->> 'dia')::smallint, (p ->> 'hora')::time, trim(p ->> 'nombre'), normalizar_celular(p ->> 'celular'),
            coalesce(nullif(p ->> 'desde', '')::date, hoy_ar()), nullif(p ->> 'hasta', '')::date,
            nullif(p ->> 'precio', '')::int,
            coalesce(nullif(p ->> 'sena', '')::int, (select sena from public.configuracion where id = 1)))
    returning id into v_id;
  else
    -- Se borran las próximas fechas que generó (sin cobrar) y se vuelven a generar con los datos nuevos.
    delete from public.reservas where turno_fijo_id = v_id and inicio > now() and cobrado = 0;
    update public.turnos_fijos
       set dia = (p ->> 'dia')::smallint, hora = (p ->> 'hora')::time, nombre = trim(p ->> 'nombre'),
           celular = normalizar_celular(p ->> 'celular'),
           desde = coalesce(nullif(p ->> 'desde', '')::date, desde), hasta = nullif(p ->> 'hasta', '')::date,
           precio = nullif(p ->> 'precio', '')::int,
           sena = coalesce(nullif(p ->> 'sena', '')::int, sena)
     where id = v_id;
  end if;
  return generar_fijos(28, v_id);
end $$;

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
select l.persona, -l.monto, l.creado_at, 'liquidacion', l.id::text
  from public.liquidaciones l where l.anulado_at is null
union all
select sf.quien, case when sf.tipo = 'cobro' then sf.monto else -sf.monto end, sf.creado_at, 'sena_fijo', sf.id::text
  from public.senas_fijos sf
 where sf.metodo = 'efectivo' and sf.tipo in ('cobro', 'devolucion') and sf.anulado_at is null and sf.quien <> '';

revoke all on public.v_caja from anon, authenticated;

create or replace function public.est_caja() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(json_build_object(
            'persona', x.persona, 'nombre', coalesce(a.nombre, ''), 'rol', coalesce(a.rol, ''),
            'cobros_turnos', x.cobros, 'ventas', x.ventas, 'devoluciones', x.devoluciones,
            'gastos', x.gastos, 'liquidado', x.liquidado, 'senas_fijos', x.senas_fijos, 'saldo', x.saldo,
            'ultima_liquidacion', (select max(creado_at) from public.liquidaciones l where l.persona = x.persona and l.anulado_at is null))
          order by x.saldo desc)
    from (select persona,
                 coalesce(sum(monto) filter (where concepto = 'cobro_turno'), 0) cobros,
                 coalesce(sum(monto) filter (where concepto = 'venta'), 0) ventas,
                 coalesce(-sum(monto) filter (where concepto = 'devolucion'), 0) devoluciones,
                 coalesce(-sum(monto) filter (where concepto = 'gasto'), 0) gastos,
                 coalesce(-sum(monto) filter (where concepto = 'liquidacion'), 0) liquidado,
                 coalesce(sum(monto) filter (where concepto = 'sena_fijo'), 0) senas_fijos,
                 sum(monto) saldo
            from v_caja group by persona) x
    left join public.admins a on a.email = x.persona), '[]');
end $$;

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
      'por_quien', coalesce((select json_agg(json_build_object('quien', quien, 'nombre', coalesce(a.nombre, ''),
                          'transferencia', tr, 'efectivo', ef, 'total', tt) order by tt desc) from (
          select quien, sum(monto) filter (where metodo = 'transferencia') tr,
                 sum(monto) filter (where metodo = 'efectivo') ef, sum(monto) tt
            from m group by quien) x left join public.admins a on a.email = x.quien), '[]'),
      'deudores', coalesce((select json_agg(json_build_object('cliente_id', cliente_id, 'nombre', nombre, 'celular', celular,
                          'inicio', inicio, 'precio', precio, 'cobrado', cobrado, 'falta', precio - cobrado) order by inicio)
          from v_turnos where estado_est = 'jugada' and cobrado < precio), '[]'),
      'deuda_total', (select coalesce(sum(precio - cobrado), 0) from v_turnos where estado_est = 'jugada' and cobrado < precio),
      'comprometido', (select json_build_object('turnos', count(*), 'total', coalesce(sum(precio), 0),
                          'cobrado', coalesce(sum(cobrado), 0), 'a_cobrar', coalesce(sum(precio - cobrado), 0))
                         from v_turnos where estado_est = 'confirmada'))
    from tot, jug);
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
