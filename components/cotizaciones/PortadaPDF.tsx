// Portada de un compaginado (dic-2026): misma plantilla que el PDF de
// cotización —logo, barras grises con el rótulo en mayúsculas espaciadas,
// Helvetica, mismo pie— para que portada + cotizaciones se lean como un solo
// documento. Contenido: lib/compaginado.ts (Portada). La fecha y los números
// del encabezado los pone el servidor.

import { Document, Page, Text, View, Image, StyleSheet } from '@react-pdf/renderer'
import { estilosCotizacionPDF as S } from '@/components/cotizaciones/CotizacionPDF'
import { PIE_CASA_HIEDRA } from '@/lib/cotizacion-documento'
import {
  segmentosNegrita,
  pesosColumnas,
  unirConY,
  type Portada,
  type BloquePortada,
  type Alineacion,
} from '@/lib/compaginado'

const P = StyleSheet.create({
  parrafo: { fontSize: 8, color: '#333', lineHeight: 1.5, marginBottom: 6 },
  nota: { fontSize: 6.5, color: '#888', lineHeight: 1.4, marginTop: 2, marginBottom: 6 },
  tabla: { marginTop: 2, marginBottom: 6 },
  filaHead: { flexDirection: 'row', borderBottomWidth: 0.4, borderBottomColor: '#999', paddingBottom: 3, marginBottom: 1 },
  celdaHead: { fontSize: 6.5, color: '#888', textTransform: 'uppercase', letterSpacing: 0.3 },
  fila: { flexDirection: 'row', borderBottomWidth: 0.3, borderBottomColor: '#e5e5e5', paddingVertical: 4 },
  celda: { fontSize: 7.5, color: '#222', lineHeight: 1.35 },
  celdaSub: { fontSize: 6.5, color: '#888', lineHeight: 1.35, marginTop: 1 },
})

const alinear = (a?: Alineacion) => (a === 'derecha' ? 'right' : a === 'centro' ? 'center' : 'left') as 'right' | 'center' | 'left'

function ConNegrita({ texto }: { texto: string }) {
  return (
    <>
      {segmentosNegrita(texto).map((s, i) =>
        s.negrita
          ? <Text key={i} style={{ fontFamily: 'Helvetica-Bold' }}>{s.texto}</Text>
          : <Text key={i}>{s.texto}</Text>)}
    </>
  )
}

function Bloque({ b }: { b: BloquePortada }) {
  if (b.tipo === 'parrafo') return <Text style={P.parrafo}><ConNegrita texto={b.texto} /></Text>
  if (b.tipo === 'nota') return <Text style={P.nota}><ConNegrita texto={b.texto} /></Text>

  const pesos = pesosColumnas(b.columnas, b.filas)
  const ultima = b.columnas.length - 1
  const celdaBox = (ci: number) => ({ flex: pesos[ci], paddingRight: ci === ultima ? 0 : 8 })
  return (
    <View style={P.tabla}>
      <View style={P.filaHead} wrap={false}>
        {b.columnas.map((c, ci) => (
          <View key={ci} style={celdaBox(ci)}>
            <Text style={[P.celdaHead, { textAlign: alinear(c.alinear) }]}>{c.titulo}</Text>
          </View>
        ))}
      </View>
      {b.filas.map((f, fi) => (
        <View key={fi} style={P.fila} wrap={false}>
          {f.map((celda, ci) => {
            // Primera línea normal; las siguientes, chicas en gris (detalle).
            const [primera, ...resto] = celda.split('\n')
            const ta = alinear(b.columnas[ci].alinear)
            return (
              <View key={ci} style={celdaBox(ci)}>
                <Text style={[P.celda, { textAlign: ta }]}><ConNegrita texto={primera} /></Text>
                {resto.map((l, li) => (
                  <Text key={li} style={[P.celdaSub, { textAlign: ta }]}><ConNegrita texto={l} /></Text>
                ))}
              </View>
            )
          })}
        </View>
      ))}
    </View>
  )
}

interface Props {
  portada: Portada
  /** "02 de diciembre de 2026" — la pone el servidor. */
  fecha: string
  /** Números de grupo incluidos, sin repetir. */
  numeros: string[]
  logoSrc: string
}

export default function PortadaPDF({ portada, fecha, numeros, logoSrc }: Props) {
  return (
    <Document>
      <Page size="A4" style={S.page}>
        <Image src={logoSrc} style={S.logo} />

        <View style={S.headerBar}>
          <Text style={S.headerBarText}>{portada.rotulo}</Text>
        </View>

        <View style={{ marginBottom: 8 }}>
          <View style={S.metaRow}>
            <Text style={S.metaLabel}>Fecha:</Text>
            <Text style={S.metaValue}>{fecha}</Text>
            <Text style={[S.metaLabel, { width: 20 }]}>N°:</Text>
            <Text style={S.metaValue}>{unirConY(numeros)}</Text>
          </View>
          {portada.cliente && (
            <View style={S.metaRow}>
              <Text style={S.metaLabel}>Cliente:</Text>
              <Text style={S.metaValue}>{portada.cliente}</Text>
            </View>
          )}
        </View>

        {portada.secciones.map((s, si) => (
          <View key={si}>
            {s.titulo ? (
              // minPresenceAhead: si al pie no cabe algo de contenido debajo, la
              // barra pasa a la página siguiente (el título nunca queda huérfano).
              // No se amarra con wrap={false} porque una tabla larga no cabría.
              <View style={S.sectionBar} minPresenceAhead={60}>
                <Text style={S.sectionBarText}>{s.titulo}</Text>
              </View>
            ) : (
              <View style={{ marginTop: si === 0 ? 4 : 10 }} />
            )}
            {s.bloques.map((b, bi) => <Bloque key={bi} b={b} />)}
          </View>
        ))}

        <View style={S.footer} fixed>
          <Text style={S.footerText}>{PIE_CASA_HIEDRA}</Text>
          <Text style={S.footerText}>{numeros.join(' · ')}</Text>
        </View>
      </Page>
    </Document>
  )
}
