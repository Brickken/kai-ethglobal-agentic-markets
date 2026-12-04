import { erc20Abi, formatUnits, getAddress, isAddress, parseUnits, type Address } from 'viem';
import type { KaiPublicClient } from './clients.ts';

export interface TokenInfo {
  address: Address;
  symbol: string;
  decimals: number;
}

/** Token metadata (cached) and balances, plus symbol-or-address resolution against the deployment's tokens. */
export class TokenService {
  private readonly cache = new Map<Address, TokenInfo>();

  constructor(
    private readonly publicClient: KaiPublicClient,
    /** Known tokens by symbol, from the deployment file. */
    readonly known: Record<string, Address>,
  ) {}

  /** Accepts a known symbol or an address, in any letter case. */
  resolve(symbolOrAddress: string): Address {
    if (isAddress(symbolOrAddress, { strict: false })) {
      return getAddress(symbolOrAddress.toLowerCase());
    }
    const match = Object.entries(this.known).find(([symbol]) => symbol.toLowerCase() === symbolOrAddress.toLowerCase());
    if (!match) {
      throw new Error(`Unknown token "${symbolOrAddress}". Known: ${Object.keys(this.known).join(', ') || 'none'}`);
    }
    return match[1];
  }

  async info(token: Address): Promise<TokenInfo> {
    const cached = this.cache.get(token);
    if (cached) {
      return cached;
    }
    const base = { address: token, abi: erc20Abi } as const;
    const [symbol, decimals] = await Promise.all([
      this.publicClient.readContract({ ...base, functionName: 'symbol' }),
      this.publicClient.readContract({ ...base, functionName: 'decimals' }),
    ]);
    const info = { address: token, symbol, decimals };
    this.cache.set(token, info);
    return info;
  }

  async balanceOf(token: Address, owner: Address): Promise<bigint> {
    return this.publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [owner] });
  }

  async toBaseUnits(token: Address, amount: string): Promise<bigint> {
    const { decimals } = await this.info(token);
    return parseUnits(amount, decimals);
  }

  async format(token: Address, amount: bigint): Promise<string> {
    const { decimals, symbol } = await this.info(token);
    return `${formatUnits(amount, decimals)} ${symbol}`;
  }
}
