// lib/agent-caja.ts — un movimiento de la caja, como lo lee el operador.
import { ETIQUETA_CATEGORIA, type Item } from './caja'

/** Sin lo interno y sin campos vacíos. */
export function itemParaAgente(i: Item) {
  const o: Record<string, unknown> = {
    clave: i.clave, tipo: i.tipo, fecha: i.fecha, monto: i.monto, estado: i.estado, concepto: i.concepto, categoria: ETIQUETA_CATEGORIA[i.categoria],
    contraparte: i.contraparte, documento: i.documento, numero: i.numero, proyecto: i.proyecto, por_que_esa_fecha: i.motivo, nota: i.nota, dicho_por: i.dicho_por,
    depende_de: i.depende_de, detalle: i.detalle, avisos: i.avisos, decisiones: i.decisiones,
  }
  return Object.fromEntries(Object.entries(o).filter(([k, v]) => k === 'fecha' || (v !== null && v !== undefined && !(Array.isArray(v) && !v.length))))
}
