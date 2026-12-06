import { useSyncExternalStore } from 'react'
import { sessionStore, type SessionStore, type SessionState } from './sessionStore'
export function useSession(store: SessionStore = sessionStore): SessionState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot)
}
