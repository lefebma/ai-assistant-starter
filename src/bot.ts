/**
 * Bot core: platform-agnostic message handling.
 * Receives messages via PlatformAdapter, dispatches to the Claude agent,
 * handles commands, streaming, memory, and inline buttons.
 */

import { holidayCommand, type HolidayCtx } from './holiday/command.js'
import { join, resolve } from 'node:path'
import { writeFileSync, existsSync, readFileSync, copyFileSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { homedir, hostname } from 'node:os'

import { PRIMARY_CHAT_ID, TYPING_REFRESH_MS, OPENAI_API_KEY, SUPPORT_EMAIL, REQUEST_EMAIL, PUBLIC_HOSTNAME, HTTP_PORT, SHORTCUT_WAIT_SECONDS, STORE_DIR, TOOL_GUARD, ROLES_FILE, EGRESS, liveEgressSettings } from './config.js'
import { readGuardLog, formatGuardReport, guardLogPath, parseGuardMode, heldAcrossGuards, resumeAcrossGuards } from './assurance/tool-guard.js'
import { guardResumeCommand } from './assurance/guard-resume.js'
import { roleLogPath, formatRoleReport, type RoleLogEntry } from './assurance/scope-gate.js'
import { getSession, setSession, clearSession, getMemoriesForChat, getSessionMeta, bumpSessionMessageCount, findSessionOwner } from './db.js'
import { sessionToStore } from './runtime/missing-session.js'
import { createTask, getAllTasks, deleteTask, pauseTask, resumeTask, setTaskRole } from './db.js'
import { loadRoles } from './assurance/roles.js'
import { addAuthorizedChat, removeAuthorizedChat, getAuthorizedChats, isAuthorizedChat, setAuthorizedChatLevel, getAuthorizedChatLevel } from './db.js'
import { claimButtonClick } from './db.js'
import { getChatModel, setChatModel } from './models/chat-model.js'
import { modelMenu, switchModel, switchToRef, modelForClick, type ModelSwitch } from './models/command.js'
import { getChatEffort, setChatEffort } from './models/chat-effort.js'
import { effortMenu, effortForClick, parseEffort, setEffort, effortNoteAfterSwitch } from './models/effort-command.js'
import { privacyCommand } from './privacy/command.js'
import { privacyOnFor } from './privacy/index.js'
import { isEffort, type Effort } from './models/effort-levels.js'
import { decideAccess } from './access.js'
import { runAgent, steerAgent, isChatBusy, markLane, clearLane } from './agent.js'
import { resolveTurnRuntime, getAgentRuntime } from './runtime/index.js'
import { RequestFlow, REQUEST_BUTTONS, type RequestReply } from './request/flow.js'
import { tidyPrompt, type RequestDraft } from './request/draft.js'
import { withActor } from './assurance/audit-trail.js'
import { cardRunKey, withRun } from './assurance/effect-journal.js'
import { saveConversationTurn } from './memory.js'
import { REMEMBER_INSTRUCTION, extractReplyMarkers, hidePartialMarkers } from './memory/remember.js'
import { noteAsked, noteOwnerActive, noteOwnerMessage, resolveTipClick, tipsCommand, TIP_BUTTONS } from './tips/control.js'
import { noteForFinder } from './privacy/finder/service.js'
import { resolveSuggestionClick } from './privacy/finder/suggestions.js'
import { tipContext } from './tips/context.js'
import { collectRefusedSites } from './egress/index.js'
import { SITE_REFUSAL_INSTRUCTION, buttonsFor, egressCommand, markOffered, offerText, resolveSiteClick, sitesToOffer, type ApprovalDeps, type TurnText } from './egress/approvals.js'
import { DECISION_INSTRUCTION, PIN_BUTTONS, decisionCommand, ledgerBlock, outcomeText, proposalCard, proposalHint, proposeDecision, resolveProposal, setProposalCard } from './memory/decisions.js'
import { isManagedAi, ownerPauseReply, readAiLimit, repeatReply, VOICE_OFF_REPLY, writeAiLimit } from './ai-limit.js'
import { markUsageWarned, usageWarningDue } from './ai-usage.js'
import { createDefaultEngine } from './memory/engine.js'
import { activeProject, clearChatSessions, deleteProjectRows, getProject, projectBlock, scopeFor, scopeGone, setActiveProject, type Project } from './projects/store.js'
import { transcriptDirFor } from './voice-history.js'
import { projectCommand } from './projects/command.js'
import { synthesizeSpeech, transcribeAudio, voiceCapabilities } from './voice.js'
import { mintWebLink, revokeAllWebSessions, webAppUrl } from './web/sessions.js'
import { reviewBlocksCommand, REVIEW_REFUSAL } from './web/review-link.js'
import { mintVoiceLink, revokeVoiceLinks, voiceLinkMessage, voiceLinkUrl } from './voice-links.js'
import { revokeVoiceSessions } from './voice-sessions.js'
import { abortVoiceRuns, forgetVoiceConversations } from './voice-conversations.js'
import { cancelLiveForChat } from './voice-live.js'
import { buildPhotoMessage, buildDocumentMessage, buildVideoMessage, buildAttachmentMessage, UPLOADS_DIR } from './media.js'
import { applyReplyContext, type ReplyContext } from './prompt-safety.js'
import { extractFileMarkers } from './outbound-files.js'
import { deliverFiles, sendTextWithFiles } from './outbound-delivery.js'
import { isLimitedChat } from './chat-access.js'
import { mintShortcutToken, revokeShortcutToken, shortcutTokenInfo } from './shortcut-tokens.js'
import {
  SHORTCUT_TEMPLATE,
  assistantName,
  describeShortcutKey,
  shortcutFileName,
  shortcutSetupMessage,
  shortcutUrl,
  spokenShortcutName,
} from './shortcut-setup.js'
import { rotationConfig, needsRotation, rotateSession } from './session-rotation.js'
import { abortAllScheduledRuns, cancelScheduledForChat, cancelScheduledTask, computeNextRun } from './scheduler.js'
import { createTurnQueue, describeCancel, type CancelResult } from './turn-queue.js'
import { logger } from './logger.js'
import { removeProjectFiles } from './projects/files.js'
import { commandWord } from './infra/command-text.js'
import { CronExpressionParser } from 'cron-parser'
import { launchChrome, stopChrome, getBrowserStatus, isCdpAvailable } from './browser.js'
import { getSkills, setSkillEnabled, reloadSkills, buildSkillIndex } from './skills/index.js'
import { checkForUpdate, applyUpdate, getCurrentVersion, getChangelog, getBootVersion, restartPending } from './updater.js'
import { canSelfRestart } from './service/supervisor.js'
import { requestRestart, rememberRestartNotice } from './infra/restart.js'
import { onLockedLayout } from './hosted/layout.js'
import { enableTeamsHint } from './hosted/operator-hints.js'
import { planUpdateCommand, readRootUpdateStatus, requestRootUpdate, watchRootUpdate } from './update/root-request.js'
import { workingPhrase } from './working-indicator.js'
import { SecretFlow } from './secrets/flow.js'
import { getConnectFlow } from './connect/instance.js'
import { PROJECT_ROOT, installTimezone } from './env.js'
import { handleAlertClick } from './email-alerts/buttons.js'
import { clickFollowUp, replyFollowUp } from './proactive/followup.js'
import { interviewNudge, markInterviewOffered, shouldOfferInterview } from './onboarding/interview-offer.js'
import { NO_RESTART_MESSAGE, noteWelcomeTurn, shouldWelcome, takeRestartAfterReply, welcomeNudge } from './onboarding/welcome.js'
import { loadSetupAnswers } from './setup/saved.js'
import { resolveAssistantName, resolveOwnerName } from './request/sender.js'
import {
  collectAudit,
  defaultAuditIO,
  buildAuditPrompt,
  renderDigest,
  setAuditSchedule,
  findAuditTask,
  AUDIT_SCHEDULE,
} from './audit/index.js'
import { auditScheduleDeps } from './audit/wiring.js'
import {
  collectDiagnostics,
  buildSupportDraft,
  formatDraftPreview,
  sendSupportEmail,
  saveSupportRequest,
} from './support/index.js'
import type { SupportDraft } from './support/index.js'
import { buildHelpText } from './help-text.js'
import type { PlatformAdapter, IncomingMessage } from './platform/types.js'
import { createWebCommandAdapter, WEB_USER_MESSAGE_ID, type WebCommandHooks } from './web/command-adapter.js'
import { clearConversationSessions } from './web/conversations.js'
import { deleteQueueForConversation, dropQueuedForChat } from './web/queue.js'
import { cancelVoiceForChat, endCallsForConversation } from './web/voice-chat.js'
import { listConversations } from './web/conversations.js'
import { removeConversationFiles } from './web/files.js'
import { MEDIA_MESSAGE_TYPES } from './platform/types.js'

// Non-abort text patterns (OpenClaw v2026.5.18 -- /btw non-abort behavior).
const NON_ABORT_PATTERNS = [
  /^convolife$/i,
  /^\/schedule\s*list$/i,
  /^\/schedule$/i,
  /^\/memory$/i,
  /^\/help$/i,
  /^\/chatid$/i,
  /^\/skill\s*list$/i,
  /^\/skill$/i,
  /^\/browser\s*status$/i,
  /^\/browser$/i,
  /^\/update\s*check$/i,
  /^\/update$/i,
  /^\/version$/i,
]

function isNonAbortMessage(text: string): boolean {
  return NON_ABORT_PATTERNS.some((p) => p.test(text.trim()))
}

// Track voice mode per chat
const voiceModeChats = new Set<string>()

// Track chats we've already sent the "not authorized" reply to (avoid spam)
const unauthorizedReplied = new Set<string>()

// Initialize ContextEngine with all providers
const contextEngine = createDefaultEngine()

// /secret command state: captures pasted API keys straight into the vault,
// bypassing the model entirely (see src/secrets/flow.ts).
const secretFlow = new SecretFlow()

// /request state: feature requests drafted, shown, and sent only on Send (card #240).
// The tidy is an isolated turn: no tools, no MCP servers, one model round
// trip, no session. The words come from any authorized chat, so they must not
// reach a run that can execute anything. The timeout aborts the run.
const TIDY_TIMEOUT_MS = 45_000
async function tidyRequest(raw: string): Promise<string> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), TIDY_TIMEOUT_MS)
  timer.unref()
  try {
    const r = await withActor('job:request', () =>
      getAgentRuntime('cron').run({ message: tidyPrompt(raw), model: 'haiku', isolated: true, signal: ac.signal }))
    if (ac.signal.aborted) throw new Error('tidy timed out')
    if (r.aiPaused || !r.text) throw new Error('tidy returned nothing')
    return r.text
  } finally {
    clearTimeout(timer)
  }
}
const requestFlow = new RequestFlow({
  tidy: tidyRequest,
  send: (draft) => sendSupportEmail(draft),
  sender: () => {
    const read = (f: string): string | null => {
      try {
        return readFileSync(join(PROJECT_ROOT, f), 'utf-8')
      } catch {
        return null
      }
    }
    const sources = {
      env: { OWNER_NAME: process.env.OWNER_NAME, ASSISTANT_NAME: process.env.ASSISTANT_NAME },
      saved: loadSetupAnswers(PROJECT_ROOT),
      personality: read('PERSONALITY.md'),
      claudeMd: read('CLAUDE.md'),
    }
    return {
      ownerName: resolveOwnerName(sources),
      assistantName: resolveAssistantName(sources),
      boxName: PUBLIC_HOSTNAME || hostname(),
      version: getBootVersion(),
    }
  },
  to: () => REQUEST_EMAIL,
  logFile: join(STORE_DIR, 'feature-requests.json'),
  saveDir: join(PROJECT_ROOT, 'feature-requests'),
  logError: (err, msg) => logger.warn({ err }, msg),
})

/**
 * The message a chat's request draft went out on, so only a click on that card
 * resolves it: Send on some other card (an email the assistant drafted) must
 * never send the feature request.
 */
const requestCardIds = new Map<string, string>()

/** Sends a /request step, with its buttons where the platform has them. */
async function sendRequestReply(adapter: PlatformAdapter, chatId: string, r: RequestReply): Promise<void> {
  if (!r.text) return
  // Through the platform's formatter like any reply: sent raw, Teams ran the
  // preview's lines together into one paragraph.
  const text = r.buttons && !adapter.supportsButtons ? `${r.text}\n\nReply ${r.buttons.slice(0, -1).join(', ')} or ${r.buttons.at(-1)}.` : r.text
  const formatted = adapter.formatText(text)
  if (r.buttons && adapter.supportsButtons) requestCardIds.set(chatId, await adapter.sendMessage(chatId, formatted, { buttons: r.buttons, parseMode: 'html' }))
  else await adapter.sendMessage(chatId, formatted, { parseMode: 'html' })
}

/**
 * The only commands a limited chat may use (card #293). Everything else either
 * acts on this machine (/browser, /update, /skill, /dashboard, /audit), reaches
 * other chats' turns (/steer), schedules or sends on the owner's behalf
 * (/schedule, /support, /request, /shortcut), or hands out web or voice access
 * (/app, /voice). A list of what is allowed, so a command added later is
 * refused until someone decides.
 */
export const LIMITED_CHAT_COMMANDS: ReadonlySet<string> = new Set([
  '/start', '/chatid', '/newchat', '/forget', '/model', '/effort', '/cancel', '/help', '/version', '/memory', '/decide', '/decisions',
])

function isPrimaryChat(chatId: string): boolean {
  return !!PRIMARY_CHAT_ID && chatId === PRIMARY_CHAT_ID
}

function accessFor(chatId: string, text: string) {
  return decideAccess({
    chatId,
    text,
    primaryChatId: PRIMARY_CHAT_ID,
    isExtraChat: isAuthorizedChat,
  })
}

// --- Inline buttons ---
const BUTTONS_RE = /\[\[buttons:\s*([^\]]+)\]\]/i
const MAX_BUTTON_LABEL = 30

export function extractButtons(text: string): { cleanText: string; labels: string[] } {
  const match = text.match(BUTTONS_RE)
  if (!match) return { cleanText: text, labels: [] }
  const labels = match[1]
    .split('|')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.slice(0, MAX_BUTTON_LABEL))
  return { cleanText: text.replace(BUTTONS_RE, '').trim(), labels }
}

/**
 * Deliver a /secret flow reply. When the user's message held a key value it is
 * deleted from the chat first; if the platform can't delete it (Slack bots
 * can't remove user messages), the reply says so and the user cleans it up.
 */
async function sendSecretReply(
  adapter: PlatformAdapter,
  chatId: string,
  reply: string,
  opts: { deleteUserMessage?: boolean; messageId?: string }
): Promise<void> {
  let text = reply
  if (opts.deleteUserMessage) {
    const deleted =
      opts.messageId && adapter.deleteMessage
        ? await adapter.deleteMessage(chatId, opts.messageId).catch(() => false)
        : false
    if (!deleted) {
      text += '\n\nI could not delete your message from this chat. Please delete it yourself so the key does not sit in the history.'
    }
  }
  await adapter.sendMessage(chatId, text)
}

// --- Core message handling ---

// Agent turns run on a queue so the message loop stays free for /cancel,
// /steer and the busy-chat check (card #232, src/turn-queue.ts).
const turnQueue = createTurnQueue((chatId, err) => {
  logger.error({ err, chatId }, 'Agent turn failed')
  boundAdapter?.sendMessage(chatId, 'Something went wrong with that message. Details are in the log.').catch(() => {})
})

/** Shutdown: stop every chat turn and scheduled run in flight, drop what is queued. */
export function abortAllRuns(): void {
  const turns = turnQueue.cancelAll()
  const scheduled = abortAllScheduledRuns()
  if (turns.stoppedActive || turns.droppedQueued || scheduled) logger.info({ ...turns, scheduled }, 'Shutdown: runs aborted')
}

/** Tests: wait for every queued turn to finish. */
export function turnsIdle(): Promise<void> {
  return turnQueue.idle()
}

/**
 * The owner-facing text for a turn that came back paused (managed box out of
 * AI allowance), or null when there is nothing to say: no fresh marker, or the
 * once-a-day repeat window has not reopened. Records that it was said, so call
 * it only when the text will actually be shown. Chat turns only: web turns read
 * the same text without recording it (see webTurn).
 */
function takePauseNotice(): string | null {
  // Only the runtime writes a fresh marker. None here means the box has
  // just recovered, so there is nothing to tell the owner.
  const marker = readAiLimit()
  if (!marker) return null
  const reply = ownerPauseReply(marker, new Date())
  try {
    writeAiLimit(reply.next)
  } catch (err) {
    logger.warn({ err: String(err) }, 'Could not record the pause reply; sending it anyway')
  }
  return reply.text
}

type TurnOpts = {
  // skipMemory: the audit feeds the assistant a report about the memory record.
  // Saving that prompt back into the record would put last month's audit into
  // next month's sample, and the month after that would audit the audit.
  skipMemory?: boolean
  // Where this turn lives (card #281): read when the message arrives, so a
  // switch made while it waits does not move it.
  scope?: string
}

/**
 * Queue an agent turn and return. Callers used to await the whole turn, which
 * held every other message (including /cancel) until it finished.
 */
async function handleMessage(
  adapter: PlatformAdapter,
  chatId: string,
  rawText: string,
  forceVoiceReply = false,
  opts: TurnOpts = {}
): Promise<void> {
  // A turn a web command starts (/audit) runs as a web turn on that
  // conversation's session, so Stop reaches it and its answer lands in the
  // page. The command waits for it (see runWebCommand).
  const web = webCommands.get(adapter)
  if (web) {
    web.turns.push(web.hooks.turn(rawText, { skipMemory: opts.skipMemory }))
    return
  }
  opts = { ...opts, scope: opts.scope ?? scopeFor(chatId, activeProject(chatId)?.id) }
  const ahead = turnQueue.enqueue(chatId, (signal) => runTurn(adapter, chatId, rawText, forceVoiceReply, opts, signal))
  if (ahead > 0) logger.info({ chatId, ahead }, 'Agent turn queued behind a running turn')
}

async function runTurn(
  adapter: PlatformAdapter,
  chatId: string,
  rawText: string,
  forceVoiceReply: boolean,
  opts: TurnOpts,
  signal: AbortSignal
): Promise<void> {
  noteOwnerActive(isPrimaryChat(chatId))
  const scope = opts.scope ?? chatId
  if (scopeGone(scope)) {
    await adapter.sendMessage(chatId, 'That project was deleted while this message was waiting, so I did not run it.').catch(() => {})
    return
  }
  // Always-on skill catalog so the assistant knows its full toolbox and can route
  // to a skill even when the message lacks a literal trigger word. Kept as its
  // own block (not via ContextEngine) so it bypasses the "prior conversation
  // history" framing and the engine's token-budget truncation.
  const skillIndex = isLimitedChat(chatId) ? '' : buildSkillIndex()

  // Build memory context via ContextEngine
  const memoryContext = await contextEngine.buildContext(scope, rawText)

  // An install that has never run the discovery interview gets told about it
  // once, folded into this reply. The startup greeting covers platforms that
  // can open a conversation; this covers the ones that cannot, and any install
  // whose service was already running when the offer shipped.
  // A minimal setup's first chat collects the profile instead (welcome.ts).
  // The two never ride the same turn.
  const welcomeSetup = isPrimaryChat(chatId) && shouldWelcome(PROJECT_ROOT) ? loadSetupAnswers(PROJECT_ROOT) : null
  const offerInterview = !welcomeSetup && isPrimaryChat(chatId) && shouldOfferInterview(PROJECT_ROOT)
  const onboardingNudge = welcomeSetup ? welcomeNudge(welcomeSetup) : offerInterview ? interviewNudge() : ''

  // Pinned decisions ride every turn, outside the history that trimming and
  // compaction drop, with how to propose a new one (card #235).
  const fullMessage = [skillIndex, memoryContext, projectBlock(scope), ledgerBlock(scope), DECISION_INSTRUCTION, REMEMBER_INSTRUCTION, EGRESS === 'enforce' ? SITE_REFUSAL_INSTRUCTION : '', onboardingNudge, rawText]
    .filter(Boolean)
    .join('\n\n')

  // Session auto-rotation: retire a session that has hit its message or age
  // budget before compaction gets a chance to wreck the turn. Off unless
  // SESSION_MAX_MESSAGES / SESSION_MAX_AGE_HOURS are set.
  const rotation = rotationConfig()
  if (needsRotation(getSessionMeta(scope), rotation)) {
    const { rotated, summary } = await rotateSession(scope, rotation, async (prompt, oldSessionId) => {
      const { text } = await withActor(`chat:${chatId}`, () => runAgent(prompt, oldSessionId, undefined, undefined, undefined, 'chat', signal, undefined, { model: getChatModel(chatId), effort: getChatEffort(chatId), chatId, scope }))
      return text
    })
    if (rotated) {
      contextEngine.invalidateCaches()
      await adapter
        .sendMessage(chatId, summary ? 'Session rotated. Handoff summary saved to memory.' : 'Session rotated.')
        .catch(() => {})
    }
  }
  if (signal.aborted) {
    await adapter.sendMessage(chatId, 'Cancelled.').catch(() => {})
    return
  }

  // Get existing session
  const sessionId = getSession(scope) ?? undefined

  logger.info({ chatId, messageLength: rawText.length }, 'Processing message')

  // Start typing indicator
  const typingInterval = setInterval(() => {
    adapter.sendTyping(chatId).catch(() => {})
  }, TYPING_REFRESH_MS)
  await adapter.sendTyping(chatId).catch(() => {})

  // Streaming preview setup
  // A spoken reply sends its text, real names and all, to the voice service,
  // so with the privacy filter on (card #187) the reply stays text.
  const willVoice = (forceVoiceReply || voiceModeChats.has(chatId)) && voiceCapabilities().tts && !privacyOnFor(chatId)
  const streamingEnabled = !willVoice && adapter.supportsEdit

  let previewMessageId: string | null = null
  const STREAM_PREVIEW_LIMIT = 3800
  const EDIT_THROTTLE_MS = 1500
  let lastEditMs = 0
  let lastRenderedPreview = ''
  /** What the chat has really been shown, set once the platform took it. */
  let shownPreview = ''
  let pendingEditTimer: NodeJS.Timeout | null = null
  let pendingPreviewText = ''

  async function renderPreview(raw: string): Promise<void> {
    if (signal.aborted) return
    // Markers ([[remember:]], [[decision:]], [[buttons:]]) are stripped from
    // the final reply; the preview hides them too, half-written ones included.
    const text = hidePartialMarkers(raw)
    const truncated = text.length > STREAM_PREVIEW_LIMIT
    const body = truncated ? text.slice(0, STREAM_PREVIEW_LIMIT) + '\n\n... (still writing)' : text
    if (body === lastRenderedPreview) return
    lastRenderedPreview = body
    try {
      if (previewMessageId == null) {
        previewMessageId = await adapter.sendMessage(chatId, body)
      } else {
        await adapter.editMessage(chatId, previewMessageId, body)
      }
      shownPreview = body
    } catch (err) {
      logger.debug({ err }, 'Preview edit skipped')
    }
  }

  function scheduleStreamEdit(accumulated: string): void {
    pendingPreviewText = accumulated
    const now = Date.now()
    const wait = Math.max(0, EDIT_THROTTLE_MS - (now - lastEditMs))
    if (pendingEditTimer) return
    pendingEditTimer = setTimeout(() => {
      pendingEditTimer = null
      lastEditMs = Date.now()
      void renderPreview(pendingPreviewText)
    }, wait)
  }

  // Mark chat lane active so cron tasks defer
  markLane(chatId, 'chat')

  try {
    const onToolProg = streamingEnabled
      ? (toolName: string, _status: string) => {
          // Human phrase, never the raw tool name (card #97): ">> Running a
          // command..." instead of ">> bash...".
          const indicator = `\n\n>> ${workingPhrase(toolName)}...`
          scheduleStreamEdit((pendingPreviewText || '') + indicator)
        }
      : undefined

    const onPartial = streamingEnabled ? scheduleStreamEdit : undefined
    // Sites its tools were refused only for being on no list are offered to the owner after the reply (card #306).
    const { value: turn, sites: refusedSites } = await collectRefusedSites(() => withActor(`chat:${chatId}`, () => runAgent(fullMessage, sessionId, undefined, onPartial, onToolProg, 'chat', signal, undefined, { model: getChatModel(chatId), effort: getChatEffort(chatId), chatId, scope })))
    const { text: rawResponse, newSessionId, aiPaused, reads } = turn
    // A proposed decision becomes a card of its own after the reply (card #235);
    // a fact to remember is saved with the turn (card #276). Neither is shown.
    const { cleanText: response, proposals, remembers } = rawResponse ? extractReplyMarkers(rawResponse) : { cleanText: rawResponse, proposals: [], remembers: [] }

    if (pendingEditTimer) {
      clearTimeout(pendingEditTimer)
      pendingEditTimer = null
    }

    // /cancel: the runtime stopped the turn. Keep the chat on its previous
    // session rather than the stopped run's (resuming a session that was
    // killed mid-tool-call can wedge it), and save nothing to memory.
    if (signal.aborted) {
      logger.info({ chatId }, 'Agent turn cancelled')
      // Any chat but the owner's may have been stopped for losing access (card
      // #293), so it keeps what it was already shown and gets nothing newer.
      const partial = hidePartialMarkers(isPrimaryChat(chatId) ? pendingPreviewText : shownPreview).trim()
      if (previewMessageId != null) {
        await adapter.editMessage(chatId, previewMessageId, partial ? `${partial.slice(0, 3800)}\n\n(cancelled)` : 'Cancelled.').catch(() => {})
      } else {
        await adapter.sendMessage(chatId, 'Cancelled.').catch(() => {})
      }
      return
    }

    // /newchat can arrive mid-turn now that turns run off the message loop.
    // If the session was cleared while this turn ran, don't write the old one back.
    const clearedMidTurn = (sessionId !== undefined && getSession(scope) == null) || scopeGone(scope)
    // A stored session Claude Code could not find (v1.92.1): the new one, or none.
    const keep = sessionToStore(turn)
    if (keep && !clearedMidTurn) {
      setSession(scope, keep)
    } else if (keep === null && !clearedMidTurn) {
      clearSession(scope)
    }
    if (!clearedMidTurn) bumpSessionMessageCount(scope)

    // A managed box whose AI allowance is used up. The owner hears it in full
    // once, then a short notice; nothing else about the turn happens (no memory save,
    // voice or buttons), and the "(no response)" branch must not fire.
    if (aiPaused) {
      const pauseText = takePauseNotice()
      if (pauseText) {
        if (previewMessageId != null) {
          await adapter.editMessage(chatId, previewMessageId, pauseText)
        } else {
          await deliverText(adapter, chatId, pauseText)
        }
      } else if (previewMessageId != null) {
        await adapter.deleteMessage?.(chatId, previewMessageId).catch(() => false)
      }
      return
    }

    // Cancelled, or the chat lost access, while the reply was being saved,
    // spoken or sent: nothing more of it goes out (card #293).
    const halted = async (sentSome: boolean): Promise<boolean> => {
      if (!signal.aborted) return false
      logger.info({ chatId, sentSome }, 'Turn cancelled during delivery')
      if (!sentSome && previewMessageId != null) await adapter.editMessage(chatId, previewMessageId, 'Cancelled.').catch(() => {})
      return true
    }
    if (!response && proposals.length) {
      // The reply was only a proposed decision: the card is the answer.
      if (previewMessageId != null) await adapter.deleteMessage?.(chatId, previewMessageId).catch(() => false)
      if (!opts.skipMemory) await saveConversationTurn(scope, rawText, '', { reads, remembers })
      await sendDecisionCards(adapter, chatId, proposals, scope, signal)
      return
    }
    if (!response && remembers.length) {
      // The reply was only a fact to remember: keep it, and say so.
      if (!opts.skipMemory) await saveConversationTurn(scope, rawText, '', { reads, remembers })
      if (await halted(false)) return
      if (previewMessageId != null) await adapter.editMessage(chatId, previewMessageId, 'Noted.')
      else await adapter.sendMessage(chatId, 'Noted.')
      return
    }
    if (!response) {
      if (previewMessageId != null) {
        await adapter.editMessage(chatId, previewMessageId, '(no response)')
      } else {
        await adapter.sendMessage(chatId, '(no response)')
      }
      return
    }

    // A spoken reply is made before anything is saved: making it takes seconds,
    // and a reply stopped meanwhile must not be readable in /memory (card #293).
    let audioBuffer: Awaited<ReturnType<typeof synthesizeSpeech>> | undefined
    if (willVoice) {
      try {
        audioBuffer = await synthesizeSpeech(response)
      } catch (err) {
        logger.error({ err }, 'TTS failed, sending text')
      }
      if (await halted(false)) return
    }

    // Save to memory
    if (!opts.skipMemory) await saveConversationTurn(scope, rawText, response, { reads, remembers })

    if (await halted(false)) return

    // Voice reply?
    if (audioBuffer) {
      try {
        const ext = OPENAI_API_KEY ? 'mp3' : 'm4a'
        const audioPath = resolve(UPLOADS_DIR, `tts_${Date.now()}.${ext}`)
        writeFileSync(audioPath, audioBuffer)
        await adapter.sendFile(chatId, audioPath, 'voice')
      } catch (err) {
        logger.error({ err }, 'Voice reply failed, sending text')
      }
    }

    // Extract inline buttons and any [[file:]] the reply asked to send
    const { cleanText: withoutButtons, labels } = extractButtons(response)
    const { cleanText, requests: fileRequests } = extractFileMarkers(withoutButtons)
    const buttonOpts = labels.length > 0 && adapter.supportsButtons ? { buttons: labels } : {}

    // Format and deliver. Empty chunks are dropped rather than sent: a reply
    // that was nothing but a [[file:]] marker leaves no text behind, and an
    // empty send is not a no-op. Teams answers 400 BadSyntax ("Activity must
    // include non empty 'text' field or at least 1 attachment"), which threw
    // past the file delivery below and lost the very file the reply was for.
    if (await halted(false)) return
    const formatted = adapter.formatText(cleanText)
    const chunks = adapter.splitMessage(formatted).filter((chunk) => chunk.trim().length > 0)
    const lastIdx = chunks.length - 1

    // A text send that fails must not take the files with it. The whole
    // point of the reply was the attachment, and the platform rejecting the
    // prose is no reason to drop it silently.
    try {
      if (chunks.length === 0) {
        // Nothing to say, something to hand over. The preview, if there is one,
        // is holding the raw marker, so it has to be replaced by something true.
        if (previewMessageId != null) {
          await adapter.editMessage(chatId, previewMessageId, fileRequests.length > 1 ? 'Sending the files.' : 'Sending the file.', {
            parseMode: 'html',
          })
        }
      } else if (previewMessageId != null) {
        // Replace streaming preview with formatted final
        const [first, ...rest] = chunks
        await adapter.editMessage(chatId, previewMessageId, first, {
          parseMode: 'html',
          ...(lastIdx === 0 ? buttonOpts : {}),
        })
        for (let i = 0; i < rest.length; i++) {
          if (await halted(true)) return
          await adapter.sendMessage(chatId, rest[i], {
            parseMode: 'html',
            ...(i + 1 === lastIdx ? buttonOpts : {}),
          })
        }
      } else {
        for (let i = 0; i < chunks.length; i++) {
          if (await halted(i > 0)) return
          await adapter.sendMessage(chatId, chunks[i], {
            parseMode: 'html',
            ...(i === lastIdx ? buttonOpts : {}),
          })
        }
      }

    } catch (err) {
      if (fileRequests.length === 0) throw err
      logger.error({ err, chatId }, 'sending the reply text failed; delivering the files anyway')
    }

    // Files after the text: the message says what the thing is, then the
    // thing arrives. A file that cannot be sent says so on its own line
    // rather than silently not turning up.
    if (await halted(true)) return
    if (fileRequests.length > 0) await deliverFiles(adapter, chatId, fileRequests, () => signal.aborted)
    if (await halted(true)) return

    // Proposed decisions: one card each, pinned only by the owner's tap.
    if (proposals.length) await sendDecisionCards(adapter, chatId, proposals, scope, signal)
    if (await halted(true)) return

    // A site this turn was refused: ask the owner about it (card #306).
    await sendSiteCards(adapter, chatId, refusedSites, { owner: rawText, reply: response ?? '' })

    // Managed box at 80% of its monthly cap (card #159): one heads-up a month,
    // to the owner only, after the reply. Marked only once it is delivered,
    // against the month it was decided in.
    const warnAt = new Date()
    const usageWarning = isPrimaryChat(chatId) ? usageWarningDue(undefined, warnAt) : null
    if (usageWarning) {
      try {
        await deliverText(adapter, chatId, usageWarning)
        markUsageWarned(undefined, warnAt)
      } catch (err) {
        logger.warn({ err: String(err) }, 'Could not send the usage heads-up')
      }
    }


    // The reply carrying the offer reached the client, so it is spent. Marked
    // here rather than at the top: a turn that throws before delivery would
    // otherwise burn the one offer this install gets.
    if (offerInterview) markInterviewOffered()

    // A welcome turn is counted on delivery for the same reason. The third
    // skips a profile still pending, so the welcome cannot ride forever.
    if (welcomeSetup) noteWelcomeTurn(PROJECT_ROOT)

    // The profile CLI changed the time zone during this turn, and only a fresh
    // process picks it up. The reply already told the owner, so no extra
    // message: just the notice for when we are back, then the same restart
    // path /update uses. The key is cleared on read, so a crash cannot loop.
    if (isPrimaryChat(chatId) && takeRestartAfterReply()) {
      if (canSelfRestart()) {
        rememberRestartNotice({ chatId, toVersion: '' })
        requestRestart()
        logger.info('Restarting so the new time zone takes effect')
        process.kill(process.pid, 'SIGTERM')
      } else {
        // The CLI already promised a restart in this reply; say it cannot happen.
        logger.info('Time zone changed; it applies on the next restart')
        await adapter.sendMessage(chatId, NO_RESTART_MESSAGE).catch((err) => {
          logger.warn({ err }, 'Could not say the restart is not possible here')
        })
      }
    }
  } finally {
    if (pendingEditTimer) clearTimeout(pendingEditTimer)
    clearInterval(typingInterval)
    clearLane(chatId)
  }
}

// --- Pinned decisions (card #235) ---

/** One card per proposed decision. Only a tap on Pin writes the ledger. */
async function sendDecisionCards(adapter: PlatformAdapter, chatId: string, proposals: Array<{ topic: string | null; text: string }>, scope: string = chatId, signal?: AbortSignal): Promise<void> {
  if (scopeGone(scope)) return
  for (const p of proposals) {
    if (signal?.aborted) return
    try {
      if (!adapter.supportsButtons) {
        await adapter.sendMessage(chatId, proposalHint(p))
        continue
      }
      const id = proposeDecision(chatId, p.topic, p.text, scope)
      const cardId = await adapter.sendMessage(chatId, proposalCard(p, scope), { buttons: PIN_BUTTONS })
      if (cardId) setProposalCard(id, cardId)
    } catch (err) {
      logger.warn({ err: String(err), chatId }, 'Could not send a decision card')
      if (!signal?.aborted) await adapter.sendMessage(chatId, proposalHint(p)).catch(() => undefined)
    }
  }
}

/** A tap on a decision card. False when the card is something else. */
async function resolveDecisionClick(adapter: PlatformAdapter, chatId: string, cardId: string, label: string): Promise<boolean> {
  const outcome = resolveProposal(chatId, cardId, label)
  if (!outcome) return false
  await adapter.sendMessage(chatId, outcomeText(outcome))
  return true
}

// --- Holiday mode (ADO #227) ---

/** The owner's scheduled tasks (all chats), for /holiday keep <task>. */
export function holidayContext(chatId: string): HolidayCtx {
  return {
    primary: isPrimaryChat(chatId),
    nowMs: Date.now(),
    tz: installTimezone(),
    tasks: getAllTasks().map((t) => ({ id: t.id, name: t.name ?? t.prompt.slice(0, 60) })),
  }
}

// --- Tips (card #273) ---

/** /tips. A web card is prefixed so its message id cannot match a chat app's. */
async function handleTipsCommand(adapter: PlatformAdapter, chatId: string, arg: string, cardPrefix = ''): Promise<void> {
  const r = tipsCommand(isPrimaryChat(chatId), arg, await tipContext(chatId), adapter.supportsButtons)
  const cardId = await adapter.sendMessage(chatId, r.text, r.tipIds && adapter.supportsButtons ? { buttons: TIP_BUTTONS } : undefined)
  if (r.tipIds) noteAsked(r.tipIds, cardId ? `${cardPrefix}${chatId}:${cardId}` : null)
}

async function answerTipClick(adapter: PlatformAdapter, chatId: string, cardId: string, label: string): Promise<boolean> {
  const reply = resolveTipClick(isPrimaryChat(chatId), cardId, label)
  if (reply === null) return false
  await adapter.sendMessage(chatId, reply)
  return true
}

// --- Sites refused by the egress allowlist (card #306) ---

export const siteApprovalDeps: ApprovalDeps = {
  ask: async (host) =>
    (await requestFlow.sendNow(
      `What: let my assistant open ${host}\nWhy: it needed the site for something I asked, and it is not on this assistant's list of sites\nHow often: whenever it comes up`,
      `Site access request: ${host}`,
    )).text,
}

/** A card for the site this turn was refused, in the main chat, after the reply. */
async function sendSiteCards(adapter: PlatformAdapter, chatId: string, sites: string[], turn: TurnText, cardPrefix = ''): Promise<void> {
  if (EGRESS !== 'enforce' || !isPrimaryChat(chatId) || !sites.length) return
  const approver = liveEgressSettings().approver
  for (const host of sitesToOffer(sites, turn)) {
    try {
      const buttons = adapter.supportsButtons
      const text = offerText(host, approver, buttons)
      if (!text) continue
      const id = await adapter.sendMessage(chatId, text, buttons ? { buttons: buttonsFor(approver) } : undefined)
      markOffered(host, buttons && id ? `${cardPrefix}${chatId}:${id}` : null)
    } catch (err) {
      logger.warn({ err: String(err), chatId }, 'Could not offer a refused site')
    }
  }
}

/** A tap on a refused-site card. False when the card is something else. */
async function answerSiteClick(adapter: PlatformAdapter, chatId: string, cardId: string, label: string): Promise<boolean> {
  const reply = await resolveSiteClick(isPrimaryChat(chatId), cardId, label, `chat:${chatId}`, siteApprovalDeps)
  if (reply === null) return false
  await adapter.sendMessage(chatId, reply)
  return true
}

/** A tap on a privacy name suggestion (card #275). False when the card is something else. */
async function answerSuggestionClick(adapter: PlatformAdapter, chatId: string, cardId: string, label: string): Promise<boolean> {
  const reply = resolveSuggestionClick(isPrimaryChat(chatId), cardId, label)
  if (reply === null) return false
  await adapter.sendMessage(chatId, reply)
  return true
}

// --- Apple Shortcuts ---

/**
 * Framing for a turn that arrived from a Shortcut. The answer lands in a small
 * panel on a phone or watch, or is read aloud by Siri, so formatting that
 * renders nicely in a chat is noise there, and a button cannot be pressed.
 */
export const SHORTCUT_FRAMING =
  '[Sent from an Apple Shortcut on the owner\'s device. The reply is shown in a small panel or read aloud by Siri: ' +
  'answer in short plain text, no Markdown, no tables, no [[buttons:]]. If something needs their approval, say so ' +
  'and they will confirm in the chat.]'

/** Whether this chat may still use the assistant. A revoked chat's Shortcut dies with it. */
export function isChatAllowed(chatId: string): boolean {
  return accessFor(chatId, '').allow
}

/**
 * One turn on behalf of a Shortcut, in the chat's own session.
 *
 * The chat's session rather than one of its own, which is the point: ask from
 * Siri in the car, then pick it up in the chat at your desk and the assistant
 * knows what you were talking about. That also means it must never run beside
 * a turn already going in that chat (two runs resuming one session corrupt
 * it), so the caller checks isChatBusy first, and this marks the lane so a
 * chat message arriving mid-turn sees it busy too.
 *
 * Returns the raw reply, markers included: what to do with buttons and files
 * depends on whether the Shortcut is still waiting, which only the caller
 * knows.
 */
export function runShortcutTurn(chatId: string, rawText: string): Promise<string | null> {
  const scope = scopeFor(chatId, activeProject(chatId)?.id)
  return new Promise((resolveTurn, rejectTurn) => {
    const ahead = turnQueue.enqueue(
      chatId,
      async (signal) => {
        try {
          resolveTurn(await shortcutTurn(chatId, rawText, signal, scope))
        } catch (err) {
          rejectTurn(err)
        }
      },
      () => resolveTurn('Cancelled.'),
    )
    if (ahead > 0) logger.info({ chatId, ahead }, 'Shortcut turn queued behind a running turn')
  })
}

async function shortcutTurn(chatId: string, rawText: string, signal: AbortSignal, scope: string): Promise<string | null> {
  if (scopeGone(scope)) return 'That project was deleted.'
  markLane(chatId, 'chat')
  try {
    const skillIndex = isLimitedChat(chatId) ? '' : buildSkillIndex()
    const memoryContext = await contextEngine.buildContext(scope, rawText)
    const fullMessage = [skillIndex, memoryContext, projectBlock(scope), ledgerBlock(scope), SHORTCUT_FRAMING, rawText].filter(Boolean).join('\n\n')
    const sessionId = getSession(scope) ?? undefined
    logger.info({ chatId, messageLength: rawText.length }, 'Processing shortcut message')
    const shortcutTurn = await withActor(`shortcut:${chatId}`, () => runAgent(fullMessage, sessionId, undefined, undefined, undefined, 'chat', signal, undefined, { model: getChatModel(chatId), effort: getChatEffort(chatId), chatId, scope }))
    const { text: raw, reads } = shortcutTurn
    // Shortcuts get no instruction to propose decisions; strip a stray marker.
    const text = raw ? extractReplyMarkers(raw).cleanText : raw
    // Same rules as a chat turn: a cancelled run keeps the previous session,
    // and a session cleared mid-turn by /newchat is not written back.
    if (signal.aborted) return 'Cancelled.'
    const clearedMidTurn = (sessionId !== undefined && getSession(scope) == null) || scopeGone(scope)
    const keep = sessionToStore(shortcutTurn)
    if (keep && !clearedMidTurn) setSession(scope, keep)
    else if (keep === null && !clearedMidTurn) clearSession(scope)
    if (!clearedMidTurn) bumpSessionMessageCount(scope)
    // No marker instruction here either, so a stray [[remember:]] is dropped, never saved.
    if (text) await saveConversationTurn(scope, rawText, text, { reads })
    if (signal.aborted) return 'Cancelled.'
    return text
  } finally {
    clearLane(chatId)
  }
}

// --- Web UI turns ---

export interface WebTurnInput {
  chatId: string
  conversationId: string
  text: string
  framing?: string
  /** The project this web chat is in (card #281); General when absent. */
  scope?: string
  sessionId?: string
  model?: string
  effort?: 'low' | 'medium' | 'high' | 'xhigh'
  onQueued?: (ahead: number) => void
  onPartial?: (accumulated: string) => void
  onToolProgress?: (tool: string, status: string) => void
  /** Keep the turn out of memory (the audit prompt, see TurnOpts). */
  skipMemory?: boolean
}

export interface WebTurnResult {
  text: string | null
  newSessionId?: string
  cancelled: boolean
  paused?: string
  /** Refused sites to ask the main chat's owner about (card #306), already filtered by sitesToOffer. */
  sites?: string[]
  /** The conversation's session was gone and the turn ran on a fresh one (v1.92.1). */
  sessionLost?: true
}

const webQueueKey = (conversationId: string): string => `web:${conversationId}`

/**
 * Which chat each queued or running web turn belongs to, so `/cancel` in that
 * chat also stops its web turns. Counted per key: one conversation can have a
 * turn running and another waiting. Set on enqueue, dropped when the turn
 * settles.
 */
const webTurnChats = new Map<string, { chatId: string; count: number }>()

function trackWebTurn(key: string, chatId: string): () => void {
  const cur = webTurnChats.get(key)
  if (cur) cur.count++
  else webTurnChats.set(key, { chatId, count: 1 })
  let done = false
  return () => {
    if (done) return
    done = true
    const e = webTurnChats.get(key)
    if (!e) return
    if (--e.count <= 0) webTurnChats.delete(key)
  }
}

/**
 * A web turn of this chat (or, with no chat, of any chat) is running or
 * waiting. Web turns have their own lane, so isChatBusy misses them.
 */
export function webTurnBusy(chatId?: string): boolean {
  if (chatId === undefined) return webTurnChats.size > 0
  return [...webTurnChats.values()].some((e) => e.chatId === chatId)
}

/** Stop every web turn, running or queued, that belongs to this chat. */
export function cancelWebTurnsForChat(chatId: string): CancelResult {
  let stoppedActive = false
  let droppedQueued = 0
  for (const [key, e] of [...webTurnChats]) {
    if (e.chatId !== chatId) continue
    const r = turnQueue.cancel(key)
    stoppedActive = stoppedActive || r.stoppedActive
    droppedQueued += r.droppedQueued
  }
  return { stoppedActive, droppedQueued }
}

/**
 * One turn from the web UI, on the same queue as chat turns but keyed per web
 * conversation. It brings its own session id and never touches the chat's
 * `sessions` row; the caller stores what comes back. Errors reject.
 */
export function runWebTurn(input: WebTurnInput): Promise<WebTurnResult> {
  const key = webQueueKey(input.conversationId)
  return new Promise((resolveTurn, rejectTurn) => {
    const settle = trackWebTurn(key, input.chatId)
    const ahead = turnQueue.enqueue(
      key,
      async (signal) => {
        try {
          resolveTurn(await webTurn(input, key, signal))
        } catch (err) {
          rejectTurn(err)
        } finally {
          settle()
        }
      },
      () => {
        settle()
        resolveTurn({ text: null, cancelled: true })
      },
    )
    if (ahead > 0) logger.info({ key, ahead }, 'Web turn queued behind a running turn')
    try { input.onQueued?.(ahead) } catch { /* a bad callback must not break the turn */ }
  })
}

export function cancelWebTurn(conversationId: string): CancelResult {
  return turnQueue.cancel(webQueueKey(conversationId))
}

async function webTurn(input: WebTurnInput, key: string, signal: AbortSignal): Promise<WebTurnResult> {
  const { chatId, text, framing, sessionId } = input
  const scope = input.scope ?? chatId
  if (signal.aborted) return { text: null, cancelled: true }
  noteOwnerActive(isPrimaryChat(chatId))
  markLane(key, 'chat')
  try {
    const skillIndex = isLimitedChat(chatId) ? '' : buildSkillIndex()
    const memoryContext = await contextEngine.buildContext(scope, text)
    const fullMessage = [skillIndex, memoryContext, projectBlock(scope), ledgerBlock(scope), DECISION_INSTRUCTION, REMEMBER_INSTRUCTION, EGRESS === 'enforce' ? SITE_REFUSAL_INSTRUCTION : '', framing, text].filter(Boolean).join('\n\n')
    logger.info({ chatId, key, messageLength: text.length }, 'Processing web message')
    // A runtime can still hand over buffered text after it was stopped.
    const onPartial = input.onPartial && ((t: string) => { if (!signal.aborted) input.onPartial!(t) })
    const onToolProgress = input.onToolProgress && ((tool: string, status: string) => { if (!signal.aborted) input.onToolProgress!(tool, status) })
    const { value: turn, sites } = await collectRefusedSites(() => withActor(`web:${chatId}`, () =>
      runAgent(fullMessage, sessionId, undefined, onPartial, onToolProgress, 'chat', signal, undefined, {
        model: input.model,
        effort: input.effort,
        chatId,
        scope,
      }),
    ))
    const { text: reply, newSessionId, aiPaused, reads } = turn
    if (signal.aborted) return { text: null, cancelled: true }
    if (aiPaused) {
      // It never records the notice: that marker is the chat's, and spending
      // it here would cost the chat its one full explanation.
      const marker = readAiLimit()
      const paused = marker ? ownerPauseReply(marker, new Date()).text : repeatReply(undefined)
      return { text: null, newSessionId, cancelled: false, paused }
    }
    if (reply && !input.skipMemory) {
      const { cleanText, remembers } = extractReplyMarkers(reply)
      await saveConversationTurn(scope, text, cleanText, { reads, remembers })
      if (signal.aborted) return { text: null, cancelled: true }
    }
    // Only the main chat is ever asked about a site (card #306).
    const offer = EGRESS === 'enforce' && isPrimaryChat(chatId) ? sitesToOffer(sites, { owner: text, reply: reply ?? '' }) : []
    return { text: reply, newSessionId, cancelled: false, ...(turn.sessionLost ? { sessionLost: true } : {}), ...(offer.length ? { sites: offer } : {}) }
  } finally {
    clearLane(key)
  }
}

// --- /model (card #270) ---

/** Store a Telegram/Teams chat's switch, starting fresh when it changes runtime. */
function applyChatModelSwitch(chatId: string, r: ModelSwitch & { ok: true }): void {
  // Every session of the chat: a project's cannot resume on the new runtime either.
  if (r.freshSession) clearChatSessions(chatId)
  setChatModel(chatId, r.choice.ref)
  logger.info({ chatId, model: r.choice.ref || 'default', freshSession: r.freshSession }, 'Chat model switched')
}

async function sendModelMenu(adapter: PlatformAdapter, chatId: string, menuKey: string, current: string | undefined): Promise<void> {
  const menu = await modelMenu(menuKey, current)
  if (menu.buttons.length && adapter.supportsButtons) {
    await adapter.sendMessage(chatId, menu.text, { buttons: menu.buttons })
  } else {
    await adapter.sendMessage(chatId, [menu.text, ...menu.lines].join('\n'))
  }
}

/** A /model reply, with a line when the chat's effort does not carry over as it is (card #272). */
function switchReply(r: ModelSwitch, effort: Effort | undefined): string {
  if (!r.ok) return r.text
  return [r.text, effortNoteAfterSwitch(r.choice.ref || undefined, effort)].filter(Boolean).join(' ')
}

async function handleModelCommand(adapter: PlatformAdapter, chatId: string, arg: string): Promise<void> {
  const current = getChatModel(chatId)
  if (!arg) return sendModelMenu(adapter, chatId, chatId, current)
  const r = await switchModel(current, arg)
  if (r.ok) applyChatModelSwitch(chatId, r)
  await adapter.sendMessage(chatId, switchReply(r, getChatEffort(chatId)))
}

/** A click on the chat's last /model menu. False: the label is not from it. */
async function resolveModelClick(adapter: PlatformAdapter, chatId: string, label: string): Promise<boolean> {
  const ref = await modelForClick(chatId, label)
  if (ref === undefined) return false
  const r = await switchToRef(getChatModel(chatId), ref)
  if (r.ok) applyChatModelSwitch(chatId, r)
  await adapter.sendMessage(chatId, switchReply(r, getChatEffort(chatId)))
  return true
}

// --- /effort (card #272) ---

async function sendEffortMenu(adapter: PlatformAdapter, chatId: string, model: string | undefined, current: Effort | undefined): Promise<void> {
  const menu = await effortMenu(model, current)
  if (menu.buttons.length && adapter.supportsButtons) {
    await adapter.sendMessage(chatId, menu.text, { buttons: menu.buttons })
  } else {
    await adapter.sendMessage(chatId, [menu.text, ...menu.lines].join('\n'))
  }
}

async function handleEffortCommand(adapter: PlatformAdapter, chatId: string, arg: string): Promise<void> {
  const model = getChatModel(chatId)
  const current = getChatEffort(chatId)
  if (!arg) return sendEffortMenu(adapter, chatId, model, current)
  const r = await setEffort(model, current, parseEffort(arg), arg)
  if (r.ok) setChatEffort(chatId, r.effort)
  if (r.ok) logger.info({ chatId, effort: r.effort || 'default' }, 'Chat effort set')
  await adapter.sendMessage(chatId, r.text)
}

/** A click on a /effort button. False: the label is not one. */
async function resolveEffortClick(adapter: PlatformAdapter, chatId: string, label: string): Promise<boolean> {
  const wanted = effortForClick(label)
  if (wanted === undefined) return false
  const r = await setEffort(getChatModel(chatId), getChatEffort(chatId), wanted)
  if (r.ok) setChatEffort(chatId, r.effort)
  await adapter.sendMessage(chatId, r.text)
  return true
}

// --- Web UI commands ---

export interface WebCommandInput {
  chatId: string
  conversationId: string
  text: string
  hooks: WebCommandHooks
  /** For a button click: the stored message the clicked card is on. */
  clickedMessageId?: number
  /** The conversation's current model choice, for /model. */
  model?: string
  /** The conversation's current effort choice, for /effort. */
  effort?: string
  /** The conversation's project (card #281): commands act on it. */
  projectId?: string
  /**
   * The message waited in the web queue: it was sent before anything after
   * it, so a /secret set started since then neither captures it as the key
   * nor is cancelled by it (card #250).
   */
  fromQueue?: boolean
}

export interface WebCommandResult {
  /** False: the text is for the agent, so the caller runs it as a web turn. */
  handled: boolean
  /** /newchat in the web clears this conversation's session, not the chat's. */
  clearSession: boolean
  /** /model in the web picked this model for the conversation ('' = default). */
  model?: string
  /** /effort in the web picked this effort for the conversation ('' = default). */
  effort?: Effort | ''
}

/**
 * The web command each capture adapter belongs to: its hooks, and the agent
 * turns it started (`/audit` runs one). The web keeps its reply stream open
 * until they finish so their answer lands in the page.
 */
const webCommands = new WeakMap<PlatformAdapter, { hooks: WebCommandHooks; turns: Promise<void>[]; chatId: string; projectId?: string }>()

/** The project a command acts on: the web conversation's, or the chat's active one. */
function commandProject(adapter: PlatformAdapter, chatId: string): Project | null {
  const web = webCommands.get(adapter)
  return web ? getProject(chatId, web.projectId) : activeProject(chatId)
}

const commandScope = (adapter: PlatformAdapter, chatId: string): string => scopeFor(chatId, commandProject(adapter, chatId)?.id)

/** Delete a project and all it owns, stopping anything of it still running. */
export function removeProject(chatId: string, id: string): boolean {
  if (!getProject(chatId, id)) return false
  // A chat turn of this project that is running or waiting is left to end:
  // the queue is shared with General and other projects, and scopeGone keeps
  // it from writing anything back.
  if (activeProject(chatId)?.id === id) setActiveProject(chatId, null)
  const transcripts = transcriptDirFor(scopeFor(chatId, id))
  const chats = listConversations(chatId, id)
  for (const c of chats) {
    cancelWebTurn(c.id)
    endCallsForConversation(chatId, c.id)
    deleteQueueForConversation(c.id)
  }
  for (const t of getAllTasks()) if (t.chat_id === chatId && t.project_id === id) cancelScheduledTask(t.id)
  for (const c of deleteProjectRows(chatId, id) ?? []) removeConversationFiles(c)
  removeProjectFiles(id)
  rmSync(transcripts, { recursive: true, force: true })
  return true
}

/**
 * The web card a support draft was sent on, so only a click on that card
 * resolves it. Telegram's click lands on the draft's own message; the web
 * needs the same, or Send on an agent's card in another conversation would
 * mail the support request.
 */
const webSupportCards = new Map<string, { draft: SupportDraft; card: string }>()

/**
 * A message from the web chat that a command, or a flow a command started,
 * may own: slash commands, the value a pending /secret set is waiting for, a
 * support description, a click on a support draft's buttons. It goes through
 * the same router as Telegram and Teams, as the session's own chat, so a
 * command behaves the same on every surface. A web session is only ever
 * minted in a private chat (see handleAppCommand), so it counts as private.
 */
/**
 * True while a /secret set waits for its key from this chat. The web chat runs
 * such a message at once instead of queueing it, so the key is never written
 * to the queue (card #250).
 */
export function webSecretAwaited(chatId: string): boolean {
  return secretFlow.isAwaiting(chatId)
}

/**
 * True when the support flow is waiting for this text from this chat (see
 * supportAnswer). The web chat runs it at once instead of queueing it: a
 * message that waited is never taken as the answer, so the one typed now
 * must not wait (card #250).
 */
export function webSupportAwaited(chatId: string, text: string): boolean {
  return supportAnswer(chatId, text.trim()) || requestFlow.owns(chatId, text, false)
}

/** The web card a feature request draft was sent on (card #240), like webSupportCards. */
const webRequestCards = new Map<string, { draft: RequestDraft; card: string }>()

export async function runWebCommand(input: WebCommandInput): Promise<WebCommandResult> {
  const { chatId } = input
  const trimmed = input.text.trim()
  // Note which reply carries the support draft's buttons, if this command sends one.
  let draftCardId: string | null = null
  let requestCardId: string | null = null
  const hooks: WebCommandHooks = {
    ...input.hooks,
    send: (text, buttons) => {
      const id = input.hooks.send(text, buttons)
      if (buttons.join('|') === SUPPORT_BUTTONS.join('|')) draftCardId = id
      if (buttons.join('|') === REQUEST_BUTTONS.join('|')) requestCardId = id
      return id
    },
  }
  const adapter = createWebCommandAdapter(hooks)
  const turns: Promise<void>[] = []
  webCommands.set(adapter, { hooks, turns, chatId, projectId: input.projectId })
  try {
    // The one difference from Telegram: a web chat has its own agent session,
    // so starting fresh here clears that one and leaves the chat's alone.
    const cmd = commandWord(trimmed)
    const webEffort = isEffort(input.effort) ? input.effort : undefined
    if (reviewBlocksCommand(trimmed)) {
      logger.info({ chatId, surface: 'web' }, 'Command refused: review access is on')
      await adapter.sendMessage(chatId, REVIEW_REFUSAL)
      return { handled: true, clearSession: false }
    }
    noteOwnerMessage(isPrimaryChat(chatId), trimmed)
    if (cmd === '/tips') {
      logger.info({ chatId, command: cmd, surface: 'web' }, 'Handling command')
      await handleTipsCommand(adapter, chatId, trimmed.slice(cmd.length).trim(), 'web:')
      return { handled: true, clearSession: false }
    }
    if (cmd === '/newchat' || cmd === '/forget') {
      logger.info({ chatId, command: cmd, surface: 'web' }, 'Handling command')
      if (!input.fromQueue && secretFlow.cancelPending(chatId)) await adapter.sendMessage(chatId, 'Pending /secret set cancelled.')
      reloadSkills()
      contextEngine.invalidateCaches()
      pendingSupport.delete(chatId)
      awaitingSupportDescription.delete(chatId)
      requestFlow.clear(chatId)
      await adapter.sendMessage(chatId, 'Session cleared. Starting fresh.')
      return { handled: true, clearSession: true }
    }
    // /model in the web picks the conversation's model, like its picker
    // (card #270): the conversation keeps its own choice, not the chat's.
    if (cmd === '/model') {
      logger.info({ chatId, command: cmd, surface: 'web' }, 'Handling command')
      const arg = trimmed.slice(cmd.length).trim()
      if (!arg) {
        await sendModelMenu(adapter, chatId, `web:${input.conversationId}`, input.model)
        return { handled: true, clearSession: false }
      }
      const r = await switchModel(input.model, arg)
      await adapter.sendMessage(chatId, switchReply(r, webEffort))
      return r.ok ? { handled: true, clearSession: r.freshSession, model: r.choice.ref } : { handled: true, clearSession: false }
    }
    // /effort in the web sets the conversation's effort picker (card #272).
    if (cmd === '/effort') {
      logger.info({ chatId, command: cmd, surface: 'web' }, 'Handling command')
      const arg = trimmed.slice(cmd.length).trim()
      if (!arg) {
        await sendEffortMenu(adapter, chatId, input.model, webEffort)
        return { handled: true, clearSession: false }
      }
      const r = await setEffort(input.model, webEffort, parseEffort(arg), arg)
      await adapter.sendMessage(chatId, r.text)
      return r.ok ? { handled: true, clearSession: false, effort: r.effort } : { handled: true, clearSession: false }
    }
    // A click goes where Telegram's callback sends it: a click on the support
    // draft's own card resolves it, and every other click is for the agent.
    // It never reaches the text router, where a pending /secret set or support
    // description would swallow it.
    const click = /^\[button_click\]: (.+)$/.exec(trimmed)
    if (click) {
      // A decision card's Pin or Skip (card #235).
      if (input.clickedMessageId !== undefined && (await resolveDecisionClick(adapter, chatId, `${input.conversationId}:${input.clickedMessageId}`, click[1]!))) {
        return { handled: true, clearSession: false }
      }
      if (input.clickedMessageId !== undefined && (await answerTipClick(adapter, chatId, `web:${chatId}:${input.clickedMessageId}`, click[1]!))) {
        return { handled: true, clearSession: false }
      }
      if (input.clickedMessageId !== undefined && (await answerSuggestionClick(adapter, chatId, `web:${chatId}:${input.clickedMessageId}`, click[1]!))) {
        return { handled: true, clearSession: false }
      }
      if (input.clickedMessageId !== undefined && (await answerSiteClick(adapter, chatId, `web:${chatId}:${input.clickedMessageId}`, click[1]!))) {
        return { handled: true, clearSession: false }
      }
      const picked = await modelForClick(`web:${input.conversationId}`, click[1]!)
      if (picked !== undefined) {
        const r = await switchToRef(input.model, picked)
        await adapter.sendMessage(chatId, switchReply(r, webEffort))
        return r.ok ? { handled: true, clearSession: r.freshSession, model: r.choice.ref } : { handled: true, clearSession: false }
      }
      const level = effortForClick(click[1]!)
      if (level !== undefined) {
        const r = await setEffort(input.model, webEffort, level)
        await adapter.sendMessage(chatId, r.text)
        return r.ok ? { handled: true, clearSession: false, effort: r.effort } : { handled: true, clearSession: false }
      }
      const draft = pendingSupport.get(chatId)
      const card = webSupportCards.get(chatId)
      const onDraftCard = !!draft && card?.draft === draft && card.card === `${input.conversationId}:${input.clickedMessageId}`
      if (onDraftCard && (await resolveSupportAction(adapter, chatId, click[1]!))) {
        webSupportCards.delete(chatId)
        return { handled: true, clearSession: false }
      }
      const request = requestFlow.draftFor(chatId)
      const requestCard = webRequestCards.get(chatId)
      if (request && requestCard?.draft === request && requestCard.card === `${input.conversationId}:${input.clickedMessageId}`) {
        const r = await requestFlow.resolve(chatId, click[1]!)
        if (r) {
          webRequestCards.delete(chatId)
          await sendRequestReply(adapter, chatId, r)
          return { handled: true, clearSession: false }
        }
      }
      return { handled: false, clearSession: false }
    }
    const handled = await routeText(adapter, {
      chatId,
      userId: chatId,
      text: trimmed,
      type: 'text',
      messageId: WEB_USER_MESSAGE_ID,
      isPrivate: true,
    }, { fromQueue: input.fromQueue })
    const draft = pendingSupport.get(chatId)
    if (draft && draftCardId) webSupportCards.set(chatId, { draft, card: `${input.conversationId}:${draftCardId}` })
    const request = requestFlow.draftFor(chatId)
    if (request && requestCardId) webRequestCards.set(chatId, { draft: request, card: `${input.conversationId}:${requestCardId}` })
    await Promise.all(turns)
    return { handled, clearSession: false }
  } finally {
    webCommands.delete(adapter)
  }
}

/**
 * Put text (and any [[file:]] it carries) into a chat from outside a chat
 * turn: the voice handoff, a Shortcut answer that outran the phone. Null
 * until createBot has run, and callers treat that as "nowhere to send it".
 */
let boundAdapter: PlatformAdapter | null = null

export async function deliverToChat(chatId: string, text: string): Promise<boolean> {
  if (!boundAdapter) return false
  await sendTextWithFiles(boundAdapter, chatId, text)
  return true
}

// --- Command handlers ---

async function handleScheduleCommand(adapter: PlatformAdapter, chatId: string, text: string): Promise<void> {
  const parts = text.trim().split(/\s+/)
  const subcmd = parts[1]?.toLowerCase()

  if (!subcmd || subcmd === 'list') {
    const tasks = getAllTasks()
    if (tasks.length === 0) {
      await adapter.sendMessage(chatId, 'No scheduled tasks.')
      return
    }
    const lines = tasks.map((t) => {
      const label = t.name ?? t.prompt.slice(0, 60)
      const mode = t.delivery_mode === 'silent' ? ' [silent]' : ''
      const role = t.role ? ` | Role: ${t.role}` : ''
      const project = getProject(t.chat_id, t.project_id)
      return `[${t.status}${mode}] ${t.id}: ${label}\nSchedule: ${t.schedule} | Next: ${new Date(t.next_run * 1000).toLocaleString()}${role}${project ? ` | Project: ${project.name}` : ''}`
    })
    await adapter.sendMessage(chatId, lines.join('\n\n'))
    return
  }

  if (subcmd === 'create') {
    const match = text.match(/create\s+"([^"]+)"\s+"([^"]+)"/)
    if (!match) {
      await adapter.sendMessage(chatId, 'Usage: /schedule create "prompt" "cron" [--name "name"] [--silent] [--role <role>]')
      return
    }
    const [, prompt, cron] = match
    const roleArg = text.match(/--role\s+([A-Za-z0-9_-]+)/)?.[1] ?? null
    if (roleArg && !loadRoles(ROLES_FILE).has(roleArg)) {
      await adapter.sendMessage(chatId, `No role called ${roleArg}. /schedule roles lists them.`)
      return
    }
    try {
      CronExpressionParser.parse(cron)
    } catch {
      await adapter.sendMessage(chatId, `Invalid cron expression: ${cron}`)
      return
    }
    const nameMatch = text.match(/--name\s+"([^"]+)"/)
    const name = nameMatch?.[1] ?? null
    const isSilent = text.includes('--silent')
    const deliveryMode = isSilent ? 'silent' as const : 'announce' as const

    const id = randomUUID().slice(0, 8)
    const env = (await import('./env.js')).readEnvFile()
    const tz = env['TIMEZONE'] ?? 'America/New_York'
    const nextRun = computeNextRun(cron, tz)
    createTask(id, chatId, prompt, cron, nextRun, name ?? undefined, deliveryMode, tz, false, roleArg === 'full' ? null : roleArg, commandProject(adapter, chatId)?.id ?? null)
    await adapter.sendMessage(
      chatId,
      `Task created: ${id}${name ? ` (${name})` : ''}\nMode: ${deliveryMode}\nSchedule: ${cron}\nNext run: ${new Date(nextRun * 1000).toLocaleString()}${roleArg && roleArg !== 'full' ? `\nRole: ${roleArg}` : ''}`
    )
    return
  }

  if (subcmd === 'roles') {
    const roles = [...loadRoles(ROLES_FILE).values()]
    await adapter.sendMessage(chatId, [
      'Roles limit what an unattended scheduled job may do (chat is not affected):',
      ...roles.map((r) => `- ${r.id}: ${r.summary}`),
      '',
      'Set one with /schedule role <id> <role>, or /schedule role <id> none for every tool. Add your own in roles.json.',
    ].join('\n'))
    return
  }

  if (subcmd === 'role') {
    const id = parts[2]
    const role = parts[3]
    if (!id || !role) { await adapter.sendMessage(chatId, 'Usage: /schedule role <id> <role|none>. /schedule roles lists them.'); return }
    const clear = role === 'none' || role === 'full'
    if (!clear && !loadRoles(ROLES_FILE).has(role)) { await adapter.sendMessage(chatId, `No role called ${role}. /schedule roles lists them.`); return }
    const ok = setTaskRole(id, clear ? null : role)
    await adapter.sendMessage(chatId, !ok ? `Task ${id} not found.` : clear ? `Task ${id} now runs with every tool.` : `Task ${id} now runs with the ${role} role.`)
    return
  }

  if (subcmd === 'delete') {
    const id = parts[2]
    if (!id) { await adapter.sendMessage(chatId, 'Usage: /schedule delete <id>'); return }
    // Deleting a task also stops a run of it in flight or waiting to retry (card #232).
    const { stopped, retriesCleared } = cancelScheduledTask(id)
    const alsoStopped = stopped.length || retriesCleared.length ? ' Its run in progress was stopped too.' : ''
    await adapter.sendMessage(chatId, deleteTask(id) ? `Task ${id} deleted.${alsoStopped}` : `Task ${id} not found.`)
    return
  }

  if (subcmd === 'cancel') {
    const id = parts[2]
    if (!id) { await adapter.sendMessage(chatId, 'Usage: /schedule cancel <id>\nStops a run in progress (or a pending retry). The schedule itself stays active.'); return }
    const { stopped, retriesCleared, pausedOneShots } = cancelScheduledTask(id)
    const pausedNote = pausedOneShots.length ? ` It's a one-shot, so it's paused: /schedule resume ${id} or /schedule delete ${id}.` : ''
    if (stopped.length) {
      await adapter.sendMessage(chatId, `Stopping: ${stopped[0]}.${pausedNote}`)
    } else if (retriesCleared.length) {
      await adapter.sendMessage(chatId, `Cleared the pending retry for ${retriesCleared[0]}.${pausedNote}`)
    } else {
      await adapter.sendMessage(chatId, `Task ${id} isn't running.`)
    }
    return
  }

  if (subcmd === 'pause') {
    const id = parts[2]
    if (!id) { await adapter.sendMessage(chatId, 'Usage: /schedule pause <id>'); return }
    // A paused job's tool calls are already refused (#230); stop the run too.
    const { stopped } = cancelScheduledTask(id)
    const alsoStopped = stopped.length ? ' Its run in progress was stopped.' : ''
    await adapter.sendMessage(chatId, pauseTask(id) ? `Task ${id} paused.${alsoStopped}` : `Task ${id} not found.`)
    return
  }

  if (subcmd === 'resume') {
    const id = parts[2]
    if (!id) { await adapter.sendMessage(chatId, 'Usage: /schedule resume <id>'); return }
    const tasks = getAllTasks()
    const task = tasks.find((t) => t.id === id)
    if (!task) { await adapter.sendMessage(chatId, `Task ${id} not found.`); return }
    const nextRun = computeNextRun(task.schedule)
    if (resumeTask(id, nextRun)) {
      await adapter.sendMessage(chatId, `Task ${id} resumed. Next run: ${new Date(nextRun * 1000).toLocaleString()}`)
    } else {
      await adapter.sendMessage(chatId, `Failed to resume task ${id}.`)
    }
    return
  }

  await adapter.sendMessage(chatId, 'Unknown schedule command. Use: list, create, cancel, delete, pause, resume, role, roles')
}

/** Card #278: under egress enforce the browser tools never attach to a Chrome on :9222. */
export const EGRESS_BROWSER_NOTE = 'Egress is enforced on this machine, so your assistant will not drive this Chrome: it runs outside the list of sites your assistant may reach. Browser tasks use their own browser, which keeps to that list.'

async function handleBrowserCommand(adapter: PlatformAdapter, chatId: string, text: string): Promise<void> {
  const parts = text.trim().split(/\s+/)
  const subcmd = parts[1]?.toLowerCase()

  if (!subcmd || subcmd === 'status') {
    const status = await getBrowserStatus()
    await adapter.sendMessage(chatId, status)
    return
  }

  if (subcmd === 'start') {
    const already = await isCdpAvailable()
    if (already) {
      await adapter.sendMessage(chatId, 'Chrome CDP is already running on port 9222.')
      return
    }
    const useDefault = text.includes('--default')
    const launched = launchChrome({ useDefaultProfile: useDefault })
    if (!launched.ok && launched.error) {
      await adapter.sendMessage(chatId, launched.error)
    } else if (launched.ok) {
      const mode = useDefault ? 'default profile (your logins)' : 'isolated profile'
      await adapter.sendMessage(chatId, `Chrome launched with CDP on port 9222 (${mode}).${EGRESS === 'enforce' ? `\n${EGRESS_BROWSER_NOTE}` : ''}`)
    } else {
      await adapter.sendMessage(chatId, 'Failed to launch Chrome. Check logs.')
    }
    return
  }

  if (subcmd === 'stop') {
    const stopped = stopChrome()
    await adapter.sendMessage(chatId, stopped ? 'Chrome CDP stopped.' : 'No Chrome CDP instance found to stop.')
    return
  }

  await adapter.sendMessage(chatId, 'Usage: /browser [start|stop|status]\n  --default: use your real Chrome profile')
}

/**
 * Send a body of text that may be longer than the platform allows.
 *
 * handleMessage does this inline for an agent reply. Anything else that can
 * produce a long body needs it too: a platform does not truncate an oversized
 * message, it rejects the send, so the user gets nothing at all. /audit digest
 * quotes up to 60 turns and lands near 11,000 characters on a busy box,
 * against Telegram's 4096 and Teams' 8000.
 */
export async function deliverText(
  adapter: PlatformAdapter,
  chatId: string,
  body: string
): Promise<void> {
  for (const chunk of adapter.splitMessage(adapter.formatText(body))) {
    await adapter.sendMessage(chatId, chunk)
  }
}

/**
 * Send a fixed-width block as code, in pieces that each stand on their own.
 *
 * Fencing first and splitting afterwards is the obvious order and the wrong
 * one: the opening fence lands in the first chunk and the closing fence in the
 * last, so every chunk in between renders as prose or as literal backticks.
 * So the body is split first, on a budget that leaves room for the fence, and
 * each piece is wrapped on its own.
 */
export async function deliverFenced(
  adapter: PlatformAdapter,
  chatId: string,
  body: string
): Promise<void> {
  const FENCE_OVERHEAD = 8 // ```\n ... \n```
  const budget = Math.max(1, adapter.maxMessageLength - FENCE_OVERHEAD)
  for (let i = 0; i < body.length; i += budget) {
    await adapter.sendMessage(chatId, `\`\`\`\n${body.slice(i, i + budget)}\n\`\`\``)
  }
}

/**
 * `/audit` reviews how this chat has actually been using its assistant.
 *
 * The numbers come from the box's own records (src/audit/digest.ts) and the
 * reading of them comes from the assistant. Feeding it through handleMessage
 * rather than runAgent buys streaming, formatting and message splitting for
 * free; skipMemory keeps the audit out of the record it audits.
 *
 * `/audit digest` prints the raw facts with no model in the loop, which is the
 * only way for an owner to check that the report was not embroidered.
 */
async function handleAuditCommand(
  adapter: PlatformAdapter,
  chatId: string,
  text: string
): Promise<void> {
  const args = text.split(/\s+/).slice(1).map((w) => w.toLowerCase())

  if (args[0] === 'monthly') {
    const deps = auditScheduleDeps()
    if (args[1] === 'on' || args[1] === 'off') {
      const result = setAuditSchedule(chatId, args[1] === 'on', deps)
      const replies: Record<string, string> = {
        created: `Monthly audit scheduled: ${AUDIT_SCHEDULE} (9am on the 1st). Send /audit any time for one now.`,
        exists: 'The monthly audit is already scheduled.',
        removed: 'Monthly audit turned off. /audit still works on demand.',
        absent: 'The monthly audit was not scheduled.',
      }
      await adapter.sendMessage(chatId, replies[result] ?? result)
      return
    }
    const existing = findAuditTask(chatId, deps)
    await adapter.sendMessage(
      chatId,
      existing
        ? `Monthly audit is on (${existing.schedule}). Send /audit monthly off to stop it.`
        : 'Monthly audit is off. Send /audit monthly on to schedule it for the 1st of each month.'
    )
    return
  }

  if (args.length > 0 && args[0] !== 'digest') {
    await adapter.sendMessage(chatId, 'Usage: /audit, /audit digest (raw numbers), /audit monthly on|off')
    return
  }

  let digest
  try {
    digest = collectAudit(chatId, defaultAuditIO())
  } catch (err) {
    logger.error({ err, chatId }, 'Audit digest failed')
    await adapter.sendMessage(chatId, 'Could not read the usage records for this chat.')
    return
  }

  if (args[0] === 'digest') {
    // Fenced: the digest is a fixed-width block whose columns and indentation
    // are the point. Every adapter turns a fence into its own monospace form
    // (Teams leaves it alone, Telegram makes it a pre block), and without one
    // Teams collapses the single newlines into a paragraph.
    await deliverFenced(adapter, chatId, renderDigest(digest))
    return
  }

  await handleMessage(adapter, chatId, buildAuditPrompt(digest), false, { skipMemory: true })
}

/**
 * `/voice ui` mints this chat's own link to the voice page. The operator never
 * handles it: previously the only way in was HTTP_BEARER_TOKEN pasted into a
 * URL, which meant whoever set the box up held a working key to every user's
 * assistant. See src/voice-links.ts.
 */
async function handleVoiceUiCommand(
  adapter: PlatformAdapter,
  chatId: string,
  action: string | undefined
): Promise<void> {
  if (action === 'revoke') {
    const n = revokeVoiceLinks(chatId)
    await adapter.sendMessage(
      chatId,
      n > 0
        ? 'Voice link revoked, and any browser signed in with it is signed out.'
        : 'No active voice link to revoke.'
    )
    return
  }
  if (action) {
    await adapter.sendMessage(chatId, 'Usage: /voice ui, or /voice ui revoke')
    return
  }
  if (!PUBLIC_HOSTNAME) {
    await adapter.sendMessage(
      chatId,
      [
        'This box has no public address, so there is no voice page to link to.',
        '',
        ...enableTeamsHint('--voice'),
        'then restart the service.',
      ].join('\n')
    )
    return
  }
  const link = mintVoiceLink(chatId)
  const parts = [voiceLinkMessage(voiceLinkUrl(PUBLIC_HOSTNAME, link.token), link.expiresAt)]
  if (!voiceCapabilities().stt) {
    parts.push('', 'Heads up: speech-to-text is off (no OPENAI_API_KEY), so the page will only accept typed input.')
  }
  await adapter.sendMessage(chatId, parts.join('\n'))
}

/**
 * `/app` mints a one-time sign-in link to the web app; `/app signout` signs
 * every browser out. Access is already gated above (accessFor), so only an
 * allowed chat gets here. See src/web/sessions.ts.
 */
async function handleAppCommand(
  adapter: PlatformAdapter,
  chatId: string,
  action: string | undefined,
  isPrivate: boolean | undefined
): Promise<void> {
  // Private chats only, signout included, for the same reason as /shortcut:
  // in a group whoever opened the link first would hold a session as that
  // chat, it would outlive their membership, and any member could sign
  // everyone else out. Unknown counts as a group.
  if (isPrivate !== true) {
    await adapter.sendMessage(chatId, 'Sign-in links are only handed out in a one-to-one chat with me. Send /app there.')
    return
  }
  if (action === 'signout') {
    const n = revokeAllWebSessions(chatId)
    await adapter.sendMessage(
      chatId,
      n > 0
        ? `Signed out ${n} browser${n === 1 ? '' : 's'} of the web app.`
        : 'No browsers are signed in to the web app.'
    )
    return
  }
  if (action) {
    await adapter.sendMessage(chatId, 'Usage: /app (sign-in link), or /app signout')
    return
  }
  const link = mintWebLink(chatId)
  const url = webAppUrl(link.token)
  if (!url) {
    await adapter.sendMessage(
      chatId,
      [
        'This box has no public address and I could not find one on your network, so there is no web app to link to.',
        '',
        ...enableTeamsHint('--web'),
        'then restart the service. (Re-running it without --voice or --web removes those pages, so pass every flag the box needs.)',
      ].join('\n')
    )
    return
  }
  const lines = [`Here is your sign-in link for the web app. It works once and expires in 15 minutes:\n${url}`]
  if (!PUBLIC_HOSTNAME) lines.push('', 'This box has no public address, so the link only works on the same Wi-Fi as the box.')
  await adapter.sendMessage(chatId, lines.join('\n'))
}

/** An owner file from the install root, or null. Never throws: a missing file just means no name. */
function readIfExists(file: string): string | null {
  try {
    return readFileSync(resolve(PROJECT_ROOT, file), 'utf-8')
  } catch {
    return null
  }
}

/**
 * `/shortcut` mints this chat's Apple Shortcuts key and explains how to use
 * it. See src/shortcut-tokens.ts for why it does not expire.
 */
async function handleShortcutCommand(
  adapter: PlatformAdapter,
  chatId: string,
  text: string,
  isPrivate: boolean | undefined
): Promise<void> {
  // Private chats only, status and revoke included. In a group the key would
  // be posted where every member can read it and use it as that chat, and any
  // member could replace or revoke it. Unknown counts as a group.
  if (isPrivate !== true) {
    await adapter.sendMessage(chatId, 'Shortcut keys are only handed out in a one-to-one chat with me. Send /shortcut there.')
    return
  }
  const action = text.trim().split(/\s+/)[1]?.toLowerCase()
  if (action === 'revoke') {
    await adapter.sendMessage(
      chatId,
      revokeShortcutToken(chatId) ? 'Shortcut key revoked. Any shortcut using it stops working now.' : 'No shortcut key to revoke.'
    )
    return
  }
  if (action === 'status') {
    await adapter.sendMessage(chatId, describeShortcutKey(shortcutTokenInfo(chatId), Date.now(), installTimezone()))
    return
  }
  if (action) {
    await adapter.sendMessage(chatId, 'Usage: /shortcut (set up), /shortcut status, /shortcut revoke')
    return
  }
  const target = shortcutUrl(PUBLIC_HOSTNAME, HTTP_PORT)
  if (!target) {
    await adapter.sendMessage(chatId, 'I could not find an address a phone could reach me on, so there is nothing to point a shortcut at yet.')
    return
  }
  const token = mintShortcutToken(chatId)
  // The file first, so "the file above" is true. A platform that cannot send
  // it still gets a working setup: the message falls back to building it by
  // hand.
  //
  // Named after this assistant ("Ask Joy"), not the product. The iPhone takes
  // the shortcut's name from the file name, so the template is copied under
  // the right name rather than re-signed, which only a Mac can do.
  const name = spokenShortcutName(assistantName(readIfExists('PERSONALITY.md'), readIfExists('CLAUDE.md')))
  let sentFile = false
  const template = resolve(PROJECT_ROOT, SHORTCUT_TEMPLATE)
  if (existsSync(template)) {
    try {
      const named = resolve(UPLOADS_DIR, shortcutFileName(name))
      copyFileSync(template, named)
      await adapter.sendFile(chatId, named, 'document')
      sentFile = true
    } catch (err) {
      logger.warn({ err }, 'could not send the shortcut file; sending by-hand steps')
    }
  }
  await adapter.sendMessage(chatId, shortcutSetupMessage(target.reach, SHORTCUT_WAIT_SECONDS, sentFile, name))
  await adapter.sendMessage(chatId, target.url)
  // As code: base64url has underscores, and Teams renders every message as
  // Markdown, so a bare key could come out italicised with characters missing.
  await adapter.sendMessage(chatId, adapter.formatText('`Bearer ' + token + '`'), { parseMode: 'html' })
}

async function handleSkillCommand(adapter: PlatformAdapter, chatId: string, text: string): Promise<void> {
  const parts = text.trim().split(/\s+/)
  const subcmd = parts[1]?.toLowerCase()

  if (!subcmd || subcmd === 'list') {
    const skills = getSkills()
    if (skills.length === 0) {
      await adapter.sendMessage(chatId, 'No skills installed.\nDrop folders into skills/')
      return
    }
    const lines = skills.map(s => {
      const status = s.manifest.enabled ? '\u2713' : '\u2717'
      const triggers = s.manifest.triggers.slice(0, 5).join(', ')
      return `${status} ${s.manifest.name} (${s.manifest.id})\n  Triggers: ${triggers}\n  Priority: ${s.manifest.priority ?? 50}`
    })
    await adapter.sendMessage(chatId, lines.join('\n\n'))
    return
  }

  if (subcmd === 'enable' || subcmd === 'disable') {
    const id = parts[2]
    if (!id) {
      await adapter.sendMessage(chatId, `Usage: /skill ${subcmd} <id>`)
      return
    }
    const ok = setSkillEnabled(id, subcmd === 'enable')
    await adapter.sendMessage(chatId, ok ? `Skill ${id} ${subcmd}d.` : `Skill ${id} not found.`)
    return
  }

  if (subcmd === 'reload') {
    const skills = reloadSkills()
    await adapter.sendMessage(chatId, `Reloaded ${skills.length} skill(s).`)
    return
  }

  await adapter.sendMessage(chatId, 'Usage: /skill [list|enable|disable|reload]')
}

/**
 * A chat that lost access (lowered, authorized again, removed) keeps nothing it
 * had with more: no session that read private files, no web or voice way in, no
 * half-finished owner flow, and nothing still running, since a run keeps the
 * tools it started with.
 */
function takeBackAccess(chatId: string): string {
  let pausedOneShots: string[] = []
  // What is running stops first, and one step failing never skips the rest.
  const steps: Array<[string, () => unknown]> = [
    ['turn', () => turnQueue.cancel(chatId)],
    // The waiting web messages first, or stopping the running one starts the next.
    ['web queue', () => dropQueuedForChat(chatId)],
    ['web turns', () => cancelWebTurnsForChat(chatId)],
    // Scheduled runs too, and an overload retry, which would resume the old session.
    ['scheduled runs', () => { pausedOneShots = cancelScheduledForChat(chatId).pausedOneShots }],
    ['voice runs', () => abortVoiceRuns(chatId)],
    ['voice call', () => cancelLiveForChat(chatId)],
    ['sessions', () => clearChatSessions(chatId)],
    ['web chats', () => clearConversationSessions(chatId)],
    ['web sign-in', () => revokeAllWebSessions(chatId)],
    ['Shortcut key', () => revokeShortcutToken(chatId)],
    ['voice links', () => revokeVoiceLinks(chatId)],
    ['voice sessions', () => revokeVoiceSessions(chatId)],
    ['voice conversations', () => forgetVoiceConversations(chatId)],
    ['secret', () => secretFlow.cancelPending(chatId)],
    ['support', () => { pendingSupport.delete(chatId); awaitingSupportDescription.delete(chatId) }],
    ['request', () => requestFlow.clear(chatId)],
  ]
  const failed: string[] = []
  for (const [name, step] of steps) {
    try {
      step()
    } catch (err) {
      failed.push(name)
      logger.error({ err, chatId, step: name }, 'a chat lost access, but this could not be taken back')
    }
  }
  return (pausedOneShots.length ? ` I stopped a one-time task that was running there and paused it: ${pausedOneShots.join(', ')}. Run it again with /schedule resume <id>.` : '')
    + (failed.length ? ` Some of what it had could not be taken back (${failed.join(', ')}). Restart me to be sure nothing is still running, then do this again.` : '')
}

async function handleAuthorizeCommand(adapter: PlatformAdapter, chatId: string, text: string): Promise<void> {
  if (!isPrimaryChat(chatId)) {
    await adapter.sendMessage(chatId, 'Only the primary chat can manage authorized chats.')
    return
  }

  const parts = text.trim().split(/\s+/)
  const subcmd = parts[1]?.toLowerCase()

  if (!subcmd || subcmd === 'list') {
    const chats = getAuthorizedChats()
    if (chats.length === 0) {
      await adapter.sendMessage(chatId, 'No additional chats authorized. Only the primary chat is active.')
      return
    }
    const lines = chats.map((c) => {
      const label = c.label ? ` (${c.label})` : ''
      return `${c.chat_id}${label} - ${c.access_level === 'full' ? 'full access' : 'limited'} - added ${new Date(c.created_at * 1000).toLocaleDateString()}`
    })
    await adapter.sendMessage(chatId, `Authorized chats:\n${lines.join('\n')}\n\nLimited chats can talk and search the web, but cannot read files, run commands or use mail, calendar or other connections. Change one with /authorize level <chat_id> full|limited.`)
    return
  }

  if (subcmd === 'add') {
    const targetId = parts[2]
    if (!targetId) {
      await adapter.sendMessage(chatId, 'Usage: /authorize add <chat_id> [label]')
      return
    }
    const label = parts.slice(3).join(' ') || null
    if (isPrimaryChat(targetId)) {
      await adapter.sendMessage(chatId, 'The primary chat always has full access.')
      return
    }
    addAuthorizedChat(targetId, label, chatId)
    // Authorizing starts the chat limited, also when it was already there with full access.
    const stopped = takeBackAccess(targetId)
    unauthorizedReplied.delete(targetId)
    await adapter.sendMessage(chatId, `Chat ${targetId} authorized with limited access: it can talk and search the web, but cannot read files, run commands or use your accounts.${label ? ` Label: ${label}` : ''} Give it everything with /authorize level ${targetId} full.${stopped}`)
    return
  }

  if (subcmd === 'level') {
    const targetId = parts[2]
    const level = parts[3]?.toLowerCase()
    if (!targetId || (level !== 'full' && level !== 'limited')) {
      await adapter.sendMessage(chatId, 'Usage: /authorize level <chat_id> full|limited')
      return
    }
    if (targetId === chatId || isPrimaryChat(targetId)) {
      await adapter.sendMessage(chatId, 'The primary chat always has full access.')
      return
    }
    // Nothing to raise, so its conversation stays. Lowering again still runs: that is how a failed step is retried.
    if (level === 'full' && getAuthorizedChatLevel(targetId) === 'full') {
      await adapter.sendMessage(chatId, `Chat ${targetId} already has full access.`)
      return
    }
    const changed = setAuthorizedChatLevel(targetId, level)
    const stopped = changed && level === 'limited' ? takeBackAccess(targetId) : ''
    // Raised: a fresh conversation, since a limited one may be kept where full access cannot resume it.
    if (changed && level === 'full') clearChatSessions(targetId)
    await adapter.sendMessage(chatId, changed
      ? `Chat ${targetId} now has ${level === 'full' ? 'full access' : 'limited access'}.${stopped}`
      : `Chat ${targetId} is not authorized. Add it first with /authorize add ${targetId}.`)
    return
  }

  if (subcmd === 'remove') {
    const targetId = parts[2]
    if (!targetId) {
      await adapter.sendMessage(chatId, 'Usage: /authorize remove <chat_id>')
      return
    }
    if (isPrimaryChat(targetId)) {
      await adapter.sendMessage(chatId, 'The primary chat always has full access.')
      return
    }
    const removed = removeAuthorizedChat(targetId)
    let paused = 0
    // Also when it was already gone, so asking again finishes what failed.
    const stopped = takeBackAccess(targetId)
    // Its scheduled tasks would go on posting there.
    let pauseFailed = false
    try {
      for (const t of getAllTasks()) if (t.chat_id === targetId && t.status === 'active' && pauseTask(t.id)) paused++
    } catch (err) {
      pauseFailed = true
      logger.error({ err, chatId: targetId }, 'could not pause the tasks of a removed chat')
    }
    const tasks = (paused ? ` Paused its ${paused} scheduled task${paused === 1 ? '' : 's'}.` : '')
      + (pauseFailed ? ' Some of its scheduled tasks could not be paused: do this again, or pause them with /schedule pause <id>.' : '')
    await adapter.sendMessage(chatId, removed ? `Chat ${targetId} deauthorized.${tasks}${stopped}` : `Chat ${targetId} was not authorized.${tasks}${stopped}`)
    return
  }

  await adapter.sendMessage(chatId, 'Usage: /authorize [add|remove|list|level]')
}

/**
 * Shared workspaces were removed in 1.96.0 (card #319). The command stays so
 * anyone who types it learns where collaboration went instead of getting
 * silence. Nothing on disk is touched: an old clone under workspaces/ stays
 * until the owner deletes it, and nothing syncs or pushes any more.
 */
export const WORKSPACE_REMOVED_REPLY =
  'Shared workspaces were removed in version 1.96.0. Nothing syncs any more, and any old workspace folder on this computer was left as it was. ' +
  'To work with someone, add both assistants to a shared Slack channel: see docs/SLACK-COLLABORATION.md.'

async function handleWorkspaceCommand(adapter: PlatformAdapter, chatId: string): Promise<void> {
  await adapter.sendMessage(chatId, WORKSPACE_REMOVED_REPLY)
}

// --- Support requests (/support) ---
// A drafted request waits here until the user confirms via the Send / Edit /
// Discard buttons (or types one of those words on platforms without buttons).
// Nothing is ever sent without that explicit confirmation.
const pendingSupport = new Map<string, SupportDraft>()
const SUPPORT_BUTTONS = ['Send', 'Edit', 'Discard']

// Chats where a bare /support (or Edit) is waiting for the problem description.
const awaitingSupportDescription = new Set<string>()

/**
 * True when the support flow owns this text: the description a bare /support
 * (or Edit) waits for, or a typed Send/Edit/Discard on a pending draft.
 */
function supportAnswer(chatId: string, text: string): boolean {
  return (pendingSupport.has(chatId) && /^(send|edit|discard)$/i.test(text))
    || (awaitingSupportDescription.has(chatId) && !text.startsWith('/'))
}

async function draftSupportRequest(
  adapter: PlatformAdapter,
  chatId: string,
  description: string
): Promise<void> {
  awaitingSupportDescription.delete(chatId)
  const diagnostics = collectDiagnostics()
  const draft = buildSupportDraft(description, diagnostics, SUPPORT_EMAIL)
  pendingSupport.set(chatId, draft)

  const preview = formatDraftPreview(draft)
  if (adapter.supportsButtons) {
    await adapter.sendMessage(chatId, preview, { buttons: SUPPORT_BUTTONS })
  } else {
    await adapter.sendMessage(chatId, `${preview}\n\nReply Send, Edit, or Discard.`)
  }
}

async function handleSupportCommand(
  adapter: PlatformAdapter,
  chatId: string,
  text: string
): Promise<void> {
  const description = text.replace(/^\/support\s*/i, '').trim()
  if (!description) {
    pendingSupport.delete(chatId)
    awaitingSupportDescription.add(chatId)
    await adapter.sendMessage(
      chatId,
      "What's going wrong? Describe the problem in your next message and I'll draft a support request.\n(Or skip this step next time with /support <description>.)"
    )
    return
  }
  await draftSupportRequest(adapter, chatId, description)
}

/**
 * Resolve a Send / Edit / Discard action on a pending support draft.
 * Returns false when there is no pending draft or the action is unrelated,
 * so the caller can fall through to normal routing.
 */
async function resolveSupportAction(
  adapter: PlatformAdapter,
  chatId: string,
  action: string
): Promise<boolean> {
  const draft = pendingSupport.get(chatId)
  if (!draft) return false

  const normalized = action.trim().toLowerCase()

  if (normalized === 'send') {
    pendingSupport.delete(chatId)
    const result = await sendSupportEmail(draft)
    if (result.ok) {
      await adapter.sendMessage(chatId, `Support request sent to ${draft.to}.`)
      return true
    }
    // No email connected (or gog missing/failing): keep the request locally.
    try {
      const path = saveSupportRequest(draft)
      await adapter.sendMessage(
        chatId,
        `Couldn't send the email (${result.detail || 'no email account connected'}).\n` +
          `Saved the request to:\n${path}\nSend it manually to ${draft.to} when you can.`
      )
    } catch (err) {
      logger.error({ err }, 'Failed to save support request fallback file')
      await adapter.sendMessage(
        chatId,
        `Couldn't send the email and couldn't save it locally either. Please email ${draft.to} directly.`
      )
    }
    return true
  }

  if (normalized === 'edit') {
    pendingSupport.delete(chatId)
    awaitingSupportDescription.add(chatId)
    await adapter.sendMessage(chatId, 'Draft dropped. Send the revised description as your next message.')
    return true
  }

  if (normalized === 'discard') {
    pendingSupport.delete(chatId)
    await adapter.sendMessage(chatId, 'Support request discarded. Nothing was sent.')
    return true
  }

  return false
}

// Track pending update confirmations
const pendingUpdateConfirm = new Set<string>()

async function handleUpdateCommand(adapter: PlatformAdapter, chatId: string, text: string): Promise<void> {
  const parts = text.trim().split(/\s+/)
  const subcmd = parts[1]?.toLowerCase()

  if (!subcmd || subcmd === 'check') {
    const status = await checkForUpdate(false)
    if (status.error) {
      let errMsg = `Update check failed: ${status.error}`
      if (status.error.includes('404') && !process.env.GITHUB_TOKEN) {
        errMsg += '\n\nThe repo is private. Add GITHUB_TOKEN to your .env (a fine-grained PAT with Contents read access).'
      }
      await adapter.sendMessage(chatId, errMsg)
      return
    }
    if (status.updateAvailable && status.latestVersion) {
      const changelog = await getChangelog(status.latestVersion)
      let msg = `Update available: v${status.currentVersion} -> v${status.latestVersion}`
      if (changelog) {
        msg += `\n\n${changelog.slice(0, 800)}`
      } else {
        msg += `\n\nRelease notes: https://github.com/lefebma/ai-assistant-starter/releases/tag/v${status.latestVersion}`
      }
      msg += '\n\nRun /update apply to install.'
      await adapter.sendMessage(chatId, msg)
    } else if (restartPending()) {
      // "You're on the latest version" is true of the files and false of the
      // process, and the difference is the whole reason the last update has
      // not taken effect.
      await adapter.sendMessage(
        chatId,
        `v${status.currentVersion} is installed, but this process is still running v${getBootVersion()}.\n` +
        'Restart the service to pick it up.'
      )
    } else {
      await adapter.sendMessage(chatId, `You're on the latest version (v${status.currentVersion}).`)
    }
    return
  }

  if (subcmd === 'apply') {
    // Require confirmation for the primary chat, auto-allow for direct re-confirm
    if (!pendingUpdateConfirm.has(chatId)) {
      pendingUpdateConfirm.add(chatId)
      const status = await checkForUpdate(true)
      if (!status.updateAvailable) {
        pendingUpdateConfirm.delete(chatId)
        await adapter.sendMessage(chatId, `Already on latest version (v${status.currentVersion}).`)
        return
      }
      await adapter.sendMessage(
        chatId,
        `This will update the engine from v${status.currentVersion} to v${status.latestVersion}.\n` +
        'Your .env, CLAUDE.md, PERSONALITY.md, skills, and data are preserved.\n' +
        (canSelfRestart()
          ? 'I restart myself when it is done and go quiet for a minute or so.\n\n'
          : 'The service will need a restart after.\n\n') +
        'Run /update apply again to confirm.'
      )
      // Auto-expire confirmation after 2 minutes
      setTimeout(() => pendingUpdateConfirm.delete(chatId), 120_000)
      return
    }

    pendingUpdateConfirm.delete(chatId)

    // On the locked layout this process cannot write its own code. Ask root to
    // do it; root restarts us and the boot notice reports what happened.
    const locked = onLockedLayout()
    const plan = planUpdateCommand(locked, locked ? readRootUpdateStatus() : null)
    if (plan.kind === 'already_running') {
      await adapter.sendMessage(chatId, plan.reply)
      return
    }
    if (plan.kind === 'ask_root') {
      const latest = (await checkForUpdate(false)).latestVersion ?? ''
      try {
        rememberRestartNotice({ chatId, toVersion: latest })
        requestRootUpdate(STORE_DIR)
      } catch (err) {
        logger.error({ err }, 'Could not write the update request')
        await adapter.sendMessage(chatId, 'I could not ask for the update. Try again in a minute.')
        return
      }
      await adapter.sendMessage(chatId, plan.reply)
      // Root does not restart for `current` or `failed`, so this process is the
      // one still here to report them. After a restart the boot watcher takes
      // over; the notice is cleared before any send, so only one of them speaks.
      void watchRootUpdate({
        patient: true,
        send: async (to, text) => { await adapter.sendMessage(to, text) },
      }).catch((err) => logger.warn({ err }, 'Update watcher failed'))
      return
    }

    await adapter.sendMessage(chatId, 'Downloading and applying update... this may take a minute.')

    const result = await applyUpdate()

    // New files under a running process do nothing until it restarts, and on a
    // hosted box the client has no terminal to do that from. Where a supervisor
    // will bring us back, take the restart rather than leaving an instruction
    // nobody can act on. Where one will not, exiting would end the assistant,
    // so say what has to happen instead.
    if (result.success && canSelfRestart()) {
      // Do not invite a message into the gap. On a webhook platform the process
      // being down is not a delay, it is a lost message: Teams pushes once, the
      // edge answers 502 with nothing behind it, and that turn never happens.
      // So ask them to wait, and speak first when we are back (see index.ts).
      rememberRestartNotice({ chatId, toVersion: result.toVersion })
      await adapter.sendMessage(
        chatId,
        `Updated from v${result.fromVersion} to v${result.toVersion}.\n` +
        'Restarting now. Anything you send in the next minute will not reach me, so hold on and I will tell you when I am back.'
      )
      requestRestart()
      logger.info({ to: result.toVersion }, 'Restarting to activate the update')
      process.kill(process.pid, 'SIGTERM')
      return
    }

    await adapter.sendMessage(chatId, result.message)
    return
  }

  await adapter.sendMessage(chatId, 'Usage: /update [check|apply]')
}

/**
 * Answer a text message without the agent when something other than the
 * agent owns it: a pending /secret capture, the support flow, or a slash
 * command. Returns false when the text is for the agent. Telegram, Teams and
 * the web chat all route through here, so a command works the same on each.
 */
async function routeText(adapter: PlatformAdapter, msg: IncomingMessage, opts: { fromQueue?: boolean } = {}): Promise<boolean> {
  const { chatId, text } = msg
  // `cmd` is the leading word, lowercased; handlers still receive `trimmed`
  // so argument case survives.
  const trimmed = text.trim()
  const cmd = commandWord(trimmed)
  noteOwnerMessage(isPrimaryChat(chatId), trimmed)

  // A pending /secret set owns the next text message: capture it in code,
  // delete it from the chat, never let it near the model. This must run
  // before the busy check and the support flow: the capture touches
  // nothing but the vault. capture() is the single gate (it also owns the
  // expired case, where the late message probably IS a key and still needs
  // deleting). A command other than /secret cancels the capture instead,
  // so stale state can't swallow unrelated commands.
  // A web message that waited in the queue skips both: it was sent before
  // the /secret set, so it is not the key, and it must not cancel the
  // capture the key typed next belongs to (card #250).
  if (!opts.fromQueue) {
    if (!trimmed.startsWith('/')) {
      const captured = await secretFlow.capture(chatId, trimmed)
      if (captured) {
        await sendSecretReply(adapter, chatId, captured.reply, {
          deleteUserMessage: captured.deleteUserMessage,
          messageId: msg.messageId,
        })
        return true
      }
    } else if (cmd !== '/secret' && secretFlow.cancelPending(chatId)) {
      await adapter.sendMessage(chatId, 'Pending /secret set cancelled.')
    }
  }

  // The privacy name finder (card #275) reads only after the secret capture
  // above has had its turn: a key or passphrase must never reach it. Web text
  // comes through here too, so this is its only call.
  noteForFinder(isPrimaryChat(chatId), trimmed)

  // /btw non-abort: read-only commands during active run
  if (isChatBusy(chatId) && isNonAbortMessage(trimmed)) {
    logger.info({ chatId, text: trimmed.slice(0, 40) }, 'Non-abort command during active run')
    await adapter.sendMessage(chatId, 'Agent is busy. That command will work once the current task finishes.')
    return true
  }

  // Support flow: a typed Send/Edit/Discard resolves a pending draft
  // (platforms without buttons), and the message after a bare /support
  // (or Edit) is the problem description. A web message that waited in the
  // queue skips both, as it skips /secret above: it was sent before the
  // draft or the question, so it is not the answer (card #250).
  if (!opts.fromQueue && !isLimitedChat(chatId)) {
    if (pendingSupport.has(chatId) && /^(send|edit|discard)$/i.test(trimmed)) {
      if (await resolveSupportAction(adapter, chatId, trimmed)) return true
    }
    if (awaitingSupportDescription.has(chatId) && !trimmed.startsWith('/')) {
      await draftSupportRequest(adapter, chatId, trimmed)
      return true
    }
    // The same for /request (card #240): a typed Send/Edit/Cancel, or the
    // request a bare /request (or Edit) is waiting for.
    if (requestFlow.owns(chatId, trimmed, !adapter.supportsButtons)) {
      const r = !adapter.supportsButtons && requestFlow.hasDraft(chatId) && /^(send|edit|cancel)$/i.test(trimmed)
        ? await requestFlow.resolve(chatId, trimmed)
        : await requestFlow.answer(chatId, trimmed)
      if (r) {
        await sendRequestReply(adapter, chatId, r)
        return true
      }
    }
  }

  // Command routing. The log line is the only trace a command leaves at
  // info level (agent-bound messages log "Processing message" instead);
  // without it a handled command is indistinguishable from a dropped one.
  if (trimmed.startsWith('/')) {
    logger.info({ chatId, command: cmd }, 'Handling command')
  }
  // A limited chat (card #293) gets only the commands in LIMITED_CHAT_COMMANDS.
  if (isLimitedChat(chatId) && trimmed.startsWith('/') && !LIMITED_CHAT_COMMANDS.has(cmd)) {
    logger.info({ chatId, command: cmd }, 'Refused a command in a limited chat')
    await adapter.sendMessage(chatId, 'This chat has limited access and cannot do that. Only the owner can, from their own chat.')
    return true
  }
  if (cmd === '/start') {
    await adapter.sendMessage(chatId, 'AI Assistant is running. Send me anything and I\'ll process it with Claude Code.')
    return true
  }
  if (cmd === '/chatid') {
    await adapter.sendMessage(chatId, `Your chat ID is: ${chatId}`)
    return true
  }
  if (cmd === '/newchat' || cmd === '/forget') {
    clearSession(commandScope(adapter, chatId))
    reloadSkills()
    contextEngine.invalidateCaches()
    pendingSupport.delete(chatId)
    awaitingSupportDescription.delete(chatId)
    requestFlow.clear(chatId)
    await adapter.sendMessage(chatId, 'Session cleared. Starting fresh.')
    return true
  }
  if (cmd === '/model') {
    await handleModelCommand(adapter, chatId, trimmed.slice(cmd.length).trim())
    return true
  }
  if (cmd === '/effort') {
    await handleEffortCommand(adapter, chatId, trimmed.slice(cmd.length).trim())
    return true
  }
  if (cmd === '/private') {
    const arg = trimmed.slice(cmd.length).trim()
    logger.info({ chatId, sub: arg.split(/\s+/)[0] || 'status' }, 'Handling /private')
    await adapter.sendMessage(chatId, privacyCommand({ chatId, primary: isPrimaryChat(chatId) }, arg))
    return true
  }
  if (cmd === '/voice') {
    if (isManagedAi()) {
      await adapter.sendMessage(chatId, VOICE_OFF_REPLY)
      return true
    }
    const sub = trimmed.split(/\s+/).slice(1).map((w) => w.toLowerCase())
    if (sub[0] === 'ui') {
      await handleVoiceUiCommand(adapter, chatId, sub[1])
      return true
    }
    if (sub.length > 0) {
      await adapter.sendMessage(chatId, 'Usage: /voice (toggle voice replies), /voice ui (link to the voice chat page), /voice ui revoke')
      return true
    }
    if (voiceModeChats.has(chatId)) {
      voiceModeChats.delete(chatId)
      await adapter.sendMessage(chatId, 'Voice replies disabled.')
    } else {
      if (!voiceCapabilities().tts) {
        await adapter.sendMessage(chatId, 'TTS not configured. Set OPENAI_API_KEY in .env')
        return true
      }
      voiceModeChats.add(chatId)
      await adapter.sendMessage(chatId, 'Voice replies enabled. Send /voice again to disable.')
    }
    return true
  }
  if (cmd === '/app') {
    await handleAppCommand(adapter, chatId, trimmed.split(/\s+/)[1]?.toLowerCase(), msg.isPrivate)
    return true
  }
  if (cmd === '/shortcut') {
    await handleShortcutCommand(adapter, chatId, trimmed, msg.isPrivate)
    return true
  }
  if (cmd === '/guard') {
    // The owner's view of the tool guard log (card #194). Commands in it are
    // redacted, but they are still the assistant's work, so primary chat only.
    if (!isPrimaryChat(chatId)) {
      await adapter.sendMessage(chatId, 'The tool guard report is only available in the owner\'s chat.')
      return true
    }
    const parts = trimmed.split(/\s+/)
    if ((parts[1] ?? '').toLowerCase() === 'resume') {
      // Lift a chat the guard restricted or stopped (card #318). Lists first;
      // only an id or `all` resumes.
      const log = readGuardLog(guardLogPath(STORE_DIR), Date.now() - 7 * 86_400_000)
      const text = guardResumeCommand(parts.slice(2).join(' '), {
        held: heldAcrossGuards,
        resume: (session) => resumeAcrossGuards(session, `owner (chat ${chatId})`),
        recent: (session) => log.filter((e) => e.session === session),
        describe: (session) => {
          const o = findSessionOwner(session)
          if (!o) return 'a scheduled job or an earlier conversation'
          if (o.kind === 'web') return `web chat "${o.title || 'New chat'}"`
          return isPrimaryChat(o.chatId) ? 'your chat' : `chat ${o.label ?? o.chatId}`
        },
      })
      await adapter.sendMessage(chatId, text)
      return true
    }
    const days = Math.min(90, Math.max(1, parseInt(trimmed.split(/\s+/)[2] ?? '7', 10) || 7))
    const since = Date.now() - days * 86_400_000
    const entries = readGuardLog(guardLogPath(STORE_DIR), since)
    // Role refusals (card #195) share the JSONL shape and the `at` field.
    const refused = readGuardLog(roleLogPath(STORE_DIR), since) as unknown as RoleLogEntry[]
    await adapter.sendMessage(chatId, [formatGuardReport(entries, parseGuardMode(TOOL_GUARD), days), formatRoleReport(refused)].filter(Boolean).join('\n\n'))
    return true
  }
  if (cmd === '/tips') {
    await handleTipsCommand(adapter, chatId, trimmed.slice(cmd.length).trim())
    return true
  }
  if (cmd === '/holiday') {
    await adapter.sendMessage(chatId, holidayCommand(trimmed.slice(cmd.length).trim(), holidayContext(chatId)))
    return true
  }
  if (cmd === '/egress') {
    await adapter.sendMessage(chatId, await egressCommand(isPrimaryChat(chatId), EGRESS === 'enforce', trimmed.slice(cmd.length).trim(), `chat:${chatId}`, siteApprovalDeps))
    return true
  }
  if (cmd === '/export') {
    // The zip is downloaded in the web app (it needs the web session), never sent to a chat.
    await adapter.sendMessage(
      chatId,
      isPrimaryChat(chatId)
        ? 'To export your chats, memories, goals and pinned decisions, open the web app (send /app for a sign-in link), then Settings > Export > Download export. Nothing is sent here.'
        : 'Export is only available from the main chat.',
    )
    return true
  }
  if (cmd === '/decide' || cmd === '/decisions') {
    await adapter.sendMessage(chatId, decisionCommand(commandScope(adapter, chatId), cmd, trimmed.slice(cmd.length).trim()))
    return true
  }
  if (cmd === '/project') {
    const text = projectCommand(
      { chatId, current: commandProject(adapter, chatId), web: webCommands.has(adapter), remove: (id) => removeProject(chatId, id) },
      trimmed.slice(cmd.length).trim(),
    )
    await adapter.sendMessage(chatId, text)
    return true
  }
  if (cmd === '/memory') {
    const memories = getMemoriesForChat(commandScope(adapter, chatId), 10)
    if (memories.length === 0) {
      await adapter.sendMessage(chatId, 'No memories stored yet.')
    } else {
      // One bullet per memory. A bare newline is a soft break in Teams, so the
      // old one-line-per-row layout ran every row into the next. Content is
      // flattened to one line (a newline or stray backtick inside it would
      // otherwise split the bullet or open a code span) and cut on a word.
      const lines = memories.map((m) => {
        const flat = m.content.replace(/`/g, "'").replace(/\s+/g, ' ').trim()
        const text = flat.length > 100 ? `${flat.slice(0, 100).replace(/\s+\S*$/, '')}...` : flat
        return `- **${m.sector}** (${m.salience.toFixed(2)}): ${text}`
      })
      await adapter.sendMessage(chatId, `**Recent memories**\n\n${lines.join('\n')}`)
    }
    return true
  }
  if (cmd === '/schedule') {
    await handleScheduleCommand(adapter, chatId, trimmed)
    return true
  }
  if (cmd === '/dashboard') {
    const dashSubcmd = trimmed.split(/\s+/)[1]?.toLowerCase()
    const plist = resolve(homedir(), 'Library/LaunchAgents/com.ai-assistant.dashboard.plist')
    if (dashSubcmd === 'start') {
      try {
        execFileSync('launchctl', ['load', plist], { stdio: 'ignore' })
        await adapter.sendMessage(chatId, 'Dashboard data API started on port 3002.')
      } catch {
        await adapter.sendMessage(chatId, 'Failed to start dashboard. Check the plist exists.')
      }
    } else if (dashSubcmd === 'stop') {
      try {
        execFileSync('launchctl', ['unload', plist], { stdio: 'ignore' })
        await adapter.sendMessage(chatId, 'Dashboard service stopped.')
      } catch {
        await adapter.sendMessage(chatId, 'Failed to stop dashboard.')
      }
    } else {
      await adapter.sendMessage(chatId, 'Dashboard: /dashboard start, /dashboard stop')
    }
    return true
  }
  if (cmd === '/browser') {
    await handleBrowserCommand(adapter, chatId, trimmed)
    return true
  }
  // /cancel: stop this chat's running turn, drop its queued messages, and stop
  // the scheduled runs and pending retries that deliver here (card #232).
  // Everything in the chat stops, so the messages waiting in its web
  // conversations are dropped too (card #250; the web Stop button keeps them).
  // A voice call of this chat ends too, with the lookups it handed off.
  if (cmd === '/cancel') {
    const own = turnQueue.cancel(chatId)
    // A store error here must not stop the rest of the kill switch.
    let webWaiting = 0
    try {
      webWaiting = dropQueuedForChat(chatId)
    } catch (err) {
      logger.error({ err, chatId }, '/cancel could not drop the web queue')
    }
    const web = cancelWebTurnsForChat(chatId)
    const turns = { stoppedActive: own.stoppedActive || web.stoppedActive, droppedQueued: own.droppedQueued + web.droppedQueued + webWaiting }
    const scheduled = cancelScheduledForChat(chatId)
    let voice = { calls: 0, runs: 0 }
    try {
      voice = cancelVoiceForChat(chatId)
    } catch (err) {
      logger.error({ err, chatId }, '/cancel could not end the voice call')
    }
    await adapter.sendMessage(chatId, describeCancel(turns, scheduled, voice))
    return true
  }

  if (cmd === '/steer') {
    const steerText = trimmed.replace(/^\/steer\s*/i, '').trim()
    if (!steerText) {
      await adapter.sendMessage(chatId, 'Usage: /steer <message>\nInjects a steering message into the currently running agent.')
      return true
    }
    steerAgent(steerText, resolveTurnRuntime('chat', getChatModel(chatId)).id)
    await adapter.sendMessage(chatId, `Steer queued: "${steerText.slice(0, 80)}${steerText.length > 80 ? '...' : ''}"`)
    return true
  }
  if (cmd === '/skill') {
    await handleSkillCommand(adapter, chatId, trimmed)
    return true
  }
  if (cmd === '/secret') {
    if (!isPrimaryChat(chatId)) {
      // An inline `/secret set NAME value` from a non-primary chat still
      // holds a key, so delete it even though the command is refused.
      await sendSecretReply(adapter, chatId, 'Only the primary chat can manage secrets.', {
        deleteUserMessage: trimmed.split(/\s+/).length > 3,
        messageId: msg.messageId,
      })
      return true
    }
    const outcome = await secretFlow.handleCommand(chatId, trimmed)
    await sendSecretReply(adapter, chatId, outcome.reply, {
      deleteUserMessage: outcome.deleteUserMessage,
      messageId: msg.messageId,
    })
    return true
  }
  if (cmd === '/connect') {
    // Handled in code, never by the model: the reply holds a sign-in link.
    if (!isPrimaryChat(chatId)) {
      await adapter.sendMessage(chatId, 'Only the primary chat can connect accounts.')
      return true
    }
    const f = getConnectFlow()
    const out = f ? await f.handleCommandAsync(chatId, trimmed) : { reply: 'Account sign-in is not set up on this box yet.' }
    await adapter.sendMessage(chatId, out.reply)
    return true
  }
  if (cmd === '/authorize') {
    await handleAuthorizeCommand(adapter, chatId, trimmed)
    return true
  }
  if (cmd === '/workspace') {
    await handleWorkspaceCommand(adapter, chatId)
    return true
  }
  if (cmd === '/support') {
    requestFlow.clear(chatId)
    await handleSupportCommand(adapter, chatId, trimmed)
    return true
  }
  if (cmd === '/request') {
    // One draft per chat: a request replaces a support draft in progress.
    pendingSupport.delete(chatId)
    awaitingSupportDescription.delete(chatId)
    await sendRequestReply(adapter, chatId, await requestFlow.command(chatId, trimmed))
    return true
  }
  if (cmd === '/version') {
    // Report what is running, not what is on disk. Those differ for exactly
    // as long as an applied update waits for a restart, which is the window
    // where someone is most likely to be asking.
    const reply = restartPending()
      ? `AI Assistant v${getBootVersion()} (running)\n` +
        `v${getCurrentVersion()} is installed and starts on the next restart.`
      : `AI Assistant v${getBootVersion()}`
    await adapter.sendMessage(chatId, reply)
    return true
  }
  if (cmd === '/update') {
    await handleUpdateCommand(adapter, chatId, trimmed)
    return true
  }
  if (cmd === '/audit') {
    await handleAuditCommand(adapter, chatId, trimmed)
    return true
  }
  if (cmd === '/help') {
    await adapter.sendMessage(chatId, buildHelpText())
    return true
  }

  return false
}

/** The command menu: Telegram's native menu and the web chat's suggestions. */
export const COMMAND_MENU: Array<{ command: string; description: string }> = [
  { command: 'newchat', description: 'Clear session, start fresh' },
  { command: 'model', description: 'Pick the AI model for this chat' },
  { command: 'effort', description: 'Set how hard I think before answering' },
  { command: 'private', description: 'Keep client names on this machine' },
  { command: 'project', description: 'Projects: their own instructions, chats and memory' },
  { command: 'memory', description: 'Show recent stored memories' },
  { command: 'decisions', description: 'Pinned decisions (list/remove)' },
  { command: 'decide', description: 'Pin a decision for this chat' },
  { command: 'export', description: 'Download your chats and memory (in the web app)' },
  { command: 'voice', description: 'Toggle voice replies' },
  { command: 'app', description: 'Sign-in link to the web app' },
  { command: 'shortcut', description: 'Use me from Siri and Apple Shortcuts' },
  { command: 'schedule', description: 'Manage scheduled tasks' },
  { command: 'dashboard', description: 'Dashboard (start/stop)' },
  { command: 'browser', description: 'Chrome CDP (start/stop/status)' },
  { command: 'cancel', description: 'Stop what is running in this chat' },
  { command: 'steer', description: 'Inject mid-run steering message' },
  { command: 'tips', description: 'See what you have not tried yet' },
  { command: 'holiday', description: 'Holiday mode: silence what I send on my own (on/off/keep)' },
  { command: 'egress', description: 'Sites your assistant can open (list/allow/remove)' },
  { command: 'guard', description: 'Safety guard report; resume a paused chat' },
  { command: 'skill', description: 'Manage skills (list/enable/disable/reload)' },
  { command: 'secret', description: 'Manage API keys in the encrypted vault' },
  { command: 'connect', description: 'Connect Gmail, Outlook or Google Drive (sign-in link)' },
  { command: 'authorize', description: 'Manage multi-chat access (primary only)' },
  { command: 'audit', description: 'Review how you have been using the assistant' },
  { command: 'support', description: 'Draft and send a support request' },
  { command: 'request', description: 'Ask for a feature your assistant does not have' },
  { command: 'update', description: 'Check for and apply updates' },
  { command: 'version', description: 'Show current version' },
  { command: 'chatid', description: 'Show your chat ID' },
  { command: 'help', description: 'Show help' },
]

// --- Bot creation ---

/**
 * Reply, quote and forward context for the turn, and, when the owner answers
 * one of the assistant's proactive messages, what that message was about
 * (card #263).
 */
function withReplyContext(chatId: string, ctx: ReplyContext | undefined, text: string): string {
  const base = applyReplyContext(ctx, text)
  const id = ctx?.replyTo?.fromSelf ? ctx.replyTo.messageId : undefined
  const followUp = id ? replyFollowUp(chatId, id, installTimezone()) : null
  return followUp ? `${followUp}\n\n${base}` : base
}

export interface BotCore {
  registerCommands(): Promise<void>
}

export function createBot(adapter: PlatformAdapter): BotCore {
  boundAdapter = adapter
  // Route incoming messages to the right handler
  adapter.onMessage(async (msg: IncomingMessage) => {
    const { chatId, text, type } = msg

    // Authorization check. An install with no ALLOWED_CHAT_ID answers only the
    // handful of commands needed to finish setting itself up; see src/access.ts.
    const access = accessFor(chatId, typeof text === 'string' ? text : '')
    if (!access.allow) {
      logger.warn({ chatId, configured: !!PRIMARY_CHAT_ID }, 'Unauthorized message')
      if (!unauthorizedReplied.has(chatId)) {
        unauthorizedReplied.add(chatId)
        if (access.reply) await adapter.sendMessage(chatId, access.reply)
      }
      return
    }

    // Handle callbacks (button clicks)
    if (type === 'callback') {
      const data = msg.callbackData ?? ''
      if (!data.startsWith('btn:')) return
      const label = data.slice(4)
      // Email alert buttons are reusable (several actions per alert), so they
      // skip the one-click claim and keep their keyboard.
      if (
        msg.messageId &&
        (await handleAlertClick(chatId, msg.messageId, label, {
          send: async (text, buttons) => {
            const messageId = await adapter.sendMessage(
              chatId,
              text,
              buttons && adapter.supportsButtons ? { buttons } : undefined
            )
            return { chatId, messageId }
          },
          now: () => new Date(),
          tz: installTimezone(),
        }))
      ) {
        return
      }
      // A briefing's follow-up buttons (card #263) are reusable too: each tap
      // is a turn about that briefing, and nothing it drafts goes out without
      // the draft's own Send. The tap is not saved to memory: its prompt is
      // the briefing's mail details, not the owner's words.
      const followUp = msg.messageId ? clickFollowUp(chatId, msg.messageId, label, installTimezone()) : null
      if (followUp) {
        await handleMessage(adapter, chatId, followUp, false, { skipMemory: true })
        return
      }
      // Claim the card's one allowed click BEFORE doing anything with it.
      // Clearing the keyboard is a visual change the client may not apply
      // (Teams desktop ignores the edit and leaves the buttons live), so it
      // cannot be what stops a second click on a card that sends an email.
      if (msg.messageId) {
        const claim = claimButtonClick(chatId, msg.messageId, label)
        if (!claim.claimed) {
          const already =
            claim.existingLabel && claim.existingLabel !== label
              ? `Already answered that one with "${claim.existingLabel}", so I ignored "${label}".`
              : `Already handled "${label}" on that one.`
          await adapter.sendMessage(chatId, already)
          return
        }
      }
      // Clear the keyboard
      if (msg.messageId) {
        await adapter.clearButtons(chatId, msg.messageId)
      }
      // A pending support draft owns its Send/Edit/Discard buttons; resolve it
      // here rather than routing the click through the agent.
      // The card is the run (card #229): whatever this click sends is keyed to
      // it, so the same card can never send the same email twice.
      const answer = async () => {
        if (msg.messageId && (await resolveDecisionClick(adapter, chatId, msg.messageId, label))) return
        if (msg.messageId && (await answerTipClick(adapter, chatId, `${chatId}:${msg.messageId}`, label))) return
        if (msg.messageId && (await answerSuggestionClick(adapter, chatId, `${chatId}:${msg.messageId}`, label))) return
        if (msg.messageId && (await answerSiteClick(adapter, chatId, `${chatId}:${msg.messageId}`, label))) return
        if (await resolveModelClick(adapter, chatId, label)) return
        if (await resolveEffortClick(adapter, chatId, label)) return
        // A click on the request draft's own card answers the request and
        // nothing else: it must never fall through to a support draft.
        if (msg.messageId && requestCardIds.get(chatId) === msg.messageId) {
          const requestReply = await requestFlow.resolve(chatId, label)
          if (requestReply) {
            requestCardIds.delete(chatId)
            return sendRequestReply(adapter, chatId, requestReply)
          }
          await adapter.sendMessage(chatId, 'That request is no longer open. Send /request to start a new one.')
          return
        }
        if (await resolveSupportAction(adapter, chatId, label)) return
        await handleMessage(adapter, chatId, `[button_click]: ${label}`)
      }
      await (msg.messageId ? withRun(cardRunKey(chatId, msg.messageId), answer) : answer())
      return
    }

    // Handle media. While a /secret set is pending, media replies are refused
    // rather than routed to the model: a voice note or caption sent mid-flow
    // could carry the key, and transcripts/captions must never reach the agent
    // in that window.
    if (secretFlow.hasPending(chatId) && (MEDIA_MESSAGE_TYPES as readonly string[]).includes(type)) {
      await adapter.sendMessage(chatId, 'I am waiting for a secret value. Send it as a plain text message, or /secret cancel.')
      return
    }
    if (type === 'voice' && msg.filePath) {
      if (!voiceCapabilities().stt) {
        await adapter.sendMessage(chatId, isManagedAi() ? VOICE_OFF_REPLY : 'Voice transcription is not enabled. Add OPENAI_API_KEY to .env.')
        return
      }
      try {
        const transcript = await transcribeAudio(msg.filePath)
        if (!transcript.trim()) {
          await adapter.sendMessage(chatId, 'Could not transcribe audio.')
          return
        }
        await handleMessage(adapter, chatId, withReplyContext(chatId, msg.replyContext, `[Voice message transcription]: ${transcript}`), true)
      } catch (err) {
        logger.error({ err }, 'Voice transcription failed')
        await adapter.sendMessage(chatId, 'Failed to transcribe voice message.')
      }
      return
    }

    if (type === 'photo' && msg.filePath) {
      const message = buildPhotoMessage(msg.filePath, msg.caption)
      await handleMessage(adapter, chatId, withReplyContext(chatId, msg.replyContext, message))
      return
    }

    if (type === 'document' && msg.filePath) {
      const message = buildDocumentMessage(msg.filePath, msg.fileName ?? 'document', msg.caption)
      await handleMessage(adapter, chatId, withReplyContext(chatId, msg.replyContext, message))
      return
    }

    if (type === 'video' && msg.filePath) {
      const message = buildVideoMessage(msg.filePath, msg.caption)
      await handleMessage(adapter, chatId, withReplyContext(chatId, msg.replyContext, message))
      return
    }

    if ((type === 'audio' || type === 'animation' || type === 'sticker' || type === 'video_note') && msg.filePath) {
      const message = buildAttachmentMessage(type, msg.filePath, msg.caption, msg.fileName)
      await handleMessage(adapter, chatId, withReplyContext(chatId, msg.replyContext, message))
      return
    }

    // Text messages: commands and the flows that answer without the agent.
    if (await routeText(adapter, msg)) return

    // Regular text message -> agent. Reply / quote / forward context rides
    // along as clearly-bounded untrusted text.
    await handleMessage(adapter, chatId, withReplyContext(chatId, msg.replyContext, text))
  })

  return {
    async registerCommands(): Promise<void> {
      if (adapter.setCommands) {
        await adapter.setCommands(COMMAND_MENU)
      }
    },
  }
}

/**
 * Send a message to a chat from outside the bot (the voice page handing an
 * answer over to the chat).
 *
 * This was a stub that logged a warning and sent nothing, so every voice
 * question that outran VOICE_HANDOFF_SECONDS was acknowledged aloud ("I'll
 * send the details to Telegram") and then never arrived. It throws when no
 * adapter is bound so the callers' .catch() logs the loss instead of the
 * message vanishing quietly.
 */
export async function sendPlatformMessage(chatId: string, text: string): Promise<void> {
  if (!(await deliverToChat(chatId, text))) throw new Error('no platform adapter bound')
}
