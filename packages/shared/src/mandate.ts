import { maxUint256, pad, padHex, type Address, type Hex } from 'viem';

/**
 * ERC-8226 enums, in the order IAgentMandate declares them. On-chain they are uint8 indexes into these arrays.
 * Source: contracts/vendor/erc-8226/contracts/interfaces/IAgentMandate.sol
 */
export const mandateReasons = [
  'OK',
  'NONEXISTENT',
  'AGENT_FROZEN',
  'PRINCIPAL_FROZEN',
  'NOT_YET_VALID',
  'EXPIRED',
  'REVOKED',
  'ACTION_NOT_ENABLED',
  'CONSTRAINT_FAILED',
  'NO_LIMIT',
  'OVER_TX_CAP',
  'OVER_CUMULATIVE_CAP',
  'RATE_LIMITED',
  'OTHER',
] as const;

export type MandateReason = (typeof mandateReasons)[number];

export const mandateReasonDescriptions: Record<MandateReason, string> = {
  OK: 'Allowed by the mandate.',
  NONEXISTENT: 'No mandate exists for this agent, principal and target.',
  AGENT_FROZEN: 'The agent is frozen by an enforcer.',
  PRINCIPAL_FROZEN: 'The principal is frozen by an enforcer.',
  NOT_YET_VALID: 'The mandate is not valid yet.',
  EXPIRED: 'The mandate has expired.',
  REVOKED: 'The principal revoked the mandate.',
  ACTION_NOT_ENABLED: 'This action is not enabled on the mandate.',
  CONSTRAINT_FAILED: 'A parameter of the call breaks a mandate constraint (for example a recipient or token).',
  NO_LIMIT: 'The call moves an asset that has no limit on the mandate.',
  OVER_TX_CAP: 'The amount is above the per-transaction cap.',
  OVER_CUMULATIVE_CAP: 'The amount would exceed the cumulative cap of the mandate.',
  RATE_LIMITED: 'The rate limit of the mandate has no capacity left right now.',
  OTHER: 'Blocked by an implementation-specific check.',
};

export function mandateReasonFromIndex(index: number): MandateReason {
  return mandateReasons[index] ?? 'OTHER';
}

export const directions = ['OUTFLOW', 'INFLOW'] as const;
export type Direction = (typeof directions)[number];
export const Direction = { OUTFLOW: 0, INFLOW: 1 } as const;

export const checks = ['EQUALS', 'NOT_EQUALS', 'AT_MOST', 'AT_LEAST'] as const;
export type Check = (typeof checks)[number];
export const Check = { EQUALS: 0, NOT_EQUALS: 1, AT_MOST: 2, AT_LEAST: 3 } as const;

/** No rate limit: the reference registry skips the rate-limit check when capacity is type(uint256).max. */
export const UNLIMITED_CAPACITY = maxUint256;

/** The maximum uint48 timestamp represents a mandate without expiry in the UI. */
export const NO_MANDATE_EXPIRY = 2 ** 48 - 1;

/**
 * The action label the reference executor uses: the 4-byte selector left-aligned in a bytes32,
 * as Solidity's bytes32(bytes4(data[:4])).
 */
export function actionLabel(selector: Hex): Hex {
  return pad(selector, { dir: 'right', size: 32 });
}

/** The selector part of an action label. */
export function selectorOf(action: Hex): Hex {
  return action.slice(0, 10) as Hex;
}

/** A calldata word for an address, as a constraint value: bytes32(uint256(uint160(addr))). */
export function addressWord(address: Address): Hex {
  return padHex(address.toLowerCase() as Hex, { size: 32 });
}

/** A calldata word for an unsigned integer, as a constraint value. */
export function uintWord(value: bigint): Hex {
  return padHex(`0x${value.toString(16)}`, { size: 32 });
}

/** EIP-712 domain of the reference registry: EIP712("RAMS", "1"). */
export function ramsDomain(chainId: number, registry: Address) {
  return { name: 'RAMS', version: '1', chainId, verifyingContract: registry } as const;
}

/** EIP-712 types for grantMandate, from GRANT_MANDATE_TYPEHASH in the reference AgentMandate. */
export const grantMandateTypes = {
  GrantMandate: [
    { name: 'agent', type: 'address' },
    { name: 'validFrom', type: 'uint48' },
    { name: 'validUntil', type: 'uint48' },
    { name: 'principal', type: 'address' },
    { name: 'complianceProvider', type: 'address' },
    { name: 'identityRef', type: 'bytes32' },
    { name: 'target', type: 'address' },
    { name: 'actions', type: 'Action[]' },
    { name: 'limits', type: 'Limit[]' },
    { name: 'metadata', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  Action: [
    { name: 'action', type: 'bytes32' },
    { name: 'constraints', type: 'Constraint[]' },
  ],
  Constraint: [
    { name: 'index', type: 'uint8' },
    { name: 'check', type: 'uint8' },
    { name: 'value', type: 'bytes32' },
  ],
  Limit: [
    { name: 'asset', type: 'address' },
    { name: 'direction', type: 'uint8' },
    { name: 'refillPeriod', type: 'uint48' },
    { name: 'maxTransactionValue', type: 'uint256' },
    { name: 'capacity', type: 'uint256' },
    { name: 'refillAmount', type: 'uint256' },
    { name: 'available', type: 'uint256' },
    { name: 'maxCumulativeValue', type: 'uint256' },
    { name: 'cumulativeUsed', type: 'uint256' },
  ],
} as const;

/** EIP-712 types for revokeMandate, from REVOKE_MANDATE_TYPEHASH in the reference AgentMandate. */
export const revokeMandateTypes = {
  RevokeMandate: [
    { name: 'agent', type: 'address' },
    { name: 'principal', type: 'address' },
    { name: 'target', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;
