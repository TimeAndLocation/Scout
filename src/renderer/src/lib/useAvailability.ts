import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { withoutUploaders } from '@shared/availability'
import type { AuthStatus, AvailabilityResult, AvailabilitySummary } from '@shared/types'
import { api, errorInfo, newRequestId, type ErrorInfo } from './api'

export type CheckState =
  | { status: 'idle' }
  | { status: 'running'; stage: string; detail?: string; progress?: number; partial?: AvailabilityResult }
  | { status: 'done'; result: AvailabilityResult }
  | { status: 'failed'; error: ErrorInfo }

/**
 * Results survive navigation for the rest of the session, minus uploader
 * details: those stay only while the page that ran the check is open.
 */
const resultCache = new Map<string, AvailabilityResult>()

function keep(key: string | null, result: AvailabilityResult): void {
  if (key) resultCache.set(key, withoutUploaders(result))
}

export function clearAvailabilityCache(): void {
  resultCache.clear()
}

function initial(key: string | null): CheckState {
  const hit = key ? resultCache.get(key) : undefined
  return hit ? { status: 'done', result: hit } : { status: 'idle' }
}

/**
 * Runs an availability check with live progress and cancel support.
 * `key` identifies what is being checked (e.g. "game:730"); a cached result
 * for the same key is shown immediately.
 */
export function useAvailabilityCheck(key: string | null) {
  const qc = useQueryClient()
  const [state, setState] = useState<CheckState>(() => initial(key))
  const requestRef = useRef<string | null>(null)
  const partialRef = useRef<AvailabilityResult | undefined>(undefined)

  useEffect(() => {
    partialRef.current = undefined
    setState(initial(key))
    return () => {
      if (requestRef.current) void api.availability.cancel(requestRef.current)
      requestRef.current = null
      partialRef.current = undefined
    }
  }, [key])

  useEffect(
    () =>
      api.availability.onProgress((p) => {
        if (p.requestId === requestRef.current) {
          if (p.partial) partialRef.current = p.partial
          setState((prev) => ({
            status: 'running',
            stage: p.stage,
            detail: p.detail,
            progress: p.progress ?? (prev.status === 'running' ? prev.progress : undefined),
            partial: p.partial ?? (prev.status === 'running' ? prev.partial : undefined)
          }))
        }
      }),
    []
  )

  const run = useCallback(
    async (task: (requestId: string) => Promise<AvailabilityResult>) => {
      const id = newRequestId()
      requestRef.current = id
      partialRef.current = undefined
      setState({ status: 'running', stage: 'Starting' })
      try {
        const result = await task(id)
        if (requestRef.current !== id) return
        partialRef.current = undefined
        keep(key, result)
        setState({ status: 'done', result })
        void qc.invalidateQueries({ queryKey: ['availability-index'] })
      } catch (err) {
        if (requestRef.current !== id) return
        const info = errorInfo(err)
        if (info.code === 'CANCELLED') {
          const kept = partialRef.current
          partialRef.current = undefined
          if (kept) {
            keep(key, kept)
            setState({ status: 'done', result: kept })
          } else {
            setState(initial(key))
          }
        } else {
          partialRef.current = undefined
          setState({ status: 'failed', error: info })
        }
      } finally {
        if (requestRef.current === id) requestRef.current = null
      }
    },
    [key, qc]
  )

  const cancel = useCallback(() => {
    const id = requestRef.current
    if (!id) return
    const kept = partialRef.current
    requestRef.current = null
    partialRef.current = undefined
    void api.availability.cancel(id)
    if (kept) {
      keep(key, kept)
      setState({ status: 'done', result: kept })
    } else {
      setState(initial(key))
    }
  }, [key])

  return { state, run, cancel }
}

const NO_CHECKS: Record<number, AvailabilitySummary> = {}

/**
 * The last finished check per Steam app, read from a local file in the main
 * process. Never starts a check, so grids can use it freely.
 */
export function useCachedChecks(): Record<number, AvailabilitySummary> {
  const { data } = useQuery({
    queryKey: ['availability-index'],
    queryFn: () => api.availability.cached(),
    staleTime: Infinity
  })
  return data ?? NO_CHECKS
}

export function useAuthStatus() {
  return useQuery<AuthStatus>({
    queryKey: ['auth'],
    queryFn: () => api.auth.status(),
    staleTime: Infinity,
    retry: false
  })
}

export function useAuthActions() {
  const qc = useQueryClient()
  const sessionChanged = (status: AuthStatus): void => {
    clearAvailabilityCache()
    qc.setQueryData(['auth'], status)
    qc.removeQueries({ queryKey: ['forums'], type: 'inactive' })
  }
  const login = useMutation({
    mutationFn: () => api.auth.openLogin(),
    onSuccess: sessionChanged
  })
  const logout = useMutation({
    mutationFn: () => api.auth.logout(),
    onSuccess: sessionChanged
  })
  const refresh = useMutation({
    mutationFn: () => api.auth.status(true),
    onSuccess: (status) => qc.setQueryData(['auth'], status)
  })
  return { login, logout, refresh }
}
