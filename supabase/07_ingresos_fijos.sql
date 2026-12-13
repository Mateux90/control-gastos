-- =====================================================================
-- 07 - Ingresos fijos (sueldo, pensión, alquiler cobrado…)
-- Ejecutar DESPUÉS de 06_fijos_semanales.sql. Se puede volver a ejecutar.
--
-- Funcionan igual que los gastos fijos: cada mes (o cada semana) aparecen
-- en el calendario y, al tocar «Cobrado», se registran como ingreso.
-- =====================================================================

alter table public.fijos add column if not exists tipo text not null default 'gasto';
alter table public.fijos drop constraint if exists fijos_tipo_check;
alter table public.fijos add constraint fijos_tipo_check check (tipo in ('gasto', 'ingreso'));

alter table public.pagos add column if not exists tipo text not null default 'gasto';
alter table public.pagos drop constraint if exists pagos_tipo_check;
alter table public.pagos add constraint pagos_tipo_check check (tipo in ('gasto', 'ingreso'));

-- ---------- Generar los pagos/cobros del mes ----------
create or replace function public.generar_pagos_mes(p_hogar uuid, p_mes date)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  inicio date := date_trunc('month', p_mes)::date;
  fin    date := (date_trunc('month', p_mes) + interval '1 month - 1 day')::date;
  ultimo integer := extract(day from (date_trunc('month', p_mes) + interval '1 month - 1 day'))::integer;
begin
  if not public.es_miembro(p_hogar) then
    raise exception 'No tienes acceso a este hogar';
  end if;

  -- Fijos MENSUALES (gastos e ingresos): uno por mes.
  insert into public.pagos (hogar_id, descripcion, monto, moneda, fecha_venc, pagado, recurrente, fijo_id, mes, creado_por, tipo)
  select f.hogar_id, f.descripcion, f.monto, f.moneda,
         inicio + (least(f.dia_pago, ultimo) - 1),
         false, true, f.id, inicio, f.creado_por, f.tipo
  from public.fijos f
  where f.hogar_id = p_hogar
    and f.activo
    and f.frecuencia = 'mensual'
    and date_trunc('month', f.creado_en)::date <= inicio
    and not exists (select 1 from public.pagos p where p.fijo_id = f.id and p.mes = inicio)
  on conflict (fijo_id, fecha_venc) do nothing;

  -- Fijos SEMANALES (gastos e ingresos): uno por semana, desde el día en que se creó.
  insert into public.pagos (hogar_id, descripcion, monto, moneda, fecha_venc, pagado, recurrente, fijo_id, mes, creado_por, tipo)
  select f.hogar_id, f.descripcion, f.monto, f.moneda,
         d::date, false, true, f.id, inicio, f.creado_por, f.tipo
  from public.fijos f
  cross join generate_series(inicio, fin, interval '1 day') as d
  where f.hogar_id = p_hogar
    and f.activo
    and f.frecuencia = 'semanal'
    and extract(isodow from d) = f.dia_semana
    and d::date >= (f.creado_en at time zone 'America/Lima')::date
  on conflict (fijo_id, fecha_venc) do nothing;

  -- Cuotas de deudas (siempre son gastos)
  insert into public.pagos (hogar_id, descripcion, monto, moneda, fecha_venc, pagado, recurrente, deuda_id, mes, creado_por, tipo)
  select d.hogar_id,
         d.nombre || ' (cuota ' || c.numero || ' de ' || d.cuotas_totales || ')',
         d.cuota, d.moneda,
         inicio + (least(d.dia_pago, ultimo) - 1),
         false, true, d.id, inicio, d.creado_por, 'gasto'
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

-- ---------- Marcar como pagado / cobrado ----------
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

  if p.tipo = 'ingreso' then
    -- Ingreso fijo cobrado: se registra como ingreso (la fuente es su nombre).
    insert into public.movimientos (hogar_id, tipo, clase, categoria, fuente, monto, moneda, fecha, nota, creado_por)
    values (p.hogar_id, 'ingreso', null, 'Ingreso', left(p.descripcion, 80), p.monto, p.moneda, p_fecha, 'Ingreso fijo', auth.uid())
    returning id into mov;
  else
    if p.deuda_id is not null then
      cat := 'Deudas';
    else
      select categoria into cat from public.fijos where id = p.fijo_id;
    end if;

    insert into public.movimientos (hogar_id, tipo, clase, categoria, monto, moneda, fecha, nota, creado_por)
    values (p.hogar_id, 'egreso', 'fijo', coalesce(cat, p.descripcion), p.monto, p.moneda, p_fecha, p.descripcion, auth.uid())
    returning id into mov;
  end if;

  update public.pagos set pagado = true, movimiento_id = mov where id = p.id;

  if p.deuda_id is not null then
    update public.deudas set cuotas_pagadas = least(cuotas_totales, cuotas_pagadas + 1) where id = p.deuda_id;
  end if;
end $$;
