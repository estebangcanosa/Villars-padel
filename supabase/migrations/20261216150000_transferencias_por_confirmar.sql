-- Transferencias que carga un empleado: un socio confirma que llegaron a la cuenta.
-- Para el empleado no cambia nada. Lo anterior a esta migración queda como "no_aplica". Idempotente.

-- Columnas nuevas en cobros de turnos, ventas y señas de turnos fijos.
alter table public.pagos add column if not exists verificacion text not null default 'no_aplica'
  check (verificacion in ('no_aplica', 'pendiente', 'confirmada', 'rechazada'));
alter table public.pagos add column if not exists verificada_por text;
alter table public.pagos add column if not exists verificada_at timestamptz;
alter table public.ventas add column if not exists verificacion text not null default 'no_aplica'
  check (verificacion in ('no_aplica', 'pendiente', 'confirmada', 'rechazada'));
alter table public.ventas add column if not exists verificada_por text;
alter table public.ventas add column if not exists verificada_at timestamptz;
alter table public.senas_fijos add column if not exists verificacion text not null default 'no_aplica'
  check (verificacion in ('no_aplica', 'pendiente', 'confirmada', 'rechazada'));
alter table public.senas_fijos add column if not exists verificada_por text;
alter table public.senas_fijos add column if not exists verificada_at timestamptz;

-- Los cobros del turno y las ventas dicen (sólo a los socios) si la transferencia falta confirmar.
create or replace function public.reserva_en(p_inicio timestamptz, p_fin timestamptz) returns json
language sql stable security definer set search_path = public as $$
  select row_to_json(x) from (
    select r.id, r.codigo, r.tipo, r.estado, r.inicio, r.fin, r.nombre, r.celular, r.precio, r.sena,
           r.cobrado, r.vence_at, r.nota, r.turno_fijo_id, r.creada_at, r.confirmada_por, r.descuento, r.cupon,
           case when r.turno_fijo_id is not null then sena_fijo_saldo(r.turno_fijo_id) end as sena_fijo,
           (select f.sena from public.turnos_fijos f where f.id = r.turno_fijo_id) as sena_fijo_acordada,
           coalesce((select json_agg(json_build_object('id', p.id, 'monto', p.monto, 'metodo', p.metodo,
                       'cobrado_por', p.cobrado_por, 'nota', p.nota, 'creado_at', p.creado_at,
                       -- sólo los socios ven si una transferencia falta confirmar (para el empleado es transparente)
                       'por_confirmar', p.verificacion = 'pendiente' and es_socio()) order by p.creado_at)
                       from public.pagos p where p.reserva_id = r.id and p.anulado_at is null), '[]') as pagos
      from public.reservas r
     where tstzrange(r.inicio, r.fin, '[)') && tstzrange(p_inicio, p_fin, '[)')
       and (r.estado = 'confirmada' or (r.estado = 'pendiente' and r.vence_at > now()))
     order by (r.tipo = 'bloqueo') desc, r.inicio
     limit 1) x
$$;

create or replace function public.admin_ventas_dia(p_fecha date) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  return coalesce((
    select json_agg(json_build_object(
             'id', v.id, 'creado_at', v.creado_at, 'vendido_por', v.vendido_por, 'metodo', v.metodo,
             'total', v.total, 'nota', v.nota, 'anulada_at', v.anulada_at, 'anulada_por', v.anulada_por,
             'descuento', v.descuento, 'cupon', v.cupon,
             'por_confirmar', v.verificacion = 'pendiente' and es_socio(),
             'items', (select json_agg(json_build_object('nombre', i.nombre, 'cantidad', i.cantidad,
                                                         'precio_unit', i.precio_unit, 'subtotal', i.subtotal))
                         from public.venta_items i where i.venta_id = v.id))
           order by v.creado_at desc)
      from public.ventas v
     where (v.creado_at at time zone 'America/Argentina/Buenos_Aires')::date = p_fecha), '[]');
end $$;

-- "Caja y notificaciones" del panel: cuenta también las transferencias por confirmar (socios).
create or replace function public.mi_caja_detalle() returns json
language plpgsql stable security definer set search_path = public as $$
declare v_email text := exigir_admin();
begin
  return json_build_object(
    'saldo', (select coalesce(sum(monto), 0) from public.v_caja where persona = v_email),
    'pendientes', coalesce((select json_agg(json_build_object('id', l.id, 'monto', l.monto, 'destino', l.destino,
                     'recibido_por', l.recibido_por, 'nota', l.nota, 'creado_at', l.creado_at) order by l.creado_at desc)
                     from public.liquidaciones l where l.persona = v_email and l.estado = 'pendiente' and l.anulado_at is null), '[]'),
    'por_confirmar', case when es_socio() then (select count(*) from public.liquidaciones l
                       where l.estado = 'pendiente' and l.anulado_at is null and l.persona <> v_email
                         and (l.destino = 'cuenta' or l.recibido_por = v_email)) else 0 end,
    'transferencias_por_confirmar', case when es_socio() then transferencias_pendientes() else 0 end,
    'socios', coalesce((select json_agg(json_build_object('email', email, 'nombre', nombre) order by nombre)
                 from public.admins where rol = 'socio' and email <> v_email), '[]'));
end $$;

-- ---------------------------------------------------------------------
-- 21. TRANSFERENCIAS POR CONFIRMAR
--     Cuando un empleado registra un cobro por transferencia (cobro o seña de un turno, seña de un
--     turno fijo o venta del buffet), queda "pendiente" hasta que un socio confirma que llegó a la
--     cuenta. Para el empleado no cambia nada: el cobro cuenta igual y no ve el estado.
--     Si no llegó, el socio lo rechaza y el registro queda anulado (como "Anular" de siempre):
--     el turno vuelve a deber esa plata, la venta se anula y devuelve el stock.
--     Las transferencias que carga un socio, el efectivo y lo anterior a esta versión no se confirman.
-- ---------------------------------------------------------------------

-- Al guardar: si es una transferencia que entra y la carga un empleado, queda pendiente.
create or replace function public.marcar_transferencia_por_confirmar() returns trigger
language plpgsql security definer set search_path = public as $$
declare entra boolean := true;  -- ventas
begin
  -- (cada tabla tiene sus columnas: se revisan por separado)
  if tg_table_name = 'pagos' then entra := new.monto > 0; end if;            -- cobros, no devoluciones
  if tg_table_name = 'senas_fijos' then entra := new.tipo = 'cobro'; end if; -- la deja, no se le devuelve
  if new.metodo = 'transferencia' and entra and es_admin() and not es_socio() then
    new.verificacion := 'pendiente';
  else
    new.verificacion := 'no_aplica';
  end if;
  new.verificada_por := null;
  new.verificada_at := null;
  return new;
end $$;
revoke execute on function public.marcar_transferencia_por_confirmar() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['pagos', 'ventas', 'senas_fijos'] loop
    execute format('drop trigger if exists transferencia_por_confirmar on public.%I', t);
    execute format('create trigger transferencia_por_confirmar before insert on public.%I
                    for each row execute function public.marcar_transferencia_por_confirmar()', t);
  end loop;
end $$;

-- Todas las transferencias que faltan confirmar (interna: la usan las funciones de abajo).
create or replace view public.v_transferencias_pendientes with (security_invoker = true) as
  select 'turno'::text as tipo, p.id, p.monto, p.cobrado_por as registro, p.creado_at, p.nota,
         r.nombre || ' · turno del ' || to_char(r.inicio at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI') as detalle
    from public.pagos p join public.reservas r on r.id = p.reserva_id
   where p.verificacion = 'pendiente' and p.anulado_at is null
  union all
  select 'venta', v.id, v.total, v.vendido_por, v.creado_at, v.nota,
         'Venta: ' || coalesce((select string_agg(i.cantidad || ' × ' || i.nombre, ', ' order by i.nombre)
                                 from public.venta_items i where i.venta_id = v.id), '')
    from public.ventas v
   where v.verificacion = 'pendiente' and v.anulada_at is null and v.total > 0
  union all
  select 'sena_fijo', sf.id, sf.monto, sf.quien, sf.creado_at, sf.nota,
         'Seña en garantía del fijo de ' || f.nombre
    from public.senas_fijos sf join public.turnos_fijos f on f.id = sf.turno_fijo_id
   where sf.verificacion = 'pendiente' and sf.anulado_at is null;
revoke all on public.v_transferencias_pendientes from public, anon, authenticated;

create or replace function public.transferencias_pendientes() returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from public.v_transferencias_pendientes
$$;
revoke execute on function public.transferencias_pendientes() from public, anon, authenticated;

-- Lista para los socios (Caja y gastos → Transferencias por confirmar).
create or replace function public.admin_transferencias_por_confirmar() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(json_build_object(
            'tipo', t.tipo, 'id', t.id, 'monto', t.monto, 'registro', t.registro,
            'registro_nombre', coalesce(nullif(a.nombre, ''), split_part(t.registro, '@', 1)),
            'creado_at', t.creado_at, 'nota', t.nota, 'detalle', t.detalle) order by t.creado_at)
    from public.v_transferencias_pendientes t left join public.admins a on a.email = t.registro), '[]');
end $$;

-- Un socio confirma (p_llego = true) o rechaza (false) una transferencia pendiente.
-- Rechazar anula el registro: el turno vuelve a deber esa plata · la venta se anula y devuelve el stock ·
-- la seña del fijo deja de contar.
create or replace function public.admin_verificar_transferencia(p_tipo text, p_id uuid, p_llego boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio(); v_estado text := case when p_llego then 'confirmada' else 'rechazada' end;
        v_reserva uuid;
begin
  if p_llego is null then raise exception 'Elegí si llegó o no.'; end if;
  if p_tipo = 'turno' then
    update public.pagos set verificacion = v_estado, verificada_por = v_email, verificada_at = now()
     where id = p_id and verificacion = 'pendiente' and anulado_at is null
    returning reserva_id into v_reserva;
    if v_reserva is null then raise exception 'Esa transferencia ya no está pendiente.'; end if;
    if not p_llego then
      update public.pagos set anulado_at = now(), anulado_por = v_email where id = p_id;
      perform recalcular_cobrado(v_reserva);
    end if;
  elsif p_tipo = 'venta' then
    update public.ventas set verificacion = v_estado, verificada_por = v_email, verificada_at = now()
     where id = p_id and verificacion = 'pendiente' and anulada_at is null;
    if not found then raise exception 'Esa transferencia ya no está pendiente.'; end if;
    if not p_llego then perform admin_anular_venta(p_id); end if;
  elsif p_tipo = 'sena_fijo' then
    update public.senas_fijos set verificacion = v_estado, verificada_por = v_email, verificada_at = now(),
                                  anulado_at = case when p_llego then null else now() end,
                                  anulado_por = case when p_llego then null else v_email end
     where id = p_id and verificacion = 'pendiente' and anulado_at is null;
    if not found then raise exception 'Esa transferencia ya no está pendiente.'; end if;
  else
    raise exception 'Tipo de transferencia inválido.';
  end if;
end $$;

grant execute on function public.admin_transferencias_por_confirmar(), public.admin_verificar_transferencia(text, uuid, boolean) to authenticated;
revoke execute on function public.admin_transferencias_por_confirmar(), public.admin_verificar_transferencia(text, uuid, boolean) from public, anon;
