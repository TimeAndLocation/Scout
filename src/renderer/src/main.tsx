import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createHashRouter, RouterProvider } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './styles/tokens.css'
import './styles/app.css'
import './styles/steam-html.css'
import { SettingsProvider } from './lib/settings'
import { AppShell } from './components/AppShell'
import { BrowsePage } from './pages/BrowsePage'
import { GamePage } from './pages/GamePage'
import { ForumsPage } from './pages/ForumsPage'
import { SettingsPage } from './pages/SettingsPage'
import { DownloadsPage } from './pages/DownloadsPage'
import { BrowserPage } from './pages/BrowserPage'
import { LibraryPage } from './pages/LibraryPage'
import { RouteError } from './pages/RouteError'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      gcTime: 15 * 60_000
    }
  }
})

const router = createHashRouter([
  {
    path: '/',
    element: <AppShell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <BrowsePage /> },
      { path: 'game/:appId', element: <GamePage /> },
      { path: 'library', element: <LibraryPage /> },
      { path: 'library/:id', element: <LibraryPage /> },
      { path: 'forums', element: <ForumsPage /> },
      { path: 'downloads', element: <DownloadsPage /> },
      { path: 'browser', element: <BrowserPage /> },
      { path: 'settings', element: <SettingsPage /> },
      { path: '*', element: <RouteError /> }
    ]
  }
])

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SettingsProvider>
        <RouterProvider router={router} />
      </SettingsProvider>
    </QueryClientProvider>
  </StrictMode>
)
