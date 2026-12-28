import registry from '../../registry.json' with { type: 'json' };
import { compensationLimits, quoteCompensation as quote } from '../portable/collect-kit/merchant-compensation.js';

export { compensationLimits };
export const quoteCompensation = options => quote({ ...options, hubAbi: registry.contracts.Imputations.abi });
