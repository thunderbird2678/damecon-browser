// Bundles the Electron app with Bun.build (replaces @electron-forge/plugin-webpack).
//
// Output layout mirrors the old .webpack/ layout so __dirname-relative paths keep working:
//   dist/main/index.js                        main process
//   dist/main/index.worker.js                 updater worker (worker_threads)
//   dist/main/*.preload.js                    electron-chrome-{extensions,web-store} preloads
//   dist/renderer/browser/preload.js          WebUI preload
//
// Usage: bun build.ts [--production]
import { rm, copyFile, mkdir } from 'node:fs/promises'
import path from 'node:path'

const production = process.argv.includes('--production')
const root = import.meta.dir
const dist = path.join(root, 'dist')

const shared = {
  format: 'cjs',
  minify: production,
  sourcemap: production ? 'none' : 'linked',
} as const
const nodeEnv = production ? { 'process.env.NODE_ENV': '"production"' } : {}

// ws optionally requires these native speedups; _http_common is a Node internal.
const nodeExternals = ['electron', 'bufferutil', 'utf-8-validate', '_http_common']

// Bun inlines each module's build-time __dirname/__filename as a string literal
// (`var __dirname = "/abs/source/dir"`). Webpack left them to resolve at runtime, and the
// app relies on that (preload/worker/UI paths, library preload fallbacks). So rewrite them
// to aliases Bun doesn't touch, and bind those to Node's module-wrapper values (dist/main)
// in a banner at the top of each node bundle.
const runtimePaths = {
  define: { __dirname: '__runtime_dirname', __filename: '__runtime_filename' },
  banner: 'var __runtime_dirname = __dirname, __runtime_filename = __filename;',
}

async function build(config: Bun.BuildConfig) {
  const result = await Bun.build(config)
  if (!result.success) {
    for (const log of result.logs) console.error(log)
    throw new Error(`build failed: ${config.entrypoints.join(', ')}`)
  }
  for (const out of result.outputs) {
    if (out.kind === 'entry-point') console.log('  ' + path.relative(root, out.path))
  }
}

const started = performance.now()
await rm(dist, { recursive: true, force: true })

await Promise.all([
  build({
    ...shared,
    entrypoints: [path.join(root, 'index.js')],
    outdir: path.join(dist, 'main'),
    naming: 'index.js',
    target: 'node',
    external: nodeExternals,
    define: { ...nodeEnv, ...runtimePaths.define },
    banner: runtimePaths.banner,
  }),
  build({
    ...shared,
    entrypoints: [path.join(root, 'browser/workers/updater-worker.js')],
    outdir: path.join(dist, 'main'),
    naming: 'index.worker.js',
    target: 'node',
    external: nodeExternals,
    define: { ...nodeEnv, ...runtimePaths.define },
    banner: runtimePaths.banner,
  }),
  build({
    ...shared,
    entrypoints: [path.join(root, 'preload.ts')],
    outdir: path.join(dist, 'renderer/browser'),
    naming: 'preload.js',
    target: 'browser',
    external: ['electron'],
    define: nodeEnv,
  }),
])

// The extension libraries look for their preload next to the bundled main script.
await mkdir(path.join(dist, 'main'), { recursive: true })
for (const spec of ['electron-chrome-extensions/preload', 'electron-chrome-web-store/preload']) {
  const src = require.resolve(spec)
  await copyFile(src, path.join(dist, 'main', path.basename(src)))
  console.log('  ' + path.relative(root, path.join(dist, 'main', path.basename(src))))
}

console.log(
  `built ${production ? 'production' : 'development'} bundle in ${Math.round(performance.now() - started)}ms`,
)
