import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import * as React from 'react'

export const CLIENT = readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8')

export function loadClientInGlobal() {
  let definition = null
  const holder = globalThis.window || {}
  holder.__ModuleLoader__ = { load(def) { definition = def } }
  globalThis.window = holder
  new Function(CLIENT)()
  assert.ok(definition, 'client registers through window.__ModuleLoader__.load')
  return definition
}

export function makeExport(definition) {
  return definition.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected client runtime require: ' + name)
  })
}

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


export { bootDom, makeBackend, dom, flush, click, buttons, setValue, FakeEventSource, React, act }
