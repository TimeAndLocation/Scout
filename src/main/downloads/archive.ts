import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { path7za } from '7zip-bin'
import { parseRegQuery } from './torrentDetect'
import { DEFAULT_PASSWORD } from '@shared/downloads'
import { checkedFolder, inside, validateListing } from './safety'

const execFileAsync = promisify(execFile)

/** Thrown for a RAR archive when 7-Zip is not installed. The archive stays where it is. */
export class NeedsSevenZip extends Error {
  constructor() {
    super('Install 7-Zip (7-zip.org) to extract RAR archives. The download is saved in your download folder.')
  }
}

let installed: Promise<string | undefined> | undefined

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

/** The bundled 7-Zip standalone build (7z and zip, no RAR). Unpacked from the asar in packaged builds. */
export function bundledSevenZip(): string {
  const exe = path7za.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
  if (!isAbsolute(exe) || !existsSync(exe)) throw new Error('The bundled extractor is missing. Reinstall Scout or install 7-Zip.')
  return exe
}

export async function sevenZipFor(archive: string): Promise<string> {
  const exe = await installedSevenZip()
  if (exe) return exe
  if (/\.rar$/i.test(archive)) throw new NeedsSevenZip()
  return bundledSevenZip()
}

/** A 7-Zip failure. `wrongPassword` means another password may work. */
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

/** Runs 7-Zip without a shell and with stdin closed, so a password prompt fails instead of hanging. */
function run(exe: string, args: string[], options: RunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    options.signal.throwIfAborted()
    const child = spawn(exe, args, { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'], signal: options.signal })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      if (options.keep && stdout.length < options.keep) stdout += text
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
      reject(new SevenZipError(friendly(output), /wrong password|can ?not open encrypted archive/i.test(output)))
    })
  })
}

function friendly(output: string): string {
  if (/wrong password|can not open encrypted archive/i.test(output)) return 'The archive needs a password Scout does not know. Extract it yourself with the password from the post.'
  if (/not enough space|disk is full/i.test(output)) return 'Not enough disk space to extract the archive.'
  if (/missing volume|unexpected end|can ?not open the file as archive|headers error|data error|crc failed/i.test(output)) {
    return 'The archive is incomplete or damaged. Check that every part downloaded.'
  }
  if (/unsupported/i.test(output)) return 'This archive type needs the full 7-Zip. Install it from 7-zip.org.'
  return '7-Zip could not extract the archive.'
}

/** Lists the archive and refuses unsafe names before anything is written. */
export async function listArchive(exe: string, archive: string, password: string, signal: AbortSignal): Promise<{ paths: string[]; encrypted: boolean }> {
  const output = await run(exe, ['l', '-ba', '-slt', '-sccUTF-8', `-p${password}`, '--', archive], { signal, keep: 64 * 1024 * 1024 })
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
  const exe = await sevenZipFor(archive)
  const passwords = options.passwords.length ? options.passwords : [DEFAULT_PASSWORD]
  for (const password of passwords) {
    try {
      const { encrypted } = await listArchive(exe, archive, password, options.signal)
      await checkedFolder(folder)
      await run(exe, ['x', '-aoa', '-y', '-bso0', '-bsp1', '-sccUTF-8', `-p${password}`, `-o${folder}`, '--', archive], {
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
