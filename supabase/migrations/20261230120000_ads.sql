-- Ads: publicidad emergente de la portada, administrable desde el panel (Club → Ads).
-- Va después de 20261229180000_cuentas_turno.sql. No cambia datos existentes. Idempotente.
-- Queda apagada: no se muestra nada hasta que un socio encienda "Mostrar publicidad".

-- 1) Interruptor general ------------------------------------------------------------------------------------
alter table public.configuracion add column if not exists ads_activos boolean not null default false;

-- 2) Cambios: la misma función de antes + las publicidades (sin guardar el código pegado) -----------------------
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
  -- En las publicidades, el código pegado no se guarda ('codigo' ya se ignora): sólo queda anotado que cambió.
  if tg_table_name = 'ads' then
    v_ignorar := v_ignorar || array['creado_por', 'actualizado_por'];
    if tg_op = 'UPDATE' and v_viejo ->> 'codigo' is distinct from v_nuevo ->> 'codigo' then
      v_viejo := v_viejo || '{"codigo_anuncio": "anterior"}';
      v_nuevo := v_nuevo || '{"codigo_anuncio": "cambiado"}';
    end if;
  end if;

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
    when 'ads' then v_fila ->> 'nombre'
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

-- 3) Tabla, permisos y funciones ---------------------------------------------------------------------------------
create table if not exists public.ads (
  id              uuid primary key default gen_random_uuid(),
  nombre          text not null check (trim(nombre) <> ''),                     -- interno: no lo ve el cliente
  codigo          text not null check (char_length(codigo) between 1 and 50000), -- HTML; se muestra sólo en un iframe aislado
  desde           date not null,
  hasta           date check (hasta >= desde),                                  -- inclusive; vacío = sin vencimiento
  formato         text not null default 'vertical' check (formato in ('vertical', 'cuadrado', 'horizontal')),
  frecuencia      text not null default 'siempre' check (frecuencia in ('siempre', 'dia')),
  activa          boolean not null default true,
  creado_por      text not null default '',
  creado_at       timestamptz not null default now(),
  actualizado_por text not null default '',
  actualizado_at  timestamptz not null default now()
);

alter table public.ads enable row level security;
drop policy if exists socios_todo on public.ads;
create policy socios_todo on public.ads for all to authenticated using (public.es_socio()) with check (public.es_socio());
grant select, insert, update, delete on public.ads to authenticated;
revoke all on public.ads from anon;

drop trigger if exists registrar_cambio on public.ads;
create trigger registrar_cambio after insert or update or delete on public.ads
  for each row execute function public.registrar_cambio();

-- Lo único que ve el público: un aviso vigente (al azar si hay varios) o null. hoy = fecha de la base, para "una vez por día".
create or replace function public.ad_vigente() returns json
language sql volatile security definer set search_path = public as $$
  select json_build_object('id', a.id, 'codigo', a.codigo, 'formato', a.formato, 'frecuencia', a.frecuencia, 'hoy', hoy_ar())
    from public.ads a
   where a.activa and hoy_ar() between a.desde and coalesce(a.hasta, 'infinity')
     and exists (select 1 from public.configuracion where id = 1 and ads_activos)
   order by random() limit 1
$$;

create or replace function public.admin_ads() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return json_build_object(
    'activos', (select ads_activos from public.configuracion where id = 1),
    'hoy', hoy_ar(),
    'ads', coalesce((select json_agg(to_jsonb(x) - 'orden' order by x.orden, x.desde desc, x.creado_at desc) from (
      select a.*, e.estado, array_position(array['activa', 'programada', 'apagada', 'vencida'], e.estado) orden
        from public.ads a cross join lateral (select case
               when a.hasta < hoy_ar() then 'vencida' when not a.activa then 'apagada'
               when a.desde > hoy_ar() then 'programada' else 'activa' end estado) e) x), '[]'));
end $$;

-- p = {id (vacío = nueva), nombre, codigo, desde, hasta (vacío = sin vencimiento), formato, frecuencia, activa}
create or replace function public.admin_guardar_ad(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email  text := exigir_socio();
  v_id     uuid := nullif(p ->> 'id', '')::uuid;
  v_nombre text := trim(coalesce(p ->> 'nombre', ''));
  v_codigo text := trim(coalesce(p ->> 'codigo', ''));
  v_desde  date := nullif(p ->> 'desde', '')::date;
  v_hasta  date := nullif(p ->> 'hasta', '')::date;
begin
  if v_nombre = '' then raise exception 'Poné un nombre para reconocer la publicidad.'; end if;
  if v_codigo = '' then raise exception 'Pegá el código del anuncio.'; end if;
  if char_length(v_codigo) > 50000 then raise exception 'El código es demasiado largo (máximo 50.000 caracteres).'; end if;
  if v_desde is null then raise exception 'Elegí la fecha de inicio.'; end if;
  if v_hasta < v_desde then raise exception 'La fecha de fin no puede ser anterior a la de inicio.'; end if;
  if v_id is null then
    insert into public.ads (nombre, codigo, desde, hasta, formato, frecuencia, activa, creado_por, actualizado_por)
    values (v_nombre, v_codigo, v_desde, v_hasta, coalesce(p ->> 'formato', 'vertical'), coalesce(p ->> 'frecuencia', 'siempre'),
            coalesce((p ->> 'activa')::boolean, true), v_email, v_email)
    returning id into v_id;
  else
    update public.ads set nombre = v_nombre, codigo = v_codigo, desde = v_desde, hasta = v_hasta,
           formato = coalesce(p ->> 'formato', formato), frecuencia = coalesce(p ->> 'frecuencia', frecuencia),
           activa = coalesce((p ->> 'activa')::boolean, activa), actualizado_por = v_email, actualizado_at = now()
     where id = v_id;
    if not found then raise exception 'Esa publicidad ya no existe.'; end if;
  end if;
  return v_id;
end $$;

create or replace function public.admin_encender_ad(p_id uuid, p_activa boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  update public.ads set activa = p_activa, actualizado_por = v_email, actualizado_at = now() where id = p_id;
  if not found then raise exception 'Esa publicidad ya no existe.'; end if;
end $$;

create or replace function public.admin_borrar_ad(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
  delete from public.ads where id = p_id;
end $$;

-- Interruptor general.
create or replace function public.admin_ads_activos(p_activos boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
  update public.configuracion set ads_activos = p_activos, actualizado_at = now() where id = 1;
end $$;

revoke execute on function public.admin_ads(), public.admin_guardar_ad(jsonb), public.admin_encender_ad(uuid, boolean),
  public.admin_borrar_ad(uuid), public.admin_ads_activos(boolean) from public, anon;
grant execute on function public.admin_ads(), public.admin_guardar_ad(jsonb), public.admin_encender_ad(uuid, boolean),
  public.admin_borrar_ad(uuid), public.admin_ads_activos(boolean) to authenticated;
grant execute on function public.ad_vigente() to anon, authenticated;
