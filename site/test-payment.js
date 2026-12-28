import { decodeEventLog, isAddressEqual, parseAbi, toEventSelector } from 'viem'
import { testToken } from './networks.js'
import { quantity } from './chain-read.js'

const transfer = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 amount)'])

const transferTopic = toEventSelector(transfer[0])

export async function checkTestPayment(reader, snapshot, payment) {
  if (reader.network !== testToken || !payment || payment.asset !== testToken.asset ||
      payment.amount !== 1000 || payment.target !== snapshot.address || !/^0x[0-9a-f]{64}$/i.test(payment.hash)) return 'unknown'
  try {
    const { hash, target } = payment
    const receipt = await reader.rpc('eth_getTransactionReceipt', [hash])
    if (!receipt) return 'pending'
    const height = quantity(receipt.blockNumber)
    if (height > snapshot.blockNumber) return 'pending'
    if (receipt.transactionHash !== hash || receipt.status !== '0x1' ||
        (height === snapshot.blockNumber && receipt.blockHash !== snapshot.blockHash)) return 'unknown'
    await reader.verifyBlock({ blockNumber: height, blockHash: receipt.blockHash })
    let net = 0n
    for (const log of receipt.logs) {
      if (!isAddressEqual(log.address, testToken.token) || log.topics[0] !== transferTopic) continue
      if (log.removed || log.transactionHash !== hash || log.blockHash !== receipt.blockHash) return 'unknown'
      const { args } = decodeEventLog({ abi: transfer, topics: log.topics, data: log.data })
      if (isAddressEqual(args.to, target)) net += args.amount
      if (isAddressEqual(args.from, target)) net -= args.amount
    }
    return net === 1000n * 10n ** 18n ? 'confirmed' : 'unknown'
  } catch {
    return 'unknown'
  }
}
