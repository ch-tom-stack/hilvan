-- sql/inversiones_folio.sql — inversiones con folio, para el MCP (dic-2026)
--
-- La tabla `inversiones` (CH-6) no guardaba el folio del documento, así que el
-- SII no podía saber que una factura ya estaba cargada como inversión: en junio
-- el agente volvió a cargar como GASTO las dos inversiones de mayo (Alcaplus
-- 57136 e IIA 512488), y el estado de resultados las contaba dos veces.
--
-- Desde ahora:
--   - `folio` en inversiones; el RUT del emisor sigue en `rut_proveedor` y la
--     razón social en `proveedor` (los campos de la UI, no un esquema paralelo).
--   - Un documento (RUT + folio) solo puede estar UNA vez como inversión
--     (índice único normalizado). Que no esté además como gasto lo revisan
--     /api/agent/inversion-crear y la carga de gastos (lib/agent-inversiones-io.ts).
--   - hilvan_sii_sync marca ya_cargado también lo que está en inversiones.
--
-- Idempotente.

alter table public.inversiones add column if not exists folio text;

create unique index if not exists inversiones_rut_folio_uniq
  on public.inversiones (lower(regexp_replace(coalesce(rut_proveedor, ''), '[.\s-]', '', 'g')), folio)
  where folio is not null;

-- Las dos inversiones de mayo traían el folio solo en la descripción. Datos del
-- RCV de compras (sii_documentos, periodo 202605).
update public.inversiones
   set folio = '57136', rut_proveedor = coalesce(rut_proveedor, '76.997.027-4')
 where id = '0a9f6b90-f9e1-42fd-84d4-5083a3b1a404' and folio is null;

update public.inversiones
   set folio = '512488'
 where id = '1cbf9386-8f46-471b-a7ef-ecd18ad2600c' and folio is null;
