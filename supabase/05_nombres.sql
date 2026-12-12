-- =====================================================================
-- 05 - Nombre y apellidos de cada persona
-- Ejecutar DESPUÉS de 04_metas.sql. Se puede volver a ejecutar.
--
-- El nombre se guarda al crear la cuenta (en los datos del usuario) y se
-- copia a "miembros" para mostrar "Registró: Mateo Ocampo" en vez del correo.
-- =====================================================================

alter table public.miembros add column if not exists nombre text
  check (nombre is null or char_length(nombre) between 3 and 120);

-- Nombre guardado en la cuenta del usuario actual (o null).
create or replace function public.nombre_de_cuenta(p_user uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select nullif(trim(raw_user_meta_data ->> 'nombre_completo'), '')
  from auth.users where id = p_user
$$;
revoke all on function public.nombre_de_cuenta(uuid) from public, anon, authenticated;

-- Cada persona puede guardar SU nombre (en todos sus hogares).
create or replace function public.guardar_mi_nombre(p_nombre text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare limpio text := regexp_replace(trim(coalesce(p_nombre, '')), '\s+', ' ', 'g');
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión'; end if;
  if char_length(limpio) < 3 or char_length(limpio) > 120 then
    raise exception 'Escribe tu nombre y apellidos';
  end if;
  update public.miembros set nombre = limpio where user_id = auth.uid();
end $$;
revoke all on function public.guardar_mi_nombre(text) from public, anon;
grant execute on function public.guardar_mi_nombre(text) to authenticated;

-- crear_hogar: ahora también guarda el nombre.
create or replace function public.crear_hogar(p_nombre text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare nuevo uuid;
begin
  if auth.uid() is null then
    raise exception 'Debes iniciar sesión';
  end if;
  if exists (select 1 from public.miembros where user_id = auth.uid()) then
    raise exception 'Ya perteneces a un hogar';
  end if;
  if p_nombre is null or char_length(trim(p_nombre)) = 0 then
    raise exception 'Escribe un nombre para el hogar';
  end if;

  insert into public.hogares (nombre) values (trim(p_nombre)) returning id into nuevo;
  insert into public.miembros (hogar_id, user_id, email, rol, nombre)
    values (nuevo, auth.uid(), coalesce(auth.jwt() ->> 'email', ''), 'admin', public.nombre_de_cuenta(auth.uid()));
  return nuevo;
end $$;

-- agregar_miembro: ahora también copia el nombre de la persona agregada.
create or replace function public.agregar_miembro(p_hogar uuid, p_email text, p_rol text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare uid uuid; correo text;
begin
  if not public.es_admin(p_hogar) then
    raise exception 'Solo el administrador puede agregar personas';
  end if;
  if p_rol not in ('admin', 'editor', 'lector') then
    raise exception 'Rol no válido';
  end if;

  select id, email into uid, correo
  from auth.users where lower(email) = lower(trim(p_email));

  if uid is null then
    raise exception 'Esa persona todavía no tiene cuenta. Pídele que se registre primero.';
  end if;
  if exists (select 1 from public.miembros where user_id = uid and hogar_id <> p_hogar) then
    raise exception 'Esa persona ya pertenece a otro hogar';
  end if;

  insert into public.miembros (hogar_id, user_id, email, rol, nombre)
    values (p_hogar, uid, correo, p_rol, public.nombre_de_cuenta(uid))
  on conflict (hogar_id, user_id) do update set rol = excluded.rol;
end $$;

-- Rellena nombres de cuentas que ya los tenían guardados.
update public.miembros m
set nombre = public.nombre_de_cuenta(m.user_id)
where m.nombre is null and public.nombre_de_cuenta(m.user_id) is not null;
