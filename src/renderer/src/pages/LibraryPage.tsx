import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import {
  AlertTriangle,
  ChevronDown,
  FileCog,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Library,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Settings,
  ShoppingBag,
  Square,
  Star,
  Trash2,
  X
} from 'lucide-react'
import type { ArtKind, GameExecutable, LibraryGame } from '@shared/types'
import { api, errorInfo } from '@renderer/lib/api'
import { formatBytes } from '@renderer/lib/downloads'
import { formatDate, middlePath } from '@renderer/lib/format'
import { formatPlayed, formatPlaytime, gameArt, remember, remembered, useLibrary, useLibraryReady } from '@renderer/lib/library'
import { useDismiss } from '@renderer/lib/useDismiss'
import { useSetCrumb } from '@renderer/lib/crumb'
import { useSettings } from '@renderer/lib/settings'
import { Dialog } from '@renderer/components/Dialog'
import { GameNews } from '@renderer/components/GameNews'
import { Select } from '@renderer/components/Select'
import { Segmented, Spinner, StatePanel } from '@renderer/components/ui'

type Filter = 'all' | 'favorites' | 'played'
type Sort = 'name' | 'played' | 'added'

const FILTERS = ['all', 'favorites', 'played'] as const
const SORTS = ['name', 'played', 'added'] as const

/** The game shown when the Library tab opens again. */
let lastSelected: string | undefined

function sortGames(list: LibraryGame[], sort: Sort): LibraryGame[] {
  const byName = (a: LibraryGame, b: LibraryGame): number => a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true })
  return [...list].sort((a, b) =>
    sort === 'played'
      ? (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0) || byName(a, b)
      : sort === 'added'
        ? b.addedAt - a.addedAt || byName(a, b)
        : byName(a, b)
  )
}

// ---------------------------------------------------------------- sidebar

function GameIcon({ game, size = 20 }: { game: LibraryGame; size?: number }): ReactNode {
  const [broken, setBroken] = useState(false)
  const src = gameArt(game).icon
  useEffect(() => setBroken(false), [src])
  if (src && !broken) {
    return <img className="lib-icon" src={src} alt="" width={size} height={size} onError={() => setBroken(true)} />
  }
  return (
    <span className="lib-icon letter" style={{ width: size, height: size }} aria-hidden>
      {game.name.replace(/^the\s+/i, '').charAt(0).toUpperCase()}
    </span>
  )
}

function GameRow({ game, selected, showVersion }: { game: LibraryGame; selected: boolean; showVersion: boolean }): ReactNode {
  const { settings } = useSettings()
  return (
    <Link
      to={`/library/${game.id}`}
      replace
      className={`lib-row${selected ? ' selected' : ''}${game.installed === false ? ' missing' : ''}`}
      aria-current={selected ? 'page' : undefined}
      data-id={game.id}
    >
      <GameIcon game={game} size={settings.compactRows ? 22 : 28} />
      <span className="lib-row-text">
        <span className="lib-row-name">
          {game.name}
          {showVersion && game.version && <small> {game.version}</small>}
        </span>
        <span className="lib-row-meta">
          {game.running ? (
            <span className="running">Running now</span>
          ) : game.installed === false ? (
            <span className="missing">Folder missing</span>
          ) : game.lastPlayedAt ? (
            <>
              <span className="num">{formatPlaytime(game.playtimeMs)}</span>
              <span>{formatPlayed(game.lastPlayedAt)}</span>
            </>
          ) : (
            <span>Not played yet</span>
          )}
        </span>
      </span>
    </Link>
  )
}

function Section({ title, games, selectedId, duplicates }: { title: string; games: LibraryGame[]; selectedId?: string; duplicates: Set<string> }): ReactNode {
  const [open, setOpen] = useState(true)
  if (!games.length) return null
  return (
    <div className="lib-section">
      <button className="lib-section-title" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <ChevronDown size={13} />
        {title}
        <span className="num lib-section-count">{games.length}</span>
      </button>
      {open &&
        games.map((game) => (
          <GameRow key={game.id} game={game} selected={game.id === selectedId} showVersion={duplicates.has(game.name.toLowerCase())} />
        ))}
    </div>
  )
}

// ---------------------------------------------------------------- dialogs

function ExecutableDialog({ game, onClose }: { game: LibraryGame; onClose(): void }): ReactNode {
  const query = useQuery({ queryKey: ['executables', game.id, game.folder], queryFn: () => api.library.executables(game.id) })
  const [chosen, setChosen] = useState<string | undefined>(game.executable)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  async function run(task: () => Promise<unknown>): Promise<void> {
    setBusy(true)
    setError(undefined)
    try {
      if (await task()) onClose()
    } catch (err) {
      setError(errorInfo(err).message)
    } finally {
      setBusy(false)
    }
  }

  const list: GameExecutable[] = query.data ?? []

  return (
    <Dialog
      title="Choose the executable"
      sub={`What Play starts for ${game.name}.`}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={() => void run(() => api.library.browseExecutable(game.id))} disabled={busy}>
            <FolderOpen size={15} /> Browse…
          </button>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={busy || !chosen || chosen === game.executable}
            onClick={() => void run(() => api.library.setExecutable(game.id, chosen!))}
          >
            Use this file
          </button>
        </>
      }
    >
      {error && <p className="form-error">{error}</p>}
      {query.isPending ? (
        <Spinner label="Looking for programs" />
      ) : query.isError ? (
        <p className="form-error">{errorInfo(query.error).message}</p>
      ) : !list.length ? (
        <p className="muted">No .exe files in this folder. Use Browse to pick one.</p>
      ) : (
        <div className="exe-list" role="radiogroup" aria-label="Executables">
          {list.map((file) => (
            <label key={file.path} className={`exe-option${chosen === file.path ? ' checked' : ''}`}>
              <input type="radio" name="exe" checked={chosen === file.path} onChange={() => setChosen(file.path)} />
              <span className="exe-path">
                <strong>{file.path.split(/[\\/]/).pop()}</strong>
                <small>{file.path}</small>
              </span>
              {file.steam && <span className="badge info">Steam launches this</span>}
              {!file.steam && file.recommended && <span className="badge">Scout's pick</span>}
              <span className="exe-size num">{formatBytes(file.size)}</span>
            </label>
          ))}
        </div>
      )}
    </Dialog>
  )
}

function RemoveDialog({ game, onClose, onRemoved }: { game: LibraryGame; onClose(): void; onRemoved(): void }): ReactNode {
  const [deleteFiles, setDeleteFiles] = useState(false)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  async function remove(): Promise<void> {
    setBusy(true)
    setError(undefined)
    try {
      await api.library.remove(game.id, deleteFiles)
      onRemoved()
    } catch (err) {
      setError(errorInfo(err).message)
      setBusy(false)
    }
  }

  return (
    <Dialog
      title={`Remove ${game.name}?`}
      sub="It leaves the library. Play time and favorites for it are lost."
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary danger-fill" onClick={() => void remove()} disabled={busy}>
            {busy && <Spinner />}
            {deleteFiles ? 'Remove and delete' : 'Remove'}
          </button>
        </>
      }
    >
      {error && <p className="form-error">{error}</p>}
      <label className="check-line">
        <input type="checkbox" checked={deleteFiles} onChange={(event) => setDeleteFiles(event.target.checked)} disabled={game.installed === false} />
        <span>
          Also move the game folder to the Recycle Bin
          <small className="dl-path">{game.folder}</small>
        </span>
      </label>
    </Dialog>
  )
}

function RenameDialog({ game, onClose }: { game: LibraryGame; onClose(): void }): ReactNode {
  const [name, setName] = useState(game.name)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const original = game.originalName

  // The dialog focuses itself on open; take focus back for the field on the next frame.
  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.select())
    return () => cancelAnimationFrame(frame)
  }, [])

  async function save(next: string): Promise<void> {
    setBusy(true)
    setError(undefined)
    try {
      await api.library.rename(game.id, next)
      onClose()
    } catch (err) {
      setError(errorInfo(err).message)
      setBusy(false)
    }
  }

  const trimmed = name.trim()
  return (
    <Dialog
      title="Rename game"
      sub="The name the Library shows. Store pages and downloads keep Steam's name."
      onClose={onClose}
      footer={
        <>
          {original && (
            <button className="btn ghost" onClick={() => void save('')} disabled={busy}>
              Use the original name
            </button>
          )}
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="submit" form="rename-form" disabled={busy || !trimmed || trimmed === game.name}>
            Save
          </button>
        </>
      }
    >
      {error && <p className="form-error">{error}</p>}
      <form
        id="rename-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (trimmed && trimmed !== game.name) void save(trimmed)
        }}
      >
        <input ref={inputRef} className="input" value={name} maxLength={120} aria-label="Name" onChange={(event) => setName(event.target.value)} />
      </form>
      {original && <p className="muted rename-original">Originally "{original}".</p>}
    </Dialog>
  )
}

const ART_ROWS: Array<{ kind: ArtKind; label: string; hint: string }> = [
  { kind: 'hero', label: 'Banner', hint: 'The wide image at the top. About 3840 by 1240 pixels stays sharp.' },
  { kind: 'logo', label: 'Logo', hint: 'Drawn over the banner, bottom left. A PNG with a transparent background works best.' },
  { kind: 'icon', label: 'Icon', hint: 'Shown in the game list. Square images work best.' }
]

function ArtworkDialog({ game, onClose }: { game: LibraryGame; onClose(): void }): ReactNode {
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const art = gameArt(game)

  async function run(key: string, task: () => Promise<unknown>): Promise<void> {
    setBusy(key)
    setError(undefined)
    try {
      await task()
    } catch (err) {
      setError(errorInfo(err).message)
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <Dialog
      title="Artwork"
      sub={`Images for ${game.name} in the Library. Scout keeps a copy, so the original file can move.`}
      onClose={onClose}
      size="lg"
      footer={
        <>
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      {error && <p className="form-error">{error}</p>}
      <div className="art-rows">
        {ART_ROWS.map(({ kind, label, hint }) => {
          const custom = game.customArt?.[kind]
          const steam = game.art?.[kind]
          const src = art[kind]
          return (
            <div key={kind} className="art-row">
              <div className="art-preview" data-kind={kind}>
                {src ? <img src={src} alt="" /> : <span>{kind === 'icon' ? game.name.charAt(0).toUpperCase() : 'None'}</span>}
              </div>
              <div className="art-row-text">
                <strong>
                  {label}
                  <span className={`badge${custom ? ' info' : ''}`}>{custom ? 'Your image' : steam ? 'From Steam' : 'None'}</span>
                </strong>
                <p>{hint}</p>
                <div className="art-row-actions">
                  <button className="btn sm" disabled={!!busy} onClick={() => void run(`${kind}:choose`, () => api.library.chooseArt(game.id, kind))}>
                    {busy === `${kind}:choose` ? <Spinner /> : <ImageIcon size={14} />} Choose image…
                  </button>
                  {kind === 'icon' && game.executable && (
                    <button className="btn sm ghost" disabled={!!busy} onClick={() => void run('icon:exe', () => api.library.iconFromExe(game.id))}>
                      {busy === 'icon:exe' && <Spinner />} Use the game's own icon
                    </button>
                  )}
                  {custom && (
                    <button className="btn sm ghost" disabled={!!busy} onClick={() => void run(`${kind}:reset`, () => api.library.resetArt(game.id, kind))}>
                      {steam ? 'Use Steam art' : 'Remove'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </Dialog>
  )
}

// ---------------------------------------------------------------- viewer

function Hero({ game }: { game: LibraryGame }): ReactNode {
  const [heroBroken, setHeroBroken] = useState(false)
  const [logoBroken, setLogoBroken] = useState(false)
  const art = gameArt(game)
  useEffect(() => setHeroBroken(false), [art.hero])
  useEffect(() => setLogoBroken(false), [art.logo])
  const hero = !heroBroken ? art.hero : undefined
  const fallback = !hero ? (art.header ?? art.capsule) : undefined
  const logo = art.logo && !logoBroken ? art.logo : undefined

  return (
    <div className={`lib-hero${hero ? '' : ' plain'}`}>
      {hero && <img className="lib-hero-img" src={hero} alt="" onError={() => setHeroBroken(true)} />}
      {fallback && <img className="lib-hero-img blurred" src={fallback} alt="" />}
      {/* Steam often centres the logo over the character art. Scout pins it bottom-left over a scrim, as on the game page. */}
      <div className="lib-logo-area">
        {logo ? (
          <img className="lib-logo" src={logo} alt={game.name} onError={() => setLogoBroken(true)} />
        ) : (
          <h1 className="lib-hero-title">{game.name}</h1>
        )}
      </div>
    </div>
  )
}

interface ManageProps {
  game: LibraryGame
  onExecutable(): void
  onRemove(): void
  onRename(): void
  onArtwork(): void
}

function Manage({ game, onExecutable, onRemove, onRename, onArtwork }: ManageProps): ReactNode {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const ref = useDismiss(open, close)
  const navigate = useNavigate()
  const [error, setError] = useState<string>()

  const item = (label: string, icon: ReactNode, action: () => void | Promise<unknown>, className = ''): ReactNode => (
    <button
      className={`lib-menu-item ${className}`}
      role="menuitem"
      onClick={async () => {
        setOpen(false)
        setError(undefined)
        try {
          await action()
        } catch (err) {
          setError(errorInfo(err).message)
        }
      }}
    >
      {icon}
      {label}
    </button>
  )

  return (
    <div className="popover-anchor" ref={ref}>
      <button className="lib-bar-btn tip-end" aria-label="Manage" data-tip="Manage" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <Settings size={18} />
      </button>
      {open && (
        <div className="popover lib-menu" role="menu">
          {item('Rename…', <Pencil size={15} />, onRename)}
          {item('Artwork…', <ImageIcon size={15} />, onArtwork)}
          {item('Choose executable…', <FileCog size={15} />, onExecutable)}
          {item('Show in folder', <FolderOpen size={15} />, () => api.library.reveal(game.id))}
          {game.appId && item('Store page', <ShoppingBag size={15} />, () => navigate(`/game/${game.appId}`))}
          <hr />
          {item('Remove from library…', <Trash2 size={15} />, onRemove, 'danger')}
        </div>
      )}
      {error && (
        <p className="lib-float-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

function PlayButton({ game, onNeedsExecutable }: { game: LibraryGame; onNeedsExecutable(): void }): ReactNode {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => setError(undefined), [game.id])

  async function act(task: () => Promise<unknown>): Promise<void> {
    setBusy(true)
    setError(undefined)
    try {
      await task()
    } catch (err) {
      setError(errorInfo(err).message)
    } finally {
      setBusy(false)
    }
  }

  const missing = game.installed === false
  return (
    <div className="play-wrap">
      {game.running ? (
        <button className="play-btn stop" onClick={() => void act(() => api.library.stop(game.id))} disabled={busy}>
          {busy ? <Spinner /> : <Square size={16} fill="currentColor" />}
          Stop
        </button>
      ) : !game.executable && !missing ? (
        <button className="play-btn" onClick={onNeedsExecutable}>
          <FileCog size={18} />
          Choose executable
        </button>
      ) : (
        <button className="play-btn" onClick={() => void act(() => api.library.launch(game.id))} disabled={busy || missing}>
          {busy ? <Spinner /> : <Play size={18} fill="currentColor" />}
          Play
        </button>
      )}
      {error && (
        <p className="lib-float-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

function InfoCard({ game, onExecutable }: { game: LibraryGame; onExecutable(): void }): ReactNode {
  const source =
    game.executableSource === 'steam' ? 'Steam launch option' : game.executableSource === 'user' ? 'Chosen by you' : 'Picked by Scout'
  const size = useQuery({
    queryKey: ['folder-size', game.id, game.folder],
    queryFn: () => api.library.size(game.id),
    enabled: game.installed !== false,
    staleTime: 60 * 60_000,
    retry: 0
  })
  return (
    <div className="lib-card">
      <h3>Install</h3>
      <dl className="kv lib-facts">
        <dt>Folder</dt>
        <dd>
          <span className="dl-path lib-path" title={game.folder}>{game.folder.split(/[\\/]/).filter(Boolean).pop() ?? game.folder}</span>
          <button className="btn ghost sm lib-fact-btn" onClick={() => void api.library.reveal(game.id).catch(() => undefined)}>
            <FolderOpen size={13} /> Open folder
          </button>
        </dd>
        <dt>Starts</dt>
        <dd>
          {game.executable ? (
            <>
              <span className="dl-path lib-path" title={game.executable}>{middlePath(game.executable)}</span>
              <small>{source}</small>
            </>
          ) : (
            'Nothing chosen'
          )}
          <button className="btn ghost sm lib-fact-btn" onClick={onExecutable}>
            <FileCog size={13} /> Change executable
          </button>
        </dd>
        {game.installed !== false && (
          <>
            <dt>Size</dt>
            <dd className="num">
              {size.data ? (
                `${size.data.partial ? 'Over ' : ''}${formatBytes(size.data.bytes)}`
              ) : size.isError ? (
                <span className="muted">Unknown</span>
              ) : (
                <span className="kv-measuring">Measuring…</span>
              )}
            </dd>
          </>
        )}
        {game.flavor && (
          <>
            <dt>Build</dt>
            <dd>{game.flavor}</dd>
          </>
        )}
        {game.emulator && (
          <>
            <dt>Emulator</dt>
            <dd>{game.emulator === 'applied' ? 'gbe_fork applied' : game.emulator === 'restored' ? 'Original files restored' : game.emulator === 'failed' ? 'gbe_fork failed' : 'Not needed'}</dd>
          </>
        )}
        <dt>Added</dt>
        <dd className="num">{formatDate(game.addedAt)}</dd>
      </dl>
    </div>
  )
}

function AboutCard({ appId }: { appId: number }): ReactNode {
  const { data } = useQuery({ queryKey: ['details', appId], queryFn: () => api.steam.details(appId), staleTime: 30 * 60_000, retry: 0 })
  if (!data) return null
  return (
    <div className="lib-about-block">
      <h3>About</h3>
      {data.shortDescription && <p className="lib-about">{data.shortDescription}</p>}
      <dl className="kv lib-facts">
        {data.developers.length > 0 && (
          <>
            <dt>Developer</dt>
            <dd>{data.developers.join(', ')}</dd>
          </>
        )}
        {data.releaseDate.date && (
          <>
            <dt>Released</dt>
            <dd>{data.releaseDate.date}</dd>
          </>
        )}
        {data.genres.length > 0 && (
          <>
            <dt>Genre</dt>
            <dd>{data.genres.slice(0, 3).join(', ')}</dd>
          </>
        )}
      </dl>
    </div>
  )
}

function GameView({ game, onRemoved }: { game: LibraryGame; onRemoved(): void }): ReactNode {
  useSetCrumb(game.name)
  const [dialog, setDialog] = useState<'exe' | 'remove' | 'rename' | 'art'>()
  const [favError, setFavError] = useState<string>()
  const viewRef = useRef<HTMLElement>(null)
  const heroRef = useRef<HTMLDivElement>(null)
  const [stuck, setStuck] = useState(false)

  useEffect(() => {
    viewRef.current?.scrollTo({ top: 0 })
    setDialog(undefined)
    setFavError(undefined)
  }, [game.id])

  // Once the hero scrolls away, the sticky bar names the game.
  useEffect(() => {
    const el = viewRef.current
    if (!el) return
    const onScroll = (): void => setStuck(el.scrollTop >= (heroRef.current?.offsetHeight ?? 220) - 1)
    onScroll()
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  const toggleFavorite = (): void => {
    setFavError(undefined)
    api.library.setFavorite(game.id, !game.favorite).catch((err) => setFavError(errorInfo(err).message))
  }

  return (
    <section className="lib-view" ref={viewRef} aria-label={game.name}>
      <div ref={heroRef}>
        <Hero game={game} />
      </div>

      <div className={`lib-bar${stuck ? ' stuck' : ''}`}>
        <span className="lib-bar-title" aria-hidden={!stuck}>
          <GameIcon game={game} size={24} />
          <strong>{game.name}</strong>
        </span>
        <PlayButton game={game} onNeedsExecutable={() => setDialog('exe')} />
        <dl className="lib-stats">
          <div>
            <dt>Last played</dt>
            <dd>{game.running ? 'Now' : formatPlayed(game.lastPlayedAt)}</dd>
          </div>
          <div className="lib-stat-lead">
            <dt>Play time</dt>
            <dd className="num">{formatPlaytime(game.playtimeMs)}</dd>
          </div>
          {game.version && (
            <div>
              <dt>Version</dt>
              <dd title={game.version}>{game.version}</dd>
            </div>
          )}
        </dl>
        <span className="spacer" />
        {game.appId && (
          <Link className="btn outline lib-bar-link" to={`/game/${game.appId}`}>
            <ShoppingBag size={15} /> <span>Store page</span>
          </Link>
        )}
        <button
          className={`lib-bar-btn fav tip-end${game.favorite ? ' on' : ''}`}
          onClick={toggleFavorite}
          aria-pressed={game.favorite}
          aria-label={game.favorite ? 'Remove from favorites' : 'Add to favorites'}
          data-tip={favError ?? (game.favorite ? 'Remove from favorites' : 'Add to favorites')}
        >
          <Star size={18} fill={game.favorite ? 'currentColor' : 'none'} />
        </button>
        <Manage
          game={game}
          onExecutable={() => setDialog('exe')}
          onRemove={() => setDialog('remove')}
          onRename={() => setDialog('rename')}
          onArtwork={() => setDialog('art')}
        />
      </div>

      {game.installed === false && (
        <div className="lib-alert" role="status">
          <AlertTriangle size={16} />
          <span>
            The game folder was moved or deleted: <span className="dl-path">{game.folder}</span>
          </span>
          <button className="btn sm" onClick={() => setDialog('remove')}>
            Remove from library
          </button>
        </div>
      )}

      <div className="lib-body">
        <div className="lib-main">
          {game.appId ? (
            <GameNews appId={game.appId} />
          ) : (
            <StatePanel compact title="No Steam app linked">
              Scout could not match this folder to a Steam game, so there is no news or artwork for it.
            </StatePanel>
          )}
        </div>
        <aside className="lib-aside">
          <InfoCard game={game} onExecutable={() => setDialog('exe')} />
          {game.appId && <AboutCard appId={game.appId} />}
        </aside>
      </div>

      {dialog === 'exe' && <ExecutableDialog game={game} onClose={() => setDialog(undefined)} />}
      {dialog === 'rename' && <RenameDialog game={game} onClose={() => setDialog(undefined)} />}
      {dialog === 'art' && <ArtworkDialog game={game} onClose={() => setDialog(undefined)} />}
      {dialog === 'remove' && (
        <RemoveDialog
          game={game}
          onClose={() => setDialog(undefined)}
          onRemoved={() => {
            setDialog(undefined)
            onRemoved()
          }}
        />
      )}
    </section>
  )
}

// ---------------------------------------------------------------- page

export function LibraryPage(): ReactNode {
  const games = useLibrary()
  const ready = useLibraryReady()
  const { id } = useParams()
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [filter, setFilterState] = useState<Filter>(() => remembered('library.filter', 'all', FILTERS))
  const [sort, setSortState] = useState<Sort>(() => remembered('library.sort', 'name', SORTS))
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string>()
  const listRef = useRef<HTMLDivElement>(null)

  const setFilter = (value: Filter): void => {
    setFilterState(value)
    remember('library.filter', value)
  }
  const setSort = (value: Sort): void => {
    setSortState(value)
    remember('library.sort', value)
  }

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase()
    const list = games.filter(
      (game) =>
        (!term || game.name.toLowerCase().includes(term) || !!game.originalName?.toLowerCase().includes(term)) &&
        (filter !== 'favorites' || game.favorite) &&
        (filter !== 'played' || !!game.lastPlayedAt)
    )
    return sortGames(list, sort)
  }, [games, query, filter, sort])

  const duplicates = useMemo(() => {
    const counts = new Map<string, number>()
    for (const game of games) counts.set(game.name.toLowerCase(), (counts.get(game.name.toLowerCase()) ?? 0) + 1)
    return new Set([...counts].filter(([, count]) => count > 1).map(([name]) => name))
  }, [games])

  const favorites = filter === 'all' ? visible.filter((game) => game.favorite) : []
  const selected = games.find((game) => game.id === id)
  useEffect(() => {
    if (selected) {
      lastSelected = selected.id
      return
    }
    if (!games.length) return
    const next = games.find((game) => game.id === lastSelected) ?? sortGames(games, sort)[0]
    navigate(`/library/${next.id}`, { replace: true })
  }, [selected, games, sort, navigate])

  // Arrow keys move through the rows in the order they appear.
  const onListKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('.lib-row') ?? [])]
    if (!rows.length) return
    event.preventDefault()
    let index = rows.indexOf(document.activeElement as HTMLElement)
    if (index < 0) index = rows.findIndex((row) => row.dataset.id === selected?.id)
    const next = rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))]
    next.focus()
    next.scrollIntoView({ block: 'nearest' })
    if (next.dataset.id) navigate(`/library/${next.dataset.id}`, { replace: true })
  }

  async function addFolder(): Promise<void> {
    setAdding(true)
    setAddError(undefined)
    try {
      const game = await api.library.addFolder()
      if (game) navigate(`/library/${game.id}`, { replace: true })
    } catch (err) {
      setAddError(errorInfo(err).message)
    } finally {
      setAdding(false)
    }
  }

  if (!ready) {
    return (
      <div className="library loading">
        <Spinner label="Loading library" />
      </div>
    )
  }

  if (!games.length) {
    return (
      <div className="page">
        <StatePanel
          icon={<Library size={28} />}
          title="Your library is empty"
          actions={
            <>
              <Link className="btn primary" to="/">
                Browse the store
              </Link>
              <button className="btn" onClick={() => void addFolder()} disabled={adding}>
                {adding ? <Spinner /> : <FolderPlus size={15} />} Add a game folder
              </button>
            </>
          }
        >
          {addError ?? 'Games you download show up here once they finish and extract. You can also add a folder with a game you already have.'}
        </StatePanel>
      </div>
    )
  }

  return (
    <div className="library">
      <aside className="lib-side" aria-label="Games">
        <div className="lib-filters">
          <div className="lib-search">
            <Search size={15} />
            <input
              className="input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search library"
              aria-label="Search library"
              onKeyDown={(event) => event.key === 'Escape' && setQuery('')}
            />
            {query && (
              <button className="icon-btn" onClick={() => setQuery('')} aria-label="Clear search">
                <X size={14} />
              </button>
            )}
          </div>
          <div className="lib-filter-row">
            <Segmented<Filter>
              label="Filter"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: 'All' },
                { value: 'favorites', label: 'Favorites' },
                { value: 'played', label: 'Played' }
              ]}
            />
            <Select<Sort>
              label="Sort"
              value={sort}
              onChange={setSort}
              align="right"
              className="lib-sort"
              options={[
                { value: 'name', label: 'A to Z' },
                { value: 'played', label: 'Last played' },
                { value: 'added', label: 'Recently added' }
              ]}
            />
          </div>
        </div>

        <div className="lib-list" ref={listRef} onKeyDown={onListKey}>
          {!visible.length ? (
            <p className="lib-empty">{query ? `No games match "${query}".` : filter === 'favorites' ? 'Star a game to see it here.' : 'No games played yet.'}</p>
          ) : (
            <>
              <Section title="Favorites" games={favorites} selectedId={selected?.id} duplicates={duplicates} />
              <Section
                title={filter === 'favorites' ? 'Favorites' : filter === 'played' ? 'Played' : favorites.length ? 'Other games' : 'All games'}
                games={favorites.length ? visible.filter((game) => !game.favorite) : visible}
                selectedId={selected?.id}
                duplicates={duplicates}
              />
            </>
          )}
        </div>

        <div className="lib-side-foot">
          <button className="btn ghost sm" onClick={() => void addFolder()} disabled={adding} title={addError}>
            {adding ? <Spinner /> : <FolderPlus size={14} />} Add a game folder
          </button>
          <button
            className="icon-btn framed tip-above tip-end"
            data-tip="Fetch artwork again"
            aria-label="Fetch artwork again"
            onClick={() => void api.library.refresh().catch((err) => setAddError(errorInfo(err).message))}
          >
            <RefreshCw size={14} />
          </button>
        </div>
        {addError && (
          <p className="lib-side-error" role="alert">
            {addError}
          </p>
        )}
      </aside>

      {selected ? (
        <GameView key={selected.id} game={selected} onRemoved={() => navigate('/library', { replace: true })} />
      ) : (
        <section className="lib-view" />
      )}
    </div>
  )
}
