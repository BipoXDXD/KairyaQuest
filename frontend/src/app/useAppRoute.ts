import { useSyncExternalStore } from 'react'
import { getAppRouteSnapshot, subscribeAppRoute } from './navigationStore'
import type { AppRoute } from './routes'

export function useAppRoute(): AppRoute {
  return useSyncExternalStore(subscribeAppRoute, getAppRouteSnapshot)
}
