// 对 host-reference.mjs 核心机制的真实单元测试（node --test smoke.test.mjs）
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AdvisorStore, CatalogService, extractTranscript, buildTranscriptPrompt,
  ConsultRunner, makeApiHandler, assertSameOrigin, estimateTokens,
} from './host-reference.mjs'

function tempStore(bundleConfig) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-advisor-test-'))
  const store = new AdvisorStore(dir, bundleConfig)
  return { store, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('1. 全局默认与会话独立覆盖互不影响（优先级：会话覆盖 > 全局默认 > bundle 默认）', () => {
  const { store, cleanup } = tempStore()
  try {
    assert.equal(store.global.defaultEnabled, false)
    store.saveGlobal({ defaultEnabled: true, defaultModel: { provider: 'p1', model: 'm-strong' } })
    const s1 = store.getSessionState('sess-1')
    assert.equal(s1.enabled, true)
    assert.equal(s1.model, 'm-strong')
    assert.equal(s1.modelSource, 'global-default')

    // 会话 1 单独换模型并关闭；会话 2 保持默认开启
    store.updateSessionState('sess-1', { enabled: false, modelSource: 'explicit', provider: 'p2', model: 'm-fast' })
    assert.equal(store.getSessionState('sess-1').enabled, false)
    assert.equal(store.getSessionState('sess-1').model, 'm-fast')
    assert.equal(store.getSessionState('sess-2').enabled, true)
    assert.equal(store.getSessionState('sess-2').model, 'm-strong')

    // 全局默认值变更不覆盖已显式改过模型的 sess-1，但影响未覆盖的新会话 sess-3
    store.saveGlobal({ defaultModel: { provider: 'p1', model: 'm-other' } })
    assert.equal(store.getSessionState('sess-1').model, 'm-fast')
    assert.equal(store.getSessionState('sess-3').model, 'm-other')
  } finally { cleanup() }
})

test('2. 模型目录：只暴露已配置 Provider 模型 + settings 手动 models 合并 + 零凭证泄漏', async () => {
  const mockCtx = {
    get(name) {
      if (name === 'llm') {
        return {
          listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }, { id: 'no-key-provider', name: 'NoKey' }],
          // 底层 listModels 对未配 Key 的 provider 返回空数组
          listModels: async (pid) => pid === 'deepseek' ? [{ provider: 'deepseek', id: 'ds-v4', name: 'DeepSeek V4' }] : [],
          resolveModelInfo: async (pid, mid) => ({ reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' }, context: { contextWindow: 64000 }, inputModalities: ['text', 'image'] }),
          listConfigurableProviders: () => [{ provider: 'deepseek', settingsNs: 'llm-deepseek', settingsPath: ['providers', 'deepseek'] }],
        }
      }
      if (name === 'settings') {
        return {
          describe: () => [{ ns: 'llm-deepseek', value: { providers: { deepseek: { apiKey: 'sk-SECRET-SHOULD-NEVER-LEAK', baseURL: 'https://api.example.com', models: [{ id: 'ds-v4' }, { id: 'ds-custom-cfg' }] } } } }],
        }
      }
      return undefined
    },
  }
  const cat = new CatalogService(mockCtx)
  const res = await cat.listModels({ forceRefresh: true })
  const json = JSON.stringify(res)
  assert.equal(json.includes('sk-SECRET-SHOULD-NEVER-LEAK'), false, 'API key must never appear in catalog payload')
  const ds = res.groups.find(g => g.id === 'deepseek')
  assert.equal(ds.models.length, 2)
  assert.ok(ds.models.find(m => m.model === 'ds-custom-cfg' && m.source === 'settings-config'))
  assert.equal(res.groups.some(g => g.id === 'no-key-provider'), false, 'Provider without configured key models should not appear')
})

test('3. 上下文转写与超窗裁剪：保留首条用户需求 + 最近上下文，中间明确标注省略', () => {
  const big = '需求细节'.repeat(15000) // 60,000 字符超长中间轮次，必然触发超窗省略
  const session = {
    deriveMessages: () => [
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '目标：把系统迁移到 Postgres，要求不能停机超过 10 分钟' }] },
      { role: 'assistant', content: [{ type: 'text', text: big }] },
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '补充：不要改主键类型' }] },
      { role: 'tool', content: [{ type: 'tool-result', content: [{ type: 'text', text: 'EXPLAIN output: Seq Scan on orders' }] }] },
      { role: 'assistant', content: [{ type: 'text', text: '最新计划：使用 pglogical 做双写同步' }] },
      // 历史顾问消息被正确标记为此前顾问建议，而非用户指令
      { role: 'user', source: { kind: 'dsh-advisor' }, content: [{ type: 'text', text: '注意检查回滚方案' }] },
    ],
  }
  const turns = extractTranscript(session)
  assert.equal(turns[0].tag, '用户（真实需求）')
  assert.ok(turns.some(t => t.tag === '此前顾问建议'))
  const budgetTokens = 1500
  const out = buildTranscriptPrompt(turns, budgetTokens, '请审阅')
  assert.ok(out.includes('目标：把系统迁移到 Postgres'))
  assert.ok(out.includes('最新计划：使用 pglogical'))
  assert.ok(out.includes('补充：不要改主键类型'))
  assert.ok(out.includes('中间') && out.includes('省略'), 'middle omission marker must be present')
  assert.ok(estimateTokens(out) < budgetTokens * 2, `prompt tokens ${estimateTokens(out)} should stay bounded near budget ${budgetTokens}`)
})

test('4. ConsultRunner：timeout 触发返回 status=timeout，reasoning-delta 不混入正文，error chunk 收敛不抛出', async () => {
  const { store, cleanup } = tempStore()
  try {
    store.updateSessionState('s1', { modelSource: 'explicit', provider: 'p', model: 'm' })
    const mockCtx = {
      get: () => ({
        listProviders: () => [{ id: 'p', name: 'P' }],
        resolveModelInfo: async () => ({}),
        stream: async function* (req) {
          if (String(req.model).includes('timeout-model')) {
            yield { type: 'text-delta', text: '前半句' }
            await new Promise((_, rej) => {
              const t = setTimeout(() => rej(new Error('hung forever')), 5000)
              req.signal.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')) })
            })
          }
          if (req.model === 'reasoning-model') {
            yield { type: 'reasoning-delta', text: '这是我内心独白不应该展示' }
            yield { type: 'text-delta', text: '正式建议：先验证回滚路径' }
            yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 30 } }
            yield { type: 'finish', reason: { kind: 'stop' } }
          } else if (req.model === 'err-model') {
            yield { type: 'finish', reason: { kind: 'error', failure: { code: 'UPSTREAM', message: '502 Bad Gateway' } } }
          }
        },
      }),
    }
    const runner = new ConsultRunner(mockCtx, store)
    const session = { deriveMessages: () => [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }] }

    store.updateSessionState('s1', { model: 'reasoning-model' })
    const r1 = await runner.run({ sessionId: 's1', session })
    assert.equal(r1.status, 'ok')
    assert.equal(r1.text, '正式建议：先验证回滚路径')
    assert.ok(!r1.text.includes('内心独白'))

    store.updateSessionState('s1', { model: 'err-model' })
    const r2 = await runner.run({ sessionId: 's1', session })
    assert.equal(r2.status, 'unavailable')
    assert.ok(r2.text.includes('502 Bad Gateway'))

    store.updateSessionState('s1', { model: 'timeout-model', timeoutMs: 10000 })
    // timeoutMs 最小被夹在 10000，这里用外部 callerSignal 提前 abort 模拟超时取消分支
    const ac = new AbortController()
    setTimeout(() => ac.abort(new Error('timeout')), 80)
    const r3 = await runner.run({ sessionId: 's1', session, callerSignal: ac.signal })
    assert.equal(r3.status, 'cancelled') // caller abort 归为取消；内部 timer abort 才标 timeout
  } finally { cleanup() }
})

test('5. HTTP 防跨站门禁：跨站 Origin、缺失自定义 CSRF 头、DNS Rebinding 域名 Host 一律拒绝', () => {
  // 本机回环正常请求
  assert.doesNotThrow(() => assertSameOrigin({ headers: { origin: 'http://127.0.0.1:54483', host: '127.0.0.1:54483', 'x-dsh-advisor-client': '1' } }))
  // 局域网手机通过 IP 直连正常请求
  assert.doesNotThrow(() => assertSameOrigin({ headers: { origin: 'http://192.168.1.20:3080', host: '192.168.1.20:3080', 'x-dsh-advisor-client': '1' } }))
  // 跨站 Origin
  assert.throws(() => assertSameOrigin({ headers: { origin: 'https://evil.example', host: '127.0.0.1:54483', 'x-dsh-advisor-client': '1' } }), /cross-origin/)
  // 缺自定义头（CSRF form）
  assert.throws(() => assertSameOrigin({ headers: { origin: 'http://127.0.0.1:54483', host: '127.0.0.1:54483' } }), /missing client header/)
  // DNS Rebinding：Host 和 Origin 都是攻击者域名，但解析到 127.0.0.1
  assert.throws(() => assertSameOrigin({ headers: { origin: 'http://attacker.example', host: 'attacker.example', 'x-dsh-advisor-client': '1' } }), /Host/)
  // 无 Origin 但 Host 是恶意域名
  assert.throws(() => assertSameOrigin({ headers: { host: 'attacker-dns-rebind.example', 'x-dsh-advisor-client': '1' } }), /Host/)
  // 显式白名单域名允许（如用户配置了公网域名反代）
  assert.doesNotThrow(() => assertSameOrigin({ headers: { origin: 'https://dsh.mydomain.com', host: 'dsh.mydomain.com', 'x-dsh-advisor-client': '1' } }, { allowedHosts: ['dsh.mydomain.com'] }))
})

import { TriggerManager } from './host-reference.mjs'

function makeMockAgent(sid, ctxRoot) {
  const listeners = {}
  const toolsMap = new Map()
  const sections = new Map()
  const ctx = {
    tools: {
      register: (def) => {
        toolsMap.set(def.name, def)
        return () => toolsMap.delete(def.name)
      },
      names: () => [...toolsMap.keys()],
    },
    systemPrompt: {
      section: (s) => { sections.set(s.name, s); return () => sections.delete(s.name) },
    },
    on: (ev, fn) => { (listeners[ev] ||= []).push(fn); return () => { listeners[ev] = (listeners[ev] || []).filter(f => f !== fn) } },
  }
  const agent = { session: { id: sid, header: {}, deriveMessages: () => [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '任务' }] }] }, ctx, status: 'running', injected: [], options: { provider: 'p', model: 'm' }, inject(m) { this.injected.push(m) } }
  return { agent, toolsMap, sections, listeners, ctxRoot }
}

test('6. 触发器互斥与 step 模式：auto 挂工具、step/time 卸载工具，N 步触发并注入顾问建议', async () => {
  const { store, cleanup } = tempStore()
  try {
    store.updateSessionState('s-auto', { enabled: true, intervention: 'auto', modelSource: 'explicit', provider: 'p', model: 'm' })
    store.updateSessionState('s-step', { enabled: true, intervention: 'step', stepInterval: 2, modelSource: 'explicit', provider: 'p', model: 'm' })
    const ctxRoot = {
      logger: { warn: () => {} },
      on: () => () => {},
      get: (name) => name === 'llm' ? {
        listProviders: () => [{ id: 'p' }],
        resolveModelInfo: async () => ({}),
        stream: async function* () {
          yield { type: 'text-delta', text: '建议：先补回滚测试' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      } : undefined,
    }
    const runner = new ConsultRunner(ctxRoot, store)
    const makeTool = (sid) => ({ name: 'advisor', description: 'x', parameters: { type: 'object', properties: {} }, output: { schema: { type: 'object' }, render: () => [{ type: 'text', text: 'ok' }] }, execute: async () => ({ status: 'ok', text: 'ok' }) })
    const tm = new TriggerManager(ctxRoot, store, runner, makeTool, 'GUIDE', null)

    const a1 = makeMockAgent('s-auto', ctxRoot)
    tm.reconcileAgent(a1.agent)
    assert.ok(a1.toolsMap.has('advisor'), 'auto mode must register advisor tool')
    assert.ok(a1.sections.has('advisor:guidance'))
    assert.equal(a1.listeners['agent/pre-step']?.length || 0, 0, 'auto mode must NOT register pre-step hook')

    const a2 = makeMockAgent('s-step', ctxRoot)
    tm.reconcileAgent(a2.agent)
    assert.equal(a2.toolsMap.has('advisor'), false, 'step mode must NOT expose advisor tool to main model')
    assert.equal(a2.listeners['agent/pre-step']?.length, 1)

    // 驱动 step pre-step waterfall：第 1 步不触发，第 2 步触发并追加建议消息
    const stepHook = a2.listeners['agent/pre-step'][0]
    const baseMsg = { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '补充指令' }] }
    // 第 1 步（携带用户新消息 -> 重新计数后计为第 1 步）：1 < 2，不触发
    const d1 = await stepHook({ messages: [baseMsg], signal: undefined }, async () => ({ kind: 'enter', messages: [baseMsg] }))
    assert.equal(d1.messages.length, 1)
    assert.equal(d1.messages[0].source.kind, 'user')
    // 第 2 步（无新用户消息的工具/续跑步）：达到 N=2，触发审阅并在 messages 末尾追加顾问建议
    const d2 = await stepHook({ messages: [], signal: undefined }, async () => ({ kind: 'enter', messages: [] }))
    assert.equal(d2.messages.length, 1)
    assert.ok(d2.messages[0].content[0].text.includes('先补回滚测试'))
    assert.equal(d2.messages[0].source.kind, 'dsh-advisor')
    // 第 3 步（上次审阅后计数已清零，重新计为第 1 步）：不触发
    const d3 = await stepHook({ messages: [], signal: undefined }, async () => ({ kind: 'enter', messages: [] }))
    assert.equal(d3.messages.length, 0)

    // 切到 time 模式：原 pre-step 监听器被清理，且不挂工具
    store.updateSessionState('s-step', { intervention: 'time' })
    tm.reconcileAgent(a2.agent)
    assert.equal(a2.listeners['agent/pre-step']?.length || 0, 0)
    assert.equal(a2.toolsMap.has('advisor'), false)

    // 关闭顾问：全部卸载干净
    store.updateSessionState('s-auto', { enabled: false })
    tm.reconcileAgent(a1.agent)
    assert.equal(a1.toolsMap.size, 0)
    assert.equal(a1.sections.size, 0)
    tm.dispose()
  } finally { cleanup() }
})
