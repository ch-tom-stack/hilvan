'use client'

import { useState } from 'react'
import { toastError } from '@/lib/toast'

/**
 * Texto que se guarda solo al salir del campo y sigue lo que hay en el servidor.
 *
 * Con `defaultValue` (o un useState que solo mira el valor inicial) el campo no
 * se entera de un Ctrl+Z: seguía mostrando el texto deshecho, y entrar y salir
 * lo volvía a guardar. Acá, si cambia `enServidor`, cambia el texto (salvo que
 * la persona esté escribiendo), y solo se guarda lo que de verdad cambió.
 * `normalizar` limpia lo escrito al salir (o devuelve el valor vigente si no sirve).
 */
export function useCampoGuardado(
  enServidor: string,
  guardar: (valor: string) => Promise<void>,
  normalizar: (valor: string) => string = v => v,
) {
  const [texto, setTexto] = useState(enServidor)
  const [visto, setVisto] = useState(enServidor)
  // Lo último que se mandó a guardar: puede ir un paso adelante de `enServidor`.
  const [enviado, setEnviado] = useState(enServidor)
  const [editando, setEditando] = useState(false)

  if (enServidor !== visto) {
    setVisto(enServidor)
    setEnviado(enServidor)
    if (!editando) setTexto(enServidor)
  }

  async function confirmar(escrito: string) {
    const valor = normalizar(escrito)
    setTexto(valor)
    if (valor === enviado) return
    setEnviado(valor)
    try {
      await guardar(valor)
    } catch (e) {
      setEnviado(enServidor) // el texto queda: al volver a salir del campo se reintenta
      toastError(`No se pudo guardar: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  return {
    texto,
    confirmar,
    campo: {
      value: texto,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setTexto(e.target.value),
      onFocus: () => setEditando(true),
      onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => { setEditando(false); void confirmar(e.target.value) },
    },
  }
}
