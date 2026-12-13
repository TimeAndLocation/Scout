import { useEffect, useMemo, useRef, type MouseEvent, type ReactNode } from 'react'
import DOMPurify from 'dompurify'
import { titleCaseCaps } from '@shared/text'
import { api } from '@renderer/lib/api'

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'IMG') {
    node.setAttribute('loading', 'lazy')
    node.setAttribute('decoding', 'async')
  }
  if (node.tagName === 'VIDEO') {
    // Steam embeds short looping clips; keep them silent and inline.
    node.setAttribute('muted', '')
    node.setAttribute('playsinline', '')
  }
})

function sanitize(html: string): string {
  return DOMPurify.sanitize(html, {
    ADD_TAGS: ['video', 'source'],
    ADD_ATTR: ['autoplay', 'muted', 'loop', 'playsinline', 'poster'],
    FORBID_TAGS: ['iframe', 'form', 'input', 'style'],
    FORBID_ATTR: ['style', 'onerror', 'onload']
  })
}

/** Steam wraps outbound links in a link filter; unwrap so the real URL opens. */
function unwrapLink(href: string): string {
  try {
    const u = new URL(href)
    if (u.pathname.startsWith('/linkfilter')) return u.searchParams.get('u') ?? u.searchParams.get('url') ?? href
  } catch {
    /* relative or malformed */
  }
  return href
}

/** Steam's banner images are about 600px; widen those to the column so they line up with the gallery. */
function useWideMedia(ref: React.RefObject<HTMLDivElement | null>, html: string): void {
  useEffect(() => {
    const root = ref.current
    if (!root) return
    const cleanups: Array<() => void> = []
    const mark = (el: HTMLImageElement | HTMLVideoElement): void => {
      const width = el instanceof HTMLImageElement ? el.naturalWidth : el.videoWidth
      el.classList.toggle('wide', width >= 540)
    }
    for (const el of root.querySelectorAll<HTMLImageElement | HTMLVideoElement>('img, video')) {
      const ready = el instanceof HTMLImageElement ? el.complete && el.naturalWidth > 0 : el.readyState >= 1
      if (ready) mark(el)
      const type = el instanceof HTMLImageElement ? 'load' : 'loadedmetadata'
      const handler = (): void => mark(el)
      el.addEventListener(type, handler)
      cleanups.push(() => el.removeEventListener(type, handler))
    }
    return () => cleanups.forEach((fn) => fn())
  }, [ref, html])
}

/**
 * Many developers type headings in capitals. Those become title case, which keeps
 * proper nouns capitalised (lowercasing to sentence case would not), and read as
 * ordinary headings at body size or larger.
 */
function useCapsHeadings(ref: React.RefObject<HTMLDivElement | null>, html: string): void {
  useEffect(() => {
    const root = ref.current
    if (!root) return
    for (const el of root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, .bb_tag')) {
      const text = el.textContent?.trim() ?? ''
      const letters = text.replace(/[^\p{L}]/gu, '')
      if (letters.length < 4 || letters !== letters.toUpperCase() || letters === letters.toLowerCase()) continue
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let first = true
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const value = node.nodeValue ?? ''
        if (!value.trim()) continue
        node.nodeValue = titleCaseCaps(value, first)
        first = false
      }
    }
  }, [ref, html])
}

const INLINE = new Set(['A', 'B', 'STRONG', 'I', 'EM', 'U', 'SPAN', 'BR', 'SUP', 'SUB', 'SMALL', 'CODE', 'STRIKE', 'S'])

/**
 * Steam's about text is mostly bare text and <br>s at the top level, which no
 * selector can give a reading measure. Wrap each run of inline content in a
 * block so text keeps a ~68ch line while images and video keep the full column.
 */
function useProseRuns(ref: React.RefObject<HTMLDivElement | null>, html: string, enabled: boolean): void {
  useEffect(() => {
    const root = ref.current
    if (!root || !enabled) return
    let run: HTMLDivElement | undefined
    for (const node of [...root.childNodes]) {
      const inline =
        node.nodeType === Node.TEXT_NODE ||
        (node instanceof HTMLElement && INLINE.has(node.tagName) && !node.querySelector('img, video'))
      if (!inline) {
        run = undefined
        continue
      }
      if (!run) {
        if (node.nodeType === Node.TEXT_NODE && !node.nodeValue?.trim()) continue
        run = document.createElement('div')
        run.className = 'prose-run'
        root.insertBefore(run, node)
      }
      run.appendChild(node)
    }
  }, [ref, html, enabled])
}

export function SteamHtml({ html, className = '', prose = false }: { html: string; className?: string; prose?: boolean }): ReactNode {
  const clean = useMemo(() => sanitize(html), [html])
  const ref = useRef<HTMLDivElement>(null)
  useWideMedia(ref, clean)
  useCapsHeadings(ref, clean)
  useProseRuns(ref, clean, prose)

  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const a = (e.target as HTMLElement).closest('a')
    if (!a) return
    e.preventDefault()
    const href = a.getAttribute('href')
    if (href && /^https?:/i.test(href)) void api.openExternal(unwrapLink(href))
  }

  return <div ref={ref} className={`steam-html${prose ? ' prose' : ''} ${className}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: clean }} />
}
