import { useMemo, type MouseEvent, type ReactNode } from 'react'
import DOMPurify from 'dompurify'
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

export function SteamHtml({ html, className = '' }: { html: string; className?: string }): ReactNode {
  const clean = useMemo(() => sanitize(html), [html])

  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const a = (e.target as HTMLElement).closest('a')
    if (!a) return
    e.preventDefault()
    const href = a.getAttribute('href')
    if (href && /^https?:/i.test(href)) void api.openExternal(unwrapLink(href))
  }

  return <div className={`steam-html ${className}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: clean }} />
}
