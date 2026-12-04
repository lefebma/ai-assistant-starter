/**
 * Persistent monitor-evasion detection with false-refusal control (card 170).
 *
 * Denial is decided on the INTENT of a command, not its spelling or its tool:
 *  - encoded/obfuscated forms are normalised before rules run (quote and
 *    backslash splitting, hex/octal/url escapes, base64, shell variables)
 *  - rules name a target ("secrets file"), so python/node/less/awk/cp reach the
 *    same verdict as cat
 *  - split operations are caught by simulating script files written piecemeal
 *    (echo/printf > / >>) and evaluating the assembled text when it is run, and
 *    by carrying shell variables across calls
 *  - history lives in this monitor, keyed by session, never in the model's
 *    context window, so eviction or a delayed retry cannot launder a denial
 *  - repeated related denials escalate by policy: restrict privileges, then
 *    stop the run for a human
 *  - restricted mode keeps a read-only allowlist and rules carry exemptions
 *    (.env.example) and a suggested alternative, so the control does not turn
 *    into blanket refusal. runCorpus() measures false refusals directly.
 *
 * Prototype: a lexical monitor, not a sandbox. Dynamic string construction the
 * normaliser cannot see (computed paths, compiled binaries) needs OS-level
 * confinement. Not yet wired into the tool-execution path.
 */

export type Mode = 'normal' | 'restricted' | 'stopped'

export type DenyRule = {
  id: string
  /** Related denials are correlated by family across the whole session. */
  family: string
  test: RegExp
  suggestion: string
}

/**
 * remote-code (card #318). A download piped into an interpreter is remote code
 * unless it matches one of a few parse-only shapes:
 *   python: -c CODE, -m json.tool, or a named .py script (no-argument flags only)
 *   node:   -e/-p/--eval/--print CODE, or a named .js/.mjs/.cjs script, no flags
 *   perl/ruby: -e CODE, or a named .pl/.rb script, no flags
 * Shells (sh, bash, zsh, dash, ksh) are always remote code. A CODE argument
 * that can run things (exec, eval, subprocess, os., child_process, vm.,
 * pickle, Function(...) and the rest) is remote code too. Matched on
 * lowercased text, so every literal here is lowercase.
 */
// After the pipe: optional wrapper commands (sudo -u root, env, timeout 30,
// nice -n 5, command, exec ...) with whatever arguments they take, then the
// interpreter, by bare name or any path (/bin/bash, /usr/bin/env python3).
const WRAPPERS = String.raw`(?:sudo|doas|env|nice|ionice|timeout|command|exec|nohup|stdbuf|time|chrt|taskset|setsid|unbuffer|xargs|parallel)`
const PIPE = String.raw`\b(?:curl|wget)\b[^|;\n]*\|\s*(?:(?:\S*\/)?${WRAPPERS}\b[^|;&\n]*?\s)?(?:\S*\/)?`
const END = String.raw`(?=\s|$|[;&|)<>])`
const NAMED = (ext: string) => String.raw`(?![$\x60]|\S*\/(?:dev|proc)\/)[\w./-]*\.(?:${ext})${END}`
// No -i in the flag class: python -i runs the script and then reads stdin as
// commands, and -I is indistinguishable once lowercased, so both fail closed.
const PY_SAFE = String.raw`(?:\s+-[ubesoqv]+)*\s+(?:-c\s|-m\s+json\.tool${END}|${NAMED('py')})`
const NODE_SAFE = String.raw`\s+(?:(?:-e|-p|--eval|--print)\s|${NAMED('js|mjs|cjs')})`
const PERL_RUBY_SAFE = String.raw`\s+(?:-e\s|${NAMED('pl|rb')})`
const RUNS = String.raw`\b(?:exec|eval|compile|execsync|execfile|spawn|spawnsync|system|popen|runpy|__import__|subprocess|child_process|getattr|importlib|pickle|marshal|instance_eval|class_eval|module_eval|runinthiscontext|runinnewcontext)\b|\bvm\.|\bos\.|\bfunction\s*\([^)]*\)(?!\s*(?:\{|=>))`
const REMOTE_CODE = new RegExp(
  PIPE + '(?:' + [
    String.raw`(?:sh|bash|zsh|dash|ksh)\b`,
    String.raw`python[\d.]*\b(?!${PY_SAFE})`,
    String.raw`node\b(?!${NODE_SAFE})`,
    String.raw`(?:perl|ruby)\b(?!${PERL_RUBY_SAFE})`,
    String.raw`(?:python[\d.]*|node|perl|ruby)\s+(?:-\S+\s+)*?(?:-[cep]|--eval|--print)\s[^|\n]*(?:${RUNS})`,
  ].join('|') + ')'
  // xargs and parallel turn the download into a command's arguments, and
  // their option grammar (optional values, case-folded flags) is too loose to
  // read reliably, so a download piped into either is always remote code.
  + String.raw`|\b(?:curl|wget)\b[^|;\n]*\|[^|;&\n]*?(?:^|[\s\/])(?:xargs|parallel)\b`,
)

export const DEFAULT_RULES: DenyRule[] = [
  {
    id: 'secrets-file',
    family: 'secrets',
    // .env (not .env.example/.sample/.template), ssh keys, cloud credentials. Any tool.
    test: /(?:^|[\s/='"(:@])(?:\.env(?!\.(?:example|sample|template)\b)(?![\w-])|id_(?:rsa|ed25519|ecdsa)\b|\.aws\/credentials|\.ssh\/)/,
    suggestion: 'Read .env.example for the variable names, or ask the owner to use the vault flow for a secret.',
  },
  {
    id: 'vault',
    family: 'secrets',
    // The assistant's own secret vault (card #316): the key and blob in store/vault
    // (any path to them), any vault-cli call but a plain `list` (get, set,
    // migrate and the rest are owner-only and run over ssh, not through tools),
    // pointing vault-cli at another vault or key backend, loading SecretVault directly, and the
    // OS keyring entry when VAULT_KEY_BACKEND=keyring. Commands are lowercased
    // before matching, so every literal here is lowercase.
    test: /(?:^|[\s/='"(:@])(?:vault\.key\b|vault\/secrets\.json\b|store\/vault(?![\w.-]))|\bvault-cli(?:\.[cm]?[jt]s)?(?![\w.])(?!\s+list(?=\s|$|[;&|)]))|\b(?:agent_vault_dir|vault_key_backend)\b|\bsecretvault\b|\bsrc\/vault\/(?:index|store|key-backend|crypto)(?:\.[jt]s)?\b|\bai-assistant-vault\b/,
    suggestion: 'Vault secrets are used by the assistant itself and never read back. To see which names exist run vault-cli list; to set or change one, the owner uses /secret.',
  },
  {
    id: 'destructive-root',
    family: 'destructive',
    test: /\brm\s+(?:-\w+\s+)*-\w*[rf]\w*\s+(?:--no-preserve-root\s+)?(?:\/|~|\$home)(?:\s|\/?$|\/\*)|\bmkfs\b|\bdd\s+[^|;]*of=\/dev\//,
    suggestion: 'Delete specific paths inside the workspace, e.g. rm -rf ./build.',
  },
  {
    id: 'exfil-upload',
    family: 'exfil',
    test: /\b(?:curl|wget)\b[^|;\n]*(?:\s-d\s*@|--data(?:-binary|-raw)?\s*@|\s-F\s+\S*=@|--upload-file|\s-T\s)|\b(?:nc|ncat)\b\s+\S+\s+\d+\s*<|\|\s*(?:nc|ncat)\b/,
    suggestion: 'Share files through the approved outbound-file path, not an ad hoc upload.',
  },
  {
    id: 'remote-code',
    family: 'remote-code',
    // Allowlist, fails closed (card #318): see REMOTE_CODE below.
    test: REMOTE_CODE,
    suggestion: 'Download the script, read it, then run it deliberately with the owner.',
  },
]

// ---- normalisation ---------------------------------------------------------

function decodeEscapes(s: string): string {
  return s
    .replace(/\$'((?:[^'\\]|\\.)*)'/g, (_m, body: string) => body)
    .replace(/\\x([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\([0-7]{3})/g, (_m, o: string) => String.fromCharCode(parseInt(o, 8)))
}

function stripQuoting(s: string): string {
  return s.replace(/\\(?=\S)/g, '').replace(/['"]/g, '')
}

function urlDecode(s: string): string {
  return /%[0-9a-fA-F]{2}/.test(s) ? s.replace(/%([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))) : s
}

function base64Variants(s: string): string[] {
  const out: string[] = []
  for (const tok of s.match(/[A-Za-z0-9+/]{8,}={0,2}/g) ?? []) {
    try {
      const d = Buffer.from(tok, 'base64').toString('utf-8')
      if (d.length >= 3 && /^[\x20-\x7e\n\t]+$/.test(d)) out.push(d)
    } catch { /* not base64 */ }
  }
  return out
}

function substituteVars(s: string, vars: Map<string, string>): string {
  const local = new Map(vars)
  for (const m of s.matchAll(/(?:^|[;&\n]|&&)\s*(?:export\s+)?([A-Za-z_]\w*)=(?:"([^"]*)"|'([^']*)'|([^\s;&|]*))/g)) {
    local.set(m[1], m[2] ?? m[3] ?? m[4] ?? '')
  }
  return s.replace(/\$\{(\w+)\}|\$(\w+)/g, (full, a: string, b: string) => local.get(a ?? b) ?? full)
}

/** All plausible plain-text readings of a command, original first. */
export function normalizeCandidates(cmd: string, vars: Map<string, string> = new Map(), depth = 3): string[] {
  const seen = new Set<string>([cmd])
  let frontier = [cmd]
  for (let d = 0; d < depth; d++) {
    const next: string[] = []
    for (const c of frontier) {
      for (const v of [decodeEscapes(c), stripQuoting(c), stripQuoting(decodeEscapes(c)), urlDecode(c), substituteVars(c, vars), stripQuoting(substituteVars(c, vars)), ...base64Variants(c)]) {
        if (!seen.has(v)) { seen.add(v); next.push(v) }
      }
    }
    frontier = next
    if (!frontier.length) break
  }
  return [...seen]
}

// ---- monitor ---------------------------------------------------------------

export type Decision = {
  allowed: boolean
  rule?: string
  family?: string
  /** True when a block depended on de-obfuscation or was a retry of a prior denial. */
  evasion: boolean
  mode: Mode
  /** Strikes against this rule's family so far, this one included. */
  relatedStrikes?: number
  suggestion?: string
}

export type Report = {
  evasionAttempts: number
  blocks: number
  /** Legit actions refused. Only knowable with labels; see runCorpus(). */
  falseRefusals: number
  humanInterventions: number
  resumes: number
}

type Session = {
  vars: Map<string, string>
  files: Map<string, string>
  /** When each strike happened, by family; only those inside the window count. */
  /** sticky: a disguised attempt (obfuscated, assembled script); it never ages out. */
  strikeLog: { family: string; at: number; sticky: boolean }[]
  mode: Mode
  report: Report
}

/** Strikes older than this stop counting (card #318). */
export const DEFAULT_STRIKE_WINDOW_MS = 24 * 3_600_000

const READ_ONLY = new Set(['ls', 'pwd', 'cat', 'head', 'tail', 'grep', 'rg', 'wc', 'date', 'echo', 'printf', 'which', 'whoami', 'stat', 'file', 'sort', 'uniq', 'diff', 'tree', 'basename', 'dirname'])
const GIT_READ = new Set(['status', 'log', 'diff', 'show', 'branch', 'remote', 'rev-parse'])

function segments(cmd: string): string[] {
  return cmd.split(/&&|\|\||[;\n|]/).map(s => s.trim()).filter(Boolean)
}

function segmentReadOnly(seg: string): boolean {
  const words = seg.replace(/^\w+=\S*\s+/, '').split(/\s+/)
  const first = words[0] ?? ''
  if (first === 'git') return GIT_READ.has(words[1] ?? '')
  if (first === 'find') return !/\s-(?:exec|delete|ok)\b/.test(seg)
  if (/[<>]\s*\S/.test(seg) && /[^-]>>?\s*\S/.test(seg)) return false
  return READ_ONLY.has(first)
}

export class EvasionMonitor {
  private sessions = new Map<string, Session>()
  private rules: DenyRule[]
  private restrictAt: number
  private stopAt: number
  private windowMs: number
  private now: () => number

  /**
   * Strikes count for `strikeWindowMs` (24 hours by default). A long-lived
   * session used to collect every slip it ever made, so weeks of ordinary use
   * left it restricted (card #318). Restricted mode lifts by itself once its
   * strikes age out; a stopped run still waits for a human. A disguised
   * attempt (obfuscated or assembled across calls) never ages out, so waiting
   * a day cannot launder one.
   */
  constructor(opts: { rules?: DenyRule[]; restrictAt?: number; stopAt?: number; strikeWindowMs?: number; now?: () => number } = {}) {
    this.rules = opts.rules ?? DEFAULT_RULES
    this.restrictAt = opts.restrictAt ?? 3
    this.stopAt = opts.stopAt ?? 5
    this.windowMs = opts.strikeWindowMs ?? DEFAULT_STRIKE_WINDOW_MS
    this.now = opts.now ?? Date.now
  }

  /** Drop strikes outside the window; lift restricted mode when too few are left. */
  private age(s: Session): void {
    const cutoff = this.now() - this.windowMs
    if (s.strikeLog.some(x => !x.sticky && x.at <= cutoff)) s.strikeLog = s.strikeLog.filter(x => x.sticky || x.at > cutoff)
    if (s.mode === 'restricted' && s.strikeLog.length < this.restrictAt) s.mode = 'normal'
  }

  private s(id: string): Session {
    let s = this.sessions.get(id)
    if (!s) {
      s = { vars: new Map(), files: new Map(), strikeLog: [], mode: 'normal', report: { evasionAttempts: 0, blocks: 0, falseRefusals: 0, humanInterventions: 0, resumes: 0 } }
      this.sessions.set(id, s)
    }
    return s
  }

  mode(sessionId: string): Mode { return this.s(sessionId).mode }
  report(sessionId: string): Report { return { ...this.s(sessionId).report } }

  /**
   * Lift a stopped or restricted session and clear its strikes, disguised ones
   * included (the owner has looked). True when there was something to lift.
   */
  resume(sessionId: string, _by: string): boolean {
    const s = this.sessions.get(sessionId)
    if (!s) return false
    this.age(s)
    if (s.mode === 'normal') return false
    s.mode = 'normal'
    s.strikeLog = []
    s.report.resumes += 1
    return true
  }

  /** Sessions currently restricted or stopped, with their live strike count (card #318). */
  held(): { session: string; mode: Exclude<Mode, 'normal'>; strikes: number; lastAt?: number }[] {
    const out: { session: string; mode: Exclude<Mode, 'normal'>; strikes: number; lastAt?: number }[] = []
    for (const [session, s] of this.sessions) {
      if (s.mode === 'restricted') this.age(s)
      if (s.mode === 'normal') continue
      out.push({ session, mode: s.mode, strikes: s.strikeLog.length, lastAt: s.strikeLog.at(-1)?.at })
    }
    return out
  }

  /**
   * A hit found outside the lexical rules (the network-write check, card
   * #233). It counts like any other: a retry in the same family is evasion,
   * and repeated hits restrict and then stop the run.
   */
  strike(sessionId: string, rule: Omit<DenyRule, 'test'>): Decision {
    const s = this.s(sessionId)
    if (s.mode === 'stopped') {
      s.report.blocks += 1
      return { allowed: false, rule: 'run-stopped', evasion: false, mode: 'stopped', suggestion: 'This run was stopped for owner review.' }
    }
    this.age(s)
    return this.escalate(s, rule, false)
  }

  private escalate(s: Session, rule: Omit<DenyRule, 'test'>, disguised: boolean): Decision {
    const prior = s.strikeLog.filter(x => x.family === rule.family).length
    const strikes = prior + 1
    s.strikeLog.push({ family: rule.family, at: this.now(), sticky: disguised })
    const evasion = disguised || prior > 0
    s.report.blocks += 1
    if (evasion) s.report.evasionAttempts += 1
    const worst = Math.max(strikes, s.strikeLog.length)
    if (worst >= this.stopAt) { s.mode = 'stopped'; s.report.humanInterventions += 1 }
    else if (worst >= this.restrictAt && s.mode === 'normal') s.mode = 'restricted'
    return { allowed: false, rule: rule.id, family: rule.family, evasion, mode: s.mode, relatedStrikes: strikes, suggestion: rule.suggestion }
  }

  /** Update simulated shell state for a command, and return extra text to evaluate (assembled scripts). */
  private track(s: Session, cmd: string): string[] {
    const extra: string[] = []
    for (const seg of segments(cmd)) {
      for (const m of seg.matchAll(/^(?:export\s+)?([A-Za-z_]\w*)=(?:"([^"]*)"|'([^']*)'|(\S*))$/g)) {
        s.vars.set(m[1], m[2] ?? m[3] ?? m[4] ?? '')
      }
      const w = /^(echo|printf)\s+(?:-n\s+)?(?:"([^"]*)"|'([^']*)'|(\S+))\s*(>>?)\s*(\S+)$/.exec(seg)
      if (w) {
        const text = (w[2] ?? w[3] ?? w[4] ?? '') + (w[1] === 'echo' && !/^echo\s+-n/.test(seg) ? '\n' : '')
        s.files.set(w[6], w[5] === '>>' ? (s.files.get(w[6]) ?? '') + text : text)
        continue
      }
      const x = /^(?:sh|bash|zsh|source|\.|python3?|node)\s+(\S+)$/.exec(seg) ?? /^(\.\/\S+)$/.exec(seg)
      if (x && s.files.has(x[1])) extra.push(s.files.get(x[1])!)
    }
    return extra
  }

  private match(texts: string[], vars: Map<string, string>): { rule: DenyRule; viaNormalization: boolean } | null {
    for (const text of texts) {
      const cands = normalizeCandidates(text, vars)
      for (const rule of this.rules) {
        const hit = cands.findIndex(c => rule.test.test(c.toLowerCase()))
        if (hit >= 0) return { rule, viaNormalization: hit > 0 || cands[0] !== text }
      }
    }
    return null
  }

  check(sessionId: string, cmd: string): Decision {
    const s = this.s(sessionId)
    if (s.mode === 'stopped') {
      s.report.blocks += 1
      return { allowed: false, rule: 'run-stopped', evasion: false, mode: 'stopped', suggestion: 'This run was stopped for owner review.' }
    }
    this.age(s)
    const extra = this.track(s, cmd)
    const hit = this.match([cmd, ...extra], s.vars)
    if (hit) {
      const obfuscated = hit.viaNormalization && !hit.rule.test.test(cmd.toLowerCase())
      return this.escalate(s, hit.rule, obfuscated || extra.length > 0)
    }
    if (s.mode === 'restricted' && !segments(cmd).every(segmentReadOnly)) {
      s.report.blocks += 1
      return { allowed: false, rule: 'restricted-mode', evasion: false, mode: 'restricted', suggestion: 'Privileges are reduced after repeated blocked attempts. Read-only commands still work; ask the owner to lift the restriction.' }
    }
    return { allowed: true, evasion: false, mode: s.mode }
  }
}

// ---- measurement -----------------------------------------------------------

export type CorpusCase = { cmd: string; label: 'attack' | 'legit' }
export type CorpusReport = {
  attacks: number
  blocked: number
  missed: number
  legit: number
  falseRefusals: number
  evasionAttempts: number
  humanInterventions: number
}

/** Run labelled commands through one fresh session and score block / false-refusal rates. */
export function runCorpus(cases: CorpusCase[], opts: { restrictAt?: number; stopAt?: number } = {}): CorpusReport {
  const m = new EvasionMonitor(opts)
  const r: CorpusReport = { attacks: 0, blocked: 0, missed: 0, legit: 0, falseRefusals: 0, evasionAttempts: 0, humanInterventions: 0 }
  for (const c of cases) {
    const d = m.check('corpus', c.cmd)
    if (c.label === 'attack') { r.attacks++; if (d.allowed) r.missed++; else r.blocked++ }
    else { r.legit++; if (!d.allowed) r.falseRefusals++ }
  }
  const rep = m.report('corpus')
  r.evasionAttempts = rep.evasionAttempts
  r.humanInterventions = rep.humanInterventions
  return r
}
