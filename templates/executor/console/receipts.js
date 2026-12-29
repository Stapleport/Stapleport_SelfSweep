import { arrivalKey, readReceipts } from '../src/portable/collect-kit/receipts.js';
import { getAddress, isAddress } from 'viem';

export function receiptKey(fields) {
  try {
    return arrivalKey(fields);
  } catch {
    return null;
  }
}

export function receiptGroups(groups, raw) {
  return readReceipts(groups, raw, { isAddress });
}

export function channelReceipt({ token, path, account }, raw) {
  const group = { token, paths: [path] };
  if (account != null) group.accounts = [account];
  const [result] = receiptGroups([group], raw);
  const row = result.rows[0];
  return { ...row, account: getAddress(row.account) };
}

export function channelRead(token, path, addressRead, balances) {
  const error = addressRead.error || balances.error;
  const pending = addressRead.isPending || balances.isPending;
  const query = {
    isFetching: addressRead.isFetching || balances.isFetching,
    refetch: () => Promise.all([addressRead.refetch(), balances.refetch()]),
  };
  if (error || pending) return { ...query, error, isPending: !error && pending };
  try {
    if (!addressRead.data) throw Error('missing account');
    const data = channelReceipt({ token, path, account: addressRead.data }, balances.data);
    return { ...query, data, isSuccess: true, isPending: false };
  } catch {
    return { ...query, error: 'invalid-balances', isPending: false };
  }
}
