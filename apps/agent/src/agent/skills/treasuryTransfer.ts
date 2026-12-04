import { isAddressEqual, type Address } from 'viem';
import { formatSkillInstructions } from './common.ts';

export interface TreasuryTransferConfig {
  token: Address;
  recipient: Address;
}

export function treasuryTransferInstructions({ token, recipient }: TreasuryTransferConfig): string {
  return formatSkillInstructions('Treasury Transfer', [
    `Token contract: ${token}`,
    `Treasury recipient: ${recipient}`,
    'Read the mandate and executor balance before planning a transfer. Use only the configured token and recipient.',
  ]);
}

export function checkTreasuryTransfer(config: TreasuryTransferConfig, token: Address, recipient?: Address): void {
  if (!isAddressEqual(token, config.token)) {
    throw new Error('Treasury Transfer only supports the configured demo token.');
  }
  if (recipient && !isAddressEqual(recipient, config.recipient)) {
    throw new Error('Treasury Transfer only supports the configured treasury recipient.');
  }
}
