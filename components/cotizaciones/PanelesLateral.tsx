'use client'

import { useState } from 'react'
import { actualizarCotizacion } from '@/app/actions/cotizaciones'
import type { Cotizacion } from '@/types'
import { encabezadoCotizacion } from '@/lib/cotizaciones-encabezado'
import { useCampoGuardado } from './useCampoGuardado'
import { leyendaVigencia, diasVigencia, VIGENCIA_DIAS_MAX } from '@/lib/cotizacion-vigencia'

// ─── ENCARGO PANEL ───────────────────────────────────────────────────────────

const NOTAS_SUGERIDAS = [
  'Se solicita orden de facturación con pago a 30 días para la entrega del material en alta calidad.',
  'Se entregará todo el material en baja calidad para las correcciones de montaje y postproducción (se considera una corrección por etapa).',
  'Se solicita una reunión de pre-producción para definir criterios y revisar referencias.',
  'Los precios no incluyen IVA.',
  'Los tiempos de entrega se acordarán en reunión de pre-producción.',
]

export function EncargoPanel({ cot, setCot }: { cot: Cotizacion; setCot: React.Dispatch<React.SetStateAction<Cotizacion>> }) {
  const [open, setOpen] = useState(true)
  const iCls = 'w-full bg-transparent border-b border-ch-border/40 text-ch-cream font-body text-xs px-0 py-1 focus:outline-none focus:border-ch-cream/60 transition-colors placeholder:text-ch-muted/40'
  const lCls = 'font-body text-[9px] text-ch-muted uppercase tracking-[0.3em] block mt-2 mb-0.5'

  async function save(field: 'solicita' | 'medios' | 'referencia' | 'descripcion', value: string) {
    await actualizarCotizacion(cot.id, { [field]: value || null } as any)
    setCot(c => ({ ...c, [field]: value || undefined }))
  }
  const solicita = useCampoGuardado(cot.solicita ?? '', v => save('solicita', v))
  const medios = useCampoGuardado(cot.medios ?? '', v => save('medios', v))
  const referencia = useCampoGuardado(cot.referencia ?? '', v => save('referencia', v))
  const descripcion = useCampoGuardado(cot.descripcion ?? '', v => save('descripcion', v))

  // Encabezado: CLIENTE (la marca) y AGENCIA (intermediaria, opcional), como texto
  // libre. Editar cualquiera suelta el vínculo formal heredado (típico al copiar
  // una cotización y reapuntarla). Las filas del modelo viejo (agencia en
  // cliente_*, marca en cliente_final) se normalizan en la primera edición.
  const enc = encabezadoCotizacion(cot)
  async function saveCliente(value: string) {
    const v = value.trim()
    const cambios: Record<string, unknown> = { cliente_nombre_libre: v || null, cliente_id: null, cliente_final: null }
    if (enc.modeloViejo && enc.agencia) { cambios.agencia_nombre_libre = enc.agencia; cambios.agencia_id = null }
    await actualizarCotizacion(cot.id, cambios as any)
    setCot(c => ({ ...c, ...cambios, cliente: undefined, agencia: undefined } as any))
  }
  async function saveAgencia(value: string) {
    const v = value.trim()
    const cambios: Record<string, unknown> = { agencia_nombre_libre: v || null, agencia_id: null }
    if (enc.modeloViejo) { cambios.cliente_nombre_libre = enc.cliente; cambios.cliente_id = null; cambios.cliente_final = null }
    await actualizarCotizacion(cot.id, cambios as any)
    setCot(c => ({ ...c, ...cambios, cliente: undefined, agencia: undefined } as any))
  }

  return (
    <div>
      <button onClick={() => setOpen(o => !o)} className="w-full flex items-center justify-between mb-2 ch-press">
        <span className="font-body text-[10px] uppercase tracking-wider text-ch-muted">Encargo</span>
        <span className="text-ch-muted/40 text-xs">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div>
          <label className={lCls}>Solicita</label>
          <input {...solicita.campo}
            placeholder="Nombre o contacto" className={iCls} />

          <label className={lCls}>Cliente</label>
          <input key={`c-${enc.cliente ?? ''}`}
            defaultValue={enc.cliente ?? ''}
            onBlur={e => { if (e.target.value.trim() !== (enc.cliente ?? '')) saveCliente(e.target.value) }}
            placeholder="Marca o cliente final" className={iCls} />

          <label className={lCls}>Agencia <span className="normal-case tracking-normal text-ch-muted/60">(si hay intermediario)</span></label>
          <input key={`a-${enc.agencia ?? ''}`}
            defaultValue={enc.agencia ?? ''}
            onBlur={e => { if (e.target.value.trim() !== (enc.agencia ?? '')) saveAgencia(e.target.value) }}
            placeholder="Agencia o productora que intermedia" className={iCls} />

          <label className={lCls}>Medios</label>
          <input {...medios.campo}
            placeholder="Digitales, TV, Cine…" className={iCls} />

          <label className={lCls}>Referencia</label>
          <input {...referencia.campo}
            placeholder="Briefing, link, documento…" className={iCls} />

          <label className={lCls}>Descripción</label>
          <textarea {...descripcion.campo}
            rows={2} placeholder="Descripción del proyecto…"
            className={`${iCls} resize-none`} />
        </div>
      )}
    </div>
  )
}

// ─── NOTAS PANEL ─────────────────────────────────────────────────────────────

export function NotasPanel({ cot, setCot }: { cot: Cotizacion; setCot: React.Dispatch<React.SetStateAction<Cotizacion>> }) {
  const [open, setOpen] = useState(false)
  const { texto, confirmar, campo } = useCampoGuardado(cot.notas_cliente ?? '', async val => {
    await actualizarCotizacion(cot.id, { notas_cliente: val || null } as any)
    setCot(c => ({ ...c, notas_cliente: val || undefined }))
  })

  function agregarSugerida(nota: string) {
    const nuevo = texto ? `${texto.trimEnd()}\n${nota}` : nota
    void confirmar(nuevo)
  }

  return (
    <div>
      <button onClick={() => setOpen(o => !o)} className="w-full flex items-center justify-between mb-2 ch-press">
        <span className="font-body text-[10px] uppercase tracking-wider text-ch-muted">
          Notas al cliente {texto && <span className="text-ch-cream/40 normal-case tracking-normal">·</span>}
        </span>
        <span className="text-ch-muted/40 text-xs">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="space-y-2">
          <textarea
            {...campo}
            rows={4}
            placeholder="Condiciones, aclaraciones…"
            className="w-full bg-transparent border border-ch-border/40 text-ch-cream font-body text-xs px-2 py-1.5 focus:outline-none focus:border-ch-cream/60 transition-colors placeholder:text-ch-muted/40 resize-none"
          />
          <VigenciaCampos cot={cot} setCot={setCot} />
          <div>
            <p className="font-body text-[9px] text-ch-muted/60 uppercase tracking-[0.3em] mb-1.5">Agregar sugerida</p>
            <div className="space-y-1">
              {NOTAS_SUGERIDAS.map((n, i) => (
                <button key={i} onClick={() => agregarSugerida(n)}
                  className="w-full text-left font-body text-[10px] text-ch-muted/60 hover:text-ch-muted leading-snug px-1 py-0.5 hover:bg-white/5 transition-colors rounded ch-press">
                  + {n.slice(0, 55)}…
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// Vigencia (lib/cotizacion-vigencia.ts): la última línea de NOTAS en el PDF y
// en la vista del cliente. Días hábiles (15 por defecto) o una condición propia
// que reemplaza la leyenda. Guarda con actualizarCotizacion (Ctrl+Z incluido).
function VigenciaCampos({ cot, setCot }: { cot: Cotizacion; setCot: React.Dispatch<React.SetStateAction<Cotizacion>> }) {
  async function guardar(campos: Partial<Cotizacion>) {
    await actualizarCotizacion(cot.id, campos)
    setCot(c => ({ ...c, ...campos }))
  }
  const diasActual = String(diasVigencia(cot.vigencia_dias_habiles))
  const dias = useCampoGuardado(
    diasActual,
    v => guardar({ vigencia_dias_habiles: Number(v) }),
    v => {
      const n = Number(v)
      return Number.isInteger(n) && n >= 1 && n <= VIGENCIA_DIAS_MAX ? String(n) : diasActual
    },
  )
  const condicion = useCampoGuardado(cot.vigencia_texto ?? '', v => guardar({ vigencia_texto: v || null }), v => v.trim())
  const texto = condicion.texto

  const leyenda = leyendaVigencia(cot)

  return (
    <div className="border-t border-ch-border/30 pt-2 space-y-1.5">
      <p className="font-body text-[9px] text-ch-muted/60 uppercase tracking-[0.3em]">Vigencia</p>
      <div className={`flex items-center gap-2 ${texto.trim() ? 'opacity-40' : ''}`}>
        <input
          type="number"
          min={1}
          max={VIGENCIA_DIAS_MAX}
          {...dias.campo}
          className="w-14 bg-transparent border border-ch-border/40 text-ch-cream font-body text-xs px-2 py-1 focus:outline-none focus:border-ch-cream/60"
        />
        <span className="font-body text-[10px] text-ch-muted">días hábiles desde la emisión</span>
      </div>
      <input
        {...condicion.campo}
        placeholder="Condición propia (reemplaza la leyenda)…"
        className="w-full bg-transparent border border-ch-border/40 text-ch-cream font-body text-xs px-2 py-1 focus:outline-none focus:border-ch-cream/60 placeholder:text-ch-muted/40"
      />
      <p className="font-body text-[10px] text-ch-subtle leading-snug">
        {leyenda ?? 'Aprobada / en producción / cerrada: no se muestra vigencia.'}
      </p>
    </div>
  )
}
