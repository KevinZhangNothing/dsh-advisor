
/** Pure defaults and validation for advisor settings and per-session state. */

import { createRequire } from 'node:module'

// Single source of truth: package.json. The API's `version` field and the
// settings file's `version` must never drift from the published package version.
const require = createRequire(import.meta.url)
export const VERSION = require('../../package.json').version

export const LIMITS = Object.freeze({
  stepInterval: [1, 100],
  intervalSeconds: [15, 1800],
  timeoutMs: [10_000, 300_000],
  maxOutputTokens: [128, 8192],
  directMaxOutputTokens: [256, 16384],
  maxReviewsPerTurn: [1, 50],
  contextBudgetTokens: [0, 2_000_000],
})

export const MODEL_SOURCES = Object.freeze(['follow-main', 'explicit'])
export const INTERVENTIONS = Object.freeze(['auto', 'step', 'time', 'led'])
export const DEFAULT_INTERVENTIONS = Object.freeze(['auto', 'step', 'time'])
export const LANGUAGES = Object.freeze(['follow-user', 'zh', 'en'])

export const DEFAULTS = Object.freeze({
  defaultEnabled: false,
  defaultModel: null,
  defaultIntervention: 'auto',
  stepInterval: 5,
  intervalSeconds: 60,
  timeoutMs: 120_000,
  maxOutputTokens: 1024,
  directMaxOutputTokens: 2400,
  maxReviewsPerTurn: 6,
  contextBudgetTokens: 0,
  includeImages: true,
  language: 'follow-user',
  consultantReadonlyFirst: true,
})

/** A user-facing failure carrying an HTTP status when it originates from the web API. */
export class AdvisorError extends Error {
  constructor(status, message, code = 'ADVISOR_ERROR') {
    super(message)
    this.name = 'AdvisorError'
    this.status = status
    this.code = code
  }
}

export function invalid(message) {
  return new AdvisorError(400, message, 'INVALID_INPUT')
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

function assertPlainObject(value, label) {
  if (!isObject(value)) throw invalid(`${label} 必须是对象`)
  return value
}

function bool(value, field) {
  if (typeof value !== 'boolean') throw invalid(`${field} 必须是布尔值`)
  return value
}

function intInRange(value, field, [min, max]) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw invalid(`${field} 必须是 ${min}–${max} 的整数`)
  }
  return value
}

function enumValue(value, field, allowed) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw invalid(`${field} 必须是 ${allowed.join(' / ')} 之一`)
  }
  return value
}

function cleanString(value, field, max) {
  if (typeof value !== 'string') throw invalid(`${field} 必须是字符串`)
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > max || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw invalid(`${field} 不能为空且长度不能超过 ${max}`)
  }
  return trimmed
}

export function validateEffort(value, field = 'reasoningEffort') {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw invalid(`${field} 必须是字符串`)
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 80 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw invalid(`${field} 格式不正确`)
  }
  return trimmed
}

/** Accept null (no pinned model) or an exact {provider, model, reasoningEffort?} reference. */
export function validateModelRef(value, field = 'defaultModel') {
  if (value === null) return null
  const ref = assertPlainObject(value, field)
  for (const key of Object.keys(ref)) {
    if (!['provider', 'model', 'reasoningEffort'].includes(key)) throw invalid(`${field} 含未知字段：${key}`)
  }
  const provider = cleanString(ref.provider, `${field}.provider`, 120)
  const model = cleanString(ref.model, `${field}.model`, 240)
  const reasoningEffort = validateEffort(ref.reasoningEffort, `${field}.reasoningEffort`)
  return { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
}

export function validateGlobalPatch(patch) {
  assertPlainObject(patch, 'values')
  const out = {}
  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case 'defaultEnabled': out[key] = bool(value, key); break
      case 'defaultModel': out[key] = validateModelRef(value, key); break
      case 'defaultIntervention': out[key] = enumValue(value, key, DEFAULT_INTERVENTIONS); break
      case 'stepInterval':
      case 'intervalSeconds':
      case 'timeoutMs':
      case 'maxOutputTokens':
      case 'directMaxOutputTokens':
      case 'maxReviewsPerTurn':
      case 'contextBudgetTokens':
        out[key] = intInRange(value, key, LIMITS[key]); break
      case 'includeImages':
      case 'consultantReadonlyFirst':
        out[key] = bool(value, key); break
      case 'language': out[key] = enumValue(value, key, LANGUAGES); break
      default: throw invalid(`未知设置字段：${key}`)
    }
  }
  return out
}

/** Fields a browser may change. All other session fields are host-owned. */
export const SESSION_CLIENT_FIELDS = Object.freeze([
  'enabled', 'modelSource', 'provider', 'model', 'reasoningEffort', 'intervention',
  'stepInterval', 'intervalSeconds', 'timeoutMs',
])

export function validateSessionPatch(patch, base) {
  assertPlainObject(patch, 'values')
  const out = {}
  for (const [key, value] of Object.entries(patch)) {
    if (!SESSION_CLIENT_FIELDS.includes(key)) throw invalid(`未知或不可修改的会话字段：${key}`)
    switch (key) {
      case 'enabled': out.enabled = bool(value, key); break
      case 'modelSource': out.modelSource = enumValue(value, key, MODEL_SOURCES); break
      case 'provider': out.provider = value === null ? null : cleanString(value, key, 120); break
      case 'model': out.model = value === null ? null : cleanString(value, key, 240); break
      case 'reasoningEffort': out.reasoningEffort = validateEffort(value, key); break
      case 'intervention': out.intervention = enumValue(value, key, INTERVENTIONS); break
      case 'stepInterval':
      case 'intervalSeconds':
      case 'timeoutMs':
        out[key] = intInRange(value, key, LIMITS[key]); break
      default: throw invalid(`不可修改的会话字段：${key}`)
    }
  }

  const next = { ...base, ...out }
  if (next.modelSource === 'follow-main') {
    next.provider = null
    next.model = null
    next.reasoningEffort = null
  } else {
    if ('modelSource' in out || 'provider' in out || 'model' in out) {
      // A reasoning effort belongs to one exact model; never carry it to a different target.
      if (next.provider !== base.provider || next.model !== base.model) {
        if (!('reasoningEffort' in out)) next.reasoningEffort = null
      }
      if ('reasoningEffort' in out && out.reasoningEffort !== null && !('provider' in out)) {
        // An effort patch without a target keeps its existing provider/model.
      }
      if (!next.provider || !next.model) throw invalid('指定顾问模型时必须同时提供 provider 和 model')
    }
    if (next.provider === null || next.model === null) throw invalid('指定顾问模型时必须同时提供 provider 和 model')
    if (typeof next.provider !== 'string' || typeof next.model !== 'string') throw invalid('顾问模型格式不正确')
  }
  if (next.enabled && next.intervention === 'led' && next.modelSource !== 'explicit') {
    throw invalid('首席顾问主导需要先选择一个明确的顾问模型（不能跟随主模型）')
  }
  return next
}

export function createSessionFromGlobal(global, sessionId, now = Date.now()) {
  const model = global.defaultModel
  return {
    sessionId,
    enabled: global.defaultEnabled,
    modelSource: model ? 'explicit' : 'follow-main',
    provider: model ? model.provider : null,
    model: model ? model.model : null,
    reasoningEffort: model ? model.reasoningEffort ?? null : null,
    intervention: global.defaultIntervention,
    stepInterval: global.stepInterval,
    intervalSeconds: global.intervalSeconds,
    timeoutMs: global.timeoutMs,
    previousMainModel: null,
    lastReview: null,
    lastAsk: null,
    lastAttempt: null,
    ledStartedAt: null,
    createdAt: now,
    updatedAt: now,
  }
}

function readEnum(value, fallback, allowed) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback
}

function readInt(value, field, fallback) {
  const [min, max] = LIMITS[field]
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback
}

function readBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

/** Lenient loading: unknown or malformed stored fields fall back to defaults. */
export function normalizeLoadedGlobal(raw) {
  const g = { ...DEFAULTS }
  if (!isObject(raw)) return g
  g.defaultEnabled = readBool(raw.defaultEnabled, g.defaultEnabled)
  g.defaultIntervention = readEnum(raw.defaultIntervention, g.defaultIntervention, DEFAULT_INTERVENTIONS)
  for (const key of ['stepInterval', 'intervalSeconds', 'timeoutMs', 'maxOutputTokens', 'directMaxOutputTokens', 'maxReviewsPerTurn', 'contextBudgetTokens']) {
    g[key] = readInt(raw[key], key, g[key])
  }
  g.includeImages = readBool(raw.includeImages, g.includeImages)
  g.consultantReadonlyFirst = readBool(raw.consultantReadonlyFirst, g.consultantReadonlyFirst)
  g.language = readEnum(raw.language, g.language, LANGUAGES)
  try { g.defaultModel = validateModelRef(raw.defaultModel ?? null) } catch { g.defaultModel = null }
  return g
}

function normalizeUsage(raw) {
  if (!isObject(raw)) return undefined
  const out = {}
  for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'reasoningTokens']) {
    if (Number.isFinite(raw[key]) && raw[key] >= 0) out[key] = Math.floor(raw[key])
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function normalizeReviewMeta(raw) {
  if (!isObject(raw)) return null
  if (typeof raw.text !== 'string' || !raw.text) return null
  return {
    id: typeof raw.id === 'string' && raw.id.length <= 100 ? raw.id : `legacy-${Number.isFinite(raw.time) ? raw.time : 0}`,
    text: raw.text.slice(0, 8000),
    modelLabel: typeof raw.modelLabel === 'string' ? raw.modelLabel.slice(0, 240) : 'advisor',
    provider: typeof raw.provider === 'string' ? raw.provider.slice(0, 120) : undefined,
    model: typeof raw.model === 'string' ? raw.model.slice(0, 240) : undefined,
    trigger: typeof raw.trigger === 'string' ? raw.trigger.slice(0, 20) : 'review',
    time: Number.isFinite(raw.time) ? raw.time : 0,
    truncated: raw.truncated === true,
    delivered: raw.delivered !== false,
    stale: raw.stale === true,
    usage: normalizeUsage(raw.usage),
  }
}

export function normalizeLastAttempt(raw) {
  if (!isObject(raw) || typeof raw.status !== 'string') return null
  return {
    status: raw.status.slice(0, 40),
    message: typeof raw.message === 'string' ? raw.message.slice(0, 500) : '',
    trigger: typeof raw.trigger === 'string' ? raw.trigger.slice(0, 20) : 'review',
    time: Number.isFinite(raw.time) ? raw.time : 0,
    modelLabel: typeof raw.modelLabel === 'string' ? raw.modelLabel.slice(0, 240) : undefined,
  }
}

export function normalizeLastAsk(raw) {
  if (!isObject(raw) || typeof raw.text !== 'string') return null
  // Direct answers can legitimately be larger than reviews (up to 16384 output tokens).
  // Keep a generous bound, but NEVER clip silently: mark the result as truncated.
  let text = raw.text
  let clipped = false
  if (text.length > 128000) { text = text.slice(0, 128000); clipped = true }
  return {
    id: typeof raw.id === 'string' ? raw.id.slice(0, 100) : `legacy-${Number.isFinite(raw.time) ? raw.time : 0}`,
    question: typeof raw.question === 'string' ? raw.question.slice(0, 8000) : '',
    text,
    modelLabel: typeof raw.modelLabel === 'string' ? raw.modelLabel.slice(0, 240) : 'advisor',
    provider: typeof raw.provider === 'string' ? raw.provider.slice(0, 120) : undefined,
    model: typeof raw.model === 'string' ? raw.model.slice(0, 240) : undefined,
    trigger: typeof raw.trigger === 'string' ? raw.trigger.slice(0, 20) : 'direct',
    reasoningEffort: typeof raw.reasoningEffort === 'string' ? raw.reasoningEffort.slice(0, 80) : undefined,
    usage: normalizeUsage(raw.usage),
    status: typeof raw.status === 'string' ? raw.status.slice(0, 40) : 'ok',
    time: Number.isFinite(raw.time) ? raw.time : 0,
    truncated: raw.truncated === true || clipped,
  }
}

/** Lenient loading for a persisted per-session state. Global defaults seed missing fields. */
export function normalizeLoadedSession(raw, global, sessionId, now = Date.now()) {
  const state = createSessionFromGlobal(global, sessionId, now)
  if (!isObject(raw)) return state
  state.enabled = readBool(raw.enabled, state.enabled)
  state.intervention = readEnum(raw.intervention, state.intervention, INTERVENTIONS)
  state.stepInterval = readInt(raw.stepInterval, 'stepInterval', state.stepInterval)
  state.intervalSeconds = readInt(raw.intervalSeconds, 'intervalSeconds', state.intervalSeconds)
  state.timeoutMs = readInt(raw.timeoutMs, 'timeoutMs', state.timeoutMs)
  state.modelSource = readEnum(raw.modelSource, state.modelSource, MODEL_SOURCES)
  if (state.modelSource === 'explicit') {
    try {
      const ref = validateModelRef({ provider: raw.provider, model: raw.model, reasoningEffort: raw.reasoningEffort })
      state.provider = ref.provider
      state.model = ref.model
      state.reasoningEffort = ref.reasoningEffort ?? null
    } catch {
      state.modelSource = 'follow-main'
      state.provider = null; state.model = null; state.reasoningEffort = null
    }
  } else {
    state.provider = null; state.model = null; state.reasoningEffort = null
  }
  if (state.enabled && state.intervention === 'led' && state.modelSource !== 'explicit') {
    state.enabled = false
    state.intervention = 'auto'
  }
  try { state.previousMainModel = raw.previousMainModel ? validateModelRef(raw.previousMainModel, 'previousMainModel') : null } catch { state.previousMainModel = null }
  state.lastReview = normalizeReviewMeta(raw.lastReview)
  state.lastAttempt = normalizeLastAttempt(raw.lastAttempt)
  state.lastAsk = normalizeLastAsk(raw.lastAsk)
  state.ledStartedAt = Number.isFinite(raw.ledStartedAt) ? raw.ledStartedAt : null
  if (state.intervention !== 'led' && !state.previousMainModel) state.ledStartedAt = null
  state.createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : now
  state.updatedAt = Number.isFinite(raw.updatedAt) ? raw.updatedAt : now
  return state
}

export function modelLabelOf(ref, fallback = '跟随主模型') {
  if (!ref?.provider || !ref?.model) return fallback
  return `${ref.provider}/${ref.model}`
}

/** Server-owned fields outside the browser-editable surface. */
export const SESSION_HOST_FIELDS = Object.freeze(['lastReview', 'lastAsk', 'lastAttempt', 'previousMainModel', 'ledStartedAt'])
