// lib/compaginado.ts — documento compuesto: portada + N cotizaciones (dic-2026). PURA.
//
// Se guarda la portada y la LISTA de cotizaciones; las cotizaciones se
// renderizan al momento de la descarga con sus datos actuales (un cambio de
// precio se refleja solo). Lo que sí puede quedar viejo es la portada, porque
// trae cifras escritas por el agente: para eso se guarda una HUELLA de lo que
// el cliente lee en cada cotización (texto_cliente) al editar la portada, y se
// avisa cuando alguna cambió después. Sin variables dentro del texto.
//
// I/O en lib/compaginado-io.ts; PDF de la portada en components/cotizaciones/PortadaPDF.tsx.

import { createHash } from 'crypto'

export const MAX_COTIZACIONES = 20
export const MAX_SECCIONES = 20
export const MAX_BLOQUES = 40
export const MAX_COLUMNAS = 8
export const MAX_FILAS = 60
export const MAX_TEXTO = 4000

export type Alineacion = 'izquierda' | 'derecha' | 'centro'
export interface ColumnaTabla { titulo: string; alinear?: Alineacion; ancho?: number }
export type BloquePortada =
  | { tipo: 'parrafo'; texto: string }
  | { tipo: 'nota'; texto: string }
  | { tipo: 'tabla'; columnas: ColumnaTabla[]; filas: string[][] }
export interface SeccionPortada { titulo?: string; bloques: BloquePortada[] }
export interface Portada { rotulo: string; cliente?: string; secciones: SeccionPortada[] }

type Res<T> = { ok: true; valor: T } | { ok: false; error: string }

const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function esObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** Rechaza claves que no conoce: un `items` en vez de `bloques` no debe pasar en silencio. */
function clavesDesconocidas(o: Record<string, unknown>, permitidas: string[], donde: string): string | null {
  const malas = Object.keys(o).filter(k => !permitidas.includes(k))
  return malas.length ? `${donde}: clave(s) desconocida(s) ${malas.map(k => `"${k}"`).join(', ')}. Válidas: ${permitidas.join(', ')}` : null
}

function texto(v: unknown, donde: string, max = MAX_TEXTO, opcional = false): Res<string | undefined> {
  if (v === undefined || v === null) {
    return opcional ? { ok: true, valor: undefined } : { ok: false, error: `${donde}: falta el texto` }
  }
  if (typeof v !== 'string') return { ok: false, error: `${donde}: debe ser texto` }
  const t = v.trim()
  if (!t) return opcional ? { ok: true, valor: undefined } : { ok: false, error: `${donde}: está vacío` }
  if (t.length > max) return { ok: false, error: `${donde}: más de ${max} caracteres` }
  return { ok: true, valor: t }
}

export function validarPortada(raw: unknown): Res<Portada> {
  if (!esObj(raw)) return { ok: false, error: 'portada debe ser un objeto {rotulo, cliente?, secciones}' }
  const mal = clavesDesconocidas(raw, ['rotulo', 'cliente', 'secciones'], 'portada')
  if (mal) return { ok: false, error: mal }
  const rotulo = texto(raw.rotulo, 'portada.rotulo', 200)
  if (!rotulo.ok) return rotulo
  const cliente = texto(raw.cliente, 'portada.cliente', 200, true)
  if (!cliente.ok) return cliente
  if (!Array.isArray(raw.secciones) || raw.secciones.length === 0) {
    return { ok: false, error: 'portada.secciones debe ser una lista con al menos una sección' }
  }
  if (raw.secciones.length > MAX_SECCIONES) return { ok: false, error: `portada.secciones: máximo ${MAX_SECCIONES}` }

  const secciones: SeccionPortada[] = []
  for (const [si, s] of raw.secciones.entries()) {
    const dS = `secciones[${si}]`
    if (!esObj(s)) return { ok: false, error: `${dS} debe ser un objeto {titulo?, bloques}` }
    const malS = clavesDesconocidas(s, ['titulo', 'bloques'], dS)
    if (malS) return { ok: false, error: malS }
    const titulo = texto(s.titulo, `${dS}.titulo`, 200, true)
    if (!titulo.ok) return titulo
    if (!Array.isArray(s.bloques) || s.bloques.length === 0) return { ok: false, error: `${dS}.bloques debe ser una lista no vacía` }
    if (s.bloques.length > MAX_BLOQUES) return { ok: false, error: `${dS}.bloques: máximo ${MAX_BLOQUES}` }

    const bloques: BloquePortada[] = []
    for (const [bi, b] of s.bloques.entries()) {
      const dB = `${dS}.bloques[${bi}]`
      if (!esObj(b)) return { ok: false, error: `${dB} debe ser un objeto` }
      if (b.tipo === 'parrafo' || b.tipo === 'nota') {
        const malB = clavesDesconocidas(b, ['tipo', 'texto'], dB)
        if (malB) return { ok: false, error: malB }
        const t = texto(b.texto, `${dB}.texto`)
        if (!t.ok) return t
        bloques.push({ tipo: b.tipo, texto: t.valor! })
      } else if (b.tipo === 'tabla') {
        const malB = clavesDesconocidas(b, ['tipo', 'columnas', 'filas'], dB)
        if (malB) return { ok: false, error: malB }
        if (!Array.isArray(b.columnas) || b.columnas.length === 0 || b.columnas.length > MAX_COLUMNAS) {
          return { ok: false, error: `${dB}.columnas: entre 1 y ${MAX_COLUMNAS}` }
        }
        const columnas: ColumnaTabla[] = []
        for (const [ci, c] of b.columnas.entries()) {
          const dC = `${dB}.columnas[${ci}]`
          if (!esObj(c)) return { ok: false, error: `${dC} debe ser {titulo, alinear?, ancho?}` }
          const malC = clavesDesconocidas(c, ['titulo', 'alinear', 'ancho'], dC)
          if (malC) return { ok: false, error: malC }
          const t = texto(c.titulo, `${dC}.titulo`, 80, true)
          if (!t.ok) return t
          const col: ColumnaTabla = { titulo: t.valor ?? '' }
          if (c.alinear !== undefined) {
            if (c.alinear !== 'izquierda' && c.alinear !== 'derecha' && c.alinear !== 'centro') {
              return { ok: false, error: `${dC}.alinear: izquierda | derecha | centro` }
            }
            col.alinear = c.alinear
          }
          if (c.ancho !== undefined) {
            const n = Number(c.ancho)
            if (!Number.isFinite(n) || n <= 0 || n > 100) return { ok: false, error: `${dC}.ancho: número entre 0 y 100 (proporción)` }
            col.ancho = n
          }
          columnas.push(col)
        }
        if (!Array.isArray(b.filas) || b.filas.length === 0 || b.filas.length > MAX_FILAS) {
          return { ok: false, error: `${dB}.filas: entre 1 y ${MAX_FILAS}` }
        }
        const filas: string[][] = []
        for (const [fi, f] of b.filas.entries()) {
          const dF = `${dB}.filas[${fi}]`
          if (!Array.isArray(f) || f.length !== columnas.length) {
            return { ok: false, error: `${dF}: debe tener ${columnas.length} celda(s), una por columna` }
          }
          const fila: string[] = []
          for (const [ci, celda] of f.entries()) {
            if (celda === null || celda === undefined) { fila.push(''); continue }
            if (typeof celda !== 'string' && typeof celda !== 'number') return { ok: false, error: `${dF}[${ci}]: texto o número` }
            const t = String(celda)
            if (t.length > 1000) return { ok: false, error: `${dF}[${ci}]: más de 1000 caracteres` }
            fila.push(t)
          }
          filas.push(fila)
        }
        bloques.push({ tipo: 'tabla', columnas, filas })
      } else {
        return { ok: false, error: `${dB}.tipo: parrafo | tabla | nota` }
      }
    }
    secciones.push({ ...(titulo.valor ? { titulo: titulo.valor } : {}), bloques })
  }
  return { ok: true, valor: { rotulo: rotulo.valor!, ...(cliente.valor ? { cliente: cliente.valor } : {}), secciones } }
}

export function validarTitulo(v: unknown): Res<string> {
  const t = texto(v, 'titulo', 200)
  return t.ok ? { ok: true, valor: t.valor! } : t
}

export function validarIds(v: unknown): Res<string[]> {
  if (!Array.isArray(v) || v.length === 0) return { ok: false, error: 'cotizacion_ids debe ser una lista con al menos una cotización' }
  if (v.length > MAX_COTIZACIONES) return { ok: false, error: `cotizacion_ids: máximo ${MAX_COTIZACIONES}` }
  const ids: string[] = []
  for (const x of v) {
    if (typeof x !== 'string' || !RE_UUID.test(x.trim())) return { ok: false, error: `cotizacion_ids: "${String(x)}" no es un uuid (usa el id, no el número)` }
    const id = x.trim().toLowerCase()
    if (ids.includes(id)) return { ok: false, error: `cotizacion_ids: ${id} está repetida` }
    ids.push(id)
  }
  return { ok: true, valor: ids }
}

// ─── Negrita simple: **así** ─────────────────────────────────────────────────

export interface Segmento { texto: string; negrita: boolean }

/** Parte un texto en tramos normales y **negrita**. Un ** sin cerrar se deja tal cual. */
export function segmentosNegrita(t: string): Segmento[] {
  const out: Segmento[] = []
  const re = /\*\*([^*]+?)\*\*/g
  let i = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(t))) {
    if (m.index > i) out.push({ texto: t.slice(i, m.index), negrita: false })
    out.push({ texto: m[1], negrita: true })
    i = m.index + m[0].length
  }
  if (i < t.length) out.push({ texto: t.slice(i), negrita: false })
  return out.length ? out : [{ texto: '', negrita: false }]
}

export function sinMarcas(t: string): string {
  return segmentosNegrita(t).map(s => s.texto).join('')
}

// ─── Encabezado y pie ────────────────────────────────────────────────────────

/** Números de grupo sin repetir, en orden de aparición: ["CH-2026-141", "CH-2026-142"]. */
export function numerosGrupo(numeros: (string | null | undefined)[]): string[] {
  const out: string[] = []
  for (const n of numeros) if (n && !out.includes(n)) out.push(n)
  return out
}

/** "CH-2026-141 y CH-2026-142" / "A, B y C". */
export function unirConY(xs: string[]): string {
  if (xs.length <= 1) return xs[0] ?? ''
  return `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`
}

// ─── Anchos de columna ───────────────────────────────────────────────────────

/**
 * Peso relativo de cada columna. `ancho` manda si viene; si no, proporcional
 * al largo del contenido (línea más larga de cada celda), entre 6 y 60.
 */
export function pesosColumnas(columnas: ColumnaTabla[], filas: string[][]): number[] {
  return columnas.map((c, ci) => {
    if (c.ancho) return c.ancho
    const largos = [c.titulo, ...filas.map(f => f[ci] ?? '')].flatMap(t => sinMarcas(t).split('\n').map(l => l.length))
    return Math.min(60, Math.max(6, ...largos))
  })
}

// ─── Texto de la portada (para revisarla sin abrir el PDF) ───────────────────

export function textoPortada(p: Portada, enc: { fecha: string; numeros: string[] }): string {
  const L: string[] = []
  L.push(p.rotulo.toUpperCase())
  L.push(`Fecha: ${enc.fecha}    N°: ${unirConY(enc.numeros)}`)
  if (p.cliente) L.push(`Cliente: ${p.cliente}`)
  for (const s of p.secciones) {
    L.push('')
    if (s.titulo) L.push(s.titulo.toUpperCase())
    for (const b of s.bloques) {
      if (b.tipo === 'parrafo') L.push(sinMarcas(b.texto))
      else if (b.tipo === 'nota') L.push(`(nota) ${sinMarcas(b.texto)}`)
      else {
        L.push(b.columnas.map(c => c.titulo.toUpperCase()).join(' | '))
        for (const f of b.filas) L.push(f.map(c => sinMarcas(c).replace(/\n/g, ' / ')).join(' | '))
      }
    }
  }
  L.push('')
  L.push(`Pie de página: Casa Hiedra · Producción Audiovisual — ${enc.numeros.join(' · ')}`)
  return L.join('\n')
}

// ─── Huellas y avisos de desfase ─────────────────────────────────────────────

export function huella(textoCliente: string): string {
  return createHash('sha256').update(textoCliente).digest('hex').slice(0, 16)
}

export interface CotizacionEnCompaginado {
  id: string
  numero: string
  nombre: string
  huella: string
}

/**
 * Avisos para quien escribió la portada. `guardadas` = huellas al editar la
 * portada por última vez; `actuales` = las de hoy; `faltantes` = ids que ya no
 * existen (se omiten del PDF).
 */
export function avisosCompaginado(args: {
  tienePortada: boolean
  guardadas: Record<string, string>
  actuales: CotizacionEnCompaginado[]
  faltantes: string[]
}): { avisos: string[]; cambiadas: string[] } {
  const avisos: string[] = []
  const cambiadas: string[] = []
  for (const id of args.faltantes) {
    avisos.push(`La cotización ${id} ya no existe: se omite del documento. Quítala con hilvan_compaginado_editar.`)
  }
  if (args.tienePortada) {
    for (const c of args.actuales) {
      const antes = args.guardadas[c.id]
      if (antes === c.huella) continue
      cambiadas.push(c.id)
      avisos.push(antes
        ? `${c.numero} (${c.nombre}) cambió después de la última edición de la portada. Si la portada cita sus cifras, puede estar desfasada: revísala y reescríbela con hilvan_compaginado_editar (o marca portada_al_dia=true si sigue correcta).`
        : `${c.numero} (${c.nombre}) se agregó después de la última edición de la portada: revisa si la portada la menciona.`)
    }
  }
  return { avisos, cambiadas }
}
