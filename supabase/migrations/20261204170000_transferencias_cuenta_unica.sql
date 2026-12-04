-- Las transferencias van todas a la cuenta del club: no se reparten por quién registró el cobro.
-- Por persona sólo se discrimina el efectivo. Idempotente.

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
      'deudas',           coalesce((select json_agg(json_build_object('id', id, 'inicio', inicio, 'nombre', nombre, 'celular', celular, 'falta', precio - cobrado) order by inicio)
                                      from r where estado = 'confirmada' and inicio < now() and precio > cobrado), '[]'))
  );
end $$;

create or replace function public.admin_resumen_ventas(p_anio int, p_mes int) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_desde timestamptz := instante_ar(make_date(p_anio, p_mes, 1), '00:00');
  v_hasta timestamptz := instante_ar((make_date(p_anio, p_mes, 1) + interval '1 month')::date, '00:00');
begin
  perform exigir_socio();
  return (
    with v as (select * from public.ventas where creado_at >= v_desde and creado_at < v_hasta and anulada_at is null)
    select json_build_object(
      'total',      coalesce((select sum(total) from v), 0),
      'cantidad',   (select count(*) from v),
      'por_metodo', coalesce((select json_object_agg(metodo, t) from (select metodo, sum(total) t from v group by metodo) x), '{}'),
      -- Por persona sólo el efectivo; las transferencias van a la cuenta del club.
      'por_socio',  coalesce((select json_agg(json_build_object('socio', vendido_por, 'total', t) order by t desc)
                                from (select vendido_por, sum(total) t from v where metodo = 'efectivo' group by vendido_por) x), '[]'),
      'por_categoria', coalesce((select json_agg(json_build_object('categoria', categoria, 'total', t) order by t desc) from (
                                  select coalesce(p.categoria, 'otros') categoria, sum(i.subtotal) t
                                    from v join public.venta_items i on i.venta_id = v.id
                                    left join public.productos p on p.id = i.producto_id group by 1) x), '[]'),
      'top',        coalesce((select json_agg(json_build_object('nombre', nombre, 'cantidad', c, 'total', t) order by c desc) from (
                                  select i.nombre, sum(i.cantidad) c, sum(i.subtotal) t
                                    from v join public.venta_items i on i.venta_id = v.id
                                   group by i.nombre order by sum(i.cantidad) desc limit 5) x), '[]'),
      -- Ganancia = ventas − costo, sólo sobre lo vendido que tiene costo cargado.
      'costo', coalesce((select sum(i.cantidad * i.costo_unit) from v join public.venta_items i on i.venta_id = v.id
                          where i.costo_unit is not null), 0),
      'ganancia', coalesce((select sum(i.subtotal - i.cantidad * i.costo_unit) from v join public.venta_items i on i.venta_id = v.id
                             where i.costo_unit is not null), 0),
      'vendido_sin_costo', coalesce((select sum(i.subtotal) from v join public.venta_items i on i.venta_id = v.id
                                      where i.costo_unit is null), 0),
      'valor_stock', coalesce((select sum(stock * costo) from public.productos
                                where activo and controla_stock and costo is not null and stock > 0), 0),
      'stock_bajo', coalesce((select json_agg(json_build_object('nombre', nombre, 'stock', stock) order by stock)
                                from public.productos where activo and controla_stock and stock <= stock_minimo), '[]')));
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
      -- Efectivo cobrado por cada persona (turnos y buffet). Las transferencias no se reparten: van todas a la cuenta del club.
      'por_quien', coalesce((select json_agg(json_build_object('quien', quien, 'nombre', coalesce(a.nombre, ''),
                          'efectivo', ef, 'turnos', tu, 'ventas', ve) order by ef desc) from (
          select quien, sum(monto) ef, sum(monto) filter (where origen = 'turno') tu, sum(monto) filter (where origen = 'venta') ve
            from m where metodo = 'efectivo' group by quien) x left join public.admins a on a.email = x.quien
          where x.ef <> 0), '[]'),
      'deudores', coalesce((select json_agg(json_build_object('cliente_id', cliente_id, 'nombre', nombre, 'celular', celular,
                          'inicio', inicio, 'precio', precio, 'cobrado', cobrado, 'falta', precio - cobrado) order by inicio)
          from v_turnos where estado_est = 'jugada' and cobrado < precio), '[]'),
      'deuda_total', (select coalesce(sum(precio - cobrado), 0) from v_turnos where estado_est = 'jugada' and cobrado < precio),
      'comprometido', (select json_build_object('turnos', count(*), 'total', coalesce(sum(precio), 0),
                          'cobrado', coalesce(sum(cobrado), 0), 'a_cobrar', coalesce(sum(precio - cobrado), 0))
                         from v_turnos where estado_est = 'confirmada'))
    from tot, jug);
end $$;
