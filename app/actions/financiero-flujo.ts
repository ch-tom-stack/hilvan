'use server'

// Cierre mensual de caja: lo que se apuntó que había al cerrar el mes, contra lo
// registrado a mano. La proyección (saldo, entradas y salidas por venir) está en
// app/actions/caja.ts y lib/caja.ts.

import { createClient } from '@/lib/supabase/server'
import { requireRol } from '@/lib/auth'
import { mesAnterior } from '@/lib/periodos'
import { hoyEnChile, manualesRealizados } from '@/lib/caja-io'

export interface CierreMesAnterior {
  periodo: string
  cerrado: boolean
  saldo_apertura: number
  /** Apertura + movimientos manuales realizados en ese mes */
  saldo_calculado: number
  saldo_cierre_real: number | null
  notas_cierre: string | null
}

export interface DatosCierre {
  periodo_actual: string // YYYY-MM
  saldo_apertura: number
  cierre_anterior: CierreMesAnterior
}

export async function getCierreCaja(): Promise<DatosCierre> {
  await requireRol(['admin', 'contabilidad'])
  const supabase = await createClient()
  const actual = hoyEnChile().slice(0, 7)
  const anterior = mesAnterior(actual)
  const [periodos, manuales] = await Promise.all([
    supabase.from('caja_periodos').select('*').in('periodo', [actual, anterior]),
    manualesRealizados(supabase, `${anterior}-01`, `${actual}-01`),
  ])
  if (periodos.error) throw new Error(periodos.error.message)
  if (manuales.error) throw new Error(manuales.error)
  const de = (p: string) => ((periodos.data ?? []) as any[]).find(x => x.periodo === p)
  const ant = de(anterior)
  const apertura: number = ant?.saldo_apertura ?? 0
  return {
    periodo_actual: actual,
    saldo_apertura: de(actual)?.saldo_apertura ?? 0,
    cierre_anterior: {
      periodo: anterior,
      cerrado: ant?.cerrado ?? false,
      saldo_apertura: apertura,
      saldo_calculado: manuales.filas.reduce((t, m) => t + (m.tipo === 'entrada' ? m.monto : -m.monto), apertura),
      saldo_cierre_real: ant?.saldo_cierre_real ?? null,
      notas_cierre: ant?.notas_cierre ?? null,
    },
  }
}

// ── Mutaciones ────────────────────────────────────────────────────────────────

export async function upsertAperturaCaja(periodo: string, saldo_apertura: number): Promise<void> {
  await requireRol(['admin'])
  const supabase = await createClient()
  const { error } = await supabase.from('caja_periodos').upsert(
    { periodo, saldo_apertura, updated_at: new Date().toISOString() },
    { onConflict: 'periodo' }
  )
  if (error) throw error
}

export async function cerrarPeriodoCaja(
  periodo: string, saldo_cierre_real: number, notas_cierre: string
): Promise<void> {
  await requireRol(['admin'])
  const supabase = await createClient()
  const { error } = await supabase.from('caja_periodos').upsert(
    { periodo, cerrado: true, saldo_cierre_real, notas_cierre, updated_at: new Date().toISOString() },
    { onConflict: 'periodo' }
  )
  if (error) throw error
}
