-- Rubros y subrubros de productos (en lugar de las categorías fijas), y datos para armar el nombre:
-- artículo, marca, tamaño, unidad y código de barras. Los cupones de ventas pasan de categoría a rubro.
-- Las categorías de antes (bebidas, alimentos, pelotas, paletas, alquiler, otros) pasan a ser rubros con el mismo nombre.
-- Idempotente: se puede volver a correr.

-- Rubros y subrubros (un solo nivel: un subrubro es un rubro con padre_id).
-- No se borran: se desactivan. Los edita un socio; los empleados sólo los ven para filtrar.
create table if not exists public.rubros (
  id        uuid primary key default gen_random_uuid(),
  nombre    text not null check (trim(nombre) <> ''),
  padre_id  uuid references public.rubros(id) on delete restrict,   -- null = rubro; con padre = subrubro
  orden     int  not null default 0,
  activo    boolean not null default true,
  creado_at timestamptz not null default now()
);
-- Sin nombres repetidos entre hermanos (sin importar mayúsculas).
create unique index if not exists rubros_nombre_idx
  on public.rubros (coalesce(padre_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(nombre));
create index if not exists rubros_padre_idx on public.rubros (padre_id, orden);

-- Un solo nivel: el padre tiene que ser un rubro (no un subrubro) y un rubro con subrubros no puede pasar a ser subrubro.
create or replace function public.rubros_un_nivel() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.padre_id is not null then
    if new.padre_id = new.id then raise exception 'Un rubro no puede ser subrubro de sí mismo.'; end if;
    if exists (select 1 from public.rubros where id = new.padre_id and padre_id is not null) then
      raise exception 'Un subrubro no puede tener subrubros (hay un solo nivel).';
    end if;
    if exists (select 1 from public.rubros where padre_id = new.id) then
      raise exception 'Un rubro que tiene subrubros no puede pasar a ser subrubro.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists rubros_un_nivel on public.rubros;
create trigger rubros_un_nivel before insert or update of padre_id on public.rubros
  for each row execute function public.rubros_un_nivel();

-- Rubros de arranque (los de las categorías fijas de antes). Sólo si todavía no hay ninguno.
insert into public.rubros (nombre, orden)
select v.nombre, v.orden
  from (values ('Bebidas', 1), ('Alimentos', 2), ('Pelotas', 3), ('Paletas', 4), ('Alquiler', 5), ('Otros', 6)) v(nombre, orden)
 where not exists (select 1 from public.rubros);

-- "Bebidas › Aguas" (o sólo "Bebidas" si es un rubro).
create or replace function public.rubro_ruta(p_id uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(p.nombre || ' › ', '') || r.nombre
    from public.rubros r left join public.rubros p on p.id = r.padre_id
   where r.id = p_id
$$;

-- Rubro o subrubro del producto, y los datos con los que se arma el nombre:
-- "Artículo Marca Tamaño unidad" (ej. "Agua sin gas Villavicencio 500 ml"). El nombre se puede editar a mano.
alter table public.productos add column if not exists rubro_id uuid references public.rubros(id) on delete restrict;
alter table public.productos add column if not exists articulo text not null default '';   -- genérico, ej. "Agua sin gas"
alter table public.productos add column if not exists marca text not null default '';
alter table public.productos add column if not exists tamano numeric check (tamano > 0);
alter table public.productos add column if not exists unidad text check (unidad in ('unidades', 'ml', 'l', 'g', 'kg'));
alter table public.productos add column if not exists codigo_barras text unique;            -- opcional, para el lector
create index if not exists productos_rubro_idx on public.productos (rubro_id);

-- Migración desde las categorías fijas (bebidas, alimentos, ...): cada categoría pasa a ser un rubro.
-- Sólo corre si todavía existe la columna vieja; no deja registros en Cambios.
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'productos' and column_name = 'categoria') then
    insert into public.rubros (nombre, orden)
    select initcap(c.categoria), (select coalesce(max(orden), 0) from public.rubros where padre_id is null) + row_number() over (order by c.categoria)
      from (select distinct categoria from public.productos) c
     where not exists (select 1 from public.rubros r where r.padre_id is null and lower(r.nombre) = lower(c.categoria));
    alter table public.productos disable trigger user;
    update public.productos p set rubro_id = r.id
      from public.rubros r
     where r.padre_id is null and lower(r.nombre) = lower(p.categoria) and p.rubro_id is null;
    update public.productos set articulo = nombre where articulo = '';
    alter table public.productos enable trigger user;
    alter table public.productos drop column categoria;
  end if;
end $$;

-- Ventas: sólo productos de este rubro (y sus subrubros) o de este subrubro. Vacío = todos.
alter table public.cupones add column if not exists rubro_id uuid references public.rubros(id) on delete set null;

-- Migración desde la categoría fija vieja (texto) al rubro del mismo nombre. Sólo corre si existe la columna vieja.
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'cupones' and column_name = 'categoria') then
    insert into public.rubros (nombre, orden)
    select initcap(c.categoria), (select coalesce(max(orden), 0) from public.rubros where padre_id is null) + row_number() over (order by c.categoria)
      from (select distinct categoria from public.cupones where categoria is not null) c
     where not exists (select 1 from public.rubros r where r.padre_id is null and lower(r.nombre) = lower(c.categoria));
    alter table public.cupones disable trigger user;
    update public.cupones c set rubro_id = r.id
      from public.rubros r
     where r.padre_id is null and lower(r.nombre) = lower(c.categoria) and c.rubro_id is null;
    alter table public.cupones enable trigger user;
    alter table public.cupones drop column categoria;
  end if;
end $$;

-- Seguridad: los rubros, como los productos, sólo los tocan los socios (los empleados los leen con admin_rubros).
grant select, insert, update, delete on public.rubros to authenticated;
revoke all on public.rubros from anon;
alter table public.rubros enable row level security;
drop policy if exists socios_todo on public.rubros;
create policy socios_todo on public.rubros for all to authenticated using (public.es_socio()) with check (public.es_socio());
-- Los cambios de rubros quedan en Cambios.
drop trigger if exists registrar_cambio on public.rubros;
create trigger registrar_cambio after insert or update or delete on public.rubros
  for each row execute function public.registrar_cambio();

-- ---------------------------------------------------------------------
-- 9. REGISTRO DE CAMBIOS (automático)
--    Cada alta, cambio o baja en estas tablas queda anotado con quién y qué cambió.
-- ---------------------------------------------------------------------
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

create or replace function public.admin_productos() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  -- Los empleados ven el producto sin el precio de costo.
  return coalesce((select json_agg(case when es_socio() then to_jsonb(p) else to_jsonb(p) - 'costo' end
                                   order by p.activo desc, p.nombre)
                     from public.productos p), '[]');
end $$;

-- Rubros y subrubros (también los inactivos), en orden. Los ven los empleados para filtrar al vender.
-- productos = cuántos productos activos tiene directamente.
create or replace function public.admin_rubros() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  return coalesce((
    select json_agg(json_build_object('id', r.id, 'nombre', r.nombre, 'padre_id', r.padre_id, 'orden', r.orden,
                                      'activo', r.activo,
                                      'productos', (select count(*) from public.productos p where p.rubro_id = r.id and p.activo))
                    order by coalesce(p.orden, r.orden), coalesce(p.nombre, r.nombre), r.padre_id nulls first, r.orden, r.nombre)
      from public.rubros r left join public.rubros p on p.id = r.padre_id), '[]');
end $$;

-- Alta o edición de un rubro o subrubro (sólo socios). p = {id?, nombre, padre_id? (sólo al crear), activo?}
-- No se borran: se desactivan. Desactivar un rubro desactiva también sus subrubros.
create or replace function public.admin_guardar_rubro(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_nombre text := regexp_replace(trim(coalesce(p ->> 'nombre', '')), '\s+', ' ', 'g');
  v_padre uuid;
  v_activo boolean;
  r public.rubros;
begin
  if v_nombre = '' then raise exception 'Poné un nombre.'; end if;
  if length(v_nombre) > 40 then raise exception 'El nombre puede tener hasta 40 letras.'; end if;
  if v_id is null then
    v_padre := nullif(p ->> 'padre_id', '')::uuid;
    if v_padre is not null and not exists (select 1 from public.rubros where id = v_padre and padre_id is null) then
      raise exception 'Elegí un rubro para el subrubro.';
    end if;
  else
    select * into r from public.rubros where id = v_id;
    if not found then raise exception 'No encontramos ese rubro.'; end if;
    v_padre := r.padre_id;
  end if;
  if exists (select 1 from public.rubros where padre_id is not distinct from v_padre and lower(nombre) = lower(v_nombre)
                                             and id is distinct from v_id) then
    raise exception 'Ya hay un % que se llama "%".', case when v_padre is null then 'rubro' else 'subrubro en ese rubro' end, v_nombre;
  end if;

  if v_id is null then
    insert into public.rubros (nombre, padre_id, orden)
    values (v_nombre, v_padre, (select coalesce(max(orden), 0) + 1 from public.rubros where padre_id is not distinct from v_padre))
    returning id into v_id;
  else
    v_activo := coalesce((p ->> 'activo')::boolean, r.activo);
    if v_activo and not r.activo and v_padre is not null
       and not (select activo from public.rubros where id = v_padre) then
      raise exception 'Primero activá el rubro %.', (select nombre from public.rubros where id = v_padre);
    end if;
    update public.rubros set nombre = v_nombre, activo = v_activo
     where id = v_id and (nombre, activo) is distinct from (v_nombre, v_activo);
    if not v_activo then
      update public.rubros set activo = false where padre_id = v_id and activo;
    end if;
  end if;
  return v_id;
end $$;

-- Sube (p_direccion = -1) o baja (+1) un rubro entre sus hermanos (sólo socios).
create or replace function public.admin_mover_rubro(p_id uuid, p_direccion int) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_padre uuid;
  v_ids uuid[];
  v_pos int;
  v_otro int;
begin
  select padre_id into v_padre from public.rubros where id = p_id;
  if not found then raise exception 'No encontramos ese rubro.'; end if;
  select array_agg(id order by orden, nombre) into v_ids from public.rubros where padre_id is not distinct from v_padre;
  v_pos := array_position(v_ids, p_id);
  v_otro := v_pos + sign(coalesce(p_direccion, 0))::int;
  if v_otro < 1 or v_otro > array_length(v_ids, 1) or v_otro = v_pos then return; end if;
  v_ids[v_pos] := v_ids[v_otro];
  v_ids[v_otro] := p_id;
  -- Reordena 1, 2, 3... tocando sólo los que cambian (así Cambios muestra sólo lo que se movió).
  update public.rubros r set orden = x.n
    from unnest(v_ids) with ordinality x(id, n)
   where r.id = x.id and r.orden <> x.n;
end $$;

-- Arma el nombre "Artículo Marca Tamaño unidad" (ej. "Agua sin gas Villavicencio 500 ml"; 1.5 → "1,5").
create or replace function public.producto_nombre(p_articulo text, p_marca text, p_tamano numeric, p_unidad text) returns text
language sql immutable as $$
  select nullif(regexp_replace(trim(concat_ws(' ', nullif(trim(p_articulo), ''), nullif(trim(p_marca), ''),
                case when p_tamano is not null then replace(trim_scale(p_tamano)::text, '.', ',') ||
                     coalesce(' ' || nullif(p_unidad, ''), '') end)), '\s+', ' ', 'g'), '')
$$;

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
      perform admin_mover_stock(v_id, v_inicial, 'inicial', 'Stock inicial');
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

-- Registra una venta. p_items = [{producto_id, cantidad, precio_unit?}]  (precio_unit vacío = precio del producto)
-- p_cupon: código de descuento opcional · p_celular: de quien lo usa (clientes con límite por persona).
drop function if exists public.admin_vender(jsonb, text, text);
create or replace function public.admin_vender(p_items jsonb, p_metodo text, p_nota text default '',
                                               p_cupon text default null, p_celular text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  v_venta uuid;
  v_item jsonb;
  v_prod public.productos;
  v_cant int;
  v_precio int;
  v_total int := 0;
  v_lineas jsonb := '[]';
  v_descs jsonb;
  v_desc int;
  v_desc_total int := 0;
  v_cupon record;
  v_cod text := nullif(upper(trim(coalesce(p_cupon, ''))), '');
  n int := 0;
begin
  if p_metodo not in ('efectivo', 'transferencia') then raise exception 'Elegí efectivo o transferencia.'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Agregá al menos un producto.'; end if;

  -- 1) Controla cada producto (precio, stock) y arma las líneas.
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
    v_lineas := v_lineas || jsonb_build_object('producto_id', v_prod.id, 'rubro_id', v_prod.rubro_id,
                                               'rubro_padre', (select padre_id from public.rubros where id = v_prod.rubro_id),
                                               'cantidad', v_cant, 'precio', v_precio);
  end loop;

  -- 2) Cupón: cuánto se descuenta en cada línea.
  if v_cod is not null then
    select * into v_cupon from cupon_controlar(v_cod, 'ventas', normalizar_celular(p_celular));
    v_descs := cupon_descuento_lineas(v_cupon.tipo, v_cupon.valor, v_cupon.tope, v_cupon.rubro_id, v_cupon.producto_id, v_lineas);
  end if;

  insert into public.ventas (vendido_por, metodo, total, nota, cupon) values (v_email, p_metodo, 0, coalesce(trim(p_nota), ''), v_cod)
  returning id into v_venta;

  -- 3) Guarda las líneas y descuenta el stock.
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_prod from public.productos where id = (v_item ->> 'producto_id')::uuid;
    v_cant := (v_item ->> 'cantidad')::int;
    v_precio := (v_lineas -> n ->> 'precio')::int;
    v_desc := coalesce((v_descs ->> n)::int, 0);
    n := n + 1;

    insert into public.venta_items (venta_id, producto_id, nombre, cantidad, precio_unit, subtotal, costo_unit, descuento)
    values (v_venta, v_prod.id, v_prod.nombre, v_cant, v_precio, v_cant * v_precio - v_desc, v_prod.costo, v_desc);
    v_total := v_total + v_cant * v_precio - v_desc;
    v_desc_total := v_desc_total + v_desc;

    if v_prod.controla_stock then
      update public.productos set stock = stock - v_cant where id = v_prod.id;
      insert into public.movimientos_stock (producto_id, cantidad, motivo, venta_id, quien)
      values (v_prod.id, -v_cant, 'venta', v_venta, v_email);
    end if;
  end loop;

  update public.ventas set total = v_total, descuento = v_desc_total where id = v_venta;
  if v_cod is not null then
    perform cupon_registrar_uso(v_cupon.id, v_cod, cupon_persona(v_cupon.para, p_celular), v_desc_total, null, v_venta);
  end if;
  return v_venta;
end $$;

-- Resumen de ventas del mes.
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
      -- Por rubro y subrubro (subrubro vacío = productos cargados directo en el rubro).
      'por_rubro', coalesce((select json_agg(json_build_object('rubro', rubro, 'subrubro', subrubro, 'total', t)
                                             order by orden_rubro, rubro, subrubro nulls first) from (
                              select coalesce(pa.nombre, r.nombre, 'Sin rubro') rubro,
                                     case when pa.id is not null then r.nombre end subrubro,
                                     min(coalesce(pa.orden, r.orden, 999999)) orden_rubro, sum(i.subtotal) t
                                from v join public.venta_items i on i.venta_id = v.id
                                left join public.productos p on p.id = i.producto_id
                                left join public.rubros r on r.id = p.rubro_id
                                left join public.rubros pa on pa.id = r.padre_id
                               group by 1, 2) x), '[]'),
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

-- Líneas de una venta que coinciden con el producto o el rubro del cupón (i = posición, desde 1).
-- Un cupón de un rubro vale también para los productos de sus subrubros.
drop function if exists public.cupon_lineas(jsonb, text, uuid);
create or replace function public.cupon_lineas(p_lineas jsonb, p_rubro uuid, p_producto uuid)
returns table (i int, precio int, cantidad int)
language sql immutable as $$
  select e.i::int, (e.v ->> 'precio')::int, (e.v ->> 'cantidad')::int
    from jsonb_array_elements(p_lineas) with ordinality e(v, i)
   where (p_producto is null or (e.v ->> 'producto_id')::uuid = p_producto)
     and (p_rubro is null or e.v ->> 'rubro_id' = p_rubro::text or e.v ->> 'rubro_padre' = p_rubro::text)
$$;

-- Descuento de cada línea de una venta. p_lineas = [{producto_id, rubro_id, rubro_padre, cantidad, precio}]
-- Devuelve un array con el descuento de cada línea, en el mismo orden.
--   artículo: las unidades gratis van a las más baratas que coincidan.
--   porcentaje / monto: sobre las líneas que coinciden, repartido en proporción a cada subtotal.
drop function if exists public.cupon_descuento_lineas(text, int, int, text, uuid, jsonb);
create or replace function public.cupon_descuento_lineas(p_tipo text, p_valor int, p_tope int, p_rubro uuid,
                                                         p_producto uuid, p_lineas jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_n int := jsonb_array_length(p_lineas);
  v_desc int[] := array_fill(0, array[greatest(v_n, 1)]);
  v_base int;
  v_total int;
  v_resto int;
  v_unid int;
  l record;
begin
  if p_tipo = 'articulo' then
    v_resto := greatest(p_valor, 1);
    for l in select * from cupon_lineas(p_lineas, p_rubro, p_producto) x where x.precio > 0 order by x.precio, x.i loop
      exit when v_resto = 0;
      v_unid := least(v_resto, l.cantidad);
      v_desc[l.i] := v_unid * l.precio;
      v_resto := v_resto - v_unid;
    end loop;
  elsif p_tipo in ('porcentaje', 'monto') then
    select coalesce(sum(x.cantidad * x.precio), 0) into v_base from cupon_lineas(p_lineas, p_rubro, p_producto) x;
    if v_base > 0 then
      v_total := case when p_tipo = 'porcentaje'
                      then least(round(v_base * p_valor / 100.0)::int, coalesce(p_tope, v_base))
                      else least(p_valor, v_base) end;
      v_resto := v_total;
      for l in select * from cupon_lineas(p_lineas, p_rubro, p_producto) x order by x.i loop
        v_desc[l.i] := floor(v_total::numeric * l.cantidad * l.precio / v_base);
        v_resto := v_resto - v_desc[l.i];
      end loop;
      -- Lo que quedó por redondeo, a las primeras líneas que tengan lugar.
      for l in select * from cupon_lineas(p_lineas, p_rubro, p_producto) x order by x.i loop
        exit when v_resto = 0;
        v_unid := least(v_resto, l.cantidad * l.precio - v_desc[l.i]);
        v_desc[l.i] := v_desc[l.i] + v_unid;
        v_resto := v_resto - v_unid;
      end loop;
    end if;
  end if;

  if (select coalesce(sum(x), 0) from unnest(v_desc) x) = 0 then
    if p_tipo = 'articulo' and p_producto is not null then
      raise exception 'Este cupón es para %: agregalo a la venta.', (select nombre from public.productos where id = p_producto);
    elsif p_rubro is not null then
      raise exception 'Este cupón es sólo para productos de %: agregá alguno a la venta.', rubro_ruta(p_rubro);
    end if;
    raise exception 'El cupón no descuenta nada en esta venta.';
  end if;
  return to_jsonb(v_desc[1:v_n]);
end $$;

-- Para el panel: cuánto descuenta un cupón en un turno (p_precio) o en una venta (p_items, como en admin_vender).
create or replace function public.admin_ver_cupon(p_codigo text, p_celular text default '', p_precio int default null,
                                                  p_items jsonb default null) returns json
language plpgsql security definer set search_path = public as $$
declare
  c public.cupones;
  v_lineas jsonb := '[]';
  v_descs jsonb;
  v_item jsonb;
  v_prod public.productos;
begin
  perform exigir_admin();
  if p_items is null then
    c := cupon_controlar(p_codigo, 'turnos', p_celular, true);
    return json_build_object('nombre', c.nombre, 'para', c.para, 'limite_persona', c.limite_persona,
                             'descuento', cupon_descuento_turno(c.tipo, c.valor, c.tope, coalesce(p_precio, 0)));
  end if;
  c := cupon_controlar(p_codigo, 'ventas', p_celular, true);
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_prod from public.productos where id = (v_item ->> 'producto_id')::uuid;
    if not found then raise exception 'Un producto ya no existe. Actualizá la página.'; end if;
    v_lineas := v_lineas || jsonb_build_object('producto_id', v_prod.id, 'rubro_id', v_prod.rubro_id,
                  'rubro_padre', (select padre_id from public.rubros where id = v_prod.rubro_id),
                  'cantidad', (v_item ->> 'cantidad')::int,
                  'precio', coalesce(nullif(v_item ->> 'precio_unit', '')::int, v_prod.precio));
  end loop;
  v_descs := cupon_descuento_lineas(c.tipo, c.valor, c.tope, c.rubro_id, c.producto_id, v_lineas);
  return json_build_object('nombre', c.nombre, 'para', c.para, 'limite_persona', c.limite_persona,
                           'descuento', (select sum(x::int) from jsonb_array_elements_text(v_descs) x), 'lineas', v_descs);
end $$;

-- Cupones del equipo vigentes, con cuántos usos le quedan a quien está usando el panel.
create or replace function public.mis_cupones_equipo() returns json
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  return coalesce((
    select json_agg(json_build_object(
             'id', c.id, 'nombre', c.nombre, 'tipo', c.tipo, 'valor', c.valor, 'tope', c.tope,
             'aplica_a', c.aplica_a, 'rubro', rubro_ruta(c.rubro_id), 'periodo', c.periodo, 'limite_persona', c.limite_persona,
             'codigo', (select min(codigo) from public.cupon_codigos where cupon_id = c.id),
             'usados', u.n,
             'quedan', case when c.limite_persona is null then null else greatest(c.limite_persona - u.n, 0) end)
           order by c.nombre)
      from public.cupones c
      cross join lateral (
        select count(*)::int n from public.cupon_usos x
         where x.cupon_id = c.id and x.persona = v_email and x.creado_at >= cupon_inicio_periodo(c.periodo)
           and cupon_uso_vale(x.anulado_at, x.reserva_id, x.venta_id)) u
     where c.para = 'equipo' and c.activo and not c.codigos_unicos
       and (c.desde is null or c.desde <= hoy_ar()) and (c.vence is null or c.vence >= hoy_ar())), '[]');
end $$;

-- Lista de cupones para la sección Cupones (sólo socios).
create or replace function public.admin_cupones() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((
    select json_agg(to_jsonb(c) || jsonb_build_object(
             'producto', (select nombre from public.productos where id = c.producto_id),
             'rubro', rubro_ruta(c.rubro_id),
             'codigo', case when not c.codigos_unicos then (select min(codigo) from public.cupon_codigos where cupon_id = c.id) end,
             'codigos', k.total, 'codigos_usados', k.usados,
             'usos', u.n, 'descontado', u.total,
             'estado', case
                when not c.activo then 'inactivo'
                when c.vence is not null and c.vence < hoy_ar() then 'vencido'
                when c.desde is not null and c.desde > hoy_ar() then 'programado'
                when c.usos_max is not null and u.n >= c.usos_max then 'agotado'
                when c.codigos_unicos and k.usados >= k.total then 'agotado'
                else 'activo' end)
           order by c.activo desc, c.creado_at desc)
      from public.cupones c
      cross join lateral (
        select count(*)::int n, coalesce(sum(x.descuento), 0)::int total from public.cupon_usos x
         where x.cupon_id = c.id and cupon_uso_vale(x.anulado_at, x.reserva_id, x.venta_id)) u
      cross join lateral (
        select count(*)::int total,
               count(*) filter (where exists (select 1 from public.cupon_usos x where x.codigo = cc.codigo
                                               and cupon_uso_vale(x.anulado_at, x.reserva_id, x.venta_id)))::int usados
          from public.cupon_codigos cc where cc.cupon_id = c.id) k), '[]');
end $$;

-- Alta o edición de un cupón (sólo socios).
-- p = {id?, nombre, para, tipo, valor, tope?, aplica_a, rubro_id?, producto_id?, usos_max?, limite_persona?, periodo,
--      desde?, vence?, activo, codigos_unicos, codigo (si es un código para todos) | cantidad + prefijo (si son únicos)}
-- Los códigos no se cambian al editar: se agregan más con admin_cupon_agregar_codigos.
create or replace function public.admin_guardar_cupon(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_tipo text := p ->> 'tipo';
  v_aplica text := coalesce(nullif(p ->> 'aplica_a', ''), 'ambos');
  v_valor int := coalesce(nullif(p ->> 'valor', '')::int, 0);
  v_unicos boolean := coalesce((p ->> 'codigos_unicos')::boolean, false);
  v_cod text := upper(regexp_replace(coalesce(p ->> 'codigo', ''), '\s', '', 'g'));
  v_prefijo text := upper(regexp_replace(coalesce(p ->> 'prefijo', ''), '[^A-Za-z0-9]', '', 'g'));
  v_cant int := coalesce(nullif(p ->> 'cantidad', '')::int, 0);
  v_desde date := nullif(p ->> 'desde', '')::date;
  v_vence date := nullif(p ->> 'vence', '')::date;
  v_cat uuid := nullif(p ->> 'rubro_id', '')::uuid;
  v_prod uuid := nullif(p ->> 'producto_id', '')::uuid;
begin
  if coalesce(trim(p ->> 'nombre'), '') = '' then raise exception 'Poné un nombre (ej. "Verano 20 %%").'; end if;
  if v_tipo is null or v_tipo not in ('porcentaje', 'monto', 'turno', 'articulo') then raise exception 'Elegí el tipo de descuento.'; end if;
  if v_tipo = 'porcentaje' and v_valor not between 1 and 100 then raise exception 'El porcentaje tiene que ser de 1 a 100.'; end if;
  if v_tipo = 'monto' and v_valor <= 0 then raise exception 'Poné el monto a descontar.'; end if;
  if v_tipo = 'articulo' then
    v_valor := greatest(v_valor, 1);
    if v_prod is null and v_cat is null then raise exception 'Elegí el producto o el rubro que se regala.'; end if;
  end if;
  if v_tipo = 'turno' then v_aplica := 'turnos'; v_valor := 0; v_cat := null; v_prod := null; end if;
  if v_tipo = 'articulo' then v_aplica := 'ventas'; end if;
  if v_tipo in ('porcentaje', 'monto') then v_prod := null; end if;
  if v_aplica = 'turnos' then v_cat := null; end if;
  if v_cat is not null and not exists (select 1 from public.rubros where id = v_cat) then
    raise exception 'Ese rubro no existe. Actualizá la página.';
  end if;
  if v_desde is not null and v_vence is not null and v_vence < v_desde then
    raise exception 'La fecha de vencimiento es anterior a la de inicio.';
  end if;
  if coalesce(nullif(p ->> 'limite_persona', '')::int, 1) <= 0 or coalesce(nullif(p ->> 'usos_max', '')::int, 1) <= 0 then
    raise exception 'Los límites tienen que ser mayores a 0 (o quedar vacíos = sin límite).';
  end if;

  if v_id is null then
    if v_unicos then
      if v_cant not between 1 and 1000 then raise exception 'Poné cuántos códigos generar (1 a 1000).'; end if;
      if length(v_prefijo) > 12 then raise exception 'El prefijo puede tener hasta 12 letras o números.'; end if;
    else
      if v_cod !~ '^[A-Z0-9-]{3,30}$' then
        raise exception 'El código tiene que tener de 3 a 30 letras (sin acentos ni ñ), números o guiones.';
      end if;
      if exists (select 1 from public.cupon_codigos where codigo = v_cod) then
        raise exception 'Ya existe un cupón con el código %.', v_cod;
      end if;
    end if;
    insert into public.cupones (nombre, para, tipo, valor, tope, aplica_a, rubro_id, producto_id, usos_max,
                                limite_persona, periodo, desde, vence, codigos_unicos, prefijo, activo, creado_por)
    values (trim(p ->> 'nombre'), coalesce(nullif(p ->> 'para', ''), 'clientes'), v_tipo, v_valor,
            nullif(p ->> 'tope', '')::int, v_aplica, v_cat, v_prod,
            case when v_unicos then null else nullif(p ->> 'usos_max', '')::int end,
            nullif(p ->> 'limite_persona', '')::int, coalesce(nullif(p ->> 'periodo', ''), 'total'),
            v_desde, v_vence, v_unicos, v_prefijo, coalesce((p ->> 'activo')::boolean, true), v_email)
    returning id into v_id;
    if v_unicos then perform cupon_generar_codigos(v_id, v_prefijo, v_cant);
    else insert into public.cupon_codigos (codigo, cupon_id) values (v_cod, v_id);
    end if;
  else
    update public.cupones set
      nombre = trim(p ->> 'nombre'), para = coalesce(nullif(p ->> 'para', ''), para), tipo = v_tipo, valor = v_valor,
      tope = nullif(p ->> 'tope', '')::int, aplica_a = v_aplica, rubro_id = v_cat, producto_id = v_prod,
      usos_max = case when codigos_unicos then null else nullif(p ->> 'usos_max', '')::int end,
      limite_persona = nullif(p ->> 'limite_persona', '')::int, periodo = coalesce(nullif(p ->> 'periodo', ''), periodo),
      desde = v_desde, vence = v_vence, activo = coalesce((p ->> 'activo')::boolean, activo)
    where id = v_id;
    if not found then raise exception 'No encontramos ese cupón.'; end if;
  end if;
  return v_id;
end $$;

grant execute on function public.admin_rubros(), public.admin_guardar_rubro(jsonb), public.admin_mover_rubro(uuid, int)
  to authenticated;
revoke execute on function public.admin_rubros(), public.admin_guardar_rubro(jsonb), public.admin_mover_rubro(uuid, int),
  public.rubro_ruta(uuid) from public, anon;
revoke execute on function public.cupon_descuento_lineas(text, int, int, uuid, uuid, jsonb) from public, anon, authenticated;
