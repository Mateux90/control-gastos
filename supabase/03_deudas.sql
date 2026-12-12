-- =====================================================================
-- 03 - Deudas e hipotecas con cuotas mensuales
-- Ejecutar DESPUÉS de 02_gastos_fijos.sql. Se puede volver a ejecutar.
--
-- Cómo funciona:
--   * Cada deuda genera su cuota del mes en "pagos" (como los gastos fijos),
--     así aparece en el calendario y se resta del dinero libre.
--   * Al tocar «Pagar» se registra el gasto y sube cuotas_pagadas.
--   * Cuando se pagan todas las cuotas, deja de generar pagos.
-- =====================================================================

-- ---------- Columnas nuevas ----------
-- cuotas_previas: cuotas que ya estaban pagadas antes de usar la app.
alter table public.deudas add column if not exists cuotas_previas integer not null default 0 check (cuotas_previas >= 0);
-- mes_inicio: primer mes en que la app genera la cuota.
alter table public.deudas add column if not exists mes_inicio date not null default date_trunc('month', now())::date;

alter table public.pagos add column if not exists deuda_id uuid references public.deudas(id) on delete set null;
create unique index if not exists pagos_deuda_mes_uq on public.pagos (deuda_id, mes);

-- ---------- Generar los pagos del mes (gastos fijos + cuotas de deudas) ----------
create or replace function public.generar_pagos_mes(p_hogar uuid, p_mes date)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  inicio date := date_trunc('month', p_mes)::date;
  ultimo integer := extract(day from (date_trunc('month', p_mes) + interval '1 month - 1 day'))::integer;
begin
  if not public.es_miembro(p_hogar) then
    raise exception 'No tienes acceso a este hogar';
  end if;

  -- Gastos fijos
  insert into public.pagos (hogar_id, descripcion, monto, moneda, fecha_venc, pagado, recurrente, fijo_id, mes, creado_por)
  select f.hogar_id, f.descripcion, f.monto, f.moneda,
         inicio + (least(f.dia_pago, ultimo) - 1),
         false, true, f.id, inicio, f.creado_por
  from public.fijos f
  where f.hogar_id = p_hogar
    and f.activo
    and date_trunc('month', f.creado_en)::date <= inicio
  on conflict (fijo_id, mes) do nothing;

  -- Cuotas de deudas: la cuota número N toca en el mes (mes_inicio + N - previas - 1).
  insert into public.pagos (hogar_id, descripcion, monto, moneda, fecha_venc, pagado, recurrente, deuda_id, mes, creado_por)
  select d.hogar_id,
         d.nombre || ' (cuota ' || c.numero || ' de ' || d.cuotas_totales || ')',
         d.cuota, d.moneda,
         inicio + (least(d.dia_pago, ultimo) - 1),
         false, true, d.id, inicio, d.creado_por
  from public.deudas d
  cross join lateral (
    select d.cuotas_previas + 1 +
           ((extract(year from inicio) - extract(year from d.mes_inicio)) * 12
            + extract(month from inicio) - extract(month from d.mes_inicio))::integer as numero
  ) c
  where d.hogar_id = p_hogar
    and d.mes_inicio <= inicio
    and c.numero <= d.cuotas_totales
  on conflict (deuda_id, mes) do nothing;
end $$;

-- ---------- Después de crear o editar una deuda ----------
create or replace function public.sincronizar_deuda(p_deuda uuid, p_mes_actual date)
returns void
language plpgsql security definer set search_path = ''
as $$
declare h uuid;
begin
  select hogar_id into h from public.deudas where id = p_deuda;
  if h is null or not public.puede_editar(h) then
    raise exception 'No tienes permiso para editar deudas';
  end if;

  -- Rehace las cuotas pendientes desde este mes con los datos nuevos.
  delete from public.pagos
  where deuda_id = p_deuda and not pagado and mes >= date_trunc('month', p_mes_actual)::date;

  -- cuotas_pagadas = las de antes + las pagadas en la app (sin pasar del total).
  update public.deudas d
  set cuotas_pagadas = least(d.cuotas_totales,
        d.cuotas_previas + (select count(*) from public.pagos p where p.deuda_id = d.id and p.pagado)::integer)
  where d.id = p_deuda;

  perform public.generar_pagos_mes(h, p_mes_actual);
end $$;

-- ---------- Eliminar una deuda ----------
create or replace function public.eliminar_deuda(p_deuda uuid, p_mes_actual date)
returns void
language plpgsql security definer set search_path = ''
as $$
declare h uuid;
begin
  select hogar_id into h from public.deudas where id = p_deuda;
  if h is null or not public.es_admin(h) then
    raise exception 'Solo el administrador puede eliminar deudas';
  end if;

  delete from public.pagos
  where deuda_id = p_deuda and not pagado and mes >= date_trunc('month', p_mes_actual)::date;

  delete from public.deudas where id = p_deuda;
end $$;

-- ---------- Marcar como pagado (gastos fijos y cuotas) ----------
create or replace function public.marcar_pagado(p_pago uuid, p_fecha date)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  p public.pagos;
  cat text;
  mov uuid;
begin
  select * into p from public.pagos where id = p_pago for update;
  if p.id is null or not public.puede_editar(p.hogar_id) then
    raise exception 'No tienes permiso para marcar pagos';
  end if;
  if p.pagado then return; end if;
  if p_fecha is null then raise exception 'Fecha no válida'; end if;

  if p.deuda_id is not null then
    cat := 'Deudas';
  else
    select categoria into cat from public.fijos where id = p.fijo_id;
  end if;

  insert into public.movimientos (hogar_id, tipo, clase, categoria, monto, moneda, fecha, nota, creado_por)
  values (p.hogar_id, 'egreso', 'fijo', coalesce(cat, p.descripcion), p.monto, p.moneda, p_fecha, p.descripcion, auth.uid())
  returning id into mov;

  update public.pagos set pagado = true, movimiento_id = mov where id = p.id;

  if p.deuda_id is not null then
    update public.deudas set cuotas_pagadas = least(cuotas_totales, cuotas_pagadas + 1) where id = p.deuda_id;
  end if;
end $$;

-- ---------- Deshacer un pago ----------
create or replace function public.desmarcar_pagado(p_pago uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare p public.pagos;
begin
  select * into p from public.pagos where id = p_pago for update;
  if p.id is null or not public.puede_editar(p.hogar_id) then
    raise exception 'No tienes permiso para cambiar pagos';
  end if;
  if not p.pagado then return; end if;

  update public.pagos set pagado = false, movimiento_id = null where id = p.id;
  if p.movimiento_id is not null then
    delete from public.movimientos where id = p.movimiento_id;
  end if;
  if p.deuda_id is not null then
    update public.deudas set cuotas_pagadas = greatest(cuotas_previas, cuotas_pagadas - 1) where id = p.deuda_id;
  end if;
end $$;

-- ---------- Permisos ----------
revoke all on function public.sincronizar_deuda(uuid, date) from public, anon;
revoke all on function public.eliminar_deuda(uuid, date)    from public, anon;
grant execute on function public.sincronizar_deuda(uuid, date) to authenticated;
grant execute on function public.eliminar_deuda(uuid, date)    to authenticated;
