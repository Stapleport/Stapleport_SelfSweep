import { pathToFileURL } from 'node:url'
import { formatUnits, getAddress, zeroAddress } from 'viem'
import config from './collect.json' with { type: 'json' }
import { database, run, units } from './shop.mjs'

export const sample = {
  TREASURY: '0x' + '11'.repeat(20),
  OPERATOR: '0x' + '22'.repeat(20),
}

export const rates = {
  owner_fee: 0n,
  helper_fee: 0n,
  affiliate_fee: 0n,
}

export function simulatedChain() {
  const state = { balance: 0n, paid_total: 0n, number: 8n, timestamp: 100n, auth: zeroAddress, leanLogic: '0x' + '33'.repeat(20) }
  const wallet = path => getAddress('0x' + path.slice(-40))
  const client = {
    async getBlock({ blockNumber, blockTag }) {
      if (blockNumber == null && blockTag !== 'finalized') throw Error('Expected finalized block')
      const number = blockNumber ?? state.number
      const hash = state.reorg === number ? 'reorg' : 'hash' + number
      return { number, hash, timestamp: state.timestamp }
    },
    async getCode() { return '0xff' },
    async call(tx) { state.call = tx },
    async readContract({ functionName, args, blockNumber }) {
      if (blockNumber !== state.number) throw Error('Mixed block heights')
      switch (functionName) {
        case 'decimals': return state.decimals ?? 18
        case 'Stapleport_version': return state.version ?? 1n
        case 'logicOf': return state.leanLogic
        case 'getwalletadd': return wallet(args[1])
        case 'gettokensreceiveds': {
          if (state.fail) throw Error('RPC unavailable')
          const { balance, paid_total } = state
          const path = args[1][0].paths[0]
          const received = balance + paid_total
          const row = { path, token: config.token, account: wallet(path), balance, paid_total, received, ...state.patch }
          return [{ accountinfos: [row], total_received: received }]
        }
        case 'treasury_settings': return { collect_auth: state.auth }
        case 'systeminfo': return rates
        default: throw Error('Unknown method')
      }
    },
  }
  return { state, client }
}

export async function replay() {
  const db = database(':memory:')
  const { state, client } = simulatedChain()
  const rows = []
  const display = value => formatUnits(value, config.decimals)
  async function observe(step, command = ['check', 'invoice-1']) {
    const { balance, paid_total, delta, status, newlyConfirmed } = await run(db, client, command, sample)
    rows.push({ step, balance: display(balance), swept: display(paid_total), delta: display(delta), status, newlyConfirmed })
    state.number++
    state.timestamp++
  }
  try {
    await observe('Invoice for 10', ['create', 'invoice-1', '10'])
    state.balance = BigInt(units('6'))
    await observe('Payment of 6')
    state.paid_total = state.balance
    state.balance = 0n
    await observe('Sweep')
    state.balance = BigInt(units('4'))
    await observe('Payment of 4')
    await observe('Retry')
    return rows
  } finally {
    db.close()
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log('Offline simulation · USDT')
  console.table(await replay())
}
