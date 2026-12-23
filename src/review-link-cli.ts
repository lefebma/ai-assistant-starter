/** What `scripts/review-link.ts` does. Kept apart so tests can call it. */
import { PRIMARY_CHAT_ID, REVIEW_LINK } from './config.js'
import { isValidHostname } from './deploy/teams-edge.js'
import { createReviewLink, reviewLinkExpiry, revokeReviewLink, REVIEW_DAYS_DEFAULT, REVIEW_DAYS_MAX } from './web/review-link.js'

const USAGE = `Usage: review-link create HOSTNAME [--days N] | status | revoke   (N: 1 to ${REVIEW_DAYS_MAX}, default ${REVIEW_DAYS_DEFAULT})`
const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

export function run(args: string[], now: number = Date.now()): string {
  const [cmd, host] = args
  if (!PRIMARY_CHAT_ID) throw new Error('This assistant has no owner chat yet. Finish setup first.')
  if (cmd === 'create' && host && isValidHostname(host)) {
    const at = args.indexOf('--days')
    const raw = at === -1 ? String(REVIEW_DAYS_DEFAULT) : (args[at + 1] ?? '')
    const days = /^\d{1,3}$/.test(raw) ? Number(raw) : 0
    if (days < 1 || days > REVIEW_DAYS_MAX) throw new Error(`--days takes a whole number, 1 to ${REVIEW_DAYS_MAX}.`)
    if (!REVIEW_LINK) throw new Error('Review links are off. Set REVIEW_LINK=on and restart the assistant first.')
    const { token, expiresAt } = createReviewLink(PRIMARY_CHAT_ID, days, now)
    return [
      `https://${host}/app#token=${token}`,
      `Works any number of times until ${day(expiresAt)} (UTC). Any earlier review link, Shortcut key and voice link is cancelled.`,
      'Anyone with it can use this assistant as its owner, so only on a demo box with nothing personal on it.',
      '',
    ].join('\n')
  }
  if (cmd === 'status') {
    const until = reviewLinkExpiry(PRIMARY_CHAT_ID, now)
    const setting = `REVIEW_LINK is ${REVIEW_LINK ? 'on' : 'off'}.`
    return `${until ? `A review link is set until ${day(until)} (UTC).` : 'No review link.'} ${setting}\n`
  }
  if (cmd === 'revoke') {
    return `Review link cancelled, ${revokeReviewLink(PRIMARY_CHAT_ID)} signed out; Shortcut key and voice links ended too. Now set REVIEW_LINK=off and restart the assistant, which also ends any voice call.\n`
  }
  throw new Error(USAGE)
}
