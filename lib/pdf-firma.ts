// lib/pdf-firma.ts — link firmado y con vencimiento para el PDF de una
// cotización (dic-2026).
//
// Para qué: hilvan_cotizacion_pdf tiene que devolver una URL que abra el PDF
// SIN sesión, también de borradores (que no tienen `token` de cliente). Dar el
// token de cliente no sirve —los borradores no tienen— y crear uno sería
// escribir en una tool de solo lectura y además habilitar el link donde el
// cliente puede aprobar. En vez de eso, una firma HMAC de (id, vencimiento):
// no se adivina, no toca la base, y vence sola.
//
// Clave: HILVAN_AGENT_TOKEN (el secreto que ya protege /api/agent/*). Si se
// rota, los links firmados dejan de valer — es lo esperado.

import { createHmac, timingSafeEqual } from 'crypto'

export const DIAS_LINK_PDF = 30

function clave(): string | null {
  const k = process.env.HILVAN_AGENT_TOKEN
  return k && k.length > 0 ? k : null
}

function firmar(id: string, exp: number, k: string): string {
  return createHmac('sha256', k).update(`pdf-cotizacion:${id}:${exp}`).digest('base64url')
}

/** Query string "exp=…&firma=…" para el PDF de esa cotización, o null si no hay clave. */
export function queryFirmadaPdf(id: string, ahoraMs = Date.now(), dias = DIAS_LINK_PDF): { exp: number; firma: string } | null {
  const k = clave()
  if (!k) return null
  const exp = Math.floor(ahoraMs / 1000) + dias * 86_400
  return { exp, firma: firmar(id, exp, k) }
}

/** ¿La firma es de este id y no venció? */
export function firmaPdfValida(id: string, exp: string | null, firma: string | null, ahoraMs = Date.now()): boolean {
  const k = clave()
  if (!k || !exp || !firma) return false
  const n = Number(exp)
  if (!Number.isInteger(n) || n * 1000 < ahoraMs) return false
  const esperada = Buffer.from(firmar(id, n, k))
  const recibida = Buffer.from(firma)
  return esperada.length === recibida.length && timingSafeEqual(esperada, recibida)
}
