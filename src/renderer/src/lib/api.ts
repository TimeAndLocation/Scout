import type { ErrorCode } from '@shared/ipc'

export const api = window.api

export interface ErrorInfo {
  code: ErrorCode | 'UNKNOWN'
  message: string
}

/** Recovers the error code the preload packs into the message ("[CODE] text"). */
export function errorInfo(err: unknown): ErrorInfo {
  const raw = err instanceof Error ? err.message : String(err)
  // Electron prefixes IPC errors with "Error invoking remote method ...: Error: ".
  const msg = raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  const m = msg.match(/^\[([A-Z_]+)\]\s*(.*)$/s)
  return m ? { code: m[1] as ErrorCode, message: m[2] } : { code: 'UNKNOWN', message: msg }
}

export function newRequestId(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}
