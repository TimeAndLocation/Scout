import { useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Screenshot } from '@shared/types'

export function ScreenshotGallery({ shots }: { shots: Screenshot[] }): ReactNode {
  const [index, setIndex] = useState(0)
  if (!shots.length) return null
  const current = shots[Math.min(index, shots.length - 1)]

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'ArrowRight') setIndex((i) => (i + 1) % shots.length)
    if (e.key === 'ArrowLeft') setIndex((i) => (i - 1 + shots.length) % shots.length)
  }

  return (
    <div onKeyDown={onKey}>
      <div className="gallery-main">
        <img key={current.full} src={current.full} alt={`Screenshot ${index + 1} of ${shots.length}`} />
      </div>
      <div className="gallery-strip" role="tablist" aria-label="Screenshots">
        {shots.map((s, i) => (
          <button
            key={s.full}
            role="tab"
            aria-current={i === index}
            aria-selected={i === index}
            aria-label={`Screenshot ${i + 1}`}
            onClick={() => setIndex(i)}
          >
            <img src={s.thumb} alt="" loading="lazy" />
          </button>
        ))}
      </div>
    </div>
  )
}
