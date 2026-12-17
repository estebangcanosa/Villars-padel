-- Caja y gastos: quién pagó cada gasto, reintegros, permisos por rol, categorías editables y balance.
--   · gastos.medio: 'caja' (efectivo de la caja de pagado_por) · 'cuenta' (cuenta del club) ·
--     'bolsillo' (lo puso pagado_por de su bolsillo: el club se lo debe) · 'otro' (sólo gastos viejos).
--   · reintegros: lo que el club le devuelve a cada uno, desde la cuenta del club o desde el efectivo de una caja.
--     A reintegrar = gastos de su bolsillo − reintegros (sin contar los anulados).
--   · Empleados: cargan gastos pagados con su caja o de su bolsillo y ven sólo los suyos. Socios: todo, a nombre de
--     cualquiera, y son los únicos que anulan, reintegran y editan categorías.
--   · categorias_gasto: editables por los socios. La clave no cambia (los gastos y costos fijos la guardan);
--     el nombre sí. Se cargan las cinco de siempre.
--   · est_balance: balance del mes, armado con est_resultado (no repite cálculos).
-- Idempotente.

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

-- Cambios: la categoría con su nombre, quién pagó y la referencia de reintegros y categorías.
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
          coalesce(v_fila ->> 'id', v_fila ->> 'dia', v_fila ->> 'email', v_fila ->> 'clave', ''), coalesce(v_ref, ''), v_detalle);
  return coalesce(new, old);
end $$;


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
revoke all on public.v_caja from anon, authenticated;

-- 3) Funciones ---------------------------------------------------------------------------------------
-- Lo que el club le debe a una persona: gastos de su bolsillo − reintegros (sin anulados).
create or replace function public.saldo_reintegro(p_persona text) returns int
language sql stable security definer set search_path = public as $$
  select (coalesce((select sum(monto) from public.gastos
                     where medio = 'bolsillo' and pagado_por = p_persona and anulado_at is null), 0)
        - coalesce((select sum(monto) from public.reintegros where persona = p_persona and anulado_at is null), 0))::int
$$;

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

-- Gastos de un período. Los socios ven todos; un empleado, sólo los que cargó o pagó él.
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
--   caja:     sale del efectivo de la caja de pagado_por (por defecto, quien lo carga).
--   cuenta:   de la cuenta del club (sólo socios).
--   bolsillo: lo puso pagado_por (por defecto, quien lo carga): queda a reintegrarle.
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

-- Anula un gasto (sólo socios). Si era de su bolsillo y ya se le reintegró, primero hay que anular el reintegro.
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

-- A reintegrar (con saldo > 0) e historial de reintegros. Un empleado ve sólo lo suyo.
create or replace function public.admin_reintegros() returns json
language plpgsql stable security definer set search_path = public as $$
declare v_email text := exigir_admin(); v_socio boolean := es_socio();
begin
  return json_build_object(
    'pendientes', coalesce((select json_agg(json_build_object('persona', x.persona, 'nombre', coalesce(a.nombre, ''),
                     'gastado', x.gastado, 'reintegrado', x.reintegrado, 'saldo', x.gastado - x.reintegrado,
                     'gastos', (select json_agg(json_build_object('id', g.id, 'fecha', g.fecha, 'concepto', g.concepto, 'monto', g.monto)
                                                order by g.fecha desc)
                                  from public.gastos g where g.medio = 'bolsillo' and g.pagado_por = x.persona and g.anulado_at is null))
                   order by x.gastado - x.reintegrado desc)
      from (select p persona,
                   coalesce((select sum(monto) from public.gastos where medio = 'bolsillo' and pagado_por = p and anulado_at is null), 0)::int gastado,
                   coalesce((select sum(monto) from public.reintegros where persona = p and anulado_at is null), 0)::int reintegrado
              from (select distinct pagado_por p from public.gastos where medio = 'bolsillo') q) x
      left join public.admins a on a.email = x.persona
     where x.gastado - x.reintegrado > 0 and (v_socio or x.persona = v_email)), '[]'),
    'historial', coalesce((select json_agg(json_build_object('id', r.id, 'persona', r.persona, 'nombre', coalesce(a.nombre, ''),
                     'monto', r.monto, 'medio', r.medio, 'caja_de', r.caja_de, 'caja_nombre', coalesce(b.nombre, ''), 'nota', r.nota,
                     'creado_por', r.creado_por, 'creado_at', r.creado_at, 'anulado_at', r.anulado_at, 'anulado_por', r.anulado_por)
                   order by r.creado_at desc)
      from (select * from public.reintegros where v_socio or persona = v_email order by creado_at desc limit 200) r
      left join public.admins a on a.email = r.persona
      left join public.admins b on b.email = r.caja_de), '[]'));
end $$;

-- Reintegra a alguien (sólo socios): desde la cuenta del club o desde el efectivo de una caja. No más que lo que se le debe.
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

-- Categorías de gastos (todos las leen para cargar un gasto; las editan los socios).
create or replace function public.admin_categorias_gasto() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  return coalesce((select json_agg(json_build_object('clave', k.clave, 'nombre', k.nombre, 'orden', k.orden, 'activo', k.activo,
            'usos', (select count(*) from public.gastos g where g.categoria = k.clave)
                    + (select count(*) from public.costos_fijos c where c.categoria = k.clave))
          order by k.orden, k.nombre) from public.categorias_gasto k), '[]');
end $$;

-- Alta o edición (sólo socios). p = {clave? (vacía = nueva), nombre, activo}. Devuelve la clave.
-- No se borran: se desactivan (los gastos viejos la siguen mostrando).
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

-- Sube (-1) o baja (+1) una categoría en la lista (sólo socios).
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

-- Balance del mes (sólo socios). Todo sale de est_resultado:
--   mes: ingresos (turnos + buffet), gastos por categoría y resultado · doce: los últimos 12 meses ·
--   acumulado: ingresos − gastos desde el primer movimiento hasta el fin del mes.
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

-- Mi caja: efectivo en mano, rendiciones pendientes, lo que el club me debe reintegrar y los socios a quienes se puede rendir.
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

-- Equipo para elegir a nombre de quién va un gasto (socios: todos; empleado: sólo él).
create or replace function public.admin_equipo() returns json
language plpgsql stable security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  return coalesce((select json_agg(json_build_object('email', email, 'nombre', nombre, 'rol', rol) order by nombre, email)
                     from public.admins where es_socio() or email = v_email), '[]');
end $$;

-- 4) Permisos ------------------------------------------------------------------------------------------
grant execute on function public.admin_gastos(date, date), public.admin_guardar_gasto(jsonb), public.admin_anular_gasto(uuid),
  public.admin_reintegros(), public.admin_reintegrar(text, int, text, text, text), public.admin_anular_reintegro(uuid),
  public.admin_categorias_gasto(), public.admin_guardar_categoria_gasto(jsonb), public.admin_mover_categoria_gasto(text, int),
  public.est_balance(date), public.est_caja(), public.mi_caja_detalle(), public.admin_equipo() to authenticated;
revoke execute on function public.admin_gastos(date, date), public.admin_guardar_gasto(jsonb), public.admin_anular_gasto(uuid),
  public.admin_reintegros(), public.admin_reintegrar(text, int, text, text, text), public.admin_anular_reintegro(uuid),
  public.admin_categorias_gasto(), public.admin_guardar_categoria_gasto(jsonb), public.admin_mover_categoria_gasto(text, int),
  public.est_balance(date), public.est_caja(), public.mi_caja_detalle(), public.admin_equipo() from public, anon;
revoke execute on function public.saldo_reintegro(text) from public, anon, authenticated;
