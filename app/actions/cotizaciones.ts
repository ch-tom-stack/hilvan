'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import type {
  Cotizacion,
  CotizacionItem,
  Cliente,
  Proyecto,
} from '@/types'
import { numeroCotizacion } from '@/types'
import { autoCrearProyectoDesdeAprobacion } from '@/app/actions/clientes'
import { porOrden } from '@/lib/orden'
import { vigenciaDe } from '@/lib/cotizacion-vigencia'
import { etiquetaEncabezado } from '@/lib/cotizaciones-encabezado'
import { registrar, capturar, opInsert, opUpdate, opDelete, type Fila, type Op } from '@/lib/historial'
import { bloqueosCotizacion, capturarArbolCotizacion, borrarCotizacion } from '@/lib/cotizaciones-eliminar'

// ── Historial (Ctrl+Z) ───────────────────────────────────────────────────────
// Cada acción que muta registra sus operaciones con lo necesario para volver
// atrás. Nunca lanza: si el historial falla, la acción ya se hizo.
async function historial(supabase: Awaited<ReturnType<typeof createClient>>, cotizacion_id: string, descripcion: string, ops: (Op | null)[]) {
  const { data: { user } } = await supabase.auth.getUser()
  await registrar(supabase, user?.id, { ruta: `/cotizaciones/${cotizacion_id}`, modulo: 'cotizaciones', descripcion, ops })
}
const corto = (s: unknown, n = 40) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)

// ============================================================
// HELPERS INTERNOS
// ============================================================

async function cargarCotizacionCompleta(id: string) {
  const supabase = await createClient()

  const { data: cotizacion, error } = await supabase
    .from('cotizaciones')
    .select(`
      *,
      grupo:cotizacion_grupos(
        *,
        cliente:clientes(*),
        proyecto:proyectos(*)
      ),
      cliente:clientes!cliente_id(*), agencia:clientes!agencia_id(*),
      proyecto:proyectos(*),
      departamentos:cotizacion_departamentos(
        *,
        subgrupos:cotizacion_subgrupos(
          *,
          items:cotizacion_items(*)
        ),
        items:cotizacion_items(*)
      )
    `)
    .eq('id', id)
    .single()

  if (error) throw new Error(error.message)

  // Filtrar ítems directos del departamento (sin subgrupo) en el cliente
  if (cotizacion.departamentos) {
    for (const dep of cotizacion.departamentos) {
      dep.items = (dep.items ?? []).filter(
        (item: any) => item.subgrupo_id === null
      )
    }
    cotizacion.departamentos.sort(porOrden)
    for (const dep of cotizacion.departamentos) {
      dep.subgrupos?.sort(porOrden)
      dep.items?.sort(porOrden)
      for (const sg of dep.subgrupos ?? []) {
        sg.items?.sort(porOrden)
      }
    }
  }

  return cotizacion
}

async function copiarItem(
  supabase: any,
  item: any,
  cotizacion_id: string,
  departamento_id: string,
  subgrupo_id: string | null
) {
  const { error } = await supabase.from('cotizacion_items').insert({
    cotizacion_id,
    departamento_id,
    subgrupo_id,
    tipo: item.tipo,
    equipo_id: item.equipo_id,
    tarifa_id: item.tarifa_id,
    nombre: item.nombre,
    descripcion: item.descripcion,
    con_boleta: item.con_boleta,
    tasa_boleta: item.tasa_boleta,
    precio_neto_proveedor: item.precio_neto_proveedor,
    precio_bruto: item.precio_bruto,
    precio_cliente_personalizado: item.precio_cliente_personalizado,
    precio_cliente: item.precio_cliente,
    cantidad: item.cantidad,
    dias: item.dias,
    unidad: item.unidad,
    incluido: item.incluido,
    descuento_item: item.descuento_item,
    descuento_item_tipo: item.descuento_item_tipo,
    orden: item.orden,
  })
  if (error) throw new Error(error.message)
}

// ============================================================
// LEER
// ============================================================

export async function getCotizacionesGrupos(q?: string, estado?: string, etiquetaId?: string) {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('cotizacion_grupos')
    .select(`
      *,
      cliente:clientes(*),
      proyecto:proyectos(*),
      cotizaciones(
        id, version, variante, nombre, estado, updated_at, created_by,
        created_at, fecha_envio, vigencia_dias_habiles, vigencia_texto,
        cliente_nombre_libre, cliente_final, agencia_nombre_libre,
        cliente:clientes!cliente_id(nombre, empresa), agencia:clientes!agencia_id(nombre, empresa)
      ),
      etiquetas:cotizacion_grupo_etiquetas(etiqueta:cotizacion_etiquetas(*))
    `)
    .order('created_at', { ascending: false })

  if (error) throw new Error(error.message)
  // La join de etiquetas viene anidada como [{etiqueta: {...}}] — aplanar.
  let grupos = (data ?? []).map((g: any) => ({
    ...g,
    etiquetas: (g.etiquetas ?? []).map((e: any) => e.etiqueta).filter(Boolean),
  }))

  // Filtrado en JS (no en SQL): el grupo agrupa varias versiones con su propio
  // estado/nombre cada una, así que un match parcial (cualquier versión) es lo
  // que tiene sentido — no hay una sola columna "estado" a nivel de grupo.
  if (q && q.trim()) {
    const needle = q.trim().toLowerCase()
    grupos = grupos.filter((g: any) =>
      g.numero_base?.toLowerCase().includes(needle) ||
      g.cliente?.nombre?.toLowerCase().includes(needle) ||
      g.cliente?.empresa?.toLowerCase().includes(needle) ||
      g.proyecto?.nombre?.toLowerCase().includes(needle) ||
      (g.cotizaciones ?? []).some((c: any) =>
        c.nombre?.toLowerCase().includes(needle) || etiquetaEncabezado(c).toLowerCase().includes(needle))
    )
  }
  if (estado) {
    grupos = grupos.filter((g: any) => (g.cotizaciones ?? []).some((c: any) => c.estado === estado))
  }
  if (etiquetaId) {
    grupos = grupos.filter((g: any) => g.etiquetas.some((e: any) => e.id === etiquetaId))
  }

  return grupos
}

export async function getCotizacion(id: string) {
  return cargarCotizacionCompleta(id)
}

export async function getCotizacionPorToken(token: string) {
  // Ruta pública (/cotizacion/[token]): el token ES la autorización.
  // Admin client porque el visitante anónimo no pasa las políticas RLS
  // (regla del proyecto: rutas públicas usan createAdminClient).
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('cotizaciones')
    .select(`
      *,
      grupo:cotizacion_grupos(*),
      cliente:clientes!cliente_id(*), agencia:clientes!agencia_id(*),
      departamentos:cotizacion_departamentos(
        *,
        subgrupos:cotizacion_subgrupos(
          *,
          items:cotizacion_items(*)
        ),
        items:cotizacion_items(*)
      )
    `)
    .eq('token', token)
    .single()

  if (error) return null

  // Filtrar ítems directos
  if (data.departamentos) {
    for (const dep of data.departamentos) {
      dep.items = (dep.items ?? []).filter(
        (item: any) => item.subgrupo_id === null
      )
    }
  }

  return data
}

export async function getClientes() {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('clientes')
    .select('*')
    .order('nombre')
  if (error) throw new Error(error.message)
  return data as Cliente[]
}

export async function getProyectos() {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('proyectos')
    .select('*, cliente:clientes(*)')
    .order('nombre')
  if (error) throw new Error(error.message)
  return data as Proyecto[]
}

export async function getTarifasBase() {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('tarifas_base')
    .select('*')
    .eq('activo', true)
    .order('tipo')
    .order('nombre')
  if (error) throw new Error(error.message)
  return data
}

export async function getEquiposConRental() {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('equipos')
    .select('*, categoria:categorias_equipo(*)')
    .not('precio_jornada', 'is', null)
    .order('nombre')
  if (error) throw new Error(error.message)
  return data
}

// ============================================================
// CREAR COTIZACIÓN NUEVA
// ============================================================

export async function crearCotizacion(formData: FormData) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('No autenticado')

  const nombre = formData.get('nombre') as string
  const cliente_id = (formData.get('cliente_id') as string) || null
  const cliente_nombre_libre =
    (formData.get('cliente_nombre_libre') as string) || null
  const proyecto_id = (formData.get('proyecto_id') as string) || null

  // 1. Número de grupo
  const { data: numeroData, error: numeroError } = await supabase.rpc(
    'siguiente_numero_grupo'
  )
  if (numeroError) throw new Error(numeroError.message)

  // 2. Crear grupo
  const { data: grupo, error: grupoError } = await supabase
    .from('cotizacion_grupos')
    .insert({
      numero_base: numeroData,
      cliente_id: cliente_id || null,
      proyecto_id: proyecto_id || null,
      created_by: user.id,
    })
    .select()
    .single()

  if (grupoError) throw new Error(grupoError.message)

  // 3. Crear cotización v1
  const { data: cotizacion, error: cotError } = await supabase
    .from('cotizaciones')
    .insert({
      grupo_id: grupo.id,
      version: 1,
      variante: null,
      nombre,
      cliente_id: cliente_id || null,
      cliente_nombre_libre: cliente_nombre_libre || null,
      proyecto_id: proyecto_id || null,
      created_by: user.id,
    })
    .select()
    .single()

  if (cotError) throw new Error(cotError.message)

  // 4. Departamentos por defecto
  const departamentosDefault = [
    'Dirección',
    'Fotografía',
    'Sonido',
    'Arte',
    'Cast',
    'Locación / Estudio',
    'Post-producción',
    'Otros / Varios',
  ]

  const { error: depError } = await supabase
    .from('cotizacion_departamentos')
    .insert(
      departamentosDefault.map((nombre, i) => ({
        cotizacion_id: cotizacion.id,
        nombre,
        orden: i,
      }))
    )

  if (depError) throw new Error(depError.message)

  revalidatePath('/cotizaciones')
  redirect(`/cotizaciones/${cotizacion.id}`)
}

// ============================================================
// COPIAR COTIZACIÓN (núcleo compartido)
// ============================================================

export async function copiarCotizacion(
  cotizacionId: string,
  overrides: {
    version?: number
    variante?: string | null
    grupo_id?: string | 'nuevo'
    nombre?: string
  } = {}
) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('No autenticado')

  const original = await cargarCotizacionCompleta(cotizacionId)

  // Determinar grupo destino
  let grupo_id = overrides.grupo_id ?? original.grupo_id

  if (overrides.grupo_id === 'nuevo') {
    const { data: numeroData, error: numeroError } = await supabase.rpc(
      'siguiente_numero_grupo'
    )
    if (numeroError) throw new Error(numeroError.message)

    const { data: nuevoGrupo, error: gErr } = await supabase
      .from('cotizacion_grupos')
      .insert({
        numero_base: numeroData,
        cliente_id: original.cliente_id,
        proyecto_id: original.proyecto_id,
        created_by: user.id,
      })
      .select()
      .single()

    if (gErr) throw new Error(gErr.message)
    grupo_id = nuevoGrupo.id
  }

  // Crear cotización nueva
  const { data: nueva, error: nuevaError } = await supabase
    .from('cotizaciones')
    .insert({
      grupo_id,
      version: overrides.version ?? original.version,
      variante:
        overrides.variante !== undefined
          ? overrides.variante
          : original.variante,
      copiada_de: cotizacionId,
      nombre: overrides.nombre ?? original.nombre,
      cliente_id: original.cliente_id,
      cliente_nombre_libre: original.cliente_nombre_libre,
      cliente_email_libre: original.cliente_email_libre,
      proyecto_id: original.proyecto_id,
      con_iva: original.con_iva,
      formato_pdf: original.formato_pdf,
      descuento_global: original.descuento_global,
      descuento_global_tipo: original.descuento_global_tipo,
      descripcion: original.descripcion,
      notas_internas: original.notas_internas,
      notas_cliente: original.notas_cliente,
      ...vigenciaDe(original),
      created_by: user.id,
    })
    .select('*, grupo:cotizacion_grupos(numero_base)')
    .single()

  if (nuevaError) throw new Error(nuevaError.message)

  // Copiar departamentos → subgrupos → ítems
  for (const dep of original.departamentos ?? []) {
    const { data: nuevaDep, error: depErr } = await supabase
      .from('cotizacion_departamentos')
      .insert({
        cotizacion_id: nueva.id,
        nombre: dep.nombre,
        orden: dep.orden,
      })
      .select()
      .single()

    if (depErr) throw new Error(depErr.message)

    // Subgrupos
    for (const sg of dep.subgrupos ?? []) {
      const { data: nuevaSg, error: sgErr } = await supabase
        .from('cotizacion_subgrupos')
        .insert({
          cotizacion_id: nueva.id,
          departamento_id: nuevaDep.id,
          nombre: sg.nombre,
          orden: sg.orden,
        })
        .select()
        .single()

      if (sgErr) throw new Error(sgErr.message)

      for (const item of sg.items ?? []) {
        await copiarItem(supabase, item, nueva.id, nuevaDep.id, nuevaSg.id)
      }
    }

    // Ítems directos del departamento
    for (const item of dep.items ?? []) {
      await copiarItem(supabase, item, nueva.id, nuevaDep.id, null)
    }
  }

  revalidatePath('/cotizaciones')
  return {
    id: nueva.id as string,
    numero: numeroCotizacion({ grupo: nueva.grupo as any, version: nueva.version, variante: nueva.variante }),
  }
}

// ============================================================
// NUEVA VERSIÓN
// ============================================================

export async function nuevaVersion(cotizacionId: string) {
  const supabase = await createClient()

  const { data: original, error } = await supabase
    .from('cotizaciones')
    .select('grupo_id, version')
    .eq('id', cotizacionId)
    .single()

  if (error) throw new Error(error.message)

  const { data: existentes } = await supabase
    .from('cotizaciones')
    .select('version')
    .eq('grupo_id', original.grupo_id)

  const maxVersion = Math.max(
    0,
    ...(existentes ?? []).map((c: any) => c.version)
  )

  return copiarCotizacion(cotizacionId, {
    version: maxVersion + 1,
    variante: null,
  })
}

// ============================================================
// NUEVA VARIANTE
// ============================================================

export async function nuevaVariante(cotizacionId: string) {
  const supabase = await createClient()

  const { data: original, error } = await supabase
    .from('cotizaciones')
    .select('grupo_id, version')
    .eq('id', cotizacionId)
    .single()

  if (error) throw new Error(error.message)

  const { data: variantes } = await supabase
    .from('cotizaciones')
    .select('variante')
    .eq('grupo_id', original.grupo_id)
    .eq('version', original.version)
    .not('variante', 'is', null)

  const letrasUsadas = (variantes ?? [])
    .map((v: any) => v.variante)
    .filter(Boolean)

  const siguienteLetra =
    'BCDEFGHIJKLMNOPQRSTUVWXYZ'
      .split('')
      .find(l => !letrasUsadas.includes(l)) ?? 'B'

  return copiarCotizacion(cotizacionId, {
    version: original.version,
    variante: siguienteLetra,
  })
}

// ============================================================
// DUPLICAR COMO COTIZACIÓN INDEPENDIENTE
// ============================================================

export async function duplicarCotizacion(cotizacionId: string) {
  return copiarCotizacion(cotizacionId, { grupo_id: 'nuevo' })
}

// ============================================================
// ACTUALIZAR METADATOS
// ============================================================

export async function actualizarCotizacion(
  id: string,
  campos: Partial<Cotizacion>
) {
  const supabase = await createClient()
  const [antes] = await capturar(supabase, 'cotizaciones', { col: 'id', valor: id })
  const { error } = await supabase
    .from('cotizaciones')
    .update(campos)
    .eq('id', id)
  if (error) throw new Error(error.message)
  const [despues] = await capturar(supabase, 'cotizaciones', { col: 'id', valor: id })
  if (antes && despues) {
    await historial(supabase, id, `Editar cotización (${Object.keys(campos).join(', ')})`, [opUpdate('cotizaciones', [antes], [despues])])
  }
  revalidatePath(`/cotizaciones/${id}`)
}

// ============================================================
// ENVIAR AL CLIENTE
// ============================================================

export async function enviarCotizacion(id: string): Promise<string> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('cotizaciones')
    .update({
      estado: 'enviada',
      token: crypto.randomUUID(),
      fecha_envio: new Date().toISOString(),
    })
    .eq('id', id)
    .select('token')
    .single()

  if (error) throw new Error(error.message)
  revalidatePath(`/cotizaciones/${id}`)
  return data.token as string
}

// ============================================================
// CAMBIAR ESTADO (admin)
// ============================================================

export async function cambiarEstadoCotizacion(
  id: string,
  estado: string,
): Promise<{ ok?: boolean; error?: string }> {
  const supabase = await createClient()
  const campos: Record<string, unknown> = { estado }

  // Si se aprueba desde admin, registrar fecha de respuesta
  if (estado === 'aprobada') {
    campos.fecha_respuesta_cliente = new Date().toISOString()
  }

  // Si se envía desde aquí y no tiene token, generarlo
  if (estado === 'enviada') {
    const { data: current } = await supabase
      .from('cotizaciones')
      .select('token, fecha_envio')
      .eq('id', id)
      .single()
    if (!current?.token) {
      campos.token = crypto.randomUUID()
      campos.fecha_envio = new Date().toISOString()
    }
  }

  const { error } = await supabase
    .from('cotizaciones')
    .update(campos)
    .eq('id', id)

  if (error) return { error: error.message }
  revalidatePath(`/cotizaciones/${id}`)
  revalidatePath('/cotizaciones')
  return { ok: true }
}

// ============================================================
// RESPUESTA DEL CLIENTE (anon)
// ============================================================

export async function responderCotizacion(
  token: string,
  respuesta: 'aprobada' | 'rechazada',
  comentario?: string
) {
  const supabase = await createClient()
  // El filtro .eq('estado','enviada') hace la transición idempotente: una segunda
  // respuesta del cliente no afecta filas. Con .select() detectamos si REALMENTE
  // hubo transición — solo entonces auto-creamos el proyecto, evitando doble creación.
  const { data: actualizadas, error } = await supabase
    .from('cotizaciones')
    .update({
      estado: respuesta,
      comentario_cliente: comentario ?? null,
      fecha_respuesta_cliente: new Date().toISOString(),
    })
    .eq('token', token)
    .eq('estado', 'enviada')
    .select('id, nombre, cliente_id')

  if (error) throw new Error(error.message)
  revalidatePath(`/cotizacion/${token}`)

  // Solo si esta llamada fue la que efectuó la transición (1 fila actualizada).
  const cot = actualizadas?.[0]
  if (respuesta === 'aprobada' && cot) {
    // autoCrearProyectoDesdeAprobacion además verifica proyecto_id existente,
    // así que la creación de proyecto está doblemente protegida.
    await autoCrearProyectoDesdeAprobacion(cot.id, cot.nombre ?? 'Proyecto', cot.cliente_id ?? null)
  }
}

// ============================================================
// DEPARTAMENTOS
// ============================================================

export async function agregarDepartamento(
  cotizacion_id: string,
  nombre: string,
  orden: number
) {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('cotizacion_departamentos')
    .insert({ cotizacion_id, nombre, orden })
    .select()
    .single()
  if (error) throw new Error(error.message)
  await historial(supabase, cotizacion_id, `Agregar grupo ${corto(nombre)}`, [opInsert('cotizacion_departamentos', [data as Fila])])
  revalidatePath(`/cotizaciones/${cotizacion_id}`)
  return data
}

export async function actualizarDepartamento(
  id: string,
  cotizacion_id: string,
  campos: { nombre?: string; orden?: number; precio_manual?: number | null }
) {
  const supabase = await createClient()
  const [antes] = await capturar(supabase, 'cotizacion_departamentos', { col: 'id', valor: id })
  const { error } = await supabase
    .from('cotizacion_departamentos')
    .update(campos)
    .eq('id', id)
  if (error) throw new Error(error.message)
  const [despues] = await capturar(supabase, 'cotizacion_departamentos', { col: 'id', valor: id })
  if (antes && despues) {
    const que = 'precio_manual' in campos ? 'precio' : 'nombre' in campos ? 'nombre' : 'orden'
    await historial(supabase, cotizacion_id, `Editar ${que} del grupo ${corto(despues.nombre)}`, [opUpdate('cotizacion_departamentos', [antes], [despues])])
  }
  revalidatePath(`/cotizaciones/${cotizacion_id}`)
}

export async function eliminarDepartamento(
  id: string,
  cotizacion_id: string
) {
  const supabase = await createClient()
  // Se captura el árbol completo ANTES de borrar: el grupo, sus sub-grupos y
  // todos sus ítems (los directos y los de los sub-grupos).
  const [dep, sgs, items] = await Promise.all([
    capturar(supabase, 'cotizacion_departamentos', { col: 'id', valor: id }),
    capturar(supabase, 'cotizacion_subgrupos', { col: 'departamento_id', valor: id }),
    capturar(supabase, 'cotizacion_items', { col: 'departamento_id', valor: id }),
  ])
  const { error } = await supabase
    .from('cotizacion_departamentos')
    .delete()
    .eq('id', id)
  if (error) throw new Error(error.message)
  await historial(supabase, cotizacion_id, `Eliminar grupo ${corto(dep[0]?.nombre)} (${items.length} ítems)`, [
    opDelete([{ tabla: 'cotizacion_departamentos', filas: dep }, { tabla: 'cotizacion_subgrupos', filas: sgs }, { tabla: 'cotizacion_items', filas: items }]),
  ])
  revalidatePath(`/cotizaciones/${cotizacion_id}`)
}

// ============================================================
// SUB-GRUPOS
// ============================================================

export async function agregarSubgrupo(
  cotizacion_id: string,
  departamento_id: string,
  nombre: string,
  orden: number
) {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('cotizacion_subgrupos')
    .insert({ cotizacion_id, departamento_id, nombre, orden })
    .select()
    .single()
  if (error) throw new Error(error.message)
  await historial(supabase, cotizacion_id, `Agregar sub-grupo ${corto(nombre)}`, [opInsert('cotizacion_subgrupos', [data as Fila])])
  revalidatePath(`/cotizaciones/${cotizacion_id}`)
  return data
}

export async function actualizarSubgrupo(
  id: string,
  cotizacion_id: string,
  campos: { nombre?: string; orden?: number; precio_manual?: number | null }
) {
  const supabase = await createClient()
  const [antes] = await capturar(supabase, 'cotizacion_subgrupos', { col: 'id', valor: id })
  const { error } = await supabase
    .from('cotizacion_subgrupos')
    .update(campos)
    .eq('id', id)
  if (error) throw new Error(error.message)
  const [despues] = await capturar(supabase, 'cotizacion_subgrupos', { col: 'id', valor: id })
  if (antes && despues) {
    const que = 'precio_manual' in campos ? 'precio' : 'nombre' in campos ? 'nombre' : 'orden'
    await historial(supabase, cotizacion_id, `Editar ${que} del sub-grupo ${corto(despues.nombre)}`, [opUpdate('cotizacion_subgrupos', [antes], [despues])])
  }
  revalidatePath(`/cotizaciones/${cotizacion_id}`)
}

export async function eliminarSubgrupo(id: string, cotizacion_id: string) {
  const supabase = await createClient()
  const [sg, items] = await Promise.all([
    capturar(supabase, 'cotizacion_subgrupos', { col: 'id', valor: id }),
    capturar(supabase, 'cotizacion_items', { col: 'subgrupo_id', valor: id }),
  ])
  const { error } = await supabase
    .from('cotizacion_subgrupos')
    .delete()
    .eq('id', id)
  if (error) throw new Error(error.message)
  await historial(supabase, cotizacion_id, `Eliminar sub-grupo ${corto(sg[0]?.nombre)} (${items.length} ítems)`, [
    opDelete([{ tabla: 'cotizacion_subgrupos', filas: sg }, { tabla: 'cotizacion_items', filas: items }]),
  ])
  revalidatePath(`/cotizaciones/${cotizacion_id}`)
}

// ============================================================
// ÍTEMS
// ============================================================

export async function agregarItem(
  item: Omit<
    CotizacionItem,
    'id' | 'created_at' | 'subtotal_cliente' | 'costo_real' | 'margen'
  >
) {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('cotizacion_items')
    .insert(item)
    .select()
    .single()
  if (error) throw new Error(error.message)
  await historial(supabase, item.cotizacion_id, `Agregar ítem ${corto(item.nombre)}`, [opInsert('cotizacion_items', [data as Fila])])
  revalidatePath(`/cotizaciones/${item.cotizacion_id}`)
  return data
}

export async function actualizarItem(
  id: string,
  cotizacion_id: string,
  campos: Partial<CotizacionItem>
) {
  const supabase = await createClient()
  const [antes] = await capturar(supabase, 'cotizacion_items', { col: 'id', valor: id })
  const { error } = await supabase
    .from('cotizacion_items')
    .update(campos)
    .eq('id', id)
  if (error) throw new Error(error.message)
  const [despues] = await capturar(supabase, 'cotizacion_items', { col: 'id', valor: id })
  if (antes && despues) {
    const movido = 'departamento_id' in campos || 'subgrupo_id' in campos
    await historial(supabase, cotizacion_id, `${movido ? 'Mover' : 'Editar'} ítem ${corto(despues.nombre)}`, [opUpdate('cotizacion_items', [antes], [despues])])
  }
  revalidatePath(`/cotizaciones/${cotizacion_id}`)
}

export async function eliminarItem(id: string, cotizacion_id: string) {
  const supabase = await createClient()
  const fila = await capturar(supabase, 'cotizacion_items', { col: 'id', valor: id })
  const { error } = await supabase
    .from('cotizacion_items')
    .delete()
    .eq('id', id)
  if (error) throw new Error(error.message)
  await historial(supabase, cotizacion_id, `Eliminar ítem ${corto(fila[0]?.nombre)}`, [opDelete([{ tabla: 'cotizacion_items', filas: fila }])])
  revalidatePath(`/cotizaciones/${cotizacion_id}`)
}

export async function reordenarItems(
  cotizacion_id: string,
  items: Array<{ id: string; orden: number }>
) {
  const supabase = await createClient()

  // Updates individuales (Supabase JS no permite upsert masivo con distinto orden
  // por fila sin tocar el resto de columnas). Con allSettled reportamos cualquier
  // fallo en vez de dejar el orden inconsistente en silencio.
  const resultados = await Promise.allSettled(
    items.map(({ id, orden }) =>
      supabase
        .from('cotizacion_items')
        .update({ orden })
        .eq('id', id)
        .then(({ error }) => {
          if (error) throw new Error(error.message)
        })
    )
  )

  revalidatePath(`/cotizaciones/${cotizacion_id}`)

  const fallidos = resultados.filter((r) => r.status === 'rejected')
  if (fallidos.length > 0) {
    throw new Error(
      `No se pudo reordenar ${fallidos.length} de ${items.length} ítems. Recarga e intenta de nuevo.`
    )
  }
}

/**
 * Guarda el orden de los grupos, sub-grupos o ítems de una cotización.
 *
 * Recibe la lista YA renumerada (ver lib/orden.ts) y solo las filas que
 * cambiaron. Cada update va acotado a `cotizacion_id`: un id de otra cotización
 * no se toca aunque llegue en la lista.
 *
 * El orden es presentación pura —no entra en ningún total— así que se permite
 * en cualquier estado de la cotización, no solo en borrador.
 */
export async function reordenarNivel(
  cotizacion_id: string,
  nivel: 'departamento' | 'subgrupo' | 'item',
  filas: Array<{ id: string; orden: number }>,
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('No autenticado')

  const tabla =
    nivel === 'departamento' ? 'cotizacion_departamentos'
    : nivel === 'subgrupo' ? 'cotizacion_subgrupos'
    : nivel === 'item' ? 'cotizacion_items'
    : null
  if (!tabla) throw new Error('Nivel inválido')
  if (!Array.isArray(filas) || filas.length > 500) throw new Error('Lista inválida')
  for (const f of filas) {
    if (typeof f?.id !== 'string' || !Number.isInteger(f?.orden) || f.orden < 0) throw new Error('Lista inválida')
  }
  if (filas.length === 0) return

  const ids = filas.map(f => f.id)
  const antes = await capturar(supabase, tabla, { col: 'id', valor: ids })
  const resultados = await Promise.allSettled(
    filas.map(({ id, orden }) =>
      supabase.from(tabla).update({ orden }).eq('id', id).eq('cotizacion_id', cotizacion_id)
        .then(({ error }) => { if (error) throw new Error(error.message) }),
    ),
  )
  const despues = await capturar(supabase, tabla, { col: 'id', valor: ids })
  const nombreNivel = nivel === 'departamento' ? 'grupos' : nivel === 'subgrupo' ? 'sub-grupos' : 'ítems'
  await historial(supabase, cotizacion_id, `Reordenar ${nombreNivel}`, [opUpdate(tabla, antes, despues)])

  revalidatePath(`/cotizaciones/${cotizacion_id}`)

  const fallidos = resultados.filter(r => r.status === 'rejected')
  if (fallidos.length > 0) {
    throw new Error(`No se pudo guardar el orden de ${fallidos.length} de ${filas.length} elementos. Recarga e intenta de nuevo.`)
  }
}

/**
 * Elimina una cotización (esta versión/variante). Reversible con Ctrl+Z: el
 * árbol completo queda en el historial y se reinserta con los mismos ids.
 * Se niega si tiene rendiciones, gastos rendidos o rodajes colgando.
 */
export async function eliminarCotizacion(id: string): Promise<{ numero: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('No autenticado')
  const { data: self } = await supabase.from('profiles').select('rol').eq('id', user.id).single<{ rol: string }>()
  if (!self || !['admin', 'productor'].includes(self.rol)) throw new Error('Sin permisos para eliminar cotizaciones')

  const admin = createAdminClient()
  const bloqueos = await bloqueosCotizacion(admin, id)
  if (bloqueos.length > 0) throw new Error(`No se puede eliminar: ${bloqueos.join('; ')}.`)
  const arbol = await capturarArbolCotizacion(admin, id)
  if (!arbol) throw new Error('Cotización no encontrada')

  const fallo = await borrarCotizacion(admin, id, arbol)
  if (fallo) throw new Error(fallo)

  const etiqueta = `${arbol.numero ?? ''}${arbol.version > 1 ? ` v${arbol.version}` : ''}${arbol.variante ? ` ${arbol.variante}` : ''}`.trim()
  // Ruta del LISTADO, no de la cotización: la página ya no existe y Ctrl+Z se
  // hace desde /cotizaciones.
  await registrar(supabase, user.id, { ruta: '/cotizaciones', modulo: 'cotizaciones', descripcion: `Eliminar cotización ${etiqueta} (${arbol.items} ítems)`, ops: [arbol.op] })
  revalidatePath('/cotizaciones')
  return { numero: arbol.numero }
}

// ============================================================
// CLIENTES
// ============================================================

export async function crearCliente(formData: FormData) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('No autenticado')

  const { data, error } = await supabase
    .from('clientes')
    .insert({
      nombre: formData.get('nombre') as string,
      empresa: (formData.get('empresa') as string) || null,
      email: (formData.get('email') as string) || null,
      telefono: (formData.get('telefono') as string) || null,
      rut: (formData.get('rut') as string) || null,
      created_by: user.id,
    })
    .select()
    .single()

  if (error) throw new Error(error.message)
  revalidatePath('/cotizaciones')
  return data as Cliente
}

// ============================================================
// FACTURACIÓN — Módulo Financiero Fase 2
// ============================================================

export async function registrarFacturaCotizacion(
  id: string,
  campos: { fecha_factura_emitida: string; numero_factura: string }
): Promise<void> {
  const supabase = await createClient()
  const { error } = await supabase
    .from('cotizaciones')
    .update(campos)
    .eq('id', id)
  if (error) throw new Error(error.message)
  revalidatePath(`/cotizaciones/${id}`)
}

export async function registrarPagoCotizacion(
  id: string,
  fecha_pago_recibido: string
): Promise<void> {
  const supabase = await createClient()
  const { error } = await supabase
    .from('cotizaciones')
    .update({ fecha_pago_recibido })
    .eq('id', id)
  if (error) throw new Error(error.message)
  revalidatePath(`/cotizaciones/${id}`)
}
