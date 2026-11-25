import registry from '../../registry.json' with { type: 'json' };
import * as kit from '@stapleport/collect-kit';

export const ABI = registry.contracts.Imputations.abi;

export const encodeImputationall = kit.encodeImputationallCalldata;

export const callView = (rpcUrl, to, functionName, args) =>
  kit.callView(rpcUrl, to, ABI, functionName, args);
