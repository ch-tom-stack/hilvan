import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { adjuntadorDecisiones } from '@/lib/decisiones-io'

export const runtime = 'nodejs'

// GET /api/agent/colaboradores?q=
// Busca colaboradores por nombre o RUT. Cada uno trae sus `decisiones` vigentes.
export async function GET(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  const q = new URL(req.url).searchParams.get('q')?.trim() ?? ''
  const admin = createAdminClient()

  let query = admin
    .from('colaboradores')
    .select('id, nombre, rut')
    .order('nombre', { ascending: true })
    .limit(50)

  if (q) query = query.or(`nombre.ilike.%${q}%,rut.ilike.%${q}%`)

  const { data, error } = await query
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const adjuntar = await adjuntadorDecisiones(admin)
  const filas = (data ?? []).map((c: any) => ({
    id: c.id,
    nombre: c.nombre,
    rut: c.rut ?? null,
    ...adjuntar({ colaboradores: [c.id], ruts: [c.rut] }),
  }))

  return NextResponse.json(filas)
}
