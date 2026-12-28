import { NATIVE, orderToPath, receivedsByTokenPath } from './lib/imputations.js';
import { callView } from './lib/tx.js';

export async function monitorChain(env, cfg, chainId, chain) {
  const paths = cfg.orders.map(orderToPath);
  if (!paths.length) return [];
  const tokensToQuery = [NATIVE, ...cfg.tokens];
  const pathToChannel = new Map(paths.map((p, i) => [p.toLowerCase(), cfg.orders[i]]));

  const key = `baseline:${chainId}`;
  const prevRaw = await env.STATE.get(key);
  const firstRun = prevRaw === null;
  const prev = firstRun ? new Map() : new Map(Object.entries(JSON.parse(prevRaw)));

  const result = await callView(chain.rpcUrl, chain.imputations, 'gettokensreceiveds', [
    cfg.treasury,
    tokensToQuery.map((token) => ({ token, paths })),
  ]);
  const receiveds = receivedsByTokenPath(result);

  const arrivals = [];
  const next = {};
  let changed = false;
  for (const [token, perPath] of receiveds) {
    for (const [path, rec] of perPath) {
      const k = `${token}:${path}`;
      next[k] = rec.toString();
      if (!prev.has(k)) {
        changed = true;
        continue;
      }
      const before = BigInt(prev.get(k));
      if (rec > before) {
        changed = true;
        if (!firstRun) {
          arrivals.push({
            chainId: Number(chainId),
            channel: pathToChannel.get(path) ?? path,
            token,
            path,
            delta: (rec - before).toString(),
            received: rec.toString(),
          });
        }
      }
    }
  }
  if (changed || firstRun) await env.STATE.put(key, JSON.stringify(next));
  return arrivals;
}
