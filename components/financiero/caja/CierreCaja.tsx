'use client'

// Cierre mensual: el saldo que se apuntó al cerrar el mes, contra lo registrado.

import { useState } from 'react'
import { cerrarPeriodoCaja, upsertAperturaCaja } from '@/app/actions/financiero'
import type { CierreMesAnterior, DatosCierre } from '@/app/actions/financiero'
import { formatCLP } from '@/lib/cotizaciones-calc'
import { momento } from '@/lib/momentos'
import { toastError } from '@/lib/toast'
import { nombreMes } from '@/lib/caja'

export default function CierreCaja({ datos, puedeEditar }: { datos: DatosCierre; puedeEditar: boolean }) {
  const [cierre, setCierre] = useState<CierreMesAnterior>(datos.cierre_anterior)
  const [cierreInput, setCierreInput] = useState(String(cierre.saldo_cierre_real ?? ''))
  const [cierreNotas, setCierreNotas] = useState(cierre.notas_cierre ?? '')
  const [guardandoCierre, setGuardandoCierre] = useState(false)

  const guardarCierre = async () => {
    const val = Number(cierreInput.replace(/\./g, '').replace(',', '.'))
    if (isNaN(val)) return
    setGuardandoCierre(true)
    try {
      await cerrarPeriodoCaja(cierre.periodo, val, cierreNotas)
      // Cerrar un periodo de caja sí es un hito: pasa una vez al mes.
      momento('hito.alcanzado', { mensaje: `Periodo ${cierre.periodo} cerrado` })
      setCierre(prev => ({ ...prev, cerrado: true, saldo_cierre_real: val, notas_cierre: cierreNotas }))
    } catch (e) {
      toastError(e instanceof Error ? e.message : 'Error al guardar cierre')
    } finally {
      setGuardandoCierre(false)
    }
  }

  // El saldo de apertura de este mes es el punto de partida de su cierre.
  const [apertura, setApertura] = useState(String(datos.saldo_apertura))
  const guardarApertura = async () => {
    const val = Number(apertura.replace(/\./g, '').replace(',', '.'))
    if (!Number.isFinite(val)) return toastError('El saldo de apertura no es un número')
    try {
      await upsertAperturaCaja(datos.periodo_actual, val)
      momento('guardado', { mensaje: `Apertura de ${nombreMes(datos.periodo_actual)} guardada` })
    } catch (e) {
      toastError(e instanceof Error ? e.message : 'Error al guardar la apertura')
    }
  }

  return (
    <section className="border border-ch-border/40 p-5 space-y-4">
      <div className="flex items-center justify-between">
        <p className="font-body text-[9px] tracking-[0.45em] uppercase text-ch-muted">
          Cierre · {nombreMes(cierre.periodo)}
        </p>
        {cierre.cerrado && (
          <span className="font-body text-[9px] px-2 py-0.5 border border-ch-green/40 text-ch-green">
            Cerrado
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <div>
          <p className="font-body text-[9px] text-ch-muted mb-0.5">Saldo apertura</p>
          <p className="font-mono text-sm text-ch-cream">{formatCLP(cierre.saldo_apertura)}</p>
        </div>
        <div>
          <p className="font-body text-[9px] text-ch-muted mb-0.5">Saldo calculado</p>
          <p className="font-mono text-sm text-ch-cream">{formatCLP(cierre.saldo_calculado)}</p>
          <p className="font-body text-[9px] text-ch-muted/60">apertura + movs. manuales</p>
        </div>
        {cierre.cerrado && cierre.saldo_cierre_real !== null && (
          <div>
            <p className="font-body text-[9px] text-ch-muted mb-0.5">Saldo real ingresado</p>
            <p className="font-mono text-sm text-ch-cream">{formatCLP(cierre.saldo_cierre_real)}</p>
          </div>
        )}
      </div>

      {cierre.cerrado ? (
        <CierreResumen cierre={cierre} />
      ) : !puedeEditar ? null : (
        <CierreForm
          cierreInput={cierreInput}
          setCierreInput={setCierreInput}
          cierreNotas={cierreNotas}
          setCierreNotas={setCierreNotas}
          onGuardar={guardarCierre}
          guardando={guardandoCierre}
        />
      )}

      {puedeEditar && (
        <div className="flex items-end gap-3 flex-wrap pt-3 border-t border-ch-border/30">
          <label className="block">
            <span className="font-body text-[9px] text-ch-muted uppercase tracking-[0.3em] block mb-1">Apertura de {nombreMes(datos.periodo_actual)}</span>
            <input type="text" inputMode="numeric" value={apertura} onChange={e => setApertura(e.target.value)} className="input-ch w-44 font-mono" />
          </label>
          <button onClick={guardarApertura}
            className="font-body text-[10px] tracking-[0.35em] uppercase px-5 py-2 border border-ch-border text-ch-muted hover:text-ch-cream transition-colors ch-press">
            Guardar apertura
          </button>
        </div>
      )}
    </section>
  )
}

// ─── CierreForm ───────────────────────────────────────────────────────────────

function CierreForm({ cierreInput, setCierreInput, cierreNotas, setCierreNotas, onGuardar, guardando }: {
  cierreInput: string
  setCierreInput: (v: string) => void
  cierreNotas: string
  setCierreNotas: (v: string) => void
  onGuardar: () => void
  guardando: boolean
}) {
  const valido = Number(cierreInput.replace(/\./g, '').replace(',', '.')) >= 0

  return (
    <div className="space-y-3 pt-2 border-t border-ch-border/30">
      <p className="font-body text-[10px] text-ch-muted">
        Ingresa el saldo real en caja al cierre del período para dejar registro de desbalances.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="font-body text-[9px] text-ch-muted uppercase tracking-[0.3em] block mb-1">
            Saldo real al cierre
          </label>
          <input type="text" inputMode="numeric" value={cierreInput}
            onChange={e => setCierreInput(e.target.value)}
            placeholder="0" className="input-ch w-full font-mono" />
        </div>
        <div>
          <label className="font-body text-[9px] text-ch-muted uppercase tracking-[0.3em] block mb-1">
            Notas (opcional)
          </label>
          <input type="text" value={cierreNotas}
            onChange={e => setCierreNotas(e.target.value)}
            placeholder="Ej: Diferencia por gastos sin comprobante"
            className="input-ch w-full" />
        </div>
      </div>
      <button onClick={onGuardar} disabled={!valido || guardando}
        className="font-body text-[10px] tracking-[0.35em] uppercase px-5 py-2 border border-ch-border text-ch-muted hover:text-ch-cream transition-colors disabled:opacity-50 ch-press">
        {guardando ? 'Guardando...' : 'Cerrar período'}
      </button>
    </div>
  )
}

// ─── CierreResumen ────────────────────────────────────────────────────────────

function CierreResumen({ cierre }: { cierre: CierreMesAnterior }) {
  if (cierre.saldo_cierre_real === null) return null
  const desbalance = cierre.saldo_cierre_real - cierre.saldo_calculado
  const hayDesbalance = desbalance !== 0

  return (
    <div className="space-y-2 pt-2 border-t border-ch-border/30">
      <div className="flex items-center gap-4 flex-wrap">
        <div>
          <p className="font-body text-[9px] text-ch-muted mb-0.5">Desbalance</p>
          <p className={`font-mono text-sm ${hayDesbalance ? (desbalance > 0 ? 'text-ch-green' : 'text-red-400') : 'text-ch-cream'}`}>
            {desbalance >= 0 ? '+' : ''}{formatCLP(desbalance)}
          </p>
        </div>
        {!hayDesbalance && (
          <span className="font-body text-[9px] px-2 py-0.5 border border-ch-green/30 text-ch-green">
            Sin desbalance ✓
          </span>
        )}
      </div>
      {cierre.notas_cierre && (
        <p className="font-body text-[10px] text-ch-muted italic">{cierre.notas_cierre}</p>
      )}
    </div>
  )
}
