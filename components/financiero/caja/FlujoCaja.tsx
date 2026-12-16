'use client'

// Flujo de caja: cuánto hay, cuánto falta por entrar y salir, y cuándo aprieta.
// Todo se calcula acá con el mismo motor del servidor (lib/caja.ts), así mover
// una fecha en el escenario responde al tiro y no escribe nada.

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { guardarCaja, type CambioCaja } from '@/app/actions/caja'
import type { VistaCaja } from '@/lib/caja-io'
import {
  ESTADOS, ETIQUETA_ESTADO, aplicarEscenario, fechaLarga, plata, proyectar, soloConfirmado, type Estado, type Item,
} from '@/lib/caja'
import { momento } from '@/lib/momentos'
import { toastError } from '@/lib/toast'
import GraficoCaja from './GraficoCaja'
import DetalleMovimiento, { type AccionesMovimiento } from './DetalleMovimiento'
import { FormManual, FormSaldo, leerMonto } from './Formularios'

const HORIZONTES = [30, 60, 90]
const ficha = (activo: boolean) => `font-body text-[11px] px-3 py-1.5 border transition-colors ch-press ${activo ? 'border-ch-cream text-ch-cream' : 'border-ch-border text-ch-muted hover:text-ch-cream'}`
const BOTON = 'font-body text-[11px] px-3 py-1.5 border border-ch-border text-ch-muted hover:text-ch-cream transition-colors disabled:opacity-40 ch-press'

export default function FlujoCaja({ vista, puedeEditar }: { vista: VistaCaja; puedeEditar: boolean }) {
  const router = useRouter()
  const [guardando, iniciar] = useTransition()
  const [dias, setDias] = useState(90)
  const [soloConf, setSoloConf] = useState(false)
  const [proyecto, setProyecto] = useState('')
  const [estados, setEstados] = useState<Estado[]>([])
  const [mover, setMover] = useState<Record<string, string>>({})
  const [excluir, setExcluir] = useState<string[]>([])
  const [semanas, setSemanas] = useState<string[] | null>(null)
  const [abierto, setAbierto] = useState<string | null>(null)
  const [form, setForm] = useState<{ tipo: 'manual'; id: string | null } | { tipo: 'saldo' } | null>(null)

  const { hoy, saldo } = vista
  const conCambios = Object.keys(mover).length + excluir.length > 0
  const esc = useMemo(() => aplicarEscenario(vista.items, { mover, excluir }, hoy).items, [vista.items, mover, excluir, hoy])
  const todo = useMemo(() => proyectar(esc, { saldo: saldo.saldo, hoy, dias }), [esc, saldo.saldo, hoy, dias])
  const peor = useMemo(() => proyectar(soloConfirmado(esc), { saldo: saldo.saldo, hoy, dias }), [esc, saldo.saldo, hoy, dias])
  const original = useMemo(() => proyectar(soloConf ? soloConfirmado(vista.items) : vista.items, { saldo: saldo.saldo, hoy, dias }), [vista.items, soloConf, saldo.saldo, hoy, dias])
  const p = soloConf ? peor : todo

  const proyectos = useMemo(() => [...new Map(vista.items.filter(i => i.numero).map(i => [i.numero!, i.proyecto])).entries()].sort((a, b) => b[0].localeCompare(a[0])), [vista.items])
  const pasa = (i: Item) => (!proyecto || i.numero === proyecto) && (!estados.length || estados.includes(i.estado))
  const filtrando = !!proyecto || estados.length > 0
  const sinFecha = esc.filter(i => !i.fecha && pasa(i))
  const fuera = vista.items.filter(i => i.claves.some(c => excluir.includes(c)))
  // De entrada se abren las dos primeras semanas con movimiento.
  const abiertas = semanas ?? p.semanas.filter(s => s.items.length).slice(0, 2).map(s => s.desde)

  const guardar = (c: CambioCaja, despues?: () => void) => iniciar(async () => {
    try {
      const r = await guardarCaja(c)
      if (!r.ok) { toastError(r.error); return }
      momento('guardado', { mensaje: r.descripcion })
      despues?.()
      router.refresh()
    } catch (e) {
      toastError(e instanceof Error ? e.message : 'No se pudo guardar')
    }
  })
  const probar = (clave: string, fecha: string | null) => setMover(m => {
    const { [clave]: _, ...resto } = m
    return fecha ? { ...resto, [clave]: fecha } : resto
  })
  const acciones: AccionesMovimiento = {
    hoy, puedeEditar, guardando, probar,
    excluir: clave => setExcluir(x => (x.includes(clave) ? x.filter(c => c !== clave) : [...x, clave])),
    fijarFecha: (i, fecha, dicho_por) => guardar({ accion: 'fecha', caja: vista.caja, pedido: fecha ? { ref: i.clave, fecha, dicho_por } : { ref: i.clave, fecha: null } }, () => probar(i.clave, null)),
    fijarMonto: (i, m) => {
      const n = leerMonto(m)
      if (!Number.isFinite(n) || n < 0) return toastError('El monto no es un número')
      guardar({ accion: 'fecha', caja: vista.caja, pedido: { ref: i.clave, monto: n } })
    },
    resolver: (i, fecha) => i.categoria === 'factoring'
      ? guardar({ accion: 'cedida', pedido: { id: i.clave.split(':')[1], retencion_recibida_el: fecha } }, () => setAbierto(null))
      : guardar({ accion: 'fecha', caja: vista.caja, pedido: { ref: i.clave, resuelto_el: fecha } }, () => setAbierto(null)),
    editarManual: id => { setForm({ tipo: 'manual', id }); window.scrollTo({ top: 0, behavior: 'smooth' }) },
  }
  const fila = (i: Item) => (
    <DetalleMovimiento key={i.clave} item={i} a={acciones} abierto={abierto === i.clave} alternar={() => setAbierto(x => (x === i.clave ? null : i.clave))}
      movida={i.claves.some(c => c in mover)} excluida={i.claves.some(c => excluir.includes(c))} />
  )

  return (
    <div className="space-y-9">
      {/* ── Controles ── */}
      <div className="flex items-center gap-2 flex-wrap">
        {HORIZONTES.map(h => <button key={h} aria-pressed={dias === h} onClick={() => setDias(h)} className={ficha(dias === h)}>{h} días</button>)}
        <button role="switch" aria-checked={soloConf} onClick={() => setSoloConf(x => !x)} className={`${ficha(soloConf)} sm:ml-3`} title="El peor caso: solo entra lo confirmado y sale todo">Solo confirmado</button>
        <span className="flex gap-2 sm:ml-auto">
          {puedeEditar && <button className={BOTON} onClick={() => setForm({ tipo: 'saldo' })}>Actualizar saldo</button>}
          {puedeEditar && vista.caja === 'empresa' && <button className={BOTON} onClick={() => setForm({ tipo: 'manual', id: null })}>Agregar movimiento</button>}
        </span>
      </div>

      {form?.tipo === 'saldo' && <FormSaldo caja={vista.caja} hoy={hoy} guardando={guardando} cancelar={() => setForm(null)} guardar={pedido => guardar({ accion: 'saldo', pedido }, () => setForm(null))} />}
      {form?.tipo === 'manual' && (
        <FormManual key={form.id ?? 'nuevo'} inicial={vista.manuales.find(m => m.id === form.id) ?? null} guardando={guardando} cancelar={() => setForm(null)}
          guardar={pedido => guardar({ accion: 'manual', pedido }, () => setForm(null))} borrar={id => guardar({ accion: 'manual', pedido: { id, borrar: true } }, () => setForm(null))} />
      )}

      {/* ── Resumen ── */}
      <div className="grid sm:grid-cols-3 gap-x-10 gap-y-6">
        <div>
          <p className="font-body text-xs text-ch-muted mb-1">Saldo hoy{saldo.incompleto ? ', incompleto' : ''}</p>
          <p className="font-body text-3xl text-ch-cream">{plata(saldo.saldo)}</p>
          <div className="mt-2 space-y-0.5">
            {saldo.cuentas.map(c => (
              <p key={c.cuenta} className="font-body text-[11px] text-ch-muted">
                {c.nombre}: {c.conocido === null ? <span className="text-ch-gold">falta el saldo</span> : <>{plata(c.saldo!)}, {c.movimientos.n + c.marcados.n ? `desde ${plata(c.conocido)} del` : 'al'} {fechaLarga(c.fecha!)}{c.desactualizado && <span className="text-ch-gold"> (desactualizado)</span>}</>}
              </p>
            ))}
          </div>
        </div>
        <div>
          <p className="font-body text-xs text-ch-muted mb-1">Punto más bajo</p>
          <p className={`font-body text-3xl ${p.minimo.saldo < 0 ? 'text-red-400' : 'text-ch-cream'}`}>{plata(p.minimo.saldo)}</p>
          <p className="font-body text-[11px] text-ch-muted mt-2">El {fechaLarga(p.minimo.fecha)}. {p.primera_negativa ? <span className="text-red-400">En negativo desde el {fechaLarga(p.primera_negativa)}.</span> : `No queda en negativo en ${dias} días.`}</p>
        </div>
        <div>
          {p.proxima_grande ? (
            <>
              <p className="font-body text-xs text-ch-muted mb-1">{p.margen < 0 ? 'Falta' : 'Sobra'} hasta la próxima entrada grande</p>
              <p className={`font-body text-3xl ${p.margen < 0 ? 'text-red-400' : 'text-ch-cream'}`}>{plata(Math.abs(p.margen))}</p>
              <p className="font-body text-[11px] text-ch-muted mt-2">{p.proxima_grande.concepto}: {plata(p.proxima_grande.monto)} el {fechaLarga(p.proxima_grande.fecha)} ({ETIQUETA_ESTADO[p.proxima_grande.estado].toLowerCase()}).</p>
            </>
          ) : (
            <>
              <p className="font-body text-xs text-ch-muted mb-1">Próxima entrada grande</p>
              <p className="font-body text-3xl text-ch-muted">Ninguna</p>
              <p className="font-body text-[11px] text-ch-muted mt-2">{soloConf ? 'No hay cobros grandes confirmados' : 'No hay cobros grandes'} en {dias} días.</p>
            </>
          )}
        </div>
      </div>

      {conCambios && (
        <div className="border border-ch-gold/40 px-4 py-3 flex items-center gap-x-4 gap-y-2 flex-wrap" role="status">
          <p className="font-body text-xs text-ch-cream flex-1 min-w-[240px]">
            Escenario de prueba, sin guardar. El punto más bajo pasa de {plata(original.minimo.saldo)} ({fechaLarga(original.minimo.fecha)}) a {plata(p.minimo.saldo)} ({fechaLarga(p.minimo.fecha)}).
          </p>
          <button className={BOTON} onClick={() => { setMover({}); setExcluir([]) }}>Descartar</button>
        </div>
      )}

      <GraficoCaja todo={todo} peor={peor} />

      {/* ── Por semana ── */}
      <section>
        <div className="flex items-center gap-2 flex-wrap mb-3">
          <h2 className="font-display italic text-2xl text-ch-cream mr-auto">Por semana</h2>
          <select value={proyecto} onChange={e => setProyecto(e.target.value)} className="input-ch max-w-[220px]" aria-label="Filtrar por proyecto">
            <option value="">Todos los proyectos</option>
            {proyectos.map(([n, nombre]) => <option key={n} value={n}>{n} {nombre}</option>)}
          </select>
          {ESTADOS.map(e => <button key={e} aria-pressed={estados.includes(e)} onClick={() => setEstados(x => (x.includes(e) ? x.filter(y => y !== e) : [...x, e]))} className={ficha(estados.includes(e))}>{ETIQUETA_ESTADO[e]}</button>)}
        </div>
        {filtrando && <p className="font-body text-[11px] text-ch-muted mb-2">El filtro solo elige qué movimientos se listan. Los totales y el saldo son de toda la caja.</p>}
        <div className="border border-ch-border/50">
          <div className="grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_7rem_7rem_7.5rem] gap-3 px-4 py-2 border-b border-ch-border/40 font-body text-[10px] text-ch-muted text-right">
            <span className="text-left">Semana</span><span className="hidden sm:block">Entra</span><span className="hidden sm:block">Sale</span><span>Saldo al cierre</span>
          </div>
          {p.semanas.map(s => {
            const lista = s.items.filter(pasa)
            const abre = filtrando ? lista.length > 0 : abiertas.includes(s.desde)
            return (
              <div key={s.desde} className="border-b border-ch-border/30 last:border-b-0">
                <button disabled={!lista.length || filtrando} aria-expanded={abre} onClick={() => setSemanas(abre ? abiertas.filter(x => x !== s.desde) : [...abiertas, s.desde])}
                  className="w-full grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_7rem_7rem_7.5rem] gap-3 px-4 py-3 text-right enabled:hover:bg-ch-surface/40 transition-colors">
                  <span className="text-left font-body text-xs text-ch-cream">
                    {s.desde === s.hasta ? fechaLarga(s.desde) : `${s.desde.slice(5, 7) === s.hasta.slice(5, 7) ? Number(s.desde.slice(8)) : fechaLarga(s.desde)} al ${fechaLarga(s.hasta)}`}
                    <span className="text-ch-muted text-[11px] ml-2">{lista.length ? `${lista.length} movimiento${lista.length === 1 ? '' : 's'}` : filtrando ? '' : 'sin movimientos'}</span>
                    <span className="sm:hidden block text-[11px] text-ch-muted">{[s.entra ? `+${plata(s.entra)}` : '', s.sale ? `−${plata(s.sale)}` : ''].filter(Boolean).join('  ')}</span>
                  </span>
                  <span className="hidden sm:block font-mono text-xs text-ch-green tabular-nums">{s.entra ? `+${plata(s.entra)}` : ''}</span>
                  <span className="hidden sm:block font-mono text-xs text-ch-cream tabular-nums">{s.sale ? `−${plata(s.sale)}` : ''}</span>
                  <span className={`font-mono text-xs tabular-nums ${s.saldo < 0 ? 'text-red-400' : 'text-ch-cream'}`}>{plata(s.saldo)}{s.minimo < 0 && s.saldo >= 0 && <span className="block text-[10px] text-red-400">baja a {plata(s.minimo)}</span>}</span>
                </button>
                {abre && <div className="bg-ch-black/40">{lista.map(fila)}</div>}
              </div>
            )
          })}
        </div>
      </section>

      {!!fuera.length && (
        <section>
          <h2 className="font-display italic text-xl text-ch-cream mb-2">Fuera de este escenario</h2>
          <div className="border border-ch-border/50">{fuera.map(fila)}</div>
        </section>
      )}

      {!!sinFecha.length && (
        <section>
          <h2 className="font-display italic text-xl text-ch-cream">No suman todavía</h2>
          <p className="font-body text-[11px] text-ch-muted mb-2">Sin fecha, muy atrasados o que parecen ya cobrados. Ponles una fecha para contarlos.</p>
          <div className="border border-ch-border/50">{sinFecha.map(fila)}</div>
        </section>
      )}

      {(!!vista.avisos.length || !!vista.por_revisar.length) && (
        <section>
          <h2 className="font-display italic text-xl text-ch-cream mb-2">Por revisar</h2>
          <ul className="space-y-1.5">
            {[...vista.avisos, ...vista.por_revisar.map(x => `${x.texto}${x.total ? `: ${plata(x.total)}` : ''}`)].map(t => <li key={t} className="font-body text-xs text-ch-muted max-w-3xl">{t}.</li>)}
          </ul>
        </section>
      )}
    </div>
  )
}
