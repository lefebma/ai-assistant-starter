/**
 * Agent facade.
 *
 * Phase 1 of the LLM-agnostic roadmap: the Claude Agent SDK now lives
 * entirely behind the AgentRuntime interface (src/runtime/). This module keeps the historical positional runAgent()
 * signature and the per-chat lane tracking, so bot/scheduler/cockpit/
 * http-server callers are unchanged. Lane tracking stays here (not in the
 * runtime) because it is provider-neutral chat concurrency, not a property
 * of any one model harness.
 */
import { scopeForChatAccess } from './chat-access.js'
import { busyRuntimeIds, getAgentRuntime, resolveRuntimeId, resolveTurnRuntime, type RuntimeLane } from './runtime/index.js'
import { sessionRuntimeOf, stampSessionRuntime } from './runtime/session-runtime.js'
import { effortLevelsFor, fitEffort } from './models/effort.js'
import { logger } from './logger.js'
import type { AgentRunResult, RunScope } from './runtime/types.js'
import { withRunOrNew } from './assurance/effect-journal.js'
import { withEgress } from './egress/index.js'
import { withTurn } from './memory/turn-context.js'
import { privacyOnFor, withPrivacy } from './privacy/index.js'
import { clockLine } from './clock.js'

/**
 * Lane-based concurrency tracking (OpenClaw v2026.5.19 -- cron wake-lane isolation).
 * Each chat can have at most one active agent run. Cron tasks yield to chat tasks
 * so scheduled prompts never stall a live conversation.
 */
export type AgentLane = 'chat' | 'cron'
const activeLanes = new Map<string, AgentLane>()

/** Check if a chat (or any chat) has an active agent run */
export function isChatBusy(chatId?: string): boolean {
  if (chatId) return activeLanes.has(chatId)
  return activeLanes.size > 0
}

/** Check if a specific chat has an active chat-lane run (not cron) */
export function isChatLaneActive(chatId: string): boolean {
  return activeLanes.get(chatId) === 'chat'
}

export function markLane(chatId: string, lane: AgentLane): void {
  activeLanes.set(chatId, lane)
}

export function clearLane(chatId: string): void {
  activeLanes.delete(chatId)
}

/** Queue a message to inject as a follow-up after the current run completes. */
export function steerAgent(message: string, runtimeId?: string): void {
  // A chat on another provider's model runs on its own runtime (card #270).
  // Steer the runtime that has a turn running; with turns on both, the one
  // this chat's model runs on (the caller passes it).
  const busy = busyRuntimeIds()
  const target = busy.length === 1 ? busy[0] : runtimeId
  getAgentRuntime('chat', target).steer(message)
}

/**
 * Public agent entry point. Delegates one full turn (including retries) to
 * the configured AgentRuntime.
 */
export async function runAgent(
  message: string,
  sessionId?: string,
  onTyping?: () => void,
  onPartial?: (accumulated: string) => void,
  onToolProgress?: (toolName: string, status: string) => void,
  lane: RuntimeLane = 'chat',
  signal?: AbortSignal,
  scope?: RunScope,
  opts?: { model?: string; effort?: 'low' | 'medium' | 'high' | 'xhigh'; chatId?: string; /** The chat whose access level caps this turn, for callers that name no chat of their own (a voice link). */ accessChatId?: string; /** The project scope of this turn, for subagent briefs (card #281). */ scope?: string }
): Promise<AgentRunResult> {
  // One turn is one run for the effect journal (card #229), unless the caller
  // already named the run: a scheduled job or an approval card.
  // With EGRESS=enforce the turn's tools get their own egress proxy (card #231).
  // The chat's /model choice may name another provider's model, which runs on
  // the runtime that can reach it (card #270).
  const turn = resolveTurnRuntime(lane, opts?.model)
  // A chat the owner has not given full access runs under the limited role,
  // whatever surface the turn came from and whatever role a task asked for
  // (card #293). Enforced here so no caller can forget it.
  scope = scopeForChatAccess(opts?.accessChatId ?? opts?.chatId, scope)
  // A session written by the other runtime cannot be resumed here: start
  // fresh. An unstamped session predates the stamp and was written by the
  // lane's own runtime.
  let resumeId = sessionId
  if (sessionId) {
    const owner = sessionRuntimeOf(sessionId)
    const wroteIt = owner === null ? resolveRuntimeId(lane) : owner
    if (owner !== undefined && wroteIt !== turn.id) {
      logger.info({ from: wroteIt, to: turn.id }, 'Session was written by the other runtime; starting fresh')
      resumeId = undefined
    }
  }
  // The stored effort is matched to the model this turn runs on (card #272):
  // a model without an effort setting gets none, and a level it lacks runs
  // as the nearest one below.
  const effort = opts?.effort ? fitEffort(opts.effort, effortLevelsFor(lane, opts.model)) : undefined
  // The anonymizer (card #187): on for this chat, or for the whole box. A
  // run with no chat is private whenever any chat is.
  // The turn context notes what its tools read (memory provenance) and which
  // chat it is for (pinned decisions in subagent briefs), card #235.
  // Every run is told the weekday in the install's zone (see clock.ts).
  message = `${clockLine()}\n\n${message}`
  const { result, reads } = await withTurn(opts?.scope ?? opts?.chatId, () => withPrivacy(privacyOnFor(opts?.chatId), () => withRunOrNew('turn', () => withEgress({ roleId: scope?.role }, () => getAgentRuntime(lane, turn.id).run({
    message,
    sessionId: resumeId,
    onTyping,
    onPartial,
    onToolProgress,
    signal,
    scope,
    ...(turn.model ? { model: turn.model } : {}),
    ...(effort ? { effort } : {}),
  })))))
  if (result.newSessionId) stampSessionRuntime(result.newSessionId, turn.id)
  return reads.length ? { ...result, reads } : result
}
