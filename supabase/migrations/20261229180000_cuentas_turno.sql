-- Cuenta por turno: consumos cargados en un turno sin cobrarlos, cobro total o por partes y cierre de la cancha.
-- Va después de 20261229120000_corregir_cobros.sql. No cambia datos existentes. Idempotente.

-- 1) Tablas y columnas ------------------------------------------------------------------------------------
-- Cuenta por turno: los turnos que terminaron antes de esta fecha (cuando se instaló) no aparecen como "sin cerrar".
alter table public.configuracion add column if not exists cuentas_desde timestamptz not null default now();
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

-- Venta que cobró consumos de la cuenta de un turno, y el cobro del que forma parte.
alter table public.ventas add column if not exists cuenta_id uuid references public.cuentas(id) on delete set null;
alter table public.ventas add column if not exists cobro_grupo uuid;
create index if not exists ventas_cuenta_idx on public.ventas (cuenta_id) where cuenta_id is not null;
create index if not exists ventas_cobro_grupo_idx on public.ventas (cobro_grupo) where cobro_grupo is not null;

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

-- 2) Funciones de antes que ahora tienen en cuenta la cuenta del turno --------------------------------------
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
