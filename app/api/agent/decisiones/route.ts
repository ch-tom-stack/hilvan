import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { registrarAccion } from '@/lib/agent-audit'
import {
  ENTIDADES, ESTADOS_DECISION, claveFactura, decisionCompleta, fechaValida, filtrarDecisiones, rutCruce,
  type EntidadTipo, type EstadoDecision, type FiltroDecisiones,
} from '@/lib/decisiones'
import { escribirDecision, leerDecisiones, leerPersonas, reemplazarDecision, resolverEntidad } from '@/lib/decisiones-io'

export const runtime = 'nodejs'

const error = (mensaje: string, status: number) => NextResponse.json({ error: mensaje }, { status })
const LIMITE = 100

// GET /api/agent/decisiones
//   numero, entidad_tipo + entidad_id, colaborador (id | RUT | nombre), q,
//   estado (vigente por defecto | reemplazada | anulada | todas), desde, hasta, limite
export async function GET(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  const p = new URL(req.url).searchParams
  const v = (k: string) => p.get(k)?.trim() || undefined
  const admin = createAdminClient()

  const estado = (v('estado') ?? 'vigente') as EstadoDecision | 'todas'
  if (estado !== 'todas' && !ESTADOS_DECISION.includes(estado)) return error('estado debe ser vigente, reemplazada, anulada o todas', 400)
  const desde = v('desde'), hasta = v('hasta')
  if ((desde && !fechaValida(desde)) || (hasta && !fechaValida(hasta))) return error('desde y hasta deben ser YYYY-MM-DD', 400)
  const limite = v('limite') ? Number(v('limite')) : LIMITE
  if (!Number.isInteger(limite) || limite < 1 || limite > 500) return error('limite debe ser un entero entre 1 y 500', 400)

  const filtro: FiltroDecisiones = { numero: v('numero')?.toUpperCase(), q: v('q'), estado, desde, hasta }

  const tipo = v('entidad_tipo') as EntidadTipo | undefined
  let id = v('entidad_id')
  if (id && !tipo) return error('entidad_id necesita entidad_tipo', 400)
  if (tipo) {
    if (!ENTIDADES.includes(tipo)) return error(`entidad_tipo debe ser uno de: ${ENTIDADES.join(', ')}`, 400)
    if (id) {
      if (tipo === 'colaborador' || tipo === 'cliente') {
        const r = await resolverEntidad(admin, { tipo, id })
        if (!r.ok) return error(r.error, r.status)
        id = r.valor!.id
      } else if (tipo === 'proveedor') id = rutCruce(id) ?? id
      else if (tipo === 'factura') id = claveFactura(id.split('|')[0], id.split('|')[1]) ?? id
    }
    filtro.entidad = { tipo, id }
  }
  const colaborador = v('colaborador')
  if (colaborador) {
    const r = await resolverEntidad(admin, { tipo: 'colaborador', id: colaborador })
    if (!r.ok) return error(r.error, r.status)
    filtro.colaborador = { id: r.valor!.id, rut: r.valor!.rut }
  }

  const [leidas, personas] = await Promise.all([leerDecisiones(admin, estado), leerPersonas(admin)])
  if (!leidas.ok) return error(leidas.error, leidas.status)
  if (!personas.ok) return error(personas.error, personas.status)
  const nombres = Object.fromEntries(personas.valor.map(x => [x.clave, x.nombre]))
  const lista = filtrarDecisiones(leidas.valor, filtro)
  return NextResponse.json({
    total: lista.length,
    ...(lista.length > limite ? { mostradas: limite } : {}),
    decisiones: lista.slice(0, limite).map(d => decisionCompleta(d, nombres)),
  })
}

// POST /api/agent/decisiones
// { accion: 'escribir', operador, decidida_por, tema, decision, fuente, fuente_ref?, fecha?, numero?, entidad?, monto? }
// { accion: 'reemplazar', decision_id, operador, decidida_por, decision, fuente, … } — numero, entidad y tema se heredan
// Reversible con hilvan_deshacer (queda anulada; no se borra).
export async function POST(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  let b: Record<string, unknown>
  try { b = await req.json() } catch { return error('JSON inválido', 400) }
  if (!b || typeof b !== 'object') return error('JSON inválido', 400)

  const operador = typeof b.operador === 'string' ? b.operador.trim().slice(0, 80) : ''
  if (!operador) return error('Falta operador: tu identificador (claude-duet, cowork, claude-code…)', 400)
  const quien = { tipo: 'operador' as const, nombre: operador }
  const admin = createAdminClient()

  if (b.accion === 'escribir') {
    const r = await escribirDecision(admin, b, quien)
    if (!r.ok) return error(r.error, r.status)
    const d = r.valor
    const accion_id = await registrarAccion({
      herramienta: 'decision-escribir', resultado_tabla: 'decisiones', resultado_id: d.id, ok: true,
      payload: { operador, numero: d.numero, tema: d.tema, entidad: d.entidad_tipo ? `${d.entidad_tipo}:${d.entidad_nombre ?? d.entidad_id}` : null },
    })
    return NextResponse.json({ ok: true, accion_id, decision: decisionCompleta(d) })
  }
  if (b.accion === 'reemplazar') {
    const r = await reemplazarDecision(admin, typeof b.decision_id === 'string' ? b.decision_id.trim() : '', b, quien)
    if (!r.ok) return error(r.error, r.status)
    const { anterior, nueva } = r.valor
    const accion_id = await registrarAccion({
      herramienta: 'decision-reemplazar', resultado_tabla: 'decisiones', resultado_id: nueva.id, ok: true,
      payload: { operador, anterior_id: anterior.id, numero: nueva.numero, tema: nueva.tema },
    })
    return NextResponse.json({
      ok: true, accion_id, decision: decisionCompleta(nueva),
      reemplaza_a: { id: anterior.id, fecha: anterior.fecha, tema: anterior.tema, decision: anterior.decision },
    })
  }
  return error('accion debe ser escribir o reemplazar', 400)
}
