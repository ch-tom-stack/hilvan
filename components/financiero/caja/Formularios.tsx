'use client'

// Movimiento sin documento y saldo de una cuenta.

import { useState } from 'react'
import { CUENTAS, ETIQUETA_ESTADO, ESTADOS, type Caja, type Cuenta, type Manual } from '@/lib/caja'
import type { PedidoManual } from '@/lib/caja-escribir'

const ETIQ = 'font-body text-[9px] text-ch-muted uppercase tracking-[0.25em] block mb-1'
const PRINCIPAL = 'font-body text-[10px] tracking-[0.3em] uppercase px-5 py-2 bg-ch-green hover:bg-ch-green-light text-ch-black transition-colors disabled:opacity-50 ch-press'
const SECUNDARIO = 'font-body text-[10px] text-ch-muted hover:text-ch-cream px-3 py-2 transition-colors ch-press'

/** "1.500.000" → 1500000; vacío o inválido → NaN. */
export const leerMonto = (s: string) => (/^-?[\d.]+(,\d+)?$/.test(s.trim()) ? Number(s.trim().replace(/\./g, '').replace(',', '.')) : NaN)

export function FormManual({ inicial, guardando, guardar, borrar, cancelar }: { inicial: Manual | null; guardando: boolean; guardar: (p: PedidoManual) => void; borrar: (id: string) => void; cancelar: () => void }) {
  const [f, setF] = useState({
    tipo: inicial?.tipo ?? 'salida', descripcion: inicial?.descripcion ?? '', monto: inicial ? inicial.monto.toLocaleString('es-CL') : '', fecha: inicial?.fecha ?? '', estado: inicial?.estado ?? 'estimado', contraparte: inicial?.contraparte ?? '',
    numero: inicial?.numero ?? '', repite_mensual: inicial?.repite_mensual ?? false, repite_hasta: inicial?.repite_hasta ?? '', nota: inicial?.nota ?? '', dicho_por: inicial?.dicho_por ?? '',
  })
  const [seguro, setSeguro] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF(x => ({ ...x, [k]: e.target.value }))
  const valido = f.descripcion.trim() && leerMonto(f.monto) > 0 && (f.fecha || !f.repite_mensual)
  return (
    <form className="border border-ch-border/60 p-5 space-y-4" onSubmit={e => {
      e.preventDefault()
      if (!valido) return
      guardar({ id: inicial?.id, ...f, monto: leerMonto(f.monto), fecha: f.fecha || null, repite_hasta: f.repite_mensual ? f.repite_hasta || null : null })
    }}>
      <p className="font-body text-sm text-ch-cream">{inicial ? 'Editar movimiento manual' : 'Algo que va a entrar o salir y no tiene documento'}</p>
      <div className="flex gap-2">
        {(['salida', 'entrada'] as const).map(t => (
          <button key={t} type="button" aria-pressed={f.tipo === t} onClick={() => setF(x => ({ ...x, tipo: t }))} className={`font-body text-[11px] px-4 py-1.5 border transition-colors ch-press ${f.tipo === t ? 'border-ch-cream text-ch-cream' : 'border-ch-border text-ch-muted hover:text-ch-cream'}`}>{t === 'entrada' ? 'Entra' : 'Sale'}</button>
        ))}
      </div>
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <label className="sm:col-span-2"><span className={ETIQ}>Qué es</span><input value={f.descripcion} onChange={set('descripcion')} placeholder="Ej: indemnización, reembolso" className="input-ch w-full" autoFocus /></label>
        <label><span className={ETIQ}>Monto</span><input value={f.monto} onChange={set('monto')} inputMode="numeric" className="input-ch w-full font-mono" /></label>
        <label><span className={ETIQ}>Fecha</span><input type="date" value={f.fecha} onChange={set('fecha')} className="input-ch w-full" /></label>
        <label><span className={ETIQ}>Estado</span><select value={f.estado} onChange={set('estado')} className="input-ch w-full">{ESTADOS.map(e => <option key={e} value={e}>{ETIQUETA_ESTADO[e]}</option>)}</select></label>
        <label><span className={ETIQ}>A quién o de quién</span><input value={f.contraparte} onChange={set('contraparte')} className="input-ch w-full" /></label>
        <label><span className={ETIQ}>Cotización</span><input value={f.numero} onChange={set('numero')} placeholder="CH-2026-135" className="input-ch w-full" /></label>
        <label><span className={ETIQ}>Quién lo dijo</span><input value={f.dicho_por} onChange={set('dicho_por')} className="input-ch w-full" /></label>
        <label className="sm:col-span-2"><span className={ETIQ}>Nota</span><input value={f.nota} onChange={set('nota')} className="input-ch w-full" /></label>
        <label className="flex items-center gap-2 font-body text-[11px] text-ch-muted sm:pt-5"><input type="checkbox" checked={f.repite_mensual} onChange={e => setF(x => ({ ...x, repite_mensual: e.target.checked }))} className="accent-ch-green" />Se repite cada mes</label>
        {f.repite_mensual && <label><span className={ETIQ}>Hasta (opcional)</span><input type="date" value={f.repite_hasta} onChange={set('repite_hasta')} className="input-ch w-full" /></label>}
      </div>
      {!f.fecha && <p className="font-body text-[11px] text-ch-muted">Sin fecha queda anotado, pero no suma a la proyección.</p>}
      <div className="flex items-center gap-2 flex-wrap">
        <button type="submit" disabled={!valido || guardando} className={PRINCIPAL}>{guardando ? 'Guardando…' : 'Guardar'}</button>
        <button type="button" onClick={cancelar} className={SECUNDARIO}>Cancelar</button>
        {inicial && (seguro
          ? <button type="button" disabled={guardando} onClick={() => borrar(inicial.id)} className="font-body text-[10px] px-3 py-2 text-red-400 hover:text-red-300 ch-press">Sí, borrar</button>
          : <button type="button" onClick={() => setSeguro(true)} className={`${SECUNDARIO} ml-auto`}>Borrar</button>)}
      </div>
    </form>
  )
}

export function FormSaldo({ caja, hoy, guardando, guardar, cancelar }: { caja: Caja; hoy: string; guardando: boolean; guardar: (p: { cuenta: string; saldo: number; fecha: string; dicho_por: string }) => void; cancelar: () => void }) {
  const cuentas = (Object.keys(CUENTAS) as Cuenta[]).filter(c => CUENTAS[c].caja === caja)
  const [cuenta, setCuenta] = useState<string>(cuentas[0])
  const [saldo, setSaldo] = useState('')
  const [fecha, setFecha] = useState(hoy)
  const n = leerMonto(saldo)
  return (
    <form className="border border-ch-border/60 p-5 space-y-4" onSubmit={e => { e.preventDefault(); if (Number.isFinite(n) && fecha) guardar({ cuenta, saldo: n, fecha, dicho_por: '' }) }}>
      <p className="font-body text-sm text-ch-cream">El saldo que muestra el banco</p>
      <div className="flex items-end gap-3 flex-wrap">
        <label><span className={ETIQ}>Cuenta</span><select value={cuenta} onChange={e => setCuenta(e.target.value)} className="input-ch">{cuentas.map(c => <option key={c} value={c}>{CUENTAS[c].nombre}</option>)}</select></label>
        <label><span className={ETIQ}>Saldo</span><input value={saldo} onChange={e => setSaldo(e.target.value)} inputMode="numeric" className="input-ch w-40 font-mono" autoFocus /></label>
        <label><span className={ETIQ}>A qué día</span><input type="date" max={hoy} value={fecha} onChange={e => setFecha(e.target.value)} className="input-ch" /></label>
        <button type="submit" disabled={!Number.isFinite(n) || !fecha || guardando} className={PRINCIPAL}>{guardando ? 'Guardando…' : 'Guardar saldo'}</button>
        <button type="button" onClick={cancelar} className={SECUNDARIO}>Cancelar</button>
      </div>
    </form>
  )
}
