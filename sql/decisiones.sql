-- sql/decisiones.sql — bitácora de decisiones de Tomás y Natalia (dic-2026)
--
-- Lo que ya se decidió sobre pagos y proyectos, para que ningún operador de IA
-- vuelva a preguntarlo ni lo liste como pendiente. Ver docs/decisiones.md.
--
--   · No se edita: se REEMPLAZA (decision_reemplazar). La base lo garantiza: el
--     service role solo puede actualizar `estado` y `reemplazada_por`.
--   · Deshacer no borra: deja la decisión `anulada` (decision_anular) y la que
--     había reemplazado vuelve a quedar vigente.
--   · Borrar de verdad: solo quien tenga `puede_borrar` (Tomás), con su sesión
--     (decision_borrar). El token de los operadores no tiene DELETE.
--
-- Pegar completo en el SQL Editor de Supabase. Idempotente.

-- Quiénes pueden decidir, ver y escribir en la bitácora. No se usa el rol:
-- Natalia comparte `productor` con el resto del equipo.
create table if not exists public.decisiones_personas (
  clave        text primary key,
  usuario_id   uuid not null unique references public.profiles(id),
  nombre       text not null,
  puede_borrar boolean not null default false
);

insert into public.decisiones_personas (clave, usuario_id, nombre, puede_borrar) values
  ('tomas',   'e469627d-ca47-4559-8e73-dffb88415b83', 'Tomás',   true),
  ('natalia', '6269355a-f456-4bdd-9653-59be44139a1d', 'Natalia', false)
on conflict (clave) do nothing;

create table if not exists public.decisiones (
  id               uuid primary key default gen_random_uuid(),
  created_at       timestamptz not null default now(),
  fecha            date not null,                 -- cuándo se decidió
  decidida_por     text not null references public.decisiones_personas(clave),
  registrada_por   text not null,                 -- nombre, o identificador del operador
  registrada_tipo  text not null check (registrada_tipo in ('persona', 'operador')),
  numero           text,                          -- cotizacion_grupos.numero_base: vale para todas las versiones
  entidad_tipo     text check (entidad_tipo in ('colaborador', 'gasto', 'proveedor', 'cliente', 'factura', 'proyecto')),
  entidad_id       text,                          -- uuid; proveedor: RUT; factura: RUT|folio
  entidad_nombre   text,
  entidad_rut      text,                          -- colaborador y proveedor: para cruzar con gastos y pagos
  tema             text not null check (length(tema) between 1 and 140),
  decision         text not null check (length(decision) between 1 and 2000),
  fuente           text not null check (fuente in ('chat', 'whatsapp', 'correo', 'reunion', 'otra')),
  fuente_ref       text,
  monto            numeric(14, 2),
  estado           text not null default 'vigente' check (estado in ('vigente', 'reemplazada', 'anulada')),
  reemplazada_por  uuid references public.decisiones(id),
  constraint decisiones_entidad_completa check ((entidad_tipo is null) = (entidad_id is null)),
  constraint decisiones_reemplazo_coherente check ((estado = 'reemplazada') = (reemplazada_por is not null)),
  constraint decisiones_no_se_reemplaza_sola check (reemplazada_por is distinct from id)
);

create index if not exists decisiones_numero_idx  on public.decisiones (numero) where numero is not null;
create index if not exists decisiones_entidad_idx on public.decisiones (entidad_tipo, entidad_id) where entidad_tipo is not null;
create index if not exists decisiones_estado_idx  on public.decisiones (estado, fecha desc);
create unique index if not exists decisiones_reemplazada_por_idx on public.decisiones (reemplazada_por) where reemplazada_por is not null;

-- Nadie entra directo con su sesión: la app verifica a la persona y usa el service role.
alter table public.decisiones enable row level security;
alter table public.decisiones_personas enable row level security;

revoke all on public.decisiones from public, anon, authenticated, service_role;
revoke all on public.decisiones_personas from public, anon, authenticated, service_role;
grant select, insert on public.decisiones to service_role;
grant update (estado, reemplazada_por) on public.decisiones to service_role;
grant select on public.decisiones_personas to service_role;

-- Reemplazar: crea la nueva y marca la anterior, en una sola transacción.
create or replace function public.decision_reemplazar(p_id uuid, p_nueva jsonb)
returns public.decisiones
language plpgsql
set search_path = ''
as $$
declare
  v_vieja public.decisiones;
  v_nueva public.decisiones;
  n       public.decisiones;
begin
  select * into v_vieja from public.decisiones where id = p_id for update;
  if not found then
    raise exception 'La decisión no existe' using errcode = 'P0002';
  end if;
  if v_vieja.estado <> 'vigente' then
    raise exception 'Solo se reemplaza una decisión vigente; esta está %', v_vieja.estado using errcode = 'P0001';
  end if;

  n := jsonb_populate_record(null::public.decisiones, p_nueva);
  insert into public.decisiones
    (fecha, decidida_por, registrada_por, registrada_tipo, numero, entidad_tipo, entidad_id,
     entidad_nombre, entidad_rut, tema, decision, fuente, fuente_ref, monto)
  values
    (n.fecha, n.decidida_por, n.registrada_por, n.registrada_tipo, n.numero, n.entidad_tipo, n.entidad_id,
     n.entidad_nombre, n.entidad_rut, n.tema, n.decision, n.fuente, n.fuente_ref, n.monto)
  returning * into v_nueva;

  update public.decisiones set estado = 'reemplazada', reemplazada_por = v_nueva.id where id = p_id;
  return v_nueva;
end $$;

-- Anular (hilvan_deshacer): la saca de circulación y devuelve a vigente la que reemplazó.
create or replace function public.decision_anular(p_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v          public.decisiones;
  v_devuelta uuid;
begin
  select * into v from public.decisiones where id = p_id for update;
  if not found then
    raise exception 'La decisión no existe' using errcode = 'P0002';
  end if;
  if v.estado = 'reemplazada' then
    raise exception 'Esta decisión ya fue reemplazada: deshaz primero la que la reemplazó (%)', v.reemplazada_por using errcode = 'P0001';
  end if;
  if v.estado = 'anulada' then
    raise exception 'La decisión ya está anulada' using errcode = 'P0001';
  end if;

  update public.decisiones set estado = 'vigente', reemplazada_por = null
    where reemplazada_por = p_id returning id into v_devuelta;
  update public.decisiones set estado = 'anulada' where id = p_id;
  return jsonb_build_object('anulada', p_id, 'vuelve_a_vigente', v_devuelta);
end $$;

-- Borrar de verdad: solo con la sesión de quien tenga `puede_borrar`. La que
-- apuntaba a la borrada hereda su estado, para no dejar la historia cortada.
create or replace function public.decision_borrar(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.decisiones;
begin
  if not exists (
    select 1 from public.decisiones_personas where usuario_id = auth.uid() and puede_borrar
  ) then
    raise exception 'Solo Tomás puede borrar decisiones' using errcode = '42501';
  end if;

  select * into v from public.decisiones where id = p_id for update;
  if not found then
    raise exception 'La decisión no existe' using errcode = 'P0002';
  end if;

  -- Se suelta primero el puntero propio: es único y lo hereda la anterior.
  update public.decisiones set estado = 'anulada', reemplazada_por = null where id = p_id;
  update public.decisiones set estado = v.estado, reemplazada_por = v.reemplazada_por where reemplazada_por = p_id;
  delete from public.decisiones where id = p_id;
end $$;

revoke all on function public.decision_reemplazar(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.decision_anular(uuid)            from public, anon, authenticated;
revoke all on function public.decision_borrar(uuid)            from public, anon, authenticated, service_role;
grant execute on function public.decision_reemplazar(uuid, jsonb) to service_role;
grant execute on function public.decision_anular(uuid)            to service_role;
grant execute on function public.decision_borrar(uuid)            to authenticated;

-- PostgREST: que vea las tablas y funciones nuevas sin esperar.
notify pgrst, 'reload schema';
