import assert from 'node:assert/strict'
import { toFunctionSelector } from 'viem'
import { orderToPath } from '@stapleport/collect-kit'
import { createReader, hubAbi } from '../site/chain-read.js'
import { markets, testnet, availableAssets } from '../site/networks.js'

const [base, ...rest] = process.argv.slice(2)
assert.equal(rest.length, 0, 'Usage: node scripts/check-markets.mjs [origin]')
const url = base ? new URL(base) : null
if (url) {
  assert(!url.username && !url.password && !url.search && !url.hash && url.pathname === '/')
  assert(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)))
}
const origin = url?.origin
const treasury = '0x1111111111111111111111111111111111111111'
const path = orderToPath('demo-000001')
const selectors = ['imputationall', 'collectLean'].map(name => toFunctionSelector(hubAbi.find(item => item.name === name)))

async function api(route, input) {
  const response = await fetch(origin + route, {
    method: input ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' }, body: input ? JSON.stringify(input) : undefined,
    signal: AbortSignal.timeout(40000), redirect: 'error', credentials: 'omit',
  })
  const data = await response.json()
  assert(response.ok && data.ok, route + ' HTTP ' + response.status + ' ' + (data.error ?? 'unexpected response'))
  return data
}

if (origin) {
  const info = await api('/api/v1/network')
  assert.equal(info.chainId, testnet.chainId)
  assert.deepEqual(info.networks, markets)
  assert.deepEqual(info.assets, availableAssets)
}

for (const network of availableAssets) {
  const { chainId, asset, token, hub, logAddress } = network
  try {
    const reader = createReader(network, { viaWorker: Boolean(origin), origin })
    const snapshot = await reader.readPath(treasury, path)
    const { address, blockNumber, logError, balance, paid, received } = snapshot
    assert.equal(received, balance + paid)
    assert.equal(logError, null)
    assert.equal(snapshot.logAddress, logAddress)
    const [derived, ...implementations] = await Promise.all([
      reader.hubView('getwalletadd', [treasury, path], blockNumber),
      ...selectors.map(selector => reader.hubView('logicOf', [selector], blockNumber)),
    ])
    assert.equal(derived, address)
    for (const implementation of implementations) assert(BigInt(implementation) > 0n)
    if (origin) {
      const channel = await api('/api/v1/channel', { chainId, asset, treasury, path })
      const page = await api('/api/v1/logs', { chainId, asset, treasury, offset: 0 })
      for (const data of [channel, page]) {
        for (const [k, v] of Object.entries({ chainId, token, asset, hub, logAddress, treasury })) assert.equal(data[k], v)
        assert.equal(data.logError, null)
      }
      assert.equal(channel.address, address)
      assert.equal(channel.path, path)
      assert.equal(BigInt(channel.received), BigInt(channel.balance) + BigInt(channel.paid))
      if (channel.blockHash === page.blockHash) assert.deepEqual(channel.logs, page.logs)
    }
    console.log('OK', chainId, asset, '#' + blockNumber, address)
  } catch (error) {
    process.exitCode = 1
    console.error('FAILED', chainId, asset, error.message, error.cause?.details ?? '')
  }
}
