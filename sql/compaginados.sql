-- sql/compaginados.sql — documentos compuestos: portada + N cotizaciones (dic-2026)
--
-- Se guarda la portada (jsonb, esquema en lib/compaginado.ts) y la LISTA
-- ordenada de cotizaciones. El PDF se arma al descargarlo
-- (/api/compaginado/<token>/pdf, pública por token): las cotizaciones salen con
-- sus datos actuales. `huellas` = {cotizacion_id: huella de lo que lee el
-- cliente} al editar la portada por última vez; si una cotización cambia
-- después, hilvan_compaginado avisa que la portada puede estar desfasada.
--
-- Solo service role (agente y ruta pública con createAdminClient): RLS sin
-- políticas. Idempotente.

create table if not exists public.compaginados (
  id                 uuid primary key default gen_random_uuid(),
  token              uuid not null unique default gen_random_uuid(),
  titulo             text not null,
  cotizacion_ids     uuid[] not null,
  portada            jsonb,
  huellas            jsonb not null default '{}'::jsonb,
  portada_editada_en timestamptz not null default now(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

alter table public.compaginados enable row level security;

grant select, insert, update, delete on public.compaginados to service_role;
