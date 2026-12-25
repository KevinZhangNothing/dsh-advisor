import test from 'node:test'
import assert from 'node:assert/strict'
import { ModelCatalog } from '../lib/core/catalog.js'

function fakeLlm(overrides = {}) {
  const calls = []
  return {
    calls,
    listProviders: () => [{ id: 'alpha', name: 'Alpha AI' }, { id: 'beta', name: 'Beta AI' }, { id: 'gamma', name: 'Gamma' }],
    async listModels(provider) {
      calls.push(['list', provider])
      if (provider === 'alpha') return [
        { id: 'a1', name: 'Alpha One', description: 'fast', inputModalities: ['text'] },
        { id: 'a2', name: 'Alpha Two', inputModalities: ['text', 'image'] },
      ]
      if (provider === 'beta') throw new Error('missing credential Bearer supersecrettoken12345 api_key=sk-abcdefghijklmnop')
      return []
    },
    async resolveModelInfo(provider, model) {
      calls.push(['resolve', provider, model])
      if (provider === 'beta' && model === 'b1') return { name: 'Beta One', context: { contextWindow: 128000 }, reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' }, inputModalities: ['text'] }
      if (model === 'a1') return { name: 'Alpha One', context: { contextWindow: 64000 }, reasoning: { efforts: [{ id: 'low' }, { id: 'medium' }] }, inputModalities: ['text'] }
      if (model === 'a2') return { name: 'Alpha Two', context: { contextWindow: 200000 }, reasoning: { efforts: [] }, inputModalities: ['text', 'image'] }
      throw new Error('gone')
    },
    ...overrides,
  }
}

test('catalog maps primary models and enriches reasoning/image/window metadata', async () => {
  const llm = fakeLlm()
  const catalog = new ModelCatalog({ getLlm: () => llm, now: () => 1000 })
  const data = await catalog.listModels()
  assert.deepEqual(data.groups.map(g => g.id), ['alpha'])
  const [a1, a2] = data.groups[0].models
  assert.deepEqual([a1.model, a1.modelName, a1.source, a1.metaIncomplete], ['a1', 'Alpha One', 'list', false])
  assert.equal(a1.image, false)
  assert.equal(a1.contextWindow, 64000)
  assert.deepEqual(a1.reasoningEfforts, ['low', 'medium'])
  assert.equal(a2.image, true)
  assert.equal(a2.contextWindow, 200000)
  assert.equal(data.failures.length, 1)
  assert.equal(data.failures[0].id, 'beta')
})

test('catalog never exposes credentials in failure messages', async () => {
  const data = await new ModelCatalog({ getLlm: () => fakeLlm(), now: () => 1 }).listModels()
  const serialized = JSON.stringify(data)
  assert.doesNotMatch(serialized, /supersecrettoken12345/)
  assert.doesNotMatch(serialized, /sk-abcdefghijklmnop/)
  assert.match(data.failures[0].message, /redacted/)
  assert.doesNotMatch(serialized, /"(?:apiKey|api_key|headers|baseURL|credential)"/i)
  assert.doesNotMatch(serialized, /supersecrettoken12345|sk-abcdefghijklmnop/)
})

test('configured custom-endpoint models are merged with source=config even when listModels fails', async () => {
  const llm = fakeLlm()
  const catalog = new ModelCatalog({
    getLlm: () => llm, getConfigModels: (id) => id === 'beta' ? [{ model: 'b1', modelName: 'Beta One' }, { model: 'b1' }, { model: '' }, null] : [],
  })
  const data = await catalog.listModels()
  const beta = data.groups.find(g => g.id === 'beta')
  assert.ok(beta, 'beta group included via configured models')
  assert.equal(beta.models.length, 1)
  assert.equal(beta.models[0].source, 'config')
  assert.equal(beta.models[0].modelName, 'Beta One')
  assert.equal(beta.models[0].reasoningEfforts[0], 'low')
  assert.ok(beta.error)
  assert.equal(beta.models[0].metaIncomplete, false)
})

test('a failing enrichment keeps the base model entry flagged metaIncomplete', async () => {
  const llm = fakeLlm({
    listProviders: () => [{ id: 'delta', name: 'Delta' }],
    async listModels() { return [{ id: 'd1', name: 'Delta One' }] },
  })
  const data = await new ModelCatalog({ getLlm: () => llm }).listModels()
  assert.equal(data.groups[0].models[0].metaIncomplete, true)
  assert.equal(data.groups[0].models[0].image, undefined)
})

test('modelController routableProviders filters groups; its controller failures are surfaced sanitized', async () => {
  const llm = fakeLlm({ listProviders: () => [{ id: 'alpha', name: 'A' }, { id: 'gamma', name: 'G' }] })
  const catalog = new ModelCatalog({
    getLlm: () => llm,
    getModelController: () => ({
      async catalog() {
        return { routableProviders: ['alpha'], failures: [{ id: 'gamma', name: 'G', message: 'not configured key sk-zzzzzzzzzzzz' }] }
      },
    }),
  })
  const data = await catalog.listModels()
  assert.deepEqual(data.groups.map(g => g.id), ['alpha'])
  assert.equal(data.failures.find(f => f.id === 'gamma').message.includes('sk-'), false)
})

test('results are cached, invalidated, and forceRefresh bypasses cache', async () => {
  let now = 100
  const llm = fakeLlm()
  const catalog = new ModelCatalog({ getLlm: () => llm, now: () => now, ttlMs: 1000 })
  const first = await catalog.listModels()
  const second = await catalog.listModels()
  assert.equal(first, second)
  const listCalls = llm.calls.filter(c => c[0] === 'list').length
  await catalog.listModels({ forceRefresh: true })
  assert.ok(llm.calls.filter(c => c[0] === 'list').length > listCalls)
  catalog.invalidate()
  await catalog.listModels()
})

test('missing LLM service or missing listProviders degrades to an empty catalog instead of throwing', async () => {
  assert.deepEqual((await new ModelCatalog({ getLlm: () => undefined }).listModels()).groups, [])
  const data = await new ModelCatalog({ getLlm: () => ({}) }).listModels()
  assert.deepEqual(data.groups, [])
})

test('inspect gives clean metadata and throws a redacted user-facing error when unavailable', async () => {
  const llm = fakeLlm({
    async resolveModelInfo(provider, model) {
      if (provider === 'bad') throw new Error('401 invalid API key sk-secretsecretsecret')
      return { name: 'Beta One', context: { contextWindow: 128000 }, reasoning: { efforts: [{ id: 'low' }] }, inputModalities: ['text'] }
    },
  })
  const catalog = new ModelCatalog({ getLlm: () => llm })
  const info = await catalog.inspect('beta', 'b1')
  assert.equal(info.name, 'Beta One')
  assert.equal(info.contextWindow, 128000)
  await assert.rejects(() => catalog.inspect('bad', 'm'), (error) => {
    assert.equal(error.status, 400)
    assert.doesNotMatch(error.message, /sk-secretsecretsecret/)
    assert.match(error.message, /顾问模型不可用/)
    return true
  })
})

test('model metadata returned never carries non-whitelisted adapter fields', async () => {
  const llm = fakeLlm({
    listProviders: () => [{ id: 'alpha', name: 'Alpha', baseURL: 'http://secret', apiKey: 'sk-shouldnotappear' }],
    async listModels() { return [{ id: 'a1', name: 'A1', headers: { Authorization: 'Bearer nope' }, extra: 'drop' }] },
  })
  const data = await new ModelCatalog({ getLlm: () => llm }).listModels()
  const s = JSON.stringify(data)
  assert.doesNotMatch(s, /baseURL|apiKey|Authorization|Bearer nope|shouldnotappear/)
  assert.equal(data.groups[0].models[0].extra, undefined)
})