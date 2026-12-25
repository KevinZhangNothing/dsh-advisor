import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, statSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULTS, VERSION, AdvisorError, createSessionFromGlobal, normalizeLoadedGlobal, normalizeLoadedSession,
  validateGlobalPatch, validateModelRef, validateSessionPatch, modelLabelOf, LIMITS,
} from '../lib/core/state.js'
import { AdvisorStore } from '../lib/core/store.js'

test('runtime VERSION follows package.json (API ping and settings metadata cannot drift)', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(VERSION, pkg.version)
})

function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-advisor-state-'))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('global patch validation accepts documented fields and rejects bad types/ranges/unknown keys', () => {
  assert.equal(validateGlobalPatch({ defaultEnabled: true }).defaultEnabled, true)
  assert.equal(validateGlobalPatch({ stepInterval: 1 }).stepInterval, 1)
  assert.equal(validateGlobalPatch({ stepInterval: 100 }).stepInterval, 100)
  for (const bad of [0, 101, 1.5, '5', null]) assert.throws(() => validateGlobalPatch({ stepInterval: bad }), /stepInterval/)
  for (const bad of [14, 1801, 60.5]) assert.throws(() => validateGlobalPatch({ intervalSeconds: bad }), /intervalSeconds/)
  for (const bad of [9999, 300001]) assert.throws(() => validateGlobalPatch({ timeoutMs: bad }), /timeoutMs/)
  for (const bad of [127, 8193]) assert.throws(() => validateGlobalPatch({ maxOutputTokens: bad }), /maxOutputTokens/)
  assert.throws(() => validateGlobalPatch({ nope: true }), /未知设置字段/)
  assert.throws(() => validateGlobalPatch(null), AdvisorError)
  assert.equal(validateGlobalPatch({ defaultModel: null }).defaultModel, null)
  assert.deepEqual(validateGlobalPatch({ defaultModel: { provider: ' p ', model: ' m ', reasoningEffort: 'high' } }).defaultModel,
    { provider: 'p', model: 'm', reasoningEffort: 'high' })
  assert.throws(() => validateGlobalPatch({ defaultModel: { provider: 'p' } }), /model/)
  assert.throws(() => validateGlobalPatch({ defaultModel: { provider: 'p', model: 'm', extra: 1 } }), /未知字段/)
  assert.throws(() => validateGlobalPatch({ defaultModel: { provider: 'p', model: 'm', reasoningEffort: 'x'.repeat(81) } }), /reasoningEffort/)
})

test('model references reject control characters and non-string ids', () => {
  assert.throws(() => validateModelRef({ provider: 'p', model: 'a\nb' }), AdvisorError)
  assert.throws(() => validateModelRef({ provider: 1, model: 'm' }), AdvisorError)
  assert.equal(modelLabelOf(null), '跟随主模型')
  assert.equal(modelLabelOf({ provider: 'p', model: 'm' }), 'p/m')
})

test('session patch: follow-main clears target; explicit requires both halves; switching target clears stale effort', () => {
  const base = createSessionFromGlobal({ ...DEFAULTS, defaultModel: { provider: 'p', model: 'm', reasoningEffort: 'high' } }, 's1', 100)
  assert.equal(base.modelSource, 'explicit')
  assert.equal(base.stepInterval, 5)
  const follow = validateSessionPatch({ modelSource: 'follow-main' }, base)
  assert.equal(follow.provider, null); assert.equal(follow.model, null); assert.equal(follow.reasoningEffort, null)
  assert.throws(() => validateSessionPatch({ modelSource: 'explicit' }, follow), /provider 和 model/)
  assert.throws(() => validateSessionPatch({ modelSource: 'explicit', provider: 'p2' }, follow), /同时提供/)
  const switched = validateSessionPatch({ provider: 'p2' }, base)
  assert.equal(switched.model, 'm'); assert.equal(switched.reasoningEffort, null)
  const sameTargetEffort = validateSessionPatch({ reasoningEffort: 'low' }, base)
  assert.equal(sameTargetEffort.reasoningEffort, 'low')
  assert.throws(() => validateSessionPatch({ provider: 'p2', model: 'm2', reasoningEffort: 'low', evil: 1 }, base), /未知/)
  assert.throws(() => validateSessionPatch({ enabled: 'yes' }, base), /enabled/)
  assert.equal(validateSessionPatch({ timeoutMs: 300000, stepInterval: 2, intervalSeconds: 15 }, base).timeoutMs, 300000)
})

test('consultant-led cannot be enabled without an explicit model; disabled sessions stay valid', () => {
  const follow = createSessionFromGlobal(DEFAULTS, 's', 1)
  assert.throws(() => validateSessionPatch({ intervention: 'led', enabled: true }, follow), /明确的顾问模型/)
  assert.equal(validateSessionPatch({ intervention: 'led', enabled: false }, follow).intervention, 'led')
  assert.equal(validateSessionPatch({ enabled: false, intervention: 'led' }, follow).enabled, false)
  const explicit = validateSessionPatch({ modelSource: 'explicit', provider: 'p', model: 'm', intervention: 'led', enabled: true }, follow)
  assert.equal(explicit.intervention, 'led')
})

test('new sessions freeze global defaults; later global edits never mutate an existing session', () => {
  const t = temp()
  try {
    const store = new AdvisorStore({ homeDir: t.dir })
    const before = store.updateSession('session-a', {
      enabled: true, modelSource: 'explicit', provider: 'p', model: 'm', intervention: 'step', stepInterval: 2,
    })
    store.saveGlobal({ defaultEnabled: true, defaultModel: { provider: 'x', model: 'y' }, defaultIntervention: 'time', stepInterval: 9 })
    assert.deepEqual(store.getSessionState('session-a').stepInterval, 2)
    assert.equal(store.getSessionState('session-a').enabled, true)
    const fresh = store.getSessionState('session-new')
    assert.equal(fresh.enabled, true)
    assert.deepEqual({ provider: fresh.provider, model: fresh.model }, { provider: 'x', model: 'y' })
    assert.equal(fresh.intervention, 'time')
    assert.equal(fresh.stepInterval, 9)
    assert.equal(store.getSessionState('session-new').createdAt, fresh.createdAt)
    // Changing global defaults again does not touch an already-frozen session.
    store.saveGlobal({ defaultEnabled: false, stepInterval: 3 })
    assert.equal(store.getSessionState('session-new').enabled, true)
    assert.equal(store.getSessionState('session-new').stepInterval, 9)
  } finally { t.cleanup() }
})

test('state persists atomically with private permissions and reloads identically', () => {
  const t = temp()
  try {
    const s1 = new AdvisorStore({ homeDir: t.dir })
    s1.saveGlobal({ defaultEnabled: true, timeoutMs: 30000 })
    s1.updateSession('session-p', { enabled: true, modelSource: 'explicit', provider: 'p', model: 'm', intervention: 'time', intervalSeconds: 30 })
    const files = [...walk(join(t.dir, 'advisor'))].sort()
    assert.ok(files.some(f => f.endsWith('settings.json')), 'settings file exists')
    const sessionFiles = files.filter(f => f.includes('/sessions/') && f.endsWith('.json'))
    assert.equal(sessionFiles.length, 1)
    assert.ok(!sessionFiles[0].includes('session-p'), 'session filename is a hash, not raw id')
    assert.equal(statSync(sessionFiles[0]).mode & 0o777, 0o600)
    assert.equal(statSync(join(t.dir, 'advisor', 'settings.json')).mode & 0o777, 0o600)
    assert.ok(!files.some(f => f.endsWith('.tmp')))

    const s2 = new AdvisorStore({ homeDir: t.dir })
    assert.equal(s2.getSettings().defaultEnabled, true)
    assert.equal(s2.getSettings().timeoutMs, 30000)
    assert.equal(s2.getSessionState('session-p').intervalSeconds, 30)
    assert.equal(s2.getSessionState('session-p').model, 'm')
    assert.deepEqual(JSON.parse(readFileSync(sessionFiles[0], 'utf8')).model, 'm')
  } finally { t.cleanup() }
})

test('session ids are sha256-derived: traversal-ish ids never escape the sessions directory', () => {
  const t = temp()
  try {
    const store = new AdvisorStore({ homeDir: t.dir })
    store.updateSession('../../etc/passwd', { enabled: true })
    const sessions = [...walk(join(t.dir, 'advisor'))].filter(f => f.includes('sessions'))
    assert.equal(sessions.length, 1)
    assert.ok(sessions[0].startsWith(join(t.dir, 'advisor', 'sessions')))
    assert.throws(() => store.getSessionState('bad id with spaces'), /sessionId/)
    assert.throws(() => store.getSessionState('x'.repeat(129)), /sessionId/)
    assert.throws(() => store.updateSession('s', { lastReview: { text: 'x' } }), /不可修改/)
  } finally { t.cleanup() }
})

test('corrupt or invalid state files fall back to safe defaults without breaking startup', () => {
  const t = temp()
  try {
    mkdirSync(join(t.dir, 'advisor', 'sessions'), { recursive: true })
    writeFileSync(join(t.dir, 'advisor', 'settings.json'), '{not json')
    const store = new AdvisorStore({ homeDir: t.dir })
    assert.deepEqual(store.getSettings(), DEFAULTS)
    const bad = normalizeLoadedSession({ enabled: true, intervention: 'led', modelSource: 'follow-main', stepInterval: 500, timeoutMs: -1 }, DEFAULTS, 's', 1)
    assert.equal(bad.enabled, false); assert.equal(bad.intervention, 'auto'); assert.equal(bad.stepInterval, 5); assert.equal(bad.timeoutMs, 120000)
    const lenient = normalizeLoadedGlobal({ defaultEnabled: true, stepInterval: 999, defaultModel: { nope: 1 }, language: 'fr' })
    assert.equal(lenient.defaultEnabled, true); assert.equal(lenient.stepInterval, 5); assert.equal(lenient.defaultModel, null); assert.equal(lenient.language, 'follow-user')
  } finally { t.cleanup() }
})

test('bundle config seeds defaults only when settings.json is absent; persisted user settings win', () => {
  const t = temp()
  try {
    const s1 = new AdvisorStore({ homeDir: t.dir, defaults: { defaultEnabled: true, stepInterval: 7, unknown: 1 } })
    assert.equal(s1.getSettings().defaultEnabled, true)
    assert.equal(s1.getSettings().stepInterval, 7)
    s1.saveGlobal({ stepInterval: 11 })
    const s2 = new AdvisorStore({ homeDir: t.dir, defaults: { defaultEnabled: false, stepInterval: 7 } })
    assert.equal(s2.getSettings().defaultEnabled, true, 'saved file still has defaultEnabled true from the seed at save time')
    assert.equal(s2.getSettings().stepInterval, 11, 'saved value wins')
  } finally { t.cleanup() }
})

test('resetSession restores current defaults and clears the previous review/led bookkeeping', () => {
  const t = temp()
  try {
    const store = new AdvisorStore({ homeDir: t.dir })
    store.updateSession('s', { enabled: true, modelSource: 'explicit', provider: 'p', model: 'm', intervention: 'led' })
    store.setHostFields('s', { lastReview: { text: 'old', id: 'old', time: 1 }, previousMainModel: { provider: 'a', model: 'b' }, ledStartedAt: 1 })
    store.saveGlobal({ defaultIntervention: 'auto', defaultEnabled: false })
    const reset = store.resetSession('s')
    assert.equal(reset.enabled, false); assert.equal(reset.intervention, 'auto'); assert.equal(reset.lastReview, null)
    assert.deepEqual(reset.previousMainModel, { provider: 'a', model: 'b' }, 'pending original-model restore survives a session reset')
    assert.equal(reset.ledStartedAt, 1)
  } finally { t.cleanup() }
})

test('host-owned fields sanitize runaway output and emit update events', () => {
  const t = temp()
  try {
    const store = new AdvisorStore({ homeDir: t.dir })
    const events = []
    const off = store.subscribe(e => events.push(e))
    store.getSessionState('s')
    const saved = store.setHostFields('s', { lastReview: { id: 'r', text: 'x'.repeat(20000), modelLabel: 'p/m', time: 5, usage: { inputTokens: 3, outputTokens: 4 }, extraField: 'drop me' } })
    assert.ok(saved.lastReview.text.length <= 8000)
    assert.equal(saved.lastReview.usage.outputTokens, 4)
    assert.equal('extraField' in saved.lastReview, false)
    assert.throws(() => store.setHostFields('s', { bogus: 1 }), /unknown host field/)
    assert.ok(events.some(e => e.type === 'session-host-updated'), 'host-only updates notify without triggering a reconcile')
    off()
  } finally { t.cleanup() }
})

function* walk(dir) {
  let entries
  try { entries = requireDir(dir) } catch { return }
  for (const entry of entries) {
    if (entry.isDirectory()) yield* walk(join(dir, entry.name))
    else yield join(dir, entry.name)
  }
}
import { readdirSync } from 'node:fs'
function requireDir(dir) { return readdirSync(dir, { withFileTypes: true }) }
