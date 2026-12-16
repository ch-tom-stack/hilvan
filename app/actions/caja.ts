'use server'

// Flujo de caja (/financiero/flujo). Nada de esto mueve plata ni cambia una
// factura o un gasto: guarda lo que la proyección supone. Reglas en lib/caja.ts y
// lib/caja-escribir.ts; las mismas que usa el operador.

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireRol } from '@/lib/auth'
import { registrar } from '@/lib/historial'
import { ErrorCaja, armarCaja, hoyEnChile, type VistaCaja } from '@/lib/caja-io'
import {
  ejecutar, prepararAjuste, prepararCedida, prepararManual, prepararPlazo, prepararSaldo,
  type PedidoAjuste, type PedidoCedida, type PedidoManual, type PedidoSaldo, type Plan, type Resultado,
} from '@/lib/caja-escribir'
import type { Caja } from '@/lib/caja'

const RUTA = '/financiero/flujo'

async function usuario(): Promise<string | null> {
  const { data: { user } } = await (await createClient()).auth.getUser()
  return user?.id ?? null
}

export async function getCaja(caja: Caja = 'empresa'): Promise<{ ok: true; vista: VistaCaja } | { ok: false; error: string }> {
  await requireRol(['admin', 'contabilidad'])
  const admin = createAdminClient()
  try {
    // Las decisiones son de Tomás y Natalia: contabilidad ve la caja sin ellas.
    const uid = await usuario()
    const { data } = await admin.from('decisiones_personas').select('usuario_id').eq('usuario_id', uid ?? '').maybeSingle()
    return { ok: true, vista: await armarCaja(admin, { caja: caja === 'cultural' ? 'cultural' : 'empresa', decisiones: !!data }) }
  } catch (e) {
    if (!(e instanceof ErrorCaja)) console.error('[caja]', e)
    return { ok: false, error: e instanceof Error ? e.message : 'No se pudo leer la caja' }
  }
}

export type CambioCaja =
  | { accion: 'fecha'; caja: Caja; pedido: PedidoAjuste }
  | { accion: 'manual'; pedido: PedidoManual }
  | { accion: 'saldo'; pedido: Omit<PedidoSaldo, 'origen'> }
  | { accion: 'cedida'; pedido: PedidoCedida }

export async function guardarCaja(c: CambioCaja): Promise<{ ok: true; descripcion: string } | { ok: false; error: string }> {
  await requireRol(['admin'])
  const uid = await usuario()
  const admin = createAdminClient()
  const hoy = hoyEnChile()
  try {
    const plan: Resultado<Plan> =
      c.accion === 'fecha' ? await prepararAjuste(admin, (await armarCaja(admin, { hoy, caja: c.caja === 'cultural' ? 'cultural' : 'empresa', decisiones: false })).items, c.pedido, hoy)
      : c.accion === 'manual' ? await prepararManual(admin, c.pedido, hoy, uid)
      : c.accion === 'saldo' ? await prepararSaldo(admin, { ...c.pedido, origen: 'declarado' }, hoy)
      : c.accion === 'cedida' ? await prepararCedida(admin, c.pedido)
      : { ok: false, status: 400, error: 'Acción desconocida' }
    if (!plan.ok) return { ok: false, error: plan.error }
    const r = await ejecutar(admin, plan.valor)
    if (!r.ok) return { ok: false, error: r.error }
    await registrar(admin, uid, { ruta: RUTA, modulo: 'financiero', descripcion: plan.valor.descripcion, ops: r.valor.ops })
    revalidatePath(RUTA)
    return { ok: true, descripcion: plan.valor.descripcion }
  } catch (e) {
    if (!(e instanceof ErrorCaja)) console.error('[caja]', e)
    return { ok: false, error: e instanceof Error ? e.message : 'No se pudo guardar' }
  }
}

/** A cuántos días paga un cliente: vale para todas sus fichas con el mismo RUT. */
export async function guardarPlazoCliente(clienteId: string, dias: number | null): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireRol(['admin', 'productor'])
  const admin = createAdminClient()
  const plan = await prepararPlazo(admin, clienteId, dias)
  if (!plan.ok) return plan.sin_cambios ? { ok: true } : { ok: false, error: plan.error }
  const r = await ejecutar(admin, plan.valor)
  if (!r.ok) return { ok: false, error: r.error }
  await registrar(admin, await usuario(), { ruta: `/clientes/${clienteId}`, modulo: 'clientes', descripcion: plan.valor.descripcion, ops: r.valor.ops })
  revalidatePath(`/clientes/${clienteId}`)
  revalidatePath(RUTA)
  return { ok: true }
}
