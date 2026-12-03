-- sql/cotizaciones_vigencia.sql — vigencia de las cotizaciones (dic-2026)
--
-- Toda cotización dice que es válida por N días hábiles desde su fecha de
-- emisión (la "Fecha:" que imprime el PDF: fecha_envio, o created_at si no se
-- ha enviado), salvo que declare otra condición.
--
--   vigencia_dias_habiles  entero, 15 por defecto. Los hábiles descuentan fines
--                          de semana y la tabla `feriados` (la misma de cronos).
--   vigencia_texto         texto libre, nulo por defecto. Si tiene contenido,
--                          REEMPLAZA la leyenda completa (ej. "Valores válidos
--                          para grabaciones realizadas en enero de 2027").
--
-- La leyenda NO se muestra cuando la cotización está aprobada, en producción o
-- cerrada (ya no hay nada que venza). Lógica en lib/cotizacion-vigencia.ts.
--
-- Las cotizaciones existentes quedan con 15 días (el default llena la columna).
-- Las que tengan una condición propia en sus notas se pasan a mano a
-- vigencia_texto (no se migra leyendo las notas).
--
-- Idempotente: se puede correr dos veces.

alter table public.cotizaciones
  add column if not exists vigencia_dias_habiles integer not null default 15,
  add column if not exists vigencia_texto text;

alter table public.cotizaciones drop constraint if exists cotizaciones_vigencia_dias_chk;
alter table public.cotizaciones
  add constraint cotizaciones_vigencia_dias_chk
  check (vigencia_dias_habiles between 1 and 365);

-- La vista del cliente lee con service role y el editor con authenticated:
-- las columnas nuevas heredan los GRANT de la tabla, no hace falta nada más.
