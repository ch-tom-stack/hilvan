import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { adjuntadorDecisiones } from '@/lib/decisiones-io'
import { claveFactura } from '@/lib/decisiones'
import { leerCedidas } from '@/lib/caja-io'
import { emisoraDe } from '@/lib/cotizacion-emisora'
import { COT_COBRAR_SELECT, calcularTotalCot, clienteCot } from '@/app/actions/financiero-helpers'

export const runtime = 'nodejs'

// GET /api/agent/por-cobrar
// Cotizaciones facturadas (fecha_factura_emitida no nula) y sin pago
// (fecha_pago_recibido nula), con aging en días.
// No incluye las cedidas a factoring: ya se cobraron por ese lado.
// Trae las `decisiones` vigentes de su número, su cliente o su factura.
export async function GET(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('cotizaciones')
    .select(COT_COBRAR_SELECT)
    .not('fecha_factura_emitida', 'is', null)
    .is('fecha_pago_recibido', null)
    .order('fecha_factura_emitida', { ascending: true })

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const cedidas = await leerCedidas(admin)
  if (cedidas.error) return NextResponse.json({ error: cedidas.error }, { status: 500 })
  const adjuntar = await adjuntadorDecisiones(admin)
  const hoy = new Date()
  const filas = (data ?? []).filter((c: any) => !cedidas.es(c)).map((c: any) => {
    const dias = Math.floor(
      (hoy.getTime() - new Date(c.fecha_factura_emitida).getTime()) / 86400000
    )
    return {
      cotizacion_id: c.id,
      numero: (c.grupo as any)?.numero_base ?? null,
      cliente: clienteCot(c),
      monto: calcularTotalCot(c),
      fecha_factura_emitida: c.fecha_factura_emitida,
      dias_aging: dias,
      ...adjuntar({
        numeros: [(c.grupo as any)?.numero_base], proyectos: [c.proyecto_id], clientes: [c.cliente_id, c.agencia_id],
        facturas: [claveFactura(emisoraDe(c).rut, c.numero_factura)],
      }),
    }
  })

  return NextResponse.json(filas)
}
