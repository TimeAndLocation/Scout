// Theme presets shared by main (title bar colours) and renderer (CSS variables).
// tokens.css builds every neutral and accent colour from the numbers here, so a
// preset only changes a hue and a chroma, never a lightness. Lightness is what
// keeps text contrast, so every preset keeps the contrast the defaults have.

import type { AccentName, ToneName } from './types'

export interface HueChroma {
  h: number
  c: number
}

export interface AccentPreset {
  label: string
  /** Hue and chroma of --accent in the dark theme, at lightness 0.77. */
  dark: HueChroma
  /** Hue and chroma of --accent in the light theme, at lightness 0.555. */
  light: HueChroma
}

export const ACCENTS: Record<AccentName, AccentPreset> = {
  amber: { label: 'Amber', dark: { h: 62, c: 0.15 }, light: { h: 48, c: 0.165 } },
  rose: { label: 'Rose', dark: { h: 2, c: 0.15 }, light: { h: 4, c: 0.18 } },
  violet: { label: 'Violet', dark: { h: 300, c: 0.15 }, light: { h: 298, c: 0.19 } },
  blue: { label: 'Blue', dark: { h: 250, c: 0.13 }, light: { h: 256, c: 0.18 } },
  teal: { label: 'Teal', dark: { h: 192, c: 0.12 }, light: { h: 196, c: 0.11 } },
  lime: { label: 'Lime', dark: { h: 128, c: 0.17 }, light: { h: 134, c: 0.15 } }
}

export const ACCENT_NAMES = Object.keys(ACCENTS) as AccentName[]

export interface TonePreset {
  label: string
  /** Hue of every neutral. */
  hue: number
  /** Multiplies the small chroma each neutral carries. 0 gives pure greys. */
  chroma: number
}

export const TONES: Record<ToneName, TonePreset> = {
  warm: { label: 'Warm', hue: 70, chroma: 1 },
  cool: { label: 'Cool', hue: 250, chroma: 1.6 },
  neutral: { label: 'Neutral', hue: 70, chroma: 0 }
}

export const TONE_NAMES = Object.keys(TONES) as ToneName[]

/** Accent chroma for a game tint, from the chroma measured in its art. */
export function tintChroma(measured: number): HueChroma['c'] {
  return Math.min(0.15, Math.max(0.08, measured * 1.1))
}

/**
 * Lightness of --accent in the light theme. Greens and cyans look lighter
 * than oranges at the same OKLCH lightness, so they go a little darker until
 * white on the fill, and --accent-text on --bg and on --accent-soft, all
 * reach 4.6:1. The 0.035 and 0.015 offsets match --accent-text in tokens.css.
 */
export function lightAccentLightness({ h, c }: HueChroma): number {
  const white: Rgb = [1, 1, 1]
  const surface = oklchToSrgb(0.993, 0.002, 80)
  const bg = oklchToSrgb(0.965, 0.004, 80)
  for (let l = 0.555; l > 0.4; l -= 0.005) {
    const fill = oklchToSrgb(l, c, h)
    const text = oklchToSrgb(l - 0.035, c - 0.015, h)
    const soft = fill.map((v, i) => v * 0.12 + surface[i] * 0.88) as Rgb
    if (contrast(white, fill) >= 4.6 && contrast(text, bg) >= 4.6 && contrast(text, soft) >= 4.6) return Math.round(l * 1000) / 1000
  }
  return 0.4
}

type Rgb = [number, number, number]

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map(toLinear)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: Rgb, b: Rgb): number {
  const x = luminance(a)
  const y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

// ---------------------------------------------------------------------------
// Window chrome
// ---------------------------------------------------------------------------

export interface ChromeInput {
  dark: boolean
  tone: ToneName
  pureBlack: boolean
  highContrast: boolean
}

/**
 * Title bar overlay colours. The background mirrors --bg in tokens.css, so keep
 * its lightness and chroma in step with that file. The window button symbols sit
 * between --text-2 and --text-3.
 */
export function chromeColors({ dark, tone, pureBlack, highContrast }: ChromeInput): { color: string; symbolColor: string } {
  const t = TONES[tone] ?? TONES.warm
  if (dark) {
    const bg = pureBlack ? oklchToHex(0, 0, 0) : oklchToHex(0.17, 0.006 * t.chroma, t.hue)
    const symbol = oklchToHex(highContrast ? 0.88 : 0.74, 0.008 * t.chroma, t.hue + 5)
    return { color: bg, symbolColor: symbol }
  }
  return {
    color: oklchToHex(0.965, 0.004 * t.chroma, t.hue + 10),
    symbolColor: oklchToHex(highContrast ? 0.3 : 0.5, 0.01 * t.chroma, t.hue + 2)
  }
}

// ---------------------------------------------------------------------------
// OKLCH <-> sRGB
// ---------------------------------------------------------------------------

const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const toGamma = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)

/** sRGB channels in 0..1, clipped per channel like Chromium does. */
export function oklchToSrgb(l: number, c: number, h: number): [number, number, number] {
  const rad = (h * Math.PI) / 180
  const a = c * Math.cos(rad)
  const b = c * Math.sin(rad)
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  const r = 4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_
  const g = -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_
  const bl = -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_
  return [r, g, bl].map((v) => Math.min(1, Math.max(0, toGamma(v)))) as [number, number, number]
}

export function oklchToHex(l: number, c: number, h: number): string {
  return `#${oklchToSrgb(l, c, h)
    .map((v) => Math.round(v * 255).toString(16).padStart(2, '0'))
    .join('')}`
}

/** sRGB channels in 0..255 to OKLCH. Hue is in degrees, 0..360. */
export function srgbToOklch(r8: number, g8: number, b8: number): { l: number; c: number; h: number } {
  const r = toLinear(r8 / 255)
  const g = toLinear(g8 / 255)
  const b = toLinear(b8 / 255)
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_
  const h = (Math.atan2(B, A) * 180) / Math.PI
  return { l: L, c: Math.hypot(A, B), h: h < 0 ? h + 360 : h }
}
