import { useEffect, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Monitor, Moon, Sun } from 'lucide-react'
import type { ThemePreference } from '@shared/types'
import { api } from '@renderer/lib/api'
import { formatRelative } from '@renderer/lib/format'
import { useSettings } from '@renderer/lib/settings'
import { clearAvailabilityCache, useAuthActions, useAuthStatus } from '@renderer/lib/useAvailability'
import { Segmented, Spinner, Switch } from '@renderer/components/ui'

const REGIONS: Array<[string, string]> = [
  ['us', 'United States (USD)'],
  ['gb', 'United Kingdom (GBP)'],
  ['de', 'Europe (EUR)'],
  ['ca', 'Canada (CAD)'],
  ['au', 'Australia (AUD)'],
  ['br', 'Brazil (BRL)'],
  ['pl', 'Poland (PLN)'],
  ['jp', 'Japan (JPY)'],
  ['in', 'India (INR)']
]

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
        <button className="btn ghost" disabled={busy} onClick={() => refresh.mutate()}>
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

export function SettingsPage(): ReactNode {
  const { settings, update } = useSettings()
  const qc = useQueryClient()
  const [cleared, setCleared] = useState(false)

  useEffect(() => {
    if (!cleared) return
    const t = setTimeout(() => setCleared(false), 1800)
    return () => clearTimeout(t)
  }, [cleared])

  return (
    <div className="page settings">
      <header className="page-header">
        <h1 className="page-title">Settings</h1>
      </header>

      <section className="settings-group">
        <h2>Appearance</h2>
        <div className="setting">
          <div className="label">
            <strong>Theme</strong>
            <p>System follows your Windows setting.</p>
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
      </section>

      <section className="settings-group">
        <h2>cs.rin.ru checker</h2>
        <AccountSetting />
        <div className="setting">
          <div className="label">
            <strong>Use sample data</strong>
            <p>
              Availability checks return generated example builds instead of reading cs.rin.ru. Useful while the forum
              checker is being built. Sample links point to example.com.
            </p>
          </div>
          <div className="control">
            <Switch
              label="Use sample data"
              checked={settings.useMockAvailability}
              onChange={(useMockAvailability) => {
                clearAvailabilityCache()
                void update({ useMockAvailability })
                void qc.invalidateQueries({ queryKey: ['forums'] })
              }}
            />
          </div>
        </div>
      </section>

      <section className="settings-group">
        <h2>Steam</h2>
        <div className="setting">
          <div className="label">
            <strong>Store region</strong>
            <p>Sets the currency and which games show up, the same as the Steam store's country.</p>
          </div>
          <div className="control">
            <select
              className="select"
              aria-label="Store region"
              value={settings.region}
              onChange={(e) => void update({ region: e.target.value })}
            >
              {REGIONS.map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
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
  )
}
