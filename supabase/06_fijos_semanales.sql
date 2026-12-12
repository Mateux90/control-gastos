-- =====================================================================
-- 06 - Gastos fijos semanales
-- Ejecutar DESPUÉS de 05_nombres.sql. Se puede volver a ejecutar.
--
--   * frecuencia = 'mensual' (como antes: un pago al mes en dia_pago)
--   * frecuencia = 'semanal' (un pago cada semana en dia_semana: 1 = lunes … 7 = domingo)
-- =====================================================================

alter table public.fijos add column if not exists frecuencia text not null default 'mensual';
alter table public.fijos add column if not exists dia_semana integer;

alter table public.fijos drop constraint if exists fijos_frecuencia_check;
alter table public.fijos add constraint fijos_frecuencia_check
  check (frecuencia in ('mensual', 'semanal'));

alter table public.fijos drop constraint if exists fijos_dia_semana_check;
alter table public.fijos add constraint fijos_dia_semana_check
  check (dia_semana is null or dia_semana between 1 and 7);

alter table public.fijos drop constraint if exists fijos_semanal_con_dia;
alter table public.fijos add constraint fijos_semanal_con_dia
  check (frecuencia = 'mensual' or dia_semana is not null);

-- Un gasto semanal tiene varios pagos al mes: la regla "uno por mes" pasa a "uno por fecha".
drop index if exists public.pagos_fijo_mes_uq;
create unique index if not exists pagos_fijo_fecha_uq on public.pagos (fijo_id, fecha_venc);

-- ---------- Generar los pagos del mes ----------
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

  -- Gastos fijos MENSUALES: uno por mes (si ya hay uno ese mes, no se repite).
  insert into public.pagos (hogar_id, descripcion, monto, moneda, fecha_venc, pagado, recurrente, fijo_id, mes, creado_por)
  select f.hogar_id, f.descripcion, f.monto, f.moneda,
         inicio + (least(f.dia_pago, ultimo) - 1),
         false, true, f.id, inicio, f.creado_por
  from public.fijos f
  where f.hogar_id = p_hogar
    and f.activo
    and f.frecuencia = 'mensual'
    and date_trunc('month', f.creado_en)::date <= inicio
    and not exists (select 1 from public.pagos p where p.fijo_id = f.id and p.mes = inicio)
  on conflict (fijo_id, fecha_venc) do nothing;

  -- Gastos fijos SEMANALES: uno por cada semana del mes, desde el día en que se creó.
  insert into public.pagos (hogar_id, descripcion, monto, moneda, fecha_venc, pagado, recurrente, fijo_id, mes, creado_por)
  select f.hogar_id, f.descripcion, f.monto, f.moneda,
         d::date, false, true, f.id, inicio, f.creado_por
  from public.fijos f
  cross join generate_series(inicio, fin, interval '1 day') as d
  where f.hogar_id = p_hogar
    and f.activo
    and f.frecuencia = 'semanal'
    and extract(isodow from d) = f.dia_semana
    and d::date >= (f.creado_en at time zone 'America/Lima')::date
  on conflict (fijo_id, fecha_venc) do nothing;

  -- Cuotas de deudas (igual que antes)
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
