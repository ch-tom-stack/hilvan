'use client'

// Un movimiento por venir: la fila y, al tocarla, de dónde sale y qué se puede
// hacer. "Probar" solo mueve la fecha en el escenario; "Guardar" la deja fija
// para todos. Ninguno de los dos toca la factura ni el gasto.

import { useState } from 'react'
import { ETIQUETA_CATEGORIA, ETIQUETA_ESTADO, fechaLarga, plata, type Estado, type Item } from '@/lib/caja'

const ESTILO_ESTADO: Record<Estado, string> = {
  confirmado: 'border-ch-green/40 text-ch-green',
  estimado: 'border-ch-border text-ch-muted',
  por_confirmar: 'border-ch-gold/40 text-ch-gold',
}
const BOTON = 'font-body text-[10px] px-3 py-2 border border-ch-border text-ch-muted hover:text-ch-cream transition-colors disabled:opacity-40 ch-press'
const ETIQ = 'font-body text-[9px] text-ch-muted uppercase tracking-[0.25em] block mb-1'

export interface AccionesMovimiento {
  hoy: string
  puedeEditar: boolean
  guardando: boolean
  probar: (clave: string, fecha: string | null) => void
  excluir: (clave: string) => void
  fijarFecha: (i: Item, fecha: string | null, dichoPor: string) => void
  fijarMonto: (i: Item, monto: string) => void
  resolver: (i: Item, fecha: string) => void
  editarManual: (id: string) => void
}

export default function DetalleMovimiento({ item: i, abierto, alternar, movida, excluida, a }: { item: Item; abierto: boolean; alternar: () => void; movida: boolean; excluida: boolean; a: AccionesMovimiento }) {
  const entra = i.tipo === 'entrada'
  return (
    <div className="border-t border-ch-border/20 first:border-t-0">
      <button onClick={alternar} aria-expanded={abierto} className="w-full text-left px-4 py-2.5 flex items-start gap-3 hover:bg-ch-surface/40 transition-colors">
        <span className="font-body text-[11px] text-ch-muted w-12 shrink-0 tabular-nums pt-px">{i.fecha ? `${Number(i.fecha.slice(8))}/${Number(i.fecha.slice(5, 7))}` : 's/f'}</span>
        <span className="flex-1 min-w-0">
          <span className={`font-body text-xs text-ch-cream block ${excluida ? 'line-through opacity-60' : ''}`}>{i.concepto}</span>
          <span className="font-body text-[10px] text-ch-muted block">{[i.numero, i.documento, ETIQUETA_CATEGORIA[i.categoria]].filter(Boolean).join(', ')}</span>
        </span>
        {(movida || excluida) && <span className="font-body text-[10px] text-ch-gold shrink-0 pt-px">{excluida ? 'fuera' : 'movida'}</span>}
        {!!i.avisos.length && <span className="font-body text-[11px] text-ch-gold shrink-0" title={i.avisos.join('. ')} aria-label="Tiene avisos">!</span>}
        <span className={`hidden sm:inline font-body text-[9px] px-1.5 py-0.5 border shrink-0 ${ESTILO_ESTADO[i.estado]}`}>{ETIQUETA_ESTADO[i.estado]}</span>
        <span className={`font-mono text-xs w-28 text-right shrink-0 tabular-nums ${entra ? 'text-ch-green' : 'text-ch-cream'}`}>{entra ? '+' : '−'}{plata(i.monto)}</span>
      </button>
      {abierto && <Detalle i={i} a={a} movida={movida} excluida={excluida} />}
    </div>
  )
}

function Detalle({ i, a, movida, excluida }: { i: Item; a: AccionesMovimiento; movida: boolean; excluida: boolean }) {
  const [fecha, setFecha] = useState(i.fecha ?? '')
  const [quien, setQuien] = useState(i.dicho_por ?? '')
  const [monto, setMonto] = useState(i.monto.toLocaleString('es-CL'))
  const [pagado, setPagado] = useState(a.hoy)
  const manual = i.clave.startsWith('manual:') ? i.clave.split(':')[1] : null
  // Solo lo que no tiene otro lugar donde cerrarse: lo demás se cierra conciliando.
  const cerrable = !!i.recurrente || i.categoria === 'factoring' || (!!manual && i.clave.split(':').length === 3)
  const datos: [string, string | null][] = [['Estado', ETIQUETA_ESTADO[i.estado]], ['Contraparte', i.contraparte], ['Proyecto', [i.numero, i.proyecto].filter(Boolean).join(' · ') || null], ['Documento', i.documento], ['Por qué esa fecha', i.motivo], ['Lo dijo', i.dicho_por], ['Nota', i.nota]]
  return (
    <div className="px-4 sm:pl-[76px] pb-5 pt-1 space-y-4">
      <dl className="grid sm:grid-cols-2 gap-x-8 gap-y-1.5">
        {datos.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="flex gap-2 font-body text-[11px]"><dt className="text-ch-muted shrink-0">{k}:</dt><dd className="text-ch-cream">{v}</dd></div>
        ))}
      </dl>
      {!!i.detalle.length && (
        <ul className="max-w-sm space-y-1">
          {i.detalle.map(d => <li key={d.concepto} className="flex justify-between gap-4 font-body text-[11px] text-ch-muted"><span>{d.concepto}</span><span className="font-mono tabular-nums">{plata(d.monto)}</span></li>)}
        </ul>
      )}
      {!!i.avisos.length && <ul className="space-y-1">{i.avisos.map(x => <li key={x} className="font-body text-[11px] text-ch-gold">{x}.</li>)}</ul>}
      {!!i.decisiones?.length && (
        <div className="space-y-1">
          <p className={ETIQ}>Ya se decidió</p>
          {i.decisiones.map(d => <p key={d.id} className="font-body text-[11px] text-ch-cream"><span className="text-ch-muted">{d.tema}{d.fecha ? ` (${fechaLarga(d.fecha)})` : ''}: </span>{d.decision}</p>)}
        </div>
      )}

      {i.depende_de ? <p className="font-body text-[11px] text-ch-muted">Sigue a su factura: si la sacas del escenario, esto también sale.</p> : (
        <div className="space-y-3">
          <div className="flex items-end gap-2 flex-wrap">
            <label><span className={ETIQ}>Mover a</span><input type="date" min={a.hoy} value={fecha} onChange={e => setFecha(e.target.value)} className="input-ch" /></label>
            <button className={BOTON} disabled={!fecha || fecha < a.hoy} onClick={() => a.probar(i.clave, fecha)}>Probar en escenario</button>
            <button className={BOTON} onClick={() => a.excluir(i.clave)}>{excluida ? 'Volver a contar' : 'Sacar del escenario'}</button>
            {movida && <button className={BOTON} onClick={() => a.probar(i.clave, null)}>Volver a su fecha</button>}
          </div>
          {a.puedeEditar && (
            <div className="flex items-end gap-2 flex-wrap">
              <label><span className={ETIQ}>Quién dijo la fecha</span><input value={quien} onChange={e => setQuien(e.target.value)} placeholder="Ej: Natalia, por correo" className="input-ch w-52" /></label>
              <button className={BOTON} disabled={a.guardando || !fecha || fecha < a.hoy || !quien.trim()} onClick={() => a.fijarFecha(i, fecha, quien)}>Guardar esta fecha</button>
              {i.motivo.startsWith('Comprometida') && <button className={BOTON} disabled={a.guardando} onClick={() => a.fijarFecha(i, null, '')}>Quitar la comprometida</button>}
            </div>
          )}
          {a.puedeEditar && i.recurrente && (
            <div className="flex items-end gap-2 flex-wrap">
              <label><span className={ETIQ}>Monto de este mes</span><input inputMode="numeric" value={monto} onChange={e => setMonto(e.target.value)} className="input-ch w-36 font-mono" /></label>
              <button className={BOTON} disabled={a.guardando} onClick={() => a.fijarMonto(i, monto)}>Reemplazar el monto</button>
            </div>
          )}
          {a.puedeEditar && cerrable && (
            <div className="flex items-end gap-2 flex-wrap">
              <label><span className={ETIQ}>{i.tipo === 'entrada' ? 'Recibido el' : 'Pagado el'}</span><input type="date" max={a.hoy} value={pagado} onChange={e => setPagado(e.target.value)} className="input-ch" /></label>
              <button className={BOTON} disabled={a.guardando || !pagado} onClick={() => a.resolver(i, pagado)}>{i.tipo === 'entrada' ? 'Marcar como recibido' : 'Marcar como pagado'}</button>
            </div>
          )}
          {a.puedeEditar && manual && <button className={BOTON} onClick={() => a.editarManual(manual)}>Editar el movimiento</button>}
        </div>
      )}
    </div>
  )
}
