import type { ActivityPort, ActivitySnapshot } from '../shared/types/activity'

export class ActivityCoordinator implements ActivityPort {
  private snapshot: ActivitySnapshot = Object.freeze({ revision: 0, busy: false, frozen: false })
  private readonly activities = new Set<object>()
  private freeze: object | null = null
  private readonly listeners = new Set<() => void>()
  readonly getSnapshot = (): ActivitySnapshot => this.snapshot
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private publish(): void {
    this.snapshot = Object.freeze({
      revision: this.snapshot.revision + 1,
      busy: this.activities.size > 0,
      frozen: this.freeze !== null,
    })
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        /* Um observador não pode desfazer a barreira síncrona. */
      }
    }
  }
  tryStart(): (() => void) | null {
    if (this.freeze !== null) return null
    const token = {}
    this.activities.add(token)
    this.publish()
    return () => {
      if (!this.activities.delete(token)) return
      this.publish()
    }
  }
  tryFreeze(expectedRevision: number): (() => void) | null {
    if (
      this.freeze !== null ||
      this.activities.size > 0 ||
      this.snapshot.revision !== expectedRevision
    )
      return null
    const token = {}
    this.freeze = token
    this.publish()
    return () => {
      if (this.freeze !== token) return
      this.freeze = null
      this.publish()
    }
  }
}
