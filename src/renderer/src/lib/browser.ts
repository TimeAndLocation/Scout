import { useSyncExternalStore } from 'react'
import type { InAppBrowserState } from '@shared/types'
import { api } from './api'

const INITIAL: InAppBrowserState = {
  open: false,
  focusCount: 0,
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  adblockEnabled: true,
  adblockCount: 0
}

let state: InAppBrowserState = INITIAL
let loaded = false
const listeners = new Set<() => void>()

function emit(next: InAppBrowserState): void {
  state = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!loaded) {
    loaded = true
    api.browser.onChanged((next) => emit(next))
    void api.browser.state().then((next) => emit(next))
  }
  return () => listeners.delete(listener)
}

export function useBrowserState(): InAppBrowserState {
  return useSyncExternalStore(subscribe, () => state)
}
