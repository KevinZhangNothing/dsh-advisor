import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import * as React from 'react'

const CLIENT = readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8')

function loadClientInGlobal() {
  let definition = null
  const prevWindow = globalThis.window
  const holder = prevWindow || {}
  holder.__ModuleLoader__ = { load(def) { definition = def } }
  globalThis.window = holder
  try { new Function(CLIENT)() } finally { /* window kept for hooks that read it lazily */ }
  assert.ok(definition, 'client registers through window.__ModuleLoader__.load')
  return definition
}

function makeExport(definition) {
  return definition.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected client runtime require: ' + name)
  })
}

test('client registers with the module loader id matching the package and declares the slots service', () => {
  const def = loadClientInGlobal()
  assert.equal(def.id, 'dsh-advisor')
  const mod = makeExport(def)
  assert.equal(mod.name, 'dsh-advisor')
  assert.deepEqual(mod.inject, ['slots'])
  assert.equal(typeof mod.apply, 'function')
})

test('client apply registers dock + settings via slots.inject and returns disposers (deferred declarations supported)', () => {
  const mod = makeExport(loadClientInGlobal())
  const registered = []
  const waits = []
  const slots = {
    register(options, component) {
      const entry = { options, component }
      registered.push(entry)
      return () => { const i = registered.indexOf(entry); if (i >= 0) registered.splice(i, 1) }
    },
    inject(name, callback) {
      const wait = { name, callback }
      waits.push(wait)
      return () => { const i = waits.indexOf(wait); if (i >= 0) waits.splice(i, 1) }
    },
  }
  mod.apply({ get: (name) => name === 'slots' ? slots : undefined })
  assert.deepEqual(waits.map(w => w.name).sort(), ['conversation.composer.dock', 'settings.section'])
  assert.equal(registered.length, 0, 'nothing registers before the slot declaration exists')
  for (const wait of waits) {
    const dispose = wait.callback()
    assert.equal(typeof dispose, 'function')
  }
  assert.equal(registered.length, 2)
  const dock = registered.find(e => e.options.name === 'conversation.composer.dock')
  const settings = registered.find(e => e.options.name === 'settings.section')
  assert.equal(dock.options.id, 'dsh-advisor')
  assert.equal(typeof dock.component, 'function')
  assert.equal(settings.options.id, 'dsh-advisor')
  assert.equal(settings.options.label(), '顾问模式')
  assert.equal(typeof settings.component, 'function')
})

test('client apply falls back to ctx.inject([slots]) when the service is not yet on ctx.get', () => {
  const mod = makeExport(loadClientInGlobal())
  const registered = []
  const slots = {
    register(options) { registered.push(options.name); return () => {} },
    inject(name, cb) { return cb() },
  }
  let injectedWith = null
  mod.apply({
    get: () => undefined,
    inject(deps, callback) {
      injectedWith = deps
      const child = { get: (name) => name === 'slots' ? slots : undefined }
      callback(child)
    },
  })
  assert.deepEqual(injectedWith, ['slots'])
  assert.deepEqual(registered.sort(), ['conversation.composer.dock', 'settings.section'])
})

test('client source uses only real DSH theme variables and the verified dock slot', () => {
  for (const bad of ['--dsw-alias-bg-elevated', '--dsw-alias-bg-hover', '--dsw-alias-state-warning-primary', 'conversation.input.dock']) {
    assert.equal(CLIENT.includes(bad), false, 'must not use ' + bad)
  }
  assert.ok(CLIENT.includes('conversation.composer.dock'))
  assert.ok(CLIENT.includes('--dsw-alias-bg-layer-1'))
  assert.ok(CLIENT.includes('--dsw-alias-interactive-bg-hover'))
  assert.ok(CLIENT.includes('--dsw-alias-state-warn-primary'))
  const required = ['--dsw-alias-bg-layer-1', '--dsw-alias-border-l2', '--dsw-alias-label-primary', '--dsw-alias-brand-primary']
  // Primary fills (buttons, switches, radios) must use the platform's paired tokens:
  // brand-primary is near-white in dark mode, so white text on it is invisible.
  assert.ok(CLIENT.includes('--dsw-alias-button-primary-fill'))
  assert.ok(CLIENT.includes('--dsw-alias-label-primary-foreground'))
  assert.ok(CLIENT.includes('--dsw-alias-button-primary-hover'))
  assert.ok(CLIENT.includes('dsa-primary'))
  assert.equal(/background:\s*C\.accent\b/.test(CLIENT), false)
  assert.equal(/background:\s*(?:enabled|checked)\s*\?\s*C\.accent\b/.test(CLIENT), false)
  assert.ok(!/accentColor: C\.accent\b/.test(CLIENT))
  assert.ok(!/background:\s*enabled\s*\?\s*'#fff'/.test(CLIENT))

  for (const token of required) assert.ok(CLIENT.includes(token), 'uses real token ' + token)
})

// ------------------------------------------------------------------ DOM setup

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:54483/', pretendToBeVisual: true })
const prev = new Map()
function install(key, value) { prev.set(key, globalThis[key]); Object.defineProperty(globalThis, key, { value, writable: true, configurable: true }) }
for (const [key, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, MouseEvent: dom.window.MouseEvent,
  KeyboardEvent: dom.window.KeyboardEvent, CustomEvent: dom.window.CustomEvent, getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
})) install(key, value)
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const ReactDOMClient = await import('react-dom/client')
const { act } = React

function setValue(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
  setter.call(el, value)
  el.dispatchEvent(new dom.window.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}

function makeBackend({ session = {}, settings = {}, catalog } = {}) {
  const requests = []
  let state = {
    version: '0.1.0',
    settings: {
      defaultEnabled: false, defaultModel: null, defaultIntervention: 'auto', stepInterval: 5, intervalSeconds: 60,
      timeoutMs: 120000, maxOutputTokens: 1024, directMaxOutputTokens: 2400, maxReviewsPerTurn: 6, contextBudgetTokens: 0,
      includeImages: true, language: 'follow-user', consultantReadonlyFirst: true, ...settings,
    },
    session: {
      sessionId: 's1', enabled: false, modelSource: 'follow-main', provider: null, model: null, reasoningEffort: null,
      intervention: 'auto', stepInterval: 5, intervalSeconds: 60, timeoutMs: 120000, lastReview: null, lastAsk: null,
      lastAttempt: null, previousMainModel: null, ledStartedAt: null, ...session,
    },
    mainModel: { provider: 'main-p', model: 'main-m' },
    runtime: { reviewsThisTurn: 0, inFlight: false },
    agent: { live: true, status: 'idle', ledActive: false },
    usage: { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
    limits: { maxTimeoutMs: 300000, minTimeoutMs: 10000, minIntervalSeconds: 15, maxIntervalSeconds: 1800, stepInterval: [1, 100], maxReviewsPerTurn: [1, 50], contextBudgetTokens: [0, 2000000] },
  }
  const catalogData = catalog || {
    groups: [
      { id: 'adv-p', name: 'Advisor Provider', models: [
        { provider: 'adv-p', model: 'adv-m', modelName: 'Advisor Model', reasoningEfforts: ['low', 'high'], defaultEffort: 'low', image: true, contextWindow: 128000, source: 'list', metaIncomplete: false },
        { provider: 'adv-p', model: 'adv-fast', modelName: 'Advisor Fast', reasoningEfforts: [], image: false, source: 'config', metaIncomplete: false },
      ] },
      { id: 'main-p', name: 'Main Provider', models: [
        { provider: 'main-p', model: 'main-m', modelName: 'Main Model', reasoningEfforts: [], image: false, source: 'list', metaIncomplete: false },
      ] },
    ],
    failures: [], fetchedAt: Date.now(),
  }
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input), 'http://127.0.0.1:54483/')
    const action = url.searchParams.get('action') || 'state'
    const method = init.method || 'GET'
    const body = init.body ? JSON.parse(init.body) : null
    requests.push({ method, action, url, body, headers: init.headers })
    let status = 200
    let data
    if (method === 'POST') {
      if (!init.headers || init.headers['X-DSH-Advisor'] !== '1') { status = 403; data = { error: 'cross-origin request rejected' } }
      else if (action === 'session') {
        state.session = { ...state.session, ...body.patch, updatedAt: 1000 }
        if (state.session.modelSource === 'follow-main') { state.session.provider = null; state.session.model = null; state.session.reasoningEffort = null }
        state.agent.ledActive = !!(state.session.enabled && state.session.intervention === 'led' && state.session.modelSource === 'explicit')
        data = JSON.parse(JSON.stringify(state))
      } else if (action === 'settings') {
        state.settings = { ...state.settings, ...body.values }
        data = { settings: state.settings }
      } else if (action === 'reset-settings') {
        data = { settings: state.settings }
      } else if (action === 'ask') {
        state.usage.calls += 1
        const answer = '独立顾问回答：先验证 ' + body.question
        state.session.lastAsk = { id: 'ask-1', question: body.question, text: answer, modelLabel: 'adv-p/adv-m', status: 'ok', time: Date.now() }
        data = { result: { status: 'ok', text: answer }, ...JSON.parse(JSON.stringify(state)) }
      } else if (action === 'apply') {
        state.session.lastReview = state.session.lastReview ? { ...state.session.lastReview, delivered: true } : null
        data = { ok: true, ...JSON.parse(JSON.stringify(state)) }
      } else if (action === 'restore-model') {
        state.session.intervention = 'auto'; state.agent.ledActive = false
        data = { ok: true, ...JSON.parse(JSON.stringify(state)) }
      } else if (action === 'cancel') {
        data = { ok: true, ...JSON.parse(JSON.stringify(state)) }
      } else { status = 400; data = { error: 'unknown action' } }
    } else if (action === 'catalog') {
      data = catalogData
    } else if (action === 'state') {
      data = JSON.parse(JSON.stringify(state))
    } else { status = 400; data = { error: 'unknown action' } }
    return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
  }
  return { fetch, requests, getState: () => state, setState: (s) => { state = s } }
}

class FakeEventSource {
  static instances = []
  constructor(url) { this.url = url; this.listeners = new Map(); this.closed = false; FakeEventSource.instances.push(this) }
  addEventListener(name, fn) { if (!this.listeners.has(name)) this.listeners.set(name, new Set()); this.listeners.get(name).add(fn) }
  close() { this.closed = true }
  emit(name, data) { for (const fn of this.listeners.get(name) || []) fn({ data: JSON.stringify(data) }) }
}

let currentBackend = null
globalThis.fetch = (...args) => currentBackend.fetch(...args)
globalThis.EventSource = FakeEventSource
dom.window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }

const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)) })
}

function bootDom(backend) {
  currentBackend = backend
  const container = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(container)
  const root = ReactDOMClient.createRoot(container)
  return { container, root, unmount: async () => { await act(async () => root.unmount()); container.remove() } }
}

function click(el) {
  assert.ok(el, 'element to click exists')
  return act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
}

function buttons(container) { return [...container.querySelectorAll('button')] }

test('client source uses no unguarded slot registration and exports are complete', () => {
  const mod = makeExport(loadClientInGlobal())
  assert.equal(typeof mod.apply, 'function')
  assert.equal(mod.name, 'dsh-advisor')
  assert.ok(CLIENT.includes('slots.inject'))
  assert.ok(CLIENT.includes('conversation.composer.dock'))
})

// Tests that exercise React rendering are appended below.
export { bootDom, makeBackend, dom, flush, click, buttons, setValue, FakeEventSource, React, act, CLIENT, makeExport, loadClientInGlobal }