# Revisión: inversiones de mayo 2026 cargadas también como gasto

Fecha de la revisión: 2 de diciembre de 2026.
Estado: **solo reporte; no se modificó ningún dato**. La decisión es de Tomás.

## Qué se encontró

Dos facturas de mayo están registradas dos veces: como **inversión** en `inversiones` y como **gasto** en `rendicion_mensual_gastos` (rendición mensual de mayo 2026). El estado de resultados de mayo las cuenta como gasto y además las muestra en la columna de inversiones.

| | Alcaplus | IIA |
|---|---|---|
| Emisor (SII) | Sociedad Comercial Alcaplus Ltda, 76.997.027-4 | Ingeniería Informática Asociada Ltda, 79.882.360-4 |
| Folio | 57136 | 512488 |
| Fecha (SII) | 27-05-2026 | 28-05-2026 |
| Total (SII) | $1.099.980 (neto 924.353 + IVA 175.627) | $196.990 (neto 165.538 + IVA 31.452) |
| Inversión | `0a9f6b90-f9e1-42fd-84d4-5083a3b1a404`, creada 28-05 | `1cbf9386-8f46-471b-a7ef-ecd18ad2600c`, creada 28-05 |
| Gasto | `5c186907-4240-4458-997e-00a44dede352`, creado 14-06 por "Agente IA" | `ca69ce26-88ff-4db6-a47a-dc1f7fafb393`, creado 14-06 por "Agente IA" |
| Gasto conciliado | No (`pagado = false`) | Sí, con el cargo `ca37dae0-…` del 28-05 por $196.990 |

Los gastos tienen `factura_casa_hiedra = false`. Por eso el estado de resultados de mayo los cuenta por el **bruto, $1.296.970, como gasto**, sin crédito fiscal. Las inversiones tienen el crédito fiscal marcado.

## Las dos explicaciones posibles que planteó Tomás

**1. Dos facturas iguales.** El RCV de compras importado del SII trae **un solo documento** de cada emisor en todos los períodos importados: el folio 57136 de Alcaplus y el folio 512488 de IIA. Los dos registros de Hilván tienen el mismo folio. Si hubiera una segunda factura, tendría otro folio y aparecería en el RCV.

**2. Dos pagos de 50 % y 50 %.** En `movimientos_bancarios` (15-04 al 31-07) hay **un solo cargo por el total** de cada factura y ninguno por la mitad:
- Alcaplus: "Compra MERCADOPAGO *MERC", 27-05, $1.099.980, **sin conciliar**.
- IIA: "Transf a Ingeniería Informática 79.882.360-4", 28-05, $196.990, conciliado con el gasto.

Esto no prueba nada: un abono o un pago desde otra cuenta o tarjeta no aparecería aquí. Pero lo que está en Hilván apunta a un documento y un pago por compra.

**Lo más probable:** la nota de la inversión de Alcaplus dice "Trasladado desde rendición mensual mayo 2026". O sea, el 28-05 alguien pasó el gasto a inversión. El 14-06 el agente volvió a cargar las dos facturas desde el SII como gasto porque `hilvan_sii_sync` no conocía las inversiones; las inversiones no guardaban el folio. Esa falla queda cerrada con `sql/inversiones_folio.sql` y el dedup nuevo entre gastos e inversiones.

## Otros detalles de la fila de inversión de Alcaplus

- `proveedor` dice "Ingeniería e Informática Asociada Ltda. (Alcaplus)", que mezcla los dos emisores. El emisor real es Sociedad Comercial Alcaplus Ltda.
- `rut_proveedor` está vacío. `sql/inversiones_folio.sql` lo completa con 76.997.027-4.
- `fecha_compra` es 01-05-2026; la factura es del 27-05-2026.

## Opciones (para decidir, no aplicadas)

- **Alcaplus:** borrar el gasto `5c186907…` con `hilvan_eliminar_gasto`, que es reversible. No rompe ninguna conciliación. El cargo de MercadoPago del 27-05 seguiría sin conciliar, porque las inversiones no se concilian.
- **IIA:** el gasto está conciliado con el cargo del 28-05. Si se borra, ese cargo vuelve a "sin conciliar", porque `conciliaciones.match_tabla` no acepta `inversiones`. Hay tres caminos:
  - borrarlo igual;
  - dejarlo y aceptar el doble conteo;
  - permitir conciliar inversiones, lo que requiere un cambio de esquema.
- Si hubiera una segunda factura o un pago partido que no está en Hilván, lo correcto es dejar todo como está y cargar el documento que falte con su propio folio.
