// Antivirus tools quarantine files as they are written or opened. Node then
// reports the file as missing, locked or with libuv's UNKNOWN code (Windows
// error 225, "contains a virus"). These helpers turn that into a clear message.

const FS_CODES = new Set(['ENOENT', 'EPERM', 'EACCES', 'EBUSY', 'UNKNOWN', 'EIO'])

/** True for file system errors that usually mean an antivirus removed or locked a file. */
export function looksBlocked(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code
  if (typeof code === 'string' && FS_CODES.has(code)) return true
  return /virus|potentially unwanted|operation did not complete successfully/i.test((error as Error | undefined)?.message ?? '')
}

export const GBE_REPO_URL = 'https://github.com/Detanup01/gbe_fork'

export function emulatorBlockedMessage(folder: string): string {
  return `Your antivirus likely blocked or removed the gbe_fork files. This is a known false positive for emulator DLLs. ` +
    `Scout did not change any antivirus settings. To install it, allow ${folder} in your antivirus, then try again.`
}

export function downloadBlockedMessage(name: string): string {
  return `Your antivirus likely blocked or removed ${name}. Check its quarantine or protection history, then try again.`
}
