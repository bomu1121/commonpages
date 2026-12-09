import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

const root = path.resolve(import.meta.dirname, '..')
const pluginSource = path.join(root, 'plugin')
const siteSource = path.join(root, 'site')
const PLUGIN_ID = 'commonpages.workbench'
const args = process.argv.slice(2)
const targetIndex = args.indexOf('--target')
const explicitTarget = targetIndex >= 0 ? args[targetIndex + 1] : ''
const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
const pluginRoot = path.resolve(appData, 'com.yebian.notes', 'plugins')
const target = explicitTarget
  ? path.resolve(explicitTarget)
  : path.join(pluginRoot, PLUGIN_ID)

if (!fs.existsSync(path.join(siteSource, 'index.html'))) {
  throw new Error('site/index.html is missing; run npm run build first.')
}
if (!fs.existsSync(path.join(pluginSource, 'plugin.json'))) {
  throw new Error('plugin/plugin.json is missing.')
}
if (path.basename(target) !== PLUGIN_ID) {
  throw new Error(`Refusing to install into ${target}: the folder name must be ${PLUGIN_ID}.`)
}
if (!explicitTarget && !target.startsWith(`${pluginRoot}${path.sep}`)) {
  throw new Error(`Refusing to install outside the plugin root: ${target}`)
}

fs.rmSync(target, { recursive: true, force: true })
fs.mkdirSync(target, { recursive: true })
fs.copyFileSync(path.join(pluginSource, 'plugin.json'), path.join(target, 'plugin.json'))
fs.copyFileSync(path.join(pluginSource, 'main.js'), path.join(target, 'main.js'))
fs.cpSync(siteSource, path.join(target, 'site'), { recursive: true })

const files = fs.readdirSync(target, { recursive: true }).filter((entry) => {
  return fs.statSync(path.join(target, entry)).isFile()
})
console.log(`Installed CommonPages to ${target}`)
console.log(`${files.length} files copied. Restart or refresh Wensu, then enable the plugin in /plugins.`)
console.log('Permissions: browser:open, storage:readwrite, favicon:read')
