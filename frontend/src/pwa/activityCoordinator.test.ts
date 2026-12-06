import { expect, it } from 'vitest'
import { ActivityCoordinator } from './activityCoordinator'

it('conta atividades simultâneas e releases idempotentes sem ocultar início/fim', () => {
  const activity = new ActivityCoordinator()
  const initial = activity.getSnapshot()
  expect(initial).toEqual({ revision: 0, busy: false, frozen: false })
  expect(activity.getSnapshot()).toBe(initial)
  const observed: boolean[] = []
  const stop = activity.subscribe(() => observed.push(activity.getSnapshot().busy))
  const first = activity.tryStart()!
  const second = activity.tryStart()!
  expect(activity.getSnapshot()).toEqual({ revision: 2, busy: true, frozen: false })
  first()
  first()
  expect(activity.getSnapshot()).toEqual({ revision: 3, busy: true, frozen: false })
  second()
  expect(activity.getSnapshot()).toEqual({ revision: 4, busy: false, frozen: false })
  expect(initial).toEqual({ revision: 0, busy: false, frozen: false })
  expect(observed).toEqual([true, true, true, false])
  stop()
  stop()
})

it('freeze exige revisão atual e idle, bloqueia novos inícios e não é liberado por handle antigo', () => {
  const activity = new ActivityCoordinator()
  const finish = activity.tryStart()!
  expect(activity.tryFreeze(1)).toBeNull()
  finish()
  expect(activity.tryFreeze(0)).toBeNull()
  const release = activity.tryFreeze(2)!
  expect(activity.getSnapshot()).toEqual({ revision: 3, busy: false, frozen: true })
  expect(activity.tryStart()).toBeNull()
  expect(activity.tryFreeze(3)).toBeNull()
  release()
  const next = activity.tryFreeze(4)!
  release()
  expect(activity.tryStart()).toBeNull()
  next()
  next()
  const later = activity.tryStart()
  expect(later).not.toBeNull()
  later!()
  expect(activity.getSnapshot()).toEqual({ revision: 8, busy: false, frozen: false })
})

it('observador falho não impede barreiras nem outros observadores; unsubscribe encerra notificações', () => {
  const activity = new ActivityCoordinator()
  const observed: boolean[] = []
  activity.subscribe(() => {
    throw new Error('observador')
  })
  const stop = activity.subscribe(() => observed.push(activity.getSnapshot().busy))
  const finish = activity.tryStart()!
  stop()
  finish()
  expect(observed).toEqual([true])
  expect(activity.getSnapshot().busy).toBe(false)
})
