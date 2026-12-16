import { describe, it, expect } from 'vitest'
import { subirTodo } from '@/lib/rodaje-plan-sync'

// Ctrl+Z en el plan espera a que todo esté en la base antes de deshacer.
describe('subirTodo', () => {
  it('sin nada pendiente no guarda', async () => {
    let guardados = 0
    expect(await subirTodo({ ocupado: () => false, pendientes: () => false, guardar: async () => { guardados++; return true } })).toBe(true)
    expect(guardados).toBe(0)
  })

  it('sube lo pendiente, incluso lo que se editó mientras viajaba el guardado', async () => {
    let quedan = 2
    expect(await subirTodo({ ocupado: () => false, pendientes: () => quedan > 0, guardar: async () => { quedan--; return true } })).toBe(true)
    expect(quedan).toBe(0)
  })

  it('espera al guardado en vuelo o al bloque que aún no existe en el servidor', async () => {
    let ocupado = true
    let guardados = 0
    setTimeout(() => { ocupado = false }, 20)
    expect(await subirTodo({ ocupado: () => ocupado, pendientes: () => guardados === 0, guardar: async () => { expect(ocupado).toBe(false); guardados++; return true }, pausaMs: 2 })).toBe(true)
    expect(guardados).toBe(1)
  })

  it('si el guardado falla, o no termina a tiempo, devuelve false', async () => {
    expect(await subirTodo({ ocupado: () => false, pendientes: () => true, guardar: async () => false })).toBe(false)
    expect(await subirTodo({ ocupado: () => true, pendientes: () => false, guardar: async () => true, pausaMs: 2, limiteMs: 20 })).toBe(false)
  })
})
