'use server'

// Bitácora de decisiones en pantalla (sección "Decisiones" de la cotización, el
// proyecto y el colaborador). Solo para quienes están en decisiones_personas
// (Tomás y Natalia): el rol no alcanza, porque Natalia lo comparte con el equipo.
// Los errores se devuelven, no se lanzan: en producción Next oculta el mensaje de
// lo que lanza una server action.

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { registrar, type Op } from '@/lib/historial'
import { filtrarDecisiones, tocaRelacion, type Decision, type Relacion } from '@/lib/decisiones'
import { escribirDecision, leerDecisiones, leerPersonas, reemplazarDecision, type PersonaDecision } from '@/lib/decisiones-io'

/** Dónde está puesta la sección: define qué se muestra y a qué queda asociado lo nuevo. */
export interface Ambito { tipo: 'cotizacion' | 'proyecto' | 'colaborador'; id: string }

export interface DatosDecision {
  decidida_por: string
  tema: string
  decision: string
  fecha: string
  fuente: string
  fuente_ref: string
  monto: string
  /** Solo en una cotización: además, a qué persona se refiere. */
  colaborador_id?: string
  /** Solo en un colaborador: además, de qué cotización es. */
  numero?: string
}

export interface SeccionDecisiones {
  yo: string
  puede_borrar: boolean
  personas: { clave: string; nombre: string }[]
  colaboradores: { id: string; nombre: string }[]
  vigentes: Decision[]
  historial: Decision[]
}

type Salida = { ok: true } | { ok: false; error: string }
const RUTA: Record<Ambito['tipo'], string> = { cotizacion: '/cotizaciones', proyecto: '/proyectos', colaborador: '/colaboradores' }

async function persona(): Promise<{ yo: PersonaDecision; todas: PersonaDecision[] } | null> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const r = await leerPersonas(createAdminClient())
  if (!r.ok) throw new Error(r.error)
  const yo = r.valor.find(p => p.usuario_id === user.id)
  return yo ? { yo, todas: r.valor } : null
}

async function relacionDe(a: Ambito): Promise<Relacion | null> {
  const admin = createAdminClient()
  if (a.tipo === 'cotizacion') {
    const { data } = await admin.from('cotizaciones').select('proyecto_id, cliente_id, agencia_id, grupo:cotizacion_grupos(numero_base)').eq('id', a.id).maybeSingle()
    const c = data as any
    return c ? { numeros: [c.grupo?.numero_base], proyectos: [c.proyecto_id], clientes: [c.cliente_id, c.agencia_id] } : null
  }
  if (a.tipo === 'proyecto') {
    const { data } = await admin.from('cotizaciones').select('grupo:cotizacion_grupos(numero_base)').eq('proyecto_id', a.id)
    return { proyectos: [a.id], numeros: (data ?? []).map((c: any) => c.grupo?.numero_base) }
  }
  const { data } = await admin.from('colaboradores').select('rut').eq('id', a.id).maybeSingle()
  return data ? { colaboradores: [a.id], ruts: [data.rut] } : null
}

/** Null si la persona no participa de la bitácora: la sección no se muestra. */
export async function listarDecisiones(a: Ambito): Promise<{ ok: true; datos: SeccionDecisiones | null } | { ok: false; error: string }> {
  try {
    const p = await persona()
    if (!p) return { ok: true, datos: null }
    const admin = createAdminClient()
    const [relacion, todas, colaboradores] = await Promise.all([
      relacionDe(a),
      leerDecisiones(admin, 'todas'),
      a.tipo === 'cotizacion' ? admin.from('colaboradores').select('id, nombre').order('nombre') : Promise.resolve({ data: [] }),
    ])
    if (!todas.ok) return { ok: false, error: todas.error }
    const propias = relacion ? filtrarDecisiones(todas.valor.filter(d => tocaRelacion(d, relacion)), { estado: 'todas' }) : []
    return {
      ok: true,
      datos: {
        yo: p.yo.clave, puede_borrar: p.yo.puede_borrar,
        personas: p.todas.map(x => ({ clave: x.clave, nombre: x.nombre })),
        colaboradores: (colaboradores.data ?? []) as { id: string; nombre: string }[],
        vigentes: propias.filter(d => d.estado === 'vigente'),
        historial: propias.filter(d => d.estado !== 'vigente'),
      },
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'No se pudieron leer las decisiones' }
  }
}

const contenido = (d: DatosDecision) => ({
  decidida_por: d.decidida_por, tema: d.tema, decision: d.decision, fecha: d.fecha,
  fuente: d.fuente, fuente_ref: d.fuente_ref, monto: d.monto,
})

/**
 * Historial (Ctrl+Z). No se registra un "insert": deshacerlo borraría la fila, y
 * las decisiones se anulan. Para lo nuevo, el "antes" es `anulada`.
 */
async function historial(a: Ambito, usuarioId: string, descripcion: string, nueva: Decision, anterior?: Decision) {
  const ops: Op[] = [{
    tipo: 'update', tabla: 'decisiones',
    cambios: [
      { id: nueva.id, antes: { estado: 'anulada' }, despues: { estado: 'vigente' } },
      ...(anterior ? [{
        id: anterior.id,
        antes: { estado: 'vigente', reemplazada_por: null },
        despues: { estado: 'reemplazada', reemplazada_por: nueva.id },
      }] : []),
    ],
  }]
  await registrar(createAdminClient(), usuarioId, { ruta: `${RUTA[a.tipo]}/${a.id}`, modulo: 'decisiones', descripcion, ops })
}

export async function agregarDecision(a: Ambito, d: DatosDecision): Promise<Salida> {
  try {
    const p = await persona()
    if (!p) return { ok: false, error: 'Sin permisos' }
    let numero: string | undefined
    let entidad: { tipo: string; id: string } | undefined
    if (a.tipo === 'cotizacion') {
      numero = (await relacionDe(a))?.numeros?.[0] ?? undefined
      if (!numero) return { ok: false, error: 'La cotización no tiene número' }
      if (d.colaborador_id) entidad = { tipo: 'colaborador', id: d.colaborador_id }
    } else {
      entidad = { tipo: a.tipo, id: a.id }
      if (a.tipo === 'colaborador') numero = d.numero
    }
    const r = await escribirDecision(createAdminClient(), { ...contenido(d), numero, entidad }, { tipo: 'persona', nombre: p.yo.nombre })
    if (!r.ok) return r
    await historial(a, p.yo.usuario_id, `Agregar decisión «${r.valor.tema}»`, r.valor)
    revalidatePath(`${RUTA[a.tipo]}/${a.id}`)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'No se pudo guardar la decisión' }
  }
}

/** Crea la nueva con el mismo proyecto y entidad, y deja la anterior como reemplazada. */
export async function cambiarDecision(a: Ambito, id: string, d: DatosDecision): Promise<Salida> {
  try {
    const p = await persona()
    if (!p) return { ok: false, error: 'Sin permisos' }
    const r = await reemplazarDecision(createAdminClient(), id, contenido(d), { tipo: 'persona', nombre: p.yo.nombre })
    if (!r.ok) return r
    await historial(a, p.yo.usuario_id, `Reemplazar decisión «${r.valor.nueva.tema}»`, r.valor.nueva, r.valor.anterior)
    revalidatePath(`${RUTA[a.tipo]}/${a.id}`)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'No se pudo reemplazar la decisión' }
  }
}

/** Definitivo. Va con la sesión: la base comprueba que sea quien puede borrar. */
export async function borrarDecision(a: Ambito, id: string): Promise<Salida> {
  try {
    const p = await persona()
    if (!p?.yo.puede_borrar) return { ok: false, error: 'Solo Tomás puede borrar decisiones' }
    const supabase = await createClient()
    const { error } = await supabase.rpc('decision_borrar', { p_id: id })
    if (error) return { ok: false, error: error.message }
    revalidatePath(`${RUTA[a.tipo]}/${a.id}`)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'No se pudo borrar la decisión' }
  }
}
