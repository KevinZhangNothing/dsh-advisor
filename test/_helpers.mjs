import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function tempDir(prefix = 'dsh-advisor-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

export function makeFakeAgent({ id = 'session-test', status = 'running', model = { provider: 'main-p', model: 'main-m' } } = {}) {
  const state = {
    status,
    model: { ...model },
    messages: [
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '请帮我检查这个方案。' }] },
      { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '好的，我先读取文件。' }] },
    ],
    injected: [],
    followups: [],
    selected: [],
    listeners: new Map(),
    sections: new Map(),
    tools: new Map(),
    sectionLog: [],
    toolLog: [],
  }

  const ctx = {
    on(event, fn) {
      if (!state.listeners.has(event)) state.listeners.set(event, new Set())
      state.listeners.get(event).add(fn)
      return () => state.listeners.get(event)?.delete(fn)
    },
    async emit(event, ...args) {
      const set = state.listeners.get(event)
      if (!set) return
      for (const fn of [...set]) await fn(...args)
    },
    tools: {
      register(def) {
        state.tools.set(def.name, def)
        return () => { state.tools.delete(def.name) }
      },
    },
    systemPrompt: {
      section(section) {
        state.sections.set(section.name, section)
        return () => { state.sections.delete(section.name) }
      },
    },
  }

  const agent = {
    status: status,
    session: {
      id,
      deriveMessages: () => state.messages.slice(),
    },
    options: { ...model },
    ctx,
    model: {
      current: () => ({ ...state.model }),
      select(selection) { state.model = { ...selection }; state.selected.push({ ...selection }) },
    },
    inject(message) { state.injected.push(message) },
    followup(message) { state.followups.push(message) },
  }
  return { agent, state, ctx }
}

export function mockRunner(result = { status: 'ok', id: 'review-1', text: '顾问建议：先验证再执行。', modelLabel: 'adv-p/adv-m' }) {
  const calls = []
  let next = result
  return {
    calls,
    inflight: new Set(),
    setResult(r) { next = r },
    async run(args) {
      calls.push(args)
      return typeof next === 'function' ? await next(args) : { ...next }
    },
    abortSession() {},
    dispose() {},
  }
}

export function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

/** Run a web route handler over real localhost HTTP for faithful req/res semantics. */
export async function withHttpRoutes(register, run) {
  const routes = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const match = routes.find(r => (r.kind === 'exact' ? r.path === url.pathname : url.pathname.startsWith(r.path)))
    if (!match) { res.writeHead(404); res.end('no route'); return }
    try { match.handler(req, res, { id: 'local' }) } catch (error) { res.writeHead(500); res.end(String(error?.message)) }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  register({
    register(route) { routes.push(route); return () => { const i = routes.indexOf(route); if (i >= 0) routes.splice(i, 1) } },
  })
  const base = `http://127.0.0.1:${port}`
  const request = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const response = await fetch(base + path, {
      method, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    })
    const text = await response.text()
    let data = null
    try { data = JSON.parse(text) } catch { /* not json */ }
    return { status: response.status, data, text, headers: response.headers }
  }
  const openEvents = async (path, headers = {}) => {
    const controller = new AbortController()
    const response = await fetch(base + path, { headers, signal: controller.signal })
    return { response, controller }
  }
  try { return await run({ base, request, openEvents, routes }) }
  finally {
    await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve) })
  }
}
