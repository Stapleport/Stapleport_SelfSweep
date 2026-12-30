import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { getAddress, id, Interface, parseUnits, ZeroAddress } from 'ethers'

const abi = new Interface([
  'function getwalletadd(address treasury, bytes32 path) view returns (address)',
  'function gettokensreceiveds(address treasury, (address token, bytes32[] paths)[] inputs) view returns (((bytes32 path, address token, address account, uint256 balance, uint256 paid_total, uint256 received)[] accountinfos, uint256 total_received)[])',
  'function collectLean(address treasury, address token, bytes32[] paths, uint256 gasAdvance, uint256 minOut, uint256 deadline)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'event Transfer(address indexed from, address indexed to, uint256 amount)',
  'event LeanCollect(address indexed treasury, address indexed token, uint256 swept, uint256 paidOut, uint256 helperEth, bytes32[] paths)'
])

const experiments = {
  'two-treasuries': {
    channels: ['shared-order', 'shared-order'],
    owners: ['T', 'X'],
    groups: [[0], [1]],
    actions: [{ pay: 0, amount: 49 }, { pay: 1, amount: 7 }, { sweep: [1] }]
  },
  'two-orders': {
    channels: ['order-A', 'order-B'],
    owners: ['T', 'T'],
    groups: [[0, 1]],
    actions: [
      { pay: 1, amount: 49 }, { pay: 0, amount: 30 }, { sweep: [0, 1] },
      { pay: 0, amount: 19 }, { sweep: [0] }
    ]
  }
}

function read({ data, result }, name, args) {
  assert.equal(data, abi.encodeFunctionData(name, args), name + ' input mismatch')
  const decoded = abi.decodeFunctionResult(name, result)
  assert.equal(abi.encodeFunctionResult(name, decoded), result, name + ' result mismatch')
  return decoded[0]
}

function event(address, name, args) {
  return { address, ...abi.encodeEventLog(name, args) }
}

export function verifyTrace(name, trace) {
  const { channels, owners, groups, actions } = experiments[name]
  const { steps, predictions, addresses, chainId, decimals } = trace
  const { token, hub, payer, executor, T, X } = addresses
  assert.equal(chainId, 31337)
  assert.equal(decimals, 18)
  assert.equal(predictions.length, 2)
  assert.equal(steps.length, actions.length + 1)
  const units = n => parseUnits(String(n), decimals)
  const paths = channels.map(channel => id(channel))
  const wallets = predictions.map((call, i) =>
    read(call, 'getwalletadd', [addresses[owners[i]], paths[i]]))
  const roles = [token, hub, payer, executor, T, X, ...wallets, ZeroAddress]
  assert.equal(new Set(roles.map(address => getAddress(address))).size, roles.length)

  const held = [0n, 0n]
  const gross = [0n, 0n]
  const net = { T: 0n, X: 0n }
  const hasCode = [false, false]
  let sweeps = 0
  let fees = 0n

  function verifyAction(tx, action) {
    assert.equal(tx.status, 1)
    assert.equal(tx.value, '0')
    assert(BigInt(tx.gasPrice) > 0n && BigInt(tx.gasUsed) > 0n)
    const transfer = (from, to, amount) => event(token, 'Transfer', [from, to, amount])
    if ('pay' in action) {
      const i = action.pay
      const amount = units(action.amount)
      assert.equal(tx.from, payer)
      assert.equal(tx.to, token)
      assert.equal(tx.data, abi.encodeFunctionData('transfer', [wallets[i], amount]))
      assert.deepEqual(tx.logs, [transfer(payer, wallets[i], amount)])
      held[i] += amount
      gross[i] += amount
      return
    }

    const indices = action.sweep
    const owner = owners[indices[0]]
    const treasury = addresses[owner]
    const selected = indices.map(i => paths[i])
    const args = [treasury, token, selected, 0n, 0n, 0n]
    assert.equal(tx.from, executor)
    assert.equal(tx.to, hub)
    assert.equal(tx.data, abi.encodeFunctionData('collectLean', args))
    const total = indices.reduce((sum, i) => sum + held[i], 0n)
    assert.deepEqual(tx.logs, [
      ...indices.map(i => transfer(wallets[i], hub, held[i])),
      transfer(hub, treasury, total),
      event(hub, 'LeanCollect', [treasury, token, total, total, 0n, selected])
    ])
    for (const i of indices) {
      assert.equal(owners[i], owner)
      held[i] = 0n
      hasCode[i] = true
    }
    net[owner] += total
    fees += BigInt(tx.gasPrice) * BigInt(tx.gasUsed)
    sweeps++
  }

  const start = steps[0]
  const rows = []
  for (const [index, step] of steps.entries()) {
    assert.equal(step.blockNumber, start.blockNumber + index)
    if (index === 0) {
      assert.equal(step.transaction, undefined)
    } else {
      assert.equal(step.transaction.blockNumber, step.blockNumber)
      verifyAction(step.transaction, actions[index - 1])
    }

    assert.equal(step.reads.length, groups.length)
    for (const [j, indices] of groups.entries()) {
      const treasury = addresses[owners[indices[0]]]
      const args = [treasury, [[token, indices.map(i => paths[i])]]]
      const result = read(step.reads[j], 'gettokensreceiveds', args)
      assert.equal(result.length, 1)
      const { accountinfos, total_received } = result[0]
      assert.equal(accountinfos.length, indices.length)
      assert.equal(total_received, indices.reduce((sum, i) => sum + gross[i], 0n))
      for (const [k, i] of indices.entries()) {
        const row = accountinfos[k]
        assert.equal(row.path, paths[i])
        assert.equal(row.token, token)
        assert.equal(row.account, wallets[i])
        assert.equal(row.balance, held[i])
        assert.equal(row.paid_total, gross[i] - held[i])
        assert.equal(row.received, row.balance + row.paid_total)
        assert.equal(row.received, gross[i])
      }
    }
    assert.deepEqual(step.balances, [...held, net.T, net.X, 0n].map(String))
    assert.deepEqual(step.hasCode, hasCode)
    assert.deepEqual(step.nonces, [0, 0, sweeps])
    assert.deepEqual(step.native, ['0', '0', String(BigInt(start.native[2]) - fees)])
    const amounts = [held[0], gross[0], held[1], gross[1], net.T, net.X]
    rows.push([step.blockNumber, ...amounts.map(amount => String(amount / units(1)))])
  }
  return { rows, sweeps, fees }
}

if (import.meta.main) {
  for (const name of Object.keys(experiments)) {
    const trace = JSON.parse(readFileSync(new URL('./' + name + '.json', import.meta.url)))
    const { rows, sweeps, fees } = verifyTrace(name, trace)
    const labels = name === 'two-treasuries' ? ['T', 'X'] : ['A', 'B']
    console.log(name, '·', sweeps, 'sweep(s) · executor paid', String(fees), 'local wei')
    console.log(['Block', ...labels.flatMap(label => [label + ' held', label + ' gross']), 'T net', 'X net'].join('\t'))
    for (const row of rows) console.log(row.join('\t'))
  }
}
