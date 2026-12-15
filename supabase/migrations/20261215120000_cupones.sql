-- Cupones de descuento para clientes y para el equipo (porcentaje, monto fijo, turno gratis o artículo gratis),
-- con códigos para todos o únicos, límites de uso (en total, por persona por día/semana/mes) y vencimiento.
-- Se aplican al reservar por la web, desde la agenda del panel y en Ventas. Idempotente.

-- Columnas nuevas: cuánto se descontó y con qué cupón.
alter table public.reservas add column if not exists descuento int not null default 0 check (descuento >= 0);
alter table public.reservas add column if not exists cupon text;
alter table public.ventas add column if not exists descuento int not null default 0 check (descuento >= 0);
alter table public.ventas add column if not exists cupon text;
alter table public.venta_items add column if not exists descuento int not null default 0 check (descuento >= 0);


-- ---------------------------------------------------------------------
-- 20. CUPONES DE DESCUENTO (para clientes y para el equipo)
--     Tipos: porcentaje · monto fijo · turno gratis · artículo gratis (ej. una bebida, un tubo de pelotas).
--     Cada cupón tiene uno o varios códigos: un código para todos (ej. VERANO20) o códigos únicos que
--     se usan una sola vez (ej. VILLARS-K7M2QX). Límites configurables: usos en total, veces por persona
--     por día / semana / mes / en total, y fechas de validez.
--     "Persona" = el celular del cliente, o el email del empleado en los cupones del equipo.
--     Un uso deja de contar si la reserva se cancela o vence, o si la venta se anula.
-- ---------------------------------------------------------------------
create table if not exists public.cupones (
  id             uuid primary key default gen_random_uuid(),
  nombre         text not null,                                  -- ej. "Verano 20 %", "Descuento empleados"
  para           text not null default 'clientes' check (para in ('clientes', 'equipo')),
  tipo           text not null check (tipo in ('porcentaje', 'monto', 'turno', 'articulo')),
  valor          int  not null default 0 check (valor >= 0),     -- % (1 a 100) · $ · unidades gratis (artículo)
  tope           int  check (tope > 0),                          -- porcentaje: descuento máximo en $ (vacío = sin tope)
  aplica_a       text not null default 'ambos' check (aplica_a in ('turnos', 'ventas', 'ambos')),
  categoria      text,                                           -- ventas: sólo esta categoría de productos (vacío = todas)
  producto_id    uuid references public.productos(id) on delete set null, -- artículo: este producto
  usos_max       int  check (usos_max > 0),                      -- usos en total entre todos (vacío = sin límite)
  limite_persona int  check (limite_persona > 0),                -- veces por persona en el período (vacío = sin límite)
  periodo        text not null default 'total' check (periodo in ('dia', 'semana', 'mes', 'total')),
  desde          date,                                           -- primer día válido (vacío = desde ya)
  vence          date,                                           -- último día válido (vacío = no vence)
  codigos_unicos boolean not null default false,                 -- true = cada código sirve una sola vez
  prefijo        text not null default '',                       -- de los códigos únicos generados
  activo         boolean not null default true,
  creado_por     text not null default '',
  creado_at      timestamptz not null default now(),
  constraint cupones_valor_valido check (
    (tipo = 'porcentaje' and valor between 1 and 100) or (tipo = 'monto' and valor > 0)
    or (tipo = 'articulo' and valor > 0) or tipo = 'turno')
);

create table if not exists public.cupon_codigos (
  codigo    text primary key check (codigo ~ '^[A-Z0-9-]{3,30}$'),
  cupon_id  uuid not null references public.cupones(id) on delete cascade,
  creado_at timestamptz not null default now()
);
create index if not exists cupon_codigos_cupon_idx on public.cupon_codigos (cupon_id);

create table if not exists public.cupon_usos (
  id           uuid primary key default gen_random_uuid(),
  cupon_id     uuid not null references public.cupones(id) on delete cascade,
  codigo       text not null,
  persona      text not null default '',     -- celular del cliente o email del empleado
  reserva_id   uuid references public.reservas(id) on delete set null,
  venta_id     uuid references public.ventas(id) on delete set null,
  descuento    int  not null default 0 check (descuento >= 0),
  aplicado_por text not null default '',     -- email de quien lo cargó, o "cliente (web)"
  creado_at    timestamptz not null default now(),
  anulado_at   timestamptz,
  anulado_por  text
);
create index if not exists cupon_usos_cupon_idx on public.cupon_usos (cupon_id, persona, creado_at);
create index if not exists cupon_usos_codigo_idx on public.cupon_usos (codigo);
create index if not exists cupon_usos_reserva_idx on public.cupon_usos (reserva_id);

-- Seguridad: sólo socios leen las tablas; todo lo demás pasa por las funciones de abajo.
revoke all on public.cupones, public.cupon_codigos, public.cupon_usos from anon;
do $$
declare t text;
begin
  foreach t in array array['cupones','cupon_codigos','cupon_usos'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists socios_todo on public.%I', t);
    execute format('create policy socios_todo on public.%I for all to authenticated using (public.es_socio()) with check (public.es_socio())', t);
  end loop;
end $$;
drop trigger if exists registrar_cambio on public.cupones;
create trigger registrar_cambio after insert or update or delete on public.cupones
  for each row execute function public.registrar_cambio();

-- Reservas por la web con cupón.
-- p_cupon: código de descuento opcional. Si el turno queda gratis, se confirma directamente.
drop function if exists public.crear_reserva(timestamptz, text, text);
create or replace function public.crear_reserva(p_inicio timestamptz, p_nombre text, p_celular text, p_cupon text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  cfg     public.configuracion;
  v_fecha date := (p_inicio at time zone 'America/Argentina/Buenos_Aires')::date;
  v_turno record;
  v_nombre text := trim(regexp_replace(coalesce(p_nombre, ''), '\s+', ' ', 'g'));
  v_cel   text := normalizar_celular(p_celular);
  v_codigo uuid;
  v_id    uuid;
  v_cupon record;
  v_cod   text := nullif(upper(trim(coalesce(p_cupon, ''))), '');
  v_desc  int := 0;
  v_precio int;
  v_gratis boolean;
begin
  select * into cfg from public.configuracion where id = 1;
  perform vencer_pendientes();

  if length(v_nombre) < 2 or length(v_nombre) > 60 then
    raise exception 'Poné tu nombre (y apellido si querés).';
  end if;
  if length(v_cel) <> 10 then
    raise exception 'Revisá el celular: tiene que tener característica y número, ej. 11 7658-5684.';
  end if;
  if v_fecha < hoy_ar() or v_fecha > hoy_ar() + cfg.dias_anticipacion then
    raise exception 'Ese día todavía no se puede reservar.';
  end if;

  select * into v_turno from turnos_del_dia(v_fecha) t where t.inicio = p_inicio;
  if not found then
    raise exception 'Ese horario no existe. Actualizá la página y elegí de nuevo.';
  end if;
  if v_turno.estado <> 'libre' then
    raise exception 'Uy, ese turno ya no está libre. Elegí otro.';
  end if;

  if v_cod is not null then
    select * into v_cupon from cupon_controlar(v_cod, 'turnos', v_cel);
    v_desc := cupon_descuento_turno(v_cupon.tipo, v_cupon.valor, v_cupon.tope, v_turno.precio);
  end if;
  v_precio := v_turno.precio - v_desc;
  v_gratis := v_cod is not null and v_precio = 0;   -- turno gratis por cupón: no hay seña que esperar

  insert into public.reservas (tipo, estado, inicio, fin, nombre, celular, precio, sena, vence_at, user_id,
                               descuento, cupon, confirmada_at, confirmada_por)
  values ('cliente', case when v_gratis then 'confirmada' else 'pendiente' end,
          v_turno.inicio, v_turno.fin, v_nombre, v_cel,
          v_precio, least(cfg.sena, v_precio),
          case when not v_gratis then now() + make_interval(mins => cfg.minutos_vencimiento) end, auth.uid(),
          v_desc, v_cod,
          case when v_gratis then now() end, case when v_gratis then 'cupón ' || v_cod end)
  returning id, codigo into v_id, v_codigo;

  if v_cod is not null then
    perform cupon_registrar_uso(v_cupon.id, v_cod, cupon_persona(v_cupon.para, v_cel), v_desc, v_id, null);
  end if;
  return v_codigo;

exception
  when exclusion_violation then
    raise exception 'Uy, alguien reservó ese turno recién. Elegí otro.';
  when unique_violation then
    raise exception 'Ya tenés una reserva pendiente de pago con ese celular. Pagala o cancelala antes de hacer otra.';
end $$;

grant execute on function public.crear_reserva(timestamptz, text, text, text) to anon, authenticated;


-- Datos de una reserva a partir de su código (el link que tiene el cliente).
create or replace function public.ver_reserva(p_codigo uuid) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'codigo', r.codigo,
    'tipo', r.tipo,
    'estado', case when r.estado = 'pendiente' and r.vence_at <= now() then 'vencida' else r.estado end,
    'inicio', r.inicio,
    'fin', r.fin,
    'nombre', r.nombre,
    'precio', r.precio,
    'sena', r.sena,
    'cobrado', r.cobrado,
    'descuento', r.descuento,
    'cupon', r.cupon,
    'vence_at', r.vence_at,
    'puede_cancelar',
      r.inicio > now() and (
        (r.estado = 'pendiente' and r.vence_at > now())
        or (r.estado = 'confirmada' and r.inicio - now() >= make_interval(hours => c.horas_cancelacion))),
    'horas_cancelacion', c.horas_cancelacion,
    'texto_cancelacion', c.texto_cancelacion,
    'alias', c.alias,
    'titular', c.titular,
    'whatsapp', c.whatsapp)
  from public.reservas r, public.configuracion c
  where r.codigo = p_codigo and c.id = 1 and r.tipo = 'cliente'
$$;


-- Reserva activa (o bloqueo) que ocupa un horario, con todos sus datos.
create or replace function public.reserva_en(p_inicio timestamptz, p_fin timestamptz) returns json
language sql stable security definer set search_path = public as $$
  select row_to_json(x) from (
    select r.id, r.codigo, r.tipo, r.estado, r.inicio, r.fin, r.nombre, r.celular, r.precio, r.sena,
           r.cobrado, r.vence_at, r.nota, r.turno_fijo_id, r.creada_at, r.confirmada_por, r.descuento, r.cupon,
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


-- Reserva cargada a mano por un socio (alguien que llamó o escribió). Queda confirmada.
-- p_precio: vacío = precio normal del turno; 0 = gratis. p_cupon: código de descuento opcional.
drop function if exists public.admin_reservar(timestamptz, text, text, int, int, text, text);
create or replace function public.admin_reservar(p_inicio timestamptz, p_nombre text, p_celular text,
                                                 p_precio int default null, p_cobrado int default 0,
                                                 p_metodo text default 'efectivo', p_nota text default '',
                                                 p_cupon text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  v_turno record;
  v_id uuid;
  v_cupon record;
  v_cod text := nullif(upper(trim(coalesce(p_cupon, ''))), '');
  v_desc int := 0;
  v_precio int;
begin
  select * into v_turno from turnos_del_dia((p_inicio at time zone 'America/Argentina/Buenos_Aires')::date) t
   where t.inicio = p_inicio;
  if not found then raise exception 'Ese horario no existe.'; end if;
  if coalesce(trim(p_nombre), '') = '' then raise exception 'Poné un nombre.'; end if;
  if length(normalizar_celular(p_celular)) <> 10 then
    raise exception 'El celular es obligatorio (característica y número, ej. 11 7658-5684).';
  end if;
  if p_precio is not null and p_precio < 0 then raise exception 'El precio no puede ser negativo.'; end if;
  if p_precio is not null and p_precio <> v_turno.precio and not es_socio() then
    raise exception 'Sólo un socio puede cargar reservas gratis o con otro precio.';
  end if;
  v_precio := coalesce(p_precio, v_turno.precio);
  if v_cod is not null then
    select * into v_cupon from cupon_controlar(v_cod, 'turnos', normalizar_celular(p_celular));
    v_desc := cupon_descuento_turno(v_cupon.tipo, v_cupon.valor, v_cupon.tope, v_precio);
    v_precio := v_precio - v_desc;
  end if;
  if v_cod is not null and coalesce(p_cobrado, 0) > v_precio then
    raise exception 'Lo cobrado (%) es más que el precio del turno (%).', p_cobrado, v_precio;
  end if;
  insert into public.reservas (tipo, estado, inicio, fin, nombre, celular, precio, sena, nota,
                               confirmada_at, confirmada_por, descuento, cupon)
  values ('cliente', 'confirmada', v_turno.inicio, v_turno.fin, trim(p_nombre), normalizar_celular(p_celular),
          v_precio, 0, coalesce(trim(p_nota), ''), now(), v_email, v_desc, v_cod)
  returning id into v_id;
  if v_cod is not null then
    perform cupon_registrar_uso(v_cupon.id, v_cod, cupon_persona(v_cupon.para, p_celular), v_desc, v_id, null);
  end if;
  if coalesce(p_cobrado, 0) > 0 then
    perform admin_registrar_pago(v_id, p_cobrado, p_metodo);
  end if;
exception when exclusion_violation then
  raise exception 'Ese turno ya está ocupado.';
end $$;

grant execute on function public.admin_reservar(timestamptz, text, text, int, int, text, text, text) to authenticated;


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
    v_lineas := v_lineas || jsonb_build_object('producto_id', v_prod.id, 'categoria', v_prod.categoria,
                                               'cantidad', v_cant, 'precio', v_precio);
  end loop;

  -- 2) Cupón: cuánto se descuenta en cada línea.
  if v_cod is not null then
    select * into v_cupon from cupon_controlar(v_cod, 'ventas', normalizar_celular(p_celular));
    v_descs := cupon_descuento_lineas(v_cupon.tipo, v_cupon.valor, v_cupon.tope, v_cupon.categoria, v_cupon.producto_id, v_lineas);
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

grant execute on function public.admin_vender(jsonb, text, text, text, text) to authenticated;
revoke execute on function public.admin_vender(jsonb, text, text, text, text) from public, anon;


-- Ventas de un día (hora argentina), con sus productos.
create or replace function public.admin_ventas_dia(p_fecha date) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  return coalesce((
    select json_agg(json_build_object(
             'id', v.id, 'creado_at', v.creado_at, 'vendido_por', v.vendido_por, 'metodo', v.metodo,
             'total', v.total, 'nota', v.nota, 'anulada_at', v.anulada_at, 'anulada_por', v.anulada_por,
             'descuento', v.descuento, 'cupon', v.cupon,
             'items', (select json_agg(json_build_object('nombre', i.nombre, 'cantidad', i.cantidad,
                                                         'precio_unit', i.precio_unit, 'subtotal', i.subtotal))
                         from public.venta_items i where i.venta_id = v.id))
           order by v.creado_at desc)
      from public.ventas v
     where (v.creado_at at time zone 'America/Argentina/Buenos_Aires')::date = p_fecha), '[]');
end $$;

-- Movimientos de stock de un producto (los últimos 50).


-- Registro de cambios: suma los cupones.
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


-- Cambiar de horario con "precio del nuevo horario" mantiene el descuento del cupón.
create or replace function public.admin_reprogramar(p_id uuid, p_nuevo_inicio timestamptz, p_precio_nuevo boolean default false)
returns json
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  r public.reservas;
  v_turno record;
begin
  select * into r from public.reservas where id = p_id;
  if not found or r.tipo = 'bloqueo' then raise exception 'No encontramos esa reserva.'; end if;
  if r.estado not in ('pendiente', 'confirmada') then raise exception 'Sólo se pueden mover reservas activas.'; end if;
  if r.inicio = p_nuevo_inicio then raise exception 'Elegí un horario distinto al actual.'; end if;
  if p_nuevo_inicio <= now() then raise exception 'El nuevo horario ya pasó.'; end if;

  select * into v_turno from turnos_del_dia((p_nuevo_inicio at time zone 'America/Argentina/Buenos_Aires')::date) t
   where t.inicio = p_nuevo_inicio;
  if not found then raise exception 'Ese horario no existe en la grilla.'; end if;
  if v_turno.estado <> 'libre' then raise exception 'Ese turno no está libre.'; end if;

  update public.reservas
     set inicio = v_turno.inicio,
         fin = v_turno.fin,
         inicio_original = coalesce(inicio_original, r.inicio),
         precio = case when p_precio_nuevo then greatest(v_turno.precio - descuento, 0) else precio end,
         sena = case when p_precio_nuevo then least(sena, greatest(v_turno.precio - descuento, 0)) else sena end
   where id = p_id;

  return json_build_object('codigo', r.codigo, 'nombre', r.nombre, 'celular', r.celular,
                           'inicio_anterior', r.inicio, 'inicio', v_turno.inicio,
                           'precio', case when p_precio_nuevo then greatest(v_turno.precio - r.descuento, 0) else r.precio end);
exception when exclusion_violation then
  raise exception 'Ese turno ya está ocupado.';
end $$;


-- Cupones: funciones.
-- Quién "es" la persona que usa el cupón: el email del empleado (cupones del equipo) o el celular del cliente.
create or replace function public.cupon_persona(p_para text, p_celular text) returns text
language sql stable security definer set search_path = public as $$
  select case when p_para = 'equipo' then lower(coalesce(auth.jwt() ->> 'email', ''))
              else normalizar_celular(p_celular) end
$$;

-- Desde cuándo se cuentan los usos para el límite por persona (hora argentina).
create or replace function public.cupon_inicio_periodo(p_periodo text) returns timestamptz
language sql stable set search_path = public as $$
  select case p_periodo
    when 'dia'    then instante_ar(hoy_ar(), '00:00')
    when 'semana' then instante_ar(date_trunc('week', hoy_ar())::date, '00:00')   -- desde el lunes
    when 'mes'    then instante_ar(date_trunc('month', hoy_ar())::date, '00:00')
    else '-infinity'::timestamptz end
$$;

-- ¿Este uso cuenta? No si se anuló, si la reserva se canceló o venció, o si la venta se anuló.
create or replace function public.cupon_uso_vale(p_anulado timestamptz, p_reserva uuid, p_venta uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_anulado is null
     and not exists (select 1 from public.reservas r where r.id = p_reserva
                      and (r.estado in ('cancelada', 'vencida') or (r.estado = 'pendiente' and r.vence_at <= now())))
     and not exists (select 1 from public.ventas v where v.id = p_venta and v.anulada_at is not null)
$$;

-- Busca el cupón de un código y controla que se pueda usar ahora. Si no se puede, explica por qué.
-- p_ambito: 'turnos' | 'ventas'. p_vista = sólo para mostrar el descuento (sin celular todavía no controla el límite por persona).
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
  if c.desde is not null and hoy_ar() < c.desde then
    raise exception 'El cupón % se puede usar a partir del %.', v_cod, to_char(c.desde, 'DD/MM');
  end if;
  if c.vence is not null and hoy_ar() > c.vence then
    raise exception 'El cupón % venció el %.', v_cod, to_char(c.vence, 'DD/MM/YYYY');
  end if;
  if p_ambito = 'turnos' and (c.tipo = 'articulo' or c.aplica_a = 'ventas') then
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
                       else 'con ' || case when c.para = 'equipo' then 'tu usuario' else 'ese celular' end end,
        c.limite_persona || case c.periodo when 'dia' then ' por día' when 'semana' then ' por semana'
                                           when 'mes' then ' por mes' else ' por persona' end);
    end if;
  end if;
  return c;
end $$;

-- Descuento sobre el precio de un turno.
create or replace function public.cupon_descuento_turno(p_tipo text, p_valor int, p_tope int, p_precio int) returns int
language sql immutable as $$
  select greatest(0, least(p_precio, case p_tipo
    when 'turno'      then p_precio
    when 'monto'      then p_valor
    when 'porcentaje' then least(round(p_precio * p_valor / 100.0)::int, coalesce(p_tope, p_precio))
    else 0 end))
$$;

-- Líneas de una venta que coinciden con el producto o la categoría del cupón (i = posición, desde 1).
create or replace function public.cupon_lineas(p_lineas jsonb, p_categoria text, p_producto uuid)
returns table (i int, precio int, cantidad int)
language sql immutable as $$
  select e.i::int, (e.v ->> 'precio')::int, (e.v ->> 'cantidad')::int
    from jsonb_array_elements(p_lineas) with ordinality e(v, i)
   where (p_producto is null or (e.v ->> 'producto_id')::uuid = p_producto)
     and (p_categoria is null or e.v ->> 'categoria' = p_categoria)
$$;

-- Descuento de cada línea de una venta. p_lineas = [{producto_id, categoria, cantidad, precio}]
-- Devuelve un array con el descuento de cada línea, en el mismo orden.
--   artículo: las unidades gratis van a las más baratas que coincidan.
--   porcentaje / monto: sobre las líneas que coinciden, repartido en proporción a cada subtotal.
create or replace function public.cupon_descuento_lineas(p_tipo text, p_valor int, p_tope int, p_categoria text,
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
    for l in select * from cupon_lineas(p_lineas, p_categoria, p_producto) x where x.precio > 0 order by x.precio, x.i loop
      exit when v_resto = 0;
      v_unid := least(v_resto, l.cantidad);
      v_desc[l.i] := v_unid * l.precio;
      v_resto := v_resto - v_unid;
    end loop;
  elsif p_tipo in ('porcentaje', 'monto') then
    select coalesce(sum(x.cantidad * x.precio), 0) into v_base from cupon_lineas(p_lineas, p_categoria, p_producto) x;
    if v_base > 0 then
      v_total := case when p_tipo = 'porcentaje'
                      then least(round(v_base * p_valor / 100.0)::int, coalesce(p_tope, v_base))
                      else least(p_valor, v_base) end;
      v_resto := v_total;
      for l in select * from cupon_lineas(p_lineas, p_categoria, p_producto) x order by x.i loop
        v_desc[l.i] := floor(v_total::numeric * l.cantidad * l.precio / v_base);
        v_resto := v_resto - v_desc[l.i];
      end loop;
      -- Lo que quedó por redondeo, a las primeras líneas que tengan lugar.
      for l in select * from cupon_lineas(p_lineas, p_categoria, p_producto) x order by x.i loop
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
    elsif p_categoria is not null then
      raise exception 'Este cupón es sólo para productos de la categoría %: agregá alguno a la venta.', p_categoria;
    end if;
    raise exception 'El cupón no descuenta nada en esta venta.';
  end if;
  return to_jsonb(v_desc[1:v_n]);
end $$;

-- Anota un uso del cupón.
create or replace function public.cupon_registrar_uso(p_cupon uuid, p_codigo text, p_persona text, p_descuento int,
                                                      p_reserva uuid, p_venta uuid) returns void
language sql security definer set search_path = public as $$
  insert into public.cupon_usos (cupon_id, codigo, persona, descuento, reserva_id, venta_id, aplicado_por)
  values (p_cupon, upper(regexp_replace(p_codigo, '\s', '', 'g')), coalesce(p_persona, ''), p_descuento, p_reserva, p_venta,
          coalesce(nullif(lower(auth.jwt() ->> 'email'), ''), 'cliente (web)'))
$$;

-- Para la web: cuánto descuenta un cupón en un turno, antes de reservar.
create or replace function public.ver_cupon(p_codigo text, p_inicio timestamptz, p_celular text default '') returns json
language plpgsql security definer set search_path = public as $$
declare
  c public.cupones;
  v_turno record;
  v_desc int;
begin
  c := cupon_controlar(p_codigo, 'turnos', p_celular, true);
  select * into v_turno from turnos_del_dia((p_inicio at time zone 'America/Argentina/Buenos_Aires')::date) t
   where t.inicio = p_inicio;
  if not found then raise exception 'Ese horario no existe. Actualizá la página y elegí de nuevo.'; end if;
  v_desc := cupon_descuento_turno(c.tipo, c.valor, c.tope, v_turno.precio);
  return json_build_object('codigo', upper(regexp_replace(p_codigo, '\s', '', 'g')), 'nombre', c.nombre,
                           'descuento', v_desc, 'precio', v_turno.precio, 'precio_final', v_turno.precio - v_desc);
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
    v_lineas := v_lineas || jsonb_build_object('producto_id', v_prod.id, 'categoria', v_prod.categoria,
                  'cantidad', (v_item ->> 'cantidad')::int,
                  'precio', coalesce(nullif(v_item ->> 'precio_unit', '')::int, v_prod.precio));
  end loop;
  v_descs := cupon_descuento_lineas(c.tipo, c.valor, c.tope, c.categoria, c.producto_id, v_lineas);
  return json_build_object('nombre', c.nombre, 'para', c.para, 'limite_persona', c.limite_persona,
                           'descuento', (select sum(x::int) from jsonb_array_elements_text(v_descs) x), 'lineas', v_descs);
end $$;

-- Aplica un cupón a una reserva que ya existe (cliente o turno fijo). Baja el precio.
-- Devuelve el descuento, el precio nuevo y cuánto hay que devolver si ya había pagado de más.
create or replace function public.admin_aplicar_cupon(p_reserva uuid, p_codigo text) returns json
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  r public.reservas;
  c public.cupones;
  v_cod text := upper(regexp_replace(coalesce(p_codigo, ''), '\s', '', 'g'));
  v_desc int;
begin
  select * into r from public.reservas where id = p_reserva for update;
  if not found or r.tipo not in ('cliente', 'fijo') then raise exception 'Los cupones se aplican a reservas de clientes o turnos fijos.'; end if;
  if r.estado not in ('pendiente', 'confirmada') then raise exception 'Esa reserva ya no está activa.'; end if;
  if r.cupon is not null then raise exception 'Esta reserva ya tiene el cupón %. Quitalo antes de aplicar otro.', r.cupon; end if;
  c := cupon_controlar(v_cod, 'turnos', r.celular);
  v_desc := cupon_descuento_turno(c.tipo, c.valor, c.tope, r.precio);
  if v_desc = 0 then raise exception 'Este turno no tiene nada para descontar.'; end if;
  update public.reservas
     set precio = precio - v_desc, sena = least(sena, precio - v_desc), descuento = v_desc, cupon = v_cod
   where id = r.id;
  perform cupon_registrar_uso(c.id, v_cod, cupon_persona(c.para, r.celular), v_desc, r.id, null);
  return json_build_object('descuento', v_desc, 'precio', r.precio - v_desc,
                           'a_devolver', greatest(r.cobrado - (r.precio - v_desc), 0));
end $$;

-- Saca el cupón de una reserva (vuelve al precio anterior y el uso deja de contar).
create or replace function public.admin_quitar_cupon(p_reserva uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  r public.reservas;
begin
  select * into r from public.reservas where id = p_reserva for update;
  if not found or r.cupon is null then raise exception 'Esta reserva no tiene cupón.'; end if;
  update public.cupon_usos set anulado_at = now(), anulado_por = v_email
   where reserva_id = r.id and anulado_at is null;
  update public.reservas set precio = precio + descuento, descuento = 0, cupon = null where id = r.id;
end $$;

-- Cupones del equipo vigentes, con cuántos usos le quedan a quien está usando el panel.
create or replace function public.mis_cupones_equipo() returns json
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  return coalesce((
    select json_agg(json_build_object(
             'id', c.id, 'nombre', c.nombre, 'tipo', c.tipo, 'valor', c.valor, 'tope', c.tope,
             'aplica_a', c.aplica_a, 'categoria', c.categoria, 'periodo', c.periodo, 'limite_persona', c.limite_persona,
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

-- Genera p_cantidad códigos únicos nuevos para un cupón (ej. VILLARS-K7M2QX).
create or replace function public.cupon_generar_codigos(p_cupon uuid, p_prefijo text, p_cantidad int) returns int
language plpgsql security definer set search_path = public as $$
declare
  v_letras text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   -- sin 0/O ni 1/I para que no se confundan
  v_hechos int := 0;
  v_intentos int := 0;
  v_cod text;
begin
  while v_hechos < p_cantidad loop
    v_intentos := v_intentos + 1;
    if v_intentos > p_cantidad * 20 then raise exception 'No se pudieron generar tantos códigos. Probá con otro prefijo.'; end if;
    select (case when p_prefijo <> '' then p_prefijo || '-' else '' end)
           || string_agg(substr(v_letras, 1 + floor(random() * length(v_letras))::int, 1), '')
      into v_cod from generate_series(1, 6);
    insert into public.cupon_codigos (codigo, cupon_id) values (v_cod, p_cupon) on conflict do nothing;
    if found then v_hechos := v_hechos + 1; end if;
  end loop;
  return v_hechos;
end $$;

-- Alta o edición de un cupón (sólo socios).
-- p = {id?, nombre, para, tipo, valor, tope?, aplica_a, categoria?, producto_id?, usos_max?, limite_persona?, periodo,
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
  v_cat text := nullif(p ->> 'categoria', '');
  v_prod uuid := nullif(p ->> 'producto_id', '')::uuid;
begin
  if coalesce(trim(p ->> 'nombre'), '') = '' then raise exception 'Poné un nombre (ej. "Verano 20 %%").'; end if;
  if v_tipo is null or v_tipo not in ('porcentaje', 'monto', 'turno', 'articulo') then raise exception 'Elegí el tipo de descuento.'; end if;
  if v_tipo = 'porcentaje' and v_valor not between 1 and 100 then raise exception 'El porcentaje tiene que ser de 1 a 100.'; end if;
  if v_tipo = 'monto' and v_valor <= 0 then raise exception 'Poné el monto a descontar.'; end if;
  if v_tipo = 'articulo' then
    v_valor := greatest(v_valor, 1);
    if v_prod is null and v_cat is null then raise exception 'Elegí el producto o la categoría que se regala.'; end if;
  end if;
  if v_tipo = 'turno' then v_aplica := 'turnos'; v_valor := 0; v_cat := null; v_prod := null; end if;
  if v_tipo = 'articulo' then v_aplica := 'ventas'; end if;
  if v_tipo in ('porcentaje', 'monto') then v_prod := null; end if;
  if v_aplica = 'turnos' then v_cat := null; end if;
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
    insert into public.cupones (nombre, para, tipo, valor, tope, aplica_a, categoria, producto_id, usos_max,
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
      tope = nullif(p ->> 'tope', '')::int, aplica_a = v_aplica, categoria = v_cat, producto_id = v_prod,
      usos_max = case when codigos_unicos then null else nullif(p ->> 'usos_max', '')::int end,
      limite_persona = nullif(p ->> 'limite_persona', '')::int, periodo = coalesce(nullif(p ->> 'periodo', ''), periodo),
      desde = v_desde, vence = v_vence, activo = coalesce((p ->> 'activo')::boolean, activo)
    where id = v_id;
    if not found then raise exception 'No encontramos ese cupón.'; end if;
  end if;
  return v_id;
end $$;

-- Más códigos únicos para un cupón que ya existe.
create or replace function public.admin_cupon_agregar_codigos(p_id uuid, p_cantidad int) returns int
language plpgsql security definer set search_path = public as $$
declare c public.cupones;
begin
  perform exigir_socio();
  select * into c from public.cupones where id = p_id;
  if not found or not c.codigos_unicos then raise exception 'Este cupón no usa códigos únicos.'; end if;
  if coalesce(p_cantidad, 0) not between 1 and 1000 then raise exception 'Poné cuántos códigos agregar (1 a 1000).'; end if;
  return cupon_generar_codigos(p_id, c.prefijo, p_cantidad);
end $$;

-- Códigos (y si ya se usaron) y últimos usos de un cupón.
create or replace function public.admin_cupon_detalle(p_id uuid) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return json_build_object(
    'codigos', coalesce((
      select json_agg(json_build_object('codigo', cc.codigo, 'usado', exists (
               select 1 from public.cupon_usos x where x.codigo = cc.codigo
                  and cupon_uso_vale(x.anulado_at, x.reserva_id, x.venta_id))) order by cc.creado_at, cc.codigo)
        from public.cupon_codigos cc where cc.cupon_id = p_id), '[]'),
    'usos', coalesce((
      select json_agg(json_build_object(
               'id', u.id, 'creado_at', u.creado_at, 'codigo', u.codigo, 'persona', u.persona,
               'descuento', u.descuento, 'aplicado_por', u.aplicado_por,
               'vale', cupon_uso_vale(u.anulado_at, u.reserva_id, u.venta_id),
               'detalle', coalesce(
                  (select 'Turno ' || r.nombre || ' · ' || to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI')
                          || case when r.estado in ('cancelada', 'vencida') then ' (' || r.estado || ')' else '' end
                     from public.reservas r where r.id = u.reserva_id),
                  (select 'Venta $' || v.total || case when v.anulada_at is not null then ' (anulada)' else '' end
                     from public.ventas v where v.id = u.venta_id),
                  case when u.anulado_at is not null then 'quitado' else '' end))
             order by u.creado_at desc)
        from (select * from public.cupon_usos where cupon_id = p_id order by creado_at desc limit 300) u), '[]'));
end $$;

-- Borra un cupón que nunca se usó (si ya se usó, desactivalo así queda el historial).
create or replace function public.admin_borrar_cupon(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
  if exists (select 1 from public.cupon_usos where cupon_id = p_id) then
    raise exception 'Este cupón ya se usó: desactivalo en vez de borrarlo, así queda el historial.';
  end if;
  delete from public.cupones where id = p_id;
end $$;

grant execute on function public.ver_cupon(text, timestamptz, text) to anon, authenticated;
grant execute on function public.admin_ver_cupon(text, text, int, jsonb), public.admin_aplicar_cupon(uuid, text),
  public.admin_quitar_cupon(uuid), public.mis_cupones_equipo(), public.admin_cupones(), public.admin_guardar_cupon(jsonb),
  public.admin_cupon_agregar_codigos(uuid, int), public.admin_cupon_detalle(uuid), public.admin_borrar_cupon(uuid)
  to authenticated;
revoke execute on function public.admin_ver_cupon(text, text, int, jsonb), public.admin_aplicar_cupon(uuid, text),
  public.admin_quitar_cupon(uuid), public.mis_cupones_equipo(), public.admin_cupones(), public.admin_guardar_cupon(jsonb),
  public.admin_cupon_agregar_codigos(uuid, int), public.admin_cupon_detalle(uuid), public.admin_borrar_cupon(uuid)
  from public, anon;
-- Funciones internas: sólo las usan las de arriba.
revoke execute on function public.cupon_controlar(text, text, text, boolean), public.cupon_registrar_uso(uuid, text, text, int, uuid, uuid),
  public.cupon_generar_codigos(uuid, text, int), public.cupon_descuento_lineas(text, int, int, text, uuid, jsonb),
  public.cupon_persona(text, text), public.cupon_uso_vale(timestamptz, uuid, uuid)
  from public, anon, authenticated;
