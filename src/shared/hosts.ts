// File hosts Scout can turn into real downloads. Pure URL matching, shared by
// the renderer (to label the Download menu) and the main-process resolvers.

export type HostId = 'pixeldrain' | 'gofile' | 'filecrypt' | 'privatebin' | 'vikingfile' | 'mocha' | 'origrid'

export const HOST_NAMES: Record<HostId, string> = {
  pixeldrain: 'pixeldrain',
  gofile: 'gofile',
  filecrypt: 'filecrypt',
  privatebin: 'privatebin',
  vikingfile: 'vikingfile',
  mocha: 'mocha',
  origrid: 'origrid'
}

function parse(raw: string | URL): URL | undefined {
  if (raw instanceof URL) return raw
  try {
    return new URL(raw)
  } catch {
    return undefined
  }
}

/**
 * Sites cs.rin.ru bans linking to, from the list in forum rule 4.11, plus
 * ones it has announced it will ban (multiup) and other domains of the same
 * services. Scout ignores links to them, and its in-app browser treats them
 * as unknown. Keep this in step with the forum's list.
 */
export const BANNED_HOSTS: readonly string[] = [
  '1cloudfile.com',
  'akirabox.com', 'akirabox.to',
  'bowfile.com',
  'buzzheavier.com', 'buzzheavier.net', 'bzzhr.co', 'bzzhr.to', 'fuckingfast.net', 'fuckingfast.co',
  'cybar.to', 'gamedrive.org', 'gamedrive.to',
  'datavaults.co',
  'devuploads.com',
  'dodi-repacks.site', 'dodi-repacks.download', 'game-repack.site', 'zovo.ink', 'zovo2.top', 'zovo.to',
  'elamigosgames.net', 'elamigosgamez.net', 'elamigos-games.net', 'elamigosgames.org', 'elamigos-games.com', 'elamigosweb.net', 'zpaste.net',
  'file-me.top',
  'filemirage.com',
  'fileq.net',
  'koramaup.com',
  'multiup.io', 'multiup.org', 'multiup.eu',
  'nexusgames.to', 'nexus-games.net',
  'pc-games.eu.org',
  'ranoz.gg', 'ranoz.com',
  'repack-games.com',
  'steam-repacks.net', 'steam-repacks.com',
  'steamunderground.net',
  'swiftuploads.com',
  'usersdrive.com',
  'worldofpcgames.com'
]
const BANNED = new Set(BANNED_HOSTS)

/** True for a banned site or any of its subdomains. */
export function isBannedHost(hostname: string): boolean {
  let host = hostname.toLowerCase().replace(/\.$/, '')
  for (;;) {
    if (BANNED.has(host)) return true
    const dot = host.indexOf('.')
    if (dot < 0) return false
    host = host.slice(dot + 1)
  }
}

const onHost = (url: URL, ...domains: string[]): boolean =>
  (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password &&
  domains.some((domain) => url.hostname === domain || url.hostname === `www.${domain}`)

/** The third-party mirror Scout downloads pixeldrain files from. Same `/u/<id>` path, other domain. */
export const PIXELDRAIN_MIRROR = 'cdn.pixeldrain.eu.cc'

/** The mirror's entry host and its download nodes (cdn01.pixeldrain.eu.cc and so on). */
export function isPixeldrainMirror(hostname: string): boolean {
  return hostname === PIXELDRAIN_MIRROR || /^(?:[a-z0-9-]+\.)?pixeldrain\.eu\.cc$/i.test(hostname)
}

/** pixeldrain file (`/u/<id>`, `/api/file/<id>`) or list (`/l/<id>`), on pixeldrain or its mirror. */
export function pixeldrainTarget(raw: string | URL): { kind: 'file' | 'list'; id: string } | undefined {
  const url = parse(raw)
  if (!url || !onHost(url, 'pixeldrain.com', 'pixeldrain.net', 'pixeldrain.dev', PIXELDRAIN_MIRROR)) return
  const file = url.pathname.match(/^\/(?:u|api\/file)\/([A-Za-z0-9]{4,32})(?:\/info)?\/?$/)
  if (file) return { kind: 'file', id: file[1] }
  const list = url.pathname.match(/^\/(?:l|api\/list)\/([A-Za-z0-9]{4,32})\/?$/)
  return list ? { kind: 'list', id: list[1] } : undefined
}

/** gofile folder or file code from `/d/<code>`. */
export function gofileCode(raw: string | URL): string | undefined {
  const url = parse(raw)
  if (!url || !onHost(url, 'gofile.io')) return
  return url.pathname.match(/^\/d\/([A-Za-z0-9-]{4,64})\/?$/)?.[1]
}

/** filecrypt container id from `/Container/<ID>.html`. */
export function filecryptContainer(raw: string | URL): string | undefined {
  const url = parse(raw)
  if (!url || !onHost(url, 'filecrypt.cc', 'filecrypt.co', 'filecrypt.to')) return
  return url.pathname.match(/^\/Container\/([A-Z0-9]{6,20})\.html$/i)?.[1]
}

const PRIVATEBIN_HOST = /^(?:www\.)?(?:privatebin\.[a-z0-9.-]+|[a-z0-9-]+\.rinuploads\.org|bin\.disroot\.org)$/i

/** PrivateBin paste (`/?<16-hex>#<key>`) on cs.rin.ru's rinuploads or another PrivateBin host. */
export function privatebinTarget(raw: string | URL): { host: string; id: string } | undefined {
  const url = parse(raw)
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return
  if (!PRIVATEBIN_HOST.test(url.hostname)) return
  if (url.pathname !== '/' && !/^\/(?:index\.php|privatebin\/?)$/i.test(url.pathname)) return
  const id = url.search.match(/^\?([0-9a-f]{16})$/i)?.[1]
  if (!id || !/^#[A-Za-z0-9+/=_-]{20,128}$/.test(url.hash)) return
  return { host: url.hostname, id: id.toLowerCase() }
}

/** vikingfile id from `/f/<id>`. The `#name` fragment is ignored. */
export function vikingfileId(raw: string | URL): string | undefined {
  const url = parse(raw)
  if (!url || !onHost(url, 'vikingfile.com', 'vik1ngf1le.online')) return
  return url.pathname.match(/^\/f\/([A-Za-z0-9]{6,20})\/?$/)?.[1]
}

/** mocha share token from `/share/<token>`. */
export function mochaToken(raw: string | URL): string | undefined {
  const url = parse(raw)
  if (!url || !onHost(url, 'mocha.my')) return
  return url.pathname.match(/^\/share\/([A-Za-z0-9_-]{8,80})\/?$/)?.[1]
}

/** origrid file id from `/d/<id>`. */
export function origridId(raw: string | URL): string | undefined {
  const url = parse(raw)
  if (!url || !onHost(url, 'origrid.io')) return
  return url.pathname.match(/^\/d\/([A-Za-z0-9_-]{4,40})\/?$/)?.[1]
}

/** The host Scout can resolve for this link, if any. */
export function supportedHost(raw: string | URL): HostId | undefined {
  const url = parse(raw)
  if (!url) return
  if (pixeldrainTarget(url)) return 'pixeldrain'
  if (gofileCode(url)) return 'gofile'
  if (filecryptContainer(url)) return 'filecrypt'
  if (privatebinTarget(url)) return 'privatebin'
  if (vikingfileId(url)) return 'vikingfile'
  if (mochaToken(url)) return 'mocha'
  if (origridId(url)) return 'origrid'
  return
}

/**
 * Order Scout tries mirrors in when a link lists several (filecrypt, privatebin):
 * pixeldrain first because its checksum is checked, then plain-page hosts,
 * then hosts that need a hidden browser window.
 */
export const MIRROR_PREFERENCE: HostId[] = ['pixeldrain', 'origrid', 'gofile', 'vikingfile', 'mocha']

/** Lower is better. Infinity for links Scout cannot use as a mirror. */
export function mirrorRank(raw: string | URL): number {
  const host = supportedHost(raw)
  const index = host ? MIRROR_PREFERENCE.indexOf(host) : -1
  return index < 0 ? Number.POSITIVE_INFINITY : index
}

/** Host id for a bare domain, as filecrypt prints them. */
export function hostIdForDomain(domain: string): HostId | undefined {
  const name = domain.toLowerCase().replace(/[​-‍﻿]/g, '').trim().replace(/^www\./, '')
  const table: Array<[RegExp, HostId]> = [
    [/^pixeldrain\.(?:com|net|dev)$/, 'pixeldrain'],
    [/^gofile\.io$/, 'gofile'],
    [/^(?:vikingfile\.com|vik1ngf1le\.online)$/, 'vikingfile'],
    [/^mocha\.my$/, 'mocha'],
    [/^origrid\.io$/, 'origrid']
  ]
  return table.find(([pattern]) => pattern.test(name))?.[1]
}

/** Lower is better, by domain name. Infinity for hosts Scout cannot use as a mirror. */
export function domainRank(domain: string): number {
  const host = hostIdForDomain(domain)
  const index = host ? MIRROR_PREFERENCE.indexOf(host) : -1
  return index < 0 ? Number.POSITIVE_INFINITY : index
}
