-- =====================================================================
-- 08 - Límite diario del asistente Ahorrín (IA)
-- Ejecutar DESPUÉS de 07_ingresos_fijos.sql. Se puede volver a ejecutar.
--
-- Cada pregunta al asistente cuesta centavos en la API de Anthropic.
-- Para que nadie gaste de más, cada persona tiene un máximo de preguntas al día.
-- =====================================================================

create table if not exists public.uso_asistente (
  user_id   uuid not null references auth.users(id) on delete cascade,
  dia       date not null default current_date,
  preguntas integer not null default 0,
  primary key (user_id, dia)
);

-- Nadie la lee ni la escribe directamente: solo la función de abajo.
alter table public.uso_asistente enable row level security;
revoke all on public.uso_asistente from anon, authenticated;

-- Suma una pregunta al día de hoy (hora de Lima) y devuelve cuántas van.
create or replace function public.registrar_uso_asistente()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  hoy date := (now() at time zone 'America/Lima')::date;
  total integer;
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión'; end if;
  insert into public.uso_asistente (user_id, dia, preguntas)
  values (auth.uid(), hoy, 1)
  on conflict (user_id, dia) do update set preguntas = public.uso_asistente.preguntas + 1
  returning preguntas into total;
  return total;
end $$;

revoke all on function public.registrar_uso_asistente() from public, anon;
grant execute on function public.registrar_uso_asistente() to authenticated;
