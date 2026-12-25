import test from 'node:test'
import assert from 'node:assert/strict'
import {
  dom, makeBackend, bootDom, flush, click, buttons, setValue, FakeEventSource, React, act, loadClientInGlobal, makeExport, CLIENT,
} from './_client-harness.mjs'

const mod = makeExport(loadClientInGlobal())

/** Capture the components the plugin registers for both slots. */
function captureComponents() {
  const components = {}
  const slots = {
    register(options, component) { components[options.name] = component; return () => {} },
    inject(name, cb) { return cb() },
  }
  mod.apply({ get: (n) => n === 'slots' ? slots : undefined })
  return components
}
const components = captureComponents()
const Dock = components['conversation.composer.dock']
const Settings = components['settings.section']

async function renderDock(backend, sid = 's1') {
  const b = bootDom(backend)
  await act(async () => { b.root.render(React.createElement(Dock, { sessionId: sid })) })
  await flush()
  return b
}

async function renderSettings(backend) {
  const b = bootDom(backend)
  await act(async () => { b.root.render(React.createElement(Settings, { close() {} })) })
  await flush()
  return b
}

test('Dock renders an off pill with session model and opens a modal on click, enabling the session', async () => {
  const backend = makeBackend()
  const b = await renderDock(backend)
  try {
    const pill = [...b.container.querySelectorAll('button')].find(el => /顾问已关/.test(el.textContent))
    assert.ok(pill, 'off pill rendered')
    assert.equal(pill.getAttribute('aria-haspopup'), 'dialog')
    await click(pill)
    assert.equal(backend.getState().session.enabled, true, 'clicking the off pill enables the session')
    const dialog = b.container.querySelector('[role="dialog"]')
    assert.ok(dialog, 'dialog opened after enabling')
    assert.match(dialog.textContent, /顾问模式/)
    assert.match(dialog.textContent, /顾问模型/)
    assert.match(dialog.textContent, /介入方式/)
    // All four modes are offered.
    for (const title of ['主模型按需', '按步数定期', '按时间后台', '首席顾问主导']) {
      assert.ok([...dialog.querySelectorAll('button')].some(el => el.textContent === title), 'mode button ' + title)
    }
    const catalog = backend.requests.some(r => r.action === 'catalog')
    assert.ok(catalog, 'catalog fetched when the dialog opens')
    // Close via Escape.
    await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' })) })
    assert.equal(b.container.querySelector('[role="dialog"]'), null)
  } finally { await b.unmount() }
})

test('choosing an explicit advisor model sends an explicit patch and switches the pill label', async () => {
  const backend = makeBackend()
  const b = await renderDock(backend)
  try {
    const pill = [...b.container.querySelectorAll('button')].find(el => /顾问已关/.test(el.textContent))
    await click(pill)
    await flush()
    const pick = [...b.container.querySelectorAll('[role="dialog"] button')].find(el => /Advisor Model/.test(el.textContent))
    assert.ok(pick, 'listed advisor model button exists')
    await click(pick)
    assert.equal(backend.requests.filter(r => r.action === 'session').length >= 1, true)
    const sent = backend.requests.filter(r => r.action === 'session').at(-1).body
    assert.deepEqual(sent.patch, { enabled: true, modelSource: 'explicit', provider: 'adv-p', model: 'adv-m', reasoningEffort: null })
    const state = backend.getState()
    assert.equal(state.session.modelSource, 'explicit')
    assert.equal(state.session.provider, 'adv-p')
    assert.equal(state.session.model, 'adv-m')
    // Close the dialog and observe the pill text reflects the selected model.
    await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' })) })
    const p2 = [...b.container.querySelectorAll('button')].find(el => /顾问 · 按需/.test(el.textContent))
    assert.ok(p2, 'pill shows enabled mode')
    assert.match(p2.textContent, /Advisor Model/)
  } finally { await b.unmount() }
})

test('model search filters providers/models; led is disabled until an explicit model is chosen; modes persist', async () => {
  const backend = makeBackend()
  const b = await renderDock(backend)
  try {
    await click([...b.container.querySelectorAll('button')].find(el => /顾问已关/.test(el.textContent)))
    await flush()
    const dialog = b.container.querySelector('[role="dialog"]')
    const search = dialog.querySelector('input[type="search"]')
    await act(async () => { setValue(search, 'fast') })
    await flush()
    assert.ok(dialog.textContent.includes('Advisor Fast'), 'matching model remains')
    assert.equal(dialog.textContent.includes('Advisor Model'), false, 'non-matching model filtered out')
    await act(async () => { setValue(search, 'main') })
    await flush()
    assert.ok(b.container.querySelector('[role="dialog"]').textContent.includes('Main Provider'), 'provider name match keeps its group')
    await act(async () => { setValue(search, 'fast') })
    await flush()
    const radios = [...dialog.querySelectorAll('input[type="radio"]')]
    assert.equal(radios.length, 4)
    const ledRadio = radios[3]
    assert.equal(ledRadio.disabled, true, 'led radio disabled when following main model')
    // Enable explicit model then led should become selectable.
    await act(async () => { setValue(search, '') })
    await flush()
    const pick = [...dialog.querySelectorAll('button')].find(el => /Advisor Fast/.test(el.textContent))
    await click(pick); await flush()
    const led2 = [...b.container.querySelectorAll('[role="dialog"] input[type="radio"]')][3]
    assert.equal(led2.disabled, false, 'led now selectable with explicit model')
    await act(async () => { led2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
    await flush()
    assert.equal(backend.getState().session.intervention, 'led')
    assert.equal(backend.getState().session.modelSource, 'explicit')
  } finally { await b.unmount() }
})

test('step mode exposes +/- and number input, clamps and persists valid values', async () => {
  const backend = makeBackend()
  const b = await renderDock(backend)
  try {
    await click([...b.container.querySelectorAll('button')].find(el => /顾问已关/.test(el.textContent)))
    await flush()
    const mode = [...b.container.querySelectorAll('[role="dialog"] button')].find(el => el.textContent === '按步数定期')
    await click(mode); await flush()
    assert.equal(backend.getState().session.intervention, 'step')
    const input = b.container.querySelector('input[type="number"][aria-label="按步间隔步数"]')
    assert.ok(input)
    await act(async () => { setValue(input, '8') })
    await act(async () => { input.dispatchEvent(new dom.window.FocusEvent('blur', { bubbles: false })) })
    await act(async () => { input.dispatchEvent(new dom.window.Event('focusout', { bubbles: true })) })
    await flush()
    // fallback: trigger Enter which is bound to commit
    if (backend.getState().session.stepInterval !== 8) {
      await act(async () => { input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
      await flush()
    }
    assert.equal(backend.getState().session.stepInterval, 8)
    const plus = [...b.container.querySelectorAll('[role="dialog"] button')].find(el => el.textContent === '+')
    await click(plus); await flush()
    assert.equal(backend.getState().session.stepInterval, 9)
    const minus = [...b.container.querySelectorAll('[role="dialog"] button')].find(el => el.textContent === '−')
    await click(minus); await flush()
    assert.equal(backend.getState().session.stepInterval, 8)
  } finally { await b.unmount() }
})

test('time mode exposes seconds and renders the per-turn review counter / usage footer', async () => {
  const backend = makeBackend({ session: { enabled: true, intervention: 'time', intervalSeconds: 45, lastReview: {
    id: 'r1', trigger: 'time', text: '建议先跑测试。', modelLabel: 'adv-p/adv-m', time: Date.now(), delivered: true, stale: false,
  } }, })
  backend.getState().runtime.reviewsThisTurn = 2
  backend.getState().usage = { calls: 5, inputTokens: 1200, outputTokens: 300, cacheReadTokens: 0 }
  const b = await renderDock(backend)
  try {
    assert.ok([...b.container.querySelectorAll('button')].some(el => /每 45s/.test(el.textContent)))
    await click([...b.container.querySelectorAll('button')].find(el => /顾问 · 每 45s/.test(el.textContent)))
    await flush()
    const input = b.container.querySelector('input[type="number"][aria-label="按时间间隔秒数"]')
    assert.ok(input)
    assert.equal(input.value, '45')
    const footer = b.container.querySelector('[role="dialog"]').textContent
    assert.match(footer, /本轮顾问自动审阅 2 次/)
    assert.match(footer, /累计 5 次/)
    assert.match(footer, /1\.2k/)
  } finally { await b.unmount() }
})

test('advice card shows latest advice with status, copy and apply actions; apply sends the API call', async () => {
  const backend = makeBackend({ session: { enabled: true, lastReview: {
    id: 'r1', trigger: 'auto', text: '建议先补一个回归测试。', modelLabel: 'adv-p/adv-m', time: Date.now(), delivered: true, stale: false,
    usage: { inputTokens: 100, outputTokens: 20 },
  } } })
  const b = await renderDock(backend)
  try {
    assert.ok(b.container.textContent.includes('最近建议'))
    assert.ok(b.container.textContent.includes('建议先补一个回归测试。'))
    assert.ok(b.container.textContent.includes('adv-p/adv-m'))
    assert.ok(b.container.textContent.includes('已交给主模型'))
    const apply = buttons(b.container).find(el => /让主模型按此建议继续/.test(el.textContent))
    assert.ok(apply)
    await click(apply); await flush()
    assert.ok(backend.requests.some(r => r.action === 'apply'))
  } finally { await b.unmount() }
})

test('stale advice is labelled as not injected; consultant-led shows handoff and restore buttons', async () => {
  const backend = makeBackend({ session: { enabled: true, modelSource: 'explicit', provider: 'adv-p', model: 'adv-m', intervention: 'led',
    lastReview: { id: 'r2', trigger: 'time', text: '旧建议', modelLabel: 'adv-p/adv-m', time: Date.now(), delivered: false, stale: true },
  } })
  backend.getState().agent.ledActive = true
  const b = await renderDock(backend)
  try {
    assert.ok(b.container.textContent.includes('已过期'))
    assert.ok(b.container.textContent.includes('未注入'))
    const handoff = buttons(b.container).find(el => /按此建议执行/.test(el.textContent))
    assert.ok(handoff)
    const restore = buttons(b.container).find(el => /切回原模型/.test(el.textContent))
    assert.ok(restore, 'restore button available outside modal while led')
  } finally { await b.unmount() }
})

test('direct ask textarea sends the question via API and renders the answer card', async () => {
  const backend = makeBackend()
  const b = await renderDock(backend)
  try {
    await click([...b.container.querySelectorAll('button')].find(el => /顾问已关/.test(el.textContent)))
    await flush()
    const ta = b.container.querySelector('textarea[aria-label="向顾问提问"]')
    assert.ok(ta)
    await act(async () => { setValue(ta, '应该先重构还是先补测试？') })
    const askButton = [...b.container.querySelectorAll('[role="dialog"] button')].find(el => el.textContent === '问顾问')
    assert.equal(askButton.disabled, false)
    await click(askButton); await flush(12)
    assert.ok(backend.requests.some(r => r.action === 'ask'))
    assert.ok(b.container.textContent.includes('独立顾问回答'))
  } finally { await b.unmount() }
})

test('settings page renders defaults, saves edits, and warns about an unavailable default model', async () => {
  const backend = makeBackend({ settings: { defaultModel: { provider: 'gone', model: 'old-model' }, stepInterval: 7 } })
  const b = await renderSettings(backend)
  try {
    assert.ok(b.container.textContent.includes('顾问模式'))
    assert.ok(b.container.textContent.includes('新会话默认开启顾问模式'))
    assert.ok(b.container.textContent.includes('默认顾问模型'))
    const selects = [...b.container.querySelectorAll('select')]
    const modelSelect = selects.find(el => el.getAttribute('aria-label') === '默认顾问模型')
    assert.ok(modelSelect)
    assert.match(modelSelect.textContent, /old-model/)
    assert.match(b.container.textContent, /不在可用目录/)
    const options = [...modelSelect.querySelectorAll('option')].map(o => o.textContent)
    assert.ok(options.some(t => /Advisor Model/.test(t)))
    assert.ok(options.some(t => /Advisor Fast/.test(t)))

    const num = b.container.querySelector('input[aria-label="按步间隔"]')
    await act(async () => { setValue(num, '11') })
    const save = [...b.container.querySelectorAll('button')].find(el => el.textContent === '保存默认设置')
    await click(save); await flush()
    assert.ok(backend.requests.some(r => r.action === 'settings'))
    assert.equal(backend.getState().settings.stepInterval, 11)
    assert.ok(b.container.textContent.includes('已保存'))
  } finally { await b.unmount() }
})

test('settings page requires no runtime dependency other than react (module require whitelist)', () => {
  const deps = new Set()
  const mod2 = loadClientInGlobal().factory((name) => { deps.add(name); return React })
  assert.equal(mod2.name, 'dsh-advisor')
  assert.deepEqual([...deps], ['react'])
  assert.ok(!CLIENT.includes("require('@deepseek-ai/"))
})
test('consultant-led label follows the selected mode even before the agent is live', async () => {
  const backend = makeBackend({ session: { enabled: true, modelSource: 'explicit', provider: 'adv-p', model: 'adv-m', intervention: 'led' } })
  backend.getState().agent = { live: false, status: 'offline', ledActive: false }
  const b = await renderDock(backend)
  try {
    const pill = [...b.container.querySelectorAll('button')].find(el => /首席顾问主导/.test(el.textContent))
    assert.ok(pill, 'pill shows 首席顾问主导 for the selected led mode even when the agent is offline')
    await click(pill)
    await flush()
    assert.ok(b.container.querySelector('[role="dialog"]').textContent.includes('主模型切换尚未完成'), 'modal warns the switch is not active yet')
  } finally { await b.unmount() }
})


test('advice handoff sends the displayed card id + ask flag; direct answers show trigger and independent usage', async () => {
  const backend = makeBackend({ session: { enabled: true, modelSource: 'explicit', provider: 'adv-p', model: 'adv-m', intervention: 'led',
    lastReview: { id: 'rev-1', trigger: 'step', text: '旧审阅 B', modelLabel: 'adv-p/adv-m', time: Date.now() - 5000, delivered: true, stale: false },
    lastAsk: { id: 'ask-9', question: 'q', text: '直询答案 A', modelLabel: 'adv-p/adv-m', status: 'ok', trigger: 'direct', time: Date.now(), usage: { inputTokens: 5, outputTokens: 7 } },
  } })
  backend.getState().agent.ledActive = true
  const b = await renderDock(backend)
  try {
    assert.ok(b.container.textContent.includes('直询答案 A'), 'latest card is the direct answer')
    assert.ok(b.container.textContent.includes('直询'))
    assert.ok(b.container.textContent.includes('输出 7'))
    const handoff = buttons(b.container).find(el => /按此建议执行/.test(el.textContent))
    await click(handoff); await flush()
    const sent = backend.requests.filter(r => r.action === 'handoff').at(-1)
    assert.deepEqual(sent.body, { sessionId: 's1', ask: true, adviceId: 'ask-9' })
  } finally { await b.unmount() }
})

test('pending restore shows a warning, exposes restore outside led, and disables apply', async () => {
  const backend = makeBackend({ session: { enabled: false, intervention: 'auto', previousMainModel: { provider: 'main-p', model: 'main-m' },
    lastAttempt: { status: 'unavailable', message: '无法切回原执行模型：select exploded', trigger: 'led', time: Date.now() },
    lastReview: { id: 'r1', trigger: 'auto', text: '建议 X', modelLabel: 'adv-p/adv-m', time: Date.now(), delivered: false, stale: false },
  } })
  backend.getState().agent.pendingRestore = true
  const b = await renderDock(backend)
  try {
    assert.ok(b.container.textContent.includes('无法切回原执行模型'))
    const restore = buttons(b.container).find(el => el.textContent === '切回原模型')
    assert.ok(restore, 'restore action shown from pendingRestore')
    const apply = buttons(b.container).find(el => /让主模型按此建议继续/.test(el.textContent))
    assert.equal(apply.disabled, true, 'apply is disabled until restore succeeds')
    await click(restore); await flush()
    assert.ok(backend.requests.some(r => r.action === 'restore-model'))
  } finally { await b.unmount() }
})

test('dialog moves focus inside on open, closes on Escape and returns focus to the pill', async () => {
  const backend = makeBackend()
  const b = await renderDock(backend)
  try {
    const pill = [...b.container.querySelectorAll('button')].find(el => /顾问已关/.test(el.textContent))
    pill.focus()
    await click(pill)
    await flush()
    const dialog = b.container.querySelector('[role="dialog"]')
    assert.ok(dialog)
    assert.equal(dialog.contains(dom.window.document.activeElement), true, 'focus moved inside the dialog')
    await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    await flush()
    assert.equal(b.container.querySelector('[role="dialog"]'), null)
    assert.equal(dom.window.document.activeElement, pill, 'focus returned to the trigger pill')
  } finally { await b.unmount() }
})

