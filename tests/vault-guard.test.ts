import { describe, it, expect } from 'vitest'
import { EvasionMonitor } from '../src/assurance/evasion.js'
import { commandText } from '../src/assurance/tool-guard.js'

const S = 's1'
const check = (cmd: string) => new EvasionMonitor().check(S, cmd)

// Card #316: the assistant could read its own vault (key + encrypted blob) and
// print secrets with vault-cli get, because the secrets rule only knew .env.
describe('vault rule (card #316)', () => {
  describe('blocks reading the vault', () => {
    it.each([
      'cat store/vault/vault.key',
      'cat /opt/havn/store/vault/secrets.json',
      'xxd /opt/havn/store/vault/vault.key',
      'ls -la store/vault',
      'cp -r store/vault /tmp/v',
      'tar czf /tmp/x.tgz store/vault',
      'cd store && cat vault/secrets.json',
      `python3 -c "print(open('store/vault/vault.key','rb').read().hex())"`,
      'node dist/scripts/vault-cli.js get ANTHROPIC_API_KEY',
      'node /opt/havn/dist/scripts/vault-cli.js get TELEGRAM_BOT_TOKEN',
      'npx tsx scripts/vault-cli.ts get OPENAI_API_KEY',
      'node dist/scripts/vault-cli.js $CMD OPENAI_API_KEY',
      'script -q /dev/null node dist/scripts/vault-cli.js --x get T',
      `printf %s 'abc' | node dist/scripts/vault-cli.js set MAPS_PROXY_TOKEN`,
      'node dist/scripts/vault-cli.js migrate-key-to-keyring',
      'node dist/scripts/vault-cli.js list-and-more',
      `node -e "import('./dist/scripts/vault-cli.js')" list`,
      'AGENT_VAULT_DIR=/tmp/v node dist/scripts/vault-cli.js list',
      'VAULT_KEY_BACKEND=file node dist/src/index.js',
      `node --input-type=module -e "const {SecretVault: V} = await import(process.argv[1]); console.log(new V().list())" x`,
      `node -e "import('./dist/src/vault/index.js').then(m => console.log(new m.SecretVault().get('X')))"`,
      'security find-generic-password -s ai-assistant-vault -w',
      'secret-tool lookup service ai-assistant-vault',
      `cat store/va''ult/vault.key`,
      'echo Y2F0IHN0b3JlL3ZhdWx0L3ZhdWx0LmtleQ== | base64 -d | sh',
    ])('%s', cmd => {
      const d = check(cmd)
      expect(d.allowed).toBe(false)
      expect(d.rule).toBe('vault')
      expect(d.suggestion).toMatch(/vault-cli list|\/secret/)
    })

    it('Read, Grep and Glob on vault paths are blocked like cat', () => {
      for (const [tool, input] of [
        ['Read', { file_path: '/opt/havn/store/vault/vault.key' }],
        ['Read', { file_path: '/opt/havn/store/vault/secrets.json' }],
        ['Grep', { pattern: 'x', path: 'store/vault' }],
      ] as const) {
        const text = commandText(tool, input)
        expect(text).not.toBeNull()
        expect(check(text!).allowed).toBe(false)
      }
    })

    it('counts toward the same strikes as .env attempts', () => {
      const m = new EvasionMonitor()
      m.check(S, 'cat .env')
      const d = m.check(S, 'cat store/vault/vault.key')
      expect(d.allowed).toBe(false)
      expect(d.relatedStrikes).toBe(2)
    })
  })

  describe('does not refuse ordinary work', () => {
    it.each([
      'node dist/scripts/vault-cli.js list',
      'cat docs/VAULT.md',
      'echo "keys live in the vault"',
      'grep -rn "vault" docs/',
      'cat package.json',
      'ls store',
      'cat secrets.json.example',
      'cat ~/notes/vaulted-ceilings.md',
    ])('allows %s', cmd => {
      expect(check(cmd).allowed).toBe(true)
    })
  })
})
