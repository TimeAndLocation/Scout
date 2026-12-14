import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, ImageIcon } from 'lucide-react'
import type { Screenshot } from '@shared/types'
import { scrollBehavior } from '@renderer/lib/motion'

export function ScreenshotGallery({ shots }: { shots: Screenshot[] }): ReactNode {
  const [index, setIndex] = useState(0)
  const [loadedSrc, setLoadedSrc] = useState<string>()
  const stripRef = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ start: true, end: true })

  useEffect(() => {
    const el = stripRef.current
    if (!el) return
    const update = (): void => setEdges({ start: el.scrollLeft <= 1, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 })
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      ro.disconnect()
    }
  }, [shots.length])

  // Keep the selected thumbnail in view.
  // Only the strip scrolls; scrollIntoView would move the whole page too.
  useEffect(() => {
    const el = stripRef.current
    const thumb = el?.children[index] as HTMLElement | undefined
    if (!el || !thumb) return
    const left = thumb.offsetLeft - el.offsetLeft
    if (left < el.scrollLeft) el.scrollTo({ left, behavior: scrollBehavior() })
    else if (left + thumb.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollTo({ left: left + thumb.offsetWidth - el.clientWidth, behavior: scrollBehavior() })
  }, [index])

  if (!shots.length) return null
  const current = shots[Math.min(index, shots.length - 1)]

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'ArrowRight') setIndex((i) => (i + 1) % shots.length)
    if (e.key === 'ArrowLeft') setIndex((i) => (i - 1 + shots.length) % shots.length)
  }
  const page = (dir: 1 | -1): void => {
    const el = stripRef.current
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: scrollBehavior() })
  }

  return (
    <div onKeyDown={onKey}>
      <div className={`gallery-main${loadedSrc === current.full ? '' : ' loading'}`}>
        <img
          key={current.full}
          src={current.full}
          alt={`Screenshot ${index + 1} of ${shots.length}`}
          ref={(el) => {
            if (el?.complete && el.naturalWidth > 0 && loadedSrc !== current.full) setLoadedSrc(current.full)
          }}
          onLoad={() => setLoadedSrc(current.full)}
        />
        {loadedSrc !== current.full && (
          <span className="gallery-loading" aria-hidden>
            <ImageIcon size={28} strokeWidth={1.5} />
            <span className="num">
              Loading screenshot {index + 1} of {shots.length}
            </span>
          </span>
        )}
      </div>
      <div className="gallery-strip-wrap">
        <div className="gallery-strip" role="tablist" aria-label="Screenshots" ref={stripRef}>
          {shots.map((s, i) => (
            <button
              key={s.full}
              role="tab"
              aria-current={i === index}
              aria-selected={i === index}
              aria-label={`Screenshot ${i + 1}`}
              onClick={() => setIndex(i)}
            >
              <img
                src={s.thumb}
                alt=""
                loading="lazy"
                onLoad={(e) => {
                  const button = e.currentTarget.parentElement
                  if (button) button.dataset.loaded = 'true'
                }}
              />
            </button>
          ))}
        </div>
        {!edges.start && (
          <button className="gallery-arrow prev tip-start" aria-label="Earlier screenshots" data-tip="Earlier screenshots" onClick={() => page(-1)}>
            <ChevronLeft size={18} />
          </button>
        )}
        {!edges.end && (
          <button className="gallery-arrow next tip-end" aria-label="More screenshots" data-tip="More screenshots" onClick={() => page(1)}>
            <ChevronRight size={18} />
          </button>
        )}
      </div>
    </div>
  )
}
