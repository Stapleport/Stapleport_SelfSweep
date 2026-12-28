import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { readFile, writeFile, copyFile, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { markets } from '../site/networks.js'
import { compact } from './public-markets.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = join(root, 'dist')
const staticFiles = ['index.html', 'mark.svg', 'executor-transport.js', '_headers']
const assets = new Set([...staticFiles, 'app.js', 'style.css'])
await mkdir(dir, { recursive: true })
for (const file of await readdir(dir)) {
  if (!assets.has(file)) throw new Error('Unexpected file in dist. Move it before deploying: ' + file)
}
const { outputFiles, metafile } = await build({
  absWorkingDir: root, entryPoints: ['site/app.js'], bundle: true, format: 'esm', outfile: join(dir, 'app.js'),
  alias: { '@quick-engine': join(root, 'site'), '@quick-template': join(root, 'wrangler.sweep.jsonc') },
  define: { 'process.env.NODE_ENV': '"production"' },
  target: 'es2022', platform: 'browser', minify: true, legalComments: 'none',
  write: false, metafile: true, loader: { '.jsonc': 'json' },
  plugins: [{
    name: 'public-markets',
    setup(builder) {
      builder.onLoad({ filter: /[/\\]registry\.json$/ }, () => ({ contents: JSON.stringify(compact), loader: 'json' }))
    },
  }],
})
for (const [path, item] of Object.entries(Object.values(metafile.outputs)[0].inputs)) {
  if (item.bytesInOutput && /(^src\/(?!portable\/collect-kit\/)|worker-kit|viem\/_esm\/accounts\/privateKey)/.test(path)) {
    throw new Error('Server code in browser bundle: ' + path)
  }
}
const js = outputFiles.find(file => file.path.endsWith('/app.js')).text
const css = outputFiles.find(file => file.path.endsWith('/app.css')).text
if (/SWEEP_PRIVATE_KEY|INTERNAL_TICK_TOKEN|https?:\/\/127\.0\.0\.1|eth_sendRawTransaction/i.test(js)) {
  throw new Error('Unexpected server, signer or RPC in the static app')
}
await writeFile(join(dir, 'app.js'), js)
await writeFile(join(dir, 'style.css'), css)
for (const file of staticFiles) await copyFile(join(root, 'site', file), join(dir, file))
const html = await readFile(join(dir, 'index.html'), 'utf8')
if (!html.includes('app.js') || !html.includes('style.css')) throw new Error('Missing client assets')
const headers = await readFile(join(dir, '_headers'), 'utf8')
for (const m of markets) {
  if (!headers.includes(new URL(m.rpc).origin)) throw new Error('Missing CSP origin for ' + m.chainId)
}
console.log('SelfSweep · ' + markets.length + ' networks · ' + assets.size + ' static assets · JS ' + outputFiles[0].contents.length + ' bytes')
