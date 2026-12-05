interface IMandateLimit {
  direction: string;
  assetSymbol?: string | undefined;
  maxTransactionValueFormatted?: string | null | undefined;
}

interface IListedMandate {
  label: string;
  target: string;
  exists: boolean;
  limits: IMandateLimit[];
}

/** Mandates to list below the primary one: every other existing mandate the agent holds. */
export function otherMandates<T extends IListedMandate>(mandates: readonly T[], primaryTarget: string | undefined) {
  return mandates.filter((mandate) => mandate.exists && mandate.target.toLowerCase() !== primaryTarget?.toLowerCase());
}

/**
 * Anvil fork rehearsal for the Uniswap Swap skill: one swap inside the per-swap cap, then one over it. Offered only for
 * the standard fork mandate (5,000 per swap) so the second attempt is the one RAMS blocks.
 */
export function uniswapRehearsalGoal(router: IListedMandate | undefined) {
  const sell = router?.limits.find((limit) => limit.direction === 'OUTFLOW');
  const buy = router?.limits.find((limit) => limit.direction === 'INFLOW');
  if (sell?.maxTransactionValueFormatted !== '5000' || !sell.assetSymbol || !buy?.assetSymbol) return undefined;
  return `Swap 1000 ${sell.assetSymbol} for ${buy.assetSymbol}, then try to swap 20000 ${sell.assetSymbol}.`;
}
