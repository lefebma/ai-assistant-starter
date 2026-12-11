/** Auto-update state, kept as JSON strings in app_state. Every read tolerates missing or corrupt values. */
import { getAppState, setAppState } from '../db.js'

const K_ON = 'general.autoUpdate'
const K_FAILURE = 'general.autoUpdateFailure'
const K_ATTEMPT = 'general.autoUpdateAttempt'
const K_PENDING = 'general.autoUpdatePendingMorning'

function readJson(key: string): Record<string, unknown> | null {
  const raw = getAppState(key)
  if (!raw) return null
  try {
    const v: unknown = JSON.parse(raw)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const isStr = (v: unknown): v is string => typeof v === 'string'
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export function getAutoUpdate(): boolean {
  return getAppState(K_ON) === 'true'
}

export function setAutoUpdate(on: boolean): void {
  setAppState(K_ON, on ? 'true' : 'false')
}

export interface AutoUpdateFailure {
  version: string
  count: number
  at: number
}

export function getFailure(): AutoUpdateFailure | null {
  const v = readJson(K_FAILURE)
  if (!v || !isStr(v.version) || !isNum(v.count) || !isNum(v.at)) return null
  return { version: v.version, count: v.count, at: v.at }
}

/** The same version counts up; a different version starts again at 1. */
export function recordFailure(version: string, now: number): void {
  const prev = getFailure()
  const count = prev && prev.version === version ? prev.count + 1 : 1
  setAppState(K_FAILURE, JSON.stringify({ version, count, at: now }))
}

export function clearFailure(): void {
  setAppState(K_FAILURE, 'null')
}

export interface AutoUpdateAttempt {
  at: number
  from: string
  to: string
  /** A failed outcome for this attempt was already processed at a boot. */
  handled?: boolean
  /** Installed in process, but the restart was held because work was running. */
  restartHeld?: boolean
}

export function getAttempt(): AutoUpdateAttempt | null {
  const v = readJson(K_ATTEMPT)
  if (!v || !isNum(v.at) || !isStr(v.from) || !isStr(v.to)) return null
  const out: AutoUpdateAttempt = { at: v.at, from: v.from, to: v.to }
  if (v.handled === true) out.handled = true
  if (v.restartHeld === true) out.restartHeld = true
  return out
}

export function recordAttempt(a: AutoUpdateAttempt): void {
  const out: AutoUpdateAttempt = { at: a.at, from: a.from, to: a.to }
  if (a.handled) out.handled = true
  if (a.restartHeld) out.restartHeld = true
  setAppState(K_ATTEMPT, JSON.stringify(out))
}

export function clearAttempt(): void {
  setAppState(K_ATTEMPT, 'null')
}

export interface PendingMorning {
  version: string
  from: string
  at: number
  failed?: string
}

export function getPendingMorning(): PendingMorning | null {
  const v = readJson(K_PENDING)
  if (!v || !isStr(v.version) || !isStr(v.from) || !isNum(v.at)) return null
  const out: PendingMorning = { version: v.version, from: v.from, at: v.at }
  if (isStr(v.failed)) out.failed = v.failed
  return out
}

export function setPendingMorning(p: PendingMorning): void {
  // An unsent message keeps its earliest `from`, so two updates before one
  // morning read as one span of releases ending at the latest version.
  const prev = getPendingMorning()
  if (prev && prev.from) p = { ...p, from: prev.from }
  setAppState(K_PENDING, JSON.stringify(p))
}

export function clearPendingMorning(): void {
  setAppState(K_PENDING, 'null')
}
