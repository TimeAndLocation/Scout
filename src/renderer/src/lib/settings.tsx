import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { DEFAULT_SETTINGS, type Settings } from '@shared/types'
import { ACCENTS, lightAccentLightness, TONES } from '@shared/theme'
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
const systemReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

function resolve(theme: Settings['theme']): 'dark' | 'light' {
  if (theme === 'system') return systemDark.matches ? 'dark' : 'light'
  return theme
}

export function SettingsProvider({ children }: { children: ReactNode }): ReactNode {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [systemIsDark, setSystemIsDark] = useState(systemDark.matches)
  const [systemReduces, setSystemReduces] = useState(systemReducedMotion.matches)

  useEffect(() => {
    api.settings.get().then(setSettings, () => setSettings(DEFAULT_SETTINGS))
    const unsubscribe = api.settings.onChanged(setSettings)
    const onChange = (e: MediaQueryListEvent): void => setSystemIsDark(e.matches)
    const onMotion = (e: MediaQueryListEvent): void => setSystemReduces(e.matches)
    systemDark.addEventListener('change', onChange)
    systemReducedMotion.addEventListener('change', onMotion)
    return () => {
      unsubscribe()
      systemDark.removeEventListener('change', onChange)
      systemReducedMotion.removeEventListener('change', onMotion)
    }
  }, [])

  const resolvedTheme = settings ? resolve(settings.theme) : 'dark'

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme
  }, [resolvedTheme, systemIsDark])

  const accent = settings?.accent
  const tone = settings?.tone
  useEffect(() => {
    const root = document.documentElement
    const a = ACCENTS[accent ?? 'amber'] ?? ACCENTS.amber
    const t = TONES[tone ?? 'warm'] ?? TONES.warm
    root.style.setProperty('--nh', String(t.hue))
    root.style.setProperty('--nc', String(t.chroma))
    root.style.setProperty('--ah', String(a.dark.h))
    root.style.setProperty('--ac', String(a.dark.c))
    root.style.setProperty('--ahl', String(a.light.h))
    root.style.setProperty('--acl', String(a.light.c))
    root.style.setProperty('--all', String(lightAccentLightness(a.light)))
  }, [accent, tone])

  // The window chrome is sized in window pixels, so CSS divides by this to keep clear of it.
  const uiScale = settings?.uiScale ?? 1
  useEffect(() => {
    document.documentElement.style.setProperty('--zoom', String(uiScale))
  }, [uiScale])

  const cardSize = settings?.cardSize ?? 'medium'
  const compactRows = settings?.compactRows
  useEffect(() => {
    const root = document.documentElement
    root.dataset.cards = cardSize
    if (compactRows) root.dataset.density = 'compact'
    else delete root.dataset.density
  }, [cardSize, compactRows])

  const motion = settings?.motion ?? 'system'
  useEffect(() => {
    const reduce = motion === 'reduce' || (motion === 'system' && systemReduces)
    document.documentElement.dataset.motion = reduce ? 'reduce' : 'full'
  }, [motion, systemReduces])

  const pureBlack = settings?.pureBlack
  const highContrast = settings?.highContrast
  const mica = settings?.mica
  useEffect(() => {
    const root = document.documentElement
    root.toggleAttribute('data-black', !!pureBlack)
    if (highContrast) root.dataset.contrast = 'more'
    else delete root.dataset.contrast
    root.toggleAttribute('data-mica', !!mica && api.supportsMica)
  }, [pureBlack, highContrast, mica])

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
