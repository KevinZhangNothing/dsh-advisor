#!/usr/bin/env node
/**
 * Fast structural checks that complement the node:test suite. Run: npm run check
 * Verifies syntax of every shipped/runtime file, manifest completeness, and that
 * the client bundle stays dependency-free apart from React.
 */
import { readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const fail = (message) => { console.error('✗ ' + message); process.exitCode = 1 }

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
if (pkg.name !== 'dsh-advisor') fail('package name must be dsh-advisor')
if (!pkg.dsh?.bundle?.patch) fail('package.json is missing dsh.bundle.patch')
if (pkg.dsh?.client?.platform !== 'web') fail('package.json is missing dsh.client.platform=web')
for (const file of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', 'README.md', 'LICENSE']) {
  if (!existsSync(join(root, file))) fail('missing required file: ' + file)
}
for (const field of ['name', 'version', 'description', 'license', 'repository', 'engines']) {
  if (!pkg[field]) fail('package.json is missing ' + field)
}
if (!existsSync(join(root, 'docs', 'dev', 'api-0.3.0.md'))) fail('missing API contract notes')
const licenseText = readFileSync(join(root, 'LICENSE'), 'utf8')
if (!licenseText.startsWith('MIT + No Capture License (MITNC-1.1)')) fail('LICENSE must be MITNC-1.1')
if (!licenseText.includes('Copyright (c) 2026 Kevin Zhang')) fail('LICENSE copyright holder missing')
if (pkg.license !== 'SEE LICENSE IN LICENSE') fail('package.json license should point at LICENSE (SEE LICENSE IN LICENSE)')
{
  const stateSource = readFileSync(join(root, 'lib/core/state.js'), 'utf8')
  if (!stateSource.includes("createRequire(import.meta.url)") || !stateSource.includes("require('../../package.json').version")) {
    fail('lib/core/state.js VERSION must be derived from package.json')
  }
}
for (const file of ['README.md', 'README.en.md']) {
  if (!readFileSync(join(root, file), 'utf8').includes('MITNC-1.1')) fail(file + ' must name the MITNC-1.1 license')
}

const sources = [
  'lib/index.js', 'lib/client.js', 'lib/consult.js', 'lib/agent-control.js', 'lib/messages.js',
  'lib/core/state.js', 'lib/core/store.js', 'lib/core/catalog.js', 'lib/core/prompts.js',
  'lib/core/transcript.js', 'lib/core/tokens.js', 'lib/core/redact.js', 'scripts/check.mjs',
]
for (const file of sources) {
  try {
    execFileSync(process.execPath, ['--check', join(root, file)], { stdio: 'pipe' })
  } catch (error) {
    fail(`syntax error in ${file}\n${String(error.stderr || error.message)}`)
  }
}

const client = readFileSync(join(root, 'lib/client.js'), 'utf8')
if (!/require\(['"]react['"]\)/.test(client)) fail('client must use React')
for (const forbidden of ['@deepseek-ai/', 'conversation.input.dock', 'ctx.slots']) {
  if (client.includes(forbidden)) fail('client references forbidden/legacy symbol: ' + forbidden)
}
if (/^import\s/m.test(client)) fail('client must be a plain browser script loaded through __ModuleLoader__ (no ESM imports)')
// Filled primary/switch controls must pair button-primary-fill with label-primary-foreground.
// brand-primary is a FOREGROUND token (near-white in dark mode): using it as a fill makes
// white-on-white buttons and switches invisible.
if (!client.includes('--dsw-alias-button-primary-fill')) fail('primary buttons must use button-primary-fill')
if (!client.includes('--dsw-alias-label-primary-foreground')) fail('primary buttons must use label-primary-foreground')
if (/background:\s*(?:enabled|checked)\s*\?\s*C\.accent/.test(client)) fail('switch fill must not use C.accent (brand-primary foreground token)')
if (/background:\s*C\.accent\b/.test(client)) fail('C.accent must not be used as a filled background')
if (/background:\s*[^,;\n]*C\.accent\b/.test(client) && !/C\.accentBlue/.test(client)) fail('use C.accentBlue for borders, not C.accent as a fill')

const host = readFileSync(join(root, 'lib/index.js'), 'utf8') + readFileSync(join(root, 'lib/consult.js'), 'utf8') + readFileSync(join(root, 'lib/agent-control.js'), 'utf8')
if (/from ['"]@deepseek-ai\//.test(host)) fail('host runtime must not import @deepseek-ai packages (optional services via ctx)')
if (!pkg.files.includes('LICENSE')) fail('package files should include LICENSE')

if (!process.exitCode) console.log('✓ dsh-advisor structural checks passed')
