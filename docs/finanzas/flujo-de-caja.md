# Flujo de caja

Cuánto hay, cuánto falta por entrar y salir, y cuándo aprieta. Está en
`/financiero/flujo` y en `hilvan_caja_linea_tiempo`: el mismo cálculo.

**Nada de esto mueve plata.** Tampoco cambia una factura, un gasto ni una
cotización: solo guarda lo que la proyección supone.

## De dónde sale cada cosa

| Qué | Monto | Cuándo |
|---|---|---|
| Saldo de partida | Último saldo conocido de Santander y la chequera BancoEstado, más o menos lo que Hilván sabe que pasó después | Con más de 3 días dice "desactualizado" |
| Factura emitida | Total con IVA | Emisión + plazo del cliente (30 días si no tiene) |
| Factura atrasada | Total | Hasta 30 días de atraso: se espera en 7 días. Más: no suma hasta que tenga fecha |
| Factura cedida a factoring | Solo la retención que falta | La fecha que dé el factoring; sin fecha no suma |
| Cotización aprobada sin facturar | Total con IVA | Con su OC o HES confirmada, desde hoy; si no, 15 días más. Siempre "por confirmar". Su IVA y PPM salen el mes siguiente |
| Factura de compra | Total con IVA, el del SII si está | Fecha del documento + 30 |
| Boleta de honorarios | Líquido | Documento + 30. La retención (15,25%) sale en el F29 del mes siguiente |
| Sueldo de Tomás, tarjeta | Estimado, reemplazable mes a mes | Día 5 |
| Contador, Previred, F29 | Estimado, reemplazable mes a mes | Día 13: se le deposita al contador antes de que venzan (Previred el 13, F29 el 20) |
| Créditos | Cuotas pendientes | Su vencimiento |
| Movimiento manual | El que se anotó | El que se anotó; puede repetirse cada mes |

- **Estados**: confirmado, estimado, por confirmar.
- **Solo confirmado** es el peor caso: entra solo lo confirmado y sale todo.
- **EIRL Producciones Culturales**: caja aparte (`caja='cultural'`).
- Lo cobrado o pagado sale solo cuando se concilia. El historial queda.

## Para el operador

1. Antes de decir si alcanza, mira `saldo_partida`. Di siempre de qué fecha es el
   saldo. Si viene `aviso_saldo`, falta el de una cuenta: pídelo.
2. "¿Y si X paga más tarde?" se responde con `escenario`. No se guarda.
3. "X paga el viernes" sí se guarda: `hilvan_caja_fijar_fecha`, con quién lo dijo.
4. `hilvan_caja_movimiento_manual` es para lo que **no** tiene documento. Con
   factura, boleta, cuota o cotización se contaría dos veces.
5. Todo lo que escribe va en dos pasos: sin `confirmar` devuelve `haria`; se le
   muestra a la persona y, con su sí, se repite con `confirmar=true`.
6. `no_suman` y `por_revisar` se mencionan aparte. No se suman al saldo.
7. `hilvan_factura_cedida` saca la factura de todos los "por cobrar" de Hilván.
8. Nunca un saldo calculado: solo el que muestra el banco o trae la cartola.

## Para quien toca el código

- `lib/caja.ts` es puro y corre también en el navegador (los escenarios). Reglas y
  constantes están ahí. Tests: `tests/caja.test.ts`.
- `lib/caja-io.ts` lee la base. `lib/caja-escribir.ts` valida y arma los pasos de
  cada escritura; lo usan la pantalla y el operador. Tests: `tests/caja-agente.test.ts`.
- Cada movimiento tiene una `clave` estable (`factura:<rut>|<folio>`,
  `gasto:<id>`, `tarjeta:2027-01`…). Los ajustes a mano (`caja_ajustes`) cuelgan de ella.
- Tablas: `sql/flujo_caja.sql`. Sin correrlo, la pantalla y las rutas lo dicen con 503.
