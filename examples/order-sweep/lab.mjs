import assert from 'node:assert/strict'
import {
  AbiCoder, Contract, ZeroAddress, getCreate2Address, id, keccak256, parseUnits
} from 'ethers'
import { contracts, fixture } from './fixture.mjs'

const T = '0x1000000000000000000000000000000000000001'
const X = '0x2000000000000000000000000000000000000002'
const units = value => parseUnits(String(value), 18)
const paths = Array.from({ length: 10_000 }, (_, i) => id(`demo-invoice-${1001 + i}`))
const [pathA, pathB] = paths

async function checkAddresses(first, replay) {
  const blockTag = await first.provider.getBlockNumber()
  assert.equal(await replay.provider.getBlockNumber(), blockTag)
  assert.equal(first.factory.target, replay.factory.target)
  const batchSize = 250

  async function derive(factory, treasury, channels) {
    const addresses = []
    for (let i = 0; i < channels.length; i += batchSize) {
      const page = channels.slice(i, i + batchSize)
      addresses.push(...await factory.predictMany(treasury, page, { blockTag }))
    }
    return addresses
  }

  const original = await derive(first.factory, T, paths)
  assert.equal(new Set(original).size, 10_000)
  assert.ok(!original.includes(ZeroAddress))
  assert.deepEqual(await derive(first.factory, T, paths), original)
  const other = await derive(first.factory, X, paths)
  assert.equal(new Set([...original, ...other]).size, 20_000)
  assert.ok(!other.includes(ZeroAddress))

  const reverse = await derive(replay.factory, T, paths.toReversed())
  assert.deepEqual(reverse.reverse(), original)
  const initCodeHash = keccak256('0x' + contracts.OrderWallet.evm.bytecode.object)
  const coder = AbiCoder.defaultAbiCoder()
  for (const [i, path] of paths.entries()) {
    const salt = keccak256(coder.encode(['address', 'bytes32'], [T, path]))
    assert.equal(original[i], getCreate2Address(first.factory.target, salt, initCodeHash))
  }

  for (let i = 0; i < original.length; i += batchSize) {
    await Promise.all(original.slice(i, i + batchSize).map(async address => {
      assert.equal(await replay.provider.getCode(address, blockTag), '0x', address)
    }))
  }
  for (const { provider } of [first, replay]) assert.equal(await provider.getBlockNumber(), blockTag)
  console.log('10,000 unique addresses. All retries, reverse lookups and CREATE2 checks matched.')
  console.log('10,000 changed with treasury X. All 10,000 original addresses had empty code.')
}

async function mined(action) {
  const receipt = await (await action).wait()
  assert.equal(receipt.status, 1)
  return receipt
}

async function checkTreasuries({ provider, factory, token, payer, executor, replacement }) {
  const a = await factory.predict(T, pathA)
  const x = await factory.predict(X, pathA)
  assert.notEqual(a, x)
  await mined(token.connect(payer).transfer(a, units(49)))
  await mined(token.connect(payer).transfer(x, units(7)))
  for (const wallet of [a, x]) assert.equal(await provider.getCode(wallet), '0x')

  await mined(factory.connect(executor).sweep(X, token.target, [pathA]))
  assert.equal(await token.balanceOf(X), units(7))
  assert.equal(await token.balanceOf(T), 0n)
  assert.equal(await token.balanceOf(x), 0n)
  assert.equal(await token.balanceOf(a), units(49))
  assert.equal(await token.balanceOf(executor.address), 0n)
  assert.equal(await provider.getCode(a), '0x')
  assert.notEqual(await provider.getCode(x), '0x')
  console.log('Same path, two stores. X received 7, the T order retained 49, the executor received 0.')

  await mined(factory.connect(executor).sweep(executor.address, token.target, [pathA]))
  assert.equal(await token.balanceOf(a), units(49))
  assert.equal(await token.balanceOf(executor.address), 0n)
  const receipt = await mined(factory.connect(replacement).sweep(T, token.target, [pathA, pathA]))
  assert.equal(receipt.from, replacement.address)
  assert.equal(await token.balanceOf(T), units(49))
  assert.equal(await token.balanceOf(a), 0n)
  assert.equal(await token.balanceOf(replacement.address), 0n)
  assert.equal(await factory.swept(a, token.target), units(49))
  await mined(factory.connect(executor).sweep(T, token.target, [pathA]))
  assert.equal(await token.balanceOf(T), units(49))
  assert.equal(await factory.swept(a, token.target), units(49))
  console.log('A replacement executor swept the old order to T. Duplicates and a retry moved nothing extra.')
}

async function checkPayments({ provider, factory, token, payer, executor }) {
  const a = await factory.predict(T, pathA)
  const b = await factory.predict(T, pathB)
  assert.equal(await token.decimals(), 18n)
  const before = await provider.getBlockNumber()
  const initialGas = await provider.getBalance(executor.address, before)

  async function read(wallet, blockTag) {
    const balance = await token.balanceOf(wallet, { blockTag })
    const swept = await factory.swept(wallet, token.target, { blockTag })
    return { balance, swept, gross: balance + swept }
  }
  const baselineA = (await read(a, before)).gross
  const baselineB = (await read(b, before)).gross
  assert.deepEqual([baselineA, baselineB], [0n, 0n])
  const rows = []

  async function snapshot(step, receipt, expected, deployed) {
    const blockTag = receipt.blockNumber
    const A = await read(a, blockTag)
    const B = await read(b, blockTag)
    const treasury = await token.balanceOf(T, { blockTag })
    const values = [A.balance, A.gross - baselineA, B.balance, B.gross - baselineB, treasury]
    assert.deepEqual(values, expected.map(units), step)
    assert.equal(await token.balanceOf(executor.address, { blockTag }), 0n)
    for (const wallet of [a, b]) {
      assert.equal(await provider.getBalance(wallet, blockTag), 0n)
      assert.equal((await provider.getCode(wallet, blockTag)) !== '0x', deployed)
    }
    const [balanceA, paidA, balanceB, paidB, received] = values.map(value => String(value / units(1)))
    rows.push({ step, balanceA, paidA, balanceB, paidB, received })
  }

  const pay = (wallet, amount) => mined(token.connect(payer).transfer(wallet, units(amount)))
  const sweep = channels => mined(factory.connect(executor).sweep(T, token.target, channels))
  await snapshot('B pays 49', await pay(b, 49), [0, 0, 49, 49, 0], false)
  const partial = await pay(a, 30)
  await snapshot('A pays 30', partial, [30, 30, 49, 49, 0], false)
  const first = await sweep([pathA, pathB])
  await snapshot('Sweep A + B', first, [0, 30, 0, 49, 79], true)
  const code = await provider.getCode(a, first.blockNumber)
  await snapshot('A adds 19', await pay(a, 19), [19, 49, 0, 49, 79], true)

  const wallet = new Contract(a, contracts.OrderWallet.abi, executor)
  await assert.rejects(
    wallet.forward.staticCall(token.target, executor.address, units(19)),
    error => error.revert?.name === 'OnlyFactory'
  )
  const second = await sweep([pathA])
  await snapshot('Sweep A', second, [0, 49, 0, 49, 98], true)
  assert.equal(await provider.getCode(a, second.blockNumber), code)
  const beforeSweep = await read(a, partial.blockNumber)
  const afterSweep = await read(a, first.blockNumber)
  assert.equal(beforeSweep.balance + afterSweep.swept - baselineA, units(60))
  assert.equal(beforeSweep.gross - baselineA, units(30))
  assert.equal(afterSweep.gross - baselineA, units(30))
  assert.equal((await read(b, first.blockNumber)).gross - baselineB, units(49))
  assert.equal(await provider.getTransactionCount(T), 0)
  assert.equal(await provider.getTransactionCount(executor.address), 2)
  for (const receipt of [first, second]) {
    assert.equal(receipt.from, executor.address)
    assert.equal(receipt.to, factory.target)
    assert.ok(receipt.fee > 0n)
  }
  assert.equal(initialGas - await provider.getBalance(executor.address), first.fee + second.fee)
  console.table(rows)
  console.log('Mixing blocks counted A twice (60). Both same-block reads correctly showed 30.')
  console.log('At the first sweep block, only B was fully paid. The later top-up left that history intact.')
  console.log('Treasury T received 98 and signed 0 transactions. One executor paid both fees and received 0.')
}

const first = await fixture()
const replay = await fixture()
try {
  await checkAddresses(first, replay)
  await checkTreasuries(first)
  await checkPayments(replay)
} finally {
  first.provider.destroy()
  replay.provider.destroy()
}
