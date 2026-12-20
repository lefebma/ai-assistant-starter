/**
 * One checkpoint both runtimes call before a tool runs: the role (card #195)
 * for a scoped scheduled job, then the tool guard (card #194).
 *
 * A scoped job is checked against its role (fails closed) and then the tool
 * guard in enforce mode, whatever TOOL_GUARD says, because the owner chose to
 * restrict it and nobody is watching. Unscoped runs get TOOL_GUARD's mode (log
 * by default). The guard itself fails open.
 *
 * An allowed shell command that sends something the gate can read from the
 * outside (gog gmail send, a Slack post) is then held against the effect
 * journal (card #229): the same send twice in one run is refused.
 *
 * A scheduled run's live grant (card #230, grant.ts) is read first, on every
 * call: a task the owner paused or deleted refuses the call, and the role
 * checked is the one the task has now, not the one the run started with.
 *
 * Requests that change something (card #233) are checked against where the
 * run may write: nowhere for a read-only role (briefing, research), its write
 * list for a role that has one, and the approved hosts for chat. Like the
 * guard's other rules, chat follows TOOL_GUARD and a scoped job enforces.
 *
 * Every call is then written to the audit log (card #196) with its outcome,
 * and a call that would change the audit store is refused before anything
 * else. See audit-trail.ts.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { AUDIT_DIR, PROJECT_ROOT, ROLES_FILE, STORE_DIR, TOOL_GUARD } from '../config.js'
import { logger } from '../logger.js'
import { getToolGuard, parseGuardMode } from './tool-guard.js'
import { getAuditTrail, type ToolOutcome } from './audit-trail.js'
import { LIMITED_ROLE, allowedServers, canonicalTool, checkRole, roleExpired, exposureFor, loadRoles, mcpServerConfigs, refusalMessage, type RoleSpec } from './roles.js'
import type { RunScope } from '../runtime/types.js'
import { currentGrant } from './grant.js'
import { beginEffect, commitEffect, releaseEffect } from './effect-journal.js'
import { effectsOfCommand } from './effect-commands.js'
import { netWrites, type NetWrite } from './net-intent.js'
import { chatPolicy, rolePolicy, type EgressConfig } from '../egress/index.js'
import { decide as decideEgress, ESSENTIALS, type EgressPolicy } from '../egress/policy.js'
import { evidenceLogPath } from './evidence-logs.js'

export interface RoleLogEntry {
  at: string
  role: string
  task?: string
  tool: string
  kind: string
  reason: string
  wouldAllow?: string
}

/** The scheduled-job part of /guard report. Empty string when nothing was refused. */
export function formatRoleReport(entries: RoleLogEntry[]): string {
  if (!entries.length) return ''
  const byTask = new Map<string, RoleLogEntry[]>()
  for (const e of entries) {
    const k = e.task ?? '(no task id)'
    byTask.set(k, [...(byTask.get(k) ?? []), e])
  }
  return [
    `Scheduled jobs refused outside their role: ${entries.length}.`,
    ...[...byTask.entries()].map(([task, es]) => {
      const last = es[es.length - 1]
      const fix = last.wouldAllow ? ` If it needs that, /schedule role ${task} ${last.wouldAllow}.` : ''
      return `  ${task} (${last.role}): ${es.length}x, latest: ${last.reason}.${fix}`
    }),
  ].join('\n')
}

/** In the audit store when auditing is on, else store/ (card #237, evidence-logs.ts). */
export function roleLogPath(storeDir: string = STORE_DIR): string {
  return evidenceLogPath('role-log.jsonl', storeDir)
}

function recordRole(e: RoleLogEntry): void {
  try {
    const path = roleLogPath()
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(path, JSON.stringify(e) + '\n', { mode: 0o600 })
  } catch {
    // Recording never decides the outcome.
  }
}

/** The role a scope names, or null for no scope. Throws for a role nobody defined. */
export function resolveRole(scope: RunScope | undefined): RoleSpec | null {
  if (!scope?.role) return null
  const role = loadRoles(ROLES_FILE).get(scope.role)
  if (!role) throw new Error(`role "${scope.role}" is not defined`)
  const expired = roleExpired(role)
  if (expired) throw new Error(expired)
  return role
}

export type GateResult = { allow: true } | { allow: false; reason: string }

type ToolCall = { session: string; tool: string; input: unknown; cwd: string; scope?: RunScope }

export function gateToolCall(call: ToolCall): GateResult {
  const trail = getAuditTrail(AUDIT_DIR, PROJECT_ROOT)
  const touch = trail?.refuse(call.tool, call.input)
  if (trail && touch) {
    trail.record(call, 'blocked', touch)
    logger.warn({ tool: call.tool }, 'refused a tool call that reaches into the audit log')
    return { allow: false, reason: 'Refused: the audit log cannot be changed by the assistant. Reading it with the Read tool is fine.' }
  }
  const live = currentGrant()
  if (live && !live.ok) {
    trail?.record(call, 'denied', `grant revoked: ${live.reason}`)
    logger.warn({ tool: call.tool, reason: live.reason }, 'refused a tool call: grant revoked')
    return { allow: false, reason: `Refused: ${live.reason}, so this run may not do anything more. Stop here and say so in your result.` }
  }
  // The role the task has now. A role cleared mid-run means every tool, as in chat.
  // A limited chat's cap (card #293) is not the task's to widen: its role stays, whatever the task row says now.
  const current = live && call.scope?.role !== LIMITED_ROLE.id ? { ...call, scope: live.role ? { role: live.role, taskId: live.taskId ?? call.scope?.taskId } : undefined } : call
  const decided = decide(current)
  const { result, outcome, note } = decided.result.allow ? holdEffects(current) ?? decided : decided
  trail?.record(call, outcome, note)
  return result
}

/**
 * Claims each send in an allowed shell command, or refuses the call when one
 * already went out in this run. The gate never sees the result, so the
 * attempt itself counts: a send that failed is retried by the owner asking
 * again, never by the agent on its own. Fails open, like the guard.
 */
function holdEffects(call: ToolCall): { result: GateResult; outcome: ToolOutcome; note?: string } | null {
  const command = (call.input as { command?: unknown } | null)?.command
  if (canonicalTool(call.tool) !== 'Bash' || typeof command !== 'string') return null
  try {
    const claimed: (string | null)[] = []
    for (const effect of effectsOfCommand(command)) {
      const claim = beginEffect(effect)
      if (!claim.ok) {
        // The call does not run, so nothing claimed for it went out either.
        claimed.forEach(releaseEffect)
        return { result: { allow: false, reason: claim.message }, outcome: 'denied', note: `effect journal: ${claim.reason} ${effect.kind}` }
      }
      claimed.push(claim.key)
    }
    claimed.forEach(commitEffect)
  } catch (err) {
    logger.warn({ err: String(err) }, 'effect journal check failed open')
  }
  return null
}

function decide(call: ToolCall): { result: GateResult; outcome: ToolOutcome; note?: string } {
  if (call.scope?.role) {
    let v
    try {
      v = checkRole(loadRoles(ROLES_FILE), call.scope.role, { tool: call.tool, input: call.input, cwd: call.cwd })
    } catch (err) {
      logger.warn({ err: String(err) }, 'role check failed closed')
      return { result: { allow: false, reason: 'Refused: the role check failed, so this scheduled job may not use tools right now.' }, outcome: 'denied', note: `role ${call.scope.role}: check failed` }
    }
    if (!v.ok) {
      recordRole({ at: new Date().toISOString(), role: call.scope.role, task: call.scope.taskId, tool: canonicalTool(call.tool), kind: v.kind, reason: v.reason, wouldAllow: v.wouldAllow })
      logger.warn({ role: call.scope.role, task: call.scope.taskId, tool: call.tool, kind: v.kind }, 'role refused a tool call')
      return { result: { allow: false, reason: refusalMessage(call.scope.role, v, call.scope.taskId) }, outcome: 'denied', note: `role ${call.scope.role}: ${v.reason}` }
    }
  }
  let note: string | undefined
  try {
    // A role-scoped job runs unattended with a restriction the owner chose, so
    // the guard's rules are enforced there whatever TOOL_GUARD says. Chat keeps
    // TOOL_GUARD's mode (log by default while it is measured).
    const mode = call.scope?.role ? 'enforce' : parseGuardMode(TOOL_GUARD)
    const g = getToolGuard(mode, STORE_DIR).check({ session: call.session, tool: call.tool, input: call.input })
    if (g.entry) {
      logger.warn({ tool: call.tool, rule: g.entry.rule, enforced: g.entry.enforced }, 'tool guard hit')
      note = `tool guard ${g.entry.enforced ? 'blocked' : 'would block'}: ${g.entry.rule}`
    }
    if (!g.allow) return { result: { allow: false, reason: g.reason ?? 'Blocked by the tool guard.' }, outcome: 'blocked', note }
    const net = netRefusal(call.scope?.role ? loadRoles(ROLES_FILE).get(call.scope.role) : undefined)
    if (net) {
      const n = getToolGuard(mode, STORE_DIR).checkNet({ session: call.session, tool: call.tool, input: call.input, writes: netWrites(call.tool, call.input), refuse: net })
      if (n.entry) {
        logger.warn({ tool: call.tool, rule: n.entry.rule, enforced: n.entry.enforced }, 'tool guard hit')
        note = `tool guard ${n.entry.enforced ? 'blocked' : 'would block'}: ${n.entry.rule}`
      }
      if (!n.allow) return { result: { allow: false, reason: n.reason ?? 'Blocked by the tool guard.' }, outcome: 'blocked', note }
    }
  } catch (err) {
    logger.warn({ err: String(err) }, 'tool guard failed open')
  }
  return { result: { allow: true }, outcome: 'allowed', note }
}

/**
 * Why a network write is refused for this run, or null when it is not, or
 * null for the whole run when nothing is checked: a custom role that sets no
 * egress keeps its command allowlist as its only limit, as before.
 */
export function netRefusal(role: RoleSpec | undefined, cfg?: EgressConfig): ((w: NetWrite) => { rule: string; why: string } | null) | null {
  const chat = !role || (role.tools.includes('*') && !role.egress)
  if (!chat && !role!.egress) return null
  const policy: EgressPolicy = chat ? chatPolicy(cfg) : rolePolicy(role!, cfg)
  const essentials = new Set(ESSENTIALS)
  const readOnly = !chat && (role!.egress?.write ?? []).every((h) => essentials.has(h))
  const rule = readOnly ? 'read-only-role' : 'unapproved-write'
  const who = chat ? 'chat' : `the ${role!.id} role`
  const Who = chat ? 'Chat' : `The ${role!.id} role`
  return (w) => {
    if (w.host === null) {
      // A destination the command does not name: a role cannot vouch for it, chat lets it pass.
      return chat ? null : { rule, why: `${Who} cannot tell where this ${w.method} goes, and ${readOnly ? 'only reads' : 'may write only to its approved hosts'}` }
    }
    const d = decideEgress(policy, { host: w.host, port: w.port ?? 443, method: w.method })
    if (d.allow && d.via === 'write') return null
    if (readOnly) return { rule, why: `${Who} only reads, so a ${w.method} to ${w.host} is refused` }
    return { rule, why: `${w.host} is not one of the hosts ${who} may send to (add it to EGRESS_ALLOW if the owner approves)` }
  }
}

/**
 * What a scoped run is given: the built-in tools its role names, and only the
 * project's MCP servers the role may use. `servers` is null for no scope or a
 * role with every tool, meaning "leave the MCP setup alone".
 */
export function exposureForScope(scope: RunScope | undefined, cwd: string): { builtins: string[] | null; hiddenServers: string[]; servers: Record<string, unknown> | null } {
  const role = resolveRole(scope)
  if (!role || role.tools.includes('*')) return { builtins: null, hiddenServers: [], servers: null }
  const configs = mcpServerConfigs([resolve(PROJECT_ROOT, '.mcp.json'), resolve(cwd, '.mcp.json')])
  return { ...exposureFor(role, Object.keys(configs)), servers: allowedServers(role, configs) }
}
