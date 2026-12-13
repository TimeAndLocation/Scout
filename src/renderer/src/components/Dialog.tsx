import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

interface DialogProps {
  title: ReactNode
  /** Line under the title. */
  sub?: ReactNode
  onClose(): void
  children: ReactNode
  footer?: ReactNode
  size?: 'sm' | 'lg'
  /** Shown above the title, full width. */
  cover?: ReactNode
}

/** A centred modal panel. Escape or a click on the scrim closes it, and focus comes back afterwards. */
export function Dialog({ title, sub, onClose, children, footer, size = 'sm', cover }: DialogProps): ReactNode {
  const panelRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    panelRef.current?.focus()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        closeRef.current()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      previous?.focus?.()
    }
  }, [])

  // A portal, so a containing block (container queries, transforms) cannot trap the fixed scrim.
  return createPortal(
    <div className="dialog-scrim" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={panelRef} className={`dialog ${size}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        {cover}
        <header className="dialog-head">
          <div>
            <h2 id={titleId}>{title}</h2>
            {sub && <p>{sub}</p>}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={17} />
          </button>
        </header>
        <div className="dialog-body">{children}</div>
        {footer && <footer className="dialog-foot">{footer}</footer>}
      </div>
    </div>,
    document.body
  )
}
