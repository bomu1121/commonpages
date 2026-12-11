// Fails when the shared workbench style copy drifts from workbench-style.lock.json.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const stylePath = path.join(root, 'src', 'styles', 'workbench-base.css')
const lockPath = path.join(root, 'workbench-style.lock.json')

function fail(message) {
  console.error(`styles-check: ${message}`)
  process.exit(1)
}

if (!fs.existsSync(stylePath)) fail('src/styles/workbench-base.css is missing; run `npm run styles:sync` in the main app')
if (!fs.existsSync(lockPath)) fail('workbench-style.lock.json is missing; run `npm run styles:sync` in the main app')

const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
// Line endings are a checkout artifact (text=auto / core.autocrlf), so fold CRLF
// to LF before hashing to keep the lock stable across platforms.
const text = fs.readFileSync(stylePath, 'utf8').replace(/\r\n/g, '\n')
const sha256 = crypto.createHash('sha256').update(text).digest('hex')
if (sha256 !== lock.sha256) {
  fail(`style bytes drifted (expected ${String(lock.sha256).slice(0, 12)}, got ${sha256.slice(0, 12)})`)
}

for (const selector of ['.wf-input', '.wf-btn', '.wf-tabs', '.wf-seg', '.wf-check', '.wf-quiet', '.wf-quiet-line']) {
  if (!text.includes(selector)) fail(`shared base is missing ${selector}`)
}

const entryCandidates = ['src/main.ts', 'src/main.tsx', 'src/styles.css', 'index.html']
const imports = []
for (const name of entryCandidates) {
  const file = path.join(root, name)
  if (!fs.existsSync(file)) continue
  const source = fs.readFileSync(file, 'utf8')
  const patterns = [
    /(?:@import\s+|from\s+|import\s+)['"]([^'"]*workbench-base\.css)['"]/g,
    /href=["']([^"']*workbench-base\.css)["']/g,
  ]
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) imports.push({ file, specifier: match[1] })
  }
}
if (!imports.length) fail('entry styles do not import workbench-base.css')

const unresolved = imports.filter(({ file, specifier }) => {
  if (!specifier.startsWith('.')) return false
  return !fs.existsSync(path.resolve(path.dirname(file), specifier))
})
if (unresolved.length) {
  fail(`workbench-base.css import cannot be resolved: ${unresolved.map(({ file, specifier }) => `${path.relative(root, file)} -> ${specifier}`).join(', ')}`)
}

console.log(`styles-check: ok (${sha256.slice(0, 12)})`)
