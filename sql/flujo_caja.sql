-- =============================================================================
-- FLUJO DE CAJA (dic-2026) — saldos, fechas comprometidas, cesiones y plazos
--
-- Nada de esto mueve plata: es solo para ver y planificar. Ningún documento
-- cambia por lo que se guarde acá.
--
--   saldos_bancarios   último saldo conocido de cada cuenta (cartola o dicho).
--   caja_ajustes       lo que se sabe de un movimiento futuro y el documento no
--                      dice: fecha comprometida, monto del mes, "ya se pagó".
--   facturas_cedidas   facturas que el factoring ya pagó: no se cobran de nuevo.
--   clientes.plazo_pago_dias   a cuántos días paga ese cliente (null = 30).
--   flujo_caja_manual  además de lo ya ocurrido, guarda lo planificado.
--
-- Se corre una vez, entero, en el editor SQL de Supabase, ANTES de desplegar.
-- Es una sola transacción y correrlo de nuevo no duplica nada.
-- Reglas: lib/caja.ts · detalle: docs/finanzas/flujo-de-caja.md
-- =============================================================================
BEGIN;

-- 1) Saldos conocidos ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.saldos_bancarios (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cuenta      text NOT NULL CHECK (cuenta IN ('santander', 'bancoestado', 'eirl_cultural')),
  fecha       date NOT NULL,                 -- el saldo incluye todo lo ocurrido hasta este día
  saldo       bigint NOT NULL,               -- puede ser negativo (línea de crédito)
  origen      text NOT NULL CHECK (origen IN ('cartola', 'declarado')),
  nota        text,
  dicho_por   text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cuenta, fecha, origen)
);

-- 2) Ajustes sobre un movimiento futuro ---------------------------------------
-- clave: factura:<RUT>|<folio> · cotizacion:<id> · gasto:<id> · mensual:<id> ·
--        cuota:<id> · manual:<id>[:AAAA-MM] · sueldo|tarjeta|contador|f29|previred:AAAA-MM
--        (sin el mes = para todos los meses).
CREATE TABLE IF NOT EXISTS public.caja_ajustes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clave        text NOT NULL UNIQUE CHECK (length(clave) BETWEEN 3 AND 200),
  fecha        date,                         -- fecha comprometida
  monto        bigint CHECK (monto >= 0),    -- monto del mes (recurrentes) o lo pagado si ya se resolvió
  estado       text CHECK (estado IN ('confirmado', 'estimado', 'por_confirmar')),
  resuelto_el  date,                         -- ya se pagó o se cobró ese día: sale de la proyección
  nota         text,
  dicho_por    text,                         -- quién lo dijo
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (fecha IS NOT NULL OR monto IS NOT NULL OR estado IS NOT NULL OR resuelto_el IS NOT NULL)
);

-- 3) Facturas cedidas a factoring ---------------------------------------------
CREATE TABLE IF NOT EXISTS public.facturas_cedidas (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rut                   text NOT NULL,       -- receptor de la factura: 77261280-K
  folio                 text NOT NULL,
  cesionario            text NOT NULL,       -- el factoring
  fecha_cesion          date,
  monto_recibido        bigint CHECK (monto_recibido >= 0),
  retencion_pendiente   bigint NOT NULL DEFAULT 0 CHECK (retencion_pendiente >= 0),
  retencion_fecha       date,                -- cuándo la depositan, si se sabe
  retencion_recibida_el date,
  movimiento_id         uuid REFERENCES public.movimientos_bancarios(id) ON DELETE SET NULL,
  cotizacion_id         uuid REFERENCES public.cotizaciones(id) ON DELETE SET NULL,
  nota                  text,
  dicho_por             text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rut, folio)
);

ALTER TABLE public.saldos_bancarios ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.caja_ajustes     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.facturas_cedidas ENABLE ROW LEVEL SECURITY;
-- Sin políticas: solo service role (server actions con requireRol y la API).
GRANT ALL ON public.saldos_bancarios TO service_role;
GRANT ALL ON public.caja_ajustes     TO service_role;
GRANT ALL ON public.facturas_cedidas TO service_role;

-- 4) Plazo de pago por cliente -------------------------------------------------
ALTER TABLE public.clientes
  ADD COLUMN IF NOT EXISTS plazo_pago_dias integer
  CHECK (plazo_pago_dias IS NULL OR plazo_pago_dias BETWEEN 0 AND 365);

-- 5) Movimientos manuales: también los planificados ----------------------------
-- Lo que ya existe queda 'realizado' (es lo que era). Lo planificado que se
-- concilia recibe fecha_pago y conserva su estado.
ALTER TABLE public.flujo_caja_manual
  ADD COLUMN IF NOT EXISTS estado text NOT NULL DEFAULT 'realizado'
    CHECK (estado IN ('realizado', 'confirmado', 'estimado', 'por_confirmar')),
  ADD COLUMN IF NOT EXISTS fecha_pago     date,
  ADD COLUMN IF NOT EXISTS cotizacion_id  uuid REFERENCES public.cotizaciones(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS contraparte    text,
  ADD COLUMN IF NOT EXISTS repite_mensual boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS repite_hasta   date,
  ADD COLUMN IF NOT EXISTS nota           text,
  ADD COLUMN IF NOT EXISTS dicho_por      text;

-- Algo planificado puede no tener fecha todavía: se lista, pero no suma.
ALTER TABLE public.flujo_caja_manual ALTER COLUMN fecha DROP NOT NULL;
ALTER TABLE public.flujo_caja_manual DROP CONSTRAINT IF EXISTS flujo_caja_manual_fecha_realizado;
ALTER TABLE public.flujo_caja_manual ADD CONSTRAINT flujo_caja_manual_fecha_realizado
  CHECK (fecha IS NOT NULL OR (estado <> 'realizado' AND NOT repite_mensual));

-- 6) Conciliar contra un movimiento manual planificado -------------------------
ALTER TABLE public.conciliaciones DROP CONSTRAINT IF EXISTS conciliaciones_match_tabla_check;
ALTER TABLE public.conciliaciones ADD CONSTRAINT conciliaciones_match_tabla_check
  CHECK (match_tabla IN (
    'rendicion_gastos', 'rendicion_mensual_gastos', 'gastos_fijos_cuotas', 'cotizaciones', 'flujo_caja_manual'
  ));

-- 7) Lo que Tomás confirmó el 16-dic-2026 --------------------------------------
INSERT INTO public.saldos_bancarios (cuenta, fecha, saldo, origen, dicho_por)
VALUES ('bancoestado', '2026-12-16', 343783, 'declarado', 'Tomás')
ON CONFLICT (cuenta, fecha, origen) DO NOTHING;

-- La 192 es CH-2026-111. El abono del factoring entró el 06-11-2026.
INSERT INTO public.facturas_cedidas
  (rut, folio, cesionario, fecha_cesion, monto_recibido, retencion_pendiente, movimiento_id, cotizacion_id, nota, dicho_por)
VALUES
  ('77261280-K', '192', 'Fingo', '2026-11-05', 15608858, 160038,
   (SELECT id FROM public.movimientos_bancarios WHERE id = '7e995b21-6993-4002-84e7-e6388ba88bc4'),
   (SELECT id FROM public.cotizaciones WHERE id = 'b33cacf6-3768-43ef-afc3-37800d81b270'),
   'Preaprobada el 5-nov. El 9-dic Fingo avisó que el cliente pagó; falta que depositen la retención.', 'Tomás')
ON CONFLICT (rut, folio) DO NOTHING;

INSERT INTO public.caja_ajustes (clave, fecha, resuelto_el, monto, estado, nota, dicho_por) VALUES
  ('factura:76580333-0|191', '2026-12-18', NULL, NULL, 'confirmado', 'Republik paga la 191 el viernes 18', 'Tomás'),
  ('f29:2026-11', NULL, '2026-12-12', 6267358, NULL, 'Tomás transfirió $6.267.358 al contador por los impuestos de noviembre', 'Tomás')
ON CONFLICT (clave) DO NOTHING;

-- F29 de septiembre observado: rectificación con un pago chico. No hay fecha ni
-- monto final, así que queda a la vista pero fuera del saldo.
INSERT INTO public.flujo_caja_manual (descripcion, monto, fecha, tipo, estado, contraparte, nota, dicho_por)
SELECT 'Rectificación F29 septiembre 2026', 77452, NULL, 'salida', 'por_confirmar', 'SII',
       'Referencia: $77.452 de retención de boletas sin declarar (PPM08). El monto final lo da el contador.', 'Tomás'
WHERE NOT EXISTS (SELECT 1 FROM public.flujo_caja_manual WHERE descripcion = 'Rectificación F29 septiembre 2026');

COMMIT;

-- PostgREST recarga el esquema solo; si la app dice que no encuentra una columna:
NOTIFY pgrst, 'reload schema';
