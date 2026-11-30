/**
 * Pure pieces of the hosted-box edge: the Caddyfile that proxies the webhook
 * and (optionally) the voice UI to the app, hostname checks around it.
 * scripts/hosted/enable-teams.ts does the apt/ufw/systemctl work.
 */
import { HANDOFF_PATH } from '../connect/relay.js'

export const TEAMS_WEBHOOK_PREFIX = '/api/teams/*'

/**
 * Make sure a .env has a non-empty HTTP_BEARER_TOKEN before its box gets a
 * public edge. Returns the content unchanged when one is already set (a token
 * is never rotated behind the operator's back), otherwise appends a fresh one.
 * Pure: the caller supplies the generator and writes the file, and the value is
 * never meant to be printed.
 */
export function ensureBearerToken(envContent: string, generate: () => string): { content: string; generated: boolean } {
  const existing = envContent.match(/^HTTP_BEARER_TOKEN=(.*)$/m)
  const value = existing?.[1]?.trim().replace(/^["']|["']$/g, '') ?? ''
  if (value) return { content: envContent, generated: false }
  const line = `HTTP_BEARER_TOKEN=${generate()}`
  const content = existing
    ? envContent.replace(/^HTTP_BEARER_TOKEN=.*$/m, line)
    : envContent.replace(/\n*$/, `\n# Box credential for the HTTP API. Required once the edge is public.\n${line}\n`)
  return { content, generated: true }
}

/**
 * The one `KEY=value` line that gives a box its API token, or null when the
 * env already has one. For the locked layout (card #308), where root sets it
 * through the root tool's env-set instead of rewriting the file.
 */
export function newBearerTokenLine(envContent: string, generate: () => string): string | null {
  const { content, generated } = ensureBearerToken(envContent, generate)
  if (!generated) return null
  return content.match(/^HTTP_BEARER_TOKEN=.*$/m)?.[0] ?? null
}
export const APP_UPSTREAM = '127.0.0.1:3030'
export const ACCESS_LOG_PATH = '/var/log/caddy/access.log'

const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/

export function isValidHostname(hostname: string): boolean {
  return HOSTNAME.test(hostname)
}

/** 5.161.197.79 -> 5-161-197-79.sslip.io (sslip.io resolves that to the IP; no DNS to manage). */
export function sslipHostname(ip: string): string {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error(`Not an IPv4 address: ${ip}`)
  return `${ip.replace(/\./g, '-')}.sslip.io`
}

export interface CaddyfileOptions {
  /** Enable /api/teams/* webhook proxy (default: true) */
  teams?: boolean
  /**
   * Expose the voice UI. The edge does not hold the credential: it proxies
   * /voice and the app validates the per-chat link token (src/voice-links.ts).
   * Embedding a token here made every Caddyfile a copy of the box-wide secret
   * and meant rotating it required a redeploy.
   */
  voice?: boolean
  /**
   * Expose /api/shortcut for Apple Shortcuts (default: true). The route
   * carries its own per-chat key (src/shortcut-tokens.ts), so like the voice
   * routes nothing secret lives here, and a box nobody has run /shortcut on
   * answers every request with 401.
   */
  shortcuts?: boolean
  /**
   * The `caddy version` string of the box this config is for, e.g. "v2.6.2".
   * It decides how request-body buffering is spelled, which is not cosmetic:
   * without buffering the retry below holds the request and then fails it.
   * Unknown or missing means "assume modern".
   */
  caddyVersion?: string
  /**
   * Expose the web setup page (default: false). Only the holder of the
   * one-time link gets past it (src/setup/web/link.ts), and once setup is done
   * the assistant owns the port and has no /setup, so it is a 404 either way.
   */
  setup?: boolean
  /**
   * Expose the web app (default: false). Like the voice routes, nothing secret
   * lives here: /app is static and every /api/web/* route needs the session
   * cookie the app issues from a one-time link (src/web/sessions.ts).
   */
  web?: boolean
  /**
   * Pass the sign-in relay's hand-off to the app (default: true). The app
   * refuses anything not signed with this box's hand-off key, and answers 404
   * on a box without /connect configured (src/connect/wiring.ts).
   */
  connect?: boolean
}

/**
 * Where request-body buffering is configured, which moved in Caddy 2.7.
 *
 * Retrying a POST means sending its body a second time, and Caddy can only do
 * that if it kept a copy. Without buffering the retry loop still waits out the
 * restart and then fails at the end, which is worse than failing fast: the
 * caller has been kept waiting for nothing. Measured on havn-test, a webhook
 * sent while the app was down came back 502 after 5.5s without buffering and
 * 401 (the app answering) after 5.7s with it.
 */
export type BufferStyle = 'directive' | 'global'

export function bufferStyleFor(caddyVersion?: string): BufferStyle {
  const m = /(\d+)\.(\d+)/.exec(caddyVersion ?? '')
  if (!m) return 'global'
  const major = Number(m[1])
  const minor = Number(m[2])
  // 2.6 and earlier: `buffer_requests` inside reverse_proxy.
  // 2.7 and later: the global `servers { request_buffers <size> }` block.
  if (major < 2 || (major === 2 && minor <= 6)) return 'directive'
  return 'global'
}

export function buildCaddyfile(hostname: string, options?: CaddyfileOptions): string {
  if (!isValidHostname(hostname)) throw new Error(`Not a valid hostname: ${hostname}`)

  const teams = options?.teams !== false
  const voice = options?.voice === true
  const shortcuts = options?.shortcuts !== false
  const setup = options?.setup === true
  const web = options?.web === true
  const connect = options?.connect !== false
  const bufferStyle = bufferStyleFor(options?.caddyVersion)

  const lines: string[] = [
    `# Havn edge config. Written by scripts/hosted/enable-teams.ts or enable-setup.ts.`,
    // Global options must come first, and only exist here to let a retried
    // webhook be re-sent with its body (see BufferStyle).
    ...((teams || shortcuts || connect) && bufferStyle === 'global'
      ? ['{', '\tservers {', '\t\trequest_buffers 1MB', '\t}', '}', '']
      : []),
    `${hostname} {`,
    '',
    // Two redactions are load-bearing, not hygiene. A voice link carries its
    // credential in the query string, and the page sends the same value as a
    // bearer header on every API call, so an unfiltered access log would write
    // working credentials to disk in two places at once. Client addresses are
    // masked to the network: enough to tell a datacentre crawler from a person,
    // not enough to track one.
    '\tlog {',
    `\t\toutput file ${ACCESS_LOG_PATH} {`,
    '\t\t\troll_size 10MiB',
    '\t\t\troll_keep 5',
    '\t\t\troll_keep_for 720h',
    '\t\t}',
    '\t\tformat filter {',
    '\t\t\twrap json',
    '\t\t\tfields {',
    '\t\t\t\trequest>uri query {',
    '\t\t\t\t\treplace token REDACTED',
    '\t\t\t\t}',
    '\t\t\t\trequest>remote_ip ip_mask {',
    '\t\t\t\t\tipv4 24',
    '\t\t\t\t\tipv6 48',
    '\t\t\t\t}',
    '\t\t\t\trequest>headers>Authorization delete',
    '\t\t\t\trequest>headers>Cookie delete',
    '\t\t\t}',
    '\t\t}',
    '\t}',
  ]

  // Teams webhook: no auth (adapter handles its own verification)
  if (teams) {
    lines.push(
      '',
      `\t# Teams webhook (adapter handles verification)`,
      `\thandle ${TEAMS_WEBHOOK_PREFIX} {`,
      `\t\treverse_proxy ${APP_UPSTREAM} {`,
      // Caddy 2.6 spelling. On 2.7+ the equivalent is the global block above.
      ...(bufferStyle === 'directive'
        ? [
            '\t\t\t# Keep the body so a retried webhook can be sent again.',
            '\t\t\tbuffer_requests',
          ]
        : []),
      '\t\t\t# Hold the request while the app restarts rather than 502ing it.',
      '\t\t\t# Teams pushes each message exactly once: a 502 is not a retry',
      '\t\t\t# later, it is that message gone. Telegram is forgiving here',
      '\t\t\t# because it polls and holds anything sent while the bot is away.',
      '\t\t\t# 15s because the Bot Framework stops waiting around there, so a',
      '\t\t\t# longer hold would just fail more slowly.',
      '\t\t\tlb_try_duration 15s',
      '\t\t\tlb_try_interval 500ms',
      '\t\t}',
      '\t}',
    )
  }

  // Voice UI. The app checks the link token on /voice and the bearer on the
  // API routes, so nothing secret lives in this file.
  if (voice) {
    lines.push(
      '',
      '\t# Voice UI pages (classic and live). The app validates ?token= or the session cookie and 403s otherwise.',
      '\t@voice_page {',
      '\t\tpath /voice /voice/ /voice/live /voice/live/',
      '\t}',
      '\thandle @voice_page {',
      `\t\treverse_proxy ${APP_UPSTREAM}`,
      '\t}',
      '',
      '\t# Static assets for voice UI (JS libs, worklet)',
      '\t@static_assets {',
      '\t\tpath /*.js /*.css /*.svg',
      '\t}',
      '\thandle @static_assets {',
      `\t\treverse_proxy ${APP_UPSTREAM}`,
      '\t}',
      '',
      '\t# API endpoints (chat completions, transcribe, speak, voice picker, sign-in, live voice)',
      '\t@api {',
      // Exact-match paths, so /api/voice-session has to be listed even though
      // /api/voice is here: a box that 404s the exchange serves a voice page
      // that can never sign in, and it works perfectly on localhost.
      '\t\tpath /v1/* /chat/* /api/transcribe /api/speak /api/voices /api/voice /api/voice-session /api/live/session /api/live/status /api/live/end /api/live/calls /api/live/calls/*',
      '\t}',
      '\thandle @api {',
      `\t\treverse_proxy ${APP_UPSTREAM}`,
      '\t}',
    )
  }

  // Apple Shortcuts. Held across a restart like the webhook: a question
  // asked from Siri that 502s is just gone, while one held for a few seconds
  // gets answered. Buffered for the same reason the webhook is (BufferStyle):
  // a held POST can only be re-sent if Caddy kept its body.
  if (shortcuts) {
    lines.push(
      '',
      '\t# Apple Shortcuts (the app checks the per-chat key)',
      '\thandle /api/shortcut {',
      `\t\treverse_proxy ${APP_UPSTREAM} {`,
      ...(bufferStyle === 'directive' ? ['\t\t\tbuffer_requests'] : []),
      '\t\t\tlb_try_duration 10s',
      '\t\t\tlb_try_interval 500ms',
      '\t\t}',
      '\t}',
    )
  }

  // Sign-in relay hand-off (/connect). Held across a restart for the same
  // reason as Shortcuts: the relay posts once, and a 502 loses the sign-in.
  if (connect) {
    lines.push(
      '',
      '\t# Sign-in relay hand-off (the app checks the relay signature)',
      `\thandle ${HANDOFF_PATH} {`,
      `\t\treverse_proxy ${APP_UPSTREAM} {`,
      ...(bufferStyle === 'directive' ? ['\t\t\tbuffer_requests'] : []),
      '\t\t\tlb_try_duration 10s',
      '\t\t\tlb_try_interval 500ms',
      '\t\t}',
      '\t}',
    )
  }

  if (web) {
    lines.push(
      '',
      '\t# Web app (static pages; the API checks the per-chat session cookie)',
      '\t@web {',
      '\t\tpath /app /app/ /app/* /api/web/*',
      '\t}',
      '\thandle @web {',
      `\t\treverse_proxy ${APP_UPSTREAM}`,
      '\t}',
    )
  }

  if (setup) {
    lines.push(
      '',
      '\t# Web setup (one-time link; the setup server checks ?token= and the bearer)',
      '\t@setup {',
      '\t\tpath /setup /setup/ /setup/api/*',
      '\t}',
      '\thandle @setup {',
      `\t\treverse_proxy ${APP_UPSTREAM}`,
      '\t}',
    )
  }

  // Catch-all
  lines.push(
    '',
    '\t# Everything else: 404',
    '\thandle {',
    '\t\trespond 404',
    '\t}',
    '}',
    '',
  )

  return lines.join('\n')
}
