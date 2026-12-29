import { readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

const { WORKER_KIT_ROOT: worker, COLLECT_KIT_ROOT: collect } = process.env
if (![worker, collect].every(path => path && isAbsolute(path))) {
  throw Error('Set WORKER_KIT_ROOT and COLLECT_KIT_ROOT to absolute paths to the two source repositories.')
}
if (process.argv.slice(2).some(arg => arg !== '--check')) throw Error('Only --check is supported.')
const read = path => readFile(path, 'utf8')
const receipts = await read(join(collect, 'src/receipts.js'))
const entries = [
  ...['', 'templates/read/', 'templates/combined/', 'templates/executor/']
    .map(prefix => [prefix + 'src/portable/collect-kit/receipts.js', receipts]),
  ['examples/bsc-usdt/receipts.js', receipts],
  ['test/lean-meter.test.mjs', (await read(join(collect, 'test/lean-meter.test.mjs')))
    .replaceAll('../src/lean-meter.js', '../src/portable/collect-kit/lean-meter.js')],
  ['src/portable/collect-kit/lean-meter.js', await read(join(collect, 'src/lean-meter.js'))],
  ['src/portable/collect-kit/merchant-compensation.js', await read(join(collect, 'src/merchant-compensation.js'))],
]
for (const name of ['merchant-fees', 'merchant-dispatch']) {
  const suite = await read(join(worker, 'test', name + '.test.js'))
  const from = '../src/' + name + '.js'
  if (!suite.includes(from)) throw Error('Check test imports for ' + name)
  entries.push(['src/portable/worker-kit/' + name + '.js', await read(join(worker, 'src', name + '.js'))],
    ['test/' + name + '.test.mjs', suite.replaceAll(from, '../src/portable/worker-kit/' + name + '.js')])
}
for (const [file, contents] of entries) {
  const target = new URL('../' + file, import.meta.url)
  if (process.argv.includes('--check')) {
    if (await read(target) !== contents) throw Error('Stale portable file ' + file)
  } else {
    await writeFile(target, contents)
  }
}
console.log('Verified merchant modules and fixtures (' + entries.length + ')')
