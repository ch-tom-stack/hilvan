'use client'

// Sección "Decisiones": lo que Tomás y Natalia ya resolvieron sobre este
// proyecto o esta persona. Las vigentes a la vista, el historial plegado. No se
// edita: se reemplaza. A quien no participa de la bitácora no se le muestra.

import { useCallback, useEffect, useState } from 'react'
import { toastError, toastOk } from '@/lib/toast'
import { formatCLP } from '@/lib/cotizaciones-calc'
import { parseFechaLocal } from '@/lib/fechas'
import { useConfirm } from '@/components/ui/useConfirm'
import { EVENTO_HISTORIAL } from '@/components/ui/AtajosGlobales'
import { DECISION_MAX, ETIQUETA_FUENTE, FUENTES, TEMA_MAX, type Decision } from '@/lib/decisiones'
import {
  agregarDecision, borrarDecision, cambiarDecision, listarDecisiones,
  type Ambito, type DatosDecision, type SeccionDecisiones as Datos,
} from '@/app/actions/decisiones'

const fecha = (s: string) => parseFechaLocal(s).toLocaleDateString('es-CL')
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' })
const vacio = (yo: string): DatosDecision => ({
  decidida_por: yo, tema: '', decision: '', fecha: hoy(), fuente: 'otra', fuente_ref: '', monto: '', colaborador_id: '', numero: '',
})

const lCls = 'font-body text-[9px] text-ch-muted uppercase tracking-[0.3em] block mb-1'
const accion = 'font-body text-[9px] text-ch-subtle hover:text-ch-cream uppercase tracking-[0.2em] disabled:opacity-40'

export default function SeccionDecisiones({ tipo, id }: Ambito) {
  const [datos, setDatos] = useState<Datos | null>(null)
  const [form, setForm] = useState<DatosDecision | null>(null)
  const [reemplaza, setReemplaza] = useState<Decision | null>(null)
  const [verHistorial, setVerHistorial] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const { confirm, ConfirmDialog } = useConfirm()

  const cargar = useCallback(async () => {
    try {
      const r = await listarDecisiones({ tipo, id })
      if (r.ok) setDatos(r.datos)
      else toastError(`Decisiones: ${r.error}`)
    } catch {
      toastError('No se pudieron cargar las decisiones')
    }
  }, [tipo, id])

  useEffect(() => {
    cargar()
    const recargar = () => { cargar() }
    window.addEventListener(EVENTO_HISTORIAL, recargar)
    return () => window.removeEventListener(EVENTO_HISTORIAL, recargar)
  }, [cargar])

  if (!datos) return null

  const set = (campo: keyof DatosDecision, valor: string) => setForm(f => (f ? { ...f, [campo]: valor } : f))
  const cerrar = () => { setForm(null); setReemplaza(null) }
  const nombre = (clave: string) => datos.personas.find(p => p.clave === clave)?.nombre ?? clave

  async function correr(fn: () => Promise<{ ok: true } | { ok: false; error: string }>, listo: string) {
    setOcupado(true)
    try {
      const r = await fn()
      if (!r.ok) { toastError(r.error); return }
      toastOk(listo)
      cerrar()
      await cargar()
    } catch {
      toastError('No se pudo guardar')
    } finally {
      setOcupado(false)
    }
  }

  function guardar() {
    if (!form) return
    if (reemplaza) correr(() => cambiarDecision({ tipo, id }, reemplaza.id, form), 'Decisión reemplazada')
    else correr(() => agregarDecision({ tipo, id }, form), 'Decisión agregada')
  }

  async function borrar(d: Decision) {
    const aviso = d.estado === 'anulada' ? '' : ' Si había reemplazado a otra, esa toma su lugar.'
    if (!await confirm(`¿Borrar para siempre la decisión «${d.tema}»? No se puede deshacer.${aviso}`)) return
    correr(() => borrarDecision({ tipo, id }, d.id), 'Decisión borrada')
  }

  const pie = (d: Decision) => [
    fecha(d.fecha),
    nombre(d.decidida_por),
    ETIQUETA_FUENTE[d.fuente] + (d.fuente_ref ? ` (${d.fuente_ref})` : ''),
    d.monto !== null ? formatCLP(Number(d.monto)) : null,
    tipo !== 'cotizacion' ? d.numero : null,
    d.entidad_tipo && d.entidad_tipo !== tipo ? d.entidad_nombre : null,
    d.registrada_por !== nombre(d.decidida_por) ? `registró ${d.registrada_por}` : null,
  ].filter(Boolean).join(' · ')

  return (
    <div className="border border-ch-border p-4 space-y-3">
      {ConfirmDialog}
      <div className="flex items-center justify-between gap-2">
        <p className="font-body text-[9px] tracking-[0.4em] uppercase text-ch-muted">
          Decisiones {datos.vigentes.length > 0 && <span className="text-ch-cream/60">{datos.vigentes.length}</span>}
        </p>
        {!form && (
          <button onClick={() => setForm(vacio(datos.yo))} className="font-body text-[9px] tracking-[0.3em] uppercase text-ch-muted hover:text-ch-cream ch-press">
            + Agregar
          </button>
        )}
      </div>

      {datos.vigentes.length === 0 && !form && <p className="font-body text-xs text-ch-subtle">Sin decisiones registradas.</p>}

      {datos.vigentes.map(d => (
        <div key={d.id} className="border-l-2 border-ch-green/60 pl-3">
          <p className="font-body text-sm text-ch-cream">{d.tema}</p>
          <p className="font-body text-xs text-ch-cream/80 whitespace-pre-wrap mt-0.5">{d.decision}</p>
          <div className="flex items-baseline justify-between gap-3 mt-1 flex-wrap">
            <span className="font-body text-[10px] text-ch-muted">{pie(d)}</span>
            <span className="flex gap-3 shrink-0">
              <button disabled={ocupado} className={accion}
                onClick={() => { setReemplaza(d); setForm({ ...vacio(datos.yo), tema: d.tema }) }}>reemplazar</button>
              {datos.puede_borrar && <button disabled={ocupado} onClick={() => borrar(d)} className={accion}>borrar</button>}
            </span>
          </div>
        </div>
      ))}

      {form && (
        <div className="space-y-3 border border-ch-border/60 rounded-[2px] p-3">
          {reemplaza && (
            <p className="font-body text-[10px] text-ch-muted">Reemplaza a: «{reemplaza.decision}». La anterior queda en el historial.</p>
          )}
          <div>
            <label htmlFor="dec-tema" className={lCls}>Tema *</label>
            <input id="dec-tema" maxLength={TEMA_MAX} value={form.tema} onChange={e => set('tema', e.target.value)} className="input-ch w-full text-sm" placeholder="Una línea" />
          </div>
          <div>
            <label htmlFor="dec-texto" className={lCls}>Decisión *</label>
            <textarea id="dec-texto" rows={3} maxLength={DECISION_MAX} value={form.decision} onChange={e => set('decision', e.target.value)} className="input-ch w-full text-sm resize-none" />
          </div>
          <div className="flex gap-2 flex-wrap">
            <div className="w-[130px]">
              <label htmlFor="dec-quien" className={lCls}>Decidió</label>
              <select id="dec-quien" value={form.decidida_por} onChange={e => set('decidida_por', e.target.value)} className="input-ch w-full text-sm">
                {datos.personas.map(p => <option key={p.clave} value={p.clave}>{p.nombre}</option>)}
              </select>
            </div>
            <div className="w-[150px]">
              <label htmlFor="dec-fecha" className={lCls}>Fecha</label>
              <input id="dec-fecha" type="date" max={hoy()} value={form.fecha} onChange={e => set('fecha', e.target.value)} className="input-ch w-full text-sm" />
            </div>
            <div className="w-[130px]">
              <label htmlFor="dec-fuente" className={lCls}>Fuente</label>
              <select id="dec-fuente" value={form.fuente} onChange={e => set('fuente', e.target.value)} className="input-ch w-full text-sm">
                {FUENTES.map(f => <option key={f} value={f}>{ETIQUETA_FUENTE[f]}</option>)}
              </select>
            </div>
            <div className="flex-1 min-w-[140px]">
              <label htmlFor="dec-ref" className={lCls}>Referencia</label>
              <input id="dec-ref" value={form.fuente_ref} onChange={e => set('fuente_ref', e.target.value)} className="input-ch w-full text-sm" placeholder="Opcional" />
            </div>
            <div className="w-[130px]">
              <label htmlFor="dec-monto" className={lCls}>Monto</label>
              <input id="dec-monto" type="number" value={form.monto} onChange={e => set('monto', e.target.value)} className="input-ch w-full text-sm" placeholder="Opcional" />
            </div>
            {tipo === 'cotizacion' && !reemplaza && (
              <div className="w-[190px]">
                <label htmlFor="dec-colab" className={lCls}>Sobre quién</label>
                <select id="dec-colab" value={form.colaborador_id} onChange={e => set('colaborador_id', e.target.value)} className="input-ch w-full text-sm">
                  <option value="">Nadie en particular</option>
                  {datos.colaboradores.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                </select>
              </div>
            )}
            {tipo === 'colaborador' && !reemplaza && (
              <div className="w-[150px]">
                <label htmlFor="dec-numero" className={lCls}>Cotización</label>
                <input id="dec-numero" value={form.numero} onChange={e => set('numero', e.target.value)} className="input-ch w-full text-sm" placeholder="CH-2026-136" />
              </div>
            )}
          </div>
          <div className="flex gap-2">
            <button disabled={ocupado || !form.tema.trim() || !form.decision.trim()} onClick={guardar}
              className="border border-ch-green/60 text-ch-green hover:bg-ch-green/10 font-body text-[9px] tracking-[0.3em] uppercase px-3 py-1.5 disabled:opacity-40 ch-press">
              {ocupado ? 'Guardando…' : reemplaza ? 'Reemplazar' : 'Agregar'}
            </button>
            <button disabled={ocupado} onClick={cerrar} className="text-ch-subtle hover:text-ch-cream font-body text-[9px] tracking-[0.3em] uppercase px-2 py-1.5">
              Cancelar
            </button>
          </div>
        </div>
      )}

      {datos.historial.length > 0 && (
        <div className="border-t border-ch-border/40 pt-2">
          <button onClick={() => setVerHistorial(v => !v)} aria-expanded={verHistorial} className="font-body text-[9px] tracking-[0.3em] uppercase text-ch-subtle hover:text-ch-cream">
            Historial {datos.historial.length} {verHistorial ? '▲' : '▼'}
          </button>
          {verHistorial && (
            <ul className="space-y-2 mt-2">
              {datos.historial.map(d => {
                const por = d.reemplazada_por ? [...datos.vigentes, ...datos.historial].find(x => x.id === d.reemplazada_por) : null
                return (
                  <li key={d.id} className="border-l-2 border-ch-border pl-3">
                    <p className="font-body text-xs text-ch-muted">{d.tema} — <span className="whitespace-pre-wrap">{d.decision}</span></p>
                    <div className="flex items-baseline justify-between gap-3 flex-wrap">
                      <span className="font-body text-[10px] text-ch-subtle">
                        {d.estado === 'anulada' ? 'Anulada' : `Reemplazada${por ? ` el ${fecha(por.fecha)}` : ''}`} · {pie(d)}
                      </span>
                      {datos.puede_borrar && <button disabled={ocupado} onClick={() => borrar(d)} className={accion}>borrar</button>}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
