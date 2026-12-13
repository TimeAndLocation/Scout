import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AuthStatus, AvailabilityResult } from '@shared/types'
import { api, errorInfo, newRequestId, type ErrorInfo } from './api'

export type CheckState =
  | { status: 'idle' }
  | { status: 'running'; stage: string; detail?: string; progress?: number; partial?: AvailabilityResult }
  | { status: 'done'; result: AvailabilityResult }
  | { status: 'failed'; error: ErrorInfo }

/** Results survive navigation for the rest of the session. */
const resultCache = new Map<string, AvailabilityResult>()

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
        if (key) resultCache.set(key, result)
        setState({ status: 'done', result })
      } catch (err) {
        if (requestRef.current !== id) return
        const info = errorInfo(err)
        if (info.code === 'CANCELLED') {
          const kept = partialRef.current
          partialRef.current = undefined
          if (kept) {
            if (key) resultCache.set(key, kept)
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
    [key]
  )

  const cancel = useCallback(() => {
    const id = requestRef.current
    if (!id) return
    const kept = partialRef.current
    requestRef.current = null
    partialRef.current = undefined
    void api.availability.cancel(id)
    if (kept) {
      if (key) resultCache.set(key, kept)
      setState({ status: 'done', result: kept })
    } else {
      setState(initial(key))
    }
  }, [key])

  return { state, run, cancel }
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
