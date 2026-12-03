// lib/agent-inversiones.ts — inversiones de capital (CH-6) desde el agente. PURA.
//
// Mismo esquema y reglas que la UI (/financiero/inversiones, FormularioInversion):
//   categoria             equipo_audiovisual | vehiculo | software | consultoria | otro
//   tratamiento_contable  activo_fijo | gasto_directo
//   tipo_documento        factura | sin_documento
//   factura_casa_hiedra   el "genera crédito fiscal IVA" de la UI (solo con factura)
//   monto                 BRUTO en CLP entero: con factura, IVA incluido (el estado
//                         de resultados saca el neto dividiendo por 1,19)
//   proveedor / rut_proveedor / folio   el emisor del documento
// Las inversiones NO son gasto del estado de resultados: van en su propia
// columna. Estas tools solo registran, nunca aconsejan.

import type { CategoriaInversion, TratamientoContable } from '@/types'
import { limpiarRut, rutValido, rutConPuntos } from '@/lib/pagos-masivos'

export const CATEGORIAS: CategoriaInversion[] = ['equipo_audiovisual', 'vehiculo', 'software', 'consultoria', 'otro']
export const TRATAMIENTOS: TratamientoContable[] = ['activo_fijo', 'gasto_directo']
export const TIPOS_DOC = ['factura', 'sin_documento'] as const

const sinTildes = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

/** "equipos", "Vehículos", "consultorías"… → el valor de la UI. */
export function resolverCategoria(v: unknown): CategoriaInversion | null {
  if (typeof v !== 'string') return null
  const s = sinTildes(v).replace(/\s+/g, '_')
  if ((CATEGORIAS as string[]).includes(s)) return s as CategoriaInversion
  if (/^equipo/.test(s)) return 'equipo_audiovisual'
  if (/^vehiculo/.test(s)) return 'vehiculo'
  if (/^software/.test(s)) return 'software'
  if (/^consultoria/.test(s)) return 'consultoria'
  return null
}

function fechaValida(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T12:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** Monto a guardar (bruto). Con factura, un neto se lleva a bruto con IVA 19%. */
export function montoBruto(monto: number, montoEs: 'bruto' | 'neto', tipoDocumento: 'factura' | 'sin_documento'): number {
  return montoEs === 'neto' && tipoDocumento === 'factura' ? Math.round(monto * 1.19) : Math.round(monto)
}

/** Neto e IVA crédito, igual que el estado de resultados. */
export function desglose(inv: { monto: number; tipo_documento: string | null; factura_casa_hiedra: boolean }) {
  const conIva = inv.factura_casa_hiedra && inv.tipo_documento === 'factura'
  const neto = conIva ? Math.round(inv.monto / 1.19) : inv.monto
  return { neto, iva_credito: conIva ? inv.monto - neto : 0 }
}

export interface FilaInversion {
  categoria: CategoriaInversion
  descripcion: string
  proveedor: string | null
  rut_proveedor: string | null
  folio: string | null
  fecha_compra: string
  monto: number
  tipo_documento: 'factura' | 'sin_documento'
  factura_casa_hiedra: boolean
  comprobante_url: string | null
  tratamiento_contable: TratamientoContable
  notas: string | null
}

type Res<T> = { ok: true; valor: T } | { ok: false; error: string }

const CLAVES_CREAR = ['descripcion', 'tipo', 'categoria', 'fecha_compra', 'monto', 'monto_es', 'rut_emisor',
  'razon_social_emisor', 'folio', 'tipo_documento', 'credito_fiscal', 'tratamiento_contable', 'comprobante_url', 'notas']
const CLAVES_EDITAR = ['inversion_id', ...CLAVES_CREAR]

function txt(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

function claves(body: Record<string, unknown>, validas: string[]): string | null {
  const malas = Object.keys(body).filter(k => !validas.includes(k))
  return malas.length ? `Clave(s) desconocida(s): ${malas.join(', ')}. Válidas: ${validas.join(', ')}` : null
}

/**
 * Valida una inversión nueva. Con factura exige RUT válido, razón social y
 * folio (son los que permiten cruzar con el SII y no cargarla dos veces).
 */
export function validarInversionNueva(body: unknown, opts: { documentoIncompletoHeredado?: boolean } = {}): Res<FilaInversion> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Body inválido' }
  const b = body as Record<string, unknown>
  const mal = claves(b, CLAVES_CREAR)
  if (mal) return { ok: false, error: mal }

  const descripcion = txt(b.descripcion)
  if (!descripcion) return { ok: false, error: 'Falta descripcion' }
  const categoria = resolverCategoria(b.categoria ?? b.tipo)
  if (!categoria) return { ok: false, error: `tipo inválido. Válidos: ${CATEGORIAS.join(', ')} (o equipos, vehículos, software, consultorías)` }
  if (!fechaValida(b.fecha_compra)) return { ok: false, error: 'fecha_compra inválida (YYYY-MM-DD)' }

  const tipo_documento = (b.tipo_documento ?? 'factura') as string
  if (!(TIPOS_DOC as readonly string[]).includes(tipo_documento)) return { ok: false, error: `tipo_documento: ${TIPOS_DOC.join(' | ')}` }

  const monto = typeof b.monto === 'number' ? b.monto : parseFloat(String(b.monto))
  if (!Number.isFinite(monto) || monto <= 0) return { ok: false, error: 'monto debe ser un número > 0' }
  if (b.monto_es !== 'bruto' && b.monto_es !== 'neto') return { ok: false, error: "monto_es debe ser 'bruto' (IVA incluido) o 'neto'" }

  const tratamiento = (b.tratamiento_contable ?? 'activo_fijo') as string
  if (!(TRATAMIENTOS as string[]).includes(tratamiento)) return { ok: false, error: `tratamiento_contable: ${TRATAMIENTOS.join(' | ')}` }

  let rut: string | null = null
  if (b.rut_emisor !== undefined && b.rut_emisor !== null && b.rut_emisor !== '') {
    if (!rutValido(String(b.rut_emisor))) return { ok: false, error: `rut_emisor inválido: ${String(b.rut_emisor)}` }
    rut = rutConPuntos(limpiarRut(String(b.rut_emisor)))
  }
  const proveedor = txt(b.razon_social_emisor)
  const folio = b.folio === undefined || b.folio === null || b.folio === '' ? null : String(b.folio).trim()
  if (folio !== null && !/^\d{1,18}$/.test(folio)) return { ok: false, error: 'folio debe ser numérico' }

  if (tipo_documento === 'factura') {
    // Filas viejas de la UI (sin RUT/folio) se pueden corregir en lo demás sin
    // completar el documento; uno nuevo o uno que se toca sí debe ir completo.
    if ((!rut || !proveedor || !folio) && !opts.documentoIncompletoHeredado) return { ok: false, error: 'Con factura van rut_emisor, razon_social_emisor y folio' }
    if (typeof b.credito_fiscal !== 'boolean') return { ok: false, error: 'credito_fiscal (true/false) es obligatorio con factura: ¿la factura es a nombre de Casa Hiedra y genera crédito fiscal IVA?' }
  }
  if (b.credito_fiscal !== undefined && typeof b.credito_fiscal !== 'boolean') return { ok: false, error: 'credito_fiscal debe ser boolean' }

  return {
    ok: true,
    valor: {
      categoria,
      descripcion,
      proveedor,
      rut_proveedor: rut,
      folio,
      fecha_compra: b.fecha_compra as string,
      monto: montoBruto(monto, b.monto_es, tipo_documento as 'factura' | 'sin_documento'),
      tipo_documento: tipo_documento as 'factura' | 'sin_documento',
      // Igual que la UI: el crédito fiscal solo existe con factura.
      factura_casa_hiedra: tipo_documento === 'factura' ? b.credito_fiscal === true : false,
      comprobante_url: txt(b.comprobante_url),
      tratamiento_contable: tratamiento as TratamientoContable,
      notas: txt(b.notas),
    },
  }
}

/**
 * Cambios de una edición sobre la fila actual. Devuelve solo las columnas que
 * cambian. Un monto con monto_es='neto' se lleva a bruto según el tipo de
 * documento resultante.
 */
export function validarEdicionInversion(body: unknown, actual: FilaInversion): Res<Partial<FilaInversion>> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Body inválido' }
  const b = body as Record<string, unknown>
  const mal = claves(b, CLAVES_EDITAR)
  if (mal) return { ok: false, error: mal }

  // Se valida la fila COMPLETA resultante con las mismas reglas que al crear.
  const montoDado = b.monto !== undefined
  if (montoDado && b.monto_es === undefined) return { ok: false, error: "Con monto va monto_es ('bruto' o 'neto')" }
  const merged: Record<string, unknown> = {
    descripcion: b.descripcion ?? actual.descripcion,
    categoria: b.categoria ?? b.tipo ?? actual.categoria,
    fecha_compra: b.fecha_compra ?? actual.fecha_compra,
    monto: montoDado ? b.monto : actual.monto,
    monto_es: montoDado ? b.monto_es : 'bruto',
    rut_emisor: b.rut_emisor !== undefined ? b.rut_emisor : actual.rut_proveedor,
    razon_social_emisor: b.razon_social_emisor !== undefined ? b.razon_social_emisor : actual.proveedor,
    folio: b.folio !== undefined ? b.folio : actual.folio,
    tipo_documento: b.tipo_documento ?? actual.tipo_documento ?? 'sin_documento',
    credito_fiscal: b.credito_fiscal !== undefined ? b.credito_fiscal : (actual.factura_casa_hiedra ?? false),
    tratamiento_contable: b.tratamiento_contable ?? actual.tratamiento_contable,
    comprobante_url: b.comprobante_url !== undefined ? b.comprobante_url : actual.comprobante_url,
    notas: b.notas !== undefined ? b.notas : actual.notas,
  }
  const tocaDocumento = ['rut_emisor', 'razon_social_emisor', 'folio', 'tipo_documento'].some(k => b[k] !== undefined)
  const heredado = !tocaDocumento && (!actual.rut_proveedor || !actual.proveedor || !actual.folio)
  const v = validarInversionNueva(merged, { documentoIncompletoHeredado: heredado })
  if (!v.ok) return v

  const cambios: Partial<FilaInversion> = {}
  for (const k of Object.keys(v.valor) as (keyof FilaInversion)[]) {
    if (v.valor[k] !== (actual[k] ?? null)) (cambios as Record<string, unknown>)[k] = v.valor[k]
  }
  return { ok: true, valor: cambios }
}

/** "2026-06" o "2026" → rango de fechas. */
export function rangoPeriodo(p: unknown): { desde: string; hasta: string } | null {
  if (typeof p !== 'string') return null
  const s = p.trim().replace(/^(\d{4})(\d{2})$/, '$1-$2')
  let m = /^(\d{4})$/.exec(s)
  if (m) return { desde: `${m[1]}-01-01`, hasta: `${m[1]}-12-31` }
  m = /^(\d{4})-(\d{2})$/.exec(s)
  if (!m) return null
  const y = Number(m[1]), mo = Number(m[2])
  if (mo < 1 || mo > 12) return null
  const ultimo = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  return { desde: `${m[1]}-${m[2]}-01`, hasta: `${m[1]}-${m[2]}-${String(ultimo).padStart(2, '0')}` }
}
