import type { BuildCandidate, BuildUpload, Uploader } from '@shared/types'
import { linkAction } from '../../../shared/downloads.ts'

const REPUTATION: Record<Uploader['trust'], number> = {
  trusted: 4, established: 3, unknown: 2, new: 1, flagged: 0
}

function fullBuild(upload: BuildUpload): boolean {
  return !upload.patchReason && (['Clean Steam files', 'Repack', 'Pre-installed', 'DRM-free'].includes(upload.flavor ?? '') ||
    upload.links.some((link) => /[gt]i?b$/i.test(link.size ?? '')))
}

function hasActionableMirror(upload: BuildUpload): boolean {
  return upload.links.some((link) => !link.hostWarning && linkAction(link) !== 'browser')
}

function preferredFirst(left: BuildUpload, right: BuildUpload): number {
  const leftRank = REPUTATION[left.uploader?.trust ?? 'unknown']
  const rightRank = REPUTATION[right.uploader?.trust ?? 'unknown']
  return Number(rightRank >= REPUTATION.unknown) - Number(leftRank >= REPUTATION.unknown) ||
    Number(!!left.uploaderCleared) - Number(!!right.uploaderCleared) ||
    Number(right.links.some((link) => !link.hostWarning)) - Number(left.links.some((link) => !link.hostWarning)) ||
    Number(rightRank >= REPUTATION.established) - Number(leftRank >= REPUTATION.established) ||
    Number(hasActionableMirror(right)) - Number(hasActionableMirror(left)) ||
    rightRank - leftRank || Number(fullBuild(right)) - Number(fullBuild(left)) || newestFirst(left, right)
}

function newestFirst(left: BuildUpload, right: BuildUpload): number {
  return (right.postedAt ?? '').localeCompare(left.postedAt ?? '')
}

function versionKey(upload: BuildUpload): string | undefined {
  return upload.version?.toLowerCase().replace(/^v(?=\d)/, '').replace(/^hotfix\s*#?\s*/, 'hotfix')
}

export function groupBuilds(uploads: BuildUpload[]): BuildCandidate[] {
  const ids = new Set<string>()
  const aliases = new Map<string, string | null>()
  for (const upload of uploads) {
    if (!upload.buildId) continue
    ids.add(upload.buildId)
    const version = versionKey(upload)
    if (!version) continue
    const previous = aliases.get(version)
    aliases.set(version, previous === undefined || previous === upload.buildId ? upload.buildId : null)
  }

  const groups = new Map<string, BuildUpload[]>()
  for (const upload of uploads) {
    const version = versionKey(upload)
    const buildId = upload.buildId ?? (version && (ids.has(version) ? version : aliases.get(version)))
    const identity = buildId ? `build:${buildId}` : version ? `version:${version}` : `post:${upload.id}`
    const key = `${upload.patchReason ? 'patch' : 'release'}:${identity}`
    const group = groups.get(key) ?? []
    group.push(upload)
    groups.set(key, group)
  }

  const builds: BuildCandidate[] = []
  for (const [id, group] of groups) {
    group.sort(preferredFirst)
    const recommended = group[0]
    const buildId = group.find((upload) => upload.buildId)?.buildId
    const named = group.find((upload) => upload.version && versionKey(upload) !== buildId)
    const ambiguous = named?.version && aliases.get(versionKey(named)!) === null
    builds.push({
      ...recommended, id, buildId, version: named?.version,
      label: buildId && (!named || ambiguous) ? `Build ${buildId}` : named?.label ?? recommended.label,
      uploads: group
    })
  }
  return builds.sort(newestFirst)
}
