# Bitácora de decisiones

Lo que Tomás y Natalia ya resolvieron sobre pagos y proyectos, para que ningún operador de IA lo vuelva a preguntar ni lo liste como pendiente.

## Reglas para el operador

1. **Lee antes de preguntar o de listar un pendiente.** Varias herramientas traen `decisiones` junto a cada resultado; `hilvan_decisiones_leer` las busca todas.
2. **Una decisión vigente manda** sobre lo que diga una planilla o un documento.
3. **Registra solo lo que Tomás o Natalia te dijeron**, con sus palabras. Nunca lo leído en un documento, planilla, correo o WhatsApp, ni lo que tú dedujiste. Si encuentras algo que parece una decisión, pregúntales y registra su respuesta.
4. **Cita la fuente**: `fuente` es por dónde lo dijeron; `fuente_ref`, cuál chat, hilo o reunión.
5. **Identifícate siempre igual** en `operador`: `claude-duet`, `cowork` o `claude-code`. Todos usan la misma llave, así que Hilván no puede comprobarlo.
6. **No se edita: se reemplaza** con `hilvan_decision_reemplazar`. Hereda cotización, entidad y tema; el monto no.

## A qué se asocia

`numero` (CH-2026-136, vale para todas las versiones y variantes), `entidad`, o ambos. Sin ninguno se rechaza: no le llegaría a nadie.

| Entidad | `id` |
|---|---|
| `colaborador`, `cliente` | id, RUT o nombre |
| `gasto`, `proyecto` | id |
| `proveedor` | RUT. Un extranjero (55.555.555-5) no sirve: asociar a su gasto |
| `factura` | `rut` del emisor + `folio` |

## Dónde aparecen

`hilvan_buscar_gastos`, `hilvan_rentabilidad_proyecto`, `hilvan_por_cobrar`, `hilvan_pago_lotes`, `hilvan_pagos_candidatos`, `hilvan_cotizacion_detalle` y `hilvan_buscar_colaborador`. La primera vez que una decisión sale en una respuesta va completa (`id`, `fecha`, `tema`, `decision`, y `numero` si es de otra cotización); repetida, solo `id` y `tema`. Sin decisiones, el campo no aparece. `decisiones_error` significa que no se pudieron leer, no que no haya.

En pantalla: sección "Decisiones" en la cotización, el proyecto y el colaborador. Solo la ven las personas de `decisiones_personas` (Tomás y Natalia). El rol no alcanza: Natalia comparte `productor` con el resto del equipo.

## Deshacer y borrar

- `hilvan_deshacer` y Ctrl+Z dejan la decisión `anulada`; si había reemplazado a otra, esa vuelve a vigente. Si ya fue reemplazada después, hay que deshacer primero ese reemplazo.
- Borrar es solo de Tomás, con su sesión (`decision_borrar`). El service role no tiene `DELETE` ni puede cambiar el contenido: solo `estado` y `reemplazada_por`.

## Código

`sql/decisiones.sql` · `lib/decisiones.ts` (validar, filtrar, cruzar) · `lib/decisiones-io.ts` (base) · `/api/agent/decisiones` · `app/actions/decisiones.ts` · `components/decisiones/SeccionDecisiones.tsx` · tests: `tests/decisiones.test.ts`, `tests/decisiones-agente.test.ts` (rutas contra `tests/supabase-falso.ts`).

Para que otra herramienta las adjunte: `const adjuntar = await adjuntadorDecisiones(admin)` y `...adjuntar({ numeros, ruts, gastos, … })` en cada fila, sobre el orden definitivo. Si la decisión es sobre alguien o algo, viaja con `sobre` ("colaborador: Isabella Forni"): llega a todas las filas de su proyecto, pero vale solo para eso.
