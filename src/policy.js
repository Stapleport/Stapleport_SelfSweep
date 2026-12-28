export function sweepPolicy(env, chainId) {
  const value = (key, fallback) => String((chainId == null ? null : env[key + '_' + chainId]) ?? env[key] ?? fallback).trim()
  const mode = value('SWEEP_MODE', 'lean')
  const gasMode = value('GAS_MODE', 'manual')
  const cap = value('MAX_GAS_ADVANCE_WEI', '0')
  const share = value('MAX_ADVANCE_BPS', '100')
  const invalid = () => ({ ok: false, status: 'policy_invalid' })
  if (!['normal', 'lean'].includes(mode) || !['auto', 'manual'].includes(gasMode)) return invalid()
  if (gasMode === 'auto') {
    if (mode !== 'lean' || !/^[1-9][0-9]{0,30}$/.test(cap) ||
        !/^[1-9][0-9]{0,2}$/.test(share) || Number(share) > 150) return invalid()
    return { ok: true, mode, gasMode, maxAdvanceWei: BigInt(cap), maxShareBps: Number(share) }
  }
  return { ok: true, mode, gasMode, maxAdvanceWei: 0n, maxShareBps: 0 }
}
