'use client'

// El saldo día a día. Dos líneas: todo lo que se espera y el peor caso. Es un
// escalón, no una recta: el saldo solo cambia el día en que algo entra o sale.

import { useEffect, useRef, useState } from 'react'
import { diasEntre, fechaLarga, plata, sumarDias, type Proyeccion } from '@/lib/caja'

const ALTO = 260
const M = { arriba: 22, derecha: 16, abajo: 26, izquierda: 52 }

/** $12,5 M en el eje; el monto completo va en el detalle. */
function corto(n: number): string {
  const m = n / 1_000_000
  return n === 0 ? '$0' : `${n < 0 ? '−' : ''}$${Math.abs(m).toLocaleString('es-CL', { maximumFractionDigits: Math.abs(m) < 10 ? 1 : 0 })} M`
}
function paso(rango: number): number {
  const bruto = rango / 4
  const base = 10 ** Math.floor(Math.log10(bruto))
  return [1, 2, 5, 10].map(x => x * base).find(x => x >= bruto)!
}

export default function GraficoCaja({ todo, peor }: { todo: Proyeccion; peor: Proyeccion }) {
  const caja = useRef<HTMLDivElement>(null)
  const [ancho, setAncho] = useState(800)
  const [sobre, setSobre] = useState<number | null>(null)
  useEffect(() => {
    const el = caja.current
    if (!el) return
    const o = new ResizeObserver(([e]) => setAncho(Math.max(280, e.contentRect.width)))
    o.observe(el)
    return () => o.disconnect()
  }, [])

  const n = todo.dias.length - 1
  const valores = [...todo.dias, ...peor.dias].map(d => d.saldo)
  const min0 = Math.min(0, ...valores), max0 = Math.max(0, ...valores)
  const p = paso(Math.max(1_000_000, max0 - min0))
  const min = Math.floor(min0 / p) * p, max = Math.max(p, Math.ceil(max0 / p) * p)
  const w = ancho - M.izquierda - M.derecha, h = ALTO - M.arriba - M.abajo
  const x = (i: number) => M.izquierda + (i / n) * w
  const y = (v: number) => M.arriba + ((max - v) / (max - min)) * h
  const linea = (d: Proyeccion['dias']) => d.map((q, i) => (i ? `H${x(i).toFixed(1)}V${y(q.saldo).toFixed(1)}` : `M${x(0).toFixed(1)},${y(q.saldo).toFixed(1)}`)).join('')
  const ticks: number[] = []
  for (let v = min; v <= max + 1; v += p) ticks.push(v)
  const saltos = n > 45 ? 14 : 7
  const iMin = diasEntre(todo.desde, todo.minimo.fecha)
  const a = sobre === null ? null : { i: sobre, d: todo.dias[sobre], q: peor.dias[sobre] }

  const mover = (clientX: number) => {
    const r = caja.current!.getBoundingClientRect()
    setSobre(Math.max(0, Math.min(n, Math.round(((clientX - r.left - M.izquierda) / w) * n))))
  }
  // La etiqueta del punto más bajo va arriba si abajo no cabe o pisa la línea del cero.
  const yMin = y(todo.minimo.saldo)
  const abajo = yMin + 20
  const yTexto = abajo > ALTO - M.abajo || Math.abs(abajo - 4 - y(0)) < 9 ? yMin - 12 : abajo
  const borde = iMin / n

  return (
    <div>
      <div className="flex items-center gap-5 mb-2 flex-wrap">
        <span className="flex items-center gap-2 font-body text-[11px] text-ch-muted"><svg width="18" height="4"><path d="M0 2H18" className="stroke-ch-cream" strokeWidth="2" /></svg>Todo lo esperado</span>
        <span className="flex items-center gap-2 font-body text-[11px] text-ch-muted"><svg width="18" height="4"><path d="M0 2H18" className="stroke-ch-gold" strokeWidth="2" strokeDasharray="5 3" /></svg>Solo confirmado (peor caso)</span>
      </div>
      <div ref={caja} className="relative outline-none focus-visible:ring-1 focus-visible:ring-ch-border" tabIndex={0} role="img"
        aria-label={`Saldo proyectado: punto más bajo ${plata(todo.minimo.saldo)} el ${fechaLarga(todo.minimo.fecha)}; en el peor caso ${plata(peor.minimo.saldo)} el ${fechaLarga(peor.minimo.fecha)}. El detalle está en la tabla por semana.`}
        onPointerMove={e => mover(e.clientX)} onPointerLeave={() => setSobre(null)} onBlur={() => setSobre(null)}
        onKeyDown={e => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
          e.preventDefault()
          setSobre(s => Math.max(0, Math.min(n, (s ?? 0) + (e.key === 'ArrowRight' ? 1 : -1))))
        }}>
        <svg width={ancho} height={ALTO} className="block" aria-hidden>
          {min < 0 && <rect x={M.izquierda} y={y(0)} width={w} height={y(min) - y(0)} className="fill-red-500/10" />}
          {ticks.map(v => (
            <g key={v}>
              <line x1={M.izquierda} x2={ancho - M.derecha} y1={y(v)} y2={y(v)} className={v === 0 ? 'stroke-ch-muted' : 'stroke-ch-border/50'} strokeWidth="1" />
              <text x={M.izquierda - 8} y={y(v) + 3} textAnchor="end" className="fill-ch-muted font-body text-[10px] tabular-nums">{corto(v)}</text>
            </g>
          ))}
          {todo.dias.map((d, i) => i % saltos === 0 && (
            <text key={d.fecha} x={x(i)} y={ALTO - 8} textAnchor={i === 0 ? 'start' : i >= n - 1 ? 'end' : 'middle'} className="fill-ch-muted font-body text-[10px]">{i === 0 ? 'Hoy' : `${Number(d.fecha.slice(8))}/${Number(d.fecha.slice(5, 7))}`}</text>
          ))}
          <path d={linea(peor.dias)} fill="none" className="stroke-ch-gold" strokeWidth="2" strokeLinejoin="round" strokeDasharray="5 3" />
          <path d={linea(todo.dias)} fill="none" className="stroke-ch-cream" strokeWidth="2" strokeLinejoin="round" />
          {a && <line x1={x(a.i)} x2={x(a.i)} y1={M.arriba} y2={ALTO - M.abajo} className="stroke-ch-muted" strokeWidth="1" />}
          <circle cx={x(iMin)} cy={yMin} r="4.5" className="fill-ch-cream stroke-ch-dark" strokeWidth="2" />
          <text x={x(iMin)} y={yTexto} textAnchor={borde < 0.15 ? 'start' : borde > 0.85 ? 'end' : 'middle'} className="fill-ch-cream stroke-ch-dark font-body text-[11px]" strokeWidth="4" paintOrder="stroke">
            {plata(todo.minimo.saldo)}
          </text>
          {a && <circle cx={x(a.i)} cy={y(a.q.saldo)} r="4" className="fill-ch-gold stroke-ch-dark" strokeWidth="2" />}
          {a && <circle cx={x(a.i)} cy={y(a.d.saldo)} r="4" className="fill-ch-cream stroke-ch-dark" strokeWidth="2" />}
        </svg>
        {a && (
          <div className="absolute top-0 pointer-events-none border border-ch-border bg-ch-black px-3 py-2 space-y-1 z-10 w-[190px]" style={a.i > n / 2 ? { right: ancho - x(a.i) + 10 } : { left: x(a.i) + 10 }}>
            <p className="font-body text-[10px] text-ch-muted">{fechaLarga(sumarDias(todo.desde, a.i))}</p>
            <p className="flex items-baseline gap-2"><svg width="12" height="3"><path d="M0 1.5H12" className="stroke-ch-cream" strokeWidth="2" /></svg><span className="font-body text-xs text-ch-cream">{plata(a.d.saldo)}</span><span className="font-body text-[10px] text-ch-muted">esperado</span></p>
            <p className="flex items-baseline gap-2"><svg width="12" height="3"><path d="M0 1.5H12" className="stroke-ch-gold" strokeWidth="2" strokeDasharray="4 2" /></svg><span className="font-body text-xs text-ch-cream">{plata(a.q.saldo)}</span><span className="font-body text-[10px] text-ch-muted">peor caso</span></p>
            {(a.d.entra > 0 || a.d.sale > 0) && <p className="font-body text-[10px] text-ch-muted">{[a.d.entra ? `entran ${plata(a.d.entra)}` : '', a.d.sale ? `salen ${plata(a.d.sale)}` : ''].filter(Boolean).join(', ')}</p>}
          </div>
        )}
      </div>
    </div>
  )
}
