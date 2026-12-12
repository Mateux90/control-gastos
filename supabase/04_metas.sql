-- =====================================================================
-- 04 - Metas de ahorro: fecha objetivo y aportes
-- Ejecutar DESPUÉS de 03_deudas.sql. Se puede volver a ejecutar.
-- (La tabla "presupuestos" ya existe desde esquema.sql.)
-- =====================================================================

alter table public.metas add column if not exists fecha_objetivo date;

-- Suma (o resta, si el monto es negativo) a lo ahorrado de una meta.
-- Se hace en la base de datos para que dos personas aportando a la vez no se pisen.
create or replace function public.aportar_meta(p_meta uuid, p_monto numeric)
returns numeric
language plpgsql security definer set search_path = ''
as $$
declare h uuid; nuevo numeric;
begin
  select hogar_id into h from public.metas where id = p_meta;
  if h is null or not public.puede_editar(h) then
    raise exception 'No tienes permiso para cambiar metas';
  end if;
  if p_monto is null or p_monto = 0 or abs(p_monto) > 9999999999 then
    raise exception 'Monto no válido';
  end if;

  update public.metas
  set ahorrado = greatest(0, round(ahorrado + p_monto, 2))
  where id = p_meta
  returning ahorrado into nuevo;
  return nuevo;
end $$;

revoke all on function public.aportar_meta(uuid, numeric) from public, anon;
grant execute on function public.aportar_meta(uuid, numeric) to authenticated;
