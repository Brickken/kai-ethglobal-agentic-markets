import type { Address, Hex } from 'viem';

export interface HederaContractRevertInfo {
  rawRevertData?: Hex | undefined;
  result?: string | undefined;
  hederaTransactionId?: string | undefined;
}

export interface HederaTokenRelationship {
  accountId?: string | undefined;
  tokenId: string;
  accountExists: boolean;
  associated: boolean;
  balance?: string | undefined;
  decimals?: number | undefined;
  freezeStatus?: string | undefined;
  kycStatus?: string | undefined;
}

const HEX_REVERT_PATTERN = /^0x[0-9a-fA-F]{8,}$/;

/**
 * Converts a Hedera long-zero EVM address (0x000000000000000000000000<8-byte-num>) to a `0.0.<num>` entity ID.
 * Returns undefined for regular ECDSA/CREATE2 addresses.
 */
export function evmAddressToHederaId(address: Address): string | undefined {
  const lower = address.toLowerCase();
  if (!lower.startsWith('0x000000000000000000000000')) {
    return undefined;
  }
  const entityNum = BigInt(`0x${lower.slice(26)}`);
  return entityNum > 0n ? `0.0.${entityNum.toString()}` : undefined;
}

function asRevertHex(value: unknown): Hex | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return HEX_REVERT_PATTERN.test(trimmed) ? (trimmed as Hex) : undefined;
}

/**
 * Read-only client for the Hedera Mirror Node REST API.
 * Used to capture original contract revert data on Hedera Testnet and verify HTS token associations.
 */
export class HederaMirrorClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, fetchImpl: typeof fetch = fetch) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
  }

  async getContractRevertData(
    txHash: Hex,
    options?: { retries?: number; retryDelayMs?: number },
  ): Promise<HederaContractRevertInfo | undefined> {
    const retries = options?.retries ?? 3;
    const retryDelayMs = options?.retryDelayMs ?? 1000;
    const url = `${this.baseUrl}/api/v1/contracts/results/${txHash}`;

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const response = await this.fetchImpl(url, { headers: { accept: 'application/json' } });
        if (response.ok) {
          const body = (await response.json()) as {
            error_message?: unknown;
            call_result?: unknown;
            result?: unknown;
            transaction_id?: unknown;
          };
          const rawRevertData = asRevertHex(body.error_message) ?? asRevertHex(body.call_result);
          const result = typeof body.result === 'string' ? body.result : undefined;
          const hederaTransactionId = typeof body.transaction_id === 'string' ? body.transaction_id : undefined;
          return { rawRevertData, result, hederaTransactionId };
        }
        if (response.status !== 404 && response.status < 500) {
          return undefined;
        }
      } catch {
        // Retry transient mirror errors; caller falls back to parent-block replay if unavailable.
      }
      if (attempt < retries && retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
    return undefined;
  }

  async getAccountTokenRelationship(
    accountAddress: Address,
    tokenAddress: Address,
  ): Promise<HederaTokenRelationship | undefined> {
    const tokenId = evmAddressToHederaId(tokenAddress);
    if (!tokenId) {
      return undefined;
    }

    try {
      const accountResponse = await this.fetchImpl(`${this.baseUrl}/api/v1/accounts/${accountAddress.toLowerCase()}`, {
        headers: { accept: 'application/json' },
      });
      if (accountResponse.status === 404) {
        return { tokenId, accountExists: false, associated: false };
      }
      if (!accountResponse.ok) {
        return undefined;
      }
      const accountBody = (await accountResponse.json()) as { account?: unknown };
      const accountId = typeof accountBody.account === 'string' ? accountBody.account : undefined;
      if (!accountId) {
        return undefined;
      }

      const relResponse = await this.fetchImpl(
        `${this.baseUrl}/api/v1/accounts/${accountId}/tokens?token.id=${encodeURIComponent(tokenId)}`,
        { headers: { accept: 'application/json' } },
      );
      if (!relResponse.ok) {
        return undefined;
      }
      const relBody = (await relResponse.json()) as {
        tokens?: Array<{
          token_id?: unknown;
          balance?: unknown;
          decimals?: unknown;
          freeze_status?: unknown;
          kyc_status?: unknown;
        }>;
      };
      const match = relBody.tokens?.find((entry) => entry.token_id === tokenId);
      if (!match) {
        return { accountId, tokenId, accountExists: true, associated: false };
      }
      return {
        accountId,
        tokenId,
        accountExists: true,
        associated: true,
        balance: match.balance !== undefined && match.balance !== null ? String(match.balance) : undefined,
        decimals: typeof match.decimals === 'number' ? match.decimals : undefined,
        freezeStatus: typeof match.freeze_status === 'string' ? match.freeze_status : undefined,
        kycStatus: typeof match.kyc_status === 'string' ? match.kyc_status : undefined,
      };
    } catch {
      return undefined;
    }
  }
}
