import type { BuildCandidate, BuildMatch, SteamBuildInfo } from '@shared/types'

/**
 * Cross-checks a forum build against Steam's reference data.
 *
 * Signals, strongest first:
 *  1. Steam build id (exact match to public or a named branch, else numeric compare)
 *  2. Version string found in a patch-note title
 *  3. Post date vs. the last public Steam update
 *
 * Providers only need to fill `buildId`, `version` and `postedAt` as best they can.
 */

const DAY = 86_400_000

function fmtDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function normalizeVersion(v: string): string {
  return v.trim().toLowerCase().replace(/^v(?=\d)/, '')
}

function titleMentions(title: string, version: string): boolean {
  const t = title.toLowerCase()
  const v = normalizeVersion(version)
  if (!v) return false
  // Word-ish boundary so "1.2" does not match "1.21".
  const escaped = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^\\w.])v?${escaped}(?![\\w.]*\\d)`, 'i').test(t)
}

export function matchBuild(build: BuildCandidate, info?: SteamBuildInfo): BuildMatch {
  if (!info || (!info.publicBuildId && !info.patchNotes.length)) {
    return { status: 'unknown', detail: 'No Steam reference data available' }
  }

  if (build.buildId) {
    if (info.publicBuildId && build.buildId === info.publicBuildId) {
      return { status: 'latest', detail: `Matches the current Steam build ${info.publicBuildId}` }
    }
    const branch = info.branches.find((b) => b.name !== 'public' && b.buildId === build.buildId)
    if (branch) {
      const when = branch.updatedAt ? `, updated ${fmtDate(branch.updatedAt)}` : ''
      return { status: 'branch', branch: branch.name, detail: `Matches Steam branch "${branch.name}"${when}` }
    }
    if (info.publicBuildId && /^\d+$/.test(build.buildId) && /^\d+$/.test(info.publicBuildId)) {
      const ours = Number(build.buildId)
      const pub = Number(info.publicBuildId)
      if (ours < pub) {
        const when = info.publicUpdatedAt ? ` (updated ${fmtDate(info.publicUpdatedAt)})` : ''
        return { status: 'older', detail: `Steam is on build ${info.publicBuildId}${when}` }
      }
      return { status: 'newer', detail: `Newer than Steam public build ${info.publicBuildId}, likely a beta` }
    }
  }

  if (build.version && info.patchNotes.length) {
    const idx = info.patchNotes.findIndex((n) => titleMentions(n.title, build.version!))
    if (idx === 0) {
      return { status: 'likely-latest', detail: `Matches the latest patch notes, "${info.patchNotes[0].title}"` }
    }
    if (idx > 0) {
      const note = info.patchNotes[idx]
      return {
        status: 'older',
        detail: `Matches "${note.title}" (${fmtDate(note.date)}); ${idx} newer update${idx === 1 ? '' : 's'} since`
      }
    }
  }

  if (build.postedAt && info.publicUpdatedAt) {
    const posted = Date.parse(build.postedAt)
    if (!Number.isNaN(posted)) {
      // Uploads usually trail the Steam update by hours, so allow some slack.
      if (posted >= info.publicUpdatedAt - DAY / 2) {
        return { status: 'likely-latest', detail: `Posted after the last Steam update (${fmtDate(info.publicUpdatedAt)})` }
      }
      const days = Math.round((info.publicUpdatedAt - posted) / DAY)
      return {
        status: 'older',
        detail: `Steam updated ${fmtDate(info.publicUpdatedAt)}, ${days} day${days === 1 ? '' : 's'} after this post`
      }
    }
  }

  return { status: 'unknown', detail: 'Not enough version info in the post to compare' }
}

const ORDER: Record<BuildMatch['status'], number> = {
  latest: 0,
  'likely-latest': 1,
  newer: 2,
  branch: 3,
  older: 4,
  unknown: 5
}

/** Annotates builds and sorts best match first (stable within a status). */
export function annotateBuilds(builds: BuildCandidate[], info?: SteamBuildInfo): BuildCandidate[] {
  return builds
    .map((b, i) => ({ b: { ...b, match: matchBuild(b, info) }, i }))
    .sort((x, y) => ORDER[x.b.match.status] - ORDER[y.b.match.status] || x.i - y.i)
    .map(({ b }) => b)
}
