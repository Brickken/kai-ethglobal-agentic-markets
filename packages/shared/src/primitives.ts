import { z } from 'zod';
import type { Address, Hex } from 'viem';

export const addressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'Expected a 20-byte hex address')
  .transform((value) => value as Address);

export const hexSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]*$/, 'Expected a hex string')
  .transform((value) => value as Hex);

export const txHashSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, 'Expected a 32-byte transaction hash')
  .transform((value) => value as Hex);
