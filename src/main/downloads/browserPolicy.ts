import { supportedHost } from '../../shared/hosts.ts'
import type { BrowserBounds } from '../../shared/types'
import { safeName } from './safety.ts'

// Pure helpers for Scout's contained in-app download browser.
// Kept free of Electron imports so unit tests can load this file directly.

const KNOWN_POPUP_HOSTS = new Set([
  '1fichier.com', 'mega.nz', 'mega.io', 'mega.co.nz',
  'pixeldrain.com', 'pixeldrain.net', 'pixeldrain.dev', 'pixeldrain.eu', 'pixeldrain.eu.cc',
  'gofile.io', 'gofile.to', 'gofile.me',
  'drive.google.com', 'drive.usercontent.google.com', 'docs.google.com', 'accounts.google.com',
  'mediafire.com', 'dropbox.com', 'onedrive.live.com', '1drv.ms', 'archive.org',
  'buzzheavier.com', 'buzzheavier.net', 'bzzhr.co', 'datanodes.to',
  'vikingfile.com', 'vik1ngf1le.online', 'qiwi.gg', 'krakenfiles.com', 'send.cm', 'send.now',
  'ranoz.gg', 'workupload.com', 'mirrored.to', 'mir.cr', 'rootz.so',
  'multiup.org', 'multiup.io', 'multiup.eu',
  'filecrypt.cc', 'filecrypt.co', 'filecrypt.to', 'pearcrypt.lol', 'keeplinks.org',
  'rinuploads.org', 'privatebin.net', 'privatebin.io', 'privatebin.info', 'bin.disroot.org',
  'katfile.com', 'katfile.cloud', 'katfile.online', 'rapidgator.net', 'rapidgator.asia',
  'bowfile.com', 'mixdrop.co', 'mixdrop.top', 'mixdrop.ag', 'mixdrop.bz', 'mixdrop.sb', 'mixdrop.si',
  'uploadhaven.com', 'userscloud.com', 'usersdrive.com', 'terabox.com', '1024terabox.com',
  'mocha.my', 'origrid.io', 'fuckingfast.co', 'akirabox.com', 'filesyard.com',
  'ddownload.com', 'nitroflare.com', 'turbobit.net', 'hitfile.net', 'megaup.net', 'uploady.io',
  'fikper.com', 'filedot.to', 'filedot.xyz', 'hexload.com', 'drop.download', 'uploadrar.com',
  'upload.ee', 'ufile.io', 'filebin.net', 'files.vc', 'fastupload.io', 'gigafile.nu',
  'frdl.to', 'frdl.is', 'frdl.io', 'disk.yandex.ru', 'disk.yandex.com', 'yadi.sk', 'cloud.mail.ru',
  'swisstransfer.com', 'wetransfer.com', 'we.tl', 'catbox.moe', 'cs.rin.ru'
])

function isKnownHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^www\./, '')
  if (KNOWN_POPUP_HOSTS.has(lower)) return true
  let dot = lower.indexOf('.')
  while (dot !== -1) {
    if (KNOWN_POPUP_HOSTS.has(lower.slice(dot + 1))) return true
    dot = lower.indexOf('.', dot + 1)
  }
  return false
}

function siteKey(hostname: string): string {
  const parts = hostname.toLowerCase().replace(/^www\./, '').split('.').filter(Boolean)
  if (parts.length <= 2) return parts.join('.')
  const tail2 = parts.slice(-2).join('.')
  if (/^(?:co|com|org|net|gov|edu|eu)\.[a-z]{2}$/.test(tail2) && parts.length >= 3) {
    return parts.slice(-3).join('.')
  }
  return tail2
}

export type PopupAction = 'navigate' | 'block' | 'ignore'

/**
 * Decides what Scout's in-app browser does when a page tries to open a new
 * window/tab. Popunders and non-web protocols are ignored; same-site links and
 * known file hosts navigate inside the contained view; unknown third-party
 * popups (usually ads) are blocked with an optional one-click override.
 */
export function decidePopupAction(popupUrl: string, currentUrl: string, disposition: string): PopupAction {
  if (disposition === 'background-tab') return 'ignore'
  let target: URL
  try {
    target = new URL(popupUrl)
  } catch {
    return 'ignore'
  }
  if ((target.protocol !== 'https:' && target.protocol !== 'http:') || target.username || target.password) return 'ignore'
  if (supportedHost(target) || isKnownHost(target.hostname)) return 'navigate'
  try {
    const current = new URL(currentUrl)
    if (siteKey(current.hostname) === siteKey(target.hostname)) return 'navigate'
  } catch {
    /* no valid current URL */
  }
  return 'block'
}

/** Splits a file name into stem and extension, keeping compound archive suffixes intact. */
function splitName(name: string): [string, string] {
  const compound = name.match(/^(.*?)(\.(?:part\d+\.rar|tar\.gz|7z\.\d{3}|zip\.\d{3}|rar\.\d{3}))$/i)
  if (compound && compound[1]) return [compound[1], compound[2]]
  const dot = name.lastIndexOf('.')
  if (dot > 0) return [name.slice(0, dot), name.slice(dot)]
  return [name, '']
}

/** Picks a Windows-safe file name that does not collide with an existing file or `.download` partial. */
export function uniqueDownloadName(exists: (name: string) => boolean, desired: string): string {
  const clean = safeName(desired, 'download')
  if (!exists(clean) && !exists(`${clean}.download`)) return clean
  const [stem, ext] = splitName(clean)
  for (let index = 2; index < 1000; index++) {
    const candidate = safeName(`${stem} (${index})${ext}`, 'download')
    if (!exists(candidate) && !exists(`${candidate}.download`)) return candidate
  }
  return safeName(`${stem}-${Date.now()}${ext}`, 'download')
}

/** Clamps bounds received over IPC to valid non-negative integer pixels. */
export function sanitizeBounds(raw: unknown): BrowserBounds | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { x, y, width, height } = raw as Record<string, unknown>
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number') return undefined
  if (![x, y, width, height].every(Number.isFinite)) return undefined
  return {
    x: Math.max(0, Math.round(x)),
    y: Math.max(0, Math.round(y)),
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height))
  }
}

// ---------------------------------------------------------------- Built-in ad blocker

/** Domains that must never be blocked so Cloudflare/captcha verification still works. */
const CAPTCHA_ALLOW = new Set([
  'challenges.cloudflare.com', 'hcaptcha.com', 'newassets.hcaptcha.com',
  'recaptcha.net', 'gstatic.com', 'cutcaptcha.net', 'arkoselabs.com', 'funcaptcha.com'
])

/** Common ad, popunder, malvertising, and tracker domains found on file-host pages. */
const AD_HOSTS = new Set([
  // File-host popunder & malvertising networks
  'popads.net', 'popcash.net', 'propellerads.com', 'propellerclick.com',
  'exoclick.com', 'exosrv.com', 'realsrv.com', 'adsterra.com',
  'highperformanceformat.com', 'topcreativeformat.com', 'profitablegate.com',
  'profitabledisplaynetwork.com', 'effectivegatecpm.com', 'adcash.com', 'acscdn.com',
  'hilltopads.net', 'clickadu.com', 'clickadilla.com', 'juicyads.com',
  'trafficjunky.net', 'trafficstars.com', 'trafficfactory.biz', 'admaven.com',
  'dolohen.com', 'onclkds.com', 'onclickalgo.com', 'onclickmax.com', 'onclickperformance.com',
  'onclasrv.com', 'oclasrv.com', 'xlirdr.com', 'galaksion.com', 'richpush.co',
  'evadav.com', 'monetag.com', 'alwingulla.com', 'glizauvo.net', 'thaudray.com',
  'propu.sh', 'pushub.net', 'pushame.com', 'notix.io', 'adspyglass.com', 'betteradsystem.com',
  'tsyndicate.com', 'adtng.com', 'plugrush.com', 'ero-advertising.com',
  'yllix.com', 'a-ads.com', 'coinzilla.com', 'cointraffic.io', 'bitmedia.io', 'mellowads.com',
  'bidvertiser.com', 'infolinks.com', 'ad-delivery.net', 'adskeeper.com', 'adskeeper.co.uk',
  // Display / programmatic ad exchanges & native ads
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'adservice.google.com',
  'amazon-adsystem.com', 'adnxs.com', 'adform.net', 'advertising.com', 'pubmatic.com',
  'rubiconproject.com', 'openx.net', 'criteo.com', 'criteo.net', 'casalemedia.com',
  'indexww.com', '33across.com', 'sharethrough.com', 'triplelift.com', 'lijit.com',
  'sovrn.com', 'smartadserver.com', 'contextweb.com', 'spotxchange.com', 'teads.tv',
  'yieldmo.com', 'gumgum.com', 'undertone.com', 'media.net', 'mgid.com', 'revcontent.com',
  'taboola.com', 'taboolasyndication.com', 'outbrain.com', 'outbrainimg.com', 'zergnet.com',
  'ezoic.net', 'mediavine.com', 'adthrive.com', 'raptive.com', 'vidoomy.com', 'nitropay.com',
  'snigelweb.com', 'freestar.com', 'venatusmedia.com', 'playwire.com', 'primis.tech',
  'connatix.com', 'springserve.com', 'lkqd.net', 'adtelligent.com', 'bidswitch.net',
  'moatads.com', 'adsafeprotected.com', 'doubleverify.com', 'adroll.com', 'serving-sys.com',
  'flashtalking.com', 'sizmek.com', 'innovid.com', 'celtra.com', 'yieldlab.net',
  'improvedigital.com', 'richaudience.com', 'seedtag.com', 'ogury.com', 'kargo.com',
  'nativo.com', 'dianomi.com', 'adition.com', 'buysellads.com', 'carbonads.com',
  // Trackers & push-spam networks
  'google-analytics.com', 'googletagmanager.com', 'quantserve.com', 'scorecardresearch.com',
  'histats.com', 'statcounter.com', 'mc.yandex.ru', 'an.yandex.ru', 'hotjar.com',
  'clarity.ms', 'bat.bing.com', 'ads-twitter.com', 'connect.facebook.net',
  'crwdcntrl.net', 'demdex.net', 'bluekai.com', 'rlcdn.com', 'tapad.com', 'agkn.com',
  'exelator.com', 'eyeota.net', 'krxd.net', 'liadm.com', 'id5-sync.com', 'liveintent.com',
  'pippio.com', 'semasio.net', 'zeotap.com', 'intentiq.com', 'permutive.com',
  'fullstory.com', 'mouseflow.com', 'crazyegg.com', 'luckyorange.com', 'inspectlet.com',
  'chartbeat.com', 'chartbeat.net', 'comscore.com', 'imrworldwide.com', 'omtrdc.net', '2o7.net',
  'onesignal.com', 'pushwoosh.com', 'webpushr.com', 'gravitec.net', 'izooto.com',
  'subscribers.com', 'aimtell.com', 'cleverpush.com', 'sharethis.com', 'addthis.com'
])

const THIRD_PARTY_AD_PATH = /(?:^|\/)(?:pagead|popunder|adserver|adsystem|prebid)(?:\/|\.|$)|\/(?:pop|popunder|adbanner|adsense)\.js(?:\?|$)/i

function hostInSet(hostname: string, set: Set<string>): boolean {
  const lower = hostname.toLowerCase().replace(/^www\./, '')
  if (set.has(lower)) return true
  let dot = lower.indexOf('.')
  while (dot !== -1) {
    if (set.has(lower.slice(dot + 1))) return true
    dot = lower.indexOf('.', dot + 1)
  }
  return false
}

/**
 * True when an in-app browser subresource request is an ad, popunder, or tracker.
 * Never blocks main-frame navigations, same-site requests, or captcha providers.
 */
export function shouldBlockRequest(requestUrl: string, pageUrl: string, resourceType: string): boolean {
  if (resourceType === 'mainFrame') return false
  let target: URL
  try {
    target = new URL(requestUrl)
  } catch {
    return false
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return false
  if (hostInSet(target.hostname, CAPTCHA_ALLOW)) return false
  if ((target.hostname === 'google.com' || target.hostname.endsWith('.google.com')) && target.pathname.startsWith('/recaptcha')) return false

  try {
    const page = new URL(pageUrl)
    if (siteKey(page.hostname) === siteKey(target.hostname)) return false
  } catch {
    /* ignore invalid pageUrl */
  }

  if (hostInSet(target.hostname, AD_HOSTS)) return true
  if ((resourceType === 'script' || resourceType === 'subFrame' || resourceType === 'xhr' || resourceType === 'image') &&
      THIRD_PARTY_AD_PATH.test(target.pathname)) {
    return true
  }
  return false
}
