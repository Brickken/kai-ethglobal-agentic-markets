import { addressSchema } from '@kai/shared';
import { z } from 'zod';

const treasuryContextSchema = z.object({
  token: addressSchema,
  recipient: addressSchema,
  decimals: z.number().int().min(0).max(255),
});

export type TreasuryContext = z.infer<typeof treasuryContextSchema>;

export function treasuryTransferContext(
  configuredSkill: string | null | undefined,
  configuration: { token: string; recipient: string } | undefined,
  mandate: { exists: boolean; target: string; treasury?: string; token?: { decimals: number } } | undefined,
) {
  if (
    configuredSkill !== 'treasury-transfer' ||
    !configuration ||
    !mandate?.exists ||
    configuration.token.toLowerCase() !== mandate.target.toLowerCase() ||
    configuration.recipient.toLowerCase() !== mandate.treasury?.toLowerCase()
  )
    return undefined;

  const context = treasuryContextSchema.safeParse({ ...configuration, decimals: mandate.token?.decimals });
  return context.success ? context.data : undefined;
}

export function treasuryTransferGoal(amount: string, context: TreasuryContext) {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(amount.trim());
  if (!match || match[0].length > 78 || !/[1-9]/.test(match[0]) || (match[2]?.length ?? 0) > context.decimals) {
    return undefined;
  }
  return `Transfer ${match[0]} tokens of contract ${context.token} to the configured treasury ${context.recipient} through the RAMS executor.`;
}
