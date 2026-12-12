-- =====================================================================
-- Control de gastos - Base de datos (Supabase / PostgreSQL)
-- Cómo usarlo: Supabase > SQL Editor > New query > pegar TODO > Run.
-- Se puede volver a ejecutar sin romper nada.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. TABLAS
-- ---------------------------------------------------------------------

-- Un "hogar" agrupa todos los datos compartidos de la familia.
create table if not exists public.hogares (
  id         uuid primary key default gen_random_uuid(),
  nombre     text not null check (char_length(nombre) between 1 and 80),
  moneda     text not null default 'PEN' check (moneda in ('PEN', 'USD')),
  creado_en  timestamptz not null default now()
);

-- Quién pertenece a cada hogar y con qué rol.
create table if not exists public.miembros (
  hogar_id   uuid not null references public.hogares(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  email      text not null,
  rol        text not null check (rol in ('admin', 'editor', 'lector')),
  creado_en  timestamptz not null default now(),
  primary key (hogar_id, user_id)
);
create index if not exists miembros_user_idx on public.miembros(user_id);

-- Ingresos y egresos (incluye gastos hormiga).
create table if not exists public.movimientos (
  id          uuid primary key default gen_random_uuid(),
  hogar_id    uuid not null references public.hogares(id) on delete cascade,
  tipo        text not null check (tipo in ('ingreso', 'egreso')),
  clase       text check (clase in ('fijo', 'variable')),          -- solo egresos
  categoria   text not null check (char_length(categoria) between 1 and 50),
  fuente      text check (char_length(fuente) <= 80),              -- solo ingresos
  es_hormiga  boolean not null default false,
  monto       numeric(12,2) not null check (monto > 0),
  moneda      text not null default 'PEN' check (moneda in ('PEN', 'USD')),
  fecha       date not null default current_date,
  nota        text check (char_length(nota) <= 300),
  creado_por  uuid default auth.uid() references auth.users(id) on delete set null,
  creado_en   timestamptz not null default now()
);
create index if not exists movimientos_hogar_fecha_idx on public.movimientos(hogar_id, fecha);

-- Hipotecas, préstamos y deudas.
create table if not exists public.deudas (
  id              uuid primary key default gen_random_uuid(),
  hogar_id        uuid not null references public.hogares(id) on delete cascade,
  nombre          text not null check (char_length(nombre) between 1 and 80),
  monto_total     numeric(12,2) not null check (monto_total > 0),
  cuota           numeric(12,2) not null check (cuota > 0),
  tasa            numeric(6,3) not null default 0 check (tasa >= 0),   -- % anual
  cuotas_totales  integer not null check (cuotas_totales > 0),
  cuotas_pagadas  integer not null default 0 check (cuotas_pagadas >= 0),
  dia_pago        integer not null check (dia_pago between 1 and 31),
  moneda          text not null default 'PEN' check (moneda in ('PEN', 'USD')),
  creado_por      uuid default auth.uid() references auth.users(id) on delete set null,
  creado_en       timestamptz not null default now(),
  check (cuotas_pagadas <= cuotas_totales)
);

-- Pagos con fecha de vencimiento (calendario). recurrente = se repite cada mes.
create table if not exists public.pagos (
  id          uuid primary key default gen_random_uuid(),
  hogar_id    uuid not null references public.hogares(id) on delete cascade,
  descripcion text not null check (char_length(descripcion) between 1 and 80),
  monto       numeric(12,2) not null check (monto > 0),
  moneda      text not null default 'PEN' check (moneda in ('PEN', 'USD')),
  fecha_venc  date not null,
  pagado      boolean not null default false,
  recurrente  boolean not null default false,
  creado_por  uuid default auth.uid() references auth.users(id) on delete set null,
  creado_en   timestamptz not null default now()
);
create index if not exists pagos_hogar_fecha_idx on public.pagos(hogar_id, fecha_venc);

-- Presupuesto mensual por categoría.
create table if not exists public.presupuestos (
  hogar_id    uuid not null references public.hogares(id) on delete cascade,
  categoria   text not null check (char_length(categoria) between 1 and 50),
  limite      numeric(12,2) not null check (limite > 0),
  moneda      text not null default 'PEN' check (moneda in ('PEN', 'USD')),
  creado_por  uuid default auth.uid() references auth.users(id) on delete set null,
  primary key (hogar_id, categoria)
);

-- Metas de ahorro.
create table if not exists public.metas (
  id          uuid primary key default gen_random_uuid(),
  hogar_id    uuid not null references public.hogares(id) on delete cascade,
  nombre      text not null check (char_length(nombre) between 1 and 80),
  objetivo    numeric(12,2) not null check (objetivo > 0),
  ahorrado    numeric(12,2) not null default 0 check (ahorrado >= 0),
  moneda      text not null default 'PEN' check (moneda in ('PEN', 'USD')),
  creado_por  uuid default auth.uid() references auth.users(id) on delete set null,
  creado_en   timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 2. FUNCIONES DE PERMISOS (las usan las políticas RLS)
-- ---------------------------------------------------------------------

-- Rol del usuario actual en un hogar (null si no es miembro).
create or replace function public.mi_rol(h uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select rol from public.miembros where hogar_id = h and user_id = auth.uid()
$$;

create or replace function public.es_miembro(h uuid)
returns boolean language sql stable set search_path = ''
as $$ select public.mi_rol(h) is not null $$;

create or replace function public.puede_editar(h uuid)
returns boolean language sql stable set search_path = ''
as $$ select coalesce(public.mi_rol(h) in ('admin', 'editor'), false) $$;

create or replace function public.es_admin(h uuid)
returns boolean language sql stable set search_path = ''
as $$ select coalesce(public.mi_rol(h) = 'admin', false) $$;

-- ---------------------------------------------------------------------
-- 3. ROW LEVEL SECURITY (cada quien solo ve y toca lo de su hogar)
--    lector: solo ve | editor: ve, agrega, edita | admin: todo
-- ---------------------------------------------------------------------

alter table public.hogares  enable row level security;
alter table public.miembros enable row level security;

drop policy if exists "ver hogar"    on public.hogares;
drop policy if exists "editar hogar" on public.hogares;
drop policy if exists "borrar hogar" on public.hogares;
create policy "ver hogar"    on public.hogares for select to authenticated using (public.es_miembro(id));
create policy "editar hogar" on public.hogares for update to authenticated using (public.es_admin(id)) with check (public.es_admin(id));
create policy "borrar hogar" on public.hogares for delete to authenticated using (public.es_admin(id));
-- Los hogares se crean solo con la función crear_hogar().

drop policy if exists "ver miembros"           on public.miembros;
drop policy if exists "admin cambia miembros"  on public.miembros;
drop policy if exists "admin quita miembros"   on public.miembros;
create policy "ver miembros"          on public.miembros for select to authenticated using (public.es_miembro(hogar_id));
create policy "admin cambia miembros" on public.miembros for update to authenticated using (public.es_admin(hogar_id)) with check (public.es_admin(hogar_id));
create policy "admin quita miembros"  on public.miembros for delete to authenticated using (public.es_admin(hogar_id));
-- Los miembros se agregan solo con crear_hogar() y agregar_miembro().

-- Mismas reglas para todas las tablas de datos.
do $$
declare t text;
begin
  foreach t in array array['movimientos', 'deudas', 'pagos', 'presupuestos', 'metas'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "ver" on public.%I', t);
    execute format('drop policy if exists "agregar" on public.%I', t);
    execute format('drop policy if exists "editar" on public.%I', t);
    execute format('drop policy if exists "borrar" on public.%I', t);
    execute format('create policy "ver" on public.%I for select to authenticated using (public.es_miembro(hogar_id))', t);
    execute format('create policy "agregar" on public.%I for insert to authenticated with check (public.puede_editar(hogar_id) and creado_por = auth.uid())', t);
    execute format('create policy "editar" on public.%I for update to authenticated using (public.puede_editar(hogar_id)) with check (public.puede_editar(hogar_id))', t);
    execute format('create policy "borrar" on public.%I for delete to authenticated using (public.es_admin(hogar_id))', t);
  end loop;
end $$;

-- Nadie sin sesión puede tocar las tablas.
revoke all on all tables in schema public from anon;

-- Los usuarios con sesión pueden usar las tablas (RLS decide qué filas).
-- Necesario si el proyecto se creó sin "Grant API access to new tables automatically".
grant usage on schema public to authenticated;
grant select, insert, update, delete on
  public.hogares, public.miembros, public.movimientos, public.deudas,
  public.pagos, public.presupuestos, public.metas
to authenticated;

-- ---------------------------------------------------------------------
-- 4. FUNCIONES QUE LLAMA LA APP
-- ---------------------------------------------------------------------

-- Crea un hogar nuevo y deja a quien lo crea como admin.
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
  insert into public.miembros (hogar_id, user_id, email, rol)
    values (nuevo, auth.uid(), coalesce(auth.jwt() ->> 'email', ''), 'admin');
  return nuevo;
end $$;

-- El admin agrega (o cambia el rol de) una persona que ya creó su cuenta.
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

  insert into public.miembros (hogar_id, user_id, email, rol)
    values (p_hogar, uid, correo, p_rol)
  on conflict (hogar_id, user_id) do update set rol = excluded.rol;
end $$;

revoke all on function public.crear_hogar(text) from public, anon;
revoke all on function public.agregar_miembro(uuid, text, text) from public, anon;
grant execute on function public.crear_hogar(text) to authenticated;
grant execute on function public.agregar_miembro(uuid, text, text) to authenticated;
