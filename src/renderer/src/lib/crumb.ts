import { useEffect, useSyncExternalStore } from 'react'

// The title of the page shown under a sidebar section (a game page), for the
// breadcrumb in the title bar. Pages set it; the shell reads it.

let crumb = ''
const listeners = new Set<() => void>()

function set(next: string): void {
  if (next === crumb) return
  crumb = next
  for (const listener of listeners) listener()
}

export function useCrumb(): string {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => crumb
  )
}

/** Names the current page in the breadcrumb while it is mounted. */
export function useSetCrumb(title: string): void {
  useEffect(() => {
    set(title)
    return () => set('')
  }, [title])
}
