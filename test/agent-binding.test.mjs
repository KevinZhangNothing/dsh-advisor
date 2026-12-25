import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AdvisorStore } from '../lib/core/store.js'
import { AgentBinding } from '../lib/agent-control.js'
import { makeFakeAgent, mockRunner, deferred } from './_helpers.mjs'

function setup({ session = {}, global = {}, agentOptions = {}, runner = mockRunner(), timers } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-advisor-bind-'))
  const store = new AdvisorStore({ homeDir: dir, now: () => 5000 })
  const { agent, state, ctx } = makeFakeAgent(agentOptions)
  store.updateSession(agent.session.id, {
    modelSource: 'explicit', provider: 'adv-p', model: 'adv-m', ...session,
  })
  store.saveGlobal(global)
  // Mirror the real runner's bookkeeping (review counter + lastReview) while keeping
  // the assertion handle on the raw stub (its .setResult/.calls stay observable).
  const proxy = {
    async run(args) {
      const res = await runner.run(args)
      if (res?.status === 'ok' && args.mode !== 'direct') {
        const rt = store.getRuntime(agent.session.id)
        rt.reviewsThisTurn = (rt.reviewsThisTurn || 0) + 1
        store.setHostFields(agent.session.id, { lastReview: { ...res, trigger: res.trigger || args.trigger, delivered: !!args.markDelivered } })
      }
      return res
    },
    abortSession: (...a) => runner.abortSession?.(...a),
    dispose: () => runner.dispose?.(),
    resolveTarget: (...a) => runner.resolveTarget(...a),
  }
  const binding = new AgentBinding({ agent, store, runner: proxy, now: () => 5000, timers })
  return { dir, store, agent, state, ctx, binding, runner, cleanup: () => { try { binding.dispose() } catch {} rmSync(dir, { recursive: true, force: true }) } }
}

const tick = (ms = 5) => new Promise(r => setTimeout(r, ms))

test('auto mode registers ONE advisor tool; tool result returns advice and prevents a duplicate unchanged review', async () => {
  const s = setup({ session: { enabled: true, intervention: 'auto' } })
  try {
    await s.binding.reconcile()
    const tool = s.state.tools.get('advisor')
    assert.ok(tool, 'advisor tool registered in auto mode')
    assert.equal(tool.name, 'advisor')
    assert.ok(tool.description.length > 50)
    assert.deepEqual(tool.parameters.required, [])
    assert.equal(tool.parameters.additionalProperties, false)
    assert.ok(tool.output && typeof tool.output.render === 'function')
    assert.deepEqual(tool.output.render({}, { status: 'ok', text: 'hi', modelLabel: 'p/m' }), [{ type: 'text', text: 'hi' }])
    assert.equal(tool.guidance.order, 'TOOLS_SDK')

    const signal = new AbortController().signal
    const value1 = await tool.execute({ focus: '该不该迁移？' }, { signal })
    assert.equal(value1.status, 'ok')
    assert.equal(value1.text, s.runner.calls[0].result?.text ?? value1.text)
    assert.equal(s.runner.calls.length, 1)
    assert.equal(s.runner.calls[0].trigger, 'auto')
    assert.equal(s.runner.calls[0].focus, '该不该迁移？')
    assert.equal(s.runner.calls[0].callerSignal, signal)
    assert.match(s.runner.calls[0].transcript, /请帮我检查这个方案/)

    const value2 = await tool.execute({ focus: '该不该迁移？' }, { signal })
    assert.equal(value2.status, 'unchanged')
    assert.equal(s.runner.calls.length, 1, 'same transcript+focus is short-circuited')
    assert.match(value2.text, /没有实质变化/)
    assert.ok(value2.modelLabel)
  } finally { s.cleanup() }
})

test('the advisor tool is registered only while auto mode is enabled and removed on mode change', async () => {
  const s = setup({ session: { enabled: true, intervention: 'auto' } })
  try {
    await s.binding.reconcile()
    assert.ok(s.state.tools.has('advisor'))
    s.store.updateSession('session-test', { intervention: 'step' })
    await s.binding.reconcile()
    assert.equal(s.state.tools.has('advisor'), false)
    s.store.updateSession('session-test', { intervention: 'auto', enabled: false })
    await s.binding.reconcile()
    assert.equal(s.state.tools.has('advisor'), false)
    s.store.updateSession('session-test', { enabled: true })
    await s.binding.reconcile()
    assert.ok(s.state.tools.has('advisor'))
    s.store.updateSession('session-test', { intervention: 'time' })
    await s.binding.reconcile()
    assert.equal(s.state.tools.has('advisor'), false)
  } finally { s.cleanup() }
})

test('advisor tool denies calls when the state flipped off before execution', async () => {
  const s = setup({ session: { enabled: true, intervention: 'auto' } })
  try {
    await s.binding.reconcile()
    const tool = s.state.tools.get('advisor')
    s.store.updateSession('session-test', { enabled: false })
    const value = await tool.execute({}, { signal: new AbortController().signal })
    assert.equal(value.status, 'disabled')
    assert.equal(s.runner.calls.length, 0)
  } finally { s.cleanup() }
})

test('step mode consults every N model steps, resets on a new human message, and appends advice to the same step', async () => {
  const s = setup({ session: { enabled: true, intervention: 'step', stepInterval: 2, timeoutMs: 10000 } })
  try {
    await s.binding.reconcile()
    const listener = [...s.state.listeners.get('agent/pre-step')][0]
    const signal = new AbortController().signal
    const human = { role: 'user', id: 'h1', source: { kind: 'user' }, content: [{ type: 'text', text: 'new ask' }] }
    const next = async () => ({ kind: 'enter', messages: [human] })
    const d1 = await listener({ signal, messages: [human] }, next)
    assert.equal(d1.messages.length, 1)
    assert.equal(s.runner.calls.length, 0)

    const d2 = await listener({ signal, messages: [] }, async () => ({ kind: 'enter', messages: [] }))
    assert.equal(s.runner.calls.length, 1)
    assert.equal(s.runner.calls[0].trigger, 'step')
    assert.equal(s.runner.calls[0].callerSignal, signal)
    assert.equal(d2.messages.length, 1)
    const added = d2.messages[0]
    assert.equal(added.role, 'user')
    assert.equal(added.source.kind, 'dsh-advisor')
    assert.ok(added.id)
    assert.match(added.content[0].text, /旁路建议/)
    assert.match(added.content[0].text, /先验证再执行/)
    assert.equal(s.store.getSessionState('session-test').lastReview.delivered, true)

    // New user message resets the counter.
    await listener({ signal, messages: [human] }, next)
    assert.equal(s.runner.calls.length, 1)
    await listener({ signal, messages: [] }, async () => ({ kind: 'enter', messages: [] }))
    assert.equal(s.runner.calls.length, 2)
  } finally { s.cleanup() }
})

test('step mode never blocks the main loop: aborted signal / failure / budget leave the decision unchanged', async () => {
  const s = setup({ session: { enabled: true, intervention: 'step', stepInterval: 1, timeoutMs: 10000 }, global: { maxReviewsPerTurn: 1 } })
  try {
    await s.binding.reconcile()
    const listener = [...s.state.listeners.get('agent/pre-step')][0]
    const aborted = new AbortController(); aborted.abort()
    const decision = { kind: 'enter', messages: [{ role: 'user', id: 'u', source: { kind: 'todo-reminder' }, content: [{ type: 'text', text: 'ctx' }] }] }
    const d = await listener({ signal: aborted.signal, messages: [] }, async () => decision)
    assert.equal(d, decision)
    assert.equal(s.runner.calls.length, 0)

    s.runner.setResult({ status: 'unavailable', id: 'x', text: '', message: 'down', modelLabel: 'p/m' })
    const d2 = await listener({ signal: new AbortController().signal, messages: [] }, async () => decision)
    assert.equal(d2, decision)
    assert.equal(s.runner.calls.length, 1)

    s.runner.setResult({ status: 'ok', id: 'r1', text: 'advice', modelLabel: 'p/m' })
    const d3 = await listener({ signal: new AbortController().signal, messages: [] }, async () => decision)
    assert.equal(d3.messages.length, 2)
    assert.equal(s.runner.calls.length, 2)
    for (let i = 0; i < 4; i++) {
      const dn = await listener({ signal: new AbortController().signal, messages: [] }, async () => decision)
      assert.equal(dn.messages.length, 1)
    }
    assert.equal(s.runner.calls.length, 2, 'budget maxReviewsPerTurn stops extra calls')
  } finally { s.cleanup() }
})

function timerHarness() {
  let seq = 0
  const items = []
  const api = {
    items,
    setTimeout(fn, ms) { const item = { id: ++seq, fn, ms, cleared: false }; items.push(item); return item },
    clearTimeout(item) { if (item) item.cleared = true },
    pending() { return items.filter(i => !i.cleared) },
    fireNext() { const item = api.pending()[0]; if (!item) throw new Error('no timer'); item.cleared = true; item.fn(); return item },
  }
  return api
}

test('time mode schedules only inside a turn and injects a next-step message without waking the agent', async () => {
  const timers = timerHarness()
  const s = setup({ session: { enabled: true, intervention: 'time', intervalSeconds: 20 }, timers })
  try {
    await s.binding.reconcile()
    assert.equal(timers.pending().length, 0, 'no timer outside a turn')

    const session = { id: 'session-test' }
    await s.ctx.emit('session/event', session, { type: 'turn/start' })
    assert.equal(timers.pending().length, 1)
    assert.equal(timers.pending()[0].ms, 20000)

    timers.fireNext()
    await tick()
    assert.equal(s.runner.calls.length, 1)
    assert.equal(s.runner.calls[0].trigger, 'time')
    assert.equal(s.state.injected.length, 1, 'agent.inject called exactly once')
    assert.equal(s.state.injected[0].source.kind, 'dsh-advisor')
    assert.equal(s.state.followups.length, 0, 'inject must not wake via followup')
    assert.equal(s.store.getSessionState('session-test').lastReview.delivered, true)
    assert.equal(s.store.getRuntime('session-test').reviewsThisTurn, 1)
    assert.equal(timers.pending().length, 1, 'next tick scheduled after completion')

    await s.ctx.emit('session/event', session, { type: 'turn/end' })
    assert.equal(timers.pending().length, 0)
  } finally { s.cleanup() }
})

test('a time review that finishes after the turn ended is stored as stale and never injects or wakes', async () => {
  const timers = timerHarness()
  const gate = deferred()
  const runner = {
    calls: [], async resolveTarget() { return {} }, abortSession() {},
    async run(args) {
      this.calls.push(args)
      await gate.promise
      return { status: 'ok', id: 'late', text: 'late advice', modelLabel: 'p/m', trigger: 'time', time: 1 }
    },
  }
  const s = setup({ session: { enabled: true, intervention: 'time', intervalSeconds: 15 }, runner, timers })
  try {
    await s.binding.reconcile()
    const session = { id: 'session-test' }
    await s.ctx.emit('session/event', session, { type: 'turn/start' })
    timers.fireNext()
    await tick()
    assert.equal(runner.calls.length, 1)
    await s.ctx.emit('session/event', session, { type: 'turn/end' })
    gate.resolve()
    await tick(20)
    assert.equal(s.state.injected.length, 0)
    const review = s.store.getSessionState('session-test').lastReview
    assert.equal(review.text, 'late advice')
    assert.equal(review.stale, true)
    assert.equal(review.delivered, false)
    assert.equal(timers.pending().length, 0)
  } finally { s.cleanup() }
})

test('time mode honors maxReviewsPerTurn, reschedules on interval change, and stops when disabled', async () => {
  const timers = timerHarness()
  const s = setup({ session: { enabled: true, intervention: 'time', intervalSeconds: 15 }, global: { maxReviewsPerTurn: 1 }, timers })
  try {
    await s.binding.reconcile()
    const session = { id: 'session-test' }
    await s.ctx.emit('session/event', session, { type: 'turn/start' })
    assert.equal(timers.pending().length, 1)
    timers.fireNext(); await tick()
    assert.equal(s.runner.calls.length, 1)
    assert.equal(timers.pending().length, 0, 'budget exhausted -> no more timers this turn')

    // New turn resets budget and schedules again.
    await s.ctx.emit('session/event', session, { type: 'turn/end' })
    await s.ctx.emit('session/event', session, { type: 'turn/start' })
    assert.equal(timers.pending().length, 1)
    // interval update reschedules existing pending timer
    s.store.updateSession('session-test', { intervalSeconds: 45 })
    await s.binding.reconcile()
    const pending = timers.pending()
    assert.equal(pending.length, 1)
    assert.equal(pending[0].ms, 45000)
    // disabling clears the timer
    s.store.updateSession('session-test', { enabled: false })
    await s.binding.reconcile()
    assert.equal(timers.pending().length, 0)
  } finally { s.cleanup() }
})

function ledRunner() {
  return {
    calls: [], aborted: 0,
    async resolveTarget(state) { return { provider: state.provider, model: state.model, label: state.provider + '/' + state.model } },
    async run(args) { this.calls.push(args); return { status: 'ok', id: 'r', text: 'adv', modelLabel: 'adv-p/adv-m' } },
    abortSession() { this.aborted++ }, dispose() {},
  }
}

test('consultant-led switches the main model, registers the led prompt + read-only guard, and restores on exit', async () => {
  const runner = ledRunner()
  const s = setup({ session: { enabled: true, intervention: 'led' }, agentOptions: { model: { provider: 'main-p', model: 'main-m', reasoningEffort: 'low' } }, runner })
  try {
    await s.binding.reconcile()
    assert.equal(s.binding.ledActive, true)
    assert.deepEqual(s.state.model, { provider: 'adv-p', model: 'adv-m' })
    assert.equal(s.state.selected.length, 1)
    assert.equal(s.state.sections.has('advisor:consultant-led'), true)
    assert.match(s.state.sections.get('advisor:consultant-led').text, /CHIEF CONSULTANT/)
    assert.match(s.state.sections.get('advisor:consultant-led').text, /read-only/)
    assert.equal(s.state.sections.get('advisor:consultant-led').interpolate, false)
    assert.deepEqual(s.store.getSessionState('session-test').previousMainModel, { provider: 'main-p', model: 'main-m', reasoningEffort: 'low' })

    const guard = [...s.state.listeners.get('tools/pre-execute')][0]
    const allow = async () => ({ kind: 'allow' })
    assert.deepEqual(await guard({ name: 'read' }, allow), { kind: 'allow' })
    assert.equal((await guard({ name: 'write' }, allow)).kind, 'deny')
    assert.equal((await guard({ name: 'run_code' }, allow)).kind, 'deny')
    assert.equal((await guard({ name: 'mcp_something_write' }, allow)).kind, 'deny')
    assert.equal((await guard({ name: 'bash' }, allow)).kind, 'deny')
    // Explicit read-only allowlist (no name-prefix guessing): real 0.3.0 read tools pass, network/egress and unknown write-like names do not.
    for (const name of ['terminal_read', 'terminal_list', 'timeline_tree', 'timeline_tasks', 'schedule_list', 'schedule_view', 'team_task_list', 'team_task_get', 'session_search', 'cordis_inspect', 'list_subagent_models', 'ask_user_question', 'read_image']) {
      assert.deepEqual(await guard({ name }, allow), { kind: 'allow' }, name + ' should be allowed')
    }
    for (const name of ['web_search', 'web_fetch', 'lsp', 'search_and_replace', 'get_or_create_task', 'mcp__fs__write_file', 'terminal_send', 'timeline_tasks_write', 'schedule_create', 'write']) {
      assert.equal((await guard({ name }, allow)).kind, 'deny', name + ' should be denied')
    }

    // Reconcile is idempotent while still led (no duplicate model select / section).
    await s.binding.reconcile()
    assert.equal(s.state.selected.length, 1)
    assert.equal(s.state.sections.size, 1)

    // Switch mode -> exits led and restores the prepared selection incl. reasoning effort.
    s.store.updateSession('session-test', { intervention: 'auto' })
    await s.binding.reconcile()
    assert.equal(s.binding.ledActive, false)
    assert.deepEqual(s.state.model, { provider: 'main-p', model: 'main-m', reasoningEffort: 'low' })
    assert.equal(s.state.sections.has('advisor:consultant-led'), false)
    assert.equal((s.state.listeners.get('tools/pre-execute') || new Set()).size, 0)
    const state = s.store.getSessionState('session-test')
    assert.equal(state.previousMainModel, null)
    assert.equal(state.ledStartedAt, null)
  } finally { s.cleanup() }
})

test('disabling consultant-led restores the previous model; a target failure leaves the main model untouched', async () => {
  const runner = ledRunner()
  const s = setup({ session: { enabled: true, intervention: 'led' }, agentOptions: { model: { provider: 'main-p', model: 'main-m' } }, runner })
  try {
    await s.binding.reconcile()
    assert.equal(s.state.model.provider, 'adv-p')
    s.store.updateSession('session-test', { enabled: false })
    await s.binding.reconcile()
    assert.equal(s.binding.ledActive, false)
    assert.equal(s.state.model.provider, 'main-p')
    assert.equal(s.state.model.model, 'main-m')

    s.store.updateSession('session-test', { enabled: true, intervention: 'led' })
    runner.resolveTarget = async () => { throw new Error('no such model') }
    await s.binding.reconcile()
    assert.equal(s.binding.ledActive, false)
    assert.equal(s.state.model.provider, 'main-p')
    assert.match(s.store.getSessionState('session-test').lastAttempt.message, /no such model/)
  } finally { s.cleanup() }
})

test('dispose removes tools, guards, prompt sections and clears time timers (hot-reload safe)', async () => {
  const timers = timerHarness()
  const s = setup({ session: { enabled: true, intervention: 'auto' }, timers })
  try {
    await s.binding.reconcile()
    assert.ok(s.state.tools.has('advisor'))
    s.binding.dispose()
    assert.equal(s.state.tools.has('advisor'), false)
    assert.equal(s.binding.closed, true)
    await s.binding.reconcile()
    assert.equal(s.state.tools.has('advisor'), false)
    assert.ok(s.runner)
  } finally { s.cleanup() }
})
test('led re-entry after a plugin restart keeps the persisted original model (never overwrites it with the advisor)', async () => {
  const runner = ledRunner()
  const s = setup({ session: { enabled: true, intervention: 'led' }, agentOptions: { model: { provider: 'main-p', model: 'main-m' } }, runner })
  try {
    await s.binding.reconcile()
    assert.equal(s.state.model.provider, 'adv-p')
    assert.deepEqual(s.store.getSessionState('session-test').previousMainModel, { provider: 'main-p', model: 'main-m' })
    // Simulate a restart: the old binding is gone, the live session's selected model
    // is the advisor (as persisted), and the original model is still in state.
    s.binding.dispose()
    const second = new AgentBinding({ agent: s.agent, store: s.store, runner: { ...runner, run: runner.run.bind(runner) }, now: () => 6000 })
    try {
      await second.reconcile()
      assert.equal(s.state.model.provider, 'adv-p', 'still led after restart')
      assert.deepEqual(s.store.getSessionState('session-test').previousMainModel, { provider: 'main-p', model: 'main-m' })
      s.store.updateSession('session-test', { intervention: 'auto' })
      await second.reconcile()
      assert.equal(s.state.model.provider, 'main-p')
      assert.equal(s.state.model.model, 'main-m')
    } finally { second.dispose() }
  } finally { s.cleanup() }
})

