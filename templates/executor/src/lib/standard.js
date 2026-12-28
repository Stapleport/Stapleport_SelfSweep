import {
  decodeFunctionResult, encodeEventTopics, encodeFunctionData, erc20Abi, getAddress, isAddress, maxUint256, toHex, zeroAddress,
} from 'viem';
import { isHash, logAbi, protocolFee, quantity } from '../../site/chain-read.js';
import { rpc } from './rpc.js';
import { ABI, encodeImputationall } from './tx.js';

class StandardError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function requireCheck(ok, code, message) {
  if (!ok) throw new StandardError(code, message);
}

function target({ rpcUrl, hub, chainId, treasury, token, paths, account, total }) {
  requireCheck(typeof rpcUrl === 'string' && rpcUrl.trim() && /^[1-9]\d*$/.test(String(chainId))
    && [hub, treasury, account].every(a => isAddress(a) && a !== zeroAddress) && isAddress(token)
    && typeof total === 'bigint' && total > 0n && total <= maxUint256
    && Array.isArray(paths) && paths.length && [...paths].every(isHash),
    'invalid_group', '普通归集参数无效');
  const unique = new Set(paths.map(p => p.toLowerCase()));
  requireCheck(unique.size === paths.length, 'invalid_group', '普通归集通道重复');
  const tasks = [{ token: getAddress(token), paths: [...unique] }];
  return {
    rpcUrl, chainId: BigInt(chainId), hub: getAddress(hub), treasury: getAddress(treasury),
    account: getAddress(account), ...tasks[0], total, data: encodeImputationall(treasury, tasks),
  };
}

async function view(group, tag, functionName, args = [], to = group.hub, abi = ABI) {
  const data = encodeFunctionData({ abi, functionName, args });
  const raw = await rpc(group.rpcUrl, 'eth_call', [{ to, data }, tag]);
  return decodeFunctionResult({ abi, functionName, data: raw });
}

async function blockAt({ rpcUrl, chainId }, tag, full = false) {
  const [id, block] = await Promise.all([
    rpc(rpcUrl, 'eth_chainId'),
    rpc(rpcUrl, 'eth_getBlockByNumber', [tag, full]),
  ]);
  requireCheck(quantity(id) === chainId, 'chain_mismatch', 'RPC 链号与归集链不符');
  requireCheck(isHash(block?.hash) && (tag === 'latest' || quantity(block.number) === quantity(tag)),
    'rpc_failed', '无法读取归集区块');
  return block;
}

async function checkBlock(group, block) {
  const current = await blockAt(group, toHex(quantity(block.number)));
  requireCheck(current.hash === block.hash, 'rpc_failed', '归集区块已变化');
}

async function checkLogic(group, tag) {
  const logic = await view(group, tag, 'logicOf', [group.data.slice(0, 10)]).catch(() => null);
  requireCheck(logic && logic !== zeroAddress, 'implementation_unverified', '未注册 imputationall 实现');
  const code = await rpc(group.rpcUrl, 'eth_getCode', [logic, tag]).catch(() => null);
  requireCheck(typeof code === 'string' && /^0x(?:[0-9a-f]{2})+$/i.test(code) && !/^0x0+$/i.test(code),
    'implementation_unverified', '无法核验该 Hub 的 imputationall 实现');
  return logic;
}

async function readLedger(group, tag) {
  const logAddress = await view(group, tag, 'long_system_log').catch(() => null);
  requireCheck(logAddress && logAddress !== zeroAddress, 'log_unavailable', '未找到国库流水合约');
  const page = await view(group, tag, 'getUserLogs', [group.hub, group.treasury, 0n, 1n], logAddress, logAbi)
    .catch(() => null);
  requireCheck(page && page.logs.length === (page.totalCount ? 1 : 0) && page.hasMore === (page.totalCount > 1n)
    && (!page.totalCount || page.logs[0].user === group.treasury), 'log_unavailable', '无法读取普通归集的国库流水');
  return { logAddress, totalCount: page.totalCount, latest: page.logs[0] };
}

async function channelsAt(group, tag) {
  const { treasury, token, paths } = group;
  const result = await view(group, tag, 'gettokensreceiveds', [treasury, [{ token, paths }]]);
  const rows = result[0]?.accountinfos;
  requireCheck(result.length === 1 && rows?.length === paths.length
    && rows.every((row, i) => row.path === paths[i] && row.token === token && row.account !== zeroAddress
      && row.received === row.balance + row.paid_total)
    && new Set(rows.map(row => row.account)).size === rows.length
    && rows.reduce((sum, row) => sum + row.received, 0n) === result[0].total_received,
    'balance_changed', '通道、币种或累计收款数据不一致');
  return rows;
}

async function readPlan(group, tag) {
  const { treasury, account, total } = group;
  const [settings, rates, rows] = await Promise.all([
    view(group, tag, 'treasuryView', [treasury]), view(group, tag, 'systeminfo'), channelsAt(group, tag),
  ]);
  requireCheck(settings[6] === zeroAddress || settings[6] === account || account === treasury,
    'auth_denied', '执行地址未获该国库归集授权');
  requireCheck(settings[3] === false, 'event_mode', '国库开启了仅事件模式，普通归集需要写入合约流水');
  requireCheck(rows.every(row => row.balance > 0n) && rows.reduce((sum, row) => sum + row.balance, 0n) === total,
    'balance_changed', '待归集的通道余额已变化');
  const fee = protocolFee(total, rates, settings[7]);
  return { rows, fee, net: total - fee };
}

export async function quoteStandard(input) {
  try {
    const group = target(input);
    const { gasPrice } = input;
    const { rpcUrl, hub, account, data } = group;
    requireCheck(typeof gasPrice === 'bigint' && gasPrice > 0n && gasPrice <= maxUint256, 'invalid_gas', 'Gas 单价无效');
    const block = await blockAt(group, 'latest');
    const tag = toHex(quantity(block.number));
    const [logic, { fee, net }, funds] = await Promise.all([
      checkLogic(group, tag), readPlan(group, tag), rpc(rpcUrl, 'eth_getBalance', [account, 'pending']).then(quantity),
    ]);
    const { logAddress } = await readLedger(group, tag);
    const tx = { from: account, to: hub, data, value: '0x0', gasPrice: toHex(gasPrice) };
    const estimate = await rpc(rpcUrl, 'eth_estimateGas', [tx]).catch(() => null);
    requireCheck(estimate != null, 'simulate_revert', '普通归集 Gas 估算失败');
    const estimatedGas = quantity(estimate);
    const gas = (estimatedGas * 12n + 9n) / 10n;
    requireCheck(estimatedGas >= 21000n && gas <= 6000000n, 'invalid_gas', 'Gas 估算无效或超过 6000000 上限');
    requireCheck(funds >= gas * gasPrice, 'gas_reserve', '执行地址的原生币不足以支付 Gas');
    const result = await rpc(rpcUrl, 'eth_call', [{ ...tx, gas: toHex(gas) }, 'latest']).catch(() => null);
    requireCheck(result === '0x', 'simulate_revert', '普通归集模拟失败或返回异常');
    await checkBlock(group, block);
    return { data, gas, estimatedGas, fee, net, logAddress, logic };
  } catch (error) {
    if (error instanceof StandardError) throw error;
    if (error?.code === 'invalid-fee') throw new StandardError('invalid_fee', '普通归集扣费后没有可入账金额');
    throw new StandardError('rpc_failed', '无法读取普通归集的链上数据');
  }
}

function matchesRecord(group, row, timestamp, channels) {
  if (row?.kind !== 'Collect_token' || row.timestamp !== timestamp || row.user !== group.treasury
    || row.addresses.length !== 1 || row.addresses[0].name !== 'token' || row.addresses[0].target !== group.token
    || row.datas.length) return false;
  const fields = [['amount', group.total]];
  function pack(name, width, values) {
    const count = 256 / width;
    for (let i = 0; i < values.length; i += count) {
      const word = values.slice(i, i + count).reduce((value, item, j) =>
        value | (item << BigInt(256 - width * (j + 1))), 0n);
      fields.push([name, word]);
    }
  }
  const fingerprints = group.paths.map(path => BigInt.asUintN(32, BigInt(path)));
  pack('paths8', 32, fingerprints);
  if (channels.length > 1) {
    pack('paid2', 128, channels.map((channel, i) => (fingerprints[i] << 96n) | BigInt.asUintN(96, channel.balance)));
  }
  return row.uints.length === fields.length && fields.every(([name, amount], i) =>
    row.uints[i].name === name && row.uints[i].amount === amount);
}

async function treasuryBalance(group, tag) {
  if (group.token === zeroAddress) return quantity(await rpc(group.rpcUrl, 'eth_getBalance', [group.treasury, tag]));
  return view(group, tag, 'balanceOf', [group.treasury], group.token, erc20Abi);
}

function payoutMatches(group, receipt, paidOut, delta) {
  if (group.token === zeroAddress) {
    const cost = group.account === group.treasury
      ? quantity(receipt.gasUsed) * quantity(receipt.effectiveGasPrice) + quantity(receipt.l1Fee ?? '0x0') : 0n;
    return delta + cost === paidOut;
  }
  const topics = encodeEventTopics({
    abi: erc20Abi, eventName: 'Transfer', args: { from: group.hub, to: group.treasury },
  });
  const transfers = receipt.logs.filter(log => getAddress(log.address) === group.token
    && log.topics.length === topics.length && topics.every((topic, i) => log.topics[i].toLowerCase() === topic));
  return delta === paidOut && transfers.length === 1 && transfers[0].data.toLowerCase() === toHex(paidOut, { size: 32 })
    && transfers[0].transactionHash === receipt.transactionHash && transfers[0].blockHash === receipt.blockHash;
}

export async function verifyStandard(input) {
  const review = { review: true };
  try {
    const group = target(input);
    const { tx, receipt, data } = input;
    const { account, hub, chainId, total } = group;
    if (data !== group.data || !isHash(tx) || receipt.transactionHash !== tx || receipt.status !== '0x1'
      || getAddress(receipt.from) !== account || getAddress(receipt.to) !== hub || !Array.isArray(receipt.logs)
      || receipt.logs.some(log => log.removed || getAddress(log.address) === hub)) return review;
    const index = quantity(receipt.transactionIndex);
    if (group.token === zeroAddress && index !== 0n) return review;
    const height = quantity(receipt.blockNumber);
    if (!height) return review;
    const tag = toHex(height);
    const previous = toHex(height - 1n);
    const block = await blockAt(group, tag, true);
    const mined = block.transactions[index];
    if (block.hash !== receipt.blockHash || mined?.hash !== tx || mined.blockHash !== block.hash
      || quantity(mined.transactionIndex) !== index || quantity(mined.blockNumber) !== height
      || getAddress(mined.from) !== account || getAddress(mined.to) !== hub
      || quantity(mined.chainId) !== chainId || quantity(mined.value) !== 0n || mined.input !== data) return review;
    const [before, after, past, current, start, end] = await Promise.all([
      readPlan(group, previous), channelsAt(group, tag), readLedger(group, previous), readLedger(group, tag),
      treasuryBalance(group, previous), treasuryBalance(group, tag),
    ]);
    if (past.logAddress !== current.logAddress || current.totalCount !== past.totalCount + 1n
      || (past.latest && current.latest.id <= past.latest.id)
      || !matchesRecord(group, current.latest, quantity(block.timestamp), before.rows)
      || before.rows.some((row, i) => after[i].account !== row.account || after[i].paid_total - row.paid_total !== row.balance)
      || !payoutMatches(group, receipt, before.net, end - start)) return review;
    await checkBlock(group, block);
    return { swept: total, paidOut: before.net, logId: current.latest.id };
  } catch {
    return review;
  }
}
