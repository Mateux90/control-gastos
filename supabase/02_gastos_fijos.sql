-- =====================================================================
-- 02 - Gastos fijos que se repiten cada mes
-- Ejecutar DESPUÉS de esquema.sql. Se puede volver a ejecutar sin problema.
--
-- Cómo funciona:
--   * "fijos" guarda la plantilla: Alquiler, S/ 900, día 5 de cada mes.
--   * Cada vez que se abre un mes, generar_pagos_mes() crea en "pagos"
--     el pago de ese mes (uno por gasto fijo, nunca repetido).
--   * Al tocar «Pagar», marcar_pagado() lo registra como gasto (movimiento)
--     y así se descuenta del saldo.
--   * eliminar_fijo() deja de repetirlo; los meses ya pagados se conservan.
-- =====================================================================

-- ---------- Tabla de gastos fijos ----------
create table if not exists public.fijos (
  id          uuid primary key default gen_random_uuid(),
  hogar_id    uuid not null references public.hogares(id) on delete cascade,
  descripcion text not null check (char_length(descripcion) between 1 and 80),
  categoria   text not null check (char_length(categoria) between 1 and 50),
  monto       numeric(12,2) not null check (monto > 0),
  moneda      text not null default 'PEN' check (moneda in ('PEN', 'USD')),
  dia_pago    integer not null check (dia_pago between 1 and 31),
  activo      boolean not null default true,
  creado_por  uuid default auth.uid() references auth.users(id) on delete set null,
  creado_en   timestamptz not null default now()
);

-- ---------- Columnas nuevas en pagos ----------
alter table public.pagos add column if not exists fijo_id uuid references public.fijos(id) on delete set null;
alter table public.pagos add column if not exists mes date;   -- primer día del mes al que pertenece
alter table public.pagos add column if not exists movimiento_id uuid references public.movimientos(id) on delete set null;

-- Un solo pago por gasto fijo y por mes.
create unique index if not exists pagos_fijo_mes_uq on public.pagos (fijo_id, mes);

-- ---------- Seguridad (mismas reglas que las otras tablas) ----------
alter table public.fijos enable row level security;
drop policy if exists "ver" on public.fijos;
drop policy if exists "agregar" on public.fijos;
drop policy if exists "editar" on public.fijos;
drop policy if exists "borrar" on public.fijos;
create policy "ver"     on public.fijos for select to authenticated using (public.es_miembro(hogar_id));
create policy "agregar" on public.fijos for insert to authenticated with check (public.puede_editar(hogar_id) and creado_por = auth.uid());
create policy "editar"  on public.fijos for update to authenticated using (public.puede_editar(hogar_id)) with check (public.puede_editar(hogar_id));
create policy "borrar"  on public.fijos for delete to authenticated using (public.es_admin(hogar_id));

revoke all on public.fijos from anon;
grant select, insert, update, delete on public.fijos to authenticated;

-- ---------- Crear los pagos del mes ----------
-- p_mes: cualquier día del mes (la app manda el día 1).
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

  insert into public.pagos (hogar_id, descripcion, monto, moneda, fecha_venc, pagado, recurrente, fijo_id, mes, creado_por)
  select f.hogar_id, f.descripcion, f.monto, f.moneda,
         inicio + (least(f.dia_pago, ultimo) - 1),   -- día 31 en febrero => último día
         false, true, f.id, inicio, f.creado_por
  from public.fijos f
  where f.hogar_id = p_hogar
    and f.activo
    and date_trunc('month', f.creado_en)::date <= inicio   -- no rellenar meses anteriores a su creación
  on conflict (fijo_id, mes) do nothing;
end $$;

-- ---------- Después de editar un gasto fijo ----------
-- Rehace los pagos NO pagados desde p_mes_actual en adelante con los datos nuevos.
create or replace function public.sincronizar_fijo(p_fijo uuid, p_mes_actual date)
returns void
language plpgsql security definer set search_path = ''
as $$
declare h uuid;
begin
  select hogar_id into h from public.fijos where id = p_fijo;
  if h is null or not public.puede_editar(h) then
    raise exception 'No tienes permiso para editar gastos fijos';
  end if;

  delete from public.pagos
  where fijo_id = p_fijo and not pagado and mes >= date_trunc('month', p_mes_actual)::date;

  perform public.generar_pagos_mes(h, p_mes_actual);
end $$;

-- ---------- Eliminar (dejar de repetir) ----------
create or replace function public.eliminar_fijo(p_fijo uuid, p_mes_actual date)
returns void
language plpgsql security definer set search_path = ''
as $$
declare h uuid;
begin
  select hogar_id into h from public.fijos where id = p_fijo;
  if h is null or not public.es_admin(h) then
    raise exception 'Solo el administrador puede eliminar gastos fijos';
  end if;

  -- Quita los pagos pendientes de este mes en adelante; los ya pagados se quedan.
  delete from public.pagos
  where fijo_id = p_fijo and not pagado and mes >= date_trunc('month', p_mes_actual)::date;

  delete from public.fijos where id = p_fijo;
end $$;

-- ---------- Marcar como pagado: crea el gasto y lo descuenta ----------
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

  select categoria into cat from public.fijos where id = p.fijo_id;

  insert into public.movimientos (hogar_id, tipo, clase, categoria, monto, moneda, fecha, nota, creado_por)
  values (p.hogar_id, 'egreso', 'fijo', coalesce(cat, p.descripcion), p.monto, p.moneda, p_fecha, p.descripcion, auth.uid())
  returning id into mov;

  update public.pagos set pagado = true, movimiento_id = mov where id = p.id;
end $$;

-- ---------- Deshacer un pago marcado por error ----------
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

  update public.pagos set pagado = false, movimiento_id = null where id = p.id;
  if p.movimiento_id is not null then
    delete from public.movimientos where id = p.movimiento_id;
  end if;
end $$;

-- ---------- Permisos de las funciones ----------
revoke all on function public.generar_pagos_mes(uuid, date)  from public, anon;
revoke all on function public.sincronizar_fijo(uuid, date)   from public, anon;
revoke all on function public.eliminar_fijo(uuid, date)      from public, anon;
revoke all on function public.marcar_pagado(uuid, date)      from public, anon;
revoke all on function public.desmarcar_pagado(uuid)         from public, anon;
grant execute on function public.generar_pagos_mes(uuid, date) to authenticated;
grant execute on function public.sincronizar_fijo(uuid, date)  to authenticated;
grant execute on function public.eliminar_fijo(uuid, date)     to authenticated;
grant execute on function public.marcar_pagado(uuid, date)     to authenticated;
grant execute on function public.desmarcar_pagado(uuid)        to authenticated;
