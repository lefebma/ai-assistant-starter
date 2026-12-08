/**
 * The web setup asks for far less than the terminal wizard: your messaging
 * app and how the assistant reaches a model. Who you are comes from the first
 * chat. Everything else gets the answer the wizard would get from someone who
 * skipped the optional questions (no email yet, no optional skills, no monthly
 * audit). Email comes later through the connectors, and keys through /secret
 * in chat.
 */
import { buildEmailSignature, type AiProvider, type Answers, type EngineChoice } from '../plan.js'
import { PROVISIONAL } from '../saved.js'
import { PERSONALITY_PRESETS } from '../wizard.js'
import type { Fetch } from './telegram.js'

export interface WebProfile {
  ownerName: string
  assistantName: string
  timezone: string
  city: string
  /** Index into PERSONALITY_PRESETS. */
  vibe: number
  ownerBio: string
}

export interface WebEngine {
  kind: EngineChoice
  provider?: AiProvider
  model?: string
}

export const DEFAULT_MODELS: Record<AiProvider, string> = {
  anthropic: '',
  openai: 'gpt-5',
  google: 'gemini-2.5-pro',
}

export class InputError extends Error {}

/**
 * A name that is safe everywhere it lands: markdown, .env, and the JSON skill
 * manifests it is substituted into raw. So no control characters, no quotation
 * marks or backslashes, something left after trimming, and at most `max` long.
 */
export function validName(v: string, max: number): boolean {
  const t = v.trim()
  return t.length > 0 && t.length <= max && !/[\u0000-\u001f\u007f"\\]/.test(t)
}

export function isTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(tz)
  } catch {
    return false
  }
}

/** The browser's timezone, or UTC when it is missing or not one this computer knows. */
export function parseTimezone(raw: unknown): string {
  return typeof raw === 'string' && isTimezone(raw.trim()) ? raw.trim() : 'UTC'
}

/**
 * Stand-ins for the profile the web setup no longer asks for. The first chat
 * replaces them. The owner is the first word of the Telegram pairing name; the
 * assistant borrows the bot's own name.
 */
export function provisionalProfile(pairingName: string, botFirstName: string | undefined, timezone: string): WebProfile {
  const first = pairingName.trim().split(/\s+/)[0] ?? ''
  const bot = botFirstName?.trim() ?? ''
  return {
    ownerName: first !== 'Unknown' && validName(first, 80) ? first : PROVISIONAL.ownerName,
    assistantName: validName(bot, 40) ? bot : PROVISIONAL.assistantName,
    timezone,
    city: '',
    vibe: PROVISIONAL.vibeIndex,
    ownerBio: '',
  }
}

export function parseEngine(input: unknown, subscriptionAllowed: boolean): WebEngine & { key: string } {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const kind = raw['kind']
  if (kind === 'subscription') {
    if (!subscriptionAllowed) throw new InputError('A Claude subscription sign-in is not available on this install. Use an API key.')
    return { kind: 'subscription', key: '' }
  }
  if (kind === 'later') return { kind: 'later', key: '' }
  if (kind !== 'api-key') throw new InputError('Choose how your assistant reaches an AI model.')
  const provider = raw['provider']
  if (provider !== 'anthropic' && provider !== 'openai' && provider !== 'google') throw new InputError('Choose whose API key this is.')
  const key = typeof raw['key'] === 'string' ? raw['key'].trim() : ''
  if (!/^[A-Za-z0-9_\-.]{20,256}$/.test(key)) throw new InputError('That API key does not look right. Copy it again, the whole key.')
  const model = typeof raw['model'] === 'string' && raw['model'].trim() ? raw['model'].trim() : DEFAULT_MODELS[provider]
  if (model && !/^[A-Za-z0-9._:\-/]{1,80}$/.test(model)) throw new InputError('That model name does not look right.')
  return { kind: 'api-key', provider, model, key }
}

export interface Place {
  latitude: string
  longitude: string
  tempUnit: 'celsius' | 'fahrenheit'
  /** The name the lookup matched, e.g. "Toronto, Ontario, Canada". */
  label: string
  /** The city's IANA timezone, when the lookup gave one this computer knows. */
  timezone?: string
}

const FAHRENHEIT = new Set(['US', 'LR', 'MM', 'BS', 'BZ', 'KY', 'PW'])

/**
 * Coordinates for the weather skill, so nobody is asked for a latitude.
 * Open-Meteo is the service the weather skill already calls, and only the
 * city name is sent. Null when it cannot say; the caller falls back.
 */
export async function lookUpCity(f: Fetch, city: string): Promise<Place | null> {
  if (!city) return null
  try {
    const res = await f(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=${encodeURIComponent(city)}`, {
      signal: AbortSignal.timeout(5000),
    })
    const body = (await res.json()) as { results?: Array<{ latitude: number; longitude: number; country_code?: string; name: string; admin1?: string; country?: string; timezone?: unknown }> }
    const r = body.results?.[0]
    if (!r) return null
    return {
      latitude: r.latitude.toFixed(2),
      longitude: r.longitude.toFixed(2),
      tempUnit: FAHRENHEIT.has((r.country_code ?? '').toUpperCase()) ? 'fahrenheit' : 'celsius',
      label: [r.name, r.admin1, r.country].filter(Boolean).join(', '),
      ...(typeof r.timezone === 'string' && isTimezone(r.timezone) ? { timezone: r.timezone } : {}),
    }
  } catch {
    return null
  }
}

/**
 * The website question's answer from the page: only a literal true is a yes,
 * so anything missing or malformed leaves the fence off (the default).
 */
export function parseRestrictSites(raw: unknown): boolean {
  return raw === true
}

/** The wizard's Answers for a web setup. Secrets are deliberately absent: they go to the vault. */
export function answersFromWeb(profile: WebProfile, engine: WebEngine, place: Place | null, projectPath: string, restrictSites = false): Answers {
  return {
    ownerName: profile.ownerName,
    assistantName: profile.assistantName,
    timezone: profile.timezone,
    city: profile.city || place?.label || '',
    platform: 'Telegram',
    engine: engine.kind,
    ...(engine.kind === 'api-key' ? { aiProvider: engine.provider, aiModel: engine.model ?? '' } : {}),
    personalityVibe: PERSONALITY_PRESETS[profile.vibe] ?? PERSONALITY_PRESETS[1]!,
    ownerBio: profile.ownerBio,
    emailProvider: 'Skip for now',
    emailAddress: '',
    gmailAddress: '',
    gmailAddress2: '',
    outlookAddress: '',
    outlookAddress2: '',
    emailSignature: buildEmailSignature({ name: profile.ownerName, title: '', phone: '', email: '' }),
    // The wizard's own defaults when the city lookup fails: no coordinates.
    latitude: place?.latitude ?? PROVISIONAL.latitude,
    longitude: place?.longitude ?? PROVISIONAL.longitude,
    tempUnit: place?.tempUnit ?? PROVISIONAL.tempUnit,
    monthlyAudit: false,
    restrictSites,
    skills: { webResearch: false, apollo: false, antilibrary: false, notion: false, kanbanzone: false, wordpress: false },
    keys: {},
    projectPath,
  }
}
