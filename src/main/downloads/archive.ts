import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { path7za } from '7zip-bin'
import { parseRegQuery } from './torrentDetect.ts'
import { DEFAULT_PASSWORDS } from '../../shared/downloads.ts'
import { checkedFolder, inside, validateListing, validateUnrarListing } from './safety.ts'

const execFileAsync = promisify(execFile)

/** Thrown for a RAR archive when neither 7-Zip nor WinRAR is installed. The archive stays where it is. */
export class NeedsSevenZip extends Error {
  constructor() {
    super('Install 7-Zip (7-zip.org) or WinRAR to extract RAR archives. The download is saved in your download folder.')
  }
}

export interface ArchiveExtractor {
  kind: '7zip' | 'unrar'
  exe: string
}

let installed: Promise<string | undefined> | undefined
let installedRar: Promise<string | undefined> | undefined

/** An installed 7-Zip: the usual folders first, then the path its installer writes to the registry. */
export function installedSevenZip(refresh = false): Promise<string | undefined> {
  if (installed && !refresh) return installed
  installed = (async () => {
    const roots = [process.env['ProgramFiles'], process.env['ProgramW6432'], process.env['ProgramFiles(x86)'], 'C:\\Program Files']
    for (const root of roots) {
      const exe = root && join(root, '7-Zip', '7z.exe')
      if (exe && existsSync(exe)) return exe
    }
    for (const key of ['HKLM\\SOFTWARE\\7-Zip', 'HKCU\\SOFTWARE\\7-Zip', 'HKLM\\SOFTWARE\\WOW6432Node\\7-Zip']) {
      try {
        const { stdout } = await execFileAsync('reg.exe', ['query', key], { windowsHide: true, timeout: 5000 })
        for (const value of parseRegQuery(stdout)) {
          if (!/^Path(?:64)?$/i.test(value.name)) continue
          const exe = join(value.data, '7z.exe')
          if (isAbsolute(exe) && existsSync(exe)) return exe
        }
      } catch {
        /* key not present */
      }
    }
    return undefined
  })()
  return installed
}

function winRarConsoleIn(folder: string): string | undefined {
  for (const name of ['UnRAR.exe', 'Rar.exe']) {
    const exe = join(folder, name)
    if (isAbsolute(exe) && existsSync(exe)) return exe
  }
  return undefined
}

/** An installed WinRAR console extractor (`UnRAR.exe` or `Rar.exe`): usual folders first, then the registry. */
export function installedWinRar(refresh = false): Promise<string | undefined> {
  if (installedRar && !refresh) return installedRar
  installedRar = (async () => {
    const roots = [
      process.env['ProgramFiles'],
      process.env['ProgramW6432'],
      process.env['ProgramFiles(x86)'],
      'C:\\Program Files',
      'C:\\Program Files (x86)'
    ]
    for (const root of roots) {
      const exe = root && winRarConsoleIn(join(root, 'WinRAR'))
      if (exe) return exe
    }
    for (const key of [
      'HKLM\\SOFTWARE\\WinRAR',
      'HKCU\\SOFTWARE\\WinRAR',
      'HKLM\\SOFTWARE\\WOW6432Node\\WinRAR',
      'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\WinRAR.exe',
      'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\WinRAR.exe'
    ]) {
      try {
        const { stdout } = await execFileAsync('reg.exe', ['query', key], { windowsHide: true, timeout: 5000 })
        for (const value of parseRegQuery(stdout)) {
          const folder = /^Path$/i.test(value.name)
            ? value.data
            : /^(?:exe64|exe32|\(Default\))$/i.test(value.name)
              ? dirname(value.data)
              : undefined
          const exe = folder && winRarConsoleIn(folder)
          if (exe) return exe
        }
      } catch {
        /* key not present */
      }
    }
    return undefined
  })()
  return installedRar
}

/** The bundled 7-Zip standalone build (7z and zip, no RAR). Unpacked from the asar in packaged builds. */
export function bundledSevenZip(): string {
  const exe = path7za.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
  if (!isAbsolute(exe) || !existsSync(exe)) throw new Error('The bundled extractor is missing. Reinstall Scout or install 7-Zip.')
  return exe
}

export async function extractorFor(archive: string): Promise<ArchiveExtractor> {
  const exe = await installedSevenZip()
  if (exe) return { kind: '7zip', exe }
  if (/\.rar$/i.test(archive)) {
    const unrar = await installedWinRar()
    if (unrar) return { kind: 'unrar', exe: unrar }
    throw new NeedsSevenZip()
  }
  return { kind: '7zip', exe: bundledSevenZip() }
}

export async function sevenZipFor(archive: string): Promise<string> {
  return (await extractorFor(archive)).exe
}

/** An archive extractor failure. `wrongPassword` means another password may work. */
export class SevenZipError extends Error {
  wrongPassword: boolean
  constructor(message: string, wrongPassword = false) {
    super(message)
    this.wrongPassword = wrongPassword
  }
}

interface RunOptions {
  signal: AbortSignal
  onOutput?(text: string): void
  /** Keep stdout, up to this many bytes. */
  keep?: number
}

/** Runs an extractor without a shell and with stdin closed, so a password prompt fails instead of hanging. */
function run(exe: string, args: string[], options: RunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    options.signal.throwIfAborted()
    const child = spawn(exe, args, { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'], signal: options.signal })
    let stdout = ''
    let stderr = ''
    const limit = options.keep ?? 8192
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      if (stdout.length < limit) stdout += text
      options.onOutput?.(text)
    })
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      if (stderr.length < 8192) stderr += text
    })
    child.once('error', reject)
    child.once('close', (code) => {
      if (options.signal.aborted) return reject(new Error('Cancelled'))
      if (code === 0) return resolve(stdout)
      if (options.keep && stdout.length >= options.keep) return reject(new Error('The archive listing is too large.'))
      const output = stderr || stdout
      const wrongPassword = code === 11 || /wrong password|incorrect password|can ?not open encrypted archive/i.test(output)
      reject(new SevenZipError(friendly(output, wrongPassword), wrongPassword))
    })
  })
}

function friendly(output: string, wrongPassword = false): string {
  if (wrongPassword || /wrong password|incorrect password|can ?not open encrypted archive/i.test(output)) {
    return 'The archive needs a password Scout does not know. Extract it yourself with the password from the post.'
  }
  if (/not enough (?:disk )?space|disk is full/i.test(output)) return 'Not enough disk space to extract the archive.'
  if (/missing volume|cannot find volume|unexpected end|can ?not open the file as archive|is not rar archive|headers error|data error|crc failed|checksum error|corrupt/i.test(output)) {
    return 'The archive is incomplete or damaged. Check that every part downloaded.'
  }
  if (/unsupported/i.test(output)) return 'This archive type needs the full 7-Zip or WinRAR.'
  return 'Could not extract the archive.'
}

/** Lists the archive and refuses unsafe names before anything is written. */
export async function listArchive(
  extractor: ArchiveExtractor | string,
  archive: string,
  password: string,
  signal: AbortSignal
): Promise<{ paths: string[]; encrypted: boolean }> {
  const target: ArchiveExtractor = typeof extractor === 'string' ? { kind: '7zip', exe: extractor } : extractor
  if (target.kind === 'unrar') {
    const pw = password ? `-p${password}` : '-p-'
    const output = await run(target.exe, ['lta', '-v', '-cfg-', '-c-', '-scfr', pw, '--', archive], { signal, keep: 64 * 1024 * 1024 })
    return {
      paths: validateUnrarListing(output),
      encrypted: /^\s*Flags:\s*.*\bencrypted\b/m.test(output) || /^Details:.*\bencrypted\b/im.test(output)
    }
  }
  const output = await run(target.exe, ['l', '-ba', '-slt', '-sccUTF-8', `-p${password}`, '--', archive], { signal, keep: 64 * 1024 * 1024 })
  return { paths: validateListing(output), encrypted: /^Encrypted = \+/m.test(output) }
}

export interface ExtractOptions {
  signal: AbortSignal
  /** Tried in order until one opens the archive. */
  passwords: string[]
  onProgress?(percent: number): void
}

async function emptyFolder(folder: string): Promise<void> {
  for (const entry of await readdir(folder)) await rm(join(folder, entry), { recursive: true, force: true })
}

/**
 * Extracts `archive` into the existing empty `folder`. Returns the password
 * that opened it, or undefined when the archive is not encrypted.
 */
export async function extract(archive: string, folder: string, options: ExtractOptions): Promise<string | undefined> {
  const extractor = await extractorFor(archive)
  const passwords = options.passwords.length ? options.passwords : DEFAULT_PASSWORDS
  for (const password of passwords) {
    try {
      const { encrypted } = await listArchive(extractor, archive, password, options.signal)
      await checkedFolder(folder)
      const args = extractor.kind === 'unrar'
        ? ['x', '-cfg-', '-c-', '-y', '-o+', '-scfr', password ? `-p${password}` : '-p-', `-op${folder}`, '--', archive]
        : ['x', '-aoa', '-y', '-bso0', '-bsp1', '-sccUTF-8', `-p${password}`, `-o${folder}`, '--', archive]
      await run(extractor.exe, args, {
        signal: options.signal,
        onOutput: (text) => {
          const percent = text.match(/(\d{1,3})%(?!.*\d%)/s)?.[1]
          if (percent) options.onProgress?.(Math.min(100, Number(percent)))
        }
      })
      return encrypted ? password : undefined
    } catch (error) {
      if (!(error instanceof SevenZipError && error.wrongPassword) || options.signal.aborted) throw error
      await emptyFolder(folder)
    }
  }
  throw new SevenZipError(`None of the passwords worked (${passwords.join(', ')}). Extract it yourself with the password from the post.`, true)
}

/** Extracts single members without their folders into `folder`. Used for gbe_fork's DLLs. */
export async function extractMember(archive: string, member: string, folder: string, signal: AbortSignal): Promise<void> {
  const exe = (await installedSevenZip()) ?? bundledSevenZip()
  await mkdir(folder, { recursive: true })
  await run(exe, ['e', '-aoa', '-y', '-bso0', '-sccUTF-8', '-p-', `-o${folder}`, '--', archive, member], { signal })
}

/** Every regular file under `root`, relative and with forward slashes. Refuses links. */
export async function filesUnder(root: string, limit = 200_000): Promise<string[]> {
  await checkedFolder(root)
  const files: string[] = []
  async function walk(folder: string, prefix: string): Promise<void> {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = inside(folder, entry.name)
      const relative = prefix + entry.name
      if (entry.isDirectory()) await walk(path, `${relative}/`)
      else if (entry.isFile() && (await lstat(path)).nlink === 1) files.push(relative)
      else throw new Error('The folder contains links or special files.')
      if (files.length > limit) throw new Error('The folder has too many files.')
    }
  }
  await walk(root, '')
  return files
}
