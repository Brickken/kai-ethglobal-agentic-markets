import { describe, expect, it, vi } from 'vitest';
import { getAddress, type Hex } from 'viem';
import { evmAddressToHederaId, HederaMirrorClient } from '../src/chain/hederaMirror.ts';

const HTS_TOKEN = getAddress('0x000000000000000000000000000000000006f89a'); // 456858
const REGULAR_ADDR = getAddress('0x1111111111111111111111111111111111111111');
const TX_HASH: Hex = `0x${'aa'.repeat(32)}`;

describe('HederaMirrorClient', () => {
  it('converts long-zero EVM addresses to Hedera entity IDs and ignores regular EVM addresses', () => {
    expect(evmAddressToHederaId(HTS_TOKEN)).toBe('0.0.456858');
    expect(evmAddressToHederaId(REGULAR_ADDR)).toBeUndefined();
  });

  it('retries 404 mirror lag and extracts original hex revert data from error_message or call_result', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: 'CONTRACT_REVERT_EXECUTED',
            error_message: '0xdeadbeef00000000',
            transaction_id: '0.0.1000-1700000000-000000000',
          }),
          { status: 200 },
        ),
      );
    const client = new HederaMirrorClient('https://testnet.mirrornode.hedera.com/', fetchMock);
    const result = await client.getContractRevertData(TX_HASH, { retries: 1, retryDelayMs: 0 });
    expect(result).toEqual({
      rawRevertData: '0xdeadbeef00000000',
      result: 'CONTRACT_REVERT_EXECUTED',
      hederaTransactionId: '0.0.1000-1700000000-000000000',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('inspects account HTS token relationships via Mirror Node', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ account: '0.0.5002' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            tokens: [
              {
                token_id: '0.0.456858',
                balance: 10000000000,
                decimals: 8,
                freeze_status: 'UNFROZEN',
                kyc_status: 'NOT_APPLICABLE',
              },
            ],
          }),
          { status: 200 },
        ),
      );
    const client = new HederaMirrorClient('https://testnet.mirrornode.hedera.com', fetchMock);
    const rel = await client.getAccountTokenRelationship(REGULAR_ADDR, HTS_TOKEN);
    expect(rel).toEqual({
      accountId: '0.0.5002',
      tokenId: '0.0.456858',
      accountExists: true,
      associated: true,
      balance: '10000000000',
      decimals: 8,
      freezeStatus: 'UNFROZEN',
      kycStatus: 'NOT_APPLICABLE',
    });
  });
});
