-- Rendir el efectivo a la cuenta del club o a un socio, con confirmación. Idempotente.

-- Rendición del efectivo: a la cuenta del club o a un socio; queda pendiente hasta que un socio la confirma.
alter table public.liquidaciones add column if not exists destino text not null default 'cuenta';
alter table public.liquidaciones add column if not exists estado text not null default 'confirmada';
alter table public.liquidaciones add column if not exists confirmado_por text;
alter table public.liquidaciones add column if not exists confirmado_at timestamptz;
alter table public.liquidaciones add column if not exists creado_por text not null default '';
alter table public.liquidaciones drop constraint if exists liquidaciones_destino_check;
alter table public.liquidaciones add constraint liquidaciones_destino_check check (destino in ('cuenta', 'socio'));
alter table public.liquidaciones drop constraint if exists liquidaciones_estado_check;
alter table public.liquidaciones add constraint liquidaciones_estado_check check (estado in ('pendiente', 'confirmada'));

create or replace view public.v_caja as
select p.cobrado_por as persona, p.monto, p.creado_at as fecha,
       case when p.monto > 0 then 'cobro_turno' else 'devolucion' end as concepto, p.id::text as ref
  from public.pagos p where p.metodo = 'efectivo' and p.anulado_at is null and p.cobrado_por <> ''
union all
select v.vendido_por, v.total, v.creado_at, 'venta', v.id::text
  from public.ventas v where v.metodo = 'efectivo' and v.anulada_at is null and v.total > 0
union all
select g.pagado_por, -g.monto, g.creado_at, 'gasto', g.id::text
  from public.gastos g where g.medio = 'caja' and g.anulado_at is null and g.pagado_por <> ''
union all
select l.persona, -l.monto, coalesce(l.confirmado_at, l.creado_at), 'liquidacion', l.id::text
  from public.liquidaciones l where l.anulado_at is null and l.estado = 'confirmada'
union all
-- Efectivo que un socio recibió de otro: pasa a su caja (después lo rinde a la cuenta).
select l.recibido_por, l.monto, coalesce(l.confirmado_at, l.creado_at), 'recibido', l.id::text
  from public.liquidaciones l where l.anulado_at is null and l.estado = 'confirmada' and l.destino = 'socio'
union all
select sf.quien, case when sf.tipo = 'cobro' then sf.monto else -sf.monto end, sf.creado_at, 'sena_fijo', sf.id::text
  from public.senas_fijos sf
 where sf.metodo = 'efectivo' and sf.tipo in ('cobro', 'devolucion') and sf.anulado_at is null and sf.quien <> '';

revoke all on public.v_caja from anon, authenticated;

create or replace function public.est_caja() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(json_build_object(
            'persona', x.persona, 'nombre', coalesce(a.nombre, ''), 'rol', coalesce(a.rol, ''),
            'cobros_turnos', x.cobros, 'ventas', x.ventas, 'devoluciones', x.devoluciones,
            'gastos', x.gastos, 'liquidado', x.liquidado, 'senas_fijos', x.senas_fijos, 'recibido', x.recibido, 'saldo', x.saldo,
            'pendiente_confirmar', coalesce((select sum(l.monto) from public.liquidaciones l
                                              where l.persona = x.persona and l.estado = 'pendiente' and l.anulado_at is null), 0),
            'ultima_liquidacion', (select max(creado_at) from public.liquidaciones l where l.persona = x.persona and l.anulado_at is null))
          order by x.saldo desc)
    from (select persona,
                 coalesce(sum(monto) filter (where concepto = 'cobro_turno'), 0) cobros,
                 coalesce(sum(monto) filter (where concepto = 'venta'), 0) ventas,
                 coalesce(-sum(monto) filter (where concepto = 'devolucion'), 0) devoluciones,
                 coalesce(-sum(monto) filter (where concepto = 'gasto'), 0) gastos,
                 coalesce(-sum(monto) filter (where concepto = 'liquidacion'), 0) liquidado,
                 coalesce(sum(monto) filter (where concepto = 'sena_fijo'), 0) senas_fijos,
                 coalesce(sum(monto) filter (where concepto = 'recibido'), 0) recibido,
                 sum(monto) saldo
            from v_caja group by persona) x
    left join public.admins a on a.email = x.persona), '[]');
end $$;

create or replace function public.admin_liquidar(p_persona text, p_monto int, p_nota text default '') returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  if coalesce(p_monto, 0) <= 0 then raise exception 'Poné un monto mayor a 0.'; end if;
  if lower(trim(p_persona)) = v_email then raise exception 'Para tu propio efectivo usá "Rendir" (arriba del panel).'; end if;
  -- El socio que lo registra recibió el efectivo: pasa a su caja hasta que lo rinda a la cuenta.
  insert into public.liquidaciones (persona, monto, recibido_por, nota, destino, estado, confirmado_por, confirmado_at, creado_por)
  values (lower(trim(p_persona)), p_monto, v_email, coalesce(trim(p_nota), ''), 'socio', 'confirmada', v_email, now(), v_email);
end $$;

create or replace function public.admin_liquidaciones() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return coalesce((select json_agg(json_build_object('id', l.id, 'persona', l.persona, 'nombre', coalesce(a.nombre, ''),
            'monto', l.monto, 'recibido_por', l.recibido_por, 'recibido_nombre', coalesce(b.nombre, ''), 'nota', l.nota,
            'creado_at', l.creado_at, 'anulado_at', l.anulado_at, 'destino', l.destino, 'estado', l.estado,
            'confirmado_por', l.confirmado_por, 'confirmado_at', l.confirmado_at)
          order by l.creado_at desc)
    from (select * from public.liquidaciones order by (estado = 'pendiente' and anulado_at is null) desc, creado_at desc limit 50) l
    left join public.admins a on a.email = l.persona
    left join public.admins b on b.email = l.recibido_por), '[]');
end $$;

-- ---------------------------------------------------------------------
-- 18. RENDIR EL EFECTIVO
--     Quien cobró en efectivo lo rinde: lo transfiere a la cuenta del club o se lo da a un socio.
--     Queda pendiente hasta que un socio lo confirma (la rendición de un socio a la cuenta queda confirmada).
--     Recién confirmada baja de su caja; si fue a un socio, pasa a la caja de ese socio.
-- ---------------------------------------------------------------------
create or replace function public.rendir_efectivo(p_monto int, p_destino text, p_socio text default null, p_nota text default '')
returns json
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_admin();
  v_socio text := lower(trim(coalesce(p_socio, '')));
  v_estado text;
begin
  if coalesce(p_monto, 0) <= 0 then raise exception 'Poné un monto mayor a 0.'; end if;
  if p_destino not in ('cuenta', 'socio') then raise exception 'Elegí si lo transferiste a la cuenta o se lo diste a un socio.'; end if;
  if p_destino = 'socio' then
    if not exists (select 1 from public.admins where email = v_socio and rol = 'socio') then raise exception 'Elegí a qué socio se lo diste.'; end if;
    if v_socio = v_email then raise exception 'No podés rendirte a vos mismo.'; end if;
  end if;
  v_estado := case when p_destino = 'cuenta' and es_socio() then 'confirmada' else 'pendiente' end;
  insert into public.liquidaciones (persona, monto, destino, recibido_por, estado, confirmado_por, confirmado_at, creado_por, nota)
  values (v_email, p_monto, p_destino,
          case when p_destino = 'socio' then v_socio when v_estado = 'confirmada' then v_email else '' end,
          v_estado, case when v_estado = 'confirmada' then v_email end, case when v_estado = 'confirmada' then now() end,
          v_email, coalesce(trim(p_nota), ''));
  return json_build_object('estado', v_estado);
end $$;

-- Un socio confirma que llegó la transferencia (cualquier socio) o que recibió el efectivo (sólo ese socio).
create or replace function public.admin_confirmar_rendicion(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio(); l public.liquidaciones;
begin
  select * into l from public.liquidaciones where id = p_id and estado = 'pendiente' and anulado_at is null;
  if not found then raise exception 'Esa rendición ya no está pendiente.'; end if;
  if l.destino = 'socio' and l.recibido_por <> v_email then
    raise exception 'La tiene que confirmar quien recibió el efectivo (%).', l.recibido_por;
  end if;
  if l.destino = 'cuenta' and l.persona = v_email then raise exception 'Una rendición tuya la confirma otro socio.'; end if;
  update public.liquidaciones
     set estado = 'confirmada', confirmado_por = v_email, confirmado_at = now(),
         recibido_por = case when destino = 'cuenta' then v_email else recibido_por end
   where id = p_id;
end $$;

-- Rechazar (no llegó) o retirar (quien la hizo, mientras esté pendiente).
create or replace function public.admin_rechazar_rendicion(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_admin(); l public.liquidaciones;
begin
  select * into l from public.liquidaciones where id = p_id and estado = 'pendiente' and anulado_at is null;
  if not found then raise exception 'Esa rendición ya no está pendiente.'; end if;
  if not es_socio() and l.persona <> v_email then raise exception 'Esto lo puede hacer sólo un socio.'; end if;
  update public.liquidaciones set anulado_at = now(), anulado_por = v_email where id = p_id;
end $$;

-- Mi caja: efectivo en mano, rendiciones pendientes y los socios a quienes se puede rendir.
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
    'socios', coalesce((select json_agg(json_build_object('email', email, 'nombre', nombre) order by nombre)
                 from public.admins where rol = 'socio' and email <> v_email), '[]'));
end $$;

grant execute on function public.rendir_efectivo(int, text, text, text), public.admin_confirmar_rendicion(uuid),
  public.admin_rechazar_rendicion(uuid), public.mi_caja_detalle() to authenticated;
revoke execute on function public.rendir_efectivo(int, text, text, text), public.admin_confirmar_rendicion(uuid),
  public.admin_rechazar_rendicion(uuid), public.mi_caja_detalle() from public, anon;
