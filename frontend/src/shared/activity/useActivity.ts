import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react'
import type { ActivityPort, ActivitySnapshot } from '../types/activity'

const UNMANAGED_SNAPSHOT: ActivitySnapshot = Object.freeze({
  revision: 0,
  busy: false,
  frozen: false,
})
const noop = () => undefined
const acquire = () => noop

export const UNMANAGED_ACTIVITY: ActivityPort = {
  getSnapshot: () => UNMANAGED_SNAPSHOT,
  subscribe: () => noop,
  tryStart: acquire,
  tryFreeze: acquire,
}

const ActivityContext = createContext<ActivityPort>(UNMANAGED_ACTIVITY)

export const ActivityProvider = ActivityContext.Provider

export function useActivity(activity?: ActivityPort): {
  port: ActivityPort
  snapshot: ActivitySnapshot
} {
  const inherited = useContext(ActivityContext)
  const port = activity ?? inherited
  const snapshot = useSyncExternalStore(port.subscribe, port.getSnapshot)
  return { port, snapshot }
}

export function runSyncActivity(port: ActivityPort, action: () => void): boolean {
  const release = port.tryStart()
  if (release === null) return false
  try {
    action()
    return true
  } finally {
    release()
  }
}

export function useFlightActivity(
  port: ActivityPort,
  inFlight: boolean,
): Readonly<{ begin: () => boolean; abort: () => void }> {
  const releaseRef = useRef<(() => void) | null>(null)
  const abort = useCallback(() => {
    releaseRef.current?.()
    releaseRef.current = null
  }, [])
  useEffect(() => {
    if (!inFlight && releaseRef.current !== null) {
      abort()
    }
  }, [inFlight, abort])
  useEffect(() => abort, [abort])
  const begin = useCallback(() => {
    if (releaseRef.current !== null) return true
    const release = port.tryStart()
    if (release === null) return false
    releaseRef.current = release
    return true
  }, [port])
  return useMemo(() => ({ begin, abort }), [begin, abort])
}
