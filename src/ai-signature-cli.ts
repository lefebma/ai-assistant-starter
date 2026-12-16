/**
 * ai-signature: for send paths that run outside this process (gog, the Slack skill).
 *
 *   ai-signature apply --account ADDRESS --to a@x,b@y [--html]   body on stdin; body plus the line on stdout
 *   ai-signature status | set on|off | account ADDRESS on|off|default
 */
import { readFileSync } from 'node:fs'
import { initDatabase } from './db.js'
import { getAiSignature, setAiSignature, withAiSignature } from './ai-signature.js'

export function run(args: string[], stdin: () => string = () => readFileSync(0, 'utf8')): string {
  const flag = (n: string): string | undefined => {
    const i = args.indexOf(n)
    return i === -1 ? undefined : args[i + 1]
  }
  initDatabase()
  const cmd = args[0]
  if (cmd === 'apply') {
    const to = (flag('--to') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    return withAiSignature(stdin(), { account: flag('--account'), recipients: to, html: args.includes('--html') })
  }
  if (cmd === 'set' && (args[1] === 'on' || args[1] === 'off')) return JSON.stringify(setAiSignature({ enabled: args[1] === 'on' }))
  if (cmd === 'account' && args[1] && ['on', 'off', 'default'].includes(args[2] ?? '')) {
    return JSON.stringify(setAiSignature({ account: { id: args[1], value: args[2] === 'default' ? null : args[2] === 'on' } }))
  }
  if (cmd === 'status') return JSON.stringify(getAiSignature())
  throw new Error('usage: ai-signature apply|status|set on|off|account ADDRESS on|off|default')
}
