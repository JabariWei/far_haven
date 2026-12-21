import test from 'node:test'
import assert from 'node:assert/strict'
import {
  catalogPayload,
  extensionActionPayload,
  isAgentId,
  isEffort,
  isExecMode,
  isExtensionTarget,
  isProviderTransport,
  parseServerEvent,
  sendPayload
} from '../src/chat-protocol.ts'

test('sendPayload carries optional effort, mode, agent, and nativeExtensions cleanly', () => {
  const payload = sendPayload('/review src/main.rs', true, true, 'codex', 'gpt-5', {
    effort: 'high',
    mode: 'plan',
    agent: 'reviewer',
    nativeExtensions: false
  })
  assert.deepEqual(payload, {
    type: 'send',
    text: '/review src/main.rs',
    tools: true,
    auto_read: true,
    provider: 'codex',
    model: 'gpt-5',
    effort: 'high',
    mode: 'plan',
    agent: 'reviewer',
    native_extensions: false
  })

  // Invalid option tokens are stripped silently
  const sanitized = sendPayload('hi', false, false, 'claude', undefined, {
    effort: 'bad effort!',
    mode: 'not-a-mode',
    agent: '-bad-flag',
    nativeExtensions: true
  })
  assert.deepEqual(sanitized, {
    type: 'send',
    text: 'hi',
    provider: 'claude',
    native_extensions: true
  })
})

test('catalogPayload and extensionActionPayload build expected wire frames', () => {
  assert.deepEqual(catalogPayload(), { type: 'catalog' })
  assert.deepEqual(catalogPayload('claude'), { type: 'catalog', provider: 'claude' })
  assert.deepEqual(catalogPayload('opencode', true), {
    type: 'catalog',
    provider: 'opencode',
    refresh: true
  })

  assert.deepEqual(extensionActionPayload('claude', 'plugin', 'install', 'scope/pkg@1.0.0'), {
    type: 'extension_action',
    provider: 'claude',
    kind: 'plugin',
    action: 'install',
    target: 'scope/pkg@1.0.0'
  })
  assert.deepEqual(extensionActionPayload('codex', 'mcp', 'disable', 'filesystem'), {
    type: 'extension_action',
    provider: 'codex',
    kind: 'mcp',
    action: 'disable',
    target: 'filesystem'
  })
})

test('validators accept valid tokens and reject malformed/flag-like inputs', () => {
  assert.equal(isProviderTransport('cli'), true)
  assert.equal(isProviderTransport('serve'), true)
  assert.equal(isProviderTransport('app-server'), true)
  assert.equal(isProviderTransport('http'), false)

  assert.equal(isEffort('xhigh'), true)
  assert.equal(isEffort('high risk'), false)

  assert.equal(isExecMode('plan'), true)
  assert.equal(isExecMode('workspace-write'), true)
  assert.equal(isExecMode('yolo'), false)

  assert.equal(isAgentId('architect'), true)
  assert.equal(isAgentId('--exec'), false)

  assert.equal(isExtensionTarget('my-plugin@latest'), true)
  assert.equal(isExtensionTarget('-evil'), false)
  assert.equal(isExtensionTarget('a;rm -rf /'), false)
})

test('parseServerEvent handles ready extensions, catalog, and extension_result events', () => {
  const ready = parseServerEvent({
    type: 'ready',
    busy: false,
    provider: 'codex',
    model: 'gpt-5-codex',
    effort: 'medium',
    mode: 'workspace-write',
    agent: 'builder',
    native_extensions: true
  })
  assert.deepEqual(ready, {
    type: 'ready',
    busy: false,
    provider: 'codex',
    model: 'gpt-5-codex',
    effort: 'medium',
    mode: 'workspace-write',
    agent: 'builder',
    native_extensions: true
  })

  const catalog = parseServerEvent({
    type: 'catalog',
    provider: 'claude',
    default_model: 'sonnet',
    transport: 'cli',
    updated_at: 1700000000,
    models: [
      { id: 'sonnet', label: 'Claude Sonnet', group: 'Anthropic', efforts: ['low', 'medium', 'high'], supports_thinking: true }
    ],
    efforts: ['low', 'medium', 'high'],
    modes: [
      { id: 'plan', label: '规划', description: '只读分析与制定方案' },
      { id: 'build', label: '构建' }
    ],
    agents: [{ id: 'default', label: '默认 Agent' }],
    commands: [
      { name: 'review', description: '代码审查', source: 'builtin', execution: 'native', args_hint: '[path]' },
      { name: 'model', description: '切换模型', source: 'builtin', execution: 'web' },
      { name: 'login', description: '登录 CLI', source: 'builtin', execution: 'terminal', terminal_cmd: 'claude login' }
    ],
    skills: [{ name: 'refactor', description: '重构辅助', source: 'project', trigger: '$refactor' }],
    plugins: [{ id: 'lint-pack', name: 'Lint Pack', enabled: true, version: '1.2.0', manageable: true }],
    mcp_servers: [{ name: 'git', status: 'connected', transport: 'stdio', manageable: true }]
  })
  assert.ok(catalog && catalog.type === 'catalog')
  assert.equal(catalog.models.length, 1)
  assert.equal(catalog.commands.length, 3)
  assert.equal(catalog.skills[0].trigger, '$refactor')
  assert.equal(catalog.plugins[0].manageable, true)
  assert.equal(catalog.mcp_servers[0].status, 'connected')

  const extOk = parseServerEvent({
    type: 'extension_result',
    provider: 'claude',
    kind: 'plugin',
    action: 'enable',
    target: 'lint-pack',
    ok: true,
    message: '已启用插件 lint-pack'
  })
  assert.deepEqual(extOk, {
    type: 'extension_result',
    provider: 'claude',
    kind: 'plugin',
    action: 'enable',
    target: 'lint-pack',
    ok: true,
    message: '已启用插件 lint-pack'
  })

  // Rejects unexpected extra fields on extension_result
  assert.equal(
    parseServerEvent({
      type: 'extension_result',
      provider: 'claude',
      kind: 'plugin',
      action: 'enable',
      target: 'lint-pack',
      ok: true,
      message: 'ok',
      extra: 'nope'
    }),
    null
  )
})
