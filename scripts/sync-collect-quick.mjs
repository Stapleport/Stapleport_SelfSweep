import { copyFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = process.argv[2] ? resolve(process.argv[2])
  : resolve(root, '../Stapleport_Web_newui/src/features/serverless/quick')
const target = join(root, 'site/quick')
const files = [
  'QuickChannel.jsx', 'useChannel.js', 'WalletPay.jsx', 'Sweep.jsx', 'PrivateExecutor.jsx', 'Records.jsx',
  'quick.css', 'wallet-pay.css', 'sweep.css', 'private.css', 'records.css',
]
await mkdir(target, { recursive: true })
for (const name of files) await copyFile(join(source, name), join(target, name))
console.log('Synced ' + files.length + ' Collect quick flow sources')
