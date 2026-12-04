import { NO_MANDATE_EXPIRY } from '@kai/shared';

interface IMandateState {
  revoked: boolean;
  agentFrozen: boolean;
  principalFrozen: boolean;
  validFrom?: number;
  validUntil?: number;
}

export function mandateStatus(mandate: IMandateState, chainTimestamp: number | undefined) {
  if (mandate.revoked) return 'Revoked';
  if (mandate.agentFrozen || mandate.principalFrozen) return 'Frozen';
  const startsAfterChainTime =
    mandate.validFrom !== undefined && chainTimestamp !== undefined && chainTimestamp < mandate.validFrom;
  if (startsAfterChainTime) return 'Not yet valid';
  if (mandate.validUntil === undefined || mandate.validUntil === NO_MANDATE_EXPIRY) return 'Recorded';
  if (chainTimestamp === undefined) return 'Recorded (expiry unverified)';
  return chainTimestamp > mandate.validUntil ? 'Expired' : 'Recorded';
}
