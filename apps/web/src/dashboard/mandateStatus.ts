import { NO_MANDATE_EXPIRY } from '@kai/shared';

interface IMandateState {
  revoked: boolean;
  agentFrozen: boolean;
  principalFrozen: boolean;
  validUntil?: number;
}

export function mandateStatus(mandate: IMandateState, chainTimestamp: number | undefined) {
  if (mandate.revoked) return 'Revoked';
  if (mandate.agentFrozen || mandate.principalFrozen) return 'Frozen';
  if (mandate.validUntil === undefined || mandate.validUntil === NO_MANDATE_EXPIRY) return 'Recorded';
  if (chainTimestamp === undefined) return 'Recorded (expiry unverified)';
  return chainTimestamp > mandate.validUntil ? 'Expired' : 'Recorded';
}
