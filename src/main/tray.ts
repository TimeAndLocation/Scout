import { Menu, nativeImage, Tray, type NativeImage } from 'electron'
import { ACCENTS, oklchToSrgb } from '@shared/theme'
import type { DownloadEntry } from '@shared/types'
import { listDownloads, onDownloadsChanged } from './downloads/manager'
import { getSettings, onSettingsChange } from './services/settings'

// The notification-area icon shown while Close to tray is on. Clicking it opens Scout;
// its menu opens Scout or Downloads, or quits.

interface TrayActions {
  /** Shows the window, on this page when given. */
  show(path?: string): void
  quit(): void
}

let tray: Tray | null = null
let actions: TrayActions
let lastActive = -1

const ACTIVE = new Set<DownloadEntry['status']>(['queued', 'downloading', 'extracting', 'patching'])

/**
 * Scout's mark, drawn in code since the app ships no icon files: a rounded square in the
 * accent colour with a radar ring and dot in dark ink. Supersampled for smooth edges.
 */
function drawMark(size: number): Buffer {
  const accent = ACCENTS[getSettings().accent] ?? ACCENTS.amber
  const fill = oklchToSrgb(0.77, accent.dark.c, accent.dark.h).map((v) => v * 255)
  const ink = oklchToSrgb(0.22, 0.04, accent.dark.h).map((v) => v * 255)
  const out = Buffer.alloc(size * size * 4)
  const samples = 4
  const radius = size * 0.24
  const inside = (x: number, y: number): boolean => {
    // Rounded square covering the whole icon.
    const dx = Math.max(radius - x, 0, x - (size - radius))
    const dy = Math.max(radius - y, 0, y - (size - radius))
    return dx * dx + dy * dy <= radius * radius
  }
  const isInk = (x: number, y: number): boolean => {
    const cx = size / 2
    const d = Math.hypot(x - cx, y - cx)
    const ring = Math.abs(d - size * 0.27) <= size * 0.065
    const dot = d <= size * 0.11
    return ring || dot
  }
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let cover = 0
      let inkCover = 0
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const x = px + (sx + 0.5) / samples
          const y = py + (sy + 0.5) / samples
          if (!inside(x, y)) continue
          cover++
          if (isInk(x, y)) inkCover++
        }
      }
      const total = samples * samples
      const alpha = cover / total
      const mix = cover ? inkCover / cover : 0
      const rgb = fill.map((value, i) => value * (1 - mix) + ink[i] * mix)
      const at = (py * size + px) * 4
      // BGRA, premultiplied.
      out[at] = Math.round(rgb[2] * alpha)
      out[at + 1] = Math.round(rgb[1] * alpha)
      out[at + 2] = Math.round(rgb[0] * alpha)
      out[at + 3] = Math.round(alpha * 255)
    }
  }
  return out
}

function trayImage(): NativeImage {
  const image = nativeImage.createEmpty()
  for (const [size, scaleFactor] of [
    [16, 1],
    [20, 1.25],
    [24, 1.5],
    [32, 2]
  ] as const) {
    const png = nativeImage.createFromBitmap(drawMark(size), { width: size, height: size }).toPNG()
    image.addRepresentation({ scaleFactor, buffer: png })
  }
  return image
}

function refresh(entries: DownloadEntry[]): void {
  if (!tray) return
  const active = entries.filter((entry) => ACTIVE.has(entry.status)).length
  if (active === lastActive) return
  lastActive = active
  tray.setToolTip(active ? `Scout, ${active} ${active === 1 ? 'download' : 'downloads'} in progress` : 'Scout')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Scout', click: () => actions.show() },
      { label: active ? `Downloads (${active} in progress)` : 'Downloads', click: () => actions.show('/downloads') },
      { type: 'separator' },
      { label: 'Quit Scout', click: () => actions.quit() }
    ])
  )
}

function sync(): void {
  const wanted = getSettings().closeToTray
  if (wanted && !tray) {
    tray = new Tray(trayImage())
    tray.on('click', () => actions.show())
    lastActive = -1
    refresh(listDownloads())
  } else if (!wanted && tray) {
    tray.destroy()
    tray = null
  }
}

export function setupTray(trayActions: TrayActions): void {
  actions = trayActions
  sync()
  onSettingsChange((next, previous) => {
    if (next.closeToTray !== previous.closeToTray) sync()
    else if (tray && next.accent !== previous.accent) tray.setImage(trayImage())
  })
  onDownloadsChanged(refresh)
}
