import type { ReactNode } from 'react'
import { useNavigate, useRouteError } from 'react-router'
import { AlertTriangle } from 'lucide-react'
import { StatePanel } from '@renderer/components/ui'

/** Shown for unknown routes and for render errors anywhere in the app. */
export function RouteError(): ReactNode {
  const error = useRouteError() as Error | undefined
  const navigate = useNavigate()
  return (
    <div className="page" style={{ background: 'var(--surface)', minHeight: '100%' }}>
      <StatePanel
        icon={<AlertTriangle size={32} />}
        title={error ? 'Something broke on this screen' : 'Page not found'}
        actions={
          <button className="btn" onClick={() => navigate('/')}>
            Back to the store
          </button>
        }
      >
        {error?.message}
      </StatePanel>
    </div>
  )
}
