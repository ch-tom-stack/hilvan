// lib/caja-escribir.ts
// Lo que se puede guardar en el flujo de caja. Cada función PREPARA el cambio y
// lo describe sin escribir nada; `ejecutar` lo hace y devuelve las operaciones
// para deshacerlo. Así la pantalla y el operador (que muestra la vista previa y
// pide confirmación) pasan por las mismas reglas.
//
// Nada de esto paga, cobra ni cambia el documento: solo lo que la caja supone.

import type { SupabaseClient } from '@supabase/supabase-js'
import { aplicar, opDelete, opInsert, opUpdate, type Fila, type Op } from './historial'
import { limpiarRut, rutValido } from './pagos-masivos'
import { claveFactura, rutCruce } from './decisiones'
import { formatCLP } from './cotizaciones-calc'
import { CUENTAS, ESTADOS, RECURRENTES, fechaLarga, fechaOk, nombreMes, type Cuenta, type Estado, type Item } from './caja'
import { errorDeBase } from './caja-io'

export type Resultado<T> = { ok: true; valor: T } | { ok: false; status: number; error: string; sin_cambios?: boolean }
const mal = (error: string, status = 400) => ({ ok: false as const, status, error })
const igual = { ok: false as const, status: 400, error: 'No hay nada que cambiar: ya está así', sin_cambios: true }
const bien = <T>(valor: T) => ({ ok: true as const, valor })

type Paso =
  | { tipo: 'insert'; tabla: string; fila: Record<string, unknown> }
  | { tipo: 'update'; tabla: string; antes: Fila; cambios: Record<string, unknown> }
  | { tipo: 'delete'; tabla: string; antes: Fila }
export interface Plan { descripcion: string; pasos: Paso[] }

/** Escribe el plan completo o nada: si un paso falla, revierte los anteriores. */
export async function ejecutar(admin: SupabaseClient, plan: Plan): Promise<Resultado<{ ops: Op[]; id: string | null }>> {
  const ops: Op[] = []
  let id: string | null = null
  for (const p of plan.pasos) {
    const q = admin.from(p.tabla)
    const { data, error } = p.tipo === 'insert' ? await q.insert(p.fila).select('*').single()
      : p.tipo === 'update' ? await q.update(p.cambios).eq('id', p.antes.id).select('*').single()
      : await q.delete().eq('id', p.antes.id).select('*').single()
    if (error || !data) {
      const fallo = ops.length ? await aplicar(admin, ops, 'deshacer') : null
      const base = errorDeBase({ message: error?.code === '23505' ? 'Ya existe uno igual' : error?.message ?? 'No se guardó', code: error?.code })
      return mal(`${base.message}${fallo ? `. Además quedó a medias: ${fallo}` : ''}`, base.status)
    }
    const fila = data as Fila
    id = fila.id
    const op = p.tipo === 'insert' ? opInsert(p.tabla, [fila]) : p.tipo === 'update' ? opUpdate(p.tabla, [p.antes], [fila]) : opDelete([{ tabla: p.tabla, filas: [p.antes] }])
    if (op) ops.push(op)
  }
  return bien({ ops, id })
}

// ── Ayudas de validación ─────────────────────────────────────────────────────

const texto = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim())
/** undefined = no viene; null = borrar; texto = valor. */
const opcional = (v: unknown, max = 500) => (v === undefined ? undefined : texto(v).slice(0, max) || null)
function monto(v: unknown, nombre: string, o: { negativo?: boolean; cero?: boolean } = {}): Resultado<number> {
  const n = typeof v === 'number' ? v : parseFloat(texto(v))
  if (!Number.isFinite(n) || (!o.negativo && n < 0) || (!o.negativo && !o.cero && n === 0) || Math.abs(n) > 2_000_000_000) return mal(`${nombre} no es un monto válido`)
  return bien(Math.round(n))
}
async function una(admin: SupabaseClient, tabla: string, col: string, valor: string): Promise<Resultado<Fila | null>> {
  const { data, error } = await admin.from(tabla).select('*').eq(col, valor).maybeSingle()
  if (error) { const e = errorDeBase(error); return mal(e.message, e.status) }
  return bien((data ?? null) as Fila | null)
}
/** Solo los campos que cambian de verdad. */
function cambiosReales(antes: Fila, nuevo: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(nuevo).filter(([k, v]) => v !== undefined && (antes[k] ?? null) !== v))
}
function guardar(tabla: string, antes: Fila | null, nuevo: Record<string, unknown>, descripcion: string): Resultado<Plan> {
  if (!antes) return bien({ descripcion, pasos: [{ tipo: 'insert', tabla, fila: Object.fromEntries(Object.entries(nuevo).filter(([, v]) => v !== undefined)) }] })
  const cambios = cambiosReales(antes, nuevo)
  if (!Object.keys(cambios).length) return igual
  return bien({ descripcion, pasos: [{ tipo: 'update', tabla, antes, cambios: { ...cambios, ...('updated_at' in antes ? { updated_at: new Date().toISOString() } : {}) } }] })
}

async function cotizacionDe(admin: SupabaseClient, numero: string): Promise<Resultado<string>> {
  const { data, error } = await admin.from('cotizaciones').select('id, estado, created_at, grupo:cotizacion_grupos!inner(numero_base)').eq('grupo.numero_base', numero.toUpperCase())
  if (error) return mal(error.message, 500)
  const filas = ((data ?? []) as any[]).filter(c => c.grupo?.numero_base === numero.toUpperCase())
  if (!filas.length) return mal(`No existe la cotización "${numero}"`, 404)
  const rango = (c: any) => (['aprobada', 'en_produccion', 'cerrada'].includes(c.estado) ? 0 : 1)
  return bien(filas.sort((a, b) => rango(a) - rango(b) || String(b.created_at).localeCompare(String(a.created_at)))[0].id as string)
}

// ── Fecha comprometida y ajustes ─────────────────────────────────────────────

const RE_RECURRENTE = new RegExp(`^(${RECURRENTES.join('|')})(:\\d{4}-(0[1-9]|1[0-2]))?$`)

/** Busca el movimiento por clave, por número de factura o por CH-AAAA-NNN. */
export function buscarItem(items: Item[], ref: string): Resultado<Item> {
  const r = ref.trim()
  const exacto = items.find(i => i.claves.includes(r))
  if (exacto) return bien(exacto)
  const folio = r.replace(/^(factura|n°|nº|#)\s*/i, '')
  // La factura de venta manda; el IVA de una cotización no es "la cotización".
  const l = items.filter(i => i.categoria !== 'iva_futuro' && i.tipo === 'entrada' && (i.numero === r.toUpperCase() || (/^\d+$/.test(folio) && i.documento === `Factura ${folio}`)))
  if (l.length === 1) return bien(l[0])
  if (!l.length) return mal(`No hay un movimiento futuro con "${ref}". Usa la clave que entrega hilvan_caja_linea_tiempo`, 404)
  return mal(`"${ref}" calza con varios: ${l.map(i => `${i.clave} (${i.concepto}, ${formatCLP(i.monto)})`).join('; ')}`, 409)
}

export interface PedidoAjuste { ref: string; fecha?: string | null; monto?: number | string | null; estado?: string | null; resuelto_el?: string | null; nota?: string | null; dicho_por?: string | null; quitar?: boolean }

export async function prepararAjuste(admin: SupabaseClient, items: Item[], p: PedidoAjuste, hoy: string): Promise<Resultado<Plan>> {
  const ref = texto(p.ref)
  if (!ref) return mal('Falta decir qué movimiento es')
  const esRecurrente = RE_RECURRENTE.test(ref)
  const b = esRecurrente ? null : buscarItem(items, ref)
  let antes: Fila | null = null
  // Una factura y su cotización son lo mismo: si ya hay un ajuste con la otra clave, se edita ese.
  for (const c of b?.ok ? b.valor.claves : [ref]) {
    const r = await una(admin, 'caja_ajustes', 'clave', c)
    if (!r.ok) return r
    if (r.valor) { antes = r.valor; break }
  }
  if (b && !b.ok && !antes) return b
  const item = b?.ok ? b.valor : items.find(i => i.claves.includes(ref)) ?? null
  const clave = (antes?.clave as string | undefined) ?? item?.clave ?? ref
  const [tipo, mes] = clave.split(':')
  const nombre = item?.concepto ?? (esRecurrente ? `${tipo}${mes ? ` de ${nombreMes(mes)}` : ' (todos los meses)'}` : clave)

  if (p.quitar) return antes ? bien({ descripcion: `Quitar lo fijado a mano en ${nombre}`, pasos: [{ tipo: 'delete', tabla: 'caja_ajustes', antes }] }) : mal(`${nombre} no tiene nada fijado a mano`, 404)

  const nuevo: Record<string, unknown> = { clave, nota: opcional(p.nota), dicho_por: opcional(p.dicho_por, 80) }
  const partes: string[] = []
  if (p.fecha !== undefined) {
    if (p.fecha !== null && !fechaOk(p.fecha)) return mal('fecha debe ser AAAA-MM-DD')
    if (p.fecha && p.fecha < hoy) return mal(`La fecha ${p.fecha} ya pasó`)
    if (p.fecha && esRecurrente && !mes) return mal('Para todos los meses se fija el monto, no la fecha: agrega el mes, por ejemplo "tarjeta:2027-01"')
    if (p.fecha && !nuevo.dicho_por && !antes?.dicho_por) return mal('Falta quién dijo la fecha (dicho_por)')
    nuevo.fecha = p.fecha || null
    partes.push(p.fecha ? `el ${fechaLarga(p.fecha)}${nuevo.dicho_por ?? antes?.dicho_por ? `, según ${nuevo.dicho_por ?? antes?.dicho_por}` : ''}` : 'sin fecha comprometida')
  }
  if (p.monto !== undefined) {
    if (p.monto !== null && !esRecurrente && p.resuelto_el === undefined) return mal('El monto de un documento no se cambia desde la caja: solo el de sueldo, tarjeta, contador, Previred e impuestos')
    if (p.monto === null) nuevo.monto = null
    else {
      const m = monto(p.monto, 'monto', { cero: true })
      if (!m.ok) return m
      nuevo.monto = m.valor
      partes.push(formatCLP(m.valor))
    }
  }
  if (p.estado !== undefined) {
    if (p.estado !== null && !ESTADOS.includes(p.estado as Estado)) return mal(`estado debe ser ${ESTADOS.join(', ')}`)
    nuevo.estado = p.estado
    if (p.estado) partes.push(p.estado.replace('_', ' '))
  }
  if (p.resuelto_el !== undefined) {
    if (p.resuelto_el !== null) {
      if (!fechaOk(p.resuelto_el) || p.resuelto_el > hoy) return mal('resuelto_el debe ser una fecha AAAA-MM-DD que ya pasó')
      if (esRecurrente && !mes) return mal('Falta el mes que se pagó, por ejemplo "f29:2026-11"')
      // Los documentos se cierran por su carril, para que queden pagados en todo Hilván.
      const conCot = item ? item.claves.some(c => c.startsWith('cotizacion:')) : tipo === 'cotizacion'
      if (conCot) return mal('Un cobro se cierra conciliando el abono o registrando el pago en la cotización, no desde la caja')
      if (tipo === 'gasto' || tipo === 'mensual') return mal('Un gasto se cierra conciliando el cargo o marcándolo como pagado, no desde la caja')
      if (tipo === 'cuota') return mal('Una cuota se marca como pagada en Créditos o conciliando su cargo')
      if (tipo === 'cedida') return mal('La retención recibida se marca en la factura cedida (hilvan_factura_cedida)')
      if (tipo === 'manual' && !mes) return mal('Concilia su movimiento, o edita el movimiento manual como realizado')
      if (nuevo.monto === undefined && antes?.monto == null && item) nuevo.monto = item.monto
    }
    nuevo.resuelto_el = p.resuelto_el
    partes.push(p.resuelto_el ? `resuelto el ${fechaLarga(p.resuelto_el)}${nuevo.monto != null ? ` por ${formatCLP(nuevo.monto as number)}` : ''}` : 'pendiente otra vez')
  }
  const queda = { ...antes, ...Object.fromEntries(Object.entries(nuevo).filter(([, v]) => v !== undefined)) } as Record<string, unknown>
  if (['fecha', 'monto', 'estado', 'resuelto_el'].every(k => queda[k] == null)) {
    return antes ? bien({ descripcion: `Quitar lo fijado a mano en ${nombre}`, pasos: [{ tipo: 'delete', tabla: 'caja_ajustes', antes }] }) : mal('Falta qué fijar: fecha, monto, estado o resuelto_el')
  }
  return guardar('caja_ajustes', antes, nuevo, `${nombre}: ${partes.join(', ') || 'nota actualizada'}`)
}

// ── Movimientos manuales ─────────────────────────────────────────────────────

export interface PedidoManual {
  id?: string | null; borrar?: boolean; tipo?: string; descripcion?: string; monto?: number | string; fecha?: string | null; estado?: string; contraparte?: string | null
  numero?: string | null; repite_mensual?: boolean; repite_hasta?: string | null; nota?: string | null; dicho_por?: string | null
}

export async function prepararManual(admin: SupabaseClient, p: PedidoManual, hoy: string, creadoPor?: string | null): Promise<Resultado<Plan>> {
  let antes: Fila | null = null
  if (p.id) {
    const r = await una(admin, 'flujo_caja_manual', 'id', texto(p.id))
    if (!r.ok) return r
    if (!r.valor) return mal('Ese movimiento manual no existe', 404)
    antes = r.valor
    const [m, c] = await Promise.all([
      admin.from('movimientos_bancarios').select('id').eq('conciliado_tabla', 'flujo_caja_manual').eq('conciliado_id', antes.id).limit(1),
      admin.from('conciliaciones').select('id').eq('match_tabla', 'flujo_caja_manual').eq('match_id', antes.id).limit(1),
    ])
    if (m.error || c.error) return mal((m.error ?? c.error)!.message, 500)
    if (m.data?.length || c.data?.length) return mal('Está conciliado con un movimiento del banco: deshaz primero la conciliación', 409)
  }
  if (p.borrar) return antes ? bien({ descripcion: `Borrar ${antes.descripcion} (${formatCLP(Number(antes.monto))})`, pasos: [{ tipo: 'delete', tabla: 'flujo_caja_manual', antes }] }) : mal('Falta el id del movimiento a borrar')

  const n: Record<string, unknown> = { contraparte: opcional(p.contraparte, 160), nota: opcional(p.nota), dicho_por: opcional(p.dicho_por, 80) }
  if (p.tipo !== undefined || !antes) {
    if (p.tipo !== 'entrada' && p.tipo !== 'salida') return mal('tipo debe ser entrada o salida')
    n.tipo = p.tipo
  }
  if (p.descripcion !== undefined || !antes) {
    n.descripcion = texto(p.descripcion).slice(0, 200)
    if (!n.descripcion) return mal('Falta la descripción')
  }
  if (p.monto !== undefined || !antes) {
    const m = monto(p.monto, 'monto')
    if (!m.ok) return m
    n.monto = m.valor
  }
  if (p.estado !== undefined || !antes) {
    n.estado = p.estado ?? 'estimado'
    if (n.estado !== 'realizado' && !ESTADOS.includes(n.estado as Estado)) return mal(`estado debe ser ${ESTADOS.join(', ')} o realizado`)
  }
  if (p.fecha !== undefined) {
    if (p.fecha && !fechaOk(p.fecha)) return mal('fecha debe ser AAAA-MM-DD')
    n.fecha = p.fecha || null
  }
  if (p.repite_mensual !== undefined) n.repite_mensual = !!p.repite_mensual
  if (p.repite_hasta !== undefined) {
    if (p.repite_hasta && !fechaOk(p.repite_hasta)) return mal('repite_hasta debe ser AAAA-MM-DD')
    n.repite_hasta = p.repite_hasta || null
  }
  if (p.numero !== undefined) {
    if (!texto(p.numero)) n.cotizacion_id = null
    else {
      const c = await cotizacionDe(admin, texto(p.numero))
      if (!c.ok) return c
      n.cotizacion_id = c.valor
    }
  }
  const queda = { ...antes, ...Object.fromEntries(Object.entries(n).filter(([, v]) => v !== undefined)) } as Record<string, any>
  if (!queda.fecha && (queda.estado === 'realizado' || queda.repite_mensual)) return mal('Falta la fecha: solo puede faltar en algo planificado que no se repite')
  if (queda.estado === 'realizado' && queda.fecha > hoy) return mal('Algo realizado no puede tener fecha futura')
  if (queda.estado === 'realizado' && queda.repite_mensual) return mal('Algo que se repite no puede quedar realizado: marca como resuelto el mes que se pagó')
  if (queda.repite_hasta && queda.fecha && queda.repite_hasta < queda.fecha) return mal('repite_hasta es anterior a la fecha')
  if (!antes && creadoPor) n.created_by = creadoPor
  const desc = `${queda.tipo === 'entrada' ? 'Entrada' : 'Salida'} manual: ${queda.descripcion}, ${formatCLP(Number(queda.monto))}, ${queda.fecha ? fechaLarga(queda.fecha) : 'sin fecha'}${queda.repite_mensual ? `, cada mes${queda.repite_hasta ? ` hasta el ${fechaLarga(queda.repite_hasta)}` : ''}` : ''}`
  return guardar('flujo_caja_manual', antes, n, desc)
}

// ── Saldo de una cuenta ──────────────────────────────────────────────────────

export interface PedidoSaldo { cuenta: string; saldo?: number | string; fecha?: string; nota?: string | null; dicho_por?: string | null; origen?: 'cartola' | 'declarado'; borrar?: boolean }

export async function prepararSaldo(admin: SupabaseClient, p: PedidoSaldo, hoy: string): Promise<Resultado<Plan>> {
  const cuenta = CUENTAS[p.cuenta as Cuenta]
  if (!cuenta) return mal(`cuenta debe ser ${Object.keys(CUENTAS).join(', ')}`)
  const fecha = p.fecha ?? hoy
  if (!fechaOk(fecha) || fecha > hoy) return mal('La fecha del saldo debe ser AAAA-MM-DD y no puede ser futura')
  const origen = p.origen ?? 'declarado'
  const { data, error } = await admin.from('saldos_bancarios').select('*').eq('cuenta', p.cuenta).eq('fecha', fecha).eq('origen', origen).maybeSingle()
  if (error) { const e = errorDeBase(error); return mal(e.message, e.status) }
  const antes = (data ?? null) as Fila | null
  if (p.borrar) return antes ? bien({ descripcion: `Borrar el saldo de ${cuenta.nombre} del ${fechaLarga(fecha)}`, pasos: [{ tipo: 'delete', tabla: 'saldos_bancarios', antes }] }) : mal('No hay un saldo de esa cuenta en esa fecha', 404)
  const m = monto(p.saldo, 'saldo', { negativo: true })
  if (!m.ok) return m
  return guardar('saldos_bancarios', antes, { cuenta: p.cuenta, fecha, origen, saldo: m.valor, nota: opcional(p.nota), dicho_por: opcional(p.dicho_por, 80) }, `Saldo de ${cuenta.nombre} al ${fechaLarga(fecha)}: ${formatCLP(m.valor)}`)
}

// ── Factura cedida a factoring ───────────────────────────────────────────────

export interface PedidoCedida {
  /** El id (la pantalla) o el número de factura, con el RUT si hace falta (el operador). */
  id?: string; factura?: string; rut?: string; cesionario?: string; fecha_cesion?: string | null; monto_recibido?: number | null; retencion_pendiente?: number; retencion_fecha?: string | null
  retencion_recibida_el?: string | null; movimiento_id?: string | null; numero?: string | null; nota?: string | null; dicho_por?: string | null; quitar?: boolean
}

export async function prepararCedida(admin: SupabaseClient, p: PedidoCedida): Promise<Resultado<Plan>> {
  if (p.id) {
    const r = await una(admin, 'facturas_cedidas', 'id', texto(p.id))
    if (!r.ok) return r
    if (!r.valor) return mal('Esa factura cedida no existe', 404)
    p = { ...p, factura: String(r.valor.folio), rut: String(r.valor.rut) }
  }
  const folio = texto(p.factura).replace(/\D/g, '').replace(/^0+/, '')
  if (!folio) return mal('Falta el número de la factura')
  let rut = limpiarRut(p.rut)
  if (p.rut && !rutValido(p.rut)) return mal('El RUT no es válido')
  if (!rut) {
    const { data, error } = await admin.from('sii_documentos').select('rut_emisor, dte').eq('fuente', 'rcv_venta').eq('folio', folio)
    if (error) return mal(error.message, 500)
    const ruts = [...new Set(((data ?? []) as any[]).filter(d => Number(d.dte) !== 61).map(d => limpiarRut(d.rut_emisor)).filter(Boolean))]
    if (ruts.length !== 1) return mal(`No encontré en el SII a quién se le emitió la factura ${folio}: pasa el RUT del cliente`, 404)
    rut = ruts[0]
  }
  if (!claveFactura(rut, folio)) return mal('RUT o número de factura inválidos')
  const { data, error } = await admin.from('facturas_cedidas').select('*').eq('rut', rut).eq('folio', folio).maybeSingle()
  if (error) { const e = errorDeBase(error); return mal(e.message, e.status) }
  const antes = (data ?? null) as Fila | null
  if (p.quitar) return antes ? bien({ descripcion: `La factura ${folio} deja de estar cedida: vuelve a contarse como por cobrar`, pasos: [{ tipo: 'delete', tabla: 'facturas_cedidas', antes }] }) : mal(`La factura ${folio} no está cedida`, 404)
  const n: Record<string, unknown> = { rut, folio, nota: opcional(p.nota), dicho_por: opcional(p.dicho_por, 80), movimiento_id: opcional(p.movimiento_id) }
  if (p.cesionario !== undefined || !antes) { n.cesionario = texto(p.cesionario).slice(0, 80); if (!n.cesionario) return mal('Falta a quién se cedió (cesionario)') }
  for (const k of ['fecha_cesion', 'retencion_fecha', 'retencion_recibida_el'] as const) {
    if (p[k] === undefined) continue
    if (p[k] && !fechaOk(p[k])) return mal(`${k} debe ser AAAA-MM-DD`)
    n[k] = p[k] || null
  }
  for (const k of ['monto_recibido', 'retencion_pendiente'] as const) {
    if (p[k] === undefined || p[k] === null) { if (p[k] === null && k === 'monto_recibido') n[k] = null; continue }
    const m = monto(p[k], k, { cero: true })
    if (!m.ok) return m
    n[k] = m.valor
  }
  if (p.numero) { const c = await cotizacionDe(admin, texto(p.numero)); if (!c.ok) return c; n.cotizacion_id = c.valor }
  const ret = Number(n.retencion_pendiente ?? antes?.retencion_pendiente ?? 0)
  const recibida = n.retencion_recibida_el ?? antes?.retencion_recibida_el
  return guardar('facturas_cedidas', antes, n, `Factura ${folio} cedida a ${n.cesionario ?? antes?.cesionario}${ret ? `, retención de ${formatCLP(ret)} ${recibida ? 'recibida' : 'pendiente'}` : ''}`)
}

// ── Plazo de pago del cliente ────────────────────────────────────────────────

/** El plazo es del que paga: se aplica a todas las fichas con el mismo RUT. Null = plazo general. */
export async function prepararPlazo(admin: SupabaseClient, clienteId: string, dias: unknown, rutNuevo?: string | null): Promise<Resultado<Plan>> {
  const n = dias === null || dias === '' ? null : Number(dias)
  if (n !== null && (!Number.isInteger(n) || n < 0 || n > 365)) return mal('El plazo debe ser un número entero de días, entre 0 y 365')
  const { data, error } = await admin.from('clientes').select('id, nombre, rut, plazo_pago_dias')
  if (error) { const e = errorDeBase(error); return mal(e.message, e.status) }
  const todos = (data ?? []) as any[]
  const c = todos.find(x => x.id === clienteId)
  if (!c) return mal('El cliente no existe', 404)
  const rut = rutCruce(rutNuevo ?? c.rut)
  if (!rut) return mal(`${c.nombre} no tiene RUT: cárgalo primero, la caja cruza las facturas por RUT`)
  const fichas = todos.filter(x => (x.id === clienteId || rutCruce(x.rut) === rut) && (x.plazo_pago_dias ?? null) !== n)
  if (!fichas.length) return igual
  return bien({
    descripcion: `${c.nombre} paga a ${n === null ? '30 días (plazo general)' : `${n} días`}${fichas.length > 1 ? ` (${fichas.length} fichas con el mismo RUT)` : ''}`,
    pasos: fichas.map(f => ({ tipo: 'update' as const, tabla: 'clientes', antes: { id: f.id, plazo_pago_dias: f.plazo_pago_dias ?? null }, cambios: { plazo_pago_dias: n } })),
  })
}
