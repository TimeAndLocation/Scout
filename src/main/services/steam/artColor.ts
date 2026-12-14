import { nativeImage } from 'electron'
import { AppError } from '@shared/ipc'
import { srgbToOklch } from '@shared/theme'
import type { ArtColor } from '@shared/types'
import { request } from '../http'

// Only Steam's image CDNs. The renderer passes the URL, so anything else is refused.
const STEAM_IMAGE = /^https:\/\/(?:[a-z0-9-]+\.)*(?:steamstatic\.com|akamaihd\.net)\/[^\s]*$/i

const SAMPLE_WIDTH = 48
const HUE_BINS = 36
/** Below this share of colourful pixels the art counts as greyscale. */
const MIN_COLOURFUL = 0.06

const cache = new Map<string, Promise<ArtColor | null>>()

/** The main hue of a Steam image, weighted towards saturated mid-tones. Cached per URL for the session. */
export function artColor(url: unknown): Promise<ArtColor | null> {
  if (typeof url !== 'string' || !STEAM_IMAGE.test(url)) return Promise.reject(new AppError('UNKNOWN', 'Not a Steam image URL'))
  let pending = cache.get(url)
  if (!pending) {
    pending = measure(url)
    // A failed fetch can be retried later; a measured result stays.
    pending.catch(() => cache.delete(url))
    cache.set(url, pending)
  }
  return pending
}

async function measure(url: string): Promise<ArtColor | null> {
  const res = await request(url, { timeoutMs: 10_000 })
  const image = nativeImage.createFromBuffer(Buffer.from(await res.arrayBuffer()))
  if (image.isEmpty()) return null
  const small = image.resize({ width: SAMPLE_WIDTH, quality: 'good' })
  const { width, height } = small.getSize()
  // Skia's native order on Windows and Linux: blue, green, red, alpha.
  const px = small.toBitmap()

  const weights = new Float64Array(HUE_BINS)
  const sinSum = new Float64Array(HUE_BINS)
  const cosSum = new Float64Array(HUE_BINS)
  const chromaSum = new Float64Array(HUE_BINS)
  let colourful = 0
  const total = width * height

  for (let i = 0; i + 3 < px.length; i += 4) {
    if (px[i + 3] < 128) continue
    const { l, c, h } = srgbToOklch(px[i + 2], px[i + 1], px[i])
    if (c < 0.05 || l < 0.25 || l > 0.92) continue
    colourful++
    // Saturated pixels near mid lightness say the most about the art's colour.
    const w = c * (1 - Math.abs(l - 0.62))
    const bin = Math.floor(h / (360 / HUE_BINS)) % HUE_BINS
    const rad = (h * Math.PI) / 180
    weights[bin] += w
    sinSum[bin] += Math.sin(rad) * w
    cosSum[bin] += Math.cos(rad) * w
    chromaSum[bin] += c * w
  }

  if (total === 0 || colourful / total < MIN_COLOURFUL) return null

  // The strongest run of three neighbouring bins wins, so a hue split across a bin edge still counts once.
  let best = 0
  let bestWeight = -1
  for (let b = 0; b < HUE_BINS; b++) {
    const w = weights[(b + HUE_BINS - 1) % HUE_BINS] + weights[b] + weights[(b + 1) % HUE_BINS]
    if (w > bestWeight) {
      bestWeight = w
      best = b
    }
  }
  let sin = 0
  let cos = 0
  let chroma = 0
  for (const b of [(best + HUE_BINS - 1) % HUE_BINS, best, (best + 1) % HUE_BINS]) {
    sin += sinSum[b]
    cos += cosSum[b]
    chroma += chromaSum[b]
  }
  const hue = (Math.atan2(sin, cos) * 180) / Math.PI
  return { h: Math.round(hue < 0 ? hue + 360 : hue), c: Math.round((chroma / bestWeight) * 1000) / 1000 }
}
