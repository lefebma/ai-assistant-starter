/**
 * Settings > Usage (card #290): what metered use costs, from records the box
 * already keeps. Voice is the only meter today; `UsageMeter` is the shape a
 * second one would fill. Nothing here stores anything: a call's cost is its
 * billed seconds (written into the call's transcript when it ends) times one
 * rate, so the page and the transcript can never disagree about a call.
 */

/**
 * USD per minute of a live voice call: GPT-Live (1.2) is $0.05/min for the whole
 * session (input and output together), billed per second. Same rate Umi uses
 * (developers.openai.com/api/docs/models/gpt-live-1.2, checked 2026-12-21). It is
 * an estimate and the page says so. One constant, not a setting: a new env key
 * would need a place in the root helper's allowlist.
 */
export const VOICE_USD_PER_MINUTE = 0.05
/** USD per minute while a call is paused in standby (same model page, ADO #207). */
export const VOICE_STANDBY_USD_PER_MINUTE = 0.02
export const RECENT_LIMIT = 20

export interface UsageCall {
  id: string
  /** Epoch ms. */
  startedAt: number
  /** Billed length, or null when the transcript does not say. */
  seconds: number | null
  /** Part of `seconds` paused in standby, priced at the standby rate when one is given. */
  pausedSeconds?: number
}

export interface UsageTotal {
  calls: number
  seconds: number
  /** Null when there is no rate, so the page shows no dollars. */
  costUsd: number | null
}

export interface UsageRecent {
  id: string
  startedAt: number
  seconds: number | null
  costUsd: number | null
}

export interface UsageMeter {
  id: 'voice'
  label: string
  today: UsageTotal
  last7Days: UsageTotal
  month: UsageTotal
  recent: UsageRecent[]
}

const money = (n: number) => Math.round(n * 1e6) / 1e6

/** `YYYY-MM-DD` of an instant on the wall clock of `timeZone`. */
function dayKey(ms: number, timeZone: string): string {
  let p: Intl.DateTimeFormatPart[]
  try {
    p = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms))
  } catch {
    // An invalid TIMEZONE setting falls back to UTC rather than failing the panel.
    p = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms))
  }
  const get = (t: string) => p.find((x) => x.type === t)!.value
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function buildUsage(
  calls: UsageCall[],
  opts: { now: number; timeZone: string; usdPerMinute: number; standbyUsdPerMinute?: number },
): UsageMeter {
  const { now, timeZone, usdPerMinute } = opts
  const standby = opts.standbyUsdPerMinute
  const cost = (seconds: number | null, pausedSeconds = 0): number | null => {
    if (!(usdPerMinute > 0) || seconds === null) return null
    const paused = standby !== undefined && standby >= 0 && pausedSeconds > 0 ? Math.min(pausedSeconds, seconds) : 0
    return money(((seconds - paused) / 60) * usdPerMinute + (paused / 60) * (standby ?? 0))
  }

  const today = dayKey(now, timeZone)
  const [y, m, d] = today.split('-').map(Number) as [number, number, number]
  // Calendar arithmetic on the date itself, so a daylight-saving change cannot skip or repeat a day.
  const week = new Set(Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10)))
  const monthPrefix = today.slice(0, 7)

  const zero = (): UsageTotal => ({ calls: 0, seconds: 0, costUsd: usdPerMinute > 0 ? 0 : null })
  const out = { today: zero(), last7Days: zero(), month: zero() }
  const add = (t: UsageTotal, c: UsageCall) => {
    t.calls++
    t.seconds += c.seconds ?? 0
    if (t.costUsd !== null) t.costUsd = money(t.costUsd + (cost(c.seconds, c.pausedSeconds) ?? 0))
  }
  for (const c of calls) {
    const k = dayKey(c.startedAt, timeZone)
    if (k === today) add(out.today, c)
    if (week.has(k)) add(out.last7Days, c)
    if (k.startsWith(monthPrefix)) add(out.month, c)
  }
  const recent = [...calls]
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, RECENT_LIMIT)
    .map((c) => ({ id: c.id, startedAt: c.startedAt, seconds: c.seconds, costUsd: cost(c.seconds, c.pausedSeconds) }))
  return { id: 'voice', label: 'Voice calls', ...out, recent }
}
