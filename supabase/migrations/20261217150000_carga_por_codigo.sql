-- Carga de productos y de mercadería por código de barras: cada ingreso guarda su costo unitario
-- (historial de costos), el costo del producto pasa a ser el último, y se puede cambiar sólo el precio de venta.
-- El código de barras ya era único (productos.codigo_barras unique). Idempotente.

alter table public.movimientos_stock add column if not exists costo_unit int check (costo_unit >= 0);

-- Alta o edición (sólo socios).
-- p = {id?, nombre?, articulo?, marca?, tamano?, unidad?, codigo_barras?, rubro_id, precio, costo?,
--      controla_stock, stock_minimo, activo, stock_inicial?}
-- Sin nombre, se arma con artículo, marca, tamaño y unidad.
-- El stock no se edita acá: se mueve con admin_mover_stock (así queda registrado).
create or replace function public.admin_guardar_producto(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_inicial int := coalesce(nullif(p ->> 'stock_inicial', '')::int, 0);
  v_rubro uuid := nullif(p ->> 'rubro_id', '')::uuid;
  v_articulo text := trim(coalesce(p ->> 'articulo', ''));
  v_marca text := trim(coalesce(p ->> 'marca', ''));
  v_tamano numeric := nullif(replace(trim(coalesce(p ->> 'tamano', '')), ',', '.'), '')::numeric;
  v_unidad text := nullif(trim(coalesce(p ->> 'unidad', '')), '');
  v_codigo text := nullif(regexp_replace(coalesce(p ->> 'codigo_barras', ''), '\s', '', 'g'), '');
  v_nombre text;
  v_otro text;
begin
  if v_tamano is not null and v_tamano <= 0 then raise exception 'El tamaño tiene que ser mayor a 0.'; end if;
  if v_unidad is not null and v_unidad not in ('unidades', 'ml', 'l', 'g', 'kg') then raise exception 'Unidad inválida.'; end if;
  if v_tamano is not null and v_unidad is null then raise exception 'Elegí la unidad del tamaño (ml, l, g, kg o unidades).'; end if;
  v_nombre := coalesce(nullif(regexp_replace(trim(coalesce(p ->> 'nombre', '')), '\s+', ' ', 'g'), ''),
                       producto_nombre(v_articulo, v_marca, v_tamano, v_unidad));
  if v_nombre is null then raise exception 'Poné un nombre o el artículo.'; end if;
  if coalesce((p ->> 'precio')::int, -1) < 0 then raise exception 'Poné un precio (0 o más).'; end if;
  if coalesce(nullif(p ->> 'costo', '')::int, 0) < 0 then raise exception 'El costo no puede ser negativo.'; end if;
  if v_rubro is null then raise exception 'Elegí el rubro.'; end if;
  if not exists (select 1 from public.rubros where id = v_rubro) then raise exception 'Ese rubro no existe. Actualizá la página.'; end if;
  if v_codigo is not null then
    select nombre into v_otro from public.productos where codigo_barras = v_codigo and id is distinct from v_id;
    if found then raise exception 'El código de barras % ya es de "%".', v_codigo, v_otro; end if;
  end if;
  if v_id is null then
    insert into public.productos (nombre, rubro_id, articulo, marca, tamano, unidad, codigo_barras, precio, costo,
                                  controla_stock, stock_minimo, activo)
    values (v_nombre, v_rubro, v_articulo, v_marca, v_tamano, v_unidad, v_codigo, (p ->> 'precio')::int,
            nullif(p ->> 'costo', '')::int,
            coalesce((p ->> 'controla_stock')::boolean, true), coalesce(nullif(p ->> 'stock_minimo', '')::int, 0),
            coalesce((p ->> 'activo')::boolean, true))
    returning id into v_id;
    if v_inicial <> 0 then
      update public.productos set stock = stock + v_inicial where id = v_id;
      insert into public.movimientos_stock (producto_id, cantidad, motivo, quien, nota, costo_unit)
      values (v_id, v_inicial, 'inicial', v_email, 'Stock inicial', nullif(p ->> 'costo', '')::int);
    end if;
  else
    update public.productos set
      nombre = v_nombre, rubro_id = v_rubro, precio = (p ->> 'precio')::int,
      articulo = case when p ? 'articulo' then v_articulo else articulo end,
      marca = case when p ? 'marca' then v_marca else marca end,
      tamano = case when p ? 'tamano' then v_tamano else tamano end,
      unidad = case when p ? 'unidad' then v_unidad else unidad end,
      codigo_barras = case when p ? 'codigo_barras' then v_codigo else codigo_barras end,
      costo = case when p ? 'costo' then nullif(p ->> 'costo', '')::int else costo end,
      controla_stock = coalesce((p ->> 'controla_stock')::boolean, controla_stock),
      stock_minimo = coalesce(nullif(p ->> 'stock_minimo', '')::int, stock_minimo),
      activo = coalesce((p ->> 'activo')::boolean, activo)
    where id = v_id;
    if not found then raise exception 'No encontramos ese producto.'; end if;
  end if;
  return v_id;
end $$;

-- Ingreso de mercadería con su costo (carga por código de barras y botón Stock). Sólo socios.
-- Suma el stock, el costo del producto pasa a ser el de esta compra (siempre se muestra el último)
-- y queda el movimiento con cantidad, costo unitario y quién lo cargó. p_costo_unit vacío = no cambia el costo.
-- Devuelve el stock nuevo, el costo anterior y el nuevo, y el precio (para avisar si bajó el margen).
create or replace function public.admin_ingresar_mercaderia(p_producto uuid, p_cantidad int, p_costo_unit int default null,
                                                           p_nota text default '') returns json
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_prod public.productos;
begin
  if coalesce(p_cantidad, 0) <= 0 then raise exception 'Poné cuántas unidades entraron (1 o más).'; end if;
  if p_cantidad > 100000 then raise exception 'Revisá la cantidad: % unidades es demasiado.', p_cantidad; end if;
  if p_costo_unit is not null and p_costo_unit < 0 then raise exception 'El costo no puede ser negativo.'; end if;
  select * into v_prod from public.productos where id = p_producto for update;
  if not found then raise exception 'No encontramos ese producto. Actualizá la página.'; end if;
  if not v_prod.controla_stock then raise exception '% no controla stock: activalo en Editar para cargarle mercadería.', v_prod.nombre; end if;
  update public.productos set stock = stock + p_cantidad, costo = coalesce(p_costo_unit, costo) where id = p_producto;
  insert into public.movimientos_stock (producto_id, cantidad, motivo, quien, nota, costo_unit)
  values (p_producto, p_cantidad, 'ingreso', v_email, coalesce(trim(p_nota), ''), p_costo_unit);
  return json_build_object('stock', v_prod.stock + p_cantidad, 'costo_anterior', v_prod.costo,
                           'costo', coalesce(p_costo_unit, v_prod.costo), 'precio', v_prod.precio);
end $$;

-- Cambia sólo el precio de venta (ej. después de un ingreso con costo más alto). Sólo socios. Queda en Cambios.
create or replace function public.admin_precio_producto(p_producto uuid, p_precio int) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  if coalesce(p_precio, -1) < 0 then raise exception 'Poné un precio (0 o más).'; end if;
  update public.productos set precio = p_precio where id = p_producto;
  if not found then raise exception 'No encontramos ese producto.'; end if;
end $$;

-- Historial de costos de un producto, más nuevo primero (sólo socios):
-- cada ingreso de mercadería con costo, el stock inicial, y los cambios de costo hechos a mano en Editar.
create or replace function public.admin_historial_costos(p_producto uuid) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(x order by x.fecha desc) from (
    select m.creado_at fecha, m.costo_unit costo, m.motivo origen, m.cantidad, m.quien
      from public.movimientos_stock m
     where m.producto_id = p_producto and m.costo_unit is not null and m.motivo in ('ingreso', 'inicial')
    union all
    -- Costo cargado o cambiado en el formulario (los que vienen de un ingreso ya están arriba: misma transacción).
    select c.creado_at, case when c.operacion = 'alta' then (c.detalle ->> 'costo')::int
                             else (c.detalle -> 'costo' ->> 'despues')::int end, 'edicion', null, c.quien
      from public.cambios c
     where c.tabla = 'productos' and c.registro = p_producto::text and c.detalle ? 'costo'
       and case when c.operacion = 'alta' then c.detalle ->> 'costo' else c.detalle -> 'costo' ->> 'despues' end is not null
       and not exists (select 1 from public.movimientos_stock m
                        where m.producto_id = p_producto and m.creado_at = c.creado_at and m.costo_unit is not null)
  ) x), '[]');
end $$;

grant execute on function public.admin_ingresar_mercaderia(uuid, int, int, text), public.admin_precio_producto(uuid, int),
  public.admin_historial_costos(uuid) to authenticated;
revoke execute on function public.admin_ingresar_mercaderia(uuid, int, int, text), public.admin_precio_producto(uuid, int),
  public.admin_historial_costos(uuid) from public, anon;
