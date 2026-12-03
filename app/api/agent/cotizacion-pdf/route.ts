import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { queryFirmadaPdf, DIAS_LINK_PDF } from '@/lib/pdf-firma'
import { documentoCotizacion, textoCliente } from '@/lib/cotizacion-documento'
import {
  cargarCotizacionAdmin,
  renderCotizacionPdf,
  contarPaginas,
  nombreArchivoCotizacion,
  APP_URL,
} from '@/lib/cotizacion-pdf-io'

export const runtime = 'nodejs'
export const maxDuration = 30

// GET /api/agent/cotizacion-pdf?cotizacion_id=<uuid>
// El PDF de una cotización sin navegador: URL que abre el PDF (firmada, vence en
// DIAS_LINK_PDF días, sirve también para borradores), nombre de archivo,
// páginas, resumen y `texto_cliente` = todo lo que la plantilla imprime, del
// mismo modelo que dibuja el PDF (lib/cotizacion-documento.ts). Solo lectura.
export async function GET(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  const id = new URL(req.url).searchParams.get('cotizacion_id')?.trim() ?? ''
  if (!id) return NextResponse.json({ error: 'Falta cotizacion_id' }, { status: 400 })

  const cot = await cargarCotizacionAdmin(id)
  if (!cot) return NextResponse.json({ error: 'Cotización no encontrada' }, { status: 404 })

  const firma = queryFirmadaPdf(id)
  if (!firma) return NextResponse.json({ error: 'Agente no configurado' }, { status: 503 })

  const pdf = await renderCotizacionPdf(cot)
  const doc = documentoCotizacion(cot)
  const base = APP_URL

  return NextResponse.json({
    cotizacion_id: id,
    numero: doc.numero,
    estado: cot.estado,
    url: `${base}/api/cotizaciones/${id}/pdf?exp=${firma.exp}&firma=${firma.firma}`,
    url_vence: new Date(firma.exp * 1000).toISOString(),
    url_vence_en_dias: DIAS_LINK_PDF,
    // La vista web del cliente existe solo si la cotización se envió (tiene token).
    url_vista_cliente: cot.token ? `${base}/cotizacion/${cot.token}` : null,
    nombre_archivo: nombreArchivoCotizacion(cot),
    paginas: await contarPaginas(pdf),
    resumen: { neto: doc.totales.neto, iva: doc.totales.iva, total: doc.totales.total },
    texto_cliente: textoCliente(doc),
  })
}
