-- Cuentas de los socios: saldar lo que cada socio cargó "a su cuenta" en el buffet (consumos al costo).
--   · Cargado = ventas con metodo 'cuenta_socio' de su cupón al costo, sin anular.
--   · Pagos (tabla pagos_cuenta_socio): por transferencia a la cuenta del club, o compensando con lo que el club
--     le debe reintegrar (gastos de su bolsillo). Nunca en efectivo, como los consumos.
--   · Saldo = cargado − pagos sin anular. Una compensación también baja lo que el club le debe (saldo_reintegro).
--   · Sólo socios (exigir_socio). Todo queda en Cambios. Anular un pago lo vuelve a dejar como deuda.
-- Idempotente.

-- 1) Tabla -------------------------------------------------------------------------------------------------
create table if not exists public.pagos_cuenta_socio (
  id          uuid primary key default gen_random_uuid(),
  socio       text not null,                      -- email del socio que paga
  monto       int  not null check (monto > 0),
  medio       text not null check (medio in ('transferencia', 'compensacion')),
  nota        text not null default '',
  creado_por  text not null default '',
  creado_at   timestamptz not null default now(),
  anulado_at  timestamptz,
  anulado_por text
);
create index if not exists pagos_cuenta_socio_socio_idx on public.pagos_cuenta_socio (socio);

revoke all on public.pagos_cuenta_socio from anon;
alter table public.pagos_cuenta_socio enable row level security;
drop policy if exists socios_todo on public.pagos_cuenta_socio;
create policy socios_todo on public.pagos_cuenta_socio for all to authenticated using (public.es_socio()) with check (public.es_socio());
drop trigger if exists registrar_cambio on public.pagos_cuenta_socio;
create trigger registrar_cambio after insert or update or delete on public.pagos_cuenta_socio
  for each row execute function public.registrar_cambio();

-- 2) Saldos ------------------------------------------------------------------------------------------------
-- Lo cargado a la cuenta de un socio (consumos al costo con "a mi cuenta", sin anular).
create or replace function public.cargado_cuenta_socio(p_socio text) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(v.total), 0)::int
    from public.cupon_usos u
    join public.ventas v on v.id = u.venta_id
   where u.persona = p_socio and v.metodo = 'cuenta_socio' and v.anulada_at is null and u.anulado_at is null
$$;

-- Lo que debe un socio: cargado − pagos sin anular (negativo = saldo a favor, p. ej. si se anuló una venta ya pagada).
create or replace function public.saldo_cuenta_socio(p_socio text) returns int
language sql stable security definer set search_path = public as $$
  select cargado_cuenta_socio(p_socio)
       - coalesce((select sum(monto) from public.pagos_cuenta_socio where socio = p_socio and anulado_at is null), 0)::int
$$;

-- Lo que el club le debe a una persona: gastos de su bolsillo − reintegros − compensaciones con su cuenta (sin anulados).
create or replace function public.saldo_reintegro(p_persona text) returns int
language sql stable security definer set search_path = public as $$
  select (coalesce((select sum(monto) from public.gastos
                     where medio = 'bolsillo' and pagado_por = p_persona and anulado_at is null), 0)
        - coalesce((select sum(monto) from public.reintegros where persona = p_persona and anulado_at is null), 0)
        - coalesce((select sum(monto) from public.pagos_cuenta_socio
                     where socio = p_persona and medio = 'compensacion' and anulado_at is null), 0))::int
$$;

-- 3) A reintegrar: las compensaciones cuentan como reintegradas y aparecen en el historial (se anulan desde la cuenta).
create or replace function public.admin_reintegros() returns json
language plpgsql stable security definer set search_path = public as $$
declare v_email text := exigir_admin(); v_socio boolean := es_socio();
begin
  return json_build_object(
    'pendientes', coalesce((select json_agg(json_build_object('persona', x.persona, 'nombre', coalesce(a.nombre, ''),
                     'gastado', x.gastado, 'reintegrado', x.gastado - x.saldo, 'saldo', x.saldo,
                     'gastos', (select json_agg(json_build_object('id', g.id, 'fecha', g.fecha, 'concepto', g.concepto, 'monto', g.monto)
                                                order by g.fecha desc)
                                  from public.gastos g where g.medio = 'bolsillo' and g.pagado_por = x.persona and g.anulado_at is null))
                   order by x.saldo desc)
      from (select p persona,
                   coalesce((select sum(monto) from public.gastos where medio = 'bolsillo' and pagado_por = p and anulado_at is null), 0)::int gastado,
                   saldo_reintegro(p) saldo
              from (select distinct pagado_por p from public.gastos where medio = 'bolsillo') q) x
      left join public.admins a on a.email = x.persona
     where x.saldo > 0 and (v_socio or x.persona = v_email)), '[]'),
    'historial', coalesce((select json_agg(json_build_object('id', r.id, 'persona', r.persona, 'nombre', coalesce(a.nombre, ''),
                     'monto', r.monto, 'medio', r.medio, 'caja_de', r.caja_de, 'caja_nombre', coalesce(b.nombre, ''), 'nota', r.nota,
                     'creado_por', r.creado_por, 'creado_at', r.creado_at, 'anulado_at', r.anulado_at, 'anulado_por', r.anulado_por)
                   order by r.creado_at desc)
      from (select * from (
              select id, persona, monto, medio, caja_de, nota, creado_por, creado_at, anulado_at, anulado_por from public.reintegros
              union all
              select id, socio, monto, 'compensacion', '', nota, creado_por, creado_at, anulado_at, anulado_por
                from public.pagos_cuenta_socio where medio = 'compensacion') t
             where v_socio or t.persona = v_email order by t.creado_at desc limit 200) r
      left join public.admins a on a.email = r.persona
      left join public.admins b on b.email = r.caja_de), '[]'));
end $$;

-- 4) Cuentas de los socios (sólo socios) ------------------------------------------------------------------
-- Una fila por socio con movimientos: cargado, pagado, saldo, lo que el club le debe (para compensar) y sus
-- movimientos (cargos y pagos, del más nuevo al más viejo). Más el historial de pagos.
create or replace function public.admin_cuentas_socios() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_socio();
  return json_build_object(
    'cuentas', coalesce((select json_agg(json_build_object(
                   'socio', s.email, 'nombre', coalesce(nullif(s.nombre, ''), split_part(s.email, '@', 1)),
                   'cargado', cargado_cuenta_socio(s.email),
                   'pagado', cargado_cuenta_socio(s.email) - saldo_cuenta_socio(s.email),
                   'saldo', saldo_cuenta_socio(s.email),
                   'a_reintegrar', greatest(saldo_reintegro(s.email), 0),
                   'movimientos', (select json_agg(m order by m.fecha desc) from (
                       select v.creado_at fecha, 'cargo' tipo, v.total monto, u.codigo detalle, v.id
                         from public.cupon_usos u join public.ventas v on v.id = u.venta_id
                        where u.persona = s.email and v.metodo = 'cuenta_socio' and v.anulada_at is null and u.anulado_at is null
                       union all
                       select p.creado_at, 'pago', p.monto, p.medio, p.id
                         from public.pagos_cuenta_socio p where p.socio = s.email and p.anulado_at is null) m))
                 order by saldo_cuenta_socio(s.email) desc, s.nombre)
      from public.admins s
     where s.rol = 'socio'
       and (cargado_cuenta_socio(s.email) > 0 or exists (select 1 from public.pagos_cuenta_socio p where p.socio = s.email))), '[]'),
    'pagos', coalesce((select json_agg(json_build_object('id', p.id, 'socio', p.socio,
                   'nombre', coalesce(nullif(a.nombre, ''), split_part(p.socio, '@', 1)), 'monto', p.monto, 'medio', p.medio,
                   'nota', p.nota, 'creado_por', p.creado_por, 'creado_at', p.creado_at, 'anulado_at', p.anulado_at,
                   'anulado_por', p.anulado_por) order by p.creado_at desc)
      from (select * from public.pagos_cuenta_socio order by creado_at desc limit 200) p
      left join public.admins a on a.email = p.socio), '[]'));
end $$;

-- Registra un pago de la cuenta de un socio (cualquier socio puede registrarlo, a nombre de cualquier socio).
--   transferencia: llegó a la cuenta del club · compensacion: se descuenta de lo que el club le debe reintegrar.
-- No más que lo que debe (ni, al compensar, más que lo que el club le debe).
create or replace function public.admin_pagar_cuenta_socio(p_socio text, p_monto int, p_medio text, p_nota text default '')
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_email text := exigir_socio();
  v_socio text := lower(trim(coalesce(p_socio, '')));
  v_saldo int;
  v_id uuid;
begin
  if not exists (select 1 from public.admins where email = v_socio and rol = 'socio') then
    raise exception 'Elegí el socio.';
  end if;
  -- Mismo candado que los reintegros: la compensación toca las dos cuentas.
  perform pg_advisory_xact_lock(hashtext('reintegro:' || v_socio));
  v_saldo := saldo_cuenta_socio(v_socio);
  if coalesce(p_monto, 0) <= 0 then raise exception 'Poné un monto mayor a 0.'; end if;
  if v_saldo <= 0 then raise exception 'Ese socio no debe nada en su cuenta.'; end if;
  if p_monto > v_saldo then raise exception 'Debe % : no se puede pagar más.', '$' || v_saldo; end if;
  if p_medio is null or p_medio not in ('transferencia', 'compensacion') then
    raise exception 'Elegí cómo paga: transferencia o compensar con lo que el club le debe (en efectivo, no).';
  end if;
  if p_medio = 'compensacion' and p_monto > saldo_reintegro(v_socio) then
    raise exception 'El club le debe % : no se puede compensar más.', '$' || greatest(saldo_reintegro(v_socio), 0);
  end if;
  insert into public.pagos_cuenta_socio (socio, monto, medio, nota, creado_por)
  values (v_socio, p_monto, p_medio, coalesce(trim(p_nota), ''), v_email)
  returning id into v_id;
  return v_id;
end $$;

-- Anula un pago (sólo socios): vuelve a quedar como deuda; si era una compensación, el club le vuelve a deber eso.
create or replace function public.admin_anular_pago_cuenta_socio(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  update public.pagos_cuenta_socio set anulado_at = now(), anulado_por = v_email where id = p_id and anulado_at is null;
  if not found then raise exception 'Ese pago ya estaba anulado.'; end if;
end $$;

-- Lo que debe el socio que está usando la web (para mostrarlo en Vender, modo al costo).
create or replace function public.mi_cuenta_socio() returns int
language plpgsql stable security definer set search_path = public as $$
declare v_email text := exigir_socio();
begin
  return saldo_cuenta_socio(v_email);
end $$;

-- 5) Permisos ------------------------------------------------------------------------------------------------
grant execute on function public.admin_cuentas_socios(), public.admin_pagar_cuenta_socio(text, int, text, text),
  public.admin_anular_pago_cuenta_socio(uuid), public.mi_cuenta_socio(), public.admin_reintegros() to authenticated;
revoke execute on function public.admin_cuentas_socios(), public.admin_pagar_cuenta_socio(text, int, text, text),
  public.admin_anular_pago_cuenta_socio(uuid), public.mi_cuenta_socio(), public.admin_reintegros() from public, anon;
revoke execute on function public.cargado_cuenta_socio(text), public.saldo_cuenta_socio(text), public.saldo_reintegro(text)
  from public, anon, authenticated;
