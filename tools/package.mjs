import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { zipSync } from 'fflate'

const root = path.resolve(import.meta.dirname, '..')
const PLUGIN_ID = 'commonpages.workbench'
const pluginDir = path.join(root, 'plugin')
const siteDir = path.join(root, 'site')
const distDir = path.join(root, 'dist')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'))
const version = pkg.version

function fail(message) {
  console.error(`package: ${message}`)
  process.exit(1)
}

function assert(condition, message) {
  if (!condition) fail(message)
}

function walk(dir, prefix = '') {
  const files = []
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const absolute = path.join(dir, entry.name)
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) fail(`symbolic links are not allowed: ${relative}`)
    if (entry.isDirectory()) files.push(...walk(absolute, relative))
    else if (entry.isFile()) files.push({ absolute, relative })
  }
  return files
}

assert(/^\d+\.\d+\.\d+$/.test(version), `package.json version must be x.y.z, got ${version}`)
assert(pkg.name === 'commonpages', `package.json name must be commonpages, got ${pkg.name}`)
assert(manifest.id === PLUGIN_ID, `plugin.json id must be ${PLUGIN_ID}, got ${manifest.id}`)
assert(manifest.version === version, `plugin.json version ${manifest.version} must match package.json ${version}`)
assert(manifest.apiVersion === 2, 'plugin.json apiVersion must be 2')
assert(/^\d+\.\d+\.\d+$/.test(manifest.minAppVersion || ''), 'plugin.json minAppVersion must be x.y.z')
assert(manifest.main === 'main.js', 'plugin.json main must be main.js')
assert(fs.existsSync(path.join(pluginDir, 'main.js')), 'plugin/main.js is missing')
assert(fs.existsSync(path.join(siteDir, 'index.html')), 'site/index.html is missing; run npm run build first')
assert(Array.isArray(manifest.permissions), 'plugin.json permissions must be an array')
for (const permission of ['browser:open', 'storage:readwrite', 'favicon:read']) {
  assert(manifest.permissions.includes(permission), `plugin.json must declare ${permission}`)
}
assert(Array.isArray(manifest.panels) && manifest.panels.length === 1, 'plugin.json must declare one panel')
const [panel] = manifest.panels
assert(panel.id === 'workbench', 'panel id must be workbench')
assert(panel.context === 'workbench', 'panel context must be workbench')
assert(Array.isArray(panel.capabilities), 'panel capabilities must be an array')
assert(panel.capabilities.length === 0, 'CommonPages is UI-only; panel capabilities must stay empty')
assert(panel.local === 'index.html', 'panel local must be index.html')

const repository = (process.env.REPOSITORY_URL || manifest.repository || '').trim()
if (repository) {
  assert(/^https:\/\/[^\s]+$/.test(repository) && repository.length <= 500, 'repository must be an https URL')
}
const repositoryUrl = repository.replace(/\.git$/, '')
assert(repositoryUrl, 'repository is required to publish registry.json')
assert(
  manifest.registry === `${repositoryUrl}/releases/latest/download/registry.json`,
  `plugin.json registry must point at ${repositoryUrl}/releases/latest/download/registry.json`,
)

const refType = (process.env.GITHUB_REF_TYPE || '').trim()
const tag = (process.env.RELEASE_TAG || (refType === 'tag' ? process.env.GITHUB_REF_NAME : '') || '').trim()
if (tag) {
  const normalized = tag.replace(/^v/, '')
  assert(normalized === version, `release tag ${tag} does not match version ${version}`)
}

fs.rmSync(distDir, { recursive: true, force: true })
const staging = path.join(distDir, PLUGIN_ID)
fs.mkdirSync(staging, { recursive: true })
fs.cpSync(pluginDir, staging, { recursive: true })
fs.cpSync(siteDir, path.join(staging, 'site'), { recursive: true })

if (repository && repository !== manifest.repository) {
  const stagedManifest = { ...manifest, repository }
  fs.writeFileSync(path.join(staging, 'plugin.json'), `${JSON.stringify(stagedManifest, null, 2)}\n`)
}

const files = walk(staging)
assert(files.length > 0, 'staging directory is empty')
const entries = {}
for (const file of files) {
  entries[`${PLUGIN_ID}/${file.relative}`] = new Uint8Array(fs.readFileSync(file.absolute))
}
const zipped = zipSync(entries, { level: 9 })
const zipName = `${PLUGIN_ID}-${version}.zip`
const zipPath = path.join(distDir, zipName)
fs.writeFileSync(zipPath, Buffer.from(zipped))
const digest = crypto.createHash('sha256').update(zipped).digest('hex')
fs.writeFileSync(`${zipPath}.sha256`, `${digest}  ${zipName}\n`)
const releaseTag = tag || `v${version}`
const registry = {
  plugins: [
    {
      id: PLUGIN_ID,
      version,
      zip: `${repositoryUrl}/releases/download/${releaseTag}/${zipName}`,
      sha256: digest,
      minAppVersion: manifest.minAppVersion,
    },
  ],
}
fs.writeFileSync(path.join(distDir, 'registry.json'), `${JSON.stringify(registry, null, 2)}\n`)

console.log(`Packaged ${PLUGIN_ID} ${version}`)
console.log(`Files: ${files.length} · ZIP: ${(zipped.length / 1024).toFixed(1)} KiB`)
console.log(`ZIP: ${zipPath}`)
console.log(`Registry: ${path.join(distDir, 'registry.json')}`)
console.log(`SHA256: ${digest}`)
