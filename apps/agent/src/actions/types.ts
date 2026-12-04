import type { Address, Hex } from 'viem';
import type { Flow } from '../chain/mandate.ts';

/** Optional transfer details preserved on events and audit records for dashboard display and judge verification. */
export interface TransferCallMetadata {
  token: Address;
  recipient: Address;
  amount: bigint;
}

/** A call the agent wants the principal's account to make, with the balance changes it expects. */
export interface PreparedCall {
  target: Address;
  data: Hex;
  /** Expected flows, used for the canExecute preflight. The executor measures the real ones on-chain. */
  flows: Flow[];
  /** Static address words that the mandate must explicitly allow with EQUALS. */
  requiredAddresses?: ReadonlyArray<{ index: number; address: Address }>;
  /** Populated for ERC-20/HTS transfers so events record requested amount, cap and post-tx treasury balance. */
  transfer?: TransferCallMetadata;
  description: string;
}
