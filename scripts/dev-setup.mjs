import { encodeFunctionData, getAddress, parseEther, toHex } from 'viem';
import { orderToPath } from '@stapleport/collect-kit';
import { rpc } from '../src/lib/rpc.js';
import { ABI } from '../src/lib/tx.js';

const url = 'http://127.0.0.1:8545';
const [imputations, treasury, amount = '0.5', order = 'demo-000001'] = process.argv.slice(2);
if (!imputations || !treasury) throw new Error('Usage: node scripts/dev-setup.mjs <local-hub> <treasury> [amount] [channel]');
const call = (method, params = []) => rpc(url, method, params);
if (BigInt(await call('eth_chainId')) !== 31337n || !/anvil|hardhat/i.test(await call('web3_clientVersion'))) {
  throw new Error('Use an isolated local Anvil or Hardhat chain 31337 only.');
}
const [from] = await call('eth_accounts');
if (!from) throw new Error('No local development account.');
const to = getAddress(imputations);
const data = encodeFunctionData({ abi: ABI, functionName: 'getwalletadd', args: [getAddress(treasury), orderToPath(order)] });
const result = await call('eth_call', [{ to, data }, 'latest']);
if (!/^0x0{24}[a-f0-9]{40}$/i.test(result) || BigInt(result) === 0n) throw new Error('Invalid channel address');
const address = getAddress('0x' + result.slice(-40));
const hash = await call('eth_sendTransaction', [{ from, to: address, value: toHex(parseEther(amount)) }]);
console.log({ order, address, hash });
