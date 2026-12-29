-- Corregir cobros: el empleado corrige lo que cargó él (transferencia mientras un socio no la revisó; efectivo, sólo ese
-- día en hora argentina) y los socios lo de cualquiera, salvo transferencias ya confirmadas o rechazadas.
-- No cambia datos: sólo funciones y un índice. Idempotente.

-- 1) Regla única: quién puede corregir y hasta cuándo ------------------------------------------------------
-- ¿Puede quien está logueado corregir este cobro? Devuelve null si puede, o el motivo si no.
-- *** REGLA ÚNICA para corregir cobros *** (la usan admin_corregir_cobro y las listas; la pantalla no la recalcula).
--   p_clase: cobro | devolucion | uso (de la seña de un fijo). Se evalúa sobre los datos guardados, antes del cambio.
create or replace function public.motivo_no_corregir(p_clase text, p_quien text, p_metodo text, p_verificacion text,
                                                     p_creado_at timestamptz, p_anulado boolean) returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if not es_admin() then return 'No tenés permiso para hacer esto.'; end if;
  if p_anulado then return 'Está anulado: no se puede corregir.'; end if;
  if p_clase = 'devolucion' then return 'Las devoluciones no se corrigen.'; end if;
  if p_clase <> 'cobro' or p_metodo = 'sena_fijo' then return 'Se pagó con la seña del turno fijo: no se corrige.'; end if;
  if p_metodo = 'cuenta_socio' then return 'Está cargado a la cuenta de un socio: no se corrige.'; end if;
  if p_verificacion = 'confirmada' then return 'Un socio ya confirmó esta transferencia.'; end if;
  if p_verificacion = 'rechazada' then return 'Un socio ya marcó que esta transferencia no llegó.'; end if;
  if es_socio() then return null; end if;
  -- De acá para abajo, empleados.
  if p_quien <> lower(auth.jwt() ->> 'email') then return 'Lo cargó otra persona: sólo lo corrige quien lo cargó o un socio.'; end if;
  if p_metodo = 'transferencia' and p_verificacion = 'pendiente' then return null; end if;
  if p_metodo = 'efectivo' then
    if (p_creado_at at time zone 'America/Argentina/Buenos_Aires')::date = hoy_ar() then return null; end if;
    return 'El efectivo se corrige sólo el día en que se cargó. Pedile a un socio que lo corrija.';
  end if;
  return 'Este cobro ya está cerrado. Pedile a un socio que lo corrija.';
end $$;

-- Lo que las listas de cobros y ventas agregan a cada uno:
--   puede_corregir, motivo_no_corregir y estado_cobro. El estado es sólo para el empleado, en lo que cargó él:
--   esperando (que un socio confirme) | confirmada | hasta_medianoche (efectivo de hoy) | cerrado.
create or replace function public.estado_correccion(p_clase text, p_quien text, p_metodo text, p_verificacion text,
                                                    p_creado_at timestamptz, p_anulado boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_motivo text := motivo_no_corregir(p_clase, p_quien, p_metodo, p_verificacion, p_creado_at, p_anulado);
  v_estado text;
begin
  if es_admin() and not es_socio() and p_quien = lower(auth.jwt() ->> 'email')
     and p_clase = 'cobro' and p_metodo not in ('sena_fijo', 'cuenta_socio') and not p_anulado then
    v_estado := case when p_verificacion = 'pendiente' then 'esperando'
                     when p_verificacion = 'confirmada' then 'confirmada'
                     when v_motivo is null then 'hasta_medianoche'
                     else 'cerrado' end;
  end if;
  return jsonb_build_object('puede_corregir', v_motivo is null, 'motivo_no_corregir', v_motivo, 'estado_cobro', v_estado);
end $$;
revoke execute on function public.motivo_no_corregir(text, text, text, text, timestamptz, boolean),
  public.estado_correccion(text, text, text, text, timestamptz, boolean) from public, anon, authenticated;

-- 2) Las listas de cobros, señas y ventas dicen si se puede corregir, por qué no y el estado -------------------
-- Reserva activa (o bloqueo) que ocupa un horario, con todos sus datos.
create or replace function public.reserva_en(p_inicio timestamptz, p_fin timestamptz) returns json
language sql stable security definer set search_path = public as $$
  select row_to_json(x) from (
    select r.id, r.codigo, r.tipo, r.estado, r.inicio, r.fin, r.nombre, r.celular, r.precio, r.sena,
           r.cobrado, r.vence_at, r.nota, r.turno_fijo_id, r.creada_at, r.confirmada_por, r.descuento, r.cupon,
           case when r.turno_fijo_id is not null then sena_fijo_saldo(r.turno_fijo_id) end as sena_fijo,
           (select f.sena from public.turnos_fijos f where f.id = r.turno_fijo_id) as sena_fijo_acordada,
           coalesce((select json_agg(jsonb_build_object('id', p.id, 'monto', p.monto, 'metodo', p.metodo,
                       'cobrado_por', p.cobrado_por, 'nota', p.nota, 'creado_at', p.creado_at,
                       -- aviso para los socios (el empleado ve estado_cobro en lo que cargó él)
                       'por_confirmar', p.verificacion = 'pendiente' and es_socio())
                       || estado_correccion(case when p.monto < 0 then 'devolucion' else 'cobro' end,
                                            p.cobrado_por, p.metodo, p.verificacion, p.creado_at, false) order by p.creado_at)
                       from public.pagos p where p.reserva_id = r.id and p.anulado_at is null), '[]') as pagos,
           -- Señas cobradas de ese turno fijo: el empleado ve las que cargó él; los socios, todas.
           coalesce((select json_agg(jsonb_build_object('id', s.id, 'monto', s.monto, 'metodo', s.metodo,
                       'cobrado_por', s.quien, 'nota', s.nota, 'creado_at', s.creado_at,
                       'por_confirmar', s.verificacion = 'pendiente' and es_socio())
                       || estado_correccion(s.tipo, s.quien, s.metodo, s.verificacion, s.creado_at, false) order by s.creado_at)
                       from public.senas_fijos s
                      where s.turno_fijo_id = r.turno_fijo_id and s.tipo = 'cobro' and s.anulado_at is null
                        and (es_socio() or s.quien = lower(auth.jwt() ->> 'email'))), '[]') as senas
      from public.reservas r
     where tstzrange(r.inicio, r.fin, '[)') && tstzrange(p_inicio, p_fin, '[)')
       and (r.estado = 'confirmada' or (r.estado = 'pendiente' and r.vence_at > now()))
     order by (r.tipo = 'bloqueo') desc, r.inicio
     limit 1) x
$$;

create or replace function public.admin_fijos() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(to_jsonb(f) || jsonb_build_object('sena_saldo', sena_fijo_saldo(f.id),
                       'horarios', coalesce((select jsonb_agg(jsonb_build_object('dia', h.dia, 'hora', to_char(h.hora, 'HH24:MI'))
                          order by (h.dia + 6) % 7, h.hora) from public.turnos_fijos_horarios h where h.turno_fijo_id = f.id), '[]'::jsonb),
                       'sena_movimientos', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'tipo', m.tipo, 'monto', m.monto,
                          'metodo', m.metodo, 'quien', m.quien, 'creado_at', m.creado_at, 'nota', m.nota)
                          || estado_correccion(m.tipo, m.quien, m.metodo, m.verificacion, m.creado_at, false) order by m.creado_at desc)
                          from public.senas_fijos m where m.turno_fijo_id = f.id and m.anulado_at is null), '[]'::jsonb))
                     order by f.dia, f.hora)
                     from public.turnos_fijos f where f.activo), '[]');
end $$;

-- Ventas de un día (hora argentina), con sus productos.
create or replace function public.admin_ventas_dia(p_fecha date) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_admin();
  return coalesce((
    select json_agg(jsonb_build_object(
             'id', v.id, 'creado_at', v.creado_at, 'vendido_por', v.vendido_por, 'metodo', v.metodo,
             'total', v.total, 'nota', v.nota, 'anulada_at', v.anulada_at, 'anulada_por', v.anulada_por,
             'descuento', v.descuento, 'cupon', v.cupon, 'consumo_socio', v.consumo_socio,
             'por_confirmar', v.verificacion = 'pendiente' and es_socio(),
             'items', (select json_agg(json_build_object('nombre', i.nombre, 'cantidad', i.cantidad,
                                                         'precio_unit', i.precio_unit, 'subtotal', i.subtotal))
                         from public.venta_items i where i.venta_id = v.id))
             || estado_correccion('cobro', v.vendido_por, v.metodo, v.verificacion, v.creado_at, v.anulada_at is not null)
           order by v.creado_at desc)
      from public.ventas v
     where (v.creado_at at time zone 'America/Argentina/Buenos_Aires')::date = p_fecha), '[]');
end $$;

-- 3) Transferencias por confirmar y corrección ---------------------------------------------------------------
-- Para buscar en Cambios si un cobro fue corregido.
create index if not exists cambios_registro_idx on public.cambios (tabla, registro);

-- Lista para los socios (Caja y gastos → Transferencias por confirmar).
-- Si le corrigieron el monto o el medio, monto_antes y metodo_antes dicen cómo estaba antes de la última corrección.
create or replace function public.admin_transferencias_por_confirmar() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(json_build_object(
            'tipo', t.tipo, 'id', t.id, 'monto', t.monto, 'registro', t.registro,
            'registro_nombre', coalesce(nullif(a.nombre, ''), split_part(t.registro, '@', 1)),
            'creado_at', t.creado_at, 'nota', t.nota, 'detalle', t.detalle,
            'corregido', k.id is not null,
            'monto_antes', case when k.id is not null then coalesce((k.detalle #>> '{monto,antes}')::int, t.monto) end,
            'metodo_antes', case when k.id is not null then coalesce(k.detalle #>> '{metodo,antes}', 'transferencia') end)
          order by t.creado_at)
    from public.v_transferencias_pendientes t
    left join public.admins a on a.email = t.registro
    left join lateral (
      select c.id, c.detalle from public.cambios c
       where c.tabla = case t.tipo when 'turno' then 'pagos' when 'venta' then 'ventas' else 'senas_fijos' end
         and c.registro = t.id::text and c.operacion = 'cambio'
         and (c.detalle ? 'monto' or c.detalle ? 'metodo')
       order by c.id desc limit 1) k on true), '[]');
end $$;

-- Un socio confirma (p_llego = true) o rechaza (false) una transferencia pendiente.
-- p_monto = el monto que vio en pantalla: si mientras tanto lo corrigieron, no se confirma ni se rechaza.
-- Rechazar anula el registro: el turno vuelve a deber esa plata · la venta se anula y devuelve el stock ·
-- la seña del fijo deja de contar.
drop function if exists public.admin_verificar_transferencia(text, uuid, boolean);
create or replace function public.admin_verificar_transferencia(p_tipo text, p_id uuid, p_llego boolean, p_monto int default null)
returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio(); v_estado text := case when p_llego then 'confirmada' else 'rechazada' end;
        v_reserva uuid; v_monto int;
begin
  if p_llego is null then raise exception 'Elegí si llegó o no.'; end if;
  if p_monto is null then raise exception 'Actualizá la página y volvé a intentar.'; end if; -- pantalla vieja abierta
  -- Bloquea la fila: si la están corrigiendo, espera y lee el monto nuevo.
  if p_tipo = 'turno' then
    select monto, reserva_id into v_monto, v_reserva from public.pagos
     where id = p_id and verificacion = 'pendiente' and anulado_at is null for update;
  elsif p_tipo = 'venta' then
    select total into v_monto from public.ventas
     where id = p_id and verificacion = 'pendiente' and anulada_at is null for update;
  elsif p_tipo = 'sena_fijo' then
    select monto into v_monto from public.senas_fijos
     where id = p_id and verificacion = 'pendiente' and anulado_at is null for update;
  else
    raise exception 'Tipo de transferencia inválido.';
  end if;
  if v_monto is null then raise exception 'Esa transferencia ya no está pendiente.'; end if;
  if v_monto <> p_monto then
    raise exception 'Corrigieron el monto: era % y ahora es %. Actualizá la lista y volvé a revisarla.', '$' || p_monto, '$' || v_monto;
  end if;

  if p_tipo = 'turno' then
    update public.pagos set verificacion = v_estado, verificada_por = v_email, verificada_at = now() where id = p_id;
    if not p_llego then
      update public.pagos set anulado_at = now(), anulado_por = v_email where id = p_id;
      perform recalcular_cobrado(v_reserva);
    end if;
  elsif p_tipo = 'venta' then
    update public.ventas set verificacion = v_estado, verificada_por = v_email, verificada_at = now() where id = p_id;
    if not p_llego then perform admin_anular_venta(p_id); end if;
  else
    update public.senas_fijos set verificacion = v_estado, verificada_por = v_email, verificada_at = now(),
                                  anulado_at = case when p_llego then null else now() end,
                                  anulado_por = case when p_llego then null else v_email end
     where id = p_id;
  end if;
end $$;

-- Corregir un cobro mal cargado. p_tipo: turno | venta | sena_fijo.
--   Cobros de turnos y señas de fijos: monto, medio y nota. Ventas: medio y nota (el total sale de los productos).
--   Quién puede y hasta cuándo: motivo_no_corregir (sobre los datos anteriores al cambio).
--   No cambia la fecha ni quién lo cobró. p_nota null = dejar la nota como está. Queda en Cambios.
create or replace function public.admin_corregir_cobro(p_tipo text, p_id uuid, p_monto int, p_metodo text, p_nota text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_quien text; v_metodo text; v_verif text; v_creado timestamptz; v_monto int; v_nota text;
  v_clase text; v_anulado boolean; v_consumo boolean := false; v_padre uuid;
  v_motivo text;
  v_verif_nueva text;
  v_nota_nueva text;
  v_baja_caja boolean;
begin
  perform exigir_admin();

  -- 1) Bloquea la fila: si un socio la está confirmando, espera y lee cómo quedó.
  if p_tipo = 'turno' then
    select cobrado_por, metodo, verificacion, creado_at, monto, nota, case when monto < 0 then 'devolucion' else 'cobro' end,
           anulado_at is not null, reserva_id
      into v_quien, v_metodo, v_verif, v_creado, v_monto, v_nota, v_clase, v_anulado, v_padre
      from public.pagos where id = p_id for update;
  elsif p_tipo = 'venta' then
    select vendido_por, metodo, verificacion, creado_at, total, nota, 'cobro', anulada_at is not null, consumo_socio
      into v_quien, v_metodo, v_verif, v_creado, v_monto, v_nota, v_clase, v_anulado, v_consumo
      from public.ventas where id = p_id for update;
  elsif p_tipo = 'sena_fijo' then
    select quien, metodo, verificacion, creado_at, monto, nota, tipo, anulado_at is not null, turno_fijo_id
      into v_quien, v_metodo, v_verif, v_creado, v_monto, v_nota, v_clase, v_anulado, v_padre
      from public.senas_fijos where id = p_id for update;
  else
    raise exception 'Tipo de cobro inválido.';
  end if;
  if v_clase is null then raise exception 'No encontramos ese cobro.'; end if;

  -- 2) ¿Puede? (con el medio y el estado de antes)
  v_motivo := motivo_no_corregir(v_clase, v_quien, v_metodo, v_verif, v_creado, v_anulado);
  if v_motivo is not null then raise exception '%', v_motivo; end if;

  -- 3) Controla los datos nuevos. "Otro" (cobros viejos) sólo se puede dejar como estaba.
  if p_metodo is null or (p_metodo not in ('efectivo', 'transferencia') and p_metodo <> v_metodo) then
    raise exception 'Elegí efectivo o transferencia.';
  end if;
  if p_tipo = 'venta' then
    if p_monto is not null and p_monto <> v_monto then
      raise exception 'El total de una venta sale de los productos: no se puede corregir.';
    end if;
    if v_consumo and p_metodo = 'efectivo' then raise exception 'Los consumos de socio no se pagan en efectivo.'; end if;
    p_monto := v_monto;
  elsif coalesce(p_monto, 0) <= 0 then
    raise exception 'Poné un monto mayor a 0.';
  end if;
  v_nota_nueva := coalesce(trim(p_nota), v_nota);

  -- 4) Si cambia el medio, se recalcula si falta que un socio confirme. Cuenta quién lo cobró, no quién lo corrige.
  v_verif_nueva := case
    when p_metodo = v_metodo then v_verif
    when p_metodo = 'transferencia' and not exists (select 1 from public.admins where email = v_quien and rol = 'socio') then 'pendiente'
    else 'no_aplica' end;

  -- Dos correcciones a la vez de la misma persona, reserva o turno fijo: de a una (abajo se miran los totales).
  perform pg_advisory_xact_lock(hashtext('caja:' || v_quien));
  if p_tipo = 'turno' then perform 1 from public.reservas where id = v_padre for update; end if;
  if p_tipo = 'sena_fijo' then perform 1 from public.turnos_fijos where id = v_padre for update; end if;

  -- 5) Guarda. (El registro en Cambios lo hace el trigger.)
  if p_tipo = 'turno' then
    update public.pagos set monto = p_monto, metodo = p_metodo, nota = v_nota_nueva, verificacion = v_verif_nueva where id = p_id;
    perform recalcular_cobrado(v_padre);
    if p_monto < v_monto and (select cobrado from public.reservas where id = v_padre) < 0 then
      raise exception 'No se puede bajar tanto: de esa reserva ya se devolvió más plata.';
    end if;
  elsif p_tipo = 'venta' then
    update public.ventas set metodo = p_metodo, nota = v_nota_nueva, verificacion = v_verif_nueva where id = p_id;
  else
    update public.senas_fijos set monto = p_monto, metodo = p_metodo, nota = v_nota_nueva, verificacion = v_verif_nueva where id = p_id;
    if p_monto < v_monto and sena_fijo_saldo(v_padre) < 0 then
      raise exception 'No se puede bajar tanto: de esa seña ya se usó o se devolvió más plata.';
    end if;
  end if;

  -- 6) Efectivo ya rendido: si la corrección le saca efectivo a la caja, lo que queda tiene que cubrir las
  --    rendiciones pendientes. Un socio sí puede (la diferencia queda a la vista en Caja).
  v_baja_caja := (case when p_metodo = 'efectivo' then p_monto else 0 end) < (case when v_metodo = 'efectivo' then v_monto else 0 end);
  if v_baja_caja and not es_socio()
     and (select coalesce(sum(c.monto), 0) from public.v_caja c where c.persona = v_quien)
       < (select coalesce(sum(l.monto), 0) from public.liquidaciones l
           where l.persona = v_quien and l.estado = 'pendiente' and l.anulado_at is null) then
    raise exception 'Ese efectivo ya lo rendiste. Pedile a un socio que lo corrija.';
  end if;
end $$;

grant execute on function public.admin_transferencias_por_confirmar(), public.admin_verificar_transferencia(text, uuid, boolean, int),
  public.admin_corregir_cobro(text, uuid, int, text, text) to authenticated;
revoke execute on function public.admin_transferencias_por_confirmar(), public.admin_verificar_transferencia(text, uuid, boolean, int),
  public.admin_corregir_cobro(text, uuid, int, text, text) from public, anon;
