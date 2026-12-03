import type { Address, Hex } from 'viem';
import type { Flow } from '../chain/mandate.ts';

/** A call the agent wants the principal's account to make, with the balance changes it expects. */
export interface PreparedCall {
  target: Address;
  data: Hex;
  /** Optional native value forwarded through KaiVault.executePayable for fee-charging targets (e.g. SaucerSwap LP). */
  value?: bigint | undefined;
  /** Expected flows, used for the canExecute preflight. The executor measures the real ones on-chain. */
  flows: Flow[];
  description: string;
}
