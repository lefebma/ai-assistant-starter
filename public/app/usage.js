// What Settings > Usage says, from /api/web/usage. Pure, no DOM, so tests can
// import it. Figures are estimates: seconds billed times one rate.

export const USAGE_NOTE = 'Estimates: billed call time at an approximate rate. Calls you delete, or that are pruned, drop out of the totals. Your provider’s invoice is the real figure.'
export const USAGE_EMPTY = 'No voice calls yet.'

export function formatMoney(usd) {
  if (typeof usd !== 'number' || !Number.isFinite(usd)) return ''
  // Sub-cent amounts keep a third decimal so a short call does not read as free.
  return '$' + (usd > 0 && usd < 0.01 ? usd.toFixed(3) : usd.toFixed(2))
}

export function formatMinutes(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '0 min'
  const m = Math.round((seconds / 60) * 10) / 10
  return (m < 0.1 ? 0.1 : m) + ' min'
}

/** "2 calls, 5.5 min, $1.65" (dollars left out when the box has no rate). */
export function totalLine(t) {
  if (!t) return ''
  const parts = [t.calls + (t.calls === 1 ? ' call' : ' calls'), formatMinutes(t.seconds)]
  const money = formatMoney(t.costUsd)
  if (money) parts.push(money)
  return parts.join(', ')
}

/** The voice meter out of the response, or null when there is nothing to show. */
export function voiceMeter(u) {
  const m = u && Array.isArray(u.meters) ? u.meters.find((x) => x && x.id === 'voice') : null
  return m || null
}
