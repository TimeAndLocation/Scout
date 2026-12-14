import { Notification } from 'electron'
import type { DownloadEntry } from '@shared/types'
import { onDownloadOutcome, type DownloadOutcome } from './downloads/manager'
import { libraryIdForDownload } from './library/store'
import { getSettings } from './services/settings'

// Windows notifications for downloads that finish, fail or need the browser. They only show
// while Scout is not the window in front; in front, the Downloads badge already says it.

/** Notifications are dropped once garbage collected, clicks included. Keep them until they close. */
const live = new Set<Notification>()

function shorten(text: string, max = 180): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

function message(outcome: DownloadOutcome, entry: DownloadEntry): { title: string; body: string; path: string } {
  if (outcome === 'finished') {
    const gameId = libraryIdForDownload(entry.id)
    if (gameId) return { title: `${entry.game} is ready`, body: 'Downloaded and extracted. Play it from your Library.', path: `/library/${gameId}` }
    return { title: `${entry.game} finished downloading`, body: entry.notice ?? 'The files are in your download folder.', path: '/downloads' }
  }
  if (outcome === 'browser') {
    return { title: `${entry.game} needs the browser`, body: entry.notice ?? 'The link opened a web page instead of a file.', path: '/downloads' }
  }
  return { title: `${entry.game} did not download`, body: entry.error ?? 'The download failed.', path: '/downloads' }
}

export function setupAlerts(isInFront: () => boolean, show: (path: string) => void): void {
  onDownloadOutcome((outcome, entry) => {
    const settings = getSettings()
    if (outcome === 'finished' ? !settings.notifyFinished : !settings.notifyFailed) return
    if (isInFront() || !Notification.isSupported()) return
    const { title, body, path } = message(outcome, entry)
    const notification = new Notification({ title, body: shorten(body), silent: !settings.alertSound })
    live.add(notification)
    const forget = (): void => {
      live.delete(notification)
    }
    notification.on('click', () => {
      forget()
      show(path)
    })
    notification.on('close', forget)
    notification.on('failed', (_event, error) => {
      forget()
      console.warn('[alerts] notification failed', error)
    })
    notification.show()
  })
}
