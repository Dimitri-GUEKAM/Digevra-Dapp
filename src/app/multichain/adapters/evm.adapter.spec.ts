import { JsonRpcProvider, Network } from 'ethers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MULTICHAIN_NETWORK_BY_ID } from '../config/networks';
import { EvmChainAdapter } from './evm.adapter';

describe('EvmChainAdapter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('retries the primary RPC and uses its verified fallback after transient failures', async () => {
    const requestedUrls: string[] = [];
    const adapter = new EvmChainAdapter((url) => {
      requestedUrls.push(url);
      const provider = new JsonRpcProvider(url);
      vi.spyOn(provider, 'getNetwork').mockImplementation(async () => {
        if (url === 'https://primary.invalid') {
          throw new Error('RPC connection timed out');
        }
        return Network.from(42161);
      });
      vi.spyOn(provider, 'getBalance').mockResolvedValue(0n);
      return provider;
    });
    const network = {
      ...MULTICHAIN_NETWORK_BY_ID.arbitrum,
      rpcUrl: 'https://primary.invalid',
      rpcFallbackUrls: ['https://fallback.invalid']
    };

    await expect(adapter.getNativeBalance(
      network,
      '0x0000000000000000000000000000000000000000'
    )).resolves.toBe('0.0');
    expect(requestedUrls).toEqual([
      'https://primary.invalid',
      'https://primary.invalid',
      'https://fallback.invalid'
    ]);
  });

  it('does not convert a valid zero response into an RPC error', async () => {
    const adapter = new EvmChainAdapter((url) => {
      const provider = new JsonRpcProvider(url);
      vi.spyOn(provider, 'getNetwork').mockResolvedValue(Network.from(42161));
      vi.spyOn(provider, 'getBalance').mockResolvedValue(0n);
      return provider;
    });

    await expect(adapter.getNativeBalance(
      MULTICHAIN_NETWORK_BY_ID.arbitrum,
      '0x0000000000000000000000000000000000000000'
    )).resolves.toBe('0.0');
  });
});
