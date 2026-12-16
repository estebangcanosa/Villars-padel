-- Turnos libres por día (tira de días de la portada) en una sola llamada. Idempotente.

-- Turnos libres de hoy y de los próximos días que se pueden reservar, en una sola llamada
-- (tira de días de la portada). total = turnos que todavía no pasaron (0 = cerrado o ya terminó el día).
create or replace function public.libres_por_dia()
returns table (fecha date, libres int, total int)
language sql stable security definer set search_path = public as $$
  select d::date,
         count(*) filter (where t.estado = 'libre')::int,
         count(t.inicio) filter (where t.estado <> 'pasado')::int
    from public.configuracion c,
         generate_series(hoy_ar(), hoy_ar() + c.dias_anticipacion, interval '1 day') d
    left join lateral turnos_del_dia(d::date) t on true
   where c.id = 1
   group by d
   order by d
$$;

grant execute on function public.libres_por_dia() to anon, authenticated;
