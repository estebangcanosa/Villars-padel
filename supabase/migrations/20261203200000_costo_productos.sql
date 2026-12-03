-- Precio de costo en productos, costo al momento de vender y ganancia del buffet.
-- Idempotente: se puede aplicar más de una vez.
alter table public.productos add column if not exists costo int check (costo >= 0);
alter table public.venta_items add column if not exists costo_unit int;

create or replace function public.admin_productos() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  -- Los empleados ven el producto sin el precio de costo.
  return coalesce((select json_agg(case when es_socio() then to_jsonb(p) else to_jsonb(p) - 'costo' end
                                   order by p.activo desc, p.categoria, p.nombre)
                     from public.productos p), '[]');
end $$;

create or replace function public.admin_guardar_producto(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_inicial int := coalesce(nullif(p ->> 'stock_inicial', '')::int, 0);
begin
  if coalesce(trim(p ->> 'nombre'), '') = '' then raise exception 'Poné un nombre.'; end if;
  if coalesce((p ->> 'precio')::int, -1) < 0 then raise exception 'Poné un precio (0 o más).'; end if;
  if coalesce(nullif(p ->> 'costo', '')::int, 0) < 0 then raise exception 'El costo no puede ser negativo.'; end if;
  if v_id is null then
    insert into public.productos (nombre, categoria, precio, costo, controla_stock, stock_minimo, activo)
    values (trim(p ->> 'nombre'), coalesce(p ->> 'categoria', 'otros'), (p ->> 'precio')::int,
            nullif(p ->> 'costo', '')::int,
            coalesce((p ->> 'controla_stock')::boolean, true), coalesce(nullif(p ->> 'stock_minimo', '')::int, 0),
            coalesce((p ->> 'activo')::boolean, true))
    returning id into v_id;
    if v_inicial <> 0 then
      perform admin_mover_stock(v_id, v_inicial, 'inicial', 'Stock inicial');
    end if;
  else
    update public.productos set
      nombre = trim(p ->> 'nombre'), categoria = coalesce(p ->> 'categoria', categoria), precio = (p ->> 'precio')::int,
      costo = case when p ? 'costo' then nullif(p ->> 'costo', '')::int else costo end,
      controla_stock = coalesce((p ->> 'controla_stock')::boolean, controla_stock),
      stock_minimo = coalesce(nullif(p ->> 'stock_minimo', '')::int, stock_minimo),
      activo = coalesce((p ->> 'activo')::boolean, activo)
    where id = v_id;
  end if;
  return v_id;
end $$;

create or replace function public.admin_vender(p_items jsonb, p_metodo text, p_nota text default '') returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  v_venta uuid;
  v_item jsonb;
  v_prod public.productos;
  v_cant int;
  v_precio int;
  v_total int := 0;
begin
  if p_metodo not in ('efectivo', 'transferencia') then raise exception 'Elegí efectivo o transferencia.'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Agregá al menos un producto.'; end if;

  insert into public.ventas (vendido_por, metodo, total, nota) values (v_email, p_metodo, 0, coalesce(trim(p_nota), ''))
  returning id into v_venta;

  for v_item in select * from jsonb_array_elements(p_items) loop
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

    insert into public.venta_items (venta_id, producto_id, nombre, cantidad, precio_unit, subtotal, costo_unit)
    values (v_venta, v_prod.id, v_prod.nombre, v_cant, v_precio, v_cant * v_precio, v_prod.costo);
    v_total := v_total + v_cant * v_precio;

    if v_prod.controla_stock then
      update public.productos set stock = stock - v_cant where id = v_prod.id;
      insert into public.movimientos_stock (producto_id, cantidad, motivo, venta_id, quien)
      values (v_prod.id, -v_cant, 'venta', v_venta, v_email);
    end if;
  end loop;

  update public.ventas set total = v_total where id = v_venta;
  return v_venta;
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
      'por_socio',  coalesce((select json_agg(json_build_object('socio', vendido_por, 'total', t) order by t desc)
                                from (select vendido_por, sum(total) t from v group by vendido_por) x), '[]'),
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
