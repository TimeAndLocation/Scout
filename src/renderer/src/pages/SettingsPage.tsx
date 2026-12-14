import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ExternalLink, Monitor, Moon, Sun } from 'lucide-react'
import { UI_SCALES, type AccentName, type CardSize, type MotionPreference, type StartPage, type ThemePreference, type ToneName, type UiScale } from '@shared/types'
import { ACCENT_NAMES, ACCENTS, lightAccentLightness, TONE_NAMES, TONES } from '@shared/theme'
import type { EmulatorRelease } from '@shared/types'
import { api, errorInfo, type ErrorInfo } from '@renderer/lib/api'

const GBE_REPO = 'https://github.com/Detanup01/gbe_fork'
import { formatBytes, useTorrentClients } from '@renderer/lib/downloads'
import { formatDate, formatRelative } from '@renderer/lib/format'
import { useSettings } from '@renderer/lib/settings'
import { clearAvailabilityCache, useAuthActions, useAuthStatus } from '@renderer/lib/useAvailability'
import { Select } from '@renderer/components/Select'
import { Segmented, Spinner, Switch } from '@renderer/components/ui'
import { FOCUS_EMULATOR } from '@renderer/components/EmulatorNotice'
import { scrollBehavior } from '@renderer/lib/motion'

const REGIONS: Array<[string, string]> = [
  ['us', 'United States'],
  ['gb', 'United Kingdom'],
  ['de', 'Europe'],
  ['ca', 'Canada'],
  ['au', 'Australia'],
  ['br', 'Brazil'],
  ['pl', 'Poland'],
  ['jp', 'Japan'],
  ['in', 'India']
]

/** One swatch per accent preset, drawn in the colour it gives the current theme. */
function AccentPicker({ value, onChange }: { value: AccentName; onChange(value: AccentName): void }): ReactNode {
  const { resolvedTheme } = useSettings()
  return (
    <div className="swatches" role="radiogroup" aria-label="Accent colour">
      {ACCENT_NAMES.map((name) => {
        const preset = ACCENTS[name]
        const { h, c } = resolvedTheme === 'light' ? preset.light : preset.dark
        const l = resolvedTheme === 'light' ? lightAccentLightness(preset.light) : 0.77
        const checked = name === value
        return (
          <button
            key={name}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={preset.label}
            data-tip={preset.label}
            className="swatch"
            style={{ background: `oklch(${l} ${c} ${h})` }}
            onClick={() => onChange(name)}
          >
            {checked && <Check size={14} strokeWidth={3} aria-hidden />}
          </button>
        )
      })}
    </div>
  )
}

function AppearanceSettings(): ReactNode {
  const { settings, resolvedTheme, update } = useSettings()
  return (
    <>
      <div className="setting">
        <div className="label">
          <strong>Theme</strong>
          <p>{settings.theme === 'system' ? 'Following your Windows setting.' : 'Dark, light, or follow your Windows setting.'}</p>
        </div>
        <div className="control">
          <Segmented<ThemePreference>
            label="Theme"
            value={settings.theme}
            onChange={(theme) => void update({ theme })}
            options={[
              { value: 'dark', label: 'Dark', icon: <Moon size={14} /> },
              { value: 'light', label: 'Light', icon: <Sun size={14} /> },
              { value: 'system', label: 'System', icon: <Monitor size={14} /> }
            ]}
          />
        </div>
      </div>
      <div className="setting">
        <div className="label">
          <strong>Accent colour</strong>
          <p>Buttons, links, selection and progress bars.</p>
        </div>
        <div className="control">
          <AccentPicker value={settings.accent} onChange={(accent) => void update({ accent })} />
        </div>
      </div>
      <div className="setting">
        <div className="label">
          <strong>Tone</strong>
          <p>The tint of backgrounds, borders and grey text. Warm graphite, cool slate, or plain grey.</p>
        </div>
        <div className="control">
          <Segmented<ToneName>
            label="Tone"
            value={settings.tone}
            onChange={(tone) => void update({ tone })}
            options={TONE_NAMES.map((tone) => ({ value: tone, label: TONES[tone].label }))}
          />
        </div>
      </div>
      <div className="setting">
        <div className="label">
          <strong>Pure black</strong>
          <p>
            True black backgrounds, which suit OLED screens.
            {resolvedTheme === 'light' && ' Only applies to the dark theme.'}
          </p>
        </div>
        <div className="control">
          <Switch label="Pure black" checked={settings.pureBlack} onChange={(pureBlack) => void update({ pureBlack })} />
        </div>
      </div>
      <div className="setting">
        <div className="label">
          <strong>High contrast</strong>
          <p>Brighter secondary text and stronger borders.</p>
        </div>
        <div className="control">
          <Switch label="High contrast" checked={settings.highContrast} onChange={(highContrast) => void update({ highContrast })} />
        </div>
      </div>
      <div className="setting">
        <div className="label">
          <strong>Colour game pages from their art</strong>
          <p>Each game's page takes its accent from the main colour of its header image. Greyscale art keeps your accent.</p>
        </div>
        <div className="control">
          <Switch label="Colour game pages from their art" checked={settings.gameTint} onChange={(gameTint) => void update({ gameTint })} />
        </div>
      </div>
      <div className="setting">
        <div className="label">
          <strong>Motion</strong>
          <p>
            Reduced turns off slides, fades and sweeping loading placeholders. Spinners keep turning, slowly.
            {settings.motion === 'system' && ' Now following your Windows animation setting.'}
          </p>
        </div>
        <div className="control">
          <Segmented<MotionPreference>
            label="Motion"
            value={settings.motion}
            onChange={(motion) => void update({ motion })}
            options={[
              { value: 'system', label: 'System', icon: <Monitor size={14} /> },
              { value: 'reduce', label: 'Reduced' },
              { value: 'full', label: 'Full' }
            ]}
          />
        </div>
      </div>
      {api.supportsMica && (
        <div className="setting">
          <div className="label">
            <strong>Translucent window</strong>
            <p>Lets your desktop wallpaper tint the sidebar and title bar through Windows 11's Mica effect.</p>
          </div>
          <div className="control">
            <Switch label="Translucent window" checked={settings.mica} onChange={(mica) => void update({ mica })} />
          </div>
        </div>
      )}
    </>
  )
}

function LayoutSettings(): ReactNode {
  const { settings, update } = useSettings()
  return (
    <>
      <div className="setting">
        <div className="label">
          <strong>Interface size</strong>
          <p>
            Scales text and layout together. <kbd className="kbd">Ctrl</kbd> with <kbd className="kbd">+</kbd> or{' '}
            <kbd className="kbd">-</kbd> changes it from anywhere, <kbd className="kbd">Ctrl</kbd> <kbd className="kbd">0</kbd> resets it.
          </p>
        </div>
        <div className="control">
          <Segmented<`${UiScale}`>
            label="Interface size"
            value={`${settings.uiScale}`}
            onChange={(value) => void update({ uiScale: Number(value) as UiScale })}
            options={UI_SCALES.map((scale) => ({ value: `${scale}`, label: `${Math.round(scale * 100)}%` }))}
          />
        </div>
      </div>
      <div className="setting">
        <div className="label">
          <strong>Card size</strong>
          <p>How wide game cards are in the Store. Smaller cards fit more games on screen.</p>
        </div>
        <div className="control">
          <Segmented<CardSize>
            label="Card size"
            value={settings.cardSize}
            onChange={(cardSize) => void update({ cardSize })}
            options={[
              { value: 'small', label: 'Small' },
              { value: 'medium', label: 'Medium' },
              { value: 'large', label: 'Large' }
            ]}
          />
        </div>
      </div>
      <div className="setting">
        <div className="label">
          <strong>Compact rows</strong>
          <p>Tighter rows in Downloads, the Library list and Forum search, so more fit on screen.</p>
        </div>
        <div className="control">
          <Switch label="Compact rows" checked={settings.compactRows} onChange={(compactRows) => void update({ compactRows })} />
        </div>
      </div>
    </>
  )
}

const START_PAGES: Array<{ value: StartPage; label: string }> = [
  { value: 'store', label: 'Store' },
  { value: 'library', label: 'Library' },
  { value: 'downloads', label: 'Downloads' },
  { value: 'forums', label: 'Forum search' },
  { value: 'last', label: 'Where you left off' }
]

function StartupSettings(): ReactNode {
  const { settings, update } = useSettings()
  return (
    <div className="setting">
      <div className="label">
        <strong>Start page</strong>
        <p>The page Scout opens on. Where you left off reopens the last page you had open, except the Browser.</p>
      </div>
      <div className="control">
        <Select label="Start page" value={settings.startPage} options={START_PAGES} onChange={(startPage) => void update({ startPage })} align="right" />
      </div>
    </div>
  )
}

const SECTIONS: Array<[string, string]> = [
  ['settings-appearance', 'Appearance'],
  ['settings-layout', 'Layout'],
  ['settings-startup', 'Startup'],
  ['settings-checker', 'cs.rin.ru checker'],
  ['settings-downloads', 'Downloads'],
  ['settings-steam', 'Steam']
]

/** Section list beside the settings, highlighting the one in view. */
function SettingsIndex(): ReactNode {
  const [current, setCurrent] = useState(SECTIONS[0][0])
  useEffect(() => {
    const root = document.getElementById('content')
    if (!root) return
    // The current section is the one crossing a reading line a quarter of the way down.
    // At the very bottom, a short last section wins only once its heading reaches the upper half.
    const onScroll = (): void => {
      const rootTop = root.getBoundingClientRect().top
      const line = rootTop + root.clientHeight * 0.25
      let next = SECTIONS[0][0]
      for (const [id] of SECTIONS) {
        const el = document.getElementById(id)
        if (el && el.getBoundingClientRect().top <= line) next = id
      }
      if (root.scrollTop + root.clientHeight >= root.scrollHeight - 4) {
        for (const [id] of SECTIONS) {
          const el = document.getElementById(id)
          if (el && el.getBoundingClientRect().top <= rootTop + root.clientHeight * 0.5) next = id
        }
      }
      setCurrent(next)
    }
    onScroll()
    root.addEventListener('scroll', onScroll, { passive: true })
    return () => root.removeEventListener('scroll', onScroll)
  }, [])
  return (
    <nav className="settings-index" aria-label="Settings sections">
      {SECTIONS.map(([id, label]) => (
        <button
          key={id}
          type="button"
          aria-current={current === id ? 'true' : undefined}
          onClick={() => document.getElementById(id)?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })}
        >
          {label}
        </button>
      ))}
    </nav>
  )
}

function AccountSetting(): ReactNode {
  const { data, isFetching } = useAuthStatus()
  const { login, logout, refresh } = useAuthActions()
  const busy = isFetching || login.isPending || logout.isPending || refresh.isPending

  let description: string
  switch (data?.state) {
    case 'signed-in':
      description = data.username ? `Signed in as ${data.username}.` : 'Signed in.'
      break
    case 'signed-out':
      description = 'Not signed in. Download links are hidden from guests.'
      break
    case 'error':
      description = `Couldn't reach cs.rin.ru: ${data.message ?? 'unknown error'}`
      break
    default:
      description = 'Checking…'
  }
  if (data?.checkedAt) description += ` Checked ${formatRelative(data.checkedAt)}.`

  return (
    <div className="setting">
      <div className="label">
        <strong>Account</strong>
        <p>{description}</p>
      </div>
      <div className="control">
        {busy && <Spinner />}
        <button className="btn" disabled={busy} onClick={() => refresh.mutate()}>
          Recheck
        </button>
        {data?.state === 'signed-in' ? (
          <button className="btn" disabled={busy} onClick={() => logout.mutate()}>
            Sign out
          </button>
        ) : (
          <button className="btn primary" disabled={busy} onClick={() => login.mutate()}>
            {login.isPending ? 'Waiting for sign-in…' : 'Sign in'}
          </button>
        )}
      </div>
    </div>
  )
}

function DownloadFolderSetting(): ReactNode {
  const { settings, reload } = useSettings()
  const [error, setError] = useState<string>()
  return (
    <div className="setting">
      <div className="label">
        <strong>Download folder</strong>
        <p className="path-text" title={settings.downloadFolder}>{settings.downloadFolder}</p>
        {error && <p className="setting-error">{error}</p>}
      </div>
      <div className="control">
        <button
          className="btn"
          onClick={async () => {
            setError(undefined)
            try {
              const folder = await api.downloads.chooseFolder()
              if (folder) await reload()
            } catch (err) {
              setError(errorInfo(err).message)
            }
          }}
        >
          Change
        </button>
      </div>
    </div>
  )
}

function TorrentClientSetting(): ReactNode {
  const { settings, update } = useSettings()
  const clients = useTorrentClients()
  const options = [
    ...clients.map((client) => ({ value: client.id, label: client.name })),
    { value: 'system', label: 'System default' },
    { value: 'ask', label: 'Ask each time' }
  ]
  const value = options.some((option) => option.value === settings.torrentClient) ? settings.torrentClient : 'ask'
  const handler = clients.find((client) => client.magnetHandler)
  return (
    <div className="setting">
      <div className="label">
        <strong>Torrent client</strong>
        <p>
          {clients.length
            ? `Opens magnet and .torrent links. Found ${clients.map((client) => client.name).join(', ')}.${handler ? ` Windows sends magnet links to ${handler.name}.` : ''}`
            : 'No supported client found. System default uses the app Windows opens magnet links with. Copy link always works.'}
        </p>
      </div>
      <div className="control">
        <Select label="Torrent client" value={value} options={options} onChange={(torrentClient) => void update({ torrentClient })} align="right" />
      </div>
    </div>
  )
}

function ReleaseFacts({ release }: { release: EmulatorRelease }): ReactNode {
  return (
    <span className="consent-facts">
      <span className="badge">{release.version}</span>
      <span className="badge">{formatBytes(release.size)}</span>
      {release.publishedAt && <span className="badge">{formatDate(release.publishedAt)}</span>}
      <button className="btn ghost sm" onClick={() => void api.openExternal(release.pageUrl)}>
        Release page <ExternalLink size={12} />
      </button>
    </span>
  )
}

function EmulatorSetting(): ReactNode {
  const { settings, update, reload } = useSettings()
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['emulator-status'], queryFn: () => api.emulator.status() })
  const [mode, setMode] = useState<'idle' | 'confirm' | 'update'>('idle')
  const latest = useQuery({ queryKey: ['emulator-latest'], queryFn: () => api.emulator.latest(), enabled: mode !== 'idle', staleTime: 60_000, retry: false })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ErrorInfo>()
  const installed = status.data?.installed
  const damaged = status.data?.damaged
  const release = latest.data
  const rowRef = useRef<HTMLDivElement>(null)
  const location = useLocation()

  // The startup notice links here. Wait a frame so the shell's scroll reset runs first.
  useEffect(() => {
    if ((location.state as typeof FOCUS_EMULATOR | null)?.focus !== FOCUS_EMULATOR.focus) return
    const frame = requestAnimationFrame(() => {
      const row = rowRef.current
      row?.scrollIntoView({ behavior: scrollBehavior(), block: 'center' })
      row?.querySelector<HTMLElement>('[role="switch"]')?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [location.key, location.state])

  async function refresh(): Promise<void> {
    await qc.invalidateQueries({ queryKey: ['emulator-status'] })
    await reload()
  }

  async function install(): Promise<void> {
    if (!release) return
    setBusy(true)
    setError(undefined)
    try {
      await api.emulator.install(release.version)
      setMode('idle')
    } catch (err) {
      setError(errorInfo(err))
    } finally {
      setBusy(false)
      await refresh()
    }
  }

  async function remove(): Promise<void> {
    setBusy(true)
    setError(undefined)
    try {
      await api.emulator.remove()
    } catch (err) {
      setError(errorInfo(err))
    } finally {
      setBusy(false)
      setMode('idle')
      await refresh()
    }
  }

  function toggle(next: boolean): void {
    setError(undefined)
    if (!next) {
      setMode('idle')
      void update({ autoEmulator: false })
    } else if (installed) void update({ autoEmulator: true })
    else setMode(mode === 'confirm' ? 'idle' : 'confirm')
  }

  const upToDate = mode === 'update' && release && installed && release.version === installed.version

  return (
    <div className="setting has-extra" ref={rowRef}>
      <div className="label">
        <strong>Apply Goldberg emulator to Clean Steam files</strong>
        <p>
          {installed
            ? `gbe_fork ${installed.version} is installed. Applied after a Clean Steam files download is extracted.`
            : 'Uses gbe_fork to replace the Steam API DLLs in Clean Steam files downloads, so they run without Steam.'}
        </p>
      </div>
      <div className="control">
        {(busy || status.data?.busy) && <Spinner />}
        <Switch label="Apply Goldberg emulator to Clean Steam files" checked={settings.autoEmulator && !!installed} onChange={toggle} />
      </div>

      {installed && mode !== 'confirm' && (
        <div className="setting-extra row">
          <button className="btn sm" disabled={busy} onClick={() => { setMode('update'); void latest.refetch() }}>
            Check for updates
          </button>
          <button className="btn sm ghost danger" disabled={busy} onClick={() => void remove()}>
            Remove
          </button>
          {mode === 'update' && latest.isFetching && <Spinner />}
          {upToDate && <span className="setting-note">Up to date</span>}
          {mode === 'update' && release && !upToDate && (
            <>
              <span className="setting-note">{release.version} is available</span>
              <ReleaseFacts release={release} />
              <button className="btn sm primary" disabled={busy} onClick={() => void install()}>
                {busy ? 'Updating…' : 'Update'}
              </button>
            </>
          )}
        </div>
      )}

      {!installed && mode === 'confirm' && (
        <div className="setting-extra consent">
          <strong>Install gbe_fork first</strong>
          <ul>
            <li>gbe_fork is the maintained fork of the Goldberg Steam Emulator. Scout downloads it from the Detanup01/gbe_fork releases on GitHub and checks the published checksum.</li>
            <li>It installs to <code>{release?.folder ?? '%APPDATA%\\Scout\\tools\\gbe_fork\\<version>'}</code>. Scout only copies its steam_api DLLs and never runs it.</li>
            <li>Antivirus tools often flag emulator DLLs as false positives and may block the install. If yours does, allow the folder above in it.</li>
            <li>Applying it replaces steam_api.dll and steam_api64.dll in the download folder. The originals are backed up, and Downloads offers Restore.</li>
            <li>Games with extra DRM, such as SteamStub or Denuvo, will not run with it alone.</li>
          </ul>
          <div className="consent-actions">
            {latest.isFetching && <Spinner />}
            {release && <ReleaseFacts release={release} />}
            {latest.isError && <span className="setting-error">{errorInfo(latest.error).message}</span>}
            <span className="consent-buttons">
              <button className="btn sm ghost" disabled={busy} onClick={() => setMode('idle')}>Cancel</button>
              <button className="btn sm primary" disabled={busy || !release} onClick={() => void install()}>
                {busy ? 'Installing…' : 'Install and turn on'}
              </button>
            </span>
          </div>
        </div>
      )}

      {(error || (damaged && mode === 'idle')) && (
        <div className="setting-extra row">
          <span className="setting-error">{error?.message ?? damaged}</span>
          {(error?.code === 'BLOCKED' || (!error && damaged)) && (
            <button className="btn ghost sm" onClick={() => void api.openExternal(GBE_REPO)}>
              gbe_fork on GitHub <ExternalLink size={12} />
            </button>
          )}
          {!error && damaged && (
            <button className="btn sm ghost danger" disabled={busy} onClick={() => void remove()}>
              Remove
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function SettingsPage(): ReactNode {
  const { settings, update } = useSettings()
  const qc = useQueryClient()
  const [cleared, setCleared] = useState(false)
  const [scrolled, setScrolled] = useState(false)

  // The title stays pinned; a hairline appears under it once the form scrolls.
  useEffect(() => {
    const root = document.getElementById('content')
    if (!root) return
    const onScroll = (): void => setScrolled(root.scrollTop > 4)
    onScroll()
    root.addEventListener('scroll', onScroll, { passive: true })
    return () => root.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    if (!cleared) return
    const t = setTimeout(() => setCleared(false), 1800)
    return () => clearTimeout(t)
  }, [cleared])

  return (
    <div className="page settings">
      <header className={`page-header settings-header${scrolled ? ' stuck' : ''}`}>
        <h1 className="page-title">Settings</h1>
      </header>

      <div className="settings-layout">
      <SettingsIndex />
      <div className="settings-body">
      <section className="settings-group" id="settings-appearance">
        <h2>Appearance</h2>
        <AppearanceSettings />
      </section>

      <section className="settings-group" id="settings-layout">
        <h2>Layout</h2>
        <LayoutSettings />
      </section>

      <section className="settings-group" id="settings-startup">
        <h2>Startup</h2>
        <StartupSettings />
      </section>

      <section className="settings-group" id="settings-checker">
        <h2>cs.rin.ru checker</h2>
        <AccountSetting />
        <div className="setting">
          <div className="label">
            <strong>Use sample data</strong>
            <p>
              Availability checks return generated example builds instead of reading cs.rin.ru. Sample links point to example.com.
            </p>
          </div>
          <div className="control">
            <Switch
              label="Use sample data"
              checked={settings.useMockAvailability}
              onChange={(useMockAvailability) => {
                clearAvailabilityCache()
                void update({ useMockAvailability }).then(() => qc.invalidateQueries({ queryKey: ['availability-index'] }))
                void qc.invalidateQueries({ queryKey: ['forums'] })
              }}
            />
          </div>
        </div>
        <div className="setting">
          <div className="label">
            <strong>Uploader badges</strong>
            <p>
              During a check, reads each poster's rank, post count and join date to rate uploads and pick a one-click
              download. Off by default because cs.rin.ru asks that tools collecting information about its members be
              opt-in. Nothing about posters is saved either way.
            </p>
          </div>
          <div className="control">
            <Switch
              label="Uploader badges"
              checked={settings.uploaderBadges}
              onChange={(uploaderBadges) => {
                clearAvailabilityCache()
                void update({ uploaderBadges })
              }}
            />
          </div>
        </div>
      </section>

      <section className="settings-group" id="settings-downloads">
        <h2>Downloads</h2>
        <DownloadFolderSetting />
        <div className="setting">
          <div className="label">
            <strong>Delete archives after extracting</strong>
            <p>Removes the downloaded archive and all its parts once extraction succeeds. Nothing is deleted when extraction fails.</p>
          </div>
          <div className="control">
            <Switch label="Delete archives after extracting" checked={settings.deleteArchives} onChange={(deleteArchives) => void update({ deleteArchives })} />
          </div>
        </div>
        <TorrentClientSetting />
        <EmulatorSetting />
      </section>

      <section className="settings-group" id="settings-steam">
        <h2>Steam</h2>
        <div className="setting">
          <div className="label">
            <strong>Store region</strong>
            <p>Which country's Steam store to browse. Some games are only listed in certain regions.</p>
          </div>
          <div className="control">
            <Select
              label="Store region"
              value={settings.region}
              options={REGIONS.map(([value, label]) => ({ value, label }))}
              onChange={(region) => void update({ region })}
              align="right"
            />
          </div>
        </div>
        <div className="setting">
          <div className="label">
            <strong>Cached data</strong>
            <p>Store pages, search results and build info are cached for a few minutes. Clear them to force a refresh.</p>
          </div>
          <div className="control">
            <button
              className="btn"
              onClick={async () => {
                await api.clearCache()
                clearAvailabilityCache()
                await qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'auth' })
                setCleared(true)
              }}
            >
              {cleared ? 'Cleared' : 'Clear cache'}
            </button>
          </div>
        </div>
      </section>
      </div>
      </div>
    </div>
  )
}
