import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { registrarAccion } from '@/lib/agent-audit'
import { leerAvisoSantander, type CuentaVista } from '@/lib/pagos-masivos'
import { cerrarPagos, guardarCuentas } from '@/lib/pagos-masivos-io'
import { ejecutar, prepararSaldo } from '@/lib/caja-escribir'
import { hoyEnChile } from '@/lib/caja-io'

export const runtime = 'nodejs'

// POST /api/agent/importar-movimientos (JSON)
// Importa movimientos bancarios / de tarjeta (extracto). Body: { movimientos: Fila[] }.
// Cada fila: fecha (YYYY-MM-DD req), monto (req >0), tipo ('cargo'|'abono' req),
//            descripcion?, fuente?, referencia?, aviso_texto?.
//
// aviso_texto = el cuerpo del correo de Santander de donde salió la fila. Se lee
// (lib/pagos-masivos.ts) para guardar en cuentas_bancarias el banco, la cuenta,
// el RUT y el nombre del destinatario — así el directorio de pagos se llena solo.
// Se lee aunque el movimiento ya existiera. Después de insertar se corre el
// cierre de transferencias masivas: los pagos pendientes de un lote cuyo cargo
// acaba de llegar quedan pagados.
//
// saldos = [{cuenta: 'santander'|'bancoestado'|'eirl_cultural', fecha, saldo}]: el
// saldo con que termina la cartola. Es el punto de partida del flujo de caja. Se
// guarda aunque no haya movimientos nuevos y no aborta la importación.
//
// Robustez (auditoría jun 2026):
//   - Se VALIDA y parsea TODA fila ANTES de la primera escritura. Si alguna es
//     inválida → 400 con `fila N: motivo`, SIN escribir nada.
//   - Luego inserta acumulando creados:[{tabla:'movimientos_bancarios', id}].
//     Si un insert falla a mitad, registra la acción como reversible (ok:true)
//     con los creados hasta ahí y devuelve 500 { error, creados }.
export async function POST(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }

  // avisos: [{fecha, texto}] de correos cuyo movimiento ya estaba (ej. ya en la
  // cartola) — no se importan como movimiento, solo alimentan el directorio.
  const movimientos = Array.isArray(body?.movimientos) ? body.movimientos : []
  const avisosSueltos = Array.isArray(body?.avisos) ? body.avisos : []
  const saldos = Array.isArray(body?.saldos) ? body.saldos : []
  if (movimientos.length === 0 && avisosSueltos.length === 0 && saldos.length === 0) {
    return NextResponse.json({ error: 'Falta movimientos (array no vacío), avisos o saldos' }, { status: 400 })
  }

  // ── 1. Validar y preparar TODAS las filas (sin escribir) ────────────────────
  const preparados: Record<string, any>[] = []
  const cuentasLeidas: { fecha: string; cuentas: CuentaVista[] }[] = []
  let avisosSinCuenta = 0
  for (let i = 0; i < avisosSueltos.length; i++) {
    const a = avisosSueltos[i] ?? {}
    if (typeof a.texto !== 'string' || typeof a.fecha !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.fecha)) {
      return NextResponse.json({ error: `aviso ${i}: necesita fecha (YYYY-MM-DD) y texto` }, { status: 400 })
    }
    const { cuentas } = leerAvisoSantander(a.texto)
    if (cuentas.length) cuentasLeidas.push({ fecha: a.fecha, cuentas })
    else avisosSinCuenta++
  }

  for (let i = 0; i < movimientos.length; i++) {
    const fila = movimientos[i] ?? {}
    const where = `fila ${i}`

    const fecha = fila.fecha
    if (typeof fecha !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      return NextResponse.json(
        { error: `${where}: fecha inválida (formato YYYY-MM-DD)` },
        { status: 400 },
      )
    }

    const monto = parseFloat(fila.monto)
    if (!Number.isFinite(monto) || monto <= 0) {
      return NextResponse.json({ error: `${where}: monto inválido (debe ser > 0)` }, { status: 400 })
    }

    const tipo = fila.tipo
    if (tipo !== 'cargo' && tipo !== 'abono') {
      return NextResponse.json(
        { error: `${where}: tipo debe ser 'cargo' o 'abono'` },
        { status: 400 },
      )
    }

    if (fila.descripcion != null && typeof fila.descripcion !== 'string') {
      return NextResponse.json({ error: `${where}: descripcion debe ser texto` }, { status: 400 })
    }
    if (fila.fuente != null && typeof fila.fuente !== 'string') {
      return NextResponse.json({ error: `${where}: fuente debe ser texto` }, { status: 400 })
    }
    if (fila.referencia != null && typeof fila.referencia !== 'string') {
      return NextResponse.json({ error: `${where}: referencia debe ser texto` }, { status: 400 })
    }
    if (fila.aviso_texto != null && typeof fila.aviso_texto !== 'string') {
      return NextResponse.json({ error: `${where}: aviso_texto debe ser texto` }, { status: 400 })
    }
    if (fila.aviso_texto) {
      const { cuentas } = leerAvisoSantander(fila.aviso_texto)
      if (cuentas.length) cuentasLeidas.push({ fecha, cuentas })
      else avisosSinCuenta++
    }

    preparados.push({
      fecha,
      monto: Math.round(monto),
      tipo,
      descripcion: fila.descripcion?.trim() || null,
      fuente: fila.fuente?.trim() || null,
      referencia: fila.referencia?.trim() || null,
    })
  }

  // ── 2. Dedup: no re-importar movimientos ya existentes ──────────────────────
  // Clave exacta = fecha|monto|tipo|(referencia||descripcion): salta re-imports
  // idénticos (mismo extracto dos veces). Además marca "posibles duplicados"
  // (misma fecha+monto+tipo, otra glosa) — ej. el cargo manual vs el de la cartola
  // real — que se INSERTAN pero flaggeados (no se descartan, por si son cargos
  // legítimos distintos); el humano/agente los revisa.
  const admin = createAdminClient()
  const norm = (s: string | null) => (s || '').toLowerCase().replace(/\s+/g, ' ').trim()
  const claveExacta = (m: any) => `${m.fecha}|${m.monto}|${m.tipo}|${norm(m.referencia || m.descripcion)}`
  const claveLaxa = (m: any) => `${m.fecha}|${m.monto}|${m.tipo}`

  const fechas = [...new Set(preparados.map((p) => p.fecha))]
  const { data: existentes } = fechas.length === 0 ? { data: [] as any[] } : await admin
    .from('movimientos_bancarios')
    .select('fecha, monto, tipo, referencia, descripcion')
    .in('fecha', fechas)
  const setExacto = new Set((existentes ?? []).map(claveExacta))
  const setLaxo = new Set((existentes ?? []).map(claveLaxa))

  const seen = new Set<string>()
  const aInsertar: Record<string, any>[] = []
  const saltados: Record<string, any>[] = []
  const posiblesDuplicados: Record<string, any>[] = []
  for (const p of preparados) {
    const ke = claveExacta(p)
    if (setExacto.has(ke) || seen.has(ke)) { saltados.push(p); continue }
    seen.add(ke)
    if (setLaxo.has(claveLaxa(p))) posiblesDuplicados.push(p)
    aInsertar.push(p)
  }

  // ── 3. Insertar los NUEVOS, acumulando los creados ──────────────────────────
  const creados: { tabla: string; id: string }[] = []

  async function falloAMitad(mensaje: string) {
    await registrarAccion({
      herramienta: 'importar-movimientos',
      payload: { creados, resumen: { total: creados.length }, error: mensaje },
      ok: true,
    })
    return NextResponse.json({ error: mensaje, creados }, { status: 500 })
  }

  for (let i = 0; i < aInsertar.length; i++) {
    const { data, error } = await admin
      .from('movimientos_bancarios')
      .insert(aInsertar[i])
      .select('id')
      .single()
    if (error) return await falloAMitad(`insertar movimiento (fila ${i}): ${error.message}`)
    creados.push({ tabla: 'movimientos_bancarios', id: data.id })
  }

  // ── 4. Éxito ────────────────────────────────────────────────────────────────
  const cargos = aInsertar.filter((p) => p.tipo === 'cargo').length
  const abonos = aInsertar.filter((p) => p.tipo === 'abono').length

  if (creados.length > 0) {
    await registrarAccion({
      herramienta: 'importar-movimientos',
      payload: { creados, resumen: { total: creados.length, cargos, abonos } },
      ok: true,
    })
  }

  // ── 5. Directorio de cuentas + cierre de masivas (no aborta la importación) ─
  const cuentasNuevas: CuentaVista[] = []
  let cuentasVistas = 0
  let errorCuentas: string | undefined
  for (const { fecha, cuentas } of cuentasLeidas) {
    const r = await guardarCuentas(admin, cuentas, { fecha, fuente: 'aviso_santander', confirmada: true })
    cuentasNuevas.push(...r.nuevas)
    cuentasVistas += r.vistas
    if (r.error) { errorCuentas = r.error; console.error('[importar-movimientos] cuentas:', r.error); break }
  }
  let cierre: Awaited<ReturnType<typeof cerrarPagos>> | { error: string }
  try {
    cierre = await cerrarPagos(admin)
  } catch (e) {
    cierre = { error: e instanceof Error ? e.message : String(e) }
    console.error('[importar-movimientos] cierre:', cierre.error)
  }

  // ── 6. Saldo con que termina la cartola (tampoco aborta) ────────────────────
  const saldosGuardados: string[] = []
  for (const s of saldos) {
    const p = await prepararSaldo(admin, { cuenta: s?.cuenta, fecha: s?.fecha, saldo: s?.saldo, origen: 'cartola' }, hoyEnChile())
    if (!p.ok) { if (!p.sin_cambios) saldosGuardados.push(`No se guardó: ${p.error}`); continue }
    const r = await ejecutar(admin, p.valor)
    await registrarAccion({ herramienta: 'caja-saldo', payload: { descripcion: p.valor.descripcion, ops: r.ok ? r.valor.ops : [] }, resultado_tabla: 'saldos_bancarios', resultado_id: r.ok ? r.valor.id : null, ok: r.ok, error: r.ok ? null : r.error })
    saldosGuardados.push(r.ok ? p.valor.descripcion : `No se guardó: ${r.error}`)
  }

  return NextResponse.json({
    ...(saldosGuardados.length ? { saldos: saldosGuardados } : {}),
    creados: creados.length,
    duplicados_saltados: saltados.length,
    detalle: { cargos, abonos },
    cuentas_bancarias: {
      nuevas: cuentasNuevas.map(c => ({ rut: c.rut, nombre: c.nombre, banco: c.banco_codigo, cuenta: c.numero_cuenta })),
      ya_conocidas: cuentasVistas,
      ...(avisosSinCuenta ? { avisos_sin_cuenta_legible: avisosSinCuenta } : {}),
      ...(errorCuentas ? { error: errorCuentas } : {}),
    },
    pagos_masivos: cierre,
    ...(posiblesDuplicados.length
      ? {
          posibles_duplicados: posiblesDuplicados.map((p) => ({
            fecha: p.fecha, monto: p.monto, tipo: p.tipo, descripcion: p.descripcion,
          })),
          aviso: 'Hay movimientos con misma fecha+monto+tipo que otros ya existentes pero con distinta glosa (posible cargo manual vs cartola). Se insertaron; revísalos por si son duplicados.',
        }
      : {}),
    ids: creados,
  })
}
