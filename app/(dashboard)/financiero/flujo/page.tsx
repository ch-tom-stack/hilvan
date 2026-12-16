import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import { getCierreCaja } from '@/app/actions/financiero'
import { getCaja } from '@/app/actions/caja'
import FlujoCaja from '@/components/financiero/caja/FlujoCaja'
import CierreCaja from '@/components/financiero/caja/CierreCaja'
import Link from 'next/link'

export default async function FlujoPage({ searchParams }: { searchParams: Promise<{ caja?: string }> }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: profile } = await supabase
    .from('profiles').select('rol').eq('id', user.id).single()
  if (profile?.rol !== 'admin' && profile?.rol !== 'contabilidad') redirect('/dashboard')
  const puedeEditar = profile.rol === 'admin'

  const caja = (await searchParams).caja === 'cultural' ? 'cultural' : 'empresa'
  const [r, cierre] = await Promise.all([getCaja(caja), getCierreCaja()])

  return (
    <div className="p-6 lg:p-10 max-w-6xl">
      <div className="flex items-end justify-between mb-8 flex-wrap gap-4">
        <div>
          <p className="text-ch-muted font-body text-[10px] tracking-[0.45em] uppercase mb-1">
            Financiero · Flujo de caja
          </p>
          <h1 className="font-display italic text-4xl lg:text-5xl text-ch-cream leading-none">
            Flujo de caja
          </h1>
          <nav className="flex gap-5 mt-4" aria-label="Caja">
            {([['empresa', 'Empresa', '/financiero/flujo'], ['cultural', 'EIRL cultural', '/financiero/flujo?caja=cultural']] as const).map(([k, nombre, href]) => (
              <Link key={k} href={href} aria-current={caja === k ? 'page' : undefined}
                className={`font-body text-xs pb-1 border-b transition-colors ${caja === k ? 'border-ch-cream text-ch-cream' : 'border-transparent text-ch-muted hover:text-ch-cream'}`}>
                {nombre}
              </Link>
            ))}
          </nav>
        </div>
        <Link href="/financiero"
          className="border border-ch-border text-ch-muted hover:text-ch-cream font-body text-[10px] tracking-[0.35em] uppercase px-5 py-3 transition-colors">
          ← Estado de resultados
        </Link>
      </div>

      {r.ok
        ? <FlujoCaja key={caja} vista={r.vista} puedeEditar={puedeEditar} />
        : <p className="border border-ch-gold/40 px-4 py-3 font-body text-xs text-ch-cream">No se pudo armar la proyección: {r.error}</p>}

      <div className="mt-14">
        <CierreCaja datos={cierre} puedeEditar={puedeEditar} />
      </div>
    </div>
  )
}
