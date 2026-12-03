import { NextRequest, NextResponse } from "next/server"
import { getCotizacion, getCotizacionPorToken } from "@/app/actions/cotizaciones"
import { createClient } from "@/lib/supabase/server"
import { contentDisposition } from "@/lib/archivos"
import { firmaPdfValida } from "@/lib/pdf-firma"
import {
  cargarCotizacionAdmin,
  renderCotizacionPdf,
  nombreArchivoCotizacion,
} from "@/lib/cotizacion-pdf-io"

export const maxDuration = 30

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params

    // Autorización, una de tres:
    //  1. token del cliente (acceso público vía /cotizacion/[token]);
    //  2. firma + vencimiento (link que entrega hilvan_cotizacion_pdf al agente,
    //     sirve también para borradores; ver lib/pdf-firma.ts);
    //  3. sesión válida (descarga interna desde el dashboard).
    // Sin ninguno → 401. NO altera la tabla cotizaciones.
    const sp = request.nextUrl.searchParams
    const token = sp.get("token")

    let cotizacion = null

    if (token) {
      // getCotizacionPorToken valida y carga con admin client (el visitante
      // anónimo no pasa las políticas RLS). Verificar que el id coincide.
      const porToken = await getCotizacionPorToken(token)
      if (porToken && porToken.id === id) cotizacion = porToken
    }

    if (!cotizacion && firmaPdfValida(id, sp.get("exp"), sp.get("firma"))) {
      cotizacion = await cargarCotizacionAdmin(id)
      if (!cotizacion) return new NextResponse("Cotización no encontrada", { status: 404 })
    }

    if (!cotizacion) {
      // Sin token ni firma válidos: exigir sesión autenticada (descarga interna).
      const supabase = await createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return new NextResponse("No autorizado", { status: 401 })
      cotizacion = await getCotizacion(id)
    }

    if (!cotizacion) {
      return new NextResponse("Cotización no encontrada", { status: 404 })
    }

    const pdf = await renderCotizacionPdf(cotizacion)

    return new NextResponse(pdf as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        // Nombre legible: "CH-2026-142 v1-B - Título.pdf"
        "Content-Disposition": contentDisposition("attachment", nombreArchivoCotizacion(cotizacion), "cotizacion.pdf"),
        "Content-Length": pdf.length.toString(),
        "Cache-Control": "no-store",
      },
    })
  } catch (error: any) {
    console.error("Error generando PDF:", error)
    return new NextResponse(`Error: ${error.message}`, { status: 500 })
  }
}
