import { app, net } from 'electron'

// Encrypted DNS and Encrypted Client Hello for the pixeldrain mirror.
//
// On the user's network a filter matches the name `cdn.pixeldrain.eu.cc`
// in plain DNS and in the TLS handshake (SNI) and answers with TLS alert 49
// "access denied" within 1 to 2 ms, whatever the destination. It then
// blocks the mirror's IP address for a while, even for other names.
// Firefox gets through because it uses DNS over HTTPS and Encrypted Client
// Hello, so the name never appears in the clear. Chromium does the same once
// its built-in resolver uses DNS over HTTPS (it then reads the ECH key from
// the HTTPS record). QUIC must be off, because Chromium sends the name in the
// clear in a QUIC handshake.
//
// So the whole app uses DNS over HTTPS in secure mode, with QUIC off. If no
// DNS-over-HTTPS server answers, Scout falls back to the system resolver and
// the pixeldrain mirror is not used.

const SERVERS = ['https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query', 'https://dns.quad9.net/dns-query']

let ready: Promise<boolean> | undefined

/** Call before `app.whenReady()`. */
export function disableQuic(): void {
  app.commandLine.appendSwitch('disable-quic')
}

/** In secure mode there is no fallback, so any successful lookup proves DNS over HTTPS works. */
async function probe(): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await net.resolveHost('pixeldrain.com', { source: 'dns', cacheUsage: 'disallowed' })
      if (result.endpoints.length) return true
    } catch {
      /* try once more */
    }
  }
  return false
}

/** Call once after `app.whenReady()`, before the first request. */
export function configureEncryptedDns(): Promise<boolean> {
  ready ??= (async () => {
    app.configureHostResolver({ enableBuiltInResolver: true, secureDnsMode: 'secure', secureDnsServers: SERVERS })
    const ok = await probe()
    if (!ok) {
      console.error('[dns] no DNS-over-HTTPS server answered. Using the system resolver.')
      app.configureHostResolver({ enableBuiltInResolver: true, secureDnsMode: 'off' })
    }
    return ok
  })()
  return ready
}

/** True once DNS over HTTPS is confirmed working, so names stay out of plain DNS and, with ECH, out of TLS. */
export function encryptedDns(): Promise<boolean> {
  return ready ?? Promise.resolve(false)
}
