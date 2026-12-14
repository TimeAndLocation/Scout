import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { Settings } from 'lucide-react'
import { useSettings } from '@renderer/lib/settings'
import { Dialog } from './Dialog'

/** Location state that asks the Settings page to scroll to the emulator switch. */
export const FOCUS_EMULATOR = { focus: 'emulator' } as const

/** Survives remounts, so the notice shows at most once per launch. */
let shownThisLaunch = false

/**
 * Tells the user, once per launch, that Scout can apply gbe_fork to Clean Steam
 * files downloads. Skipped once the user ticks "Don't show this again".
 */
export function EmulatorNotice(): ReactNode {
  const { settings, update } = useSettings()
  const navigate = useNavigate()
  const [open, setOpen] = useState(() => !shownThisLaunch && !settings.hideEmulatorNotice)
  const [dontShow, setDontShow] = useState(false)

  useEffect(() => {
    if (open) shownThisLaunch = true
  }, [open])

  if (!open) return null

  function close(): void {
    setOpen(false)
    if (dontShow) void update({ hideEmulatorNotice: true })
  }

  function openSettings(): void {
    close()
    navigate('/settings', { state: FOCUS_EMULATOR })
  }

  return (
    <Dialog
      title="Run Clean Steam files without Steam"
      sub="New in Settings, under Downloads."
      onClose={close}
      footer={
        <>
          <label className="check-line">
            <input type="checkbox" checked={dontShow} onChange={(event) => setDontShow(event.target.checked)} />
            <span>Don't show this again</span>
          </label>
          <span className="spacer" />
          <button className="btn" onClick={close}>
            Close
          </button>
          <button className="btn primary" onClick={openSettings}>
            <Settings size={15} /> Open settings
          </button>
        </>
      }
    >
      <p className="notice-text">
        Scout can apply gbe_fork, the maintained fork of the Goldberg Steam Emulator, to Clean Steam files downloads. After a
        download is extracted, it replaces the Steam API DLLs so the game runs without Steam. The original DLLs are backed up.
      </p>
      {settings.autoEmulator ? (
        <p className="notice-text">
          <strong>Apply Goldberg emulator to Clean Steam files</strong> is on. You can update gbe_fork or turn it off in Settings.
        </p>
      ) : (
        <p className="notice-text">
          Turn on <strong>Apply Goldberg emulator to Clean Steam files</strong> in Settings to use it. Scout installs gbe_fork the
          first time you switch it on.
        </p>
      )}
    </Dialog>
  )
}
