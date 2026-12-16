-- =============================================================================
-- CRÉDITOS — puesta al día del 16-dic-2026 (pedida por Tomás)
-- 1) FOGAPE Multicana: cuotas 14 a 18 pagadas y crédito cerrado (activo = false).
-- 2) Crédito BancoEstado N° 40523533: 23 cuotas, pagadas 1 a 4, vigentes 5 a 23.
--
-- Fuente de las cuotas: "Detalle Crédito-16_12_2026-16_52.xlsx" de BancoEstado.
-- Fechas de pago: movimientos bancarios ya importados en Hilván; la cuota 4 la
-- informó Tomás. La cuota 3 figura "Pagada" en el detalle pero sin fecha de
-- pago conocida: queda en null, no se inventa.
--
-- Se corre una vez, entero, en el editor SQL de Supabase. Es un solo bloque: si
-- algo no calza, aborta y no queda nada a medias. Correrlo de nuevo no duplica.
-- =============================================================================
DO $$
DECLARE
  v_fogape  uuid := 'b234b3ef-46eb-49c8-9d31-94226bce6e71';
  v_credito uuid;
  v_n       integer;
BEGIN
  -- 1) FOGAPE ------------------------------------------------------------------
  UPDATE public.gastos_fijos_cuotas c
     SET pagada = true, fecha_pago = p.fecha_pago
    FROM (VALUES
      (14, date '2026-06-08'),
      (15, date '2026-06-08'),
      (16, date '2026-07-13'),
      (17, date '2026-08-03'),
      (18, date '2026-10-05')
    ) AS p(numero_cuota, fecha_pago)
   WHERE c.gasto_fijo_id = v_fogape
     AND c.numero_cuota = p.numero_cuota
     AND c.pagada = false;

  SELECT count(*) INTO v_n
    FROM public.gastos_fijos_cuotas
   WHERE gasto_fijo_id = v_fogape AND pagada;
  IF v_n <> 18 THEN
    RAISE EXCEPTION 'FOGAPE: se esperaban 18 cuotas pagadas y hay %', v_n;
  END IF;

  UPDATE public.gastos_fijos SET activo = false WHERE id = v_fogape;

  -- 2) BancoEstado 40523533 ----------------------------------------------------
  IF EXISTS (SELECT 1 FROM public.gastos_fijos
              WHERE descripcion LIKE '%40523533%') THEN
    RAISE NOTICE 'El crédito 40523533 ya existe: no se vuelve a cargar';
    RETURN;
  END IF;

  INSERT INTO public.gastos_fijos
    (nombre, tipo, acreedor, descripcion, monto_total, monto_cuota, n_cuotas,
     dia_vencimiento, fecha_inicio, activo)
  VALUES
    ('Crédito BancoEstado 2026', 'credito_bancario', 'BancoEstado',
     'Operación N° 40523533, otorgado el 15-06-2026. Monto total = capital recibido.',
     10000000, 515274, 23, 5, date '2026-09-07', true)
  RETURNING id INTO v_credito;

  INSERT INTO public.gastos_fijos_cuotas
    (gasto_fijo_id, numero_cuota, fecha_vencimiento, monto, pagada, fecha_pago)
  VALUES
    (v_credito,  1, '2026-09-07', 489163, true,  '2026-09-07'),
    (v_credito,  2, '2026-10-05', 515274, true,  '2026-10-05'),
    (v_credito,  3, '2026-11-05', 515722, true,  NULL),
    (v_credito,  4, '2026-12-07', 515274, true,  '2026-12-07'),
    (v_credito,  5, '2027-01-05', 515274, false, NULL),
    (v_credito,  6, '2027-02-05', 515274, false, NULL),
    (v_credito,  7, '2027-03-05', 515274, false, NULL),
    (v_credito,  8, '2027-04-05', 515274, false, NULL),
    (v_credito,  9, '2027-05-05', 515274, false, NULL),
    (v_credito, 10, '2027-06-07', 515274, false, NULL),
    (v_credito, 11, '2027-07-05', 515274, false, NULL),
    (v_credito, 12, '2027-08-05', 515274, false, NULL),
    (v_credito, 13, '2027-09-06', 515274, false, NULL),
    (v_credito, 14, '2027-10-05', 515274, false, NULL),
    (v_credito, 15, '2027-11-05', 515274, false, NULL),
    (v_credito, 16, '2027-12-06', 515274, false, NULL),
    (v_credito, 17, '2028-01-05', 515274, false, NULL),
    (v_credito, 18, '2028-02-07', 515274, false, NULL),
    (v_credito, 19, '2028-03-06', 515274, false, NULL),
    (v_credito, 20, '2028-04-05', 515274, false, NULL),
    (v_credito, 21, '2028-05-05', 515274, false, NULL),
    (v_credito, 22, '2028-06-05', 515274, false, NULL),
    (v_credito, 23, '2028-07-05', 515258, false, NULL);
END $$;

-- Comprobación: FOGAPE 18/18 inactivo; BancoEstado 2026 con 4/23 pagadas.
SELECT g.nombre, g.activo, count(*) AS cuotas,
       count(*) FILTER (WHERE c.pagada) AS pagadas,
       min(c.fecha_vencimiento) FILTER (WHERE NOT c.pagada) AS proxima,
       sum(c.monto) FILTER (WHERE NOT c.pagada) AS por_pagar
  FROM public.gastos_fijos g
  JOIN public.gastos_fijos_cuotas c ON c.gasto_fijo_id = g.id
 WHERE g.id = 'b234b3ef-46eb-49c8-9d31-94226bce6e71'
    OR g.descripcion LIKE '%40523533%'
 GROUP BY g.id, g.nombre, g.activo;
