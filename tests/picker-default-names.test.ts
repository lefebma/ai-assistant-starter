/**
 * The Model and Effort pickers name the real default (ADO #232 follow-up to
 * #231): which model a chat with no choice runs on, and which effort level a
 * turn gets when none is sent.
 */
import { describe, expect, it } from 'vitest'
import { claudeDefaultEffort, providerDefaultEffort } from '../src/models/effort-levels.js'
import { defaultChoice, prettyModelName, type ModelChoice } from '../src/models/catalog.js'

describe('the effort a model uses when none is sent', () => {
  // https://platform.claude.com/docs/en/build-with-claude/effort
  it('Claude: medium on Opus 5.6, Opus 5.5, Sonnet 5.6 and Haiku 5.5', () => {
    for (const id of ['claude-opus-5-6', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-haiku-5-5']) {
      expect(claudeDefaultEffort(id)).toBe('medium')
    }
  })

  it('Claude: high on every other model that has an effort setting', () => {
    for (const id of ['claude-sonnet-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-opus-4-7', 'claude-sonnet-4-6']) {
      expect(claudeDefaultEffort(id)).toBe('high')
    }
  })

  it('Claude: none for a model without effort, or a tier alias whose model is unknown', () => {
    expect(claudeDefaultEffort('claude-sonnet-4-5')).toBeNull()
    expect(claudeDefaultEffort('sonnet')).toBeNull()
    expect(claudeDefaultEffort('')).toBeNull()
  })

  it('a dated Claude id follows its model', () => {
    expect(claudeDefaultEffort('claude-opus-5-6-20261101')).toBe('medium')
  })

  it('OpenAI: medium only where the docs say so; gpt-5.4 and 5.2 default to none, which no level shows', () => {
    for (const id of ['gpt-5.5', 'gpt-5.6', 'o4-mini', 'o3']) expect(providerDefaultEffort('openai', id, false)).toBe('medium')
    for (const id of ['gpt-5.4', 'gpt-5.2', 'gpt-5.4-mini', 'gpt-5.5-pro', 'gpt-5.1']) expect(providerDefaultEffort('openai', id, false)).toBeNull()
    expect(providerDefaultEffort('openai', 'gpt-4.1', false)).toBeNull()
    expect(providerDefaultEffort('openai', 'gpt-5.5', true)).toBeNull()
    expect(providerDefaultEffort('azure', 'gpt-5.5', false)).toBeNull()
  })

  it('Gemini: high on Pro and Gemini 3 Flash, medium on 3.6 and 3.8 Flash, none on Flash-Lite or unlisted ones', () => {
    expect(providerDefaultEffort('google', 'gemini-3-pro-preview', false)).toBe('high')
    expect(providerDefaultEffort('google', 'gemini-3.5-pro', false)).toBe('high')
    expect(providerDefaultEffort('google', 'gemini-3-flash-preview', false)).toBe('high')
    expect(providerDefaultEffort('google', 'gemini-3.8-flash', false)).toBe('medium')
    expect(providerDefaultEffort('google', 'gemini-3.6-flash', false)).toBe('medium')
    expect(providerDefaultEffort('google', 'gemini-3.5-flash-lite', false)).toBeNull()
    expect(providerDefaultEffort('google', 'gemini-3.1-flash-lite', false)).toBeNull()
    expect(providerDefaultEffort('google', 'gemini-3.9-flash', false)).toBeNull()
    expect(providerDefaultEffort('google', 'gemini-2.5-flash', false)).toBeNull()
  })

  it('Claude through the AI SDK follows the Claude rule', () => {
    expect(providerDefaultEffort('anthropic', 'claude-sonnet-5-6', false)).toBe('medium')
    expect(providerDefaultEffort('anthropic', 'claude-sonnet-5', false)).toBe('high')
  })
})

describe('the model a chat with no choice runs on', () => {
  const env = (vars: Record<string, string>) => (key: string) => vars[key]
  const aiSdkList: ModelChoice[] = [
    { ref: '', label: 'Default (claude-sonnet-5)', runtime: 'ai-sdk' },
    { ref: 'anthropic:claude-haiku-5-5', label: 'Claude Haiku 5.5', runtime: 'ai-sdk' },
    { ref: 'anthropic:claude-sonnet-5-6', label: 'Claude Sonnet 5.6', runtime: 'ai-sdk' },
    { ref: 'openai:gpt-5.5', label: 'GPT-5.5', runtime: 'ai-sdk' },
  ]

  it('ai-sdk: the listed entry when the configured model is in the list', () => {
    const d = defaultChoice(aiSdkList, { read: env({ AI_PROVIDER: 'anthropic', AI_MODEL: 'claude-sonnet-5-6' }), boxRuntime: 'ai-sdk' })
    expect(d).toEqual({ ref: 'anthropic:claude-sonnet-5-6', name: 'Claude Sonnet 5.6' })
  })

  it('ai-sdk: no listed entry, but a readable name, when the configured model is not listed', () => {
    const d = defaultChoice(aiSdkList, { read: env({ AI_MODEL: 'claude-sonnet-5' }), boxRuntime: 'ai-sdk' })
    expect(d).toEqual({ ref: '', name: 'Claude Sonnet 5' })
  })

  it('ai-sdk on OpenAI: the provider prefix decides the match', () => {
    const d = defaultChoice(aiSdkList, { read: env({ AI_PROVIDER: 'openai', AI_MODEL: 'gpt-5.5' }), boxRuntime: 'ai-sdk' })
    expect(d).toEqual({ ref: 'openai:gpt-5.5', name: 'GPT-5.5' })
  })

  it('claude runtime: the tier of AGENT_MODEL', () => {
    const tiers: ModelChoice[] = [
      { ref: '', label: 'Default (Claude Sonnet)', runtime: 'claude' },
      { ref: 'haiku', label: 'Claude Haiku', runtime: 'claude' },
      { ref: 'sonnet', label: 'Claude Sonnet', runtime: 'claude' },
      { ref: 'opus', label: 'Claude Opus', runtime: 'claude' },
    ]
    expect(defaultChoice(tiers, { read: env({}), boxRuntime: 'claude' })).toEqual({ ref: 'sonnet', name: 'Claude Sonnet' })
    expect(defaultChoice(tiers, { read: env({ AGENT_MODEL: 'claude-opus-5-6' }), boxRuntime: 'claude' })).toEqual({ ref: 'opus', name: 'Claude Opus' })
    expect(defaultChoice(tiers, { read: env({ AGENT_MODEL: 'claude-fable-5-2' }), boxRuntime: 'claude' })).toEqual({ ref: '', name: 'Claude Fable 5.2' })
  })

  it('readable names for ids', () => {
    expect(prettyModelName('anthropic', 'claude-sonnet-5')).toBe('Claude Sonnet 5')
    expect(prettyModelName('anthropic', 'claude-opus-5-6-20261101')).toBe('Claude Opus 5.6')
    expect(prettyModelName('openai', 'gpt-5.4-mini')).toBe('GPT-5.4 mini')
    expect(prettyModelName('together', 'meta-llama/Llama-4-Scout')).toBe('Llama-4-Scout')
  })
})

describe('the server works out each model\'s default effort (ADO #232)', () => {
  it('ai-sdk box on claude-sonnet-5: high by default, the chosen model\'s own default otherwise', async () => {
    const keys = ['AGENT_RUNTIME', 'AI_PROVIDER', 'AI_MODEL', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY'] as const
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
    Object.assign(process.env, { AGENT_RUNTIME: 'ai-sdk', AI_PROVIDER: 'anthropic', AI_MODEL: 'claude-sonnet-5', ANTHROPIC_API_KEY: 'sk-ant-test', OPENAI_API_KEY: 'sk-test' })
    try {
      const { defaultEffortFor } = await import('../src/models/effort.js')
      const read = (k: string) => process.env[k]
      expect(defaultEffortFor('chat', undefined, { read, settings: () => 'low' })).toBe('high') // settings files are for the claude runtime only
      expect(defaultEffortFor('chat', 'anthropic:claude-opus-5-6', { read })).toBe('medium')
      expect(defaultEffortFor('chat', 'openai:gpt-5.5', { read })).toBe('medium')
      expect(defaultEffortFor('chat', 'openai:gpt-4.1', { read })).toBeNull()
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k]
        else process.env[k] = saved[k]
      }
    }
  })
})
