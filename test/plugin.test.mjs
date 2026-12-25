import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, name } from '../lib/index.js'
import { makeFakeAgent, withHttpRoutes } from './_helpers.mjs'

const tick = (ms = 20) => new Promise(r => setTimeout(r, ms))

function makeLlm({ reply = '顾问回复：先补测试。', failStream = null } = {}) {
  const streamCalls = []
  const llm = {
    streamCalls,
    listProviders: () => [{ id: 'adv-p', name: 'Advisor Provider' }, { id: 'main-p', name: 'Main Provider' }],
    async listModels(provider) {
      if (provider === 'adv-p') return [{ id: 'adv-m', name: 'Advisor Model', inputModalities: ['text'] }]
      if (provider === 'main-p') return [{ id: 'main-m', name: 'Main Model' }]
      return []
    },
    async resolveModelInfo(provider, model) {
      return { name: model, context: { contextWindow: 128000 }, reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' }, inputModalities: ['text'] }
    },
    stream(options) {
      streamCalls.push(options)
      return (async function* () {
        if (failStream) throw failStream
        yield { type: 'text-delta', text: reply }
        yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 5 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  return llm
}

async function boot({ agent, llm, configured = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-advisor-plugin-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const fake = agent || makeFakeAgent()
  const fakeLlm = llm || makeLlm()
  const pendingRoutes = []
  const webServer = {
    register(route) { pendingRoutes.push(route); return () => { const i = pendingRoutes.indexOf(route); if (i >= 0) pendingRoutes.splice(i, 1) } },
  }
  const listeners = new Map()
  const effectDisposers = []
  const agents = {
    list: () => [fake.agent],
    get: (id) => id === fake.agent.session.id ? fake.agent : undefined,
  }
  const logs = []
  const logger = (ns) => logger
  logger.warn = (...args) => logs.push(['warn', ...args])
  logger.info = (...args) => logs.push(['info', ...args])
  logger.error = (...args) => logs.push(['error', ...args])
  logger.debug = (...args) => logs.push(['debug', ...args])
  const services = { agents, llm: fakeLlm, webServer, logger }
  const ctx = {
    logger,
    get(name) { return services[name] },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(fn)
      return () => listeners.get(event)?.delete(fn)
    },
    async emit(event, ...args) {
      for (const fn of [...(listeners.get(event) || [])]) await fn(...args)
    },
    effect(fn) {
      const d = fn()
      if (typeof d === 'function') effectDisposers.push(d)
      return () => { if (typeof d === 'function') d() }
    },
    inject(deps, callback) {
      const child = Object.create(ctx)
      child.webServer = webServer
      callback(child)
      return () => {}
    },
  }
  if (configured) apply(ctx, {})
  await tick()
  const teardown = async () => {
    for (const d of effectDisposers.splice(0).reverse()) { try { await d() } catch (e) { /* ignore */ } }
    for (const set of listeners.values()) set.clear()
    if (previousHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousHome
    rmSync(dir, { recursive: true, force: true })
  }
  const runHttp = async (fn) => withHttpRoutes((fakeServer) => {
    for (const route of pendingRoutes) fakeServer.register(route)
  }, fn)
  return { dir, fake, fakeLlm, pendingRoutes, ctx, logs, teardown, runHttp, services }
}

const WRITE_HEADERS = { 'Content-Type': 'application/json', 'X-DSH-Advisor': '1' }
const sid = 'session-test'

test('host plugin exposes its name, registers exact authenticated API + SSE routes, and binds existing agents', async () => {
  assert.equal(name, 'dsh-advisor')
  const b = await boot()
  try {
    assert.ok(b.pendingRoutes.some(r => r.path === '/dsh-advisor/api' && r.kind === 'exact' && r.auth === 'required'))
    assert.ok(b.pendingRoutes.some(r => r.path === '/dsh-advisor/api/events' && r.kind === 'exact' && r.auth === 'required'))
    await b.runHttp(async ({ request }) => {
      const res = await request('/dsh-advisor/api?action=state&sessionId=' + sid)
      assert.equal(res.status, 200)
      assert.equal(res.data.settings.defaultEnabled, false)
      assert.equal(res.data.session.sessionId, sid)
      assert.equal(res.data.agent.live, true)
      assert.deepEqual(res.data.mainModel, { provider: 'main-p', model: 'main-m' })
      assert.ok(res.data.limits)
      const ping = await request('/dsh-advisor/api?action=ping')
      assert.equal(ping.data.ok, true)
      const missing = await request('/dsh-advisor/api?action=nope')
      assert.equal(missing.status, 400)
      const notFound = await request('/nope')
      assert.equal(notFound.status, 404)
    })
  } finally { await b.teardown() }
})

test('GET/SSE state is read-only (no arbitrary session state files) and secret-free', async () => {
  const b = await boot()
  try {
    await b.runHttp(async ({ request }) => {
      const sessionsDir = join(b.dir, 'advisor', 'sessions')
      const before = existsSync(sessionsDir) ? readdirSync(sessionsDir).sort() : []
      const res = await request('/dsh-advisor/api?action=state&sessionId=' + 'never-seen')
      assert.equal(res.status, 200)
      assert.equal(res.data.agent.live, false)
      const after = existsSync(sessionsDir) ? readdirSync(sessionsDir).sort() : []
      assert.deepEqual(after, before, 'GET must not create a session file for an unknown id')
      assert.doesNotMatch(res.text, /apiKey|api_key|Bearer |baseURL|authorization/i)
      const bad = await request('/dsh-advisor/api?action=state&sessionId=' + encodeURIComponent('bad id'))
      assert.equal(bad.status, 400)
    })
  } finally { await b.teardown() }
})

test('catalog endpoint returns whitelisted model metadata and supports refresh', async () => {
  const b = await boot()
  try {
    await b.runHttp(async ({ request }) => {
      const res = await request('/dsh-advisor/api?action=catalog')
      assert.equal(res.status, 200)
      const ids = res.data.groups.map(g => g.id)
      assert.deepEqual(ids.sort(), ['adv-p', 'main-p'])
      const adv = res.data.groups.find(g => g.id === 'adv-p')
      assert.deepEqual(adv.models.map(m => m.model), ['adv-m'])
      assert.ok(Array.isArray(adv.models[0].reasoningEfforts))
      assert.ok(res.data.fetchedAt)
      const refresh = await request('/dsh-advisor/api?action=catalog&refresh=1')
      assert.equal(refresh.status, 200)
    })
  } finally { await b.teardown() }
})

test('POST endpoints enforce same-origin marker, JSON content-type, and reject cross-origin requests', async () => {
  const b = await boot()
  try {
    await b.runHttp(async ({ request }) => {
      const base = '/dsh-advisor/api?action=session'
      const body = { sessionId: sid, patch: { enabled: true } }
      const ok = await request(base, { method: 'POST', body, headers: WRITE_HEADERS })
      assert.equal(ok.status, 200)
      assert.equal(ok.data.session.enabled, true)

      const noMarker = await request(base, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } })
      assert.equal(noMarker.status, 403)
      const badType = await request(base, { method: 'POST', body, headers: { 'Content-Type': 'text/plain', 'X-DSH-Advisor': '1' } })
      assert.equal(badType.status, 415)
      const cross = await request(base, { method: 'POST', body, headers: { ...WRITE_HEADERS, Origin: 'http://evil.example' } })
      assert.equal(cross.status, 403)
      const crossGet = await request('/dsh-advisor/api?action=state&sessionId=' + sid, { headers: { Origin: 'http://evil.example' } })
      assert.equal(crossGet.status, 403)
      const crossSite = await request(base, { method: 'POST', body, headers: { ...WRITE_HEADERS, 'Sec-Fetch-Site': 'cross-site' } })
      assert.equal(crossSite.status, 403)
      const getMethod = await request(base)
      assert.equal(getMethod.status, 400) // GET treats ?action=session as unknown GET action
      const put = await request(base, { method: 'PUT', body })
      assert.equal(put.status, 405)
      const badJson = await request(base, { method: 'POST', body: '{not-json', headers: WRITE_HEADERS })
      assert.equal(badJson.status, 400)
      const huge = await request(base, { method: 'POST', body: JSON.stringify({ pad: 'x'.repeat(70 * 1024) }), headers: WRITE_HEADERS })
      assert.ok([400, 413].includes(huge.status))
    })
  } finally { await b.teardown() }
})

test('session API saves independent state, validates inputs, and switches auto tool registration', async () => {
  const b = await boot()
  try {
    await b.runHttp(async ({ request }) => {
      const r = await request('/dsh-advisor/api?action=session', { method: 'POST', headers: WRITE_HEADERS, body: {
        sessionId: sid, patch: { enabled: true, modelSource: 'explicit', provider: 'adv-p', model: 'adv-m', intervention: 'auto' },
      } })
      assert.equal(r.status, 200)
      assert.equal(r.data.session.provider, 'adv-p')
      assert.equal(r.data.session.model, 'adv-m')
      assert.ok(existsSync(join(b.dir, 'advisor', 'sessions')))
      await tick()
      assert.ok(b.fake.state.tools.has('advisor'), 'auto mode registers the advisor tool after reconcile')
      assert.equal(b.fake.state.tools.get('advisor').output.schema.required.includes('text'), true)

      const bad = await request('/dsh-advisor/api?action=session', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, patch: { evil: 1 } } })
      assert.equal(bad.status, 400)
      const ledWithoutModel = await request('/dsh-advisor/api?action=session', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, patch: { modelSource: 'follow-main' } } })
      assert.equal(ledWithoutModel.status, 200)
      const ledBad = await request('/dsh-advisor/api?action=session', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, patch: { enabled: true, intervention: 'led' } } })
      assert.equal(ledBad.status, 400)
      assert.match(ledBad.data.error, /明确的顾问模型/)

      const badId = await request('/dsh-advisor/api?action=session', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: 'bad id', patch: { enabled: true } } })
      assert.equal(badId.status, 400)
    })
  } finally { await b.teardown() }
})

test('settings API persists defaults for new sessions, reset restores defaults, and globals never rewrite an existing session', async () => {
  const b = await boot()
  try {
    await b.runHttp(async ({ request }) => {
      const save = await request('/dsh-advisor/api?action=settings', { method: 'POST', headers: WRITE_HEADERS, body: { values: { defaultEnabled: true, defaultIntervention: 'step', stepInterval: 7, timeoutMs: 30000 } } })
      assert.equal(save.status, 200)
      assert.equal(save.data.settings.defaultEnabled, true)
      assert.equal(save.data.settings.stepInterval, 7)

      const s0 = await request('/dsh-advisor/api?action=session&sessionId=' + sid, { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, patch: { stepInterval: 2, intervention: 'step', enabled: true } } })
      assert.equal(s0.data.session.stepInterval, 2)
      const save2 = await request('/dsh-advisor/api?action=settings', { method: 'POST', headers: WRITE_HEADERS, body: { values: { stepInterval: 19 } } })
      assert.equal(save2.data.settings.stepInterval, 19)
      const unchanged = await request('/dsh-advisor/api?action=state&sessionId=' + sid)
      assert.equal(unchanged.data.session.stepInterval, 2, 'existing session keeps its own value')

      const fresh = await request('/dsh-advisor/api?action=catalog') // just exercise another GET
      assert.equal(fresh.status, 200)

      const bad = await request('/dsh-advisor/api?action=settings', { method: 'POST', headers: WRITE_HEADERS, body: { values: { timeoutMs: 5 } } })
      assert.equal(bad.status, 400)

      const reset = await request('/dsh-advisor/api?action=reset-settings', { method: 'POST', headers: WRITE_HEADERS, body: {} })
      assert.equal(reset.status, 200)
      assert.equal(reset.data.settings.defaultEnabled, false)
      assert.equal(reset.data.settings.stepInterval, 5)
      assert.equal(reset.data.settings.timeoutMs, 120000)
    })
  } finally { await b.teardown() }
})

test('direct ask returns advice through the isolated stream, stores lastAsk, and refuses offline sessions', async () => {
  const b = await boot()
  try {
    await b.runHttp(async ({ request }) => {
      const ask = await request('/dsh-advisor/api?action=ask', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, question: '该先做哪个？' } })
      assert.equal(ask.status, 200)
      assert.equal(ask.data.result.status, 'ok')
      assert.equal(ask.data.result.text, '顾问回复：先补测试。')
      assert.equal(ask.data.session.lastAsk.question, '该先做哪个？')
      assert.equal(ask.data.session.lastAsk.status, 'ok')
      assert.equal(b.fakeLlm.streamCalls.length, 1)
      const req = b.fakeLlm.streamCalls[0]
      assert.equal('tools' in req, false); assert.equal('sessionId' in req, false); assert.equal('purpose' in req, false)
      assert.match(req.messages[0].content[0].text, /该先做哪个？/)

      const empty = await request('/dsh-advisor/api?action=ask', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, question: '   ' } })
      assert.equal(empty.status, 400)
      const offline = await request('/dsh-advisor/api?action=ask', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: 'offline-session', question: 'hi' } })
      assert.equal(offline.status, 409)
    })
  } finally { await b.teardown() }
})

test('auto tool advice can be applied to the main conversation as a confirmed follow-up', async () => {
  const b = await boot()
  try {
    await b.runHttp(async ({ request }) => {
      const set = await request('/dsh-advisor/api?action=session', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, patch: { enabled: true, modelSource: 'explicit', provider: 'adv-p', model: 'adv-m', intervention: 'auto' } } })
      assert.equal(set.status, 200)
      await tick()
      const tool = b.fake.state.tools.get('advisor')
      assert.ok(tool)
      const result = await tool.execute({ focus: '检查测试' }, { signal: new AbortController().signal })
      assert.equal(result.status, 'ok')
      assert.equal(result.text, '顾问回复：先补测试。')

      const state = await request('/dsh-advisor/api?action=state&sessionId=' + sid)
      assert.equal(state.data.session.lastReview.text, '顾问回复：先补测试。')
      assert.equal(state.data.session.lastReview.delivered, true)

      const applyRes = await request('/dsh-advisor/api?action=apply', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid } })
      assert.equal(applyRes.status, 200)
      assert.equal(applyRes.data.ok, true)
      assert.equal(b.fake.state.followups.length, 1)
      const msg = b.fake.state.followups[0]
      assert.equal(msg.role, 'user')
      assert.equal(msg.source.kind, 'dsh-advisor')
      assert.equal(msg.source.kind === 'user', false)
      assert.match(msg.content[0].text, /用户已确认参考以下独立顾问的建议/)
      assert.match(msg.content[0].text, /顾问回复：先补测试。/)
    })
  } finally { await b.teardown() }
})

test('consultant-led endpoint switches the main model and handoff restores it + forwards the advisor plan', async () => {
  const b = await boot()
  try {
    await b.runHttp(async ({ request }) => {
      const enter = await request('/dsh-advisor/api?action=session', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, patch: {
        enabled: true, modelSource: 'explicit', provider: 'adv-p', model: 'adv-m', intervention: 'led',
      } } })
      assert.equal(enter.status, 200, JSON.stringify(enter.data))
      assert.equal(b.fake.state.model.provider, 'adv-p')
      assert.equal(b.fake.state.model.model, 'adv-m')
      assert.equal(enter.data.agent.ledActive, true)
      assert.ok(b.fake.state.sections.has('advisor:consultant-led'))
      assert.equal(b.fake.state.tools.has('advisor'), false)

      // The advice card may show a direct answer (or any stored advice) while the transcript
      // contains unrelated assistant text. Handoff must send the CARD's text, not the transcript tail.
      b.fake.state.messages.push({ role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '这是一条主模型旧回复，不应被当成交接内容。' }] })
      const asked = await request('/dsh-advisor/api?action=ask', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, question: '该先迁移哪一步？' } })
      assert.equal(asked.status, 200)
      const ask = asked.data.session.lastAsk
      assert.equal(ask.trigger, 'direct')
      assert.ok(ask.usage && ask.usage.outputTokens > 0, 'direct answers keep independent usage')
      const handoff = await request('/dsh-advisor/api?action=handoff', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, ask: true, adviceId: ask.id } })
      assert.equal(handoff.status, 200, JSON.stringify(handoff.data))
      assert.equal(handoff.data.session.intervention, 'auto')
      assert.equal(b.fake.state.model.provider, 'main-p')
      assert.equal(b.fake.state.model.model, 'main-m')
      assert.equal(handoff.data.agent.ledActive, false)
      assert.equal(b.fake.state.followups.length, 1)
      assert.match(b.fake.state.followups[0].content[0].text, /顾问回复：先补测试/)
      assert.doesNotMatch(b.fake.state.followups[0].content[0].text, /主模型旧回复/)
      assert.match(b.fake.state.followups[0].content[0].text, /用户已确认/)
      assert.equal(b.fake.state.sections.has('advisor:consultant-led'), false)

      // Enter led again then restore via the explicit endpoint
      const enter2 = await request('/dsh-advisor/api?action=session', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, patch: { enabled: true, intervention: 'led' } } })
      assert.equal(enter2.status, 200)
      assert.equal(b.fake.state.model.provider, 'adv-p')
      const restore = await request('/dsh-advisor/api?action=restore-model', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid } })
      assert.equal(restore.status, 200)
      assert.equal(restore.data.session.intervention, 'auto')
      assert.equal(b.fake.state.model.provider, 'main-p')
    })
  } finally { await b.teardown() }
})

test('session reset uses current defaults; cancel and unknown actions answer safely; hot reload leaves no routes/tools behind', async () => {
  const b = await boot()
  try {
    await b.runHttp(async ({ request }) => {
      await request('/dsh-advisor/api?action=session', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, patch: { enabled: true, modelSource: 'explicit', provider: 'adv-p', model: 'adv-m' } } })
      await tick()
      await request('/dsh-advisor/api?action=settings', { method: 'POST', headers: WRITE_HEADERS, body: { values: { defaultEnabled: true, stepInterval: 9 } } })
      const reset = await request('/dsh-advisor/api?action=reset-session', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid } })
      assert.equal(reset.status, 200)
      assert.equal(reset.data.session.stepInterval, 9)
      assert.equal(reset.data.session.enabled, true)
      assert.equal(reset.data.session.modelSource, 'follow-main')

      const cancel = await request('/dsh-advisor/api?action=cancel', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, kind: 'direct' } })
      assert.equal(cancel.status, 200)
      const unknown = await request('/dsh-advisor/api?action=unknown', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid } })
      assert.equal(unknown.status, 400)
    })
    assert.ok(b.pendingRoutes.length >= 2)
    await b.teardown()
    assert.equal(b.pendingRoutes.length, 0, 'routes unregistered on plugin dispose')
    assert.equal(b.fake.state.tools.has('advisor'), false)
  } finally { await b.teardown() }
})
test('a rejected session patch does not create a state file for an unseen session id', async () => {
  const b = await boot()
  try {
    const dir = join(b.dir, 'advisor', 'sessions')
    const before = existsSync(dir) ? readdirSync(dir).sort() : []
    await b.runHttp(async ({ request }) => {
      const res = await request('/dsh-advisor/api?action=session', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: 'unseen-bad', patch: { timeooout: 5 } } })
      assert.equal(res.status, 400)
      const state = await request('/dsh-advisor/api?action=state&sessionId=unseen-bad')
      assert.equal(state.status, 200)
    })
    const after = existsSync(dir) ? readdirSync(dir).sort() : []
    assert.deepEqual(after, before, 'no session state written for a rejected patch or read-only GET')
  } finally { await b.teardown() }
})


test('P0-2/P1-1 over HTTP: failed/offline restore is surfaced (409, record kept), handoff never lands on the advisor model, stale advice id rejected', async () => {
  const b = await boot()
  try {
    await b.runHttp(async ({ request }) => {
      let r = await request('/dsh-advisor/api?action=session', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, patch: {
        enabled: true, modelSource: 'explicit', provider: 'adv-p', model: 'adv-m', intervention: 'led',
      } } })
      assert.equal(r.status, 200, JSON.stringify(r.data))
      r = await request('/dsh-advisor/api?action=ask', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, question: '为什么？' } })
      assert.equal(r.status, 200)
      const ask = r.data.session.lastAsk
      assert.equal(ask.trigger, 'direct')
      assert.equal(ask.usage.outputTokens, 5)

      const originalSelect = b.fake.agent.model.select
      b.fake.agent.model.select = (sel) => { if (sel.model === 'main-m') throw new Error('select exploded'); return originalSelect(sel) }
      const h = await request('/dsh-advisor/api?action=handoff', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, ask: true, adviceId: ask.id } })
      assert.equal(h.status, 409)
      assert.match(h.data.error, /无法切回原执行模型/)
      assert.equal(b.fake.state.followups.length, 0, 'no handoff prompt may be sent to the advisor model')
      let st = await request('/dsh-advisor/api?action=state&sessionId=' + sid)
      assert.equal(st.data.session.intervention, 'auto')
      assert.equal(st.data.agent.ledActive, false)
      assert.equal(st.data.agent.pendingRestore, true)
      assert.equal(st.data.session.previousMainModel.model, 'main-m')
      assert.equal(b.fake.state.model.model, 'adv-m', 'restore failed -> still advisor model')

      // apply is refused while restore is pending
      const blockedApply = await request('/dsh-advisor/api?action=apply', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, ask: true } })
      assert.equal(blockedApply.status, 409)
      assert.equal(blockedApply.data.code, 'RESTORE_PENDING')
      assert.equal(b.fake.state.followups.length, 0)

      // offline restore is refused instead of pretending success
      b.fake.agent.model.select = originalSelect
      const originalGet = b.services.agents.get
      b.services.agents.get = () => undefined
      const off = await request('/dsh-advisor/api?action=restore-model', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid } })
      assert.equal(off.status, 409)
      assert.match(off.data.error, /不在运行中/)
      b.services.agents.get = originalGet

      // retry restore now succeeds and clears the pending record
      const restored = await request('/dsh-advisor/api?action=restore-model', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid } })
      assert.equal(restored.status, 200)
      assert.equal(b.fake.state.model.model, 'main-m')
      assert.equal(restored.data.session.previousMainModel, null)

      // stale advice id must not hand over a different text than the card showed
      const stale = await request('/dsh-advisor/api?action=apply', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, ask: true, adviceId: 'stale-id' } })
      assert.equal(stale.status, 409)
      assert.equal(stale.data.code, 'ADVICE_STALE')
      assert.equal(b.fake.state.followups.length, 0)

      // the exact stored answer is forwarded with its id
      const ok = await request('/dsh-advisor/api?action=handoff', { method: 'POST', headers: WRITE_HEADERS, body: { sessionId: sid, ask: true, adviceId: ask.id } })
      assert.equal(ok.status, 200, JSON.stringify(ok.data))
      assert.equal(b.fake.state.followups.length, 1)
      assert.equal(ask.text, '顾问回复：先补测试。')
      assert.ok(b.fake.state.followups[0].content[0].text.includes(ask.text), 'the exact card text is handed over')
    })
  } finally { await b.teardown() }
})

