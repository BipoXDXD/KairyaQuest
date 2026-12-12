import { expect, it } from 'vitest'
import { ActivityCoordinator } from '../../pwa/activityCoordinator'
import { ActionDecisions } from './actionDecisions'

it('cancelar depois que o pedido saiu não o derruba: ele já gastou a cota', async () => {
  const decisions = new ActionDecisions()
  let answer!: (value: string) => void
  const turn = decisions.runAiTurn(
    3,
    undefined,
    () => new Promise<string>((resolve) => (answer = resolve)),
  )
  decisions.cancelWaiting(3)
  answer('veredito')
  await expect(turn).resolves.toBe('veredito')
})

it('pedir de novo a atividade da mesma ação não abre uma segunda, e uma basta soltar', () => {
  const decisions = new ActionDecisions()
  const activity = new ActivityCoordinator()
  expect(decisions.holdActivity(7, activity)).toBe(true)
  const { revision } = activity.getSnapshot()
  expect(decisions.holdActivity(7, activity)).toBe(true)
  expect(activity.getSnapshot().revision).toBe(revision)
  decisions.releaseActivity(7)
  expect(activity.getSnapshot().busy).toBe(false)
})
