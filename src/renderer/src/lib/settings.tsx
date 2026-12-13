import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { DEFAULT_SETTINGS, type Settings } from '@shared/types'
import { api } from './api'

interface SettingsContextValue {
  settings: Settings
  /** The theme actually applied, after resolving "system". */
  resolvedTheme: 'dark' | 'light'
  update(patch: Partial<Settings>): Promise<void>
  /** Re-reads settings the main process changed on its own (folder picker, emulator install). */
  reload(): Promise<void>
}

const SettingsContext = createContext<SettingsContextValue | null>(null)

const systemDark = window.matchMedia('(prefers-color-scheme: dark)')

function resolve(theme: Settings['theme']): 'dark' | 'light' {
  if (theme === 'system') return systemDark.matches ? 'dark' : 'light'
  return theme
}

export function SettingsProvider({ children }: { children: ReactNode }): ReactNode {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [systemIsDark, setSystemIsDark] = useState(systemDark.matches)

  useEffect(() => {
    api.settings.get().then(setSettings, () => setSettings(DEFAULT_SETTINGS))
    const onChange = (e: MediaQueryListEvent): void => setSystemIsDark(e.matches)
    systemDark.addEventListener('change', onChange)
    return () => systemDark.removeEventListener('change', onChange)
  }, [])

  const resolvedTheme = settings ? resolve(settings.theme) : 'dark'

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme
  }, [resolvedTheme, systemIsDark])

  const update = useCallback(async (patch: Partial<Settings>) => {
    setSettings((s) => (s ? { ...s, ...patch } : s)) // optimistic
    setSettings(await api.settings.set(patch))
  }, [])

  const reload = useCallback(async () => {
    setSettings(await api.settings.get())
  }, [])

  if (!settings) return null

  return <SettingsContext.Provider value={{ settings, resolvedTheme, update, reload }}>{children}</SettingsContext.Provider>
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error('useSettings must be used inside SettingsProvider')
  return ctx
}
