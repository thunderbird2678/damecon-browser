// Electron Forge locates the `electron` package by checking `<app>/node_modules/electron`
// and, failing that, by walking up to a package-lock.json / yarn.lock / pnpm-lock.yaml.
// It does not recognise bun.lock, so with bun's hoisted install it can't find Electron.
// Link the hoisted copy into the shell's node_modules so Forge finds it directly.
const fs = require('fs')
const path = require('path')

const shellDir = path.resolve(__dirname, '../packages/shell')
const target = path.dirname(require.resolve('electron/package.json', { paths: [shellDir] }))
const link = path.join(shellDir, 'node_modules', 'electron')

if (path.resolve(target) === path.resolve(link)) process.exit(0)

fs.mkdirSync(path.dirname(link), { recursive: true })
try {
  fs.rmSync(link, { recursive: true, force: true })
} catch {}
fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
console.log(`linked ${path.relative(process.cwd(), link)} -> ${target}`)
