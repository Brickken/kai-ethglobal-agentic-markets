import { afterEach, describe, expect, it, vi } from 'vitest';
import { readMandateReceipt } from '@/mandates/mandateWallet';

const chainId = 31337;
const hash = `0x${'1'.repeat(64)}` as const;

afterEach(() => vi.unstubAllGlobals());

describe('mandate confirmation recovery', () => {
  it('reads the original hash again when a pending receipt becomes available', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce('0x7a69')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('0x7a69')
      .mockResolvedValueOnce({ status: '0x1', transactionHash: hash });
    vi.stubGlobal('window', { ethereum: { request } });

    await expect(readMandateReceipt(chainId, hash)).resolves.toBeUndefined();
    await expect(readMandateReceipt(chainId, hash)).resolves.toMatchObject({
      status: 'success',
      transactionHash: hash,
    });
    expect(request.mock.calls.map(([rpc]) => rpc.method)).toEqual([
      'eth_chainId',
      'eth_getTransactionReceipt',
      'eth_chainId',
      'eth_getTransactionReceipt',
    ]);
    expect(request.mock.lastCall?.[0]).toEqual({ method: 'eth_getTransactionReceipt', params: [hash] });
  });

  it('asks the operator to restore the original chain before reading a receipt', async () => {
    const request = vi.fn().mockResolvedValue('0x1');
    vi.stubGlobal('window', { ethereum: { request } });

    await expect(readMandateReceipt(chainId, hash)).rejects.toThrow('Switch the wallet to chain 31337.');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
