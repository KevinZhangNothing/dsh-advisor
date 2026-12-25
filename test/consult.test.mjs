import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AdvisorStore } from '../lib/core/store.js'
import { AdvisorRunner, capReviewText, normalizeUsage, reviewPrompt, directPrompt, REVIEW_MAX_CHARS } from '../lib/consult.js'
import { REVIEW_TASK_CONTRACT, DIRECT_TASK_CONTRACT, CONSULTANT_CORE_POLICY } from '../lib/core/prompts.js'

function env({ chunks, stream, caps, now = () => 1000 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-advisor-run-'))
  const store = new AdvisorStore({ homeDir: dir, now })
  store.updateSession('s1', { modelSource: 'explicit', provider: 'adv-p', model: 'adv-m', enabled: true })
  const calls = []
  const defaultCaps = {
    name: 'Adv M', contextWindow: 128000,
    reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' },
    inputModalities: ['text', 'image'],
  }
  const llm = {
    listProviders: () => [{ id: 'adv-p', name: 'Adv' }, { id: 'main-p', name: 'Main' }],
    async listModels() { return [] },
    async resolveModelInfo(provider, model) {
      if (caps && caps[provider + '/' + model] === null) throw new Error('model unavailable')
      return (caps && caps[provider + '/' + model]) || defaultCaps
    },
    stream(options) {
      calls.push(options)
      if (stream) return stream(options)
      return (async function* () {
        let finish = { kind: 'stop' }
        for (const chunk of chunks || []) {
          if (chunk.type === 'finish') finish = chunk.reason
          else yield chunk
        }
        yield { type: 'finish', reason: finish }
      })()
    },
  }
  const runner = new AdvisorRunner({
    getLlm: () => llm, store, now,
    resolveMainModel: () => ({ provider: 'main-p', model: 'main-m' }),
  })
  return { dir, store, llm, runner, calls, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('a basic review is an isolated llm.stream call with policy + review contract and no tools', async () => {
  const e = env({ chunks: [{ type: 'text-delta', text: '先验证再改动。' }, { type: 'usage', usage: { inputTokens: 11, outputTokens: 3, cacheReadTokens: 2 } }] })
  try {
    const result = await e.runner.run({ sessionId: 's1', transcript: '<<<USER>>>\n请帮我重构。', trigger: 'auto', markDelivered: true })
    assert.equal(result.status, 'ok')
    assert.equal(result.text, '先验证再改动。')
    assert.equal(result.trigger, 'auto')
    assert.equal(result.modelLabel, 'adv-p/adv-m')
    assert.equal(e.calls.length, 1)
    const req = e.calls[0]
    assert.equal(req.provider, 'adv-p'); assert.equal(req.model, 'adv-m')
    assert.equal('tools' in req, false)
    assert.equal('purpose' in req, false)
    assert.equal('sessionId' in req, false)
    assert.equal(req.maxTokens, 1024)
    assert.ok(req.system.includes(CONSULTANT_CORE_POLICY.slice(0, 60)))
    assert.ok(req.system.includes(REVIEW_TASK_CONTRACT.slice(0, 40)))
    assert.ok(!req.system.includes(DIRECT_TASK_CONTRACT.slice(0, 40)))
    assert.equal(req.messages.length, 1)
    assert.equal(req.messages[0].role, 'user')
    assert.match(req.messages[0].content[0].text, /请帮我重构/)
    assert.deepEqual(result.usage, { inputTokens: 11, outputTokens: 3, cacheReadTokens: 2 })
    const stored = e.store.getSessionState('s1').lastReview
    assert.equal(stored.delivered, true)
    assert.equal(stored.text, result.text)
    assert.equal((e.store.getSessionState('s1').lastReview || {}).provider, 'adv-p')
    assert.equal(e.runner.usageTotals.calls, 1)
    assert.equal(e.runner.usageTotals.inputTokens, 11)
  } finally { e.cleanup() }
})

test('reasoning deltas are counted but never mixed into visible advice', async () => {
  const e = env({ chunks: [
    { type: 'reasoning-delta', text: 'THINK-SECRET' },
    { type: 'text-delta', text: '可见建议' },
    { type: 'reasoning-delta', text: 'more' },
  ] })
  try {
    const result = await e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'auto' })
    assert.equal(result.text, '可见建议')
    assert.equal(result.reasoningChars, 'THINK-SECRETmore'.length)
    assert.doesNotMatch(result.text, /THINK-SECRET/)
    assert.doesNotMatch(e.store.getSessionState('s1').lastReview.text, /THINK-SECRET/)
  } finally { e.cleanup() }
})

test('finish error / aborted resolves unavailable, stores lastAttempt, and does not throw', async () => {
  for (const kind of ['error', 'aborted']) {
    const e = env({ chunks: [{ type: 'finish', reason: { kind, failure: { message: 'upstream 503', code: 'UPSTREAM' } } }] })
    try {
      const result = await e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'auto' })
      assert.equal(result.status, 'unavailable')
      assert.match(result.message, /upstream 503/)
      assert.equal(e.store.getSessionState('s1').lastReview, null)
      assert.equal(e.store.getSessionState('s1').lastAttempt.status, 'unavailable')
    } finally { e.cleanup() }
  }
})

test('a provider error carrying a credential is redacted from the user-facing failure', async () => {
  const e = env({ stream: () => (async function* () { throw new Error('invalid api_key=sk-abcdefghijklmnopqrstuv') })() })
  try {
    const result = await e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'auto' })
    assert.equal(result.status, 'unavailable')
    assert.doesNotMatch(result.message, /sk-abcdefghijklmnopqrstuv/)
    assert.doesNotMatch(JSON.stringify(e.store.getSessionState('s1').lastAttempt), /sk-abcdefghijklmnopqrstuv/)
  } finally { e.cleanup() }
})

test('timeout aborts the stream and returns status=timeout promptly', async () => {
  const e = env({ stream: (options) => (async function* () {
    await new Promise((resolve, reject) => {
      if (options.signal.aborted) reject(new Error('aborted')); else options.signal.addEventListener('abort', () => reject(new Error('aborted')))
    })
  })() })
  try {
    // The runner's timeout timer is unref'd; hold the event loop open (Node 22
    // otherwise reports the pending promise as cancelledByParent).
    const keepAlive = setTimeout(() => {}, 5000)
    const started = Date.now()
    const result = await e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'time', timeoutMs: 80 })
    assert.equal(result.status, 'timeout')
    assert.equal(result.text, '')
    assert.match(result.message, /超时/)
    assert.ok(Date.now() - started < 1000)
    assert.equal(e.runner.inflight.size, 0)
    clearTimeout(keepAlive)
  } finally { e.cleanup() }
})

test('caller cancellation returns cancelled and clears in-flight state', async () => {
  const e = env({ stream: (options) => (async function* () {
    await new Promise((resolve, reject) => {
      if (options.signal.aborted) reject(new Error('aborted')); else options.signal.addEventListener('abort', () => reject(new Error('aborted')))
    })
  })() })
  try {
    const controller = new AbortController()
    const keepAlive = setTimeout(() => {}, 5000)
    const promise = e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'auto', callerSignal: controller.signal })
    setTimeout(() => controller.abort(), 30)
    const result = await promise
    assert.equal(result.status, 'cancelled')
    assert.equal(e.runner.inflight.size, 0)
    clearTimeout(keepAlive)
  } finally { e.cleanup() }
})

test('max-tokens and over-long review text are capped and clearly marked', async () => {
  const long = Array.from({ length: 60 }, (_, i) => '段落' + i + ' ' + '长'.repeat(80)).join('\n\n')
  const e = env({ chunks: [{ type: 'text-delta', text: long }, { type: 'finish', reason: { kind: 'max-tokens' } }] })
  try {
    const result = await e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'auto' })
    assert.equal(result.status, 'ok')
    assert.equal(result.truncated, true)
    assert.ok(result.text.length <= REVIEW_MAX_CHARS + 80)
    assert.match(result.text, /已截断/)
    assert.equal((result.text.match(/注：顾问输出/g) || []).length, 1)
  } finally { e.cleanup() }
})

test('capReviewText cuts at a paragraph boundary when possible and never grows text', () => {
  const short = capReviewText('ok')
  assert.deepEqual(short, { text: 'ok', capped: false })
  const paragraphs = ('a'.repeat(1500) + '\n\n' + 'b'.repeat(1200))
  const capped = capReviewText(paragraphs, 2000)
  assert.equal(capped.capped, true)
  assert.ok(capped.text.startsWith('a'.repeat(1500) + '\n\n[注'))
  assert.ok(capped.text.length <= 2000, 'cut stays within cap when a paragraph boundary is available')
})

test('normalizeUsage falls back to estimates without NaN and preserves cache counters', () => {
  assert.deepEqual(normalizeUsage(null, 5, 7), { inputTokens: 5, outputTokens: 7, cacheReadTokens: 0 })
  const u = normalizeUsage({ inputTokens: 9, outputTokens: 2, reasoningTokens: 4 }, 5, 7)
  assert.equal(u.inputTokens, 9); assert.equal(u.reasoningTokens, 4)
})

test('direct consultation works even with an empty transcript and stores lastAsk, not lastReview', async () => {
  const e = env({ chunks: [{ type: 'text-delta', text: '建议直接选方案 A。' }] })
  try {
    const result = await e.runner.run({ sessionId: 's1', mode: 'direct', trigger: 'direct', transcript: '', question: '我该选 A 还是 B？' })
    assert.equal(result.status, 'ok')
    const req = e.calls[0]
    assert.ok(req.system.includes(DIRECT_TASK_CONTRACT.slice(0, 40)))
    assert.doesNotMatch(req.system, new RegExp(REVIEW_TASK_CONTRACT.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.match(req.messages[0].content[0].text, /我该选 A 还是 B？/)
    assert.match(req.messages[0].content[0].text, /（暂无对话）/)
    const state = e.store.getSessionState('s1')
    assert.equal(state.lastAsk.text, '建议直接选方案 A。')
    assert.equal(state.lastAsk.question, '我该选 A 还是 B？')
    assert.equal(state.lastReview, null)
    assert.equal(state.lastAsk.status, 'ok')
  } finally { e.cleanup() }
})

test('review budget maxReviewsPerTurn blocks further automatic reviews until reset', async () => {
  const e = env({ chunks: [{ type: 'text-delta', text: 'ok' }] })
  try {
    e.store.saveGlobal({ maxReviewsPerTurn: 1 })
    const first = await e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'step' })
    assert.equal(first.status, 'ok')
    const second = await e.runner.run({ sessionId: 's1', transcript: 'USER2', trigger: 'step' })
    assert.equal(second.status, 'skipped')
    assert.match(second.message, /上限/)
    assert.equal(e.calls.length, 1)
    e.store.getRuntime('s1').reviewsThisTurn = 0
    const third = await e.runner.run({ sessionId: 's1', transcript: 'USER3', trigger: 'step' })
    assert.equal(third.status, 'ok')
  } finally { e.cleanup() }
})

test('a concurrent review for the same session is skipped instead of double-billed', async () => {
  let release
  const gate = new Promise(r => { release = r })
  const e = env({ stream: () => (async function* () { await gate; yield { type: 'text-delta', text: 'done' }; yield { type: 'finish', reason: { kind: 'stop' } } })() })
  try {
    const first = e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'auto' })
    await new Promise(r => setTimeout(r, 20))
    const second = await e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'auto' })
    assert.equal(second.status, 'skipped')
    assert.match(second.message, /上一个问题/)
    release()
    const done = await first
    assert.equal(done.status, 'ok')
  } finally { e.cleanup() }
})

test('follow-main resolves the live main model, and missing main model fails cleanly', async () => {
  const e = env({ chunks: [{ type: 'text-delta', text: 'ok' }] })
  try {
    e.store.updateSession('s1', { modelSource: 'follow-main' })
    const ok = await e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'auto' })
    assert.equal(ok.status, 'ok')
    assert.equal(ok.modelLabel, 'main-p/main-m')
    e.runner.resolveMainModel = () => null
    const bad = await e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'auto' })
    assert.equal(bad.status, 'unavailable')
    assert.match(bad.message, /主模型/)
  } finally { e.cleanup() }
})

test('an explicit model that cannot resolve fails gracefully without calling stream', async () => {
  const e = env({ caps: { 'adv-p/adv-m': null }, chunks: [{ type: 'text-delta', text: 'ok' }] })
  try {
    const result = await e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'auto' })
    assert.equal(result.status, 'unavailable')
    assert.match(result.message, /模型不可用|不可用/)
    assert.equal(e.calls.length, 0)
  } finally { e.cleanup() }
})

test('reasoningEffort is forwarded only when the model advertises it', async () => {
  const e = env({ chunks: [{ type: 'text-delta', text: 'ok' }] })
  try {
    e.store.updateSession('s1', { reasoningEffort: 'high' })
    await e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'auto' })
    assert.equal(e.calls[0].reasoningEffort, 'high')
    e.store.updateSession('s1', { reasoningEffort: 'custom-effort' })
    await e.runner.run({ sessionId: 's1', transcript: 'USER2', trigger: 'auto' })
    assert.equal('reasoningEffort' in e.calls[1], false)
  } finally { e.cleanup() }
})

test('images are passed only to models that support them and never when includeImages=false', async () => {
  const image = { type: 'image', attachment: { attachmentId: 'a1' } }
  const e = env({ chunks: [{ type: 'text-delta', text: 'ok' }] })
  try {
    await e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'auto', images: [image] })
    assert.equal(e.calls[0].messages[0].content.length, 2)
    assert.equal(e.calls[0].messages[0].content[1].type, 'image')
    e.store.saveGlobal({ includeImages: false })
    await e.runner.run({ sessionId: 's1', transcript: 'USER2', trigger: 'auto', images: [image] })
    assert.equal(e.calls[1].messages[0].content.length, 1)
    e.store.saveGlobal({ includeImages: true })
    e.llm.resolveModelInfo = async () => ({ name: 'text-only', context: { contextWindow: 128000 }, inputModalities: ['text'] })
    e.runner.capabilities.clear()
    await e.runner.run({ sessionId: 's1', transcript: 'USER3', trigger: 'auto', images: [image] })
    assert.equal(e.calls[2].messages[0].content.length, 1)
  } finally { e.cleanup() }
})

test('a provider rejecting image content is retried once as text-only', async () => {
  let n = 0
  const e = env({ stream: (options) => (async function* () {
    n++
    if (options.messages[0].content.some(b => b.type === 'image')) throw new Error('image content unsupported')
    yield { type: 'text-delta', text: 'retry worked' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })() })
  try {
    const image = { type: 'image', attachment: { attachmentId: 'a1' } }
    const result = await e.runner.run({ sessionId: 's1', transcript: 'USER', trigger: 'auto', images: [image] })
    assert.equal(result.status, 'ok')
    assert.equal(result.text, 'retry worked')
    assert.equal(result.usedImages, 0)
    assert.equal(n, 2)
  } finally { e.cleanup() }
})

test('prompt builders include focus and previous advice but keep language out of the user prompt', () => {
  const p = reviewPrompt('TRANSCRIPT', { focus: 'FOCUS-X', previousAdvice: 'PREVIOUS-Y' })
  assert.match(p, /FOCUS-X/); assert.match(p, /PREVIOUS-Y/); assert.match(p, /TRANSCRIPT/)
  const d = directPrompt('', 'Question?')
  assert.match(d, /Question\?/); assert.match(d, /暂无对话/)
})
