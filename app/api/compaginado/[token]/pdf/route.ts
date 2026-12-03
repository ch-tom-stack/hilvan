import { NextResponse } from 'next/server'
import { contentDisposition } from '@/lib/archivos'
import { cargarCompaginado, renderCompaginado } from '@/lib/compaginado-io'

export const runtime = 'nodejs'
export const maxDuration = 60

const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// GET /api/compaginado/<token>/pdf — PÚBLICA (proxy.ts): el token no adivinable
// es la autorización, como /cotizacion/[token]. Arma el PDF al momento —
// portada + cotizaciones con sus datos actuales— así un cambio de precio se ve
// sin regenerar nada. Solo muestra lo que ya muestra el PDF de cada cotización.
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await params
    if (!RE_UUID.test(token)) return new NextResponse('No encontrado', { status: 404 })

    const c = await cargarCompaginado({ token })
    if (!c) return new NextResponse('No encontrado', { status: 404 })

    const r = await renderCompaginado(c)
    return new NextResponse(r.pdf as BodyInit, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        // inline: se abre en el visor del navegador (con su botón de descarga).
        'Content-Disposition': contentDisposition('inline', r.nombre_archivo, 'documento.pdf'),
        'Content-Length': r.pdf.length.toString(),
        'Cache-Control': 'no-store',
      },
    })
  } catch (e: any) {
    console.error('[compaginado pdf]', e)
    return new NextResponse('No se pudo armar el documento', { status: 500 })
  }
}
