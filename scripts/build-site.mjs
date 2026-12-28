import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { readFile, writeFile, copyFile, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { markets, testToken } from '../site/networks.js'
import registry from '../registry.json' with { type: 'json' }

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = join(root, 'dist')
const staticFiles = ['index.html', 'style.css', 'mark.svg', 'executor-transport.js', '_headers']
const assets = new Set([...staticFiles, 'app.js'])
const names = new Set(['gettokensreceiveds', 'long_system_log', 'treasuryView', 'systeminfo', 'logicOf', 'collectLean', 'imputationall', 'LeanCollect', 'CollectEventMode'])
const chains = Object.fromEntries(markets.map(m => [m.chainId, {
  meta: { rpc: m.rpc }, Imputations: m.hub, LongSystemLog: m.logAddress, [m.asset]: m.token,
}]))
chains[testToken.chainId].Test_usdt = testToken.token
const abi = registry.contracts.Imputations.abi.filter(x => names.has(x.name))
const compact = { chains, contracts: { Imputations: { abi } } }
await mkdir(dir, { recursive: true })
for (const file of await readdir(dir)) {
  if (!assets.has(file)) throw new Error('Unexpected file in dist. Move it before deploying: ' + file)
}
const { outputFiles, metafile } = await build({
  absWorkingDir: root, entryPoints: ['site/app.js'], bundle: true, format: 'esm',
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
const js = outputFiles[0].text
if (/SWEEP_PRIVATE_KEY|INTERNAL_TICK_TOKEN|https?:\/\/127\.0\.0\.1|eth_sendRawTransaction/i.test(js)) {
  throw new Error('Unexpected server, signer or RPC in the static app')
}
await writeFile(join(dir, 'app.js'), js)
for (const file of staticFiles) await copyFile(join(root, 'site', file), join(dir, file))
const html = await readFile(join(dir, 'index.html'), 'utf8')
if (!html.includes('app.js') || !html.includes('style.css')) throw new Error('Missing client assets')
const headers = await readFile(join(dir, '_headers'), 'utf8')
for (const m of markets) {
  if (!headers.includes(new URL(m.rpc).origin)) throw new Error('Missing CSP origin for ' + m.chainId)
}
console.log('SelfSweep · ' + markets.length + ' networks · ' + assets.size + ' static assets · JS ' + outputFiles[0].contents.length + ' bytes')
