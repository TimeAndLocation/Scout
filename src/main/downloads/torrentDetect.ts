// Pure helpers for finding torrent clients on Windows. torrent.ts runs the
// registry queries and file checks; these functions only parse and decide.

export interface KnownClient {
  id: string
  name: string
  exe: string
  /** Folders relative to an environment variable, e.g. ['ProgramFiles', 'qBittorrent']. */
  folders: Array<[string, string]>
}

export const KNOWN_CLIENTS: KnownClient[] = [
  {
    id: 'qbittorrent', name: 'qBittorrent', exe: 'qbittorrent.exe',
    folders: [['ProgramFiles', 'qBittorrent'], ['ProgramFiles(x86)', 'qBittorrent'], ['LOCALAPPDATA', 'Programs\\qBittorrent']]
  },
  {
    id: 'transmission', name: 'Transmission', exe: 'transmission-qt.exe',
    folders: [['ProgramFiles', 'Transmission'], ['ProgramFiles(x86)', 'Transmission']]
  },
  {
    id: 'deluge', name: 'Deluge', exe: 'deluge.exe',
    folders: [['ProgramFiles', 'Deluge'], ['ProgramFiles(x86)', 'Deluge']]
  },
  {
    id: 'bittorrent', name: 'BitTorrent', exe: 'bittorrent.exe',
    folders: [['APPDATA', 'BitTorrent'], ['ProgramFiles', 'BitTorrent'], ['ProgramFiles(x86)', 'BitTorrent']]
  },
  {
    id: 'utorrent', name: 'µTorrent', exe: 'utorrent.exe',
    folders: [['APPDATA', 'uTorrent'], ['ProgramFiles', 'uTorrent'], ['ProgramFiles(x86)', 'uTorrent']]
  }
]

export interface RegValue {
  key: string
  name: string
  type: string
  data: string
}

/** Parses `reg query` output into key/value rows. */
export function parseRegQuery(output: string): RegValue[] {
  const values: RegValue[] = []
  let key = ''
  for (const line of output.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) {
      key = line.trim()
      continue
    }
    const match = line.match(/^\s{2,}(.+?)\s{2,}(REG_[A-Z_]+)(?:\s{2,}(.*))?$/)
    if (match) values.push({ key, name: match[1], type: match[2], data: (match[3] ?? '').trim() })
  }
  return values
}

/** Expands %VAR% references the way REG_EXPAND_SZ values expect. */
export function expandEnv(value: string, env: Record<string, string | undefined>): string {
  const lookup = new Map(Object.entries(env).map(([name, data]) => [name.toLowerCase(), data]))
  return value.replace(/%([^%]+)%/g, (whole, name: string) => lookup.get(name.toLowerCase()) ?? whole)
}

/** The executable in a shell open command such as `"C:\App\app.exe" "%1"` or a DisplayIcon `C:\App\app.exe,0`. */
export function commandExe(command: string, env: Record<string, string | undefined> = {}): string | undefined {
  const text = expandEnv(command.trim(), env)
  const quoted = text.match(/^"([^"]+\.exe)"/i)
  const exe = quoted?.[1] ?? text.match(/^([^"]+?\.exe)(?=$|[\s,])/i)?.[1]
  if (!exe || !/^[a-z]:\\/i.test(exe) || /[\r\n"<>|*?]/.test(exe)) return
  return exe
}

const baseName = (path: string): string => path.slice(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1).toLowerCase()

export function identifyClient(exe: string): KnownClient | undefined {
  const name = baseName(exe)
  return KNOWN_CLIENTS.find((client) => client.exe === name)
}

/** Candidate install paths for every known client, from environment folders. */
export function candidatePaths(env: Record<string, string | undefined>): Array<{ client: KnownClient; exe: string }> {
  const lookup = new Map(Object.entries(env).map(([name, data]) => [name.toLowerCase(), data]))
  const result: Array<{ client: KnownClient; exe: string }> = []
  for (const client of KNOWN_CLIENTS) {
    for (const [variable, folder] of client.folders) {
      const base = lookup.get(variable.toLowerCase())
      if (base) result.push({ client, exe: `${base.replace(/[\\/]+$/, '')}\\${folder}\\${client.exe}` })
    }
  }
  return result
}

export function isMagnet(url: string): boolean {
  return /^magnet:\?/i.test(url) && /[?&]xt=urn:bt(?:ih|mh):[a-z0-9]+/i.test(url) && url.length < 8192 && !/[\x00-\x1f\s"]/.test(url)
}
