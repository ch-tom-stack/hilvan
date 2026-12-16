// app/api/[transport]/route.ts
//
// Endpoint MCP remoto de Hilván — sirve en https://app.casahiedra.com/api/mcp
// (conector personalizado por URL + token en Claude / Cowork).
//
// NO contiene lógica de negocio: cada tool reenvía a /api/agent/* (la "verdad").
//
// Este es el ÚNICO servidor MCP de Hilván. Hubo uno local por stdio
// (mcp-hilvan/server.mjs) que se eliminó en ago-2026: nadie lo tenía
// configurado, replicaba estas mismas tools a mano y llevaba siete de retraso,
// así que editarlo se sentía como trabajar y no hacía nada. Si alguna vez se
// necesita stdio de nuevo, que sea un proxy a este endpoint, no una copia.
//
// `npm run smoke:mcp` compara las tools que sirve el endpoint contra las
// registradas acá abajo — sirve para confirmar que un deploy llegó.
//
// Auth: Authorization: Bearer ${HILVAN_AGENT_TOKEN}. withMcpAuth valida el token
// antes de exponer cualquier tool (required:true → 401 si falta/no calza). Si la
// env var no está, el token nunca calza → no-configurado (401).
//
// El segmento dinámico [transport] solo captura /api/mcp y /api/sse: los
// segmentos estáticos hermanos (/api/agent/*, /api/upload, /api/parse-factura,
// etc.) tienen prioridad de routing en Next.js y NO se ven afectados.

import { createMcpHandler } from 'mcp-handler'
import { z } from 'zod'
import { ENTIDADES, ESTADOS_DECISION, FUENTES } from '@/lib/decisiones'

export const runtime = 'nodejs'
export const maxDuration = 60

// Headers del request MCP entrante, expuestos por el SDK en extra.requestInfo.
type ToolExtra = { requestInfo?: { headers?: Record<string, string | string[] | undefined> } }

function headerStr(h: Record<string, string | string[] | undefined> | undefined, key: string): string {
  const v = h?.[key]
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '')
}

// Base de la API. En prod usar NEXT_PUBLIC_APP_URL; si está vacío, derivar del
// host del request entrante (mismo origen donde corre el MCP).
function apiBase(extra: ToolExtra): string {
  const env = process.env.NEXT_PUBLIC_APP_URL
  if (env) return env.replace(/\/$/, '')
  const h = extra?.requestInfo?.headers
  const host = headerStr(h, 'host')
  if (host) {
    const proto = headerStr(h, 'x-forwarded-proto') || 'https'
    return `${proto}://${host}`
  }
  return 'http://localhost:3000'
}

// Reenvía a /api/agent/* con el token de servicio.
async function callAgent(
  extra: ToolExtra,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<unknown> {
  const token = process.env.HILVAN_AGENT_TOKEN ?? ''
  const res = await fetch(`${apiBase(extra)}/api/agent${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    data = text
  }
  if (!res.ok) {
    throw new Error(
      `HTTP ${res.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`,
    )
  }
  return data
}

function ok(result: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] }
}

// Cola de la descripción de las herramientas que adjuntan decisiones.
const CON_DECISIONES =
  ' Cada fila trae en `decisiones` lo que Tomás o Natalia ya decidieron sobre ella (texto completo la primera vez; si se repite, solo id y tema). Si trae `sobre`, vale solo para esa persona, proveedor, gasto o factura, aunque salga en otras filas del proyecto. Léelo antes de listar algo como pendiente.'

// Campos comunes de las herramientas de decisiones.
const OPERADOR = z.string().describe('quién eres, siempre el mismo: claude-duet | cowork | claude-code')
const DECIDIDA_POR = z.enum(['tomas', 'natalia']).describe('quién tomó la decisión')
const FUENTE = z.enum(FUENTES).describe('por dónde lo dijo')
const ENTIDAD = z.object({
  tipo: z.enum(ENTIDADES),
  id: z.string().optional().describe('colaborador y cliente: id, RUT o nombre · gasto y proyecto: id · proveedor: RUT'),
  rut: z.string().optional().describe('solo factura: RUT del emisor'),
  folio: z.string().optional().describe('solo factura'),
  nombre: z.string().optional().describe('solo proveedor: su nombre'),
}).describe('a quién o a qué se refiere')

// Campos comunes del flujo de caja.
const CUENTA_CAJA = z.enum(['santander', 'bancoestado', 'eirl_cultural']).describe('santander y bancoestado = cuentas de la empresa; eirl_cultural = la EIRL Producciones Culturales, caja aparte')
// Todo lo que escribe en el flujo de caja se llama dos veces.
const CONFIRMAR = z.boolean().optional().describe('true SOLO después de que la persona dijo que sí. Sin esto no guarda: devuelve qué haría')
const EN_DOS_PASOS = ' Llámala primero sin `confirmar`: no escribe y devuelve en `haria` qué va a guardar. Muéstraselo a la persona y, con su sí, repite con confirmar=true. No paga, no cobra y no cambia ninguna factura ni gasto: solo lo que el flujo de caja supone. Reversible con hilvan_deshacer.'

// Lo lee cada operador al conectarse, antes de usar ninguna herramienta.
const INSTRUCCIONES =
  'Hilván es la gestión interna de Casa Hiedra. Antes de listar un pendiente de pago o de proyecto, o de preguntarle algo a Tomás o Natalia, ' +
  'revisa si ya lo decidieron: varias herramientas devuelven `decisiones` junto a cada resultado y hilvan_decisiones_leer las busca todas. ' +
  'Una decisión vigente manda sobre lo que diga una planilla o un documento. Cuando Tomás o Natalia te digan algo que resuelve un pago o un proyecto, regístralo con hilvan_decision_escribir.'

const baseHandler = createMcpHandler(
  (server) => {
    // ── Lecturas ─────────────────────────────────────────────────────────────
    server.registerTool(
      'hilvan_por_cobrar',
      {
        title: 'Por cobrar',
        description:
          'Lista las cotizaciones facturadas que aún no han sido pagadas, con días de antigüedad (aging).' + CON_DECISIONES,
        inputSchema: {},
      },
      async (_args, extra) => ok(await callAgent(extra as ToolExtra, 'GET', '/por-cobrar')),
    )

    server.registerTool(
      'hilvan_buscar_cotizacion',
      {
        title: 'Buscar cotización',
        description: 'Busca cotizaciones por nombre, número (ej. CH-COT-007), cliente o agencia. Devuelve id, numero, nombre, cliente (la marca), agencia (si hay intermediario), estado, total y fechas de factura/pago.',
        inputSchema: { q: z.string().describe('texto de búsqueda') },
      },
      async ({ q }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/cotizaciones?q=${encodeURIComponent(q)}`)),
    )

    server.registerTool(
      'hilvan_buscar_cliente',
      {
        title: 'Buscar cliente',
        description:
          'Busca clientes por nombre, empresa o RUT. Devuelve id, nombre, empresa, rut, email. Útil para obtener el cliente_id antes de crear una cotización.',
        inputSchema: { q: z.string().describe('nombre, empresa o RUT') },
      },
      async ({ q }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/clientes?q=${encodeURIComponent(q)}`)),
    )

    server.registerTool(
      'hilvan_buscar_colaborador',
      {
        title: 'Buscar colaborador',
        description: 'Busca colaboradores por nombre o RUT.' + CON_DECISIONES,
        inputSchema: { q: z.string().describe('nombre o RUT') },
      },
      async ({ q }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/colaboradores?q=${encodeURIComponent(q)}`)),
    )

    // ── Transferencias masivas Santander y directorio de cuentas ────────────
    server.registerTool(
      'hilvan_cuentas_bancarias',
      {
        title: 'Directorio de cuentas bancarias',
        description:
          'Lista las cuentas de destino conocidas (banco, número, RUT, nombre). Se llena solo con los avisos de Santander: confirmada_por_banco=true significa que ya se le transfirió a esa cuenta. Con sin_colaborador=true deja solo a quienes ya se les pagó pero NO están en Colaboradores: la lista para darlos de alta con hilvan_colaborador_guardar (pasa cuenta_id). Solo lectura.',
        inputSchema: {
          q: z.string().optional().describe('RUT o parte del nombre'),
          sin_colaborador: z.boolean().optional(),
        },
      },
      async ({ q, sin_colaborador }, extra) => {
        const params = new URLSearchParams()
        if (q) params.set('q', q)
        if (sin_colaborador) params.set('sin_colaborador', 'true')
        const qs = params.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/cuentas-bancarias${qs ? `?${qs}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_cuenta_bancaria_agregar',
      {
        title: 'Agregar cuenta bancaria',
        description:
          'Agrega a mano una cuenta de destino (ej. la que un colaborador mandó por correo). banco = nombre ("Banco de Chile", "BancoEstado", "Falabella"…) o código CMF de 3 dígitos. Queda sin confirmar hasta que el banco le transfiera. Nunca inventes un número de cuenta: solo uno que el usuario o un documento te haya dado. Reversible con hilvan_deshacer. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          rut: z.string(),
          nombre: z.string(),
          banco: z.string(),
          numero_cuenta: z.string(),
          tipo_cuenta: z.enum(['corriente', 'vista', 'ahorro']).optional(),
          email: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cuentas-bancarias', args)),
    )

    server.registerTool(
      'hilvan_colaborador_guardar',
      {
        title: 'Crear o completar colaborador',
        description:
          'Crea un colaborador o completa uno existente (se busca por RUT; solo escribe los campos que pasas). Para dar de alta a alguien del directorio de cuentas, pasa su cuenta_id (de hilvan_cuentas_bancarias): copia banco, tipo y número de cuenta, y el nombre si no mandas otro. tipo_documento: boleta | bet | factura | sin_documento | contratado. Reversible con hilvan_deshacer (crear → borra; editar → restaura). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          rut: z.string(),
          nombre: z.string().optional(),
          email: z.string().optional(),
          telefono: z.string().optional(),
          tipo_persona: z.enum(['natural', 'empresa']).optional(),
          razon_social: z.string().optional(),
          tipo_documento: z.enum(['boleta', 'bet', 'factura', 'sin_documento', 'contratado']).optional(),
          rol_habitual: z.string().optional(),
          especialidades: z.array(z.string()).optional(),
          cuenta_id: z.string().optional().describe('id de hilvan_cuentas_bancarias (del mismo RUT)'),
          banco: z.string().optional().describe('solo si no pasas cuenta_id'),
          tipo_cuenta: z.enum(['corriente', 'vista', 'ahorro']).optional(),
          numero_cuenta: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/colaborador-guardar', args)),
    )

    server.registerTool(
      'hilvan_pagos_candidatos',
      {
        title: 'Qué se puede pagar',
        description:
          'Lo que se puede meter en una transferencia masiva: la nómina del mes (personas, montos, si tienen cuenta) y los gastos aprobados sin pagar (boletas de proyecto y BH mensuales), con monto NETO a transferir y si se conoce la cuenta del emisor. Solo lectura.' + CON_DECISIONES,
        inputSchema: {},
      },
      async (_args, extra) => ok(await callAgent(extra as ToolExtra, 'GET', '/pago-lote?candidatos=true')),
    )

    server.registerTool(
      'hilvan_pago_lote_crear',
      {
        title: 'Armar transferencia masiva',
        description:
          'Arma un lote de transferencia masiva de Santander: nomina=true agrega la nómina del mes; gastos=[{tabla, id}] (de hilvan_pagos_candidatos) paga esas boletas por su NETO con glosa "BH <folio>"; pagos=[{rut, monto, glosa}] para pagos sueltos. Hilván pone la cuenta conocida de cada RUT y avisa si a esa persona ya se le transfirió el mismo monto hace poco (posible pago doble) o si el gasto ya está en otro lote. Usa solo_revisar=true primero para mostrar el detalle al usuario. El lote nace en borrador: la planilla para Office Banking la descarga una persona desde la url. Reversible con hilvan_deshacer mientras ningún pago haya llegado al banco. CONFIRMA con el usuario antes de llamar sin solo_revisar.',
        inputSchema: {
          nombre: z.string().optional(),
          fecha: z.string().optional().describe('YYYY-MM-DD, fecha en que se paga (default hoy)'),
          nomina: z.boolean().optional(),
          gastos: z.array(z.object({ tabla: z.enum(['rendicion_gastos', 'rendicion_mensual_gastos']), id: z.string() })).optional(),
          pagos: z.array(z.object({ rut: z.string(), monto: z.number(), glosa: z.string().optional(), nombre: z.string().optional(), email: z.string().optional() })).optional(),
          notas: z.string().optional(),
          solo_revisar: z.boolean().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/pago-lote', args)),
    )

    server.registerTool(
      'hilvan_pago_lotes',
      {
        title: 'Estado de transferencias masivas',
        description:
          'Lista los lotes de transferencia masiva con cada pago (pendiente / pagado / anulado), sus errores y avisos, y la url para descargar la planilla. Antes de responder corre el cierre: los pagos cuyo cargo ya llegó del banco (aviso o cartola, mismo RUT y monto) quedan pagados, y su gasto de origen queda pagado sin conciliar (concílialo con hilvan_conciliar usando movimiento_id). Solo lectura salvo ese cierre automático.' + CON_DECISIONES,
        inputSchema: {
          id: z.string().optional().describe('un lote'),
          estado: z.enum(['borrador', 'generado', 'cerrado']).optional(),
        },
      },
      async ({ id, estado }, extra) => {
        const params = new URLSearchParams()
        if (id) params.set('id', id)
        if (estado) params.set('estado', estado)
        const qs = params.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/pago-lote${qs ? `?${qs}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_pago_lote_editar',
      {
        title: 'Corregir un pago de un lote',
        description:
          'Corrige un pago de un lote que aún no llegó al banco: accion="anular" | "reactivar" | "editar" (monto, glosa, o cuenta_id de hilvan_cuentas_bancarias del mismo RUT para ponerle cuenta). Reversible con hilvan_deshacer. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          item_id: z.string(),
          accion: z.enum(['anular', 'reactivar', 'editar']),
          monto: z.number().optional(),
          glosa: z.string().optional(),
          cuenta_id: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'PATCH', '/pago-lote', args)),
    )

    server.registerTool(
      'hilvan_rendicion_mensual',
      {
        title: 'Rendición mensual',
        description:
          'Obtiene la rendición de costos mensuales de un período (YYYY-MM) con sus gastos.',
        inputSchema: { periodo: z.string().describe('YYYY-MM') },
      },
      async ({ periodo }, extra) =>
        ok(
          await callAgent(
            extra as ToolExtra,
            'GET',
            `/rendicion-mensual?periodo=${encodeURIComponent(periodo)}`,
          ),
        ),
    )

    server.registerTool(
      'hilvan_acciones',
      {
        title: 'Acciones del agente',
        description:
          'Lista las últimas acciones que el agente registró (log de auditoría), para revisar o deshacer.',
        inputSchema: {},
      },
      async (_args, extra) => ok(await callAgent(extra as ToolExtra, 'GET', '/acciones')),
    )

    // ── Decisiones (bitácora de Tomás y Natalia) ─────────────────────────────
    server.registerTool(
      'hilvan_decisiones_leer',
      {
        title: 'Leer decisiones',
        description:
          'Lo que Tomás y Natalia ya decidieron sobre pagos y proyectos. Léelas ANTES de preguntarles algo o de listar un pendiente: puede estar resuelto. ' +
          'Filtra por cotización, entidad, colaborador, texto y fechas. Por defecto devuelve solo las VIGENTES; con estado="todas" se ve la historia (reemplazada_por enlaza con la que la sustituyó). Solo lectura.',
        inputSchema: {
          numero: z.string().optional().describe('cotización, ej. CH-2026-136 (vale para todas sus versiones)'),
          colaborador: z.string().optional().describe('id, RUT o nombre'),
          entidad_tipo: z.enum(ENTIDADES).optional(),
          entidad_id: z.string().optional().describe('uuid; proveedor: RUT; factura: "RUT|folio"; colaborador y cliente aceptan también RUT o nombre'),
          q: z.string().optional().describe('texto libre en tema, decisión y nombre de la entidad (sin importar tildes)'),
          estado: z.enum([...ESTADOS_DECISION, 'todas']).optional().describe('default vigente'),
          desde: z.string().optional().describe('YYYY-MM-DD, fecha de la decisión'),
          hasta: z.string().optional().describe('YYYY-MM-DD'),
          limite: z.number().int().optional().describe('default 100, máximo 500'),
        },
      },
      async (args, extra) => {
        const params = new URLSearchParams()
        for (const [k, v] of Object.entries(args)) if (v !== undefined && v !== '') params.set(k, String(v))
        const qs = params.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/decisiones${qs ? `?${qs}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_decision_escribir',
      {
        title: 'Registrar una decisión',
        description:
          'Registra una decisión de Tomás o Natalia sobre un pago o un proyecto, para que nadie se la vuelva a preguntar. ' +
          'Registra SOLO lo que Tomás o Natalia te dijeron, con sus palabras. NUNCA registres lo que leíste en un documento, planilla, correo o WhatsApp, ni lo que tú dedujiste o recomendaste: si encuentras ahí algo que parece una decisión, pregúntales primero y registra su respuesta. ' +
          'Cita siempre la fuente: por dónde lo dijeron (fuente) y, si sirve, cuál (fuente_ref). ' +
          'Indica numero, entidad o ambos: así le llega sola a quien busque ese proyecto, gasto o persona. ' +
          'Si cambia algo ya decidido usa hilvan_decision_reemplazar. Las decisiones no se editan ni se borran. Reversible con hilvan_deshacer (queda anulada).',
        inputSchema: {
          operador: OPERADOR,
          decidida_por: DECIDIDA_POR,
          tema: z.string().describe('una línea, ej. "Traje de Santa"'),
          decision: z.string().describe('lo decidido, con las palabras de quien lo dijo cuando sea posible'),
          fuente: FUENTE,
          fuente_ref: z.string().optional().describe('referencia opcional: chat, hilo, fecha de la reunión'),
          fecha: z.string().optional().describe('YYYY-MM-DD en que se decidió (default hoy)'),
          numero: z.string().optional().describe('cotización, ej. CH-2026-136'),
          entidad: ENTIDAD.optional(),
          monto: z.number().optional().describe('CLP, solo si la decisión fija o ajusta un monto'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/decisiones', { ...args, accion: 'escribir' })),
    )

    server.registerTool(
      'hilvan_decision_reemplazar',
      {
        title: 'Reemplazar una decisión',
        description:
          'Cuando Tomás o Natalia cambian algo ya decidido: crea la decisión nueva y marca la anterior como reemplazada, sin borrarla. ' +
          'Vale la misma regla que en hilvan_decision_escribir: SOLO lo que Tomás o Natalia te dijeron, nunca lo leído en un documento o correo, y citando la fuente. ' +
          'numero, entidad y tema se heredan de la anterior si no los indicas; el monto NO se hereda. Solo se reemplaza una vigente. Reversible con hilvan_deshacer (la nueva queda anulada y la anterior vuelve a vigente).',
        inputSchema: {
          decision_id: z.string().describe('id de la decisión vigente que se reemplaza'),
          operador: OPERADOR,
          decidida_por: DECIDIDA_POR,
          decision: z.string().describe('lo que vale ahora'),
          fuente: FUENTE,
          fuente_ref: z.string().optional(),
          tema: z.string().optional(),
          fecha: z.string().optional().describe('YYYY-MM-DD (default hoy)'),
          numero: z.string().optional(),
          entidad: ENTIDAD.optional(),
          monto: z.number().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/decisiones', { ...args, accion: 'reemplazar' })),
    )

    // ── Escrituras ───────────────────────────────────────────────────────────
    server.registerTool(
      'hilvan_crear_cliente',
      {
        title: 'Crear cliente',
        description:
          'Crea un cliente nuevo (igual que en la app). Devuelve {id, nombre}. Reversible con hilvan_deshacer. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          nombre: z.string(),
          empresa: z.string().optional(),
          email: z.string().optional(),
          telefono: z.string().optional(),
          rut: z.string().optional(),
          direccion: z.string().optional(),
          ciudad: z.string().optional(),
          pais: z.string().optional(),
          notas: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cliente', args)),
    )

    server.registerTool(
      'hilvan_editar_cliente',
      {
        title: 'Editar cliente',
        description:
          'Edita datos de un cliente existente (típico: cargarle el RUT para que el auto-match de facturas emitidas suba a confianza alta). Solo cambia los campos que pases. Reversible con hilvan_deshacer (restaura el valor previo). Usa hilvan_buscar_cliente para obtener el cliente_id.',
        inputSchema: {
          cliente_id: z.string().describe('id del cliente a editar'),
          rut: z.string().optional().describe('RUT, ej. 77551028-5'),
          nombre: z.string().optional(),
          empresa: z.string().optional(),
          email: z.string().optional(),
          telefono: z.string().optional(),
          direccion: z.string().optional(),
          ciudad: z.string().optional(),
          pais: z.string().optional(),
          notas: z.string().optional(),
          plazo_pago_dias: z.number().int().min(0).max(365).nullable().optional()
            .describe('a cuántos días paga sus facturas (lo usa el flujo de caja). Se aplica a todas las fichas con el mismo RUT. null = 30, el plazo general'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cliente-editar', args)),
    )

    server.registerTool(
      'hilvan_crear_codigo',
      {
        title: 'Crear código de descuento',
        description:
          'Emite un código de descuento para arriendo (tipo CH10-XXXXX) a mano — para un trato o persona puntual. Idempotente por correo: si ese correo ya tiene uno vigente, devuelve el mismo. Se APILA con la promo y el descuento por volumen en el cotizador web. enviar_correo=true le manda el código al correo. pct default 10, dias default 90. Reversible con hilvan_deshacer.',
        inputSchema: {
          email: z.string().describe('correo del cliente'),
          nombre: z.string().optional(),
          pct: z.number().optional().describe('% de descuento (1–50, default 10)'),
          dias: z.number().optional().describe('días de vigencia (default 90)'),
          enviar_correo: z.boolean().optional().describe('si true, le manda el código por correo'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/codigo-crear', args)),
    )

    server.registerTool(
      'hilvan_listar_codigos',
      {
        title: 'Listar códigos de descuento',
        description:
          'Lista los códigos de descuento con su estado (emitido/usado/vencido/anulado), correo y vencimiento. Filtra por estado o correo. Solo lectura.',
        inputSchema: {
          estado: z.enum(['emitido', 'usado', 'vencido', 'anulado', 'todos']).optional(),
          email: z.string().optional().describe('filtrar por correo (parcial)'),
          limite: z.number().optional(),
        },
      },
      async (args, extra) => {
        const qs = new URLSearchParams(
          Object.entries(args as Record<string, unknown>).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]),
        ).toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/codigos${qs ? `?${qs}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_gestionar_codigo',
      {
        title: 'Usar o anular un código',
        description:
          'accion="usar" quema el código (marca usado — hazlo al CONFIRMAR la reserva para que no se reutilice). accion="anular" lo mata. Reversible con hilvan_deshacer.',
        inputSchema: {
          codigo: z.string().describe('ej. CH10-K7M2P'),
          accion: z.enum(['usar', 'anular']),
          cotizacion_id: z.string().optional().describe('cotización que lo usó (solo con accion=usar)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/codigo-estado', args)),
    )

    server.registerTool(
      'hilvan_crear_cotizacion',
      {
        title: 'Crear cotización',
        description:
          'Crea una cotización COMPLETA, idéntica a la de un usuario y 100% editable en la app después. Define nombre (requerido) y, opcionalmente, cliente final —la marca— (cliente_id o cliente_nombre_libre), agencia intermediaria (agencia_id o agencia_nombre_libre), proyecto, IVA, descuento global, notas y la estructura de departamentos → subgrupos → ítems. Si no entregas departamentos, crea los 8 por defecto (como "Nueva cotización"). Vigencia: 15 días hábiles salvo que pases vigencia_dias_habiles o vigencia_texto (condición propia que reemplaza la leyenda). Para importar cotizaciones HISTÓRICAS (pre-Hilván): pasa serie="ARCH" (numeración propia CH-ARCH-001… que no toca el contador activo) + historica=true (flag es_archivo, queda fuera de métricas). Devuelve {cotizacion_id, numero, url}. Reversible con hilvan_deshacer (borra todo en cascada). CONFIRMA con el usuario antes de llamar; crea una cotización editable en la app.',
        inputSchema: {
          nombre: z.string(),
          cliente_id: z.string().optional(),
          cliente_nombre_libre: z.string().optional(),
          cliente_email_libre: z.string().optional(),
          agencia_id: z.string().optional().describe('uuid de clientes: agencia intermediaria (opcional)'),
          agencia_nombre_libre: z.string().optional().describe('agencia intermediaria como texto libre (opcional)'),
          proyecto_id: z.string().optional(),
          con_iva: z.boolean().optional().describe('default true'),
          formato_pdf: z.enum(['simple', 'detallado']).optional().describe('default detallado'),
          descuento_global: z.number().optional(),
          descuento_global_tipo: z.enum(['porcentaje', 'monto']).optional(),
          descripcion: z.string().optional(),
          notas_internas: z.string().optional(),
          notas_cliente: z.string().optional(),
          fecha_factura_emitida: z.string().optional().describe('YYYY-MM-DD'),
          numero_factura: z.string().optional(),
          serie: z.string().optional().describe('serie alternativa de numeración, solo letras 2-8 (ej. "ARCH" → CH-ARCH-001); default: serie activa CH-{año}-NNN'),
          historica: z.boolean().optional().describe('true = cotización de archivo (es_archivo): fuera de métricas/pipeline. default false'),
          vigencia_dias_habiles: z.number().int().optional().describe('vigencia en días hábiles desde la emisión (descuenta fines de semana y feriados de Chile). default 15'),
          vigencia_texto: z.string().optional().describe('condición propia que REEMPLAZA la leyenda de días hábiles, ej. "Valores válidos para grabaciones realizadas en enero de 2027". Úsalo cuando la condición no se expresa en días; no la repitas en notas_cliente'),
          departamentos: z
            .array(
              z.object({
                nombre: z.string(),
                orden: z.number().optional(),
                items: z.array(z.record(z.string(), z.any())).optional(),
                subgrupos: z
                  .array(
                    z.object({
                      nombre: z.string(),
                      orden: z.number().optional(),
                      items: z.array(z.record(z.string(), z.any())).optional(),
                    }),
                  )
                  .optional(),
              }),
            )
            .optional()
            .describe(
              'estructura completa; cada ítem: {tipo(rol|equipo_ch|equipo_externo|servicio|consumible|post_produccion|locacion|cast|otro), nombre, descripcion?, precio_cliente?, precio_neto_proveedor?, precio_bruto?, cantidad?, dias?, unidad?(día|hora|jornada|unidad|proyecto), incluido?, con_boleta?, tasa_boleta?, descuento_item?, descuento_item_tipo?, equipo_id?, tarifa_id?, orden?}',
            ),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crear-cotizacion', args)),
    )

    server.registerTool(
      'hilvan_crear_gasto_mensual',
      {
        title: 'Crear gasto mensual',
        description:
          'Registra un gasto/boleta operacional del mes (no asociado a proyecto). Para boletas de honorarios usa tipo_documento="boleta"; el monto puede darse neto o bruto (monto_es) y se persiste el bruto con su retención. CONFIRMA con el usuario antes de llamar esta herramienta.',
        inputSchema: {
          periodo: z.string().describe('YYYY-MM'),
          descripcion: z.string(),
          categoria: z.string().describe('Honorarios, Transporte, etc.'),
          tipo_documento: z
            .string()
            .describe('boleta | factura | boleta_consumo | exenta | sin_documento | nota_credito'),
          monto: z.number(),
          monto_es: z.enum(['neto', 'bruto']),
          rut_emisor: z.string().optional(),
          razon_social_emisor: z.string().optional(),
          factura_casa_hiedra: z.boolean().optional(),
          archivo_url: z.string().optional(),
          fecha_documento: z
            .string()
            .optional()
            .describe('YYYY-MM-DD — fecha real de la boleta/documento (para cuadre por mes y retención por año)'),
          folio: z.string().optional().describe('folio del documento SII (para deduplicar por RUT+folio)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/gasto-mensual', args)),
    )

    server.registerTool(
      'hilvan_crear_gasto_proyecto',
      {
        title: 'Crear gasto de proyecto',
        description:
          'Registra un gasto/boleta asociado al ítem de una cotización (proyecto). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          cotizacion_item_id: z.string().optional(),
          rendicion_id: z.string().optional(),
          tipo: z.string().optional(),
          descripcion: z.string(),
          tipo_documento: z.string(),
          monto: z.number(),
          monto_es: z.enum(['neto', 'bruto']),
          rut_emisor: z.string().optional(),
          razon_social_emisor: z.string().optional(),
          archivo_url: z.string().optional(),
          fecha_documento: z
            .string()
            .optional()
            .describe('YYYY-MM-DD — fecha real de la boleta/documento (para cuadre por mes y retención por año)'),
          folio: z.string().optional().describe('folio del documento SII (para deduplicar por RUT+folio)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/gasto-proyecto', args)),
    )

    server.registerTool(
      'hilvan_registrar_pago',
      {
        title: 'Registrar pago',
        description:
          'Marca una cotización como pagada (fecha_pago_recibido). Opcionalmente registra la factura emitida. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          cotizacion_id: z.string(),
          fecha_pago_recibido: z.string().describe('YYYY-MM-DD'),
          fecha_factura_emitida: z.string().describe('YYYY-MM-DD').optional(),
          numero_factura: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/pago-recibido', args)),
    )

    server.registerTool(
      'hilvan_registrar_factura_emitida',
      {
        title: 'Registrar factura emitida',
        description:
          'Marca la factura EMITIDA de una cotización (fecha_factura_emitida + número opcional), separado del pago. NO toca la fecha de pago. Útil para registrar las ventas del RCV. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          cotizacion_id: z.string(),
          fecha_factura_emitida: z.string().describe('YYYY-MM-DD'),
          numero_factura: z.string().optional(),
        },
      },
      async (args, extra) =>
        ok(await callAgent(extra as ToolExtra, 'POST', '/registrar-factura-emitida', args)),
    )

    server.registerTool(
      'hilvan_crear_gastos_bulk',
      {
        title: 'Crear gastos en bloque',
        description:
          'Carga masiva de boletas/facturas (RCV del SII). Recibe un array `gastos` donde cada fila YA viene clasificada con su `origen`: "mensual" (gasto operacional del mes) o "proyecto" (asociado a un cotizacion_item_id). Valida TODAS las filas antes de escribir; si una es inválida no inserta ninguna. Reversible en bloque con hilvan_deshacer. CONFIRMA con el usuario antes de llamar (las filas ya deben venir clasificadas y las dudosas resueltas).',
        inputSchema: {
          gastos: z
            .array(
              z.object({
                origen: z.enum(['mensual', 'proyecto']).describe('clasificación de la fila'),
                tipo_documento: z
                  .string()
                  .describe('boleta | factura | boleta_consumo | exenta | sin_documento | nota_credito'),
                monto: z.number(),
                monto_es: z.enum(['neto', 'bruto']),
                descripcion: z.string(),
                // mensual:
                periodo: z.string().optional().describe('YYYY-MM (requerido si origen=mensual)'),
                categoria: z.string().optional().describe('requerido si origen=mensual'),
                // proyecto:
                cotizacion_item_id: z
                  .string()
                  .optional()
                  .describe('UUID del ítem de cotización (requerido si origen=proyecto)'),
                tipo: z.string().optional().describe('tipo de gasto de proyecto'),
                // comunes opcionales:
                rut_emisor: z.string().optional(),
                razon_social_emisor: z.string().optional(),
                folio: z.string().optional().describe('folio del documento SII'),
                fecha_documento: z.string().optional().describe('YYYY-MM-DD'),
                factura_casa_hiedra: z.boolean().optional(),
              }),
            )
            .describe('filas de gastos ya clasificadas'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crear-gastos-bulk', args)),
    )

    server.registerTool(
      'hilvan_sii_sync',
      {
        title: 'Documentos del SII importados (RCV compras + honorarios)',
        description:
          'SOLO LECTURA. Entrega las FACTURAS COMPRADAS/RECIBIDAS (RCV compras), las NOTAS DE CRÉDITO recibidas (dte 61, en `notas_credito`) y las BOLETAS DE HONORARIOS RECIBIDAS (`honorarios`) de un período, ya normalizadas, marcando cuáles YA están cargadas (ya_cargado por rut+folio). Lee lo IMPORTADO del SII (sii_documentos); no consulta al SII en vivo. Si el período no está importado completo responde ERROR: NO lo leas como "no hubo documentos" ni lo reintentes; pide la importación con hilvan_sii_solicitar_importacion y vuelve cuando hilvan_sii_estado_importacion diga "hecha". NO escribe gastos. Flujo: 1) llamas esto; 2) clasificas las filas NUEVAS de `compras` y `honorarios` (origen mensual/proyecto, categoría o cotizacion_item_id) y las cargas con hilvan_crear_gastos_bulk; 3) las de `notas_credito` NO van por ahí: cárgalas con hilvan_crear_nota_credito (monto en positivo, referencia_folio = la factura que anula). periodo en formato AAAAMM (ej. 202606). incluir_crudo=true muestra el registro original del SII.',
        inputSchema: {
          periodo: z.string().describe('AAAAMM, ej. 202606'),
          tipo: z.enum(['ambos', 'rcv', 'bhe']).optional().describe('qué traer (default ambos)'),
          incluir_crudo: z.boolean().optional().describe('incluye el registro SII original por fila (debug de mapeo)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/sii-sync', args)),
    )

    server.registerTool(
      'hilvan_sii_sync_ventas',
      {
        title: 'Facturas EMITIDAS del SII importadas (RCV ventas)',
        description:
          'SOLO LECTURA. Entrega, desde lo IMPORTADO del SII (sii_documentos; si el período no está importado completo responde ERROR: no reintentes; pide la importación con hilvan_sii_solicitar_importacion y vuelve cuando esté "hecha"), las FACTURAS EMITIDAS por Casa Hiedra (RCV ventas) de un período — DTE 33/34/39 en `facturas` y las NOTAS DE CRÉDITO emitidas (dte 61) en `notas_credito`. Cada fila trae receptor (=cliente), folio, fecha, montos y `cotizacion_sugerida` {id, numero, confianza alta/media} cruzando RUT receptor + monto + fecha; `ya_registrada` marca si ese folio ya está en una cotización. NO escribe en cotizaciones. Flujo: 1) llamas esto; 2) para los matches de confianza ALTA ya confirmados: hilvan_registrar_factura_emitida(cotizacion_id, fecha_factura_emitida, numero_factura=folio); 3) el cobro va por su carril (movimientos/conciliar o registrar_pago). NUNCA inventes el match — si no hay cotizacion_sugerida, pregunta. periodo AAAAMM (ej. 202606). incluir_crudo=true muestra el registro SII original.',
        inputSchema: {
          periodo: z.string().describe('AAAAMM, ej. 202606'),
          incluir_crudo: z.boolean().optional().describe('incluye el registro SII original por fila (debug de mapeo)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/sii-sync-ventas', args)),
    )

    server.registerTool(
      'hilvan_sii_solicitar_importacion',
      {
        title: 'Pedir importación del SII (la procesa el Mac de Tomás)',
        description:
          'Pide importar un período del SII. Hilván NO lee el SII en vivo: la sesión y la clave viven solo en el Mac de Tomás, que revisa cada 5 min si hay pedidos, importa y reporta. Úsala cuando hilvan_sii_sync / hilvan_sii_sync_ventas respondan que el período no está importado o quedó incompleto, o para refrescar un mes que se importó antes de cerrar. Devuelve el pedido y el estado del Mac (en_linea → se procesa en minutos; fuera_de_linea → queda en cola hasta que despierte, avisa a Tomás si es urgente; bloqueado → el SII rechazó el login: NO pidas más, avisa a Tomás). Pedir dos veces el mismo período no duplica. Después revisa con hilvan_sii_estado_importacion; si el pedido queda "fallida", muestra el error a Tomás y no lo vuelvas a pedir. periodo AAAAMM (ej. 202609).',
        inputSchema: {
          periodo: z.string().describe('AAAAMM, ej. 202609'),
          lados: z
            .array(z.enum(['compras', 'ventas', 'bhe']))
            .optional()
            .describe('qué importar (default los tres: compras, ventas y boletas de honorarios)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/sii-solicitar', args)),
    )

    server.registerTool(
      'hilvan_sii_estado_importacion',
      {
        title: 'Estado de las importaciones del SII',
        description:
          'SOLO LECTURA. Cómo va la importación del SII: el Mac de Tomás (en_linea / fuera_de_linea / bloqueado, con su último latido), los últimos pedidos (pendiente → en_curso → hecha | fallida, con resultado o error) y, si pasas periodo, qué lados (compras, ventas, bhe) están importados, si completos y cuándo. Úsala después de hilvan_sii_solicitar_importacion: espera unos minutos entre consultas, no la llames en ráfaga.',
        inputSchema: {
          periodo: z.string().optional().describe('AAAAMM, ej. 202609 (opcional)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/sii-estado', args)),
    )

    server.registerTool(
      'hilvan_referencias_pendientes',
      {
        title: 'OC y HES de lo que falta facturar',
        description:
          'SOLO LECTURA. Cotizaciones aprobadas / en producción SIN factura, cada una con lo que exige el cliente (exige.oc / exige.hes), el estado de su OC y su HES (confirmada | propuesta = por confirmar | falta | no_aplica), sus referencias, y `correos_vistos` (ids de Gmail ya procesados: no los vuelvas a proponer). Úsala para responder "¿qué OC/HES nos falta pedir?" y antes de proponer referencias leídas del correo.',
        inputSchema: {},
      },
      async (_args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/referencias', { accion: 'pendientes' })),
    )

    server.registerTool(
      'hilvan_proponer_referencia',
      {
        title: 'Proponer OC/HES leída de un correo',
        description:
          'Deja una referencia (OC, HES…) como PROPUESTA en una cotización, a partir de un correo. NO confirma: Tomás la confirma con un botón en el Panel de facturación de la cotización (o te lo pide por chat). Si no pasas `referencias`, Hilván las lee del correo con los formatos conocidos: Falabella "Pedido<número>" (OC, fecha de contabilización del cuerpo), Falabella "Nuevo Documento HES" (HES SIN número: el número solo está en el PDF, Tomás lo escribe al confirmar), Unabase "…Orden de Compra Nº <número>…", o texto como "OC y HES …: <n1> <n2>". Idempotente por cotización + correo. Elige la cotización con hilvan_referencias_pendientes (mismo cliente, sin esa referencia, nombre parecido al asunto); si dudas entre varias, pregúntale a Tomás en vez de proponer. Reversible con hilvan_deshacer.',
        inputSchema: {
          cotizacion_id: z.string(),
          correo: z.object({
            id: z.string().describe('id del mensaje de Gmail'),
            remitente: z.string(),
            asunto: z.string(),
            cuerpo: z.string().optional().describe('texto plano del correo (sin la conversación citada si puedes)'),
            fecha: z.string().describe('fecha del correo, ISO'),
          }),
          referencias: z
            .array(z.object({
              tipo: z.enum(['oc', 'hes', 'nota_pedido', 'contrato']),
              folio: z.string().optional(),
              fecha: z.string().optional().describe('YYYY-MM-DD'),
              monto: z.number().optional().describe('neto'),
              glosa: z.string().optional().describe('texto de la línea de la OC'),
            }))
            .optional()
            .describe('solo si el formato no es uno de los conocidos o si leíste el PDF'),
          nota: z.string().optional().describe('por qué esta cotización (corto)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/referencias', { accion: 'proponer', ...args })),
    )

    server.registerTool(
      'hilvan_confirmar_referencia',
      {
        title: 'Confirmar una OC/HES propuesta',
        description:
          'Confirma una referencia PROPUESTA (queda lista para la factura), completando lo que falte: la HES de Falabella llega sin número y Tomás te lo dicta. ÚSALA SOLO cuando Tomás lo pidió explícitamente en esta conversación; si no, dile que la confirme con el botón en el Panel de facturación. Exige folio y fecha. Reversible con hilvan_deshacer.',
        inputSchema: {
          referencia_id: z.string(),
          folio: z.string().optional(),
          fecha: z.string().optional().describe('YYYY-MM-DD'),
          monto: z.number().optional(),
          glosa: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/referencias', { accion: 'confirmar', ...args })),
    )

    server.registerTool(
      'hilvan_buscar_gastos',
      {
        title: 'Buscar gastos',
        description:
          'Busca/lista gastos y boletas (de proyecto y mensuales, en CUALQUIER estado) por texto/RUT, tipo de documento o período. Útil para cruzar qué boletas ya están cargadas.' + CON_DECISIONES,
        inputSchema: {
          q: z.string().optional().describe('texto libre sobre RUT, razón social o descripción'),
          tipo_documento: z
            .string()
            .optional()
            .describe('boleta | factura | boleta_consumo | exenta | sin_documento | nota_credito'),
          periodo: z.string().optional().describe('YYYY-MM'),
          estado: z.string().optional().describe('estado exacto del gasto'),
        },
      },
      async ({ q, tipo_documento, periodo, estado }, extra) => {
        const params = new URLSearchParams()
        if (q) params.set('q', q)
        if (tipo_documento) params.set('tipo_documento', tipo_documento)
        if (periodo) params.set('periodo', periodo)
        if (estado) params.set('estado', estado)
        const qs = params.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/gastos${qs ? `?${qs}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_deshacer',
      {
        title: 'Deshacer acción',
        description:
          'Revierte una escritura previa del agente, usando el accion_id del log de auditoría.',
        inputSchema: { accion_id: z.string() },
      },
      async ({ accion_id }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'POST', '/deshacer', { accion_id })),
    )

    server.registerTool(
      'hilvan_items_cotizacion',
      {
        title: 'Ítems de cotización',
        description:
          'Lista plana de los ítems (con sus IDs) de una cotización por número (ej. CH-COT-005) o id. Cada fila trae item_id, departamento + departamento_id, subgrupo + subgrupo_id (uuid). Necesario para cargar un gasto de proyecto (cotizacion_item_id) y para las herramientas de categorías.',
        inputSchema: {
          numero: z.string().optional().describe('número del grupo, ej. CH-COT-005'),
          cotizacion_id: z.string().optional().describe('UUID de la cotización'),
        },
      },
      async ({ numero, cotizacion_id }, extra) => {
        const params = new URLSearchParams()
        if (numero) params.set('numero', numero)
        if (cotizacion_id) params.set('cotizacion_id', cotizacion_id)
        const qs = params.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/cotizacion-items${qs ? `?${qs}` : ''}`))
      },
    )

    // ── Rodaje ─────────────────────────────────────────────────────────────
    server.registerTool(
      'hilvan_listar_rodajes',
      {
        title: 'Listar rodajes',
        description:
          'Lista/busca rodajes por nombre, estado o número de cotización. Devuelve id, nombre, fecha, estado y número de la cotización asociada.',
        inputSchema: { q: z.string().optional().describe('texto de búsqueda') },
      },
      async ({ q }, extra) =>
        ok(
          await callAgent(
            extra as ToolExtra,
            'GET',
            `/rodajes${q ? `?q=${encodeURIComponent(q)}` : ''}`,
          ),
        ),
    )

    server.registerTool(
      'hilvan_rodaje',
      {
        title: 'Detalle de rodaje',
        description:
          'Detalle de un rodaje: metadata, departamentos, equipo, bloques (con hora calculada) y nº de citaciones. Útil para inspeccionar un borrador sembrado.',
        inputSchema: { id: z.string().describe('UUID del rodaje') },
      },
      async ({ id }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/rodaje?id=${encodeURIComponent(id)}`)),
    )

    server.registerTool(
      'hilvan_sembrar_rodaje',
      {
        title: 'Sembrar rodaje (borrador)',
        description:
          'Crea un BORRADOR de rodaje desde una cotización: metadata (proyecto, cotización) + departamentos + equipo (roles) + un plan esqueleto de bloques (CALL, PRE SET, ALMUERZO, DESMONTAJE, CIERRE). Es un punto de partida que el humano refina. NO envía nada. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          cotizacion_id: z.string().describe('UUID de la cotización aprobada'),
          nombre: z.string().optional().describe('nombre del rodaje; por defecto el de la cotización'),
          fecha: z.string().optional().describe('YYYY-MM-DD'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/sembrar-rodaje', args)),
    )

    server.registerTool(
      'hilvan_crear_rodaje',
      {
        title: 'Crear rodaje',
        description:
          'Crea un rodaje SIN depender de una cotización. Sin cotizacion_id nace VACÍO (sin departamentos ni bloques — el plan se carga después con hilvan_rodaje_bloques); con cotizacion_id hereda departamentos y equipo (como sembrar), pero tampoco crea bloques. hora_call es la base del cálculo de horas del plan (default 08:00). Devuelve {rodaje_id, url}. NO envía nada. Reversible con hilvan_deshacer (borra el rodaje completo). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          nombre: z.string(),
          fecha: z.string().describe('YYYY-MM-DD'),
          locacion: z.string().optional().describe('texto libre'),
          proyecto_id: z.string().optional(),
          cotizacion_id: z.string().optional().describe('si viene, hereda departamentos y equipo'),
          hora_call: z.string().optional().describe('HH:MM, base del cálculo de horas. Default 08:00'),
          notas: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crear-rodaje', args)),
    )

    server.registerTool(
      'hilvan_rodaje_bloques',
      {
        title: 'Plan de jornada (bloques)',
        description:
          'Escribe el plan de jornada de un rodaje. accion="reemplazar" pisa el plan completo (lo natural para cargar una jornada entera de una vez); agregar/editar/mover/eliminar son correcciones puntuales. La HORA de cada bloque NUNCA se escribe: se calcula en cascada desde la hora de call, así mover o eliminar un bloque reacomoda el resto solo. Bloque: {nombre, duracion_min, notas?, departamentos?, personas?} — duracion_min inválida cae a 30, departamentos/personas se anotan como texto en el bloque. Devuelve el plan resultante con horas calculadas. NO envía nada. Reversible con hilvan_deshacer (restaura el plan anterior COMPLETO). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          rodaje_id: z.string(),
          accion: z.enum(['reemplazar', 'agregar', 'editar', 'mover', 'eliminar']),
          bloques: z
            .array(
              z.object({
                nombre: z.string(),
                duracion_min: z.number().optional().describe('minutos; inválido/ausente cae a 30'),
                notas: z.string().optional(),
                departamentos: z.array(z.string()).optional().describe('nombres o ids'),
                personas: z.array(z.string()).optional().describe('ids o nombres del equipo'),
              }),
            )
            .optional()
            .describe('para reemplazar y agregar'),
          bloque_id: z.string().optional().describe('para editar, mover y eliminar'),
          campos: z
            .object({
              nombre: z.string().optional(),
              duracion_min: z.number().optional(),
              notas: z.string().optional(),
            })
            .optional()
            .describe('para editar'),
          orden: z.number().optional().describe('para mover: posición destino (0-based)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/rodaje-bloques', args)),
    )

    server.registerTool(
      'hilvan_rodaje_equipo',
      {
        title: 'Equipo técnico del rodaje',
        description:
          'Gestiona el equipo técnico de un rodaje (sin equipo no hay citaciones). accion="agregar" recibe personas [{colaborador_id?, nombre?, rol, departamento?, llamado?, salida?}]: colaborador_id (de hilvan_buscar_colaborador) trae los datos de la ficha; si la persona no existe como colaborador basta el nombre suelto. llamado/salida en HH:MM — en un rodaje real casi nadie entra y sale a la misma hora. departamento por nombre o id (se crea si no existe en el rodaje). editar/quitar usan persona_id. NO envía nada. Reversible con hilvan_deshacer (restaura el equipo anterior completo). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          rodaje_id: z.string(),
          accion: z.enum(['agregar', 'editar', 'quitar']),
          personas: z
            .array(
              z.object({
                colaborador_id: z.string().optional(),
                nombre: z.string().optional().describe('obligatorio si no hay colaborador_id'),
                rol: z.string().optional(),
                departamento: z.string().optional().describe('nombre o id; se crea si no existe'),
                llamado: z.string().optional().describe('HH:MM'),
                salida: z.string().optional().describe('HH:MM'),
              }),
            )
            .optional()
            .describe('para agregar'),
          persona_id: z.string().optional().describe('para editar y quitar'),
          campos: z
            .object({
              nombre: z.string().optional(),
              rol: z.string().optional(),
              departamento: z.string().optional(),
              llamado: z.string().optional(),
              salida: z.string().optional(),
            })
            .optional()
            .describe('para editar'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/rodaje-equipo', args)),
    )

    server.registerTool(
      'hilvan_editar_rodaje',
      {
        title: 'Editar rodaje',
        description:
          'Edita la metadata de un rodaje ya creado: nombre, fecha, locacion, hora_call, estado (borrador|confirmado|completado) y notas. Solo cambia los campos presentes. NO envía nada. Reversible con hilvan_deshacer (restaura los valores previos). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          rodaje_id: z.string(),
          nombre: z.string().optional(),
          fecha: z.string().optional().describe('YYYY-MM-DD'),
          locacion: z.string().optional(),
          hora_call: z.string().optional().describe('HH:MM'),
          estado: z.enum(['borrador', 'confirmado', 'completado']).optional(),
          notas: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/editar-rodaje', args)),
    )

    server.registerTool(
      'hilvan_generar_citaciones',
      {
        title: 'Generar citaciones (links)',
        description:
          'Crea los links de citación (token único) para cada persona del equipo de un rodaje que aún no tenga citación. NO envía email ni WhatsApp: el envío lo hace siempre un humano desde la app. CONFIRMA con el usuario antes de llamar.',
        inputSchema: { rodaje_id: z.string().describe('UUID del rodaje') },
      },
      async (args, extra) =>
        ok(await callAgent(extra as ToolExtra, 'POST', '/generar-citaciones', args)),
    )

    server.registerTool(
      'hilvan_set_fecha_documento',
      {
        title: 'Editar fecha de documento',
        description:
          'Edita la fecha real del documento (fecha_documento) de un gasto ya cargado. Obtén gasto_id y origen con hilvan_buscar_gastos. Reversible con hilvan_deshacer (restaura la fecha anterior, no borra el gasto). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          gasto_id: z.string(),
          origen: z.enum(['proyecto', 'mensual']),
          fecha_documento: z.string().describe('YYYY-MM-DD'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/gasto-fecha', args)),
    )

    server.registerTool(
      'hilvan_crear_nota_credito',
      {
        title: 'Crear nota de crédito',
        description:
          'Registra una NOTA DE CRÉDITO (NC, Tipo Doc 61 del SII): un documento que RESTA una factura previa. Se guarda como un gasto con monto NEGATIVO (entrega el valor ABSOLUTO en `monto`, >0) y tipo_documento="nota_credito"; NO aplica retención. Para origen="mensual" pasa periodo+categoria; para origen="proyecto" pasa cotizacion_item_id. Usa referencia_folio para dejar trazabilidad de la factura que anula/reduce. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          origen: z.enum(['mensual', 'proyecto']).describe('mensual | proyecto'),
          monto: z.number().describe('valor ABSOLUTO de la NC (>0); se persiste negativo'),
          descripcion: z.string(),
          folio: z.string().optional().describe('folio de la nota de crédito'),
          fecha_documento: z.string().optional().describe('YYYY-MM-DD'),
          rut_emisor: z.string().optional(),
          razon_social_emisor: z.string().optional(),
          referencia_folio: z.string().optional().describe('folio de la factura que la NC anula/reduce'),
          periodo: z.string().optional().describe('YYYY-MM (requerido si origen=mensual)'),
          categoria: z.string().optional().describe('requerido si origen=mensual'),
          cotizacion_item_id: z.string().optional().describe('UUID del ítem (requerido si origen=proyecto)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crear-nota-credito', args)),
    )

    server.registerTool(
      'hilvan_editar_gasto',
      {
        title: 'Editar metadata de gasto',
        description:
          'Corrige metadata de un gasto ya cargado (no recalcula el monto): tipo_documento, folio, o las marcas de auditoría sin_documento_aceptado / folio_compartido / referencia_externa. Obtén gasto_id y origen con hilvan_buscar_gastos. Debe venir al menos un campo. ' +
          'sin_documento_aceptado=true: el gasto no tiene respaldo y se acepta así a propósito → la auditoría lo baja de alta a info. ' +
          'folio_compartido=true: el gasto es parte de una factura que cubre varias cotizaciones (mismo RUT+folio a propósito) → la auditoría no lo marca como duplicado. ' +
          'referencia_externa: número de invoice de un proveedor extranjero sin folio chileno (Anthropic, Spotify, etc.) → resuelve el hallazgo de folio faltante. ' +
          'documento_recibido: false = "pagado/cargado pero el proveedor aún no emitió la boleta/factura" (documento pendiente); true = ya la tenemos. Independiente del pago. ' +
          'Reversible con hilvan_deshacer (restaura los valores previos, no borra el gasto). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          gasto_id: z.string(),
          origen: z.enum(['proyecto', 'mensual']),
          tipo_documento: z
            .string()
            .optional()
            .describe('boleta | boleta_consumo | factura | exenta | sin_documento | nota_credito'),
          folio: z.string().optional().describe('folio del documento SII'),
          sin_documento_aceptado: z
            .boolean()
            .optional()
            .describe('true = sin respaldo aceptado a propósito (baja la alerta a info)'),
          folio_compartido: z
            .boolean()
            .optional()
            .describe('true = parte de una factura que cubre varias cotizaciones (no es duplicado)'),
          referencia_externa: z
            .string()
            .optional()
            .describe('número de invoice de proveedor extranjero sin folio chileno'),
          documento_recibido: z
            .boolean()
            .optional()
            .describe('false = documento (boleta/factura) pendiente de emisión; true = ya la tenemos'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/editar-gasto', args)),
    )

    server.registerTool(
      'hilvan_pagar_gasto',
      {
        title: 'Marcar gasto como pagado',
        description:
          'Marca un gasto (proyecto o mensual) como PAGADO directo: setea pagado=true + fecha_pago (default hoy). Para el caso "tengo el comprobante" sin importar movimiento + conciliar. NO toca `estado` (pago y aprobación son ortogonales) ni crea entrada en el ledger (es "pagado sin conciliar" → cuando llegue la cartola, ese cargo se importa/concilia aparte). Obtén gasto_id y origen con hilvan_buscar_gastos. Reversible con hilvan_deshacer (restaura pagado/fecha_pago previos). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          gasto_id: z.string(),
          origen: z.enum(['proyecto', 'mensual']),
          fecha_pago: z.string().optional().describe('YYYY-MM-DD; default hoy'),
          comprobante_pago_url: z.string().optional().describe('URL del comprobante de pago (opcional)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/pagar-gasto', args)),
    )

    server.registerTool(
      'hilvan_cerrar_item',
      {
        title: 'Cerrar/rendir ítem de cotización',
        description:
          'Marca un ítem de cotización como RENDIDO/CERRADO (el "cuadre" del presupuesto del ítem contra los gastos reales). Úsalo cuando el productor da la instrucción de cerrar un ítem aunque sobre o se exceda el presupuesto. Devuelve el cuadre (presupuesto vs gastado vs diferencia). cerrado=false lo reabre. Obtén cotizacion_item_id con hilvan_cotizacion_detalle / hilvan_items_cotizacion. Reversible con hilvan_deshacer. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          cotizacion_item_id: z.string(),
          cerrado: z.boolean().optional().describe('true = cerrar/rendir (default); false = reabrir'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cerrar-item', args)),
    )

    server.registerTool(
      'hilvan_eliminar_gasto',
      {
        title: 'Eliminar gasto',
        description:
          'Elimina un gasto ya cargado (proyecto o mensual). Sirve para resolver DUPLICADOS creados por humanos o en sesiones anteriores, que hilvan_deshacer no puede revertir (no fueron acciones del agente). motivo es OBLIGATORIO y queda en el log de auditoría. Reversible: hilvan_deshacer re-inserta el gasto completo. Obtén gasto_id y origen con hilvan_buscar_gastos. CONFIRMA SIEMPRE con el usuario antes de llamar.',
        inputSchema: {
          gasto_id: z.string(),
          origen: z.enum(['proyecto', 'mensual']),
          motivo: z.string().describe('por qué se elimina (queda registrado en auditoría)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/eliminar-gasto', args)),
    )

    // ── Cotizaciones: estructura y precio de bundle ──────────────────────────
    server.registerTool(
      'hilvan_cotizacion_precio_categoria',
      {
        title: 'Precio de bundle por categoría',
        description:
          'Fija (o limpia) el precio NATIVO de bundle de una categoría (departamento) o subcategoría (subgrupo). Casa Hiedra precia el bundle, no equipo por equipo: con precio_manual seteado, el total de la categoría es ese valor y los ítems pasan a ser solo descripción (sin monto). Manda precio_manual=null para volver a sumar los ítems. `id` acepta el uuid O el NOMBRE de la categoría (sin distinguir mayúsculas ni tildes); por nombre indica cotizacion_id (y, para sub-grupos con nombre repetido, departamento_id). Nombre ambiguo → error con los ids. Reversible con hilvan_deshacer (restaura el precio previo). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          nivel: z.enum(['departamento', 'subgrupo']),
          id: z.string().describe('uuid o NOMBRE de la categoría/subcategoría'),
          cotizacion_id: z.string().optional().describe('obligatorio si `id` es un nombre'),
          departamento_id: z.string().optional().describe('uuid o nombre del grupo, para acotar un sub-grupo por nombre'),
          precio_manual: z
            .number()
            .nullable()
            .describe('monto del bundle (≥0), o null para volver a sumar los ítems'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cotizacion-precio-categoria', args)),
    )

    server.registerTool(
      'hilvan_cotizacion_estado',
      {
        title: 'Cambiar estado de cotización',
        description:
          'Cambia el estado de una cotización (borrador, enviada, aprobada, rechazada, en_produccion, cerrada). Útil para el flujo desaprobar → corregir → reaprobar. Reversible con hilvan_deshacer (restaura el estado previo). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          cotizacion_id: z.string(),
          estado: z.enum(['borrador', 'enviada', 'aprobada', 'rechazada', 'en_produccion', 'cerrada']),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cotizacion-estado', args)),
    )

    server.registerTool(
      'hilvan_cotizacion_editar_item',
      {
        title: 'Editar ítem de cotización',
        description:
          'Edita un ítem existente: precio_cliente, nombre, descripcion, incluido, cantidad, dias, con_boleta, tasa_boleta, y su UBICACIÓN: `departamento` y `subgrupo` (uuid o nombre; se crean si no existen; subgrupo=null lo saca del sub-grupo y lo deja directo en el grupo) — mueve el ítem sin recrearlo. Debe venir al menos un campo. Si mandas precio_cliente se marca como precio personalizado. tasa_boleta va como FRACCIÓN (0.1525 = 15,25%); si activas con_boleta sin tasa y el ítem la tenía en 0, se rellena con la retención del año (Ley 21.133); con_boleta=false deja tasa_boleta en 0. Obtén item_id con hilvan_cotizacion_detalle. Reversible con hilvan_deshacer (restaura los valores previos). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          item_id: z.string(),
          departamento: z.string().optional().describe('uuid o nombre del grupo destino; se crea si no existe'),
          subgrupo: z.string().nullable().optional().describe('uuid o nombre del sub-grupo destino (se crea si no existe); null = sacarlo del sub-grupo'),
          precio_cliente: z.number().optional().describe('precio al cliente (≥0)'),
          nombre: z.string().optional(),
          descripcion: z.string().optional(),
          incluido: z.boolean().optional().describe('true = "Incluida", no suma al total'),
          cantidad: z.number().optional(),
          dias: z.number().optional(),
          con_boleta: z.boolean().optional().describe('true = el proveedor emite boleta de honorarios (retención)'),
          tasa_boleta: z.number().optional().describe('retención como fracción 0–1, ej. 0.1525 = 15,25% (2026)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cotizacion-editar-item', args)),
    )

    server.registerTool(
      'hilvan_cotizacion_categoria',
      {
        title: 'Gestionar categorías de cotización',
        description:
          'Gestiona la estructura de categorías de una cotización. `id`, `departamento_id` y `subgrupo_id` aceptan uuid O NOMBRE (sin mayúsculas ni tildes) dentro de la cotización: por nombre manda cotizacion_id (en mover_item se deduce del ítem); nombre ambiguo → error con los ids. "eliminar" solo si está vacía (hilvan_cotizacion_detalle marca `vacio: true`). accion: ' +
          '"crear" {cotizacion_id, nivel, nombre, orden?, departamento_id? (si nivel=subgrupo)}; ' +
          '"renombrar" {nivel, id, nombre}; "reordenar" {nivel, id, orden}; ' +
          '"eliminar" {nivel, id} (solo si la categoría NO tiene ítems ni subgrupos); ' +
          '"mover_item" {item_id, departamento_id, subgrupo_id?}. nivel = departamento | subgrupo. ' +
          'Obtén ids con hilvan_items_cotizacion. Todas reversibles con hilvan_deshacer. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          accion: z.enum(['crear', 'renombrar', 'reordenar', 'eliminar', 'mover_item']),
          nivel: z.enum(['departamento', 'subgrupo']).optional(),
          cotizacion_id: z.string().optional(),
          id: z.string().optional().describe('uuid o NOMBRE de la categoría/subcategoría (renombrar/reordenar/eliminar); por nombre indica cotizacion_id'),
          nombre: z.string().optional(),
          orden: z.number().optional(),
          departamento_id: z.string().optional().describe('uuid o NOMBRE del grupo: destino en crear subgrupo / mover_item, o para acotar un sub-grupo por nombre'),
          subgrupo_id: z.string().optional().describe('uuid o NOMBRE del sub-grupo destino en mover_item (omitir = ítem directo)'),
          item_id: z.string().optional().describe('ítem a mover (mover_item)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cotizacion-categoria', args)),
    )

    server.registerTool(
      'hilvan_cotizacion_agregar_items',
      {
        title: 'Agregar ítems a una cotización existente',
        description:
          'Inserta líneas NUEVAS en una cotización YA creada (lo que faltaba: agregar/copiar ítems sin rehacer la cotización). Cada ítem indica su `departamento` por NOMBRE (si no existe en la cotización, se crea) y opcional `subgrupo` por nombre. Campos del ítem (los mismos que hilvan_crear_cotizacion): nombre (req), precio_cliente, cantidad, dias, unidad (día|hora|jornada|unidad|proyecto), tipo (rol|equipo_ch|equipo_externo|servicio|consumible|post_produccion|locacion|cast|otro), descripcion, incluido, con_boleta, tasa_boleta, precio_neto_proveedor, precio_bruto, descuento_item, descuento_item_tipo, equipo_id, tarifa_id, orden (default: al final del grupo). Valida TODOS antes de escribir. Obtén el cotizacion_id con hilvan_buscar_cotizacion. Reversible con hilvan_deshacer (borra lo creado). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          cotizacion_id: z.string(),
          items: z
            .array(
              z.object({
                departamento: z.string().describe('nombre del departamento/categoría; se crea si no existe'),
                subgrupo: z.string().optional().describe('nombre del subgrupo; se crea si no existe'),
                nombre: z.string(),
                precio_cliente: z.number().optional(),
                cantidad: z.number().optional(),
                dias: z.number().optional(),
                unidad: z.string().optional(),
                tipo: z.string().optional(),
                descripcion: z.string().optional(),
                incluido: z.boolean().optional(),
                con_boleta: z.boolean().optional().describe('el proveedor emite boleta de honorarios'),
                tasa_boleta: z.number().optional().describe('retención como fracción 0–1; default la del año si con_boleta'),
                precio_neto_proveedor: z.number().optional().describe('lo que recibe el proveedor (costo)'),
                precio_bruto: z.number().optional(),
                descuento_item: z.number().optional(),
                descuento_item_tipo: z.enum(['porcentaje', 'monto']).optional(),
                equipo_id: z.string().optional(),
                tarifa_id: z.string().optional(),
                orden: z.number().optional().describe('posición dentro del grupo; default al final'),
              }),
            )
            .describe('líneas a agregar'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cotizacion-agregar-items', args)),
    )

    server.registerTool(
      'hilvan_cotizacion_editar',
      {
        title: 'Editar campos de la cotización',
        description:
          'Edita campos a nivel cotización (título, descripción, cliente, agencia, IVA, descuento, notas, formato, vigencia y el Encargo). VIGENCIA: toda cotización cierra NOTAS con "Esta cotización tiene una vigencia de N días hábiles desde su fecha de emisión." (N = vigencia_dias_habiles, 15 por defecto); si la cotización tiene una condición propia que no se expresa en días, ponla en vigencia_texto (reemplaza la leyenda) y sácala de notas_cliente para que no aparezca dos veces. Debe venir al menos un campo. ENCABEZADO: cliente_id / cliente_nombre_libre es el CLIENTE FINAL (la marca); agencia_id / agencia_nombre_libre la contraparte intermedia, opcional. cliente_final es un campo HEREDADO del modelo viejo: no lo uses en cotizaciones nuevas. Reversible con hilvan_deshacer. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          cotizacion_id: z.string(),
          nombre: z.string().optional(),
          descripcion: z.string().optional(),
          cliente_id: z.string().nullable().optional().describe('uuid de clientes (la marca); null para soltar el cliente formal'),
          cliente_nombre_libre: z.string().optional().describe('cliente final (la marca) como texto libre'),
          agencia_id: z.string().nullable().optional().describe('uuid de clientes para la agencia intermediaria; null para soltarla'),
          agencia_nombre_libre: z.string().nullable().optional().describe('agencia como texto libre; null para quitarla'),
          cliente_email_libre: z.string().optional(),
          con_iva: z.boolean().optional(),
          descuento_global: z.number().optional(),
          descuento_global_tipo: z.enum(['porcentaje', 'monto']).optional(),
          notas_cliente: z.string().optional(),
          notas_internas: z.string().optional(),
          formato_pdf: z.enum(['simple', 'detallado']).optional(),
          proyecto_id: z.string().nullable().optional(),
          solicita: z.string().optional(),
          cliente_final: z.string().optional().describe('HEREDADO (modelo viejo). Usa cliente_nombre_libre + agencia_nombre_libre'),
          medios: z.string().optional(),
          referencia: z.string().optional(),
          vigencia_dias_habiles: z.number().int().optional().describe('días hábiles de vigencia desde la emisión (1–365; default de la casa: 15)'),
          vigencia_texto: z.string().nullable().optional().describe('condición propia que REEMPLAZA la leyenda de días hábiles; null la quita y vuelve a la leyenda de días'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cotizacion-editar', args)),
    )

    server.registerTool(
      'hilvan_cotizacion_detalle',
      {
        title: 'Detalle de cotización con precios',
        description:
          'Desglose CON precios de una cotización + RESUMEN (subtotal por departamento, neto, descuento, IVA, total). A nivel cotización trae cliente, agencia, cliente_id, agencia_id, solicita, medios, referencia y —salvo incluir_textos=false— descripcion, notas_cliente y notas_internas. Cada departamento trae departamento_id y `vacio` (sin ítems ni sub-grupos: se puede eliminar); cada sub-grupo subgrupo_id y `vacio`; cada ítem item_id, departamento_id, subgrupo_id, descripcion, precio_cliente, cantidad, dias, unidad, incluido, con_boleta, tasa_boleta y subtotal. VIGENCIA: vigencia_dias_habiles, vigencia_texto, fecha_emision (la "Fecha:" del PDF), vigente_hasta (salta fines de semana y feriados de Chile; null si hay vigencia_texto), vencida y leyenda_vigencia (la línea que lee el cliente; null si está aprobada, en producción o cerrada). Pasa `numero` (ej. CH-COT-005) o `cotizacion_id`. Solo lectura.' + CON_DECISIONES,
        inputSchema: {
          numero: z.string().optional(),
          cotizacion_id: z.string().optional(),
          incluir_textos: z.boolean().optional().describe('default true; false deja fuera descripciones y notas (respuesta más liviana)'),
        },
      },
      async (args, extra) => {
        const qs = new URLSearchParams()
        if (args.numero) qs.set('numero', args.numero)
        if (args.cotizacion_id) qs.set('cotizacion_id', args.cotizacion_id)
        if (args.incluir_textos === false) qs.set('incluir_textos', 'false')
        return ok(await callAgent(extra as ToolExtra, 'GET', `/cotizacion-detalle?${qs.toString()}`))
      },
    )

    server.registerTool(
      'hilvan_cotizacion_eliminar_item',
      {
        title: 'Eliminar ítem de cotización',
        description:
          'Elimina una línea (ítem) de una cotización. Obtén item_id con hilvan_cotizacion_detalle o hilvan_items_cotizacion. Reversible con hilvan_deshacer (re-inserta la fila). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          item_id: z.string(),
          motivo: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cotizacion-eliminar-item', args)),
    )

    server.registerTool(
      'hilvan_cotizacion_eliminar',
      {
        title: 'Eliminar cotización',
        description: 'Elimina UNA cotización (una versión/variante) por cotizacion_id, o por numero si el grupo tiene un solo documento (si tiene varios responde 400 con la lista). Borrado real pero REVERSIBLE con hilvan_deshacer: el árbol completo (grupo numerado si era la última versión, grupos, sub-grupos e ítems) se reinserta con los mismos ids. El número NO se reutiliza. Se niega si la cotización tiene rendiciones, gastos rendidos contra sus ítems o rodajes sembrados desde ella, y dice cuáles. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          cotizacion_id: z.string().optional(),
          numero: z.string().optional().describe('ej. CH-2026-104; solo si tiene un único documento'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cotizacion-eliminar', args)),
    )

    server.registerTool(
      'hilvan_equipos_listar',
      {
        title: 'Equipos (catálogo CH-1)',
        description: 'Catálogo de equipos de Casa Hiedra, SOLO LECTURA: código, nombre, categoría, marca/modelo, precio por jornada, estado, cantidad y si es rentable. Es lo mismo que muestra rental.casahiedra.com (solo_rentables=true) y /equipos. Filtra por texto (q: código, nombre, marca, modelo) y por categoria (código como CAM/OPT/ILU o nombre); la respuesta trae la lista de categorías. Para paquetes/kits usa hilvan_bundles_listar. Sirve para armar cotizaciones con precios reales sin salir a la web (equipo_id se puede pasar en los ítems).',
        inputSchema: {
          q: z.string().optional(),
          categoria: z.string().optional().describe('código (CAM, OPT, ILU, GRI…) o nombre'),
          solo_rentables: z.boolean().optional().describe('true = solo el catálogo de arriendo web'),
        },
      },
      async ({ q, categoria, solo_rentables }, extra) => {
        const qs = new URLSearchParams()
        if (q) qs.set('q', q)
        if (categoria) qs.set('categoria', categoria)
        if (solo_rentables) qs.set('solo_rentables', 'true')
        const t = qs.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/equipos${t ? `?${t}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_bundles_listar',
      {
        title: 'Kits / paquetes de arriendo',
        description: 'Los paquetes del catálogo de arriendo (Camión Completo, Maleta de Cámara, Kit Entrevista, Kit Luz 3 Puntos, Kit Producto, Pack Nanlux, Pack Godox…), SOLO LECTURA: nombre, precio por jornada, valor de los componentes sueltos y qué incluye (código, nombre, cantidad) según la composición que también usa la disponibilidad del rental. `composicion_definida:false` avisa de un kit sin composición cargada.',
        inputSchema: {},
      },
      async (_args, extra) => ok(await callAgent(extra as ToolExtra, 'GET', '/bundles')),
    )

    server.registerTool(
      'hilvan_cotizacion_duplicar',
      {
        title: 'Duplicar / versión / variante de cotización',
        description:
          'Copia una cotización completa (cabecera + departamentos + subgrupos + ítems, incluyendo precios de bundle). modo="copia" crea un grupo NUEVO con número nuevo (como "Duplicar" en la UI); modo="version" crea otra versión en el MISMO grupo (version = máx+1); modo="variante" crea una variante (misma versión, siguiente letra libre o la que pases en `variante`). La copia conserva la vigencia (vigencia_dias_habiles y vigencia_texto). Reversible con hilvan_deshacer (borra la copia completa, y el grupo si era "copia"). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          cotizacion_id: z.string(),
          modo: z.enum(['copia', 'version', 'variante']),
          variante: z.string().optional(),
          nombre: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cotizacion-duplicar', args)),
    )

    // ── PDF y compaginado (sin navegador) ───────────────────────────────────
    server.registerTool(
      'hilvan_cotizacion_pdf',
      {
        title: 'PDF de cotización (link + texto que lee el cliente)',
        description:
          'El PDF de una cotización sin abrir el navegador. Devuelve `url` (abre el PDF tal como lo recibe el cliente; link firmado que vence en 30 días y sirve también para borradores), `nombre_archivo`, `paginas`, `resumen` {neto, iva, total} y `texto_cliente`: TODO lo que imprime el PDF, en el orden en que se lee (título, encabezado, categorías e ítems con glosas y precios, totales, NOTAS con la vigencia, facturación y pago, pie). Sale del mismo modelo que dibuja el PDF, así que sirve para "revisa que no haya nada que el cliente no pueda ver": lo que no está ahí, el cliente no lo ve (las notas internas nunca aparecen). `url_vista_cliente` es la página web del cliente si la cotización ya se envió. Solo lectura.',
        inputSchema: { cotizacion_id: z.string().describe('uuid de la cotización (de hilvan_buscar_cotizacion)') },
      },
      async ({ cotizacion_id }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/cotizacion-pdf?cotizacion_id=${encodeURIComponent(cotizacion_id)}`)),
    )

    const columnaPortada = z.object({
      titulo: z.string(),
      alinear: z.enum(['izquierda', 'derecha', 'centro']).optional(),
      ancho: z.number().optional().describe('peso relativo de la columna; sin esto, proporcional al largo del contenido'),
    })
    const bloquePortada = z.union([
      z.object({ tipo: z.literal('parrafo'), texto: z.string().describe('admite **negrita**') }),
      z.object({ tipo: z.literal('nota'), texto: z.string().describe('texto chico en gris') }),
      z.object({
        tipo: z.literal('tabla'),
        columnas: z.array(columnaPortada),
        filas: z.array(z.array(z.string())).describe('una celda por columna; un salto de línea (\\n) en la celda pone las líneas siguientes chicas en gris (detalle)'),
      }),
    ])
    const portadaSchema = z.object({
      rotulo: z.string().describe('va en la barra gris superior, en mayúsculas espaciadas, ej. "Propuesta | Proyecto — cómo leer estas cotizaciones"'),
      cliente: z.string().optional(),
      secciones: z.array(z.object({
        titulo: z.string().optional().describe('barra gris de la sección; sin título = párrafos de introducción'),
        bloques: z.array(bloquePortada),
      })),
    })

    server.registerTool(
      'hilvan_compaginar',
      {
        title: 'Compaginar cotizaciones en un PDF',
        description:
          'Junta varias cotizaciones en UN PDF, con una portada explicativa opcional delante, y devuelve un link público de descarga (token no adivinable, como el link de cotización del cliente) para entregárselo a Tomás. La portada usa la misma plantilla del PDF de cotización (logo, barras grises, misma tipografía y pie); la fecha y los números de cotización del encabezado los pone el servidor. Las cotizaciones se arman AL DESCARGAR con sus datos actuales: si cambias un precio, la misma URL lo muestra sin regenerar nada. Lo que puede quedar viejo es la PORTADA (cifras que escribiste tú): hilvan_compaginado avisa cuando una cotización cambió después de la última edición de la portada. Devuelve compaginado_id, url, paginas, indice (desde qué página parte cada cotización), texto_portada (para revisarla) y avisos. Solo muestra lo que ya muestra el PDF de cada cotización. Claves desconocidas → error. Reversible con hilvan_deshacer (borra el compaginado). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          titulo: z.string().describe('nombre del documento; también el nombre del archivo'),
          cotizacion_ids: z.array(z.string()).describe('uuids en el orden en que van en el documento'),
          portada: portadaSchema.optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/compaginar', args)),
    )

    server.registerTool(
      'hilvan_compaginado',
      {
        title: 'Leer un compaginado',
        description:
          'Lee un compaginado: url (la misma de siempre), paginas e indice ACTUALES, la portada y su texto_portada, y `avisos`/`cotizaciones_cambiadas` cuando alguna cotización incluida cambió después de la última edición de la portada (entonces sus cifras pueden estar desfasadas: reescríbela con hilvan_compaginado_editar, o marca portada_al_dia=true si sigue correcta). Solo lectura.',
        inputSchema: { compaginado_id: z.string() },
      },
      async ({ compaginado_id }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/compaginado?compaginado_id=${encodeURIComponent(compaginado_id)}`)),
    )

    server.registerTool(
      'hilvan_compaginado_editar',
      {
        title: 'Editar un compaginado',
        description:
          'Cambia el título, las cotizaciones o su orden (cotizacion_ids completo, en el orden nuevo) o la portada (completa; null la quita) de un compaginado. La URL no cambia. Editar la portada, o pasar portada_al_dia=true ("la revisé y sigue correcta"), la deja al día con las cotizaciones de hoy y apaga el aviso de desfase. Claves desconocidas → error. Reversible con hilvan_deshacer (restaura lo anterior). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          compaginado_id: z.string(),
          titulo: z.string().optional(),
          cotizacion_ids: z.array(z.string()).optional(),
          portada: portadaSchema.nullable().optional(),
          portada_al_dia: z.boolean().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/compaginado-editar', args)),
    )

    // ── Inversiones de capital (CH-6) ────────────────────────────────────────
    const tipoInversion = z
      .string()
      .describe('equipo_audiovisual | vehiculo | software | consultoria | otro (acepta "equipos", "vehículos", "consultorías")')
    server.registerTool(
      'hilvan_inversion_crear',
      {
        title: 'Registrar inversión',
        description:
          'Registra una INVERSIÓN de capital (compra de equipos, vehículo, software, consultoría) en /financiero/inversiones. NO es un gasto: el estado de resultados la muestra en su propia columna, así que una compra de activo va por aquí y NO por hilvan_crear_gastos_bulk. Con factura exige rut_emisor, razon_social_emisor, folio y credito_fiscal (¿factura a nombre de Casa Hiedra que genera crédito fiscal IVA?). monto + monto_es: "bruto" = IVA incluido, "neto" = se le suma 19% con factura; se guarda bruto. Rechaza (409) si ese RUT + folio ya está como inversión o como gasto; si estaba como gasto y es inversión, usa hilvan_gasto_a_inversion. Si el documento está en el RCV importado, el bruto debe calzar con su total. Desde ahí hilvan_sii_sync lo marca ya_cargado (cargado_como="inversion"). Solo registra: no da consejo de inversión. Reversible con hilvan_deshacer. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          descripcion: z.string(),
          tipo: tipoInversion,
          fecha_compra: z.string().describe('YYYY-MM-DD (fecha del documento)'),
          monto: z.number().positive(),
          monto_es: z.enum(['bruto', 'neto']),
          tipo_documento: z.enum(['factura', 'sin_documento']).optional().describe('default factura'),
          rut_emisor: z.string().optional(),
          razon_social_emisor: z.string().optional(),
          folio: z.string().optional(),
          credito_fiscal: z.boolean().optional().describe('obligatorio con factura'),
          tratamiento_contable: z.enum(['activo_fijo', 'gasto_directo']).optional().describe('default activo_fijo'),
          comprobante_url: z.string().optional(),
          notas: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/inversion-crear', args)),
    )

    server.registerTool(
      'hilvan_inversiones',
      {
        title: 'Inversiones',
        description:
          'Lista las inversiones de capital (CH-6) con neto e IVA crédito calculados como en el estado de resultados, más totales. Filtros: periodo ("2026-06", "202606" o "2026") por fecha de compra, y tipo. Solo lectura; solo informa, sin consejo de inversión.',
        inputSchema: {
          periodo: z.string().optional(),
          tipo: tipoInversion.optional(),
        },
      },
      async ({ periodo, tipo }, extra) => {
        const qs = new URLSearchParams()
        if (periodo) qs.set('periodo', periodo)
        if (tipo) qs.set('tipo', tipo)
        const q = qs.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/inversiones${q ? `?${q}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_inversion_editar',
      {
        title: 'Editar inversión',
        description:
          'Corrige una inversión (id de hilvan_inversiones): descripcion, tipo, fecha_compra, monto (siempre con monto_es), y si hace falta el documento (rut_emisor, razon_social_emisor, folio, tipo_documento, credito_fiscal), tratamiento_contable o notas. Solo manda lo que cambia; la fila resultante se valida como al crear y no puede chocar con otro documento cargado. Reversible con hilvan_deshacer. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          inversion_id: z.string(),
          descripcion: z.string().optional(),
          tipo: tipoInversion.optional(),
          fecha_compra: z.string().optional(),
          monto: z.number().positive().optional(),
          monto_es: z.enum(['bruto', 'neto']).optional(),
          tipo_documento: z.enum(['factura', 'sin_documento']).optional(),
          rut_emisor: z.string().optional(),
          razon_social_emisor: z.string().optional(),
          folio: z.string().optional(),
          credito_fiscal: z.boolean().optional(),
          tratamiento_contable: z.enum(['activo_fijo', 'gasto_directo']).optional(),
          comprobante_url: z.string().optional(),
          notas: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/inversion-editar', args)),
    )

    server.registerTool(
      'hilvan_gasto_a_inversion',
      {
        title: 'Pasar gasto a inversión',
        description:
          'Un gasto ya cargado que en realidad es compra de activo pasa a inversión en un paso: crea la inversión con los datos del documento (RUT, razón social, folio, fecha, monto bruto) y borra el gasto. Se niega si el gasto está conciliado con el banco o en un lote de transferencias (las inversiones no se concilian), o si el documento ya está como inversión (entonces sobra el gasto: hilvan_eliminar_gasto). credito_fiscal por defecto el del gasto. motivo obligatorio. Reversible con hilvan_deshacer (reinserta el gasto y borra la inversión). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          gasto_id: z.string(),
          origen: z.enum(['mensual', 'proyecto']),
          tipo: tipoInversion,
          motivo: z.string(),
          descripcion: z.string().optional(),
          fecha_compra: z.string().optional().describe('si el gasto no tiene fecha_documento'),
          credito_fiscal: z.boolean().optional(),
          tratamiento_contable: z.enum(['activo_fijo', 'gasto_directo']).optional(),
          notas: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/gasto-a-inversion', args)),
    )

    // ── Conciliación bancaria ────────────────────────────────────────────────
    server.registerTool(
      'hilvan_importar_movimientos',
      {
        title: 'Importar movimientos bancarios',
        description:
          'Importa movimientos de tarjeta/cuenta (extracto). Recibe un array `movimientos`, cada uno con fecha (YYYY-MM-DD), monto (>0), tipo ("cargo"=salida | "abono"=entrada) y opcionalmente descripcion/fuente/referencia/aviso_texto. Si la fila viene de un correo de Santander, pasa el cuerpo del correo en aviso_texto: así se llena solo el directorio de cuentas (hilvan_cuentas_bancarias). Después de importar cierra los pagos de transferencias masivas que calzan (mismo RUT y monto) y deja su boleta pagada. Si el extracto trae el saldo de la cuenta, mándalo en `saldos`: es el punto de partida del flujo de caja. Valida TODAS las filas antes de escribir; reversible en bloque con hilvan_deshacer. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          movimientos: z
            .array(
              z.object({
                fecha: z.string().describe('YYYY-MM-DD'),
                monto: z.number().describe('monto positivo'),
                tipo: z.enum(['cargo', 'abono']).describe('cargo=salida | abono=entrada'),
                descripcion: z.string().optional(),
                fuente: z.string().optional().describe('ej. tarjeta, cuenta corriente'),
                referencia: z.string().optional(),
                aviso_texto: z.string().optional().describe('cuerpo completo del correo de Santander de donde sale la fila: Hilván lee banco, cuenta, RUT y nombre del destinatario y los guarda en el directorio de cuentas'),
              }),
            )
            .describe('movimientos del extracto (puede ir vacío si solo mandas avisos)'),
          avisos: z
            .array(z.object({ fecha: z.string().describe('YYYY-MM-DD'), texto: z.string() }))
            .optional()
            .describe('correos de Santander cuyo movimiento YA estaba en Hilván (no se importan): solo alimentan el directorio de cuentas'),
          saldos: z
            .array(z.object({ cuenta: CUENTA_CAJA, fecha: z.string().describe('YYYY-MM-DD al que corresponde el saldo'), saldo: z.number() }))
            .optional()
            .describe('saldos que trae la cartola. Solo lo que está escrito ahí, nunca uno calculado'),
        },
      },
      async (args, extra) =>
        ok(await callAgent(extra as ToolExtra, 'POST', '/importar-movimientos', args)),
    )

    server.registerTool(
      'hilvan_movimientos',
      {
        title: 'Listar movimientos bancarios',
        description:
          'Lista los movimientos bancarios importados, con filtros. Útil para ver los cargos/abonos sin conciliar y cruzarlos con Hilván.',
        inputSchema: {
          conciliado: z.enum(['true', 'false']).optional().describe('filtra por estado de conciliación'),
          tipo: z.enum(['cargo', 'abono']).optional(),
          fuente: z.string().optional(),
          desde: z.string().optional().describe('YYYY-MM-DD'),
          hasta: z.string().optional().describe('YYYY-MM-DD'),
          q: z.string().optional().describe('texto sobre descripcion/referencia'),
        },
      },
      async ({ conciliado, tipo, fuente, desde, hasta, q }, extra) => {
        const params = new URLSearchParams()
        if (conciliado) params.set('conciliado', conciliado)
        if (tipo) params.set('tipo', tipo)
        if (fuente) params.set('fuente', fuente)
        if (desde) params.set('desde', desde)
        if (hasta) params.set('hasta', hasta)
        if (q) params.set('q', q)
        const qs = params.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/movimientos${qs ? `?${qs}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_conciliaciones',
      {
        title: 'Inspeccionar conciliación (ledger)',
        description:
          'Inspecciona cómo se repartió la conciliación N:M (solo lectura). Dos modos: (1) pasa movimiento_id para ver a qué obligaciones se asignó ese movimiento y cuánto, más el resto sin asignar; (2) pasa match_tabla + match_id para ver qué movimientos pagaron esa obligación, el total a cubrir, lo asignado, lo pendiente y si quedó cubierta. Útil para auditar un split antes de deshacer o reportar.',
        inputSchema: {
          movimiento_id: z.string().optional().describe('UUID del movimiento (modo movimiento)'),
          match_tabla: z
            .enum([
              'rendicion_gastos',
              'rendicion_mensual_gastos',
              'gastos_fijos_cuotas',
              'cotizaciones',
            ])
            .optional()
            .describe('tabla de la obligación (modo obligación, con match_id)'),
          match_id: z.string().optional().describe('UUID de la obligación (modo obligación)'),
        },
      },
      async ({ movimiento_id, match_tabla, match_id }, extra) => {
        const params = new URLSearchParams()
        if (movimiento_id) params.set('movimiento_id', movimiento_id)
        if (match_tabla) params.set('match_tabla', match_tabla)
        if (match_id) params.set('match_id', match_id)
        const qs = params.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/conciliaciones${qs ? `?${qs}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_conciliar',
      {
        title: 'Conciliar movimiento',
        description:
          'Cruza UN movimiento bancario con UNA o VARIAS obligaciones de Hilván y las MARCA PAGADAS, repartiendo el monto. Resuelve transferencias COMBINADAS (un movimiento paga varios gastos) y pagos PARCIALES (varias asignaciones/movimientos cubren una obligación). Una factura de proyecto cargada por el neto se cierra con el total con IVA de su documento en el SII. Cada asignación: match_tabla ("cotizaciones" = un abono/pago recibido; "rendicion_gastos"/"rendicion_mensual_gastos" = un cargo/gasto pagado; "gastos_fijos_cuotas" = cuota de crédito pagada; "flujo_caja_manual" = un movimiento manual planificado del flujo de caja que ya pasó por el banco), match_id (UUID de esa fila) y monto (parte del movimiento que paga esa obligación). Una obligación queda PAGADA solo cuando sus asignaciones cubren su total; si es parcial, queda registrada pero pendiente. La suma de asignaciones no puede exceder el monto del movimiento. Para el caso simple 1:1 puedes pasar asignaciones=[{match_tabla, match_id}] (sin monto = monto completo) o directamente match_tabla+match_id. Reversible con hilvan_deshacer. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          movimiento_id: z.string().describe('UUID del movimiento bancario'),
          asignaciones: z
            .array(
              z.object({
                match_tabla: z.enum([
                  'rendicion_gastos',
                  'rendicion_mensual_gastos',
                  'gastos_fijos_cuotas',
                  'cotizaciones',
                  'flujo_caja_manual',
                ]),
                match_id: z.string().describe('UUID de la obligación'),
                monto: z
                  .number()
                  .optional()
                  .describe('parte del movimiento asignada a esta obligación; obligatorio si hay más de una'),
              }),
            )
            .optional()
            .describe('lista de obligaciones que paga el movimiento (caso N:M)'),
          match_tabla: z
            .enum([
              'rendicion_gastos',
              'rendicion_mensual_gastos',
              'gastos_fijos_cuotas',
              'cotizaciones',
              'flujo_caja_manual',
            ])
            .optional()
            .describe('atajo 1:1 (alternativa a asignaciones)'),
          match_id: z.string().optional().describe('atajo 1:1 (UUID de la fila en match_tabla)'),
          fecha_pago: z.string().optional().describe('YYYY-MM-DD; por defecto la fecha del movimiento'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/conciliar', args)),
    )

    server.registerTool(
      'hilvan_conciliar_vario',
      {
        title: 'Conciliar movimiento vario',
        description:
          'Cierra el loop de conciliación: registra como ingreso/gasto vario en el flujo de caja el RESTO de un movimiento que no se asignó a obligaciones (devolución de impuesto, depósito, compra suelta, o la parte de impuestos de una transferencia mixta al contador), y lo marca conciliado. Registra el monto del movimiento MENOS lo ya conciliado a obligaciones con hilvan_conciliar (sin asignaciones previas = monto completo). Así un movimiento mixto se reparte: parte gasto vía hilvan_conciliar, parte vario aquí, sin doble contar. El abono se guarda como "entrada" y el cargo como "salida", con la fecha del movimiento. El movimiento debe existir, NO estar ya conciliado y quedar resto > 0. Reversible con hilvan_deshacer. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          movimiento_id: z.string().describe('UUID del movimiento bancario'),
          descripcion: z.string().describe('descripción del ingreso/gasto vario'),
        },
      },
      async (args, extra) =>
        ok(await callAgent(extra as ToolExtra, 'POST', '/conciliar-vario', args)),
    )

    server.registerTool(
      'hilvan_flujo_caja',
      {
        title: 'Flujo de caja',
        description:
          'Lista las entradas/salidas MANUALES (ingresos/gastos varios): las creadas al conciliar movimientos sin match y las planificadas con hilvan_caja_movimiento_manual. Ya pasó si su estado es realizado o si trae fecha_pago; lo demás está por venir. Para saber cuánto hay y cuándo falta usa hilvan_caja_linea_tiempo. Filtra por periodo (YYYY-MM) y/o tipo (entrada|salida).',
        inputSchema: {
          periodo: z.string().optional().describe('YYYY-MM'),
          tipo: z.enum(['entrada', 'salida']).optional(),
        },
      },
      async ({ periodo, tipo }, extra) => {
        const params = new URLSearchParams()
        if (periodo) params.set('periodo', periodo)
        if (tipo) params.set('tipo', tipo)
        const qs = params.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/flujo-caja${qs ? `?${qs}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_cuotas_credito',
      {
        title: 'Cuotas de crédito',
        description:
          'Lista las cuotas de créditos / gastos fijos con su crédito (nombre/acreedor). Por defecto solo pendientes. Útil para cruzar pagos de crédito con movimientos bancarios (luego conciliar con match_tabla="gastos_fijos_cuotas").',
        inputSchema: {
          pagada: z.enum(['true', 'false']).optional().describe('default false → solo pendientes'),
        },
      },
      async ({ pagada }, extra) =>
        ok(
          await callAgent(
            extra as ToolExtra,
            'GET',
            `/cuotas-credito${pagada ? `?pagada=${pagada}` : ''}`,
          ),
        ),
    )

    server.registerTool(
      'hilvan_caja_linea_tiempo',
      {
        title: 'Flujo de caja: línea de tiempo',
        description:
          'Responde "¿cuánta plata hay?", "¿nos alcanza?", "¿cuándo quedamos en rojo?" y "¿qué pasa si X paga más tarde?". SOLO LEE. Parte del último saldo conocido de los bancos (saldo_partida trae la fecha de cada cuenta y si está desactualizado: dilo siempre) y proyecta los movimientos futuros: facturas por cobrar con el plazo de cada cliente, cotizaciones por facturar, retenciones de factoring, facturas y boletas por pagar, sueldo, tarjeta, contador, impuestos, cuotas y movimientos manuales. ' +
          'Las facturas van por el total con IVA; las boletas por el líquido, y su retención (15,25%) sale en el F29 del mes siguiente. Cada movimiento trae su `clave`, `estado` (confirmado, estimado o por confirmar), `por_que_esa_fecha` y sus avisos. `no_suman` son los que no tienen fecha creíble: menciónalos aparte, no los sumes. ' +
          'Escenario: en `mover` pasa {clave: fecha} y en `excluir` una lista de claves; recalcula y devuelve `sin_escenario` para comparar, sin guardar nada. `solo_confirmado` (el peor caso) viene siempre: solo entra lo confirmado y sale todo. `por_revisar` es lo que el SII tiene y Hilván no. Si viene `aviso_saldo`, pide el saldo antes de afirmar que alcanza.' +
          CON_DECISIONES + ' NUNCA des consejo de inversión.',
        inputSchema: {
          dias: z.number().int().min(1).max(365).optional().describe('horizonte, default 90'),
          caja: z.enum(['empresa', 'cultural']).optional().describe("'empresa' (default) o 'cultural' = la EIRL Producciones Culturales, que va aparte"),
          solo_confirmado: z.boolean().optional().describe('true = toda la respuesta en el peor caso'),
          detalle: z.boolean().optional().describe('true = el saldo de todos los días, también los sin movimientos'),
          escenario: z.object({
            mover: z.record(z.string(), z.string()).optional().describe('{clave del movimiento: "YYYY-MM-DD"}'),
            excluir: z.array(z.string()).optional().describe('claves de movimientos que se sacan'),
          }).optional().describe('supuestos de prueba; no se guardan'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/caja', args)),
    )

    server.registerTool(
      'hilvan_caja_fijar_fecha',
      {
        title: 'Flujo de caja: fijar fecha',
        description:
          'Guarda cuándo va a entrar o salir algo que ya está en el flujo de caja ("Republik paga la 191 el viernes 18"), y quién lo dijo. También reemplaza el monto estimado de un mes (sueldo, tarjeta, contador, Previred, F29) o marca ese mes como pagado con resuelto_el.' + EN_DOS_PASOS,
        inputSchema: {
          ref: z.string().describe('la `clave` que da hilvan_caja_linea_tiempo; también sirve el número de factura o de cotización (CH-2026-135) si no hay dudas'),
          fecha: z.string().nullable().optional().describe('YYYY-MM-DD comprometida. null = vuelve a la fecha calculada'),
          dicho_por: z.string().optional().describe('quién dio la fecha y por dónde, ej. "Natalia, por correo". Obligatorio al fijar una fecha'),
          nota: z.string().nullable().optional(),
          monto: z.number().min(0).nullable().optional().describe('solo recurrentes: el monto de ese mes. null = vuelve al estimado'),
          estado: z.enum(['confirmado', 'estimado', 'por_confirmar']).nullable().optional().describe('default al fijar fecha: confirmado'),
          resuelto_el: z.string().nullable().optional().describe('solo recurrentes: YYYY-MM-DD en que se pagó; deja de proyectarse. Lo demás se cierra con hilvan_conciliar'),
          quitar: z.boolean().optional().describe('true = borra lo que se fijó a mano'),
          confirmar: CONFIRMAR,
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/caja-guardar', { accion: 'fecha', ...args })),
    )

    server.registerTool(
      'hilvan_caja_movimiento_manual',
      {
        title: 'Flujo de caja: movimiento manual',
        description:
          'Crea, edita o borra en el flujo de caja algo que va a entrar o salir y NO tiene documento (una indemnización, un reembolso, un acuerdo de palabra). Si tiene factura, boleta, cuota o cotización, no lo crees aquí: se contaría dos veces. Para editar o borrar pasa el id (la parte después de "manual:" en la clave). Cuando pase por el banco, ciérralo con hilvan_conciliar (match_tabla="flujo_caja_manual").' + EN_DOS_PASOS,
        inputSchema: {
          id: z.string().optional().describe('solo para editar o borrar'),
          borrar: z.boolean().optional(),
          tipo: z.enum(['entrada', 'salida']).optional(),
          descripcion: z.string().optional(),
          monto: z.number().positive().optional().describe('CLP, siempre positivo'),
          fecha: z.string().nullable().optional().describe('YYYY-MM-DD; sin fecha queda anotado pero no suma'),
          estado: z.enum(['confirmado', 'estimado', 'por_confirmar']).optional().describe('default: estimado'),
          contraparte: z.string().nullable().optional().describe('a quién o de quién'),
          numero: z.string().nullable().optional().describe('cotización relacionada, ej. CH-2026-135'),
          repite_mensual: z.boolean().optional().describe('true = el mismo día de cada mes'),
          repite_hasta: z.string().nullable().optional().describe('YYYY-MM-DD'),
          nota: z.string().nullable().optional(),
          dicho_por: z.string().nullable().optional(),
          confirmar: CONFIRMAR,
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/caja-guardar', { accion: 'manual', ...args })),
    )

    server.registerTool(
      'hilvan_caja_saldo',
      {
        title: 'Flujo de caja: saldo del banco',
        description:
          'Guarda el saldo que la persona ve en el banco, con su fecha: es el punto de partida del flujo de caja. Una cartola importada también lo guarda sola. Nunca pongas un saldo calculado por ti.' + EN_DOS_PASOS,
        inputSchema: {
          cuenta: CUENTA_CAJA,
          saldo: z.number().optional().describe('CLP; negativo si usa la línea de crédito'),
          fecha: z.string().optional().describe('YYYY-MM-DD, default hoy'),
          nota: z.string().nullable().optional(),
          dicho_por: z.string().nullable().optional(),
          borrar: z.boolean().optional().describe('borra el saldo declarado de esa cuenta y fecha'),
          confirmar: CONFIRMAR,
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/caja-guardar', { accion: 'saldo', ...args })),
    )

    server.registerTool(
      'hilvan_factura_cedida',
      {
        title: 'Factura cedida a factoring',
        description:
          'Marca una factura como cedida a factoring (Fingo): deja de contar como por cobrar en todo Hilván y solo queda por entrar la retención que el factoring devuelve. Cuando esa retención llega, pasa retencion_recibida_el.' + EN_DOS_PASOS,
        inputSchema: {
          factura: z.string().describe('número de la factura'),
          rut: z.string().optional().describe('RUT de quien la recibió, si el número no basta'),
          cesionario: z.string().optional().describe('el factoring, ej. Fingo'),
          fecha_cesion: z.string().nullable().optional().describe('YYYY-MM-DD'),
          monto_recibido: z.number().nullable().optional().describe('lo que adelantó el factoring'),
          retencion_pendiente: z.number().min(0).optional().describe('lo que falta que devuelva'),
          retencion_fecha: z.string().nullable().optional().describe('YYYY-MM-DD en que la devolvería; sin fecha no suma'),
          retencion_recibida_el: z.string().nullable().optional().describe('YYYY-MM-DD en que llegó'),
          numero: z.string().nullable().optional().describe('cotización que factura, ej. CH-2026-111'),
          nota: z.string().nullable().optional(),
          dicho_por: z.string().nullable().optional(),
          quitar: z.boolean().optional().describe('true = ya no está cedida'),
          confirmar: CONFIRMAR,
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/caja-guardar', { accion: 'cedida', ...args })),
    )

    server.registerTool(
      'hilvan_proyeccion_caja',
      {
        title: 'Proyección de caja',
        description:
          'Versión corta de hilvan_caja_linea_tiempo, con el mismo cálculo: saldo proyectado por fecha, punto más bajo y primera fecha negativa. Sin saldo_inicial parte del último saldo conocido de los bancos. Para estados, escenarios, avisos o el detalle de cada movimiento usa hilvan_caja_linea_tiempo. Menciona siempre los supuestos que devuelve. NUNCA des consejo de inversión.',
        inputSchema: {
          dias: z.number().int().min(1).max(365).optional().describe('horizonte en días (default 90)'),
          saldo_inicial: z.number().optional().describe('CLP; solo para probar con otro saldo. Para guardar el saldo real usa hilvan_caja_saldo'),
        },
      },
      async ({ dias, saldo_inicial }, extra) => {
        const params = new URLSearchParams()
        if (saldo_inicial != null) params.set('saldo_inicial', String(saldo_inicial))
        if (dias != null) params.set('dias', String(dias))
        const qs = params.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/proyeccion-caja${qs ? `?${qs}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_auditoria',
      {
        title: 'Auditor de compliance',
        description:
          'Revisa toda la base de datos en busca de anomalías de control: gastos sin documento, ' +
          'folios faltantes, facturas emitidas sin cobrar, posibles duplicados, colaboradores sin ' +
          'contrato firmado y cotizaciones aprobadas estancadas. ' +
          'Devuelve hallazgos agrupados por severidad (alta/media/info). ' +
          'RECOMENDADO: invoca esta herramienta proactivamente al inicio de una sesión de gestión ' +
          'o cuando el usuario pregunte "¿cómo está el compliance?" o "¿qué está fuera de orden?". ' +
          'Reporta siempre los hallazgos de severidad ALTA antes de cualquier otra tarea.',
        inputSchema: {
          aging_dias: z
            .number()
            .optional()
            .describe('Días desde factura emitida para alertar por cobro pendiente (default 30)'),
          dias_sin_factura: z
            .number()
            .optional()
            .describe('Días desde aprobación sin factura emitida para alertar (default 30)'),
          dias_sin_rodaje: z
            .number()
            .optional()
            .describe('Días desde aprobación sin rodaje vinculado para alertar (default 14)'),
          ventana_duplicados_dias: z
            .number()
            .optional()
            .describe('Ventana en días para detectar mismo RUT+monto como posible duplicado (default 7)'),
          incluir_sin_rodaje: z
            .boolean()
            .optional()
            .describe('Incluir la sugerencia "cotización sin rodaje vinculado". Default false (genera ruido en operación flexible).'),
        },
      },
      async (args, extra) => {
        const params = new URLSearchParams()
        if (args.aging_dias != null) params.set('aging_dias', String(args.aging_dias))
        if (args.dias_sin_factura != null) params.set('dias_sin_factura', String(args.dias_sin_factura))
        if (args.dias_sin_rodaje != null) params.set('dias_sin_rodaje', String(args.dias_sin_rodaje))
        if (args.ventana_duplicados_dias != null)
          params.set('ventana_duplicados_dias', String(args.ventana_duplicados_dias))
        if (args.incluir_sin_rodaje === true) params.set('incluir_sin_rodaje', 'true')
        const qs = params.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/auditoria${qs ? `?${qs}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_rentabilidad_proyecto',
      {
        title: 'Rentabilidad de proyecto',
        description:
          'Calcula la rentabilidad real de un proyecto: ingreso cotizado vs costo real ' +
          '(suma bruta de gastos en rendiciones), margen en $ y %, desglose por categoría ' +
          'de gasto, y clasificación (rentable / ajustado / pérdida). ' +
          'Si el proyecto no tiene gastos cargados, advierte que el margen puede ser artificialmente alto. ' +
          'Pasa costos_adicionales (JSON de array) para incluir costos no capturados en rendiciones ' +
          '(crew fuera de nómina, equipo propio, etc.). ' +
          'Usa numero (CH-COT-005) o cotizacion_id para identificar el proyecto.' + CON_DECISIONES,
        inputSchema: {
          numero: z.string().optional().describe('número del grupo, ej. CH-COT-005'),
          cotizacion_id: z.string().optional().describe('UUID de la cotización'),
          costos_adicionales: z
            .string()
            .optional()
            .describe(
              'JSON con array de costos extra no en rendiciones: ' +
              '[{"concepto":"Crew extra","monto":150000,"categoria":"Honorarios","nota":"estimado"}]',
            ),
        },
      },
      async ({ numero, cotizacion_id, costos_adicionales }, extra) => {
        const params = new URLSearchParams()
        if (numero) params.set('numero', numero)
        if (cotizacion_id) params.set('cotizacion_id', cotizacion_id)
        if (costos_adicionales) params.set('costos_adicionales', costos_adicionales)
        const qs = params.toString()
        return ok(
          await callAgent(extra as ToolExtra, 'GET', `/rentabilidad-proyecto${qs ? `?${qs}` : ''}`),
        )
      },
    )

    server.registerTool(
      'hilvan_rentabilidad_resumen',
      {
        title: 'Resumen de rentabilidad (todos los proyectos)',
        description:
          'Lista todos los proyectos con su margen real (ingreso cotizado − gastos en rendiciones), ' +
          'clasificados como rentable / ajustado / pérdida. Incluye totales globales (ingreso, costo, ' +
          'margen total, % promedio, conteo por clasificación). ' +
          'Los proyectos sin gastos cargados se marcan con advertencia_datos_incompletos=true. ' +
          'Pasa estados (separados por coma) para filtrar por estado de cotización; sin filtro devuelve todos. ' +
          'Útil para detectar de un vistazo qué proyectos están en pérdida o sin margen suficiente.',
        inputSchema: {
          estados: z
            .string()
            .optional()
            .describe(
              'estados separados por coma, ej. "aprobada,en_produccion,terminada". Sin valor = todos',
            ),
        },
      },
      async ({ estados }, extra) => {
        const params = new URLSearchParams()
        params.set('resumen', 'true')
        if (estados) params.set('estados', estados)
        return ok(
          await callAgent(extra as ToolExtra, 'GET', `/rentabilidad-proyecto?${params.toString()}`),
        )
      },
    )

    server.registerTool(
      'hilvan_correo_pendientes',
      {
        title: 'Clasificar documentos del correo',
        description:
          'Recibe uno o varios documentos tributarios ya parseados (boletas/facturas del correo o del SII) ' +
          'y devuelve borradores clasificados: nuevo / ya_existe / dudoso, con origen propuesto ' +
          '(mensual o proyecto_manual) y sugerencia de categoría y período. ' +
          'NO escribe nada en DB — solo clasifica. Para confirmar y cargar los "nuevo" usa hilvan_crear_gastos_bulk. ' +
          'Útil para procesar el RCV mensual o adjuntos del correo sin duplicar boletas ya cargadas.',
        inputSchema: {
          documentos: z.array(
            z.object({
              rut_emisor: z.string().nullable().optional().describe('RUT del emisor (con o sin puntos/guión)'),
              razon_social: z.string().nullable().optional().describe('Razón social del emisor'),
              folio: z.string().nullable().optional().describe('Número de folio del documento'),
              fecha: z.string().nullable().optional().describe('Fecha del documento (DD/MM/YYYY o YYYY-MM-DD)'),
              monto: z.number().nullable().optional().describe('Monto bruto del documento'),
              tipo_doc: z
                .enum(['boleta', 'factura', 'boleta_consumo', 'exenta', 'nota_credito', 'sin_documento'])
                .describe('Tipo de documento tributario'),
            }),
          ).describe('Lista de documentos parseados a clasificar (máx. 50)'),
        },
      },
      async ({ documentos }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'POST', '/correo-ingesta', { documentos })),
    )

    server.registerTool(
      'hilvan_resumen_contador',
      {
        title: 'Resumen para el contador',
        description:
          'ESTIMACIÓN de lo que la empresa debe transferir/declarar en el mes para el contador (Juan Carlos): ' +
          'IVA a pagar, retención de honorarios, PPM, Previred, IUSC y los honorarios del propio contador, con ' +
          'total estimado y desglose línea por línea. Sirve para anticipar "¿cuánto voy a tener que transferir ' +
          'este mes?". NO es el F29 oficial — preséntalo SIEMPRE como estimación; el monto definitivo lo arma el ' +
          'contador. Si el IVA del mes da a favor, lo indica en iva_a_favor (se arrastra, no se paga). Opcional: ' +
          'honorarios para sobrescribir el honorario del contador (si se omite, usa el valor configurado). NUNCA des consejo de inversión.',
        inputSchema: {
          periodo: z.string().optional().describe('YYYY-MM; default = mes actual'),
          honorarios: z
            .number()
            .optional()
            .describe('honorarios del contador a incluir en el total; si se omite, usa el configurado'),
        },
      },
      async ({ periodo, honorarios }, extra) => {
        const params = new URLSearchParams()
        if (periodo) params.set('periodo', periodo)
        if (honorarios != null) params.set('honorarios', String(honorarios))
        const qs = params.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/resumen-contador${qs ? `?${qs}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_estado_financiero',
      {
        title: 'Estado financiero',
        description:
          'Panorama financiero del mes para responder "cómo vamos". Incluye: ingresos (facturado, cobrado, por_cobrar con aging, por_facturar = aprobado sin factura), egresos (total, por_origen, por_categoria, por_pagar = deuda REAL en neto [interno+enviada/externo+aprobada], y conciliado/no_conciliado = cruce con banco, OTRO concepto), creditos (cuotas del mes + deuda_vigente_total + proxima_cuota), nomina (planilla mensual), inversiones (solo estado — NO des consejo de inversión), flujo_varios, resumen (resultado devengado, flujo_del_mes = lo cobrado menos lo pagado en el mes, saldo_bancos = el último saldo conocido; null si falta), un array `alertas` (señales: cobros vencidos, cuotas vencidas/por vencer, mes en rojo, flujo del mes negativo; nivel "alta"/"media") y un array `recomendaciones` (acciones operativas: compromisos del mes vs caja, facturar lo aprobado, cobrar lo vencido, provisionar cuota próxima, mes en rojo; prioridad "alta"/"media"/"info"). Si hay alertas o recomendaciones, menciónalas aunque no las pidan. "Lo que falta pagar" = egresos.por_pagar (NO no_conciliado). NUNCA des consejo de inversión.',
        inputSchema: {
          periodo: z.string().optional().describe('YYYY-MM; default = mes actual'),
        },
      },
      async ({ periodo }, extra) =>
        ok(
          await callAgent(
            extra as ToolExtra,
            'GET',
            `/estado-financiero${periodo ? `?periodo=${encodeURIComponent(periodo)}` : ''}`,
          ),
        ),
    )

    // ── CH-10 CRM (pipeline de captación) ─────────────────────────────────────
    // Etapas: prospecto · contacto · conversacion · confirmado · nurture · descartado
    // Hitos NO ordinales (checklist en la ficha): lectura · producto_propuesto ·
    // cotizacion_enviada · reunion
    server.registerTool(
      'hilvan_crear_prospecto',
      {
        title: 'Crear prospecto (CRM)',
        description:
          'Crea un prospecto en el CRM. empresa REQUERIDO; opcionales: nombre_contacto, email, telefono, origen (linkedin|instagram|referido|feria|web|correo|otro), score (alta|media|baja), decisor, angulo, producto_objetivo (banco|lookbook|spot|sin_definir), arquetipo (feed|temporadas|sin_definir), responsable_id (uuid de profiles), notas (se guarda como una nota suelta), etapa (default prospecto), y la CLASIFICACIÓN: tamano + rubro + tipo_cliente. Clasifícalo aquí mismo si ya investigaste la marca: con rubro, al aprobarse se asigna responsable solo según las reglas; sin rubro nace huérfano y hay que volver a pasar por él. como_propuesta=true NO crea: deja el lead en la Bandeja de Aprobación (úsalo para leads de correo entrante). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          empresa: z.string(),
          nombre_contacto: z.string().optional(),
          email: z.string().optional(),
          telefono: z.string().optional(),
          origen: z.string().optional(),
          score: z.string().optional().describe('alta | media | baja'),
          decisor: z.string().optional(),
          angulo: z.string().optional(),
          producto_objetivo: z.string().optional().describe('banco | lookbook | spot | sin_definir'),
          arquetipo: z.string().optional().describe('feed | temporadas | sin_definir'),
          responsable_id: z.string().optional().describe('uuid de profiles'),
          notas: z.string().optional(),
          etapa: z.string().optional(),
          como_propuesta: z.boolean().optional().describe('true = dejar en la Bandeja en vez de crear'),
          nota_agente: z.string().optional().describe('por qué se propone (solo si como_propuesta)'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/crear', args)),
    )

    server.registerTool(
      'hilvan_buscar_prospecto',
      {
        title: 'Buscar prospecto',
        description: 'Busca prospectos por empresa, contacto o email.',
        inputSchema: { q: z.string() },
      },
      async ({ q }, extra) => ok(await callAgent(extra as ToolExtra, 'GET', `/crm/buscar?q=${encodeURIComponent(q)}`)),
    )

    server.registerTool(
      'hilvan_pipeline',
      {
        title: 'Pipeline CRM',
        description: 'Lista el pipeline con conteo por etapa. Cada prospecto trae tamano, segmento, sin_clasificar, ultimo_toque, toques, cadencia y dias_atraso: alcanza para auditar el estado del CRM sin pedir el detalle uno por uno. Filtros opcionales: responsable (uuid) y etapa.',
        inputSchema: {
          responsable: z.string().optional().describe('uuid de profiles'),
          etapa: z.string().optional(),
        },
      },
      async (args, extra) => {
        const qs = new URLSearchParams()
        if (args.responsable) qs.set('responsable', args.responsable)
        if (args.etapa) qs.set('etapa', args.etapa)
        const s = qs.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/crm/pipeline${s ? `?${s}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_mover_etapa',
      {
        title: 'Mover etapa de prospecto',
        description:
          'Cambia la etapa de un prospecto. Valida que la etapa exista. CONFIRMA con el usuario antes de llamar. ' +
          'AVANZAR (prospecto→contacto→conversacion) va directo si hay evidencia positiva. ' +
          'RETROCEDER usa `como_propuesta: true` + `evidencia`: no mueve nada, deja la propuesta en la Bandeja ' +
          'para que la apruebe un humano — retroceder se apoya en una ausencia, y una ausencia puede ser un ' +
          'fallo de búsqueda. NUNCA muevas a `confirmado` por inferencia: dispara el handoff a cotización.',
        inputSchema: {
          prospecto_id: z.string(),
          etapa: z.string(),
          como_propuesta: z.boolean().optional().describe('true = propone en la Bandeja en vez de mover'),
          evidencia: z.string().optional().describe('obligatoria si como_propuesta: por qué se propone'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/mover-etapa', args)),
    )

    server.registerTool(
      'hilvan_registrar_interaccion',
      {
        title: 'Registrar interacción (CRM)',
        description:
          'Agrega un toque a la bitácora de un prospecto. Indica al menos resumen o proximo_paso. Fechas en YYYY-MM-DD. tipo: correo|reunion|lectura|llamada|mensaje. CONFIRMA antes de llamar.',
        inputSchema: {
          prospecto_id: z.string(),
          fecha: z.string().optional().describe('YYYY-MM-DD'),
          tipo: z.string().optional(),
          resumen: z.string().optional(),
          proximo_paso: z.string().optional(),
          fecha_proximo: z.string().optional().describe('YYYY-MM-DD'),
          gmail_thread: z.string().optional().describe('id del hilo de Gmail — evita registrar dos veces el mismo correo'),
          respondido: z.boolean().optional().describe('el prospecto respondió'),
          enviado_por: z.string().optional().describe('quién hizo el contacto: "Simón", "Natalia"'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/interaccion', args)),
    )

    server.registerTool(
      'hilvan_insight_escribir',
      {
        title: 'Guardar insight de abordaje (CRM)',
        description:
          'Deja en la ficha del prospecto el PORQUÉ del abordaje, visible para Nati y Simón. ' +
          'tipo: investigacion (lo que encontraste de la marca — Brave, su sitio, su IG) | ' +
          'lectura (extraído de su dossier de La Lectura) | ' +
          'literatura (qué corresponde según la secuencia de ventas: toque 1-2 valor, 3-4 pedir un ' +
          'avance, 5+ reactivar). Guarda lo que fundamenta el borrador, no el borrador — ese va en ' +
          'hilvan_borrador_escribir.',
        inputSchema: {
          prospecto_id: z.string(),
          tipo: z.string().optional().describe('investigacion | lectura | literatura'),
          titulo: z.string().describe('una línea, concreta'),
          detalle: z.string().optional(),
          fuente: z.string().optional().describe('URL, o el nombre de la obra si es literatura'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/insight', args)),
    )

    server.registerTool(
      'hilvan_insights_leer',
      {
        title: 'Insights de abordaje de un prospecto (CRM)',
        description: 'SOLO LECTURA: lo ya averiguado sobre este prospecto. Míralo antes de investigar de nuevo.',
        inputSchema: { prospecto_id: z.string() },
      },
      async ({ prospecto_id }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/crm/insight?prospecto_id=${encodeURIComponent(prospecto_id)}`)),
    )

    server.registerTool(
      'hilvan_repertorio_leer',
      {
        title: 'Repertorio: lo que Casa Hiedra ya hizo (CRM)',
        description:
          'SOLO LECTURA. El cuerpo de obra, con links. Úsalo ANTES de escribir un correo: la regla ' +
          'de credenciales pide siempre DOS referencias, una marca grande que reconozcan y una ' +
          'chica del porte del prospecto — nunca cuatro, que se leen como currículum. ' +
          'Pasa `credenciales_para` con el rubro del prospecto (moda, belleza, retail…) y devuelve ' +
          'el par ya elegido en `credenciales`, descartando los links rotos. ' +
          'Si `delRubro` viene false, no había del rubro y son de otro: dilo en el borrador o no las uses.',
        inputSchema: {
          credenciales_para: z.string().optional().describe('rubro del prospecto — devuelve el par grande+chica listo'),
          rubro: z.string().optional(),
          escala: z.string().optional().describe('grande | chica'),
          formato: z.string().optional().describe('banco | lookbook | spot | otro'),
          q: z.string().optional().describe('buscar por marca'),
          incluir_no_mostrables: z.boolean().optional().describe('incluye lo que decidimos no mostrar'),
        },
      },
      async (args, extra) => {
        const qs = new URLSearchParams()
        for (const [k, v] of Object.entries(args)) {
          if (v !== undefined && v !== null && v !== '') qs.set(k, String(v))
        }
        return ok(await callAgent(extra as ToolExtra, 'GET', `/crm/repertorio?${qs.toString()}`))
      },
    )

    server.registerTool(
      'hilvan_repertorio_escribir',
      {
        title: 'Guardar un trabajo en el Repertorio (CRM)',
        description:
          'Agrega o actualiza un trabajo del cuerpo de obra. Sin `id` busca por marca+formato+año ' +
          'y actualiza si ya existe, así que la rutina puede correr dos veces sin duplicar. ' +
          '`escala` es lo que hace funcionar la regla de credenciales: marca `grande` la que ' +
          'cualquiera reconoce y `chica` la del porte de un prospecto pequeño — sin ella el trabajo ' +
          'no sirve para armar el par. `mostrable: false` para lo que se conserva como contexto ' +
          'pero decidimos no exhibir (el material viejo del canal de YouTube). ' +
          'Un link nuevo entra `sin_revisar` y NO puedes declararlo vivo: eso lo decide ' +
          'hilvan_repertorio_revisar. Al editar un trabajo, reenvía cada link con su `revisado_en` ' +
          'para no perder el resultado de la última revisión.',
        inputSchema: {
          id: z.string().optional().describe('sólo para editar uno existente'),
          marca: z.string(),
          rubro: z.string().optional().describe('minúsculas y singular: moda, belleza, retail, educacion…'),
          escala: z.string().optional().describe('grande | chica'),
          anio: z.number().optional(),
          formato: z.string().optional().describe('banco | lookbook | spot | otro'),
          descripcion: z.string().optional().describe('qué se hizo, concreto — sirve de material para el correo'),
          links: z.array(z.any()).optional().describe('URLs (string) u objetos {url, titulo, plataforma}'),
          mostrable: z.boolean().optional(),
          notas: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/repertorio', args)),
    )

    server.registerTool(
      'hilvan_repertorio_revisar',
      {
        title: 'Revisar que los links del Repertorio sigan vivos (CRM)',
        description:
          'Comprueba los links y marca los rotos. Sin `id` revisa todo el catálogo. ' +
          'Córrelo cada tanto: un link roto en un correo de captación es peor que ningún link. ' +
          'Un 403 o un timeout NO se marca muerto (Instagram bloquea bots) — sale en ' +
          '`no_concluyentes` para mirarlo a mano. Si viene `aviso`, se cortó por tope y falta revisar.',
        inputSchema: { id: z.string().optional().describe('un trabajo puntual; omitir para revisar todo') },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/repertorio/revisar', args)),
    )

    server.registerTool(
      'hilvan_interacciones',
      {
        title: 'Bitácora de un prospecto (CRM)',
        description:
          'SOLO LECTURA: los toques ya registrados de un prospecto, del más reciente al más antiguo. ' +
          'Devuelve total, cuántos tuvieron respuesta, la fecha del último y `hilos_registrados` ' +
          '(los gmail_thread ya anotados). Úsalo ANTES de registrar para no duplicar.',
        inputSchema: { prospecto_id: z.string() },
      },
      async ({ prospecto_id }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/crm/interacciones?prospecto_id=${encodeURIComponent(prospecto_id)}`)),
    )

    server.registerTool(
      'hilvan_registrar_interacciones_bulk',
      {
        title: 'Registrar muchas interacciones (CRM)',
        description:
          'Registra hasta 200 toques de una vez — para la reconciliación de correos, donde la primera ' +
          'corrida son decenas. Valida TODO antes de escribir: si una entrada está mal, no se escribe nada. ' +
          'Los `gmail_thread` ya registrados se OMITEN y se reportan, así la rutina puede correr dos veces ' +
          'sin duplicar. CONFIRMA antes de llamar.',
        inputSchema: {
          interacciones: z.array(z.object({
            prospecto_id: z.string(),
            fecha: z.string().optional().describe('YYYY-MM-DD'),
            tipo: z.string().optional().describe('correo|reunion|lectura|llamada|mensaje'),
            resumen: z.string().optional(),
            respondido: z.boolean().optional(),
            proximo_paso: z.string().optional(),
            fecha_proximo: z.string().optional().describe('YYYY-MM-DD'),
            gmail_thread: z.string().optional(),
            enviado_por: z.string().optional(),
          })).describe('cada una necesita al menos resumen o proximo_paso'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/interacciones-bulk', args)),
    )

    server.registerTool(
      'hilvan_proximos_seguimientos',
      {
        title: 'Próximos seguimientos (CRM)',
        description: 'LA AGENDA DE CONTACTO: a quién le toca hoy y a quién dentro de `dias` (default 7). Corre sobre el mismo motor de cadencia que el digest matinal y la pantalla del CRM, así que sus números coinciden — úsala para planificar el día en vez de hilvan_digest_matinal {dry:true}. Ordenada por prioridad: primero quien respondió, después el más atrasado. Devuelve aparte `por_verificar`: los que están fuera de la agenda porque su ficha no es de fiar — resolverlos es trabajo, no se esconden. Y devuelve `cotejo`: cuándo se cotejaron los correos por última vez. SI `cotejo.avisar` ES TRUE, ESTA AGENDA NO ES CONFIABLE — está calculada sobre respuestas que no se registraron, así que puede haber gente esperando contestación marcada como si nunca hubiera hablado. Cotejá antes de escribir borradores; si no puedes cotejar, dilo en el reporte en vez de redactar a ciegas. Devuelve estado, ultimo_toque, dias_atraso y sin_respuesta. Excluye confirmado/descartado/nurture/en_frio y a los agotados (16 toques sin respuesta).',
        inputSchema: { dias: z.number().optional().describe('ventana en días (default 7)') },
      },
      async ({ dias }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/crm/seguimientos${dias ? `?dias=${encodeURIComponent(dias)}` : ''}`)),
    )

    server.registerTool(
      'hilvan_registrar_lectura',
      {
        title: 'Registrar La Lectura (CRM)',
        description: 'Guarda "La Lectura" de un prospecto y aplica la heurística E7 (feed→banco, temporadas→lookbook): completa producto_objetivo/arquetipo si faltan y avanza la etapa a lectura_entregada. producto_derivado: banco|lookbook.',
        inputSchema: {
          prospecto_id: z.string(),
          url: z.string().optional(),
          dossier_ref: z.string().optional(),
          producto_derivado: z.string().optional().describe('banco | lookbook'),
          fecha: z.string().optional().describe('YYYY-MM-DD'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/lectura', args)),
    )

    server.registerTool(
      'hilvan_derivar_brief_cotizacion',
      {
        title: 'Derivar brief a cotización (CRM)',
        description: 'Genera un brief estratégico desde el prospecto y lo deja como PROPUESTA en la Bandeja (tipo brief_cotizacion). NUNCA deriva solo a cotización: requiere aprobación. Úsalo cuando el prospecto se confirma.',
        inputSchema: { prospecto_id: z.string(), nota_agente: z.string().optional() },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/brief', args)),
    )

    server.registerTool(
      'hilvan_metricas_crm',
      {
        title: 'Métricas CRM',
        description: 'Métricas del CRM: concentración Falabella (KPI norte de diversificación: % no-Falabella en pipeline y en ganados), conteo por etapa y por responsable, y `cruce_origen_tamano`: qué tamaño de cliente trae cada canal (entrante vs frío: cuántos chica/mediana/grande, % chica, confirmados y descartados; excluye fichas dudosas). Con `desde` el cruce se acota a los prospectos creados desde esa fecha — sirve para medir si un cambio en el sitio movió la calidad de los leads. La línea base del 19-sep-2026 está en docs/crm/linea-base-leads-2026-09-19.md.',
        inputSchema: { desde: z.string().optional().describe('YYYY-MM-DD: solo prospectos creados desde esa fecha') },
      },
      async ({ desde }, extra) => ok(await callAgent(extra as ToolExtra, 'GET', `/crm/metricas${desde ? `?desde=${encodeURIComponent(desde)}` : ''}`)),
    )

    server.registerTool(
      'hilvan_biblioteca_contactos',
      {
        title: 'Biblioteca de contactos (CRM)',
        description: 'Insights empíricos de contactos por etapa del Kanban (promedio y mediana de toques, tasa de respuesta) + a qué toque cierran los confirmados vs a cuál se enfrían. Úsalo para fundamentar recomendaciones. Solo lectura.',
        inputSchema: {},
      },
      async (_args, extra) => ok(await callAgent(extra as ToolExtra, 'GET', '/crm/biblioteca')),
    )

    server.registerTool(
      'hilvan_borrador_leer',
      {
        title: 'Leer borrador de respuesta (CRM)',
        description: 'Lee la casilla de borradores de respuesta de un prospecto (correos redactados con material, links y paquetes en PDF).',
        inputSchema: { prospecto_id: z.string() },
      },
      async ({ prospecto_id }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/crm/borrador?prospecto_id=${encodeURIComponent(prospecto_id)}`)),
    )

    server.registerTool(
      'hilvan_borrador_escribir',
      {
        title: 'Escribir borrador de respuesta (CRM)',
        description: 'Rellena/actualiza la casilla de borrador de respuesta de un prospecto. prospecto_id REQUERIDO; asunto, cuerpo, links[] (material propio), adjuntos[] (paquetes/PDF), estado (borrador|listo|enviado), id (para actualizar), contacto_id. NO envía el correo: deja el borrador para que un humano lo revise/envíe.',
        inputSchema: {
          prospecto_id: z.string(),
          id: z.string().optional(),
          asunto: z.string().optional(),
          cuerpo: z.string().optional(),
          links: z.array(z.string()).optional(),
          adjuntos: z.array(z.string()).optional(),
          estado: z.string().optional(),
          contacto_id: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/borrador', args)),
    )

    server.registerTool(
      'hilvan_reglas_crm',
      {
        title: 'Reglas del CRM',
        description: 'Las reglas vigentes del CRM de Casa Hiedra, tal como están en el repo: correos (qué y cómo se escribe, incl. ciclo de vida de borradores y descarte de canales muertos), cadencia (cuándo toca el próximo contacto), reparto (de quién es cada prospecto), misiones (cómo se proponen las misiones del equipo — GUÍA, no reglamento) negociacion (técnicas de Never Split the Difference adaptadas: etiquetas, preguntas calibradas, protocolo de objeción de precio) y whatsapp (cómo se cotejan y registran las conversaciones del WhatsApp de la empresa). LÉELAS AL EMPEZAR cada rutina — son la fuente de verdad y cambian. Sin parámetros trae las seis; doc=correos|cadencia|reparto|misiones|negociacion|whatsapp trae una.',
        inputSchema: { doc: z.string().optional() },
      },
      async ({ doc }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/crm/reglas${doc ? `?doc=${encodeURIComponent(doc)}` : ''}`)),
    )

    server.registerTool(
      'hilvan_misiones_listar',
      {
        title: 'Misiones cargadas',
        description: 'Las misiones que Tomás YA eligió y están cargadas en Hilván, con si la persona las declaró cumplidas. Sin parámetros trae la semana en curso; desde=YYYY-MM-DD trae desde esa fecha. LLÁMALA ANTES de proponer: sin esto vuelves a proponer espacios que ya están tomados. `cumplida` te sirve para CALIBRAR lo que propones —si un tipo de misión no se cumple nunca, el problema es la misión— pero NO para llevar la cuenta de quién cumplió: eso sería un ranking y no existe tablero de cumplimiento.',
        inputSchema: { desde: z.string().optional() },
      },
      async ({ desde }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/misiones${desde ? `?desde=${encodeURIComponent(desde)}` : ''}`)),
    )

    server.registerTool(
      'hilvan_misiones_crear',
      {
        title: 'Cargar misiones elegidas',
        description: 'Carga las misiones que Tomás YA ELIGIÓ, para que aparezcan en el dashboard y el perfil de cada persona. NO cargues opciones ni propuestas: tú propones dos o tres alternativas en tu reporte, Tomás elige, y recién ahí llamas esto con las elegidas. Reglas que la herramienta hace cumplir (lee la regla `misiones` de hilvan_reglas_crm antes): el texto NO lleva conteos —"tus 11 sin primer contacto" envejece y la misión pasa a mentir; el número va en fuente_verificacion con verificado_en—; `persona` es el nombre o el email de un perfil real; la semanal se guarda en el lunes de su semana aunque mandes otro día. Valida TODO antes de escribir: si algo falla no escribe nada y te dice qué. Si ya hay misión en ese espacio responde 409; manda reemplazar:true para pisarla. Reversible con hilvan_deshacer (borra las creadas y restaura las pisadas).',
        inputSchema: {
          misiones: z.array(z.object({
            persona: z.string(),
            tipo: z.enum(['diaria', 'semanal']),
            texto: z.string(),
            guia: z.string().optional(),
            fuente_verificacion: z.string().optional(),
            verificado_en: z.string().optional(),
            fecha_objetivo: z.string(),
          })),
          reemplazar: z.boolean().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/misiones', args)),
    )

    server.registerTool(
      'hilvan_editar_prospecto',
      {
        title: 'Editar prospecto (CRM)',
        description: 'Corrige los datos de un prospecto. prospecto_id REQUERIDO; sólo se escriben los campos que mandes (los que omitas quedan intactos). Manda "" para vaciar uno. Úsalo sobre todo para arreglar `origen`: decide si el prospecto es frío o entrante y con eso la secuencia de correos. NO cambia etapa (usa hilvan_mover_etapa) ni responsable (usa hilvan_solicitar_asignacion); para tamaño/rubro/tipo de cliente usa hilvan_clasificar_prospecto; para notas usa hilvan_nota_escribir. Guarda el valor anterior en la auditoría para poder revertir.',
        inputSchema: {
          prospecto_id: z.string(),
          empresa: z.string().optional(),
          nombre_contacto: z.string().optional(),
          email: z.string().optional(),
          telefono: z.string().optional(),
          origen: z.string().optional().describe('lectura|landing|brief|web|feria|referido|correo|linkedin|instagram|otro'),
          arquetipo: z.string().optional(),
          score: z.string().optional(),
          decisor: z.string().optional(),
          angulo: z.string().optional(),
          producto_objetivo: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/editar', args)),
    )

    server.registerTool(
      'hilvan_editar_interaccion',
      {
        title: 'Editar interacción (CRM)',
        description: 'Corrige una interacción ya registrada. interaccion_id REQUERIDO; sólo se escriben los campos que mandes. Úsalo sobre todo para poner `gmail_thread` en interacciones cargadas a mano: sin ese campo el cotejo diario no las reconoce y las vuelve a insertar cada vez, dejando duplicados que inflan el conteo de toques y corren la cadencia. Los ids salen de hilvan_interacciones. Guarda el valor anterior en la auditoría.',
        inputSchema: {
          interaccion_id: z.string(),
          gmail_thread: z.string().optional(),
          fecha: z.string().optional().describe('YYYY-MM-DD'),
          tipo: z.string().optional(),
          resumen: z.string().optional(),
          proximo_paso: z.string().optional(),
          fecha_proximo: z.string().optional().describe('YYYY-MM-DD — contexto, no decide la agenda'),
          enviado_por: z.string().optional(),
          respondido: z.boolean().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/interaccion/editar', args)),
    )

    server.registerTool(
      'hilvan_datos_dudosos',
      {
        title: 'Fichas por verificar (CRM)',
        description: 'Marca o levanta la marca de "datos por verificar", y sin argumentos lista los marcados. Es para cuando la FICHA no es de fiar: el contacto es de otra empresa, el nombre se capturó de un menú del sitio, el dato vino de una corrida que trajo basura. NO es lo mismo que En frío — un prospecto frío no empeora si lo dejas quieto, uno con la ficha equivocada empeora cada vez que lo trabajas, así que éste SALE DE LA AGENDA hasta resolverse y no se le escribe. Marcar exige `duda` (qué está mal); resolver exige `verificado` (qué comprobaste), y la duda anterior se conserva como historia. El listado trae además `etapas_inconsistentes`: prospectos cuya ETAPA no calza con lo registrado (en conversación sin ninguna respuesta, confirmado sin historial, un rechazo como último registro y sin mover). Eso se calcula al leer y NO marca ni mueve nada: cada uno trae su `sugerencia`. La causa más común es que la conversación pasó por un canal que el CRM no ve, así que antes de proponer un cambio de etapa revisa hilvan_preguntas_equipo y, si no hay respuesta, repórtalo como pendiente humano.',
        inputSchema: {
          prospecto_id: z.string().optional().describe('sin él, lista los marcados'),
          duda: z.string().optional().describe('qué está mal — para MARCAR'),
          verificado: z.string().optional().describe('qué comprobaste — para RESOLVER'),
        },
      },
      async (args, extra) =>
        args?.prospecto_id
          ? ok(await callAgent(extra as ToolExtra, 'POST', '/crm/datos-dudosos', args))
          : ok(await callAgent(extra as ToolExtra, 'GET', '/crm/datos-dudosos')),
    )

    server.registerTool(
      'hilvan_contactos_listar',
      {
        title: 'Árbol de contactos (CRM)',
        description: 'Quién es quién en la marca, con su `contacto_id`. De acá salen los ids que piden hilvan_hilo, hilvan_registrar_respuesta y hilvan_borrador_escribir. LLÁMALA ANTES de crear un contacto: es como se evita tener a la misma persona dos veces. Cada uno trae `en_hilo_abierto` (si ya está anclado a una conversación viva) y `fuente` (de dónde salió). Devuelve además `hilos_sin_contacto`: líneas abiertas sin nadie asignado, que son las que hay que emparejar.',
        inputSchema: { prospecto_id: z.string() },
      },
      async ({ prospecto_id }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/crm/contactos?prospecto_id=${encodeURIComponent(prospecto_id)}`)),
    )

    server.registerTool(
      'hilvan_contacto_crear',
      {
        title: 'Agregar un contacto (CRM)',
        description: 'Agrega una persona al árbol de la marca. Necesita al menos nombre o email. Rechaza correos repetidos dentro de la misma marca (409 con el contacto_id existente): dos fichas de la misma persona parten la conversación en dos. `fuente` es de dónde salió el dato —el correo, la reunión, el sitio— y sostiene la regla de no inventar: si no sabes de dónde salió, no lo crees. Cuando la marca tiene UNA sola línea abierta y está sin contacto, lo ancla ahí automáticamente (desactivable con anclar_a_hilo:false). Úsalo en el cotejo diario: cada correo trae el nombre y la dirección de quien firma, y hoy ese dato se pierde.',
        inputSchema: {
          prospecto_id: z.string(),
          nombre: z.string().optional(),
          email: z.string().optional(),
          cargo: z.string().optional(),
          telefono: z.string().optional(),
          fuente: z.string().optional().describe('de qué correo, reunión o página salió'),
          notas: z.string().optional(),
          es_decisor: z.boolean().optional(),
          anclar_a_hilo: z.boolean().optional().describe('default true'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/contactos', args)),
    )

    server.registerTool(
      'hilvan_contacto_editar',
      {
        title: 'Corregir un contacto (CRM)',
        description: 'Corrige los datos de una persona del árbol. contacto_id REQUERIDO; sólo se escriben los campos que mandes. Es la vía para arreglar correos mal tipeados sin perder la conversación colgada de ese contacto — hay al menos uno con "gmail.con" que llegó así desde el formulario web. Guarda el valor anterior en la auditoría.',
        inputSchema: {
          contacto_id: z.string(),
          nombre: z.string().optional(),
          email: z.string().optional(),
          cargo: z.string().optional(),
          telefono: z.string().optional(),
          fuente: z.string().optional(),
          notas: z.string().optional(),
          es_decisor: z.boolean().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'PATCH', '/crm/contactos', args)),
    )

    server.registerTool(
      'hilvan_contacto_borrar',
      {
        title: 'Borrar un contacto (CRM)',
        description: 'Borra una persona del árbol. SOLO si no tiene conversación asociada: con mensajes o líneas encima ya no es un error de tipeo sino historia, y borrarlo dejaría esa conversación sin dueño — ahí corresponde hilvan_contacto_editar. Sirve para deshacer un contacto creado por error.',
        inputSchema: { contacto_id: z.string() },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'DELETE', '/crm/contactos', args)),
    )

    server.registerTool(
      'hilvan_notas_leer',
      {
        title: 'Notas del prospecto (CRM)',
        description: 'Las notas sueltas de un prospecto, de la más nueva a la más vieja. Reemplazan al campo único `prospectos.notas`, que quedó vacío en ago-2026. Cada nota trae `tipo` (nota|lectura|acuerdo) y `bloqueada`. Devuelve además `lectura`: el dossier de La Lectura, que NO es una nota —viene de otra tabla y no se edita por acá—. Léelas antes de redactar: es donde está lo que se sabe de la marca y no cabe en la bitácora.',
        inputSchema: { prospecto_id: z.string() },
      },
      async ({ prospecto_id }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/crm/notas?prospecto_id=${encodeURIComponent(prospecto_id)}`)),
    )

    server.registerTool(
      'hilvan_nota_escribir',
      {
        title: 'Escribir una nota (CRM)',
        description: 'Agrega una nota a un prospecto. Una nota por tema —para eso dejaron de ser un campo único—. `bloqueada: true` la guarda como REGISTRO: no se podrá editar después, sólo borrar. Úsalo para lo que llegó de afuera o lo que se pactó con el cliente, nunca para apuntes de trabajo que después habrá que corregir. Esto NO es la bitácora (eso es lo que pasó) ni un insight (eso es el porqué del abordaje).',
        inputSchema: {
          prospecto_id: z.string(),
          cuerpo: z.string(),
          titulo: z.string().optional(),
          tipo: z.string().optional().describe('nota | lectura | acuerdo — default nota'),
          bloqueada: z.boolean().optional().describe('true = registro congelado, no editable'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/notas', args)),
    )

    server.registerTool(
      'hilvan_nota_editar',
      {
        title: 'Corregir una nota (CRM)',
        description: 'Corrige una nota. nota_id REQUERIDO; sólo se escriben los campos que mandes (los que omitas quedan intactos). Existe para que puedas arreglar lo que escribiste mal en vez de dejar dos notas del mismo tema: escribir una encima deja basura. NO sirve para notas bloqueadas —eso es un registro y cambiarlo en silencio es justo lo que el candado impide—: si una bloqueada está mal, bórrala con hilvan_nota_borrar y escribe otra. Guarda el valor anterior en la auditoría.',
        inputSchema: {
          nota_id: z.string(),
          cuerpo: z.string().optional(),
          titulo: z.string().optional(),
          tipo: z.string().optional().describe('nota | lectura | acuerdo'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'PATCH', '/crm/notas', args)),
    )

    server.registerTool(
      'hilvan_nota_borrar',
      {
        title: 'Borrar una nota (CRM)',
        description: 'Borra una nota. Acepta también las BLOQUEADAS: el candado impide editar, no borrar, porque borrar es visible y queda entero en la auditoría —la nota completa se guarda ahí— mientras que editar un registro en silencio no deja rastro. Es la salida cuando algo se bloqueó mal. Antes de borrar algo que no escribiste tú, dilo en el reporte.',
        inputSchema: { nota_id: z.string() },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'DELETE', '/crm/notas', args)),
    )

    server.registerTool(
      'hilvan_bitacora',
      {
        title: 'Bitácora conversacional (CRM)',
        description: 'La conversación completa con una marca, agrupada en líneas (hilos): quién dijo qué, a quién, y contestando a qué. Cada mensaje trae `direccion` (enviado = nosotros | recibido = ellos) y `quien` (nombre real). Úsala en vez de hilvan_interacciones cuando necesites ENTENDER la conversación: sin la dirección no se distingue "le escribimos tres veces" de "nos escribieron tres veces". Devuelve también las líneas cerradas y por qué se cerraron.',
        inputSchema: { prospecto_id: z.string() },
      },
      async ({ prospecto_id }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/crm/bitacora?prospecto_id=${encodeURIComponent(prospecto_id)}`)),
    )

    server.registerTool(
      'hilvan_registrar_respuesta',
      {
        title: 'Registrar respuesta recibida (CRM)',
        description: 'Registra lo que la contraparte CONTESTÓ (mensaje entrante). Es la otra mitad del cotejo de correos: hasta ahora encontrar una respuesta sólo permitía marcar un booleano y el contenido —la objeción, el "está caro", el "vuelve en marzo"— se perdía. Marca automáticamente como respondido el mensaje al que contesta, que es de donde la cadencia saca el estado más urgente. NO uses hilvan_registrar_interaccion para esto: eso registra toques NUESTROS y correría la escalera al revés.',
        inputSchema: {
          prospecto_id: z.string(),
          resumen: z.string().optional().describe('en una línea: qué dijeron'),
          cuerpo: z.string().optional().describe('la respuesta completa'),
          fecha: z.string().optional().describe('YYYY-MM-DD, default hoy'),
          tipo: z.string().optional().describe('correo|llamada|mensaje|reunion'),
          contacto_id: z.string().optional().describe('quién de la marca contestó'),
          responde_a: z.string().optional().describe('id del mensaje nuestro; default el último enviado'),
          hilo_id: z.string().optional(),
          gmail_thread: z.string().optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/respuesta', args)),
    )

    server.registerTool(
      'hilvan_cotizacion_ordenar',
      {
        title: 'Ordenar una cotización',
        description: 'Ordena una cotización completa en UNA llamada: los grupos, los sub-grupos de un grupo y los ítems de un grupo o sub-grupo. En cada orden, `orden` es una lista de NOMBRES (o ids): lo nombrado va primero, en ese orden, y lo que NO nombras queda después conservando su orden relativo — para dejar "Producción y Cámara primero" basta nombrar esos dos. `departamento` y `subgrupo` también aceptan nombre o id; los nombres no distinguen mayúsculas ni tildes. Si un nombre calza con dos elementos (dos ítems "Asistente") responde 400 con sus ids: usa el id, no adivines. Valida TODO antes de escribir: si algo falla no cambia nada y te dice qué nombres existen. El orden es presentación pura —no entra en ningún total— así que sirve en cualquier estado, también en cotizaciones enviadas o aprobadas; ojo que cambia cómo la ve el cliente en su link y en el PDF. Si `numero` tiene varias versiones o variantes responde 400 con la lista: cada documento tiene su propio orden, indica cotizacion_id. La respuesta trae `estructura`, el esqueleto completo como queda. Saca los nombres de hilvan_cotizacion_detalle. Reversible con hilvan_deshacer.',
        inputSchema: {
          cotizacion_id: z.string().optional(),
          numero: z.string().optional().describe('ej. CH-2026-104; solo si tiene un único documento'),
          ordenes: z.array(z.object({
            nivel: z.enum(['departamento', 'subgrupo', 'item']),
            departamento: z.string().optional().describe('nombre o id del grupo; obligatorio para subgrupo e item'),
            subgrupo: z.string().optional().describe('nombre o id; solo para ordenar los ítems DE un sub-grupo. Sin esto se ordenan los ítems directos del grupo'),
            orden: z.array(z.string()).describe('nombres o ids, en el orden deseado'),
          })),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/cotizacion-ordenar', args)),
    )

    server.registerTool(
      'hilvan_preguntas_equipo',
      {
        title: '¿En qué quedó? — preguntas al equipo (CRM)',
        description: 'Lo que el digest de la mañana le preguntó al equipo sobre prospectos con reunión reciente o conversación callada, y lo que contestaron. SOLO LECTURA (contestar es de personas, desde su correo). El CRM solo ve lo que pasa por correo; esto es lo que pasó por WhatsApp, teléfono o en persona. Úsalo ANTES de redactar: una pregunta ABIERTA sobre un prospecto significa "acá el CRM probablemente está ciego" — NO le redactes una insistencia ni propongas enfriarlo por falta de respuesta; repórtalo como pendiente humano. Una CONTESTADA ya dejó su efecto en la ficha (una interacción, un aplazamiento o el paso a descartado): léela para entender el contexto, no la vuelvas a registrar.',
        inputSchema: { prospecto_id: z.string().optional() },
      },
      async ({ prospecto_id }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/crm/preguntas${prospecto_id ? `?prospecto_id=${encodeURIComponent(prospecto_id)}` : ''}`)),
    )

    // ── WhatsApp → CRM (número de empresa en coexistencia con la Cloud API) ──
    server.registerTool(
      'hilvan_whatsapp_pendientes',
      {
        title: 'WhatsApp: conversaciones sin registrar (CRM)',
        description: 'Las conversaciones de WhatsApp del número de empresa que todavía NO están en el CRM, agrupadas por prospecto y día, de la más antigua a la más nueva. Trae los dos lados: lo que escribieron ellos y lo que mandamos desde el celular. SOLO LECTURA. Es el cotejo de WhatsApp, hermano del cotejo de correos: sin esto la ficha muestra abandono donde hubo conversación, y se le termina insistiendo a alguien que ya dijo que no. Por cada conversación: léela, resúmela y regístrala con hilvan_whatsapp_registrar. `sin_texto` cuenta audios/fotos que no puedes leer: dilo en el resumen ("incluye 2 audios sin transcribir") en vez de adivinar. `desconocidos_pendientes` avisa que hay números en cuarentena (hilvan_whatsapp_desconocidos). Lee la regla `whatsapp` de hilvan_reglas_crm antes.',
        inputSchema: {
          prospecto_id: z.string().optional().describe('solo las de un prospecto'),
          limite: z.number().optional().describe('conversaciones por llamada, default 20, máx 50'),
        },
      },
      async ({ prospecto_id, limite }, extra) => {
        const q = new URLSearchParams()
        if (prospecto_id) q.set('prospecto_id', prospecto_id)
        if (limite) q.set('limite', String(limite))
        const qs = q.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/whatsapp/pendientes${qs ? `?${qs}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_whatsapp_registrar',
      {
        title: 'WhatsApp: registrar conversación en el CRM',
        description: 'Pasa al CRM la conversación de WhatsApp de UN prospecto en UN día (los datos salen de hilvan_whatsapp_pendientes). Toma sola todos los mensajes pendientes de ese día: crea un toque enviado (tipo mensaje) si nosotros escribimos y una respuesta recibida si ellos escribieron, y marca como respondido el mensaje nuestro al que contestan. Al CRM va tu RESUMEN, no la transcripción: escribe qué se habló y en qué quedó ("postergó el proyecto sin fecha", "pidió precio de media jornada", "no llegó a la reunión, tercera vez"). Si de la conversación sale un compromiso, ponlo en proximo_paso/fecha_proximo. Para ruido sin contenido comercial (un "gracias!", un sticker) usa sin_registro:true con motivo: los marca como vistos sin ensuciar la ficha. NO mueve etapas: si la conversación muestra que avanzó o que se cayó, propónlo aparte con hilvan_mover_etapa como_propuesta. Reversible con hilvan_deshacer (borra lo creado y devuelve los mensajes a pendientes).',
        inputSchema: {
          prospecto_id: z.string(),
          fecha: z.string().describe('YYYY-MM-DD, el día de la conversación tal como viene en pendientes'),
          resumen: z.string().optional().describe('qué se habló y en qué quedó; obligatorio salvo sin_registro'),
          proximo_paso: z.string().optional(),
          fecha_proximo: z.string().optional().describe('YYYY-MM-DD'),
          sin_registro: z.boolean().optional().describe('true = ruido: marcar como visto sin crear interacción'),
          motivo: z.string().optional().describe('obligatorio con sin_registro'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/whatsapp/registrar', args)),
    )

    server.registerTool(
      'hilvan_whatsapp_desconocidos',
      {
        title: 'WhatsApp: números en cuarentena',
        description: 'Números que hablaron con el WhatsApp de la empresa y no calzan con ningún prospecto ni contacto. De ellos NO se guarda contenido: solo número, nombre de perfil, fechas y cantidad de mensajes; se purgan solos a los 30 días. Sin `accion` los lista. accion="vincular" + prospecto_id: el número es de ese prospecto — se le pone como teléfono (o se crea un contacto si ya tenía otro) y desde ahí sus mensajes SÍ se guardan; lo anterior no se recupera. accion="ignorar": no es venta, no volver a preguntar. REGLA: vincula SOLO con fuente (el número aparece en una firma de correo, en el sitio, en la ficha de otro contacto). Un nombre de perfil parecido NO es fuente. Sin fuente, déjalo y repórtalo para que lo decida una persona. Reversible con hilvan_deshacer.',
        inputSchema: {
          accion: z.string().optional().describe('vincular | ignorar; omitir para listar'),
          telefono: z.string().optional(),
          prospecto_id: z.string().optional().describe('para vincular'),
          nombre: z.string().optional().describe('nombre del contacto si el prospecto ya tiene otro teléfono y el perfil no trae nombre'),
        },
      },
      async (args, extra) =>
        args.accion
          ? ok(await callAgent(extra as ToolExtra, 'POST', '/whatsapp/desconocidos', args))
          : ok(await callAgent(extra as ToolExtra, 'GET', '/whatsapp/desconocidos')),
    )

    server.registerTool(
      'hilvan_hilo',
      {
        title: 'Líneas de conversación (CRM)',
        description: 'Abre, cierra, reabre o ASIGNA CONTACTO a una línea de la bitácora. `asignar` {hilo_id, contacto_id} le pone cara a una conversación que ya existe — úsalo cuando identifiques a la persona a mitad de camino, en vez de abrir una línea nueva (eso reiniciaría la cadencia sólo para anotar un nombre). El contacto_id sale de hilvan_contactos_listar y tiene que ser de la misma marca. ABRIR cierra la vigente y REINICIA LA CADENCIA: los toques sin respuesta del interlocutor anterior dejan de contar. Úsalo cuando cambie la contraparte en la marca o cuando se retome después de mucho tiempo — así el prospecto no arranca agotado con la persona nueva. motivo/motivo_cierre: cambio_contacto | cambio_responsable | reinicio | sin_respuesta | manual.',
        inputSchema: {
          accion: z.string().describe('abrir | cerrar | reabrir | asignar'),
          prospecto_id: z.string().optional().describe('requerido para abrir'),
          hilo_id: z.string().optional().describe('requerido para cerrar/reabrir'),
          contacto_id: z.string().optional().describe('con quién es la línea (requerido en asignar)'),
          titulo: z.string().optional(),
          motivo: z.string().optional().describe('al cerrar'),
          motivo_cierre: z.string().optional().describe('al abrir: por qué se cierra la anterior'),
          cerrar_actual: z.boolean().optional().describe('default true'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/hilo', args)),
    )

    server.registerTool(
      'hilvan_solicitar_asignacion',
      {
        title: 'Pedir un prospecto (CRM)',
        description: 'Pide que un prospecto pase a otra persona. NO reasigna: deja una propuesta en la Bandeja para que la resuelva quien gestiona el reparto. `para` es el EMAIL de quien lo llevaría — si no calza con ningún usuario falla, en vez de adivinar por parecido de nombre. Usa esto cuando alguien del equipo pida llevar una marca; el reparto automático sigue siendo el camino normal.',
        inputSchema: {
          prospecto_id: z.string(),
          para: z.string().describe('email del futuro responsable'),
          motivo: z.string().optional(),
          pedido_por: z.string().optional().describe('nombre de quien lo pide'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/solicitar-asignacion', args)),
    )

    server.registerTool(
      'hilvan_clasificar_prospecto',
      {
        title: 'Clasificar prospecto (CRM)',
        description: 'Clasifica un prospecto por tamano (chica|mediana|grande), RUBRO —de qué es la marca— y TIPO DE CLIENTE —con quién se trabaja—. Son los ejes con que se asigna el responsable, y reemplazaron al viejo `segmento` (ago-2026), que mezclaba las dos preguntas y clasificaba el trabajo por el género de quien aparece o compra. Sin RUBRO no se asigna: es el que decide. Si el prospecto NO tiene responsable, lo asigna EN EL ACTO según las reglas (rental→Josué; estudiante/deporte/herramientas/videoclip→Simón; moda_intima/banco/lookbook-chica→Natalia; lookbook mediana-grande o empresa grande→Tomás; fallback→Simón). NO reasigna si ya tiene dueño. Fíjalo al investigar el lead. prospecto_id REQUERIDO.',
        inputSchema: {
          prospecto_id: z.string(),
          tamano: z.string().optional().describe('chica | mediana | grande'),
          rubro: z.string().optional().describe('moda | moda_intima | belleza | deporte | herramientas | consumo | retail | servicios | educacion | inmobiliaria | turismo | entretenimiento | rental | otro'),
          tipo_cliente: z.string().optional().describe('marca | agencia | institucion | emprendedor | estudiante | productora'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/clasificar', args)),
    )

    server.registerTool(
      'hilvan_digest_matinal',
      {
        title: 'Digest matinal (CRM)',
        description: 'Dispara el digest matinal del CRM (a cada operador: cuántos prospectos activos y borradores listos tiene). dry=true simula sin enviar y devuelve el cálculo; solo=<email> envía a un único destinatario (para probar). Sin parámetros envía a todos — úsalo con cuidado.',
        inputSchema: { dry: z.boolean().optional(), solo: z.string().optional() },
      },
      async ({ dry, solo }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/crm/digest-matinal?dry=${dry ? 'true' : 'false'}${solo ? `&solo=${encodeURIComponent(solo)}` : ''}`)),
    )

    server.registerTool(
      'hilvan_listar_aprobaciones',
      {
        title: 'Bandeja de aprobación (CRM)',
        description: 'Lista la Bandeja de Aprobación del CRM (crm_aprobaciones). estado: pendiente (default) | aprobado | descartado | todos.',
        inputSchema: { estado: z.string().optional() },
      },
      async ({ estado }, extra) =>
        ok(await callAgent(extra as ToolExtra, 'GET', `/crm/aprobaciones${estado ? `?estado=${encodeURIComponent(estado)}` : ''}`)),
    )

    server.registerTool(
      'hilvan_resolver_aprobacion',
      {
        title: 'Resolver aprobación (CRM)',
        description:
          'Resuelve un ítem de la Bandeja. accion=aprobado APLICA el cambio (crea prospecto / mueve etapa / registra interacción); brief_cotizacion y correo_borrador solo se marcan aprobados (ejecución externa = fases posteriores). accion=descartado lo archiva. CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          aprobacion_id: z.string(),
          accion: z.string().describe('aprobado | descartado'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/resolver-aprobacion', args)),
    )

    server.registerTool(
      'hilvan_buscar_leads_web',
      {
        title: 'Buscar/enriquecer leads web (CRM)',
        description:
          'Enriquece empresas y las deja como PROPUESTAS en la Bandeja (sitio + correo GENÉRICO publicado + gancho real, vía Firecrawl+LLM). DOS modos: (a) DIRIGIDO con `objetivos` (dominios/nombres ya aprobados, idealmente de hilvan_descubrir_marcas); (b) BÚSQUEDA con solo `sector` (más superficial). Flujo recomendado: descubrir_marcas → podar → buscar_leads_web con objetivos. NO obtiene el correo personal del decisor: entrega genérico (contacto@/marketing@) o formulario. El humano aprueba en la Bandeja.',
        inputSchema: {
          sector: z.string().describe('rubro/contexto, ej: "marca de vestuario Chile" (clasifica rubro + gancho)'),
          objetivos: z.array(z.string()).optional().describe('modo dirigido: dominios o nombres de marca a enriquecer'),
          max: z.number().optional().describe('modo búsqueda: 1-15, default 6'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/leads-web', args)),
    )

    server.registerTool(
      'hilvan_descubrir_marcas',
      {
        title: 'Descubrir marcas (CRM, paso 1)',
        description:
          'PASO 1 del descubrimiento: dado un sector, minea FUENTES curadas (listicles/guías/directorios) y extrae con LLM la LISTA de marcas del rubro (nombre + sitio). NO scrapea cada marca ni escribe en la Bandeja — devuelve la lista para revisar/podar. Luego enriquece las aprobadas con hilvan_buscar_leads_web pasando `objetivos`. Mejor que buscar a ciegas.',
        inputSchema: {
          sector: z.string().describe('rubro a descubrir, ej: "marcas de vestuario independiente Chile"'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crm/descubrir-marcas', args)),
    )

    // ── CH-11 Cronos — el cronograma de proyecto ──────────────────────────────
    server.registerTool(
      'hilvan_listar_cronos',
      {
        title: 'Listar cronos',
        description:
          'Lista/busca cronogramas (cronos) por nombre, proyecto o cliente. Cada fila trae etapas {desde, hasta}, rango total, próximo hito clave, variante_de/variante (v5: las variantes son cronos hermanos del original) y url. Filtra por proyecto_id o estado (borrador|vigente|cerrado).',
        inputSchema: {
          q: z.string().optional().describe('texto de búsqueda'),
          proyecto_id: z.string().optional(),
          estado: z.enum(['borrador', 'vigente', 'cerrado']).optional(),
        },
      },
      async ({ q, proyecto_id, estado }, extra) => {
        const p = new URLSearchParams()
        if (q) p.set('q', q)
        if (proyecto_id) p.set('proyecto_id', proyecto_id)
        if (estado) p.set('estado', estado)
        const qs = p.toString()
        return ok(await callAgent(extra as ToolExtra, 'GET', `/cronos${qs ? `?${qs}` : ''}`))
      },
    )

    server.registerTool(
      'hilvan_crono',
      {
        title: 'Detalle de crono',
        description:
          'Detalle de un crono: ficha, las 4 etapas como {desde, hasta}, la LECTURA (días corridos y hábiles por etapa, descontando los feriados de Chile), los AVISOS (p. ej. un hito clave que cae en feriado, con fecha sugerida), las COMPUERTAS por etapa (checks para avanzar, con cuántos faltan), todos los hitos por fecha (tipo, titulo, fecha, fecha_fin, monto, responsable, hecho) y url. Los tipos clave son devolucion, pre_equipo, rodaje, off, entrega y emision.',
        inputSchema: { id: z.string().describe('UUID del crono') },
      },
      async ({ id }, extra) => ok(await callAgent(extra as ToolExtra, 'GET', `/crono?id=${encodeURIComponent(id)}`)),
    )

    const hitoSchema = z.object({
      tipo: z.enum(['devolucion', 'pre_equipo', 'rodaje', 'off', 'entrega', 'emision', 'pago', 'reunion', 'otro']).describe('off = corte offline para revisión; emision = sale al aire / se publica'),
      titulo: z.string().optional(),
      fecha: z.string().optional().describe('YYYY-MM-DD; sin fecha queda pendiente de calendarizar'),
      fecha_fin: z.string().optional().describe('YYYY-MM-DD, para rangos (un rodaje de 3 jornadas)'),
      etapa: z.enum(['desarrollo', 'pre', 'produccion', 'post']).optional().describe('si no viene se deduce de la fecha'),
      monto: z.number().optional().describe('CLP neto entero, solo para tipo pago'),
      notas: z.string().optional().describe('detalle, se muestra bajo el título en el calendario'),
      responsable: z.string().optional().describe('texto libre'),
      destacado: z.boolean().optional().describe('entrega, off o emision: true = va destacado en la hoja como el rodaje (p. ej. la entrega FINAL)'),
      hecho: z.boolean().optional(),
      rodaje_id: z.string().optional().describe('UUID de un rodaje real, para hitos tipo rodaje'),
    })
    const etapasSchema = z
      .object({
        desarrollo: z.object({ desde: z.string().nullable().optional(), hasta: z.string().nullable().optional() }).optional(),
        pre: z.object({ desde: z.string().nullable().optional(), hasta: z.string().nullable().optional() }).optional(),
        produccion: z.object({ desde: z.string().nullable().optional(), hasta: z.string().nullable().optional() }).optional(),
        post: z.object({ desde: z.string().nullable().optional(), hasta: z.string().nullable().optional() }).optional(),
      })
      .optional()
      .describe('fechas YYYY-MM-DD; una etapa sin hasta queda abierta hasta el desde de la siguiente')

    server.registerTool(
      'hilvan_crear_crono',
      {
        title: 'Crear crono',
        description:
          'Crea un cronograma completo en una llamada: nombre, proyecto opcional, las 4 etapas con fechas y la lista de hitos (devolución, pre de equipo, rodaje, entregas, pagos con monto, reuniones). El crono cabe siempre en una pantalla: etapas + Gantt + calendario semanal. Devuelve {crono_id, url, crono}. Reversible con hilvan_deshacer (borra el crono completo). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          nombre: z.string(),
          proyecto_id: z.string().optional(),
          cliente: z.string().optional().describe('texto libre; si hay proyecto con cliente no hace falta'),
          responsable: z.string().optional(),
          notas: z.string().optional(),
          estado: z.enum(['borrador', 'vigente', 'cerrado']).optional().describe('default borrador'),
          etapas: etapasSchema,
          hitos: z.array(hitoSchema).optional(),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crear-crono', args)),
    )

    server.registerTool(
      'hilvan_crono_editar',
      {
        title: 'Editar crono (ficha y etapas)',
        description:
          'Edita la ficha (nombre, proyecto, cliente, responsable, notas, estado) y/o las fechas de las etapas de un crono. Solo cambia lo que viene. Para los hitos usa hilvan_crono_hitos. Reversible con hilvan_deshacer (restaura los valores previos). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          crono_id: z.string(),
          nombre: z.string().optional(),
          proyecto_id: z.string().nullable().optional().describe('null desvincula'),
          cliente: z.string().nullable().optional(),
          responsable: z.string().nullable().optional(),
          notas: z.string().nullable().optional(),
          estado: z.enum(['borrador', 'vigente', 'cerrado']).optional(),
          etapas: etapasSchema,
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crono-editar', args)),
    )

    server.registerTool(
      'hilvan_crono_hitos',
      {
        title: 'Hitos del crono',
        description:
          'Escribe los hitos del calendario de un crono. accion="reemplazar" pisa el conjunto completo (lo natural para cargar un crono de una vez); "agregar" suma; "editar"/"eliminar" usan hito_id (de hilvan_crono) y, para editar, `campos` con lo que cambia. Reversible con hilvan_deshacer (restaura el conjunto anterior COMPLETO). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          crono_id: z.string(),
          accion: z.enum(['reemplazar', 'agregar', 'editar', 'eliminar']),
          hitos: z.array(hitoSchema).optional().describe('para reemplazar y agregar'),
          hito_id: z.string().optional().describe('para editar y eliminar'),
          campos: hitoSchema.partial().optional().describe('para editar'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crono-hitos', args)),
    )

    server.registerTool(
      'hilvan_crono_compuertas',
      {
        title: 'Compuertas del crono',
        description:
          'Los checks que deben estar ok para pasar a la siguiente etapa (destino: pre | produccion | post | cierre). Un check con hito_id es AUTOMÁTICO: se marca solo cuando ese hito está hecho (pago cobrado, entrega hecha, rodaje confirmado). accion="reemplazar" pisa todos; "agregar" suma; "marcar" (check_id, hecho): en un check manual guarda su estado; en uno enlazado a un hito marca ESE HITO como hecho; "eliminar" (check_id). Reversible con hilvan_deshacer (restaura el conjunto anterior COMPLETO). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          crono_id: z.string(),
          accion: z.enum(['reemplazar', 'agregar', 'marcar', 'eliminar']),
          checks: z
            .array(
              z.object({
                destino: z.enum(['pre', 'produccion', 'post', 'cierre']),
                texto: z.string(),
                hito_id: z.string().optional().describe('id de un hito del crono: vuelve el check automático'),
                responsable: z.string().optional(),
                hecho: z.boolean().optional(),
              }),
            )
            .optional()
            .describe('para reemplazar y agregar'),
          check_id: z.string().optional().describe('para marcar y eliminar'),
          hecho: z.boolean().optional().describe('para marcar; default true'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crono-compuertas', args)),
    )

    server.registerTool(
      'hilvan_crono_variante',
      {
        title: 'Crear variante de un crono',
        description:
          'Duplica un crono como VARIANTE del mismo grupo (p. ej. "rodaje 23" vs "rodaje 24"): copia ficha, etapas, hitos y compuertas; la copia nace en borrador. Después ajusta lo que difiere con hilvan_crono_editar / hilvan_crono_hitos. Solo la variante VIGENTE del grupo se pinta en el Calendario general: para elegirla, hilvan_crono_editar(crono_id, estado="vigente") deja a las hermanas en borrador. Devuelve {crono_id, url}. Reversible con hilvan_deshacer (borra la variante). CONFIRMA con el usuario antes de llamar.',
        inputSchema: {
          crono_id: z.string().describe('el crono a duplicar (original o una variante)'),
          nombre: z.string().describe('nombre corto de la variante, p. ej. "rodaje 24"'),
        },
      },
      async (args, extra) => ok(await callAgent(extra as ToolExtra, 'POST', '/crono-variante', args)),
    )
  },
  { instructions: INSTRUCCIONES },
  {
    basePath: '/api', // debe coincidir con la ubicación de [transport]
    maxDuration: 60,
  },
)

// Verificación del token estático del agente (mismo HILVAN_AGENT_TOKEN que
// usa /api/agent/*). Se acepta por header `Authorization: Bearer <token>` O por
// query string `?key=<token>` (o `?token=`). El query permite usarlo como
// "URL con llave" en conectores que no tienen campo para un header (ej. el
// conector personalizado de Claude/Cowork, que solo pide URL y OAuth opcional).
function tokenOk(req: Request): boolean {
  const expected = process.env.HILVAN_AGENT_TOKEN
  if (!expected) return false
  const header = req.headers.get('authorization') ?? ''
  const fromHeader = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  const url = new URL(req.url)
  const fromQuery = (url.searchParams.get('key') ?? url.searchParams.get('token') ?? '').trim()
  const provided = fromHeader || fromQuery
  return provided.length > 0 && provided === expected
}

async function handler(req: Request): Promise<Response> {
  if (!tokenOk(req)) {
    return new Response(JSON.stringify({ error: 'No autorizado' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    })
  }
  return baseHandler(req)
}

export { handler as GET, handler as POST }
