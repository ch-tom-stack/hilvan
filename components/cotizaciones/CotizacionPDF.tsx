import {
  Document,
  Page,
  Text,
  View,
  Image,
  StyleSheet,
} from '@react-pdf/renderer'
import type { Cotizacion } from '@/types'
import {
  documentoCotizacion,
  type DocumentoCotizacion,
  type DepartamentoDoc,
  type ItemDoc,
} from '@/lib/cotizacion-documento'

const S = StyleSheet.create({
  page: {
    backgroundColor: '#FFFFFF',
    paddingTop: 40,
    paddingBottom: 50,
    paddingHorizontal: 45,
    fontFamily: 'Helvetica',
    fontSize: 8,
    color: '#1a1a1a',
  },
  logo: {
    width: 160,
    height: 27,
    marginBottom: 14,
  },
  headerBar: {
    backgroundColor: '#d4d4d4',
    paddingVertical: 5,
    paddingLeft: 53,
    paddingRight: 53,
    marginBottom: 10,
    marginLeft: -45,
    marginRight: -45,
  },
  headerBarText: {
    fontSize: 7.5,
    fontFamily: 'Helvetica-Bold',
    color: '#1a1a1a',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  metaRow: {
    flexDirection: 'row',
    marginBottom: 3,
  },
  metaLabel: {
    fontFamily: 'Helvetica-Bold',
    fontSize: 8,
    marginRight: 4,
    width: 50,
  },
  metaValue: {
    fontSize: 8,
    color: '#333',
    flex: 1,
  },
  sectionBar: {
    backgroundColor: '#d4d4d4',
    paddingVertical: 5,
    paddingLeft: 53,
    paddingRight: 53,
    marginTop: 14,
    marginBottom: 6,
    marginLeft: -45,
    marginRight: -45,
  },
  sectionBarText: {
    fontSize: 7.5,
    fontFamily: 'Helvetica-Bold',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  depRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 10,
    marginBottom: 4,
    borderBottomWidth: 0.8,
    borderBottomColor: '#1a1a1a',
    paddingBottom: 2,
    paddingRight: 8,
  },
  depNombre: {
    fontFamily: 'Helvetica-Bold',
    fontSize: 8.5,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
  },
  depTotal: {
    fontFamily: 'Helvetica-Bold',
    fontSize: 8.5,
  },
  sgRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 5,
    marginBottom: 3,
    paddingLeft: 8,
    paddingRight: 8,
    borderBottomWidth: 0.4,
    borderBottomColor: '#999',
    paddingBottom: 2,
  },
  sgNombre: {
    fontFamily: 'Helvetica-Bold',
    fontSize: 8,
    color: '#333',
  },
  sgTotal: {
    fontFamily: 'Helvetica-Bold',
    fontSize: 8,
    color: '#333',
  },
  itemRow: {
    flexDirection: 'row',
    paddingVertical: 2,
    paddingLeft: 8,
    paddingRight: 8,
    borderBottomWidth: 0.3,
    borderBottomColor: '#e5e5e5',
  },
  itemLeft: {
    flex: 1,
    paddingRight: 10,
  },
  itemNombre: {
    fontSize: 7.5,
    color: '#222',
  },
  itemDesc: {
    fontSize: 6.5,
    color: '#888',
    marginTop: 1,
    marginLeft: 8,
    lineHeight: 1.4,
  },
  itemPrecio: {
    fontSize: 7.5,
    color: '#222',
    textAlign: 'right',
    width: 60,
  },
  totalesContainer: {
    marginTop: 16,
    alignItems: 'flex-end',
  },
  totalSeparator: {
    borderTopWidth: 0.5,
    borderTopColor: '#999',
    width: 220,
    marginBottom: 6,
  },
  totalRow: {
    flexDirection: 'row',
    width: 220,
    marginBottom: 3,
  },
  totalLabel: {
    fontSize: 8,
    color: '#555',
    flex: 1,
    textAlign: 'right',
    paddingRight: 14,
  },
  totalValue: {
    fontSize: 8,
    color: '#1a1a1a',
    width: 72,
    textAlign: 'right',
  },
  totalFinalSeparator: {
    borderTopWidth: 0.5,
    borderTopColor: '#999',
    width: 220,
    marginTop: 3,
    marginBottom: 5,
  },
  totalFinalRow: {
    flexDirection: 'row',
    width: 220,
  },
  totalFinalLabel: {
    fontSize: 9,
    fontFamily: 'Helvetica-Bold',
    flex: 1,
    textAlign: 'right',
    paddingRight: 14,
  },
  totalFinalValue: {
    fontSize: 11,
    fontFamily: 'Helvetica-Bold',
    width: 72,
    textAlign: 'right',
  },
  notasContainer: {
    marginTop: 14,
  },
  notaText: {
    fontSize: 7,
    color: '#555',
    marginBottom: 2,
    lineHeight: 1.5,
  },
  pagoCols: {
    flexDirection: 'row',
    marginTop: 2,
  },
  pagoCol: {
    flex: 1,
    paddingRight: 12,
  },
  pagoTitulo: {
    fontFamily: 'Helvetica-Bold',
    fontSize: 7,
    color: '#555',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginBottom: 3,
  },
  pagoFuerte: {
    fontFamily: 'Helvetica-Bold',
    fontSize: 7.5,
    color: '#1a1a1a',
    marginBottom: 1.5,
  },
  pagoLinea: {
    fontSize: 7.5,
    color: '#333',
    marginBottom: 1.5,
    lineHeight: 1.35,
  },
  footer: {
    position: 'absolute',
    bottom: 20,
    left: 45,
    right: 45,
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderTopWidth: 0.3,
    borderTopColor: '#ccc',
    paddingTop: 4,
  },
  footerText: {
    fontSize: 6.5,
    color: '#aaa',
  },
})

// Estilos compartidos con la portada del compaginado (PortadaPDF), para que el
// conjunto se lea como un solo documento.
export { S as estilosCotizacionPDF }

interface Props {
  cotizacion: Cotizacion
  logoSrc: string
}

export default function CotizacionPDF({ cotizacion, logoSrc }: Props) {
  return (
    <Document>
      <PaginaCotizacionPDF cotizacion={cotizacion} logoSrc={logoSrc} />
    </Document>
  )
}

// La hoja sola (sin <Document>): lo que se compagina detrás de una portada.
// Dibuja SOLO lo que trae documentoCotizacion() — lo mismo que lee
// textoCliente() en hilvan_cotizacion_pdf. Si algo nuevo se imprime, va al modelo.
export function PaginaCotizacionPDF({ cotizacion, logoSrc }: Props) {
  const doc = documentoCotizacion(cotizacion)

  return (
      <Page size="A4" style={S.page}>

        <Image src={logoSrc} style={S.logo} />

        <View style={S.headerBar}>
          <Text style={S.headerBarText}>{doc.rotulo}</Text>
        </View>

        <View style={{ marginBottom: 8 }}>
          <View style={S.metaRow}>
            <Text style={S.metaLabel}>Fecha:</Text>
            <Text style={S.metaValue}>{doc.fecha}</Text>
            <Text style={[S.metaLabel, { width: 20 }]}>N°:</Text>
            <Text style={S.metaValue}>{doc.numero}</Text>
          </View>
          {doc.meta.map(m => (
            <View key={m.etiqueta} style={S.metaRow}>
              <Text style={S.metaLabel}>{m.etiqueta}:</Text>
              <Text style={S.metaValue}>{m.valor}</Text>
            </View>
          ))}
          {(doc.descripcion || doc.medios) && (
            <View style={{ marginTop: 6 }}>
              {doc.medios && (
                <View style={S.metaRow}>
                  <Text style={S.metaLabel}>Medios:</Text>
                  <Text style={S.metaValue}>{doc.medios}</Text>
                </View>
              )}
              {doc.descripcion && (
                <Text style={{ fontSize: 8, color: '#333', marginTop: 4, lineHeight: 1.5 }}>
                  {doc.descripcion}
                </Text>
              )}
            </View>
          )}
        </View>

        <View style={S.sectionBar}>
          <Text style={S.sectionBarText}>Detalle Base</Text>
        </View>

        {(() => {
          const deps = doc.departamentos

          const bloqueTotales = (
            <View style={S.totalesContainer}>
              <View style={S.totalSeparator} />
              <View style={S.totalRow}>
                <Text style={S.totalLabel}>Valor (antes de Impuestos)</Text>
                <Text style={S.totalValue}>{doc.totales.netoTexto}</Text>
              </View>
              {doc.totales.ivaIncluidoTexto && (
                <View style={S.totalRow}>
                  <Text style={S.totalLabel}>Valor IVA Incl.</Text>
                  <Text style={S.totalValue}>{doc.totales.ivaIncluidoTexto}</Text>
                </View>
              )}
              <View style={S.totalFinalSeparator} />
              <View style={S.totalFinalRow}>
                <Text style={S.totalFinalLabel}>TOTAL</Text>
                <Text style={S.totalFinalValue}>{doc.totales.totalTexto}</Text>
              </View>
            </View>
          )

          // Principio de paginación: los totales NUNCA quedan huérfanos en una
          // página propia. La última categoría y los totales viajan juntos
          // (wrap={false}): si no caben al pie de la página 1, se pasan JUNTOS
          // a la 2 — que así arranca con líneas de glosa y queda equilibrada,
          // en vez de mostrar solo el total flotando.
          return (
            <>
              {deps.slice(0, -1).map(dep => (
                <DepPDF key={dep.id} dep={dep} />
              ))}
              <View wrap={false}>
                {deps.length > 0 && <DepPDF dep={deps[deps.length - 1]} />}
                {bloqueTotales}
              </View>
            </>
          )
        })()}

        {doc.notas.length > 0 && (
          <View style={S.notasContainer}>
            {/* La barra "Notas" viaja amarrada a su primera línea (wrap={false}):
                si no caben juntas al pie de la página, pasan juntas a la
                siguiente — el título nunca queda huérfano. El resto de las
                líneas fluye normal (notas largas no desbordan la hoja). La
                última línea es la vigencia (lib/cotizacion-vigencia.ts). */}
            <View wrap={false}>
              <View style={S.sectionBar}>
                <Text style={S.sectionBarText}>Notas</Text>
              </View>
              <Text style={S.notaText}>{doc.notas[0]}</Text>
            </View>
            {doc.notas.slice(1).map((l, i) => (
              <Text key={i} style={S.notaText}>{l}</Text>
            ))}
          </View>
        )}

        <BloquePagoPDF pago={doc.pago} />

        <View style={S.footer} fixed>
          <Text style={S.footerText}>{doc.pie.izquierda}</Text>
          <Text style={S.footerText}>{doc.pie.derecha}</Text>
        </View>

      </Page>
  )
}

// Facturación y pago: quién factura (afecta → EIRL principal / Santander;
// exenta → Producciones Culturales / BancoEstado) y, si la factura es para
// Falabella, el N° de proveedor. Va entero en una página (wrap={false}).
function BloquePagoPDF({ pago }: { pago: DocumentoCotizacion['pago'] }) {
  return (
    <View wrap={false}>
      <View style={S.sectionBar}>
        <Text style={S.sectionBarText}>Facturación y pago</Text>
      </View>
      <View style={S.pagoCols}>
        <View style={S.pagoCol}>
          <Text style={S.pagoTitulo}>{pago.tituloFactura}</Text>
          <Text style={S.pagoFuerte}>{pago.razonSocial}</Text>
          <Text style={S.pagoLinea}>{pago.direccion}</Text>
          <Text style={S.pagoLinea}>{pago.rut}</Text>
          <Text style={S.pagoLinea}>{pago.email}</Text>
          {pago.proveedor && (
            <Text style={[S.pagoFuerte, { marginTop: 4 }]}>{pago.proveedor}</Text>
          )}
        </View>
        <View style={S.pagoCol}>
          <Text style={S.pagoTitulo}>Datos de transferencia</Text>
          <Text style={S.pagoFuerte}>{pago.banco.titular}</Text>
          <Text style={S.pagoLinea}>{pago.banco.rut}</Text>
          <Text style={S.pagoLinea}>{pago.banco.cuenta}</Text>
          <Text style={S.pagoLinea}>{pago.banco.numero}</Text>
          <Text style={S.pagoLinea}>{pago.banco.email}</Text>
          <Text style={[S.pagoLinea, { marginTop: 3 }]}>{pago.banco.swift}</Text>
          <Text style={S.pagoLinea}>{pago.banco.cmf}</Text>
        </View>
      </View>
    </View>
  )
}

// Una categoría completa (header + subgrupos + ítems). wrap={false}: no se
// parte entre páginas, así el título nunca queda huérfano al pie de una hoja.
function DepPDF({ dep }: { dep: DepartamentoDoc }) {
  return (
    <View wrap={false}>
      <View style={S.depRow}>
        <Text style={S.depNombre}>{dep.nombre}</Text>
        <Text style={S.depTotal}>{dep.total}</Text>
      </View>

      {dep.subgrupos.map(sg => (
        <View key={sg.id}>
          <View style={S.sgRow}>
            <Text style={S.sgNombre}>{sg.nombre}</Text>
            <Text style={S.sgTotal}>{sg.total}</Text>
          </View>
          {sg.items.map(item => <ItemPDF key={item.id} item={item} />)}
        </View>
      ))}

      {dep.items.map(item => <ItemPDF key={item.id} item={item} />)}
    </View>
  )
}

function ItemPDF({ item }: { item: ItemDoc }) {
  return (
    <View style={S.itemRow}>
      <View style={S.itemLeft}>
        <Text style={S.itemNombre}>{'- '}{item.nombre}</Text>
        {item.descripcion ? (
          <Text style={S.itemDesc}>{item.descripcion}</Text>
        ) : null}
      </View>
      {item.precio !== null && (
        <Text style={S.itemPrecio}>{item.precio}</Text>
      )}
    </View>
  )
}
