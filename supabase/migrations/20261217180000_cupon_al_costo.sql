-- Cupón "al costo" para socios: un socio compra en el buffet/tienda pagando el costo de cada producto.
--   · tipo 'al_costo' y destinatario 'socios'. Sólo lo aplica un socio, para sí mismo (exigir_socio en la base).
--   · Opcional: sólo ciertos rubros/subrubros (cupones.rubros), tope de unidades o de $ (lo que paga al costo)
--     por período (cupones.periodo) y vencimiento (cupones.vence, como siempre).
--   · La venta queda marcada (ventas.consumo_socio). Cada línea guarda precio de venta, descuento y lo pagado,
--     y costo_unit = lo pagado por unidad: en la ganancia cuenta como margen 0, no como pérdida.
--   · Anular la venta anula el uso del cupón (no se borra) y queda en Cambios.
-- Idempotente.

-- 1) Tablas -----------------------------------------------------------------------------------------
alter table public.cupones drop constraint if exists cupones_para_check;
alter table public.cupones add constraint cupones_para_check check (para in ('clientes', 'equipo', 'socios'));
alter table public.cupones drop constraint if exists cupones_tipo_check;
alter table public.cupones add constraint cupones_tipo_check check (tipo in ('porcentaje', 'monto', 'turno', 'articulo', 'al_costo'));
alter table public.cupones drop constraint if exists cupones_valor_valido;
alter table public.cupones add constraint cupones_valor_valido check (
  (tipo = 'porcentaje' and valor between 1 and 100) or (tipo = 'monto' and valor > 0)
  or (tipo = 'articulo' and valor > 0) or tipo in ('turno', 'al_costo'));
-- Al costo: sólo productos de estos rubros o subrubros (un rubro incluye sus subrubros). Vacío = todos.
alter table public.cupones add column if not exists rubros uuid[];
-- Al costo: máximo de unidades y de $ (lo que paga el socio) por persona en el período. Vacío = sin tope.
alter table public.cupones add column if not exists tope_unidades int check (tope_unidades > 0);
alter table public.cupones add column if not exists tope_monto int check (tope_monto > 0);

-- La venta es un consumo de socio al costo.
alter table public.ventas add column if not exists consumo_socio boolean not null default false;
-- Los socios no pagan sus consumos en efectivo: transferencia o "a su cuenta" (cuenta_socio, sólo en consumos de socio).
alter table public.ventas drop constraint if exists ventas_metodo_check;
alter table public.ventas add constraint ventas_metodo_check check (metodo in ('efectivo', 'transferencia', 'cuenta_socio'));

-- 2) Cambios: los rubros del cupón con su nombre, y los usos anulados ------------------------------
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

-- Los usos de cupones quedan en Cambios cuando se anulan (al quitar el cupón o anular la venta).
-- El alta no: ya queda en la venta o la reserva.
drop trigger if exists registrar_cambio on public.cupon_usos;
create trigger registrar_cambio after update on public.cupon_usos
  for each row execute function public.registrar_cambio();

-- 3) Quién usa el cupón y si se puede usar ----------------------------------------------------------
-- La persona: el email de quien usa el panel (equipo y socios) o el celular del cliente.
create or replace function public.cupon_persona(p_para text, p_celular text) returns text
language sql stable security definer set search_path = public as $$
  select case when p_para in ('equipo', 'socios') then lower(coalesce(auth.jwt() ->> 'email', ''))
              else normalizar_celular(p_celular) end
$$;

create or replace function public.cupon_controlar(p_codigo text, p_ambito text, p_celular text, p_vista boolean default false)
returns public.cupones
language plpgsql security definer set search_path = public as $$
declare
  v_cod text := upper(regexp_replace(coalesce(p_codigo, ''), '\s', '', 'g'));
  c public.cupones;
  v_persona text;
  v_n int;
begin
  if v_cod = '' then raise exception 'Escribí el código del cupón.'; end if;
  select cu.* into c from public.cupon_codigos cc join public.cupones cu on cu.id = cc.cupon_id
   where cc.codigo = v_cod for update of cu;
  if not found or not c.activo then raise exception 'El cupón % no existe o ya no está activo.', v_cod; end if;
  -- Cupones de socios: sólo un socio, para sí mismo (la persona es siempre su propio usuario).
  if c.para = 'socios' then perform exigir_socio(); end if;
  if c.desde is not null and hoy_ar() < c.desde then
    raise exception 'El cupón % se puede usar a partir del %.', v_cod, to_char(c.desde, 'DD/MM');
  end if;
  if c.vence is not null and hoy_ar() > c.vence then
    raise exception 'El cupón % venció el %.', v_cod, to_char(c.vence, 'DD/MM/YYYY');
  end if;
  if p_ambito = 'turnos' and (c.tipo in ('articulo', 'al_costo') or c.aplica_a = 'ventas') then
    raise exception 'El cupón % no es para turnos: se usa en el buffet.', v_cod;
  end if;
  if p_ambito = 'ventas' and (c.tipo = 'turno' or c.aplica_a = 'turnos') then
    raise exception 'El cupón % es para turnos, no para el buffet.', v_cod;
  end if;
  if c.para = 'equipo' and not es_admin() then
    raise exception 'El cupón % es sólo para el equipo del club.', v_cod;
  end if;

  if c.codigos_unicos and exists (select 1 from public.cupon_usos u
                                   where u.codigo = v_cod and cupon_uso_vale(u.anulado_at, u.reserva_id, u.venta_id)) then
    raise exception 'El código % ya se usó.', v_cod;
  end if;
  if c.usos_max is not null then
    select count(*) into v_n from public.cupon_usos u
     where u.cupon_id = c.id and cupon_uso_vale(u.anulado_at, u.reserva_id, u.venta_id);
    if v_n >= c.usos_max then raise exception 'El cupón % ya se usó todas las veces permitidas (%).', v_cod, c.usos_max; end if;
  end if;

  if c.limite_persona is not null then
    v_persona := cupon_persona(c.para, p_celular);
    if v_persona = '' or (c.para = 'clientes' and length(v_persona) <> 10) then
      if p_vista then return c; end if;
      raise exception 'Para usar el cupón % hace falta el celular de quien lo usa.', v_cod;
    end if;
    select count(*) into v_n from public.cupon_usos u
     where u.cupon_id = c.id and u.persona = v_persona and u.creado_at >= cupon_inicio_periodo(c.periodo)
       and cupon_uso_vale(u.anulado_at, u.reserva_id, u.venta_id);
    if v_n >= c.limite_persona then
      raise exception '%', format('El cupón %s ya se usó %s %s %s (máximo %s).', v_cod, v_n,
        case when v_n = 1 then 'vez' else 'veces' end,
        case c.periodo when 'dia' then 'hoy' when 'semana' then 'esta semana' when 'mes' then 'este mes'
                       else 'con ' || case when c.para = 'clientes' then 'ese celular' else 'tu usuario' end end,
        c.limite_persona || case c.periodo when 'dia' then ' por día' when 'semana' then ' por semana'
                                           when 'mes' then ' por mes' else ' por persona' end);
    end if;
  end if;
  return c;
end $$;

-- 4) Cálculo al costo ------------------------------------------------------------------------------
-- Unidades y $ que ya consumió una persona con un cupón en el período (sólo usos que cuentan).
create or replace function public.cupon_consumido(p_cupon uuid, p_persona text, p_periodo text)
returns table (unidades int, monto int)
language sql stable security definer set search_path = public as $$
  select coalesce(sum((select sum(i.cantidad) from public.venta_items i where i.venta_id = u.venta_id)), 0)::int,
         coalesce(sum((select v.total from public.ventas v where v.id = u.venta_id)), 0)::int
    from public.cupon_usos u
   where u.cupon_id = p_cupon and u.persona = p_persona and u.creado_at >= cupon_inicio_periodo(p_periodo)
     and cupon_uso_vale(u.anulado_at, u.reserva_id, u.venta_id)
$$;

-- Al costo: cada línea se paga a su costo actual (nunca más que el precio de venta).
-- p_lineas = [{producto_id, nombre, rubro_id, rubro_padre, cantidad, precio, costo}]
-- Controla: que todos tengan costo, que sean de los rubros del cupón y los topes del período.
-- Devuelve {lineas: [descuento de cada línea], pagado, unidades}.
create or replace function public.cupon_al_costo(p_cupon_id uuid, p_persona text, p_lineas jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  p_cupon public.cupones;
  v_falta text;
  v_fuera text;
  v_desc jsonb := '[]';
  v_pagado int := 0;
  v_unid int := 0;
  v_usado record;
  l jsonb;
  v_pago int;
begin
  select * into p_cupon from public.cupones where id = p_cupon_id;
  select string_agg(distinct e ->> 'nombre', ', ') into v_falta
    from jsonb_array_elements(p_lineas) e where e ->> 'costo' is null;
  if v_falta is not null then
    raise exception 'Para comprar al costo falta cargar el costo de: %.', v_falta;
  end if;
  if coalesce(cardinality(p_cupon.rubros), 0) > 0 then
    select string_agg(distinct e ->> 'nombre', ', ') into v_fuera
      from jsonb_array_elements(p_lineas) e
     where not (coalesce((e ->> 'rubro_id')::uuid = any (p_cupon.rubros), false)
                or coalesce((e ->> 'rubro_padre')::uuid = any (p_cupon.rubros), false));
    if v_fuera is not null then
      raise exception 'El cupón % es sólo para %. No entra: %.', p_cupon.nombre,
        (select string_agg(rubro_ruta(x), ', ') from unnest(p_cupon.rubros) x), v_fuera;
    end if;
  end if;

  for l in select * from jsonb_array_elements(p_lineas) loop
    v_pago := least((l ->> 'costo')::int, (l ->> 'precio')::int);
    v_desc := v_desc || to_jsonb((l ->> 'cantidad')::int * ((l ->> 'precio')::int - v_pago));
    v_pagado := v_pagado + (l ->> 'cantidad')::int * v_pago;
    v_unid := v_unid + (l ->> 'cantidad')::int;
  end loop;

  if p_cupon.tope_unidades is not null or p_cupon.tope_monto is not null then
    select * into v_usado from cupon_consumido(p_cupon.id, p_persona, p_cupon.periodo);
    if p_cupon.tope_unidades is not null and v_usado.unidades + v_unid > p_cupon.tope_unidades then
      raise exception '%', format('Te pasás del tope de %s unidades %s: ya llevás %s y esta compra suma %s.',
        p_cupon.tope_unidades,
        case p_cupon.periodo when 'dia' then 'por día' when 'semana' then 'por semana' when 'mes' then 'por mes' else 'en total' end,
        v_usado.unidades, v_unid);
    end if;
    if p_cupon.tope_monto is not null and v_usado.monto + v_pagado > p_cupon.tope_monto then
      raise exception '%', format('Te pasás del tope de $%s %s: ya llevás $%s y esta compra suma $%s.',
        p_cupon.tope_monto,
        case p_cupon.periodo when 'dia' then 'por día' when 'semana' then 'por semana' when 'mes' then 'por mes' else 'en total' end,
        v_usado.monto, v_pagado);
    end if;
  end if;
  return jsonb_build_object('lineas', v_desc, 'pagado', v_pagado, 'unidades', v_unid);
end $$;

-- 5) Vender, ver el cupón, anular ------------------------------------------------------------------
-- Registra una venta. p_items = [{producto_id, cantidad, precio_unit?}]  (precio_unit vacío = precio del producto)
-- p_cupon: código de descuento opcional · p_celular: de quien lo usa (clientes con límite por persona).
-- Con un cupón al costo (sólo socios): cada producto se cobra a su costo y la venta queda como consumo de socio.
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
  v_cod text := nullif(upper(regexp_replace(coalesce(p_cupon, ''), '\s', '', 'g')), '');
  v_al_costo boolean := false;
  v_costo int;
  n int := 0;
begin
  if p_metodo not in ('efectivo', 'transferencia', 'cuenta_socio') then raise exception 'Elegí efectivo o transferencia.'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Agregá al menos un producto.'; end if;
  if v_cod is not null then
    select cu.tipo = 'al_costo' into v_al_costo
      from public.cupon_codigos cc join public.cupones cu on cu.id = cc.cupon_id where cc.codigo = v_cod;
    v_al_costo := coalesce(v_al_costo, false);
    if v_al_costo then perform exigir_socio(); end if;
  end if;
  -- Consumo de socio: por transferencia o a su cuenta, nunca en efectivo. "A su cuenta" es sólo para eso.
  if v_al_costo and p_metodo = 'efectivo' then
    raise exception 'Los consumos de socio no se pagan en efectivo: elegí transferencia o cargarlo a tu cuenta.';
  end if;
  if not v_al_costo and p_metodo = 'cuenta_socio' then
    raise exception 'Cargar a la cuenta del socio es sólo para consumos de socio al costo.';
  end if;

  -- 1) Controla cada producto (precio, stock) y arma las líneas.
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_prod from public.productos where id = (v_item ->> 'producto_id')::uuid for update;
    if not found then raise exception 'Un producto ya no existe. Actualizá la página.'; end if;
    v_cant := (v_item ->> 'cantidad')::int;
    if coalesce(v_cant, 0) <= 0 then raise exception 'Cantidad inválida para %.', v_prod.nombre; end if;
    -- Al costo, el precio de venta es siempre el de lista (el descuento es la diferencia con el costo).
    v_precio := case when v_al_costo then v_prod.precio else coalesce(nullif(v_item ->> 'precio_unit', '')::int, v_prod.precio) end;
    if v_precio < 0 then raise exception 'Precio inválido para %.', v_prod.nombre; end if;
    if v_precio <> v_prod.precio and not es_socio() then
      raise exception 'Sólo un socio puede cambiar el precio de %.', v_prod.nombre;
    end if;
    if v_prod.controla_stock and v_prod.stock < v_cant then
      raise exception 'No alcanza el stock de % (quedan %).', v_prod.nombre, v_prod.stock;
    end if;
    v_lineas := v_lineas || jsonb_build_object('producto_id', v_prod.id, 'nombre', v_prod.nombre, 'rubro_id', v_prod.rubro_id,
                                               'rubro_padre', (select padre_id from public.rubros where id = v_prod.rubro_id),
                                               'cantidad', v_cant, 'precio', v_precio, 'costo', v_prod.costo);
  end loop;

  -- 2) Cupón: cuánto se descuenta en cada línea.
  if v_cod is not null then
    select * into v_cupon from cupon_controlar(v_cod, 'ventas', normalizar_celular(p_celular));
    if v_al_costo then
      v_descs := cupon_al_costo(v_cupon.id, cupon_persona(v_cupon.para, null), v_lineas) -> 'lineas';
    else
      v_descs := cupon_descuento_lineas(v_cupon.tipo, v_cupon.valor, v_cupon.tope, v_cupon.rubro_id, v_cupon.producto_id, v_lineas);
    end if;
  end if;

  insert into public.ventas (vendido_por, metodo, total, nota, cupon, consumo_socio)
  values (v_email, p_metodo, 0, coalesce(trim(p_nota), ''), v_cod, v_al_costo)
  returning id into v_venta;

  -- 3) Guarda las líneas y descuenta el stock.
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_prod from public.productos where id = (v_item ->> 'producto_id')::uuid;
    v_cant := (v_item ->> 'cantidad')::int;
    v_precio := (v_lineas -> n ->> 'precio')::int;
    v_desc := coalesce((v_descs ->> n)::int, 0);
    n := n + 1;
    -- Al costo, el costo de la línea es lo que pagó el socio: margen 0.
    v_costo := case when v_al_costo then v_precio - v_desc / v_cant else v_prod.costo end;

    insert into public.venta_items (venta_id, producto_id, nombre, cantidad, precio_unit, subtotal, costo_unit, descuento)
    values (v_venta, v_prod.id, v_prod.nombre, v_cant, v_precio, v_cant * v_precio - v_desc, v_costo, v_desc);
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
    return json_build_object('nombre', c.nombre, 'para', c.para, 'tipo', c.tipo, 'limite_persona', c.limite_persona,
                             'descuento', cupon_descuento_turno(c.tipo, c.valor, c.tope, coalesce(p_precio, 0)));
  end if;
  c := cupon_controlar(p_codigo, 'ventas', p_celular, true);
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_prod from public.productos where id = (v_item ->> 'producto_id')::uuid;
    if not found then raise exception 'Un producto ya no existe. Actualizá la página.'; end if;
    v_lineas := v_lineas || jsonb_build_object('producto_id', v_prod.id, 'nombre', v_prod.nombre, 'rubro_id', v_prod.rubro_id,
                  'rubro_padre', (select padre_id from public.rubros where id = v_prod.rubro_id),
                  'cantidad', (v_item ->> 'cantidad')::int, 'costo', v_prod.costo,
                  'precio', case when c.tipo = 'al_costo' then v_prod.precio
                                 else coalesce(nullif(v_item ->> 'precio_unit', '')::int, v_prod.precio) end);
  end loop;
  if c.tipo = 'al_costo' then
    v_descs := cupon_al_costo(c.id, cupon_persona(c.para, null), v_lineas) -> 'lineas';
  else
    v_descs := cupon_descuento_lineas(c.tipo, c.valor, c.tope, c.rubro_id, c.producto_id, v_lineas);
  end if;
  return json_build_object('nombre', c.nombre, 'para', c.para, 'tipo', c.tipo, 'limite_persona', c.limite_persona,
                           'descuento', (select sum(x::int) from jsonb_array_elements_text(v_descs) x), 'lineas', v_descs);
end $$;

-- Anula una venta y devuelve el stock. Queda registrada (no se borra), y el uso del cupón queda anulado.
create or replace function public.admin_anular_venta(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio(); m record;
begin
  update public.ventas set anulada_at = now(), anulada_por = v_email where id = p_id and anulada_at is null;
  if not found then raise exception 'Esa venta ya estaba anulada.'; end if;
  for m in select producto_id, cantidad from public.movimientos_stock where venta_id = p_id and motivo = 'venta' loop
    update public.productos set stock = stock - m.cantidad where id = m.producto_id;
    insert into public.movimientos_stock (producto_id, cantidad, motivo, venta_id, quien, nota)
    values (m.producto_id, -m.cantidad, 'anulacion', p_id, v_email, 'Venta anulada');
  end loop;
  update public.cupon_usos set anulado_at = now(), anulado_por = v_email where venta_id = p_id and anulado_at is null;
end $$;

-- Ventas de un día (hora argentina), con sus productos.
create or replace function public.admin_ventas_dia(p_fecha date) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  return coalesce((
    select json_agg(json_build_object(
             'id', v.id, 'creado_at', v.creado_at, 'vendido_por', v.vendido_por, 'metodo', v.metodo,
             'total', v.total, 'nota', v.nota, 'anulada_at', v.anulada_at, 'anulada_por', v.anulada_por,
             'descuento', v.descuento, 'cupon', v.cupon, 'consumo_socio', v.consumo_socio,
             'por_confirmar', v.verificacion = 'pendiente' and es_socio(),
             'items', (select json_agg(json_build_object('nombre', i.nombre, 'cantidad', i.cantidad,
                                                         'precio_unit', i.precio_unit, 'subtotal', i.subtotal))
                         from public.venta_items i where i.venta_id = v.id))
           order by v.creado_at desc)
      from public.ventas v
     where (v.creado_at at time zone 'America/Argentina/Buenos_Aires')::date = p_fecha), '[]');
end $$;

-- 6) Cupones al costo para el socio que usa el panel, con lo que ya consumió en el período -----------
create or replace function public.mis_cupones_socio() returns json
language plpgsql stable security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  return coalesce((
    select json_agg(json_build_object(
             'id', c.id, 'nombre', c.nombre, 'codigo', (select min(codigo) from public.cupon_codigos where cupon_id = c.id),
             'rubros', coalesce(to_json(c.rubros), '[]'),
             'rubros_nombres', (select string_agg(rubro_ruta(x), ', ') from unnest(c.rubros) x),
             'periodo', c.periodo, 'tope_unidades', c.tope_unidades, 'tope_monto', c.tope_monto,
             'limite_persona', c.limite_persona, 'vence', c.vence,
             'usos', (select count(*) from public.cupon_usos x where x.cupon_id = c.id and x.persona = v_email
                         and x.creado_at >= cupon_inicio_periodo(c.periodo)
                         and cupon_uso_vale(x.anulado_at, x.reserva_id, x.venta_id)),
             'unidades', u.unidades, 'monto', u.monto)
           order by c.nombre)
      from public.cupones c
      cross join lateral cupon_consumido(c.id, v_email, c.periodo) u
     where c.tipo = 'al_costo' and c.para = 'socios' and c.activo and not c.codigos_unicos
       and (c.desde is null or c.desde <= hoy_ar()) and (c.vence is null or c.vence >= hoy_ar())), '[]');
end $$;

-- 7) Consumos de socios (sólo socios): por mes y, opcional, de un socio --------------------------------
-- Cada consumo con sus productos: cantidad, precio de venta, costo pagado y descuento. Totales por socio
-- (sin los anulados). Sale de cupon_usos (quién y con qué cupón) y venta_items (el detalle por ítem).
create or replace function public.admin_consumos_socios(p_anio int, p_mes int, p_socio text default null) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_desde timestamptz := instante_ar(make_date(p_anio, p_mes, 1), '00:00');
  v_hasta timestamptz := instante_ar((make_date(p_anio, p_mes, 1) + interval '1 month')::date, '00:00');
  v_socio text := nullif(lower(trim(coalesce(p_socio, ''))), '');
begin
  perform exigir_socio();
  return (
    with c as (
      select u.id uso_id, u.creado_at, u.persona socio, coalesce(nullif(a.nombre, ''), split_part(u.persona, '@', 1)) nombre,
             u.codigo, cu.nombre cupon, v.id venta_id, v.metodo, v.total pagado, v.descuento,
             v.total + v.descuento precio_venta,
             not cupon_uso_vale(u.anulado_at, u.reserva_id, u.venta_id) anulado,
             coalesce(v.anulada_por, u.anulado_por) anulado_por
        from public.cupon_usos u
        join public.cupones cu on cu.id = u.cupon_id and cu.tipo = 'al_costo'
        join public.ventas v on v.id = u.venta_id
        left join public.admins a on a.email = u.persona
       where u.creado_at >= v_desde and u.creado_at < v_hasta and (v_socio is null or u.persona = v_socio))
    select json_build_object(
      'socios', coalesce((select json_agg(json_build_object('email', email, 'nombre', coalesce(nullif(nombre, ''), split_part(email, '@', 1)))
                                           order by nombre, email)
                            from public.admins where rol = 'socio'), '[]'),
      'consumos', coalesce((select json_agg(json_build_object(
                     'id', c.uso_id, 'venta_id', c.venta_id, 'creado_at', c.creado_at, 'socio', c.socio, 'nombre', c.nombre,
                     'codigo', c.codigo, 'cupon', c.cupon, 'metodo', c.metodo, 'precio_venta', c.precio_venta,
                     'pagado', c.pagado, 'descuento', c.descuento, 'anulado', c.anulado, 'anulado_por', c.anulado_por,
                     'items', (select json_agg(json_build_object('nombre', i.nombre, 'cantidad', i.cantidad,
                                 'precio_unit', i.precio_unit, 'pagado', i.subtotal, 'descuento', i.descuento) order by i.nombre)
                                 from public.venta_items i where i.venta_id = c.venta_id))
                     order by c.creado_at desc) from c), '[]'),
      'totales', coalesce((select json_agg(json_build_object('socio', socio, 'nombre', nombre, 'consumos', n, 'unidades', unid,
                                                             'precio_venta', pv, 'pagado', pg, 'descuento', d,
                                                             'transferencia', tr, 'a_cuenta', ac) order by pg desc)
                             from (select c.socio, min(c.nombre) nombre, count(*) n,
                                          sum((select sum(i.cantidad) from public.venta_items i where i.venta_id = c.venta_id)) unid,
                                          sum(c.precio_venta) pv, sum(c.pagado) pg, sum(c.descuento) d,
                                          coalesce(sum(c.pagado) filter (where c.metodo = 'transferencia'), 0) tr,
                                          coalesce(sum(c.pagado) filter (where c.metodo = 'cuenta_socio'), 0) ac
                                     from c where not c.anulado group by c.socio) t), '[]')));
end $$;

-- 8) Alta o edición de un cupón (sólo socios) ---------------------------------------------------------
-- p = {id?, nombre, para, tipo, valor, tope?, aplica_a, rubro_id?, producto_id?, usos_max?, limite_persona?, periodo,
--      desde?, vence?, activo, codigos_unicos, codigo (si es un código para todos) | cantidad + prefijo (si son únicos),
--      rubros? (al costo: [ids]), tope_unidades?, tope_monto? (al costo, por período)}
-- Los códigos no se cambian al editar: se agregan más con admin_cupon_agregar_codigos.
create or replace function public.admin_guardar_cupon(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_tipo text := p ->> 'tipo';
  v_para text := coalesce(nullif(p ->> 'para', ''), 'clientes');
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
  v_rubros uuid[];
  v_tope_u int := nullif(p ->> 'tope_unidades', '')::int;
  v_tope_m int := nullif(p ->> 'tope_monto', '')::int;
begin
  if coalesce(trim(p ->> 'nombre'), '') = '' then raise exception 'Poné un nombre (ej. "Verano 20 %%").'; end if;
  if v_tipo is null or v_tipo not in ('porcentaje', 'monto', 'turno', 'articulo', 'al_costo') then raise exception 'Elegí el tipo de descuento.'; end if;
  if v_para not in ('clientes', 'equipo', 'socios') then raise exception 'Elegí para quién es el cupón.'; end if;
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
  -- Al costo: sólo para socios, en el buffet, con los rubros elegidos (o todos).
  if v_tipo = 'al_costo' then
    v_para := 'socios'; v_aplica := 'ventas'; v_valor := 0; v_cat := null; v_prod := null; v_unicos := false;
    select array_agg(distinct x::uuid) into v_rubros from jsonb_array_elements_text(coalesce(p -> 'rubros', '[]')) x where x <> '';
    if exists (select 1 from unnest(v_rubros) x where not exists (select 1 from public.rubros r where r.id = x)) then
      raise exception 'Uno de los rubros ya no existe. Actualizá la página.';
    end if;
    if coalesce(v_tope_u, 1) <= 0 or coalesce(v_tope_m, 1) <= 0 then
      raise exception 'Los topes tienen que ser mayores a 0 (o quedar vacíos = sin tope).';
    end if;
  else
    v_tope_u := null; v_tope_m := null;
  end if;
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
                                limite_persona, periodo, desde, vence, codigos_unicos, prefijo, activo, creado_por,
                                rubros, tope_unidades, tope_monto)
    values (trim(p ->> 'nombre'), v_para, v_tipo, v_valor,
            nullif(p ->> 'tope', '')::int, v_aplica, v_cat, v_prod,
            case when v_unicos then null else nullif(p ->> 'usos_max', '')::int end,
            nullif(p ->> 'limite_persona', '')::int, coalesce(nullif(p ->> 'periodo', ''), 'total'),
            v_desde, v_vence, v_unicos, v_prefijo, coalesce((p ->> 'activo')::boolean, true), v_email,
            v_rubros, v_tope_u, v_tope_m)
    returning id into v_id;
    if v_unicos then perform cupon_generar_codigos(v_id, v_prefijo, v_cant);
    else insert into public.cupon_codigos (codigo, cupon_id) values (v_cod, v_id);
    end if;
  else
    if v_tipo = 'al_costo' and exists (select 1 from public.cupones where id = v_id and codigos_unicos) then
      raise exception 'Un cupón con códigos únicos no puede pasar a ser al costo: creá uno nuevo.';
    end if;
    update public.cupones set
      nombre = trim(p ->> 'nombre'), para = v_para, tipo = v_tipo, valor = v_valor,
      tope = nullif(p ->> 'tope', '')::int, aplica_a = v_aplica, rubro_id = v_cat, producto_id = v_prod,
      usos_max = case when codigos_unicos then null else nullif(p ->> 'usos_max', '')::int end,
      limite_persona = nullif(p ->> 'limite_persona', '')::int, periodo = coalesce(nullif(p ->> 'periodo', ''), periodo),
      desde = v_desde, vence = v_vence, activo = coalesce((p ->> 'activo')::boolean, activo),
      rubros = v_rubros, tope_unidades = v_tope_u, tope_monto = v_tope_m
    where id = v_id;
    if not found then raise exception 'No encontramos ese cupón.'; end if;
  end if;
  return v_id;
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
             'rubros', coalesce(to_jsonb(c.rubros), '[]'),
             'rubros_nombres', (select string_agg(rubro_ruta(x), ', ') from unnest(c.rubros) x),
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

-- 9) Permisos ----------------------------------------------------------------------------------------
grant execute on function public.mis_cupones_socio(), public.admin_consumos_socios(int, int, text) to authenticated;
revoke execute on function public.mis_cupones_socio(), public.admin_consumos_socios(int, int, text) from public, anon;
revoke execute on function public.cupon_al_costo(uuid, text, jsonb), public.cupon_consumido(uuid, text, text)
  from public, anon, authenticated;
