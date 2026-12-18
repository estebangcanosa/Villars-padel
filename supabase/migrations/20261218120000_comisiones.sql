-- Comisiones de la empleada: una comisión fija por cada turno efectivo, liquidada por semana.
--   · Turno efectivo: reservas de tipo cliente, fijo o partido, confirmadas y ya terminadas (fin <= now()).
--     No cuentan bloqueos ni turnos cancelados, vencidos o pendientes. Los 'ausente' (el cliente no vino)
--     cuentan sólo si configuracion.comision_cuenta_ausentes = true.
--   · Semana: de lunes 00:00 a domingo 23:59, hora Argentina, según el inicio del turno.
--   · configuracion.comision_turno: $ por turno (la editan sólo los socios, en Precios y horarios).
--   · comisiones_semana(lunes): cantidad, horas, comisión vigente, total y detalle. Si la semana está cerrada,
--     devuelve la foto guardada al cerrar (no cambia aunque después cambie la comisión o algún turno).
--   · comisiones_semanas(): las últimas 12 semanas terminadas, con cantidad, total y estado (abierta/cerrada/pagada).
--   · Cerrar (socios, semana terminada) guarda la foto en liquidaciones_comision. Anular la deja abierta otra vez
--     (si estaba pagada, anula también el gasto) y se puede volver a cerrar. Marcar pagada crea un gasto
--     'sueldos' (si no existe, se crea) desde la cuenta del club o la caja del socio.
--   · La empleada (y cualquier empleado) ve todo en modo lectura; cerrar, pagar y anular son sólo de socios.
--   · Todo queda en Cambios.
-- Idempotente.

-- 1) Configuración ---------------------------------------------------------------------------------------
alter table public.configuracion add column if not exists comision_turno int not null default 0;
alter table public.configuracion drop constraint if exists configuracion_comision_turno_check;
alter table public.configuracion add constraint configuracion_comision_turno_check check (comision_turno >= 0);
alter table public.configuracion add column if not exists comision_cuenta_ausentes boolean not null default false;

create or replace function public.admin_guardar_config(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_socio();
  if (p ->> 'comision_turno') is not null and (p ->> 'comision_turno')::int < 0 then
    raise exception 'La comisión por turno no puede ser negativa.';
  end if;
  update public.configuracion set
    precio_base         = coalesce((p ->> 'precio_base')::int, precio_base),
    sena                = coalesce((p ->> 'sena')::int, sena),
    duracion_min        = coalesce((p ->> 'duracion_min')::int, duracion_min),
    dias_anticipacion   = coalesce((p ->> 'dias_anticipacion')::int, dias_anticipacion),
    minutos_vencimiento = coalesce((p ->> 'minutos_vencimiento')::int, minutos_vencimiento),
    horas_cancelacion   = coalesce((p ->> 'horas_cancelacion')::int, horas_cancelacion),
    alias               = coalesce(trim(p ->> 'alias'), alias),
    titular             = coalesce(trim(p ->> 'titular'), titular),
    whatsapp            = coalesce(nullif(regexp_replace(p ->> 'whatsapp', '\D', '', 'g'), ''), whatsapp),
    aviso               = coalesce(trim(p ->> 'aviso'), aviso),
    texto_cancelacion   = coalesce(trim(p ->> 'texto_cancelacion'), texto_cancelacion),
    partido_horas_baja  = coalesce((p ->> 'partido_horas_baja')::int, partido_horas_baja),
    partido_horas_limite = coalesce((p ->> 'partido_horas_limite')::int, partido_horas_limite),
    grupo_whatsapp      = coalesce(trim(p ->> 'grupo_whatsapp'), grupo_whatsapp),
    comision_turno      = coalesce((p ->> 'comision_turno')::int, comision_turno),
    comision_cuenta_ausentes = coalesce((p ->> 'comision_cuenta_ausentes')::boolean, comision_cuenta_ausentes),
    actualizado_at      = now()
  where id = 1;
end $$;

-- 2) Liquidaciones de comisiones (una fila por semana; al anular y volver a cerrar se reusa la misma fila) ---
create table if not exists public.liquidaciones_comision (
  id              uuid primary key default gen_random_uuid(),
  semana          date not null unique check (extract(isodow from semana) = 1),   -- lunes
  cantidad        int  not null check (cantidad >= 0),
  horas           numeric(8,2) not null default 0,
  comision_turno  int  not null check (comision_turno >= 0),
  cuenta_ausentes boolean not null default false,  -- cómo estaba la configuración al cerrar
  total           int  not null check (total >= 0),
  detalle         jsonb not null default '[]',
  cerrada_por     text not null,
  cerrada_at      timestamptz not null default now(),
  pagada_at       timestamptz,
  pagada_por      text,
  gasto_id        uuid references public.gastos(id) on delete set null,
  anulada_at      timestamptz,
  anulada_por     text
);

revoke all on public.liquidaciones_comision from anon;
alter table public.liquidaciones_comision enable row level security;
drop policy if exists socios_todo on public.liquidaciones_comision;
create policy socios_todo on public.liquidaciones_comision for all to authenticated using (public.es_socio()) with check (public.es_socio());
drop trigger if exists registrar_cambio on public.liquidaciones_comision;
create trigger registrar_cambio after insert or update or delete on public.liquidaciones_comision
  for each row execute function public.registrar_cambio();

-- 3) Cálculo -----------------------------------------------------------------------------------------------
-- Lunes de la semana de una fecha (sin pasar por zonas horarias).
create or replace function public.lunes_de(p_fecha date) returns date
language sql immutable as $$ select p_fecha - (extract(isodow from p_fecha)::int - 1) $$;

-- Cálculo en vivo de una semana (sin permisos: lo usan las funciones de abajo).
create or replace function public.calcular_comisiones_semana(p_lunes date) returns jsonb
language sql stable security definer set search_path = public as $$
  with s as (
    select lunes_de(p_lunes) lunes,
           lunes_de(p_lunes)::timestamp at time zone 'America/Argentina/Buenos_Aires' desde,
           (lunes_de(p_lunes) + 7)::timestamp at time zone 'America/Argentina/Buenos_Aires' hasta),
  cfg as (select comision_turno, comision_cuenta_ausentes from public.configuracion where id = 1),
  t as (
    select r.* from public.reservas r, s, cfg
     where r.tipo in ('cliente', 'fijo', 'partido')
       and (r.estado = 'confirmada' or (r.estado = 'ausente' and cfg.comision_cuenta_ausentes))
       and r.fin <= now()
       and r.inicio >= s.desde and r.inicio < s.hasta)
  select jsonb_build_object(
    'semana', s.lunes, 'hasta', s.lunes + 6,
    'terminada', now() >= s.hasta,
    'cantidad', (select count(*) from t),
    'horas', coalesce((select round(sum(extract(epoch from t.fin - t.inicio)) / 3600.0, 2) from t), 0),
    'comision_turno', cfg.comision_turno,
    'cuenta_ausentes', cfg.comision_cuenta_ausentes,
    'total', (select count(*) from t) * cfg.comision_turno,
    'detalle', coalesce((select jsonb_agg(jsonb_build_object(
                  'id', t.id,
                  'fecha', (t.inicio at time zone 'America/Argentina/Buenos_Aires')::date,
                  'hora', to_char(t.inicio at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI'),
                  'hora_fin', to_char(t.fin at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI'),
                  'horas', round(extract(epoch from t.fin - t.inicio) / 3600.0, 2),
                  'tipo', t.tipo, 'estado', t.estado, 'nombre', t.nombre) order by t.inicio) from t), '[]'))
  from s, cfg
$$;

-- Una semana: la foto guardada si está cerrada; si no, el cálculo en vivo. La ven socios y empleados.
create or replace function public.comisiones_semana(p_lunes date) returns json
language plpgsql stable security definer set search_path = public as $$
declare l public.liquidaciones_comision; v_lunes date;
begin
  perform exigir_admin();
  if p_lunes is null then raise exception 'Elegí una semana.'; end if;
  v_lunes := lunes_de(p_lunes);
  select * into l from public.liquidaciones_comision where semana = v_lunes and anulada_at is null;
  if not found then
    return (calcular_comisiones_semana(v_lunes) || jsonb_build_object('estado', 'abierta'))::json;
  end if;
  return json_build_object(
    'semana', l.semana, 'hasta', l.semana + 6, 'terminada', true,
    'cantidad', l.cantidad, 'horas', l.horas, 'comision_turno', l.comision_turno, 'cuenta_ausentes', l.cuenta_ausentes,
    'total', l.total, 'detalle', l.detalle,
    'estado', case when l.pagada_at is null then 'cerrada' else 'pagada' end,
    'cerrada_por', l.cerrada_por, 'cerrada_at', l.cerrada_at, 'pagada_por', l.pagada_por, 'pagada_at', l.pagada_at,
    'medio_pago', (select g.medio from public.gastos g where g.id = l.gasto_id));
end $$;

-- Las últimas p_cantidad semanas ya terminadas (la más nueva primero), con cantidad, total y estado.
create or replace function public.comisiones_semanas(p_cantidad int default 12) returns json
language plpgsql stable security definer set search_path = public as $$
declare v_actual date := lunes_de(hoy_ar());
begin
  perform exigir_admin();
  return coalesce((select json_agg(json_build_object(
             'semana', x.lunes, 'hasta', x.lunes + 6,
             'cantidad', coalesce(l.cantidad, (c ->> 'cantidad')::int),
             'horas', coalesce(l.horas, (c ->> 'horas')::numeric),
             'total', coalesce(l.total, (c ->> 'total')::int),
             'estado', case when l.id is null then 'abierta' when l.pagada_at is null then 'cerrada' else 'pagada' end,
             'liquidada', l.id is not null)
           order by x.lunes desc)
    from (select (v_actual - 7 * g)::date lunes from generate_series(1, least(greatest(coalesce(p_cantidad, 12), 1), 52)) g) x
    left join public.liquidaciones_comision l on l.semana = x.lunes and l.anulada_at is null
    cross join lateral (select case when l.id is null then calcular_comisiones_semana(x.lunes) end c) k), '[]');
end $$;

-- 4) Cerrar, pagar y anular (sólo socios) -------------------------------------------------------------------
create or replace function public.admin_cerrar_comisiones(p_lunes date) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_lunes date := lunes_de(p_lunes);
  v_hasta timestamptz := (lunes_de(p_lunes) + 7)::timestamp at time zone 'America/Argentina/Buenos_Aires';
  c jsonb;
  l public.liquidaciones_comision;
  v_existe boolean;
  v_id uuid;
begin
  if p_lunes is null then raise exception 'Elegí una semana.'; end if;
  if now() < v_hasta then raise exception 'La semana todavía no terminó: se puede cerrar desde el lunes.'; end if;
  if exists (select 1 from public.reservas r
              where r.tipo in ('cliente', 'fijo', 'partido') and r.estado = 'confirmada' and r.fin > now()
                and r.inicio >= v_lunes::timestamp at time zone 'America/Argentina/Buenos_Aires' and r.inicio < v_hasta) then
    raise exception 'Hay un turno de esa semana que todavía no terminó. Cerrala cuando termine.';
  end if;
  perform pg_advisory_xact_lock(hashtext('comisiones:' || v_lunes));
  select * into l from public.liquidaciones_comision where semana = v_lunes for update;
  v_existe := found;
  if v_existe and l.anulada_at is null then raise exception 'Esa semana ya está cerrada.'; end if;
  c := calcular_comisiones_semana(v_lunes);
  if v_existe then
    update public.liquidaciones_comision
       set cantidad = (c ->> 'cantidad')::int, horas = (c ->> 'horas')::numeric, comision_turno = (c ->> 'comision_turno')::int,
           cuenta_ausentes = (c ->> 'cuenta_ausentes')::boolean, total = (c ->> 'total')::int, detalle = c -> 'detalle',
           cerrada_por = v_email, cerrada_at = now(), pagada_at = null, pagada_por = null, gasto_id = null,
           anulada_at = null, anulada_por = null
     where id = l.id
    returning id into v_id;
  else
    insert into public.liquidaciones_comision (semana, cantidad, horas, comision_turno, cuenta_ausentes, total, detalle, cerrada_por)
    values (v_lunes, (c ->> 'cantidad')::int, (c ->> 'horas')::numeric, (c ->> 'comision_turno')::int,
            (c ->> 'cuenta_ausentes')::boolean, (c ->> 'total')::int, c -> 'detalle', v_email)
    returning id into v_id;
  end if;
  return v_id;
end $$;

-- Marca pagada una semana cerrada: crea el gasto (categoría Sueldos) desde la cuenta del club o la caja del socio.
create or replace function public.admin_pagar_comisiones(p_lunes date, p_medio text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_lunes date := lunes_de(p_lunes);
  l public.liquidaciones_comision;
  v_gasto uuid;
  v_cat text;
begin
  if p_medio is null or p_medio not in ('cuenta', 'caja') then
    raise exception 'Elegí cómo se paga: desde la cuenta del club o con el efectivo de tu caja.';
  end if;
  perform pg_advisory_xact_lock(hashtext('comisiones:' || v_lunes));
  select * into l from public.liquidaciones_comision where semana = v_lunes and anulada_at is null for update;
  if not found then raise exception 'Primero cerrá la semana.'; end if;
  if l.pagada_at is not null then raise exception 'Esa semana ya está pagada.'; end if;
  if l.total <= 0 then raise exception 'Esa semana no tiene comisiones para pagar.'; end if;
  -- Categoría Sueldos: la que ya exista (por clave o por nombre); si no hay, se crea.
  select clave into v_cat from public.categorias_gasto
   where clave = 'sueldos' or lower(nombre) = 'sueldos' order by (clave = 'sueldos') desc limit 1;
  if v_cat is null then
    insert into public.categorias_gasto (clave, nombre, orden)
    values ('sueldos', 'Sueldos', (select coalesce(max(orden), 0) + 1 from public.categorias_gasto))
    returning clave into v_cat;
  end if;
  insert into public.gastos (fecha, concepto, categoria, monto, medio, pagado_por, nota, creado_por)
  values (hoy_ar(),
          'Comisiones semana ' || to_char(l.semana, 'DD/MM') || ' al ' || to_char(l.semana + 6, 'DD/MM')
            || ' (' || l.cantidad || ' turnos)',
          v_cat, l.total, p_medio, case when p_medio = 'caja' then v_email else '' end, '', v_email)
  returning id into v_gasto;
  update public.liquidaciones_comision set pagada_at = now(), pagada_por = v_email, gasto_id = v_gasto where id = l.id;
  return v_gasto;
end $$;

-- Anula el cierre (vuelve a quedar abierta, con el cálculo en vivo). Si estaba pagada, anula también el gasto.
create or replace function public.admin_anular_comisiones(p_lunes date) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_lunes date := lunes_de(p_lunes);
  l public.liquidaciones_comision;
begin
  perform pg_advisory_xact_lock(hashtext('comisiones:' || v_lunes));
  select * into l from public.liquidaciones_comision where semana = v_lunes and anulada_at is null for update;
  if not found then raise exception 'Esa semana no está cerrada.'; end if;
  if l.gasto_id is not null then
    update public.gastos set anulado_at = now(), anulado_por = v_email where id = l.gasto_id and anulado_at is null;
  end if;
  update public.liquidaciones_comision set anulada_at = now(), anulada_por = v_email where id = l.id;
end $$;

-- 5) Cambios: referencia legible y sin repetir el detalle de turnos ------------------------------------------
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

-- 6) Permisos ------------------------------------------------------------------------------------------------
grant execute on function public.comisiones_semana(date), public.comisiones_semanas(int), public.admin_cerrar_comisiones(date),
  public.admin_pagar_comisiones(date, text), public.admin_anular_comisiones(date), public.admin_guardar_config(jsonb) to authenticated;
revoke execute on function public.comisiones_semana(date), public.comisiones_semanas(int), public.admin_cerrar_comisiones(date),
  public.admin_pagar_comisiones(date, text), public.admin_anular_comisiones(date), public.admin_guardar_config(jsonb) from public, anon;
revoke execute on function public.calcular_comisiones_semana(date) from public, anon, authenticated;
