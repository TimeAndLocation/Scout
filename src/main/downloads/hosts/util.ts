import { ResolveError } from './types'

/** Runs a pure parser and turns its errors into a ResolveError with the same message. */
export function parsed<T>(parse: () => T): T {
  try {
    return parse()
  } catch (error) {
    throw error instanceof ResolveError ? error : new ResolveError((error as Error).message)
  }
}
