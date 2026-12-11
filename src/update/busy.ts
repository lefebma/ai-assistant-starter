/**
 * "Nothing running" for the overnight install: any turn, web turn, queued web
 * message, scheduled run or voice call, in ANY chat. A restart ends them all,
 * whichever chat they belong to, so the main chat alone is not enough.
 */
import { isChatBusy } from '../agent.js'
import { webTurnBusy } from '../bot.js'
import { hasAnyQueued } from '../web/queue.js'
import { anyScheduledRunning } from '../scheduler.js'
import { anyLiveVoiceActive } from '../voice-live.js'
import { anyWebCallActive } from '../web/voice-chat.js'

export function autoUpdateBusy(): boolean {
  return isChatBusy() || webTurnBusy() || hasAnyQueued() || anyScheduledRunning() || anyLiveVoiceActive() || anyWebCallActive()
}
