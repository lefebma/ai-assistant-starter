import { defineConfig } from 'vitest/config'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Browser smoke suite for the web app. Kept out of `npm test` (those are
// unit tests, no browser needed); run with `npm run test:web-smoke`.
export default defineConfig({
  test: {
    include: ['tests/web-smoke/**/*.smoke.ts'],
    exclude: ['**/.claude/**', '**/node_modules/**'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    env: {
      AGENT_VAULT_DIR: join(tmpdir(), 'assistant-smoke-nonexistent-vault'),
      DASHBOARD_JOBS_FILE: join(tmpdir(), 'assistant-smoke-dashboard.json'),
    },
  },
})
