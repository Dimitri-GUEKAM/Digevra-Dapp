import { afterEach, describe, expect, it, vi } from 'vitest';
import { MULTICHAIN_NETWORK_BY_ID } from '../config/networks';
import { isSolanaPublicKey, SolanaRpcAdapter } from './solana.adapter';

describe('SolanaRpcAdapter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('recognizes 32-byte mainnet public keys and rejects malformed addresses', () => {
    expect(isSolanaPublicKey('11111111111111111111111111111111')).toBe(true);
    expect(isSolanaPublicKey('not-a-solana-address')).toBe(false);
  });

  it('returns a verified zero balance from a successful JSON-RPC response', async () => {
    const request: typeof fetch = vi.fn(async () => new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { context: { slot: 1 }, value: 0 }
    }), { status: 200 }));
    const adapter = new SolanaRpcAdapter(request);

    await expect(adapter.getNativeBalance(
      MULTICHAIN_NETWORK_BY_ID['solana'],
      '11111111111111111111111111111111'
    )).resolves.toBe('0.0');
    expect(request).toHaveBeenCalledOnce();
  });

  it('preserves lamport precision for balances beyond JavaScript safe integers', async () => {
    const request: typeof fetch = vi.fn(async () => new Response(
      '{"jsonrpc":"2.0","id":1,"result":{"context":{"slot":1},"value":90071992547409930}}',
      { status: 200 }
    ));
    const adapter = new SolanaRpcAdapter(request);

    await expect(adapter.getNativeBalance(
      MULTICHAIN_NETWORK_BY_ID['solana'],
      '11111111111111111111111111111111'
    )).resolves.toBe('90071992.54740993');
  });

  it('binds browser fetch to globalThis when no request override is supplied', async () => {
    const request = vi.fn(function (this: unknown): Promise<Response> {
      expect(this).toBe(globalThis);
      return Promise.resolve(new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: { context: { slot: 1 }, value: 0 }
      }), { status: 200 }));
    });
    vi.stubGlobal('fetch', request);
    const adapter = new SolanaRpcAdapter();

    await expect(adapter.getNativeBalance(
      MULTICHAIN_NETWORK_BY_ID['solana'],
      '11111111111111111111111111111111'
    )).resolves.toBe('0.0');
    expect(request).toHaveBeenCalledOnce();
  });

  it('falls back to the next configured Mainnet RPC after a provider failure', async () => {
    const requestedUrls: string[] = [];
    const request: typeof fetch = async (input) => {
      requestedUrls.push(String(input));
      return requestedUrls.length <= 2
        ? new Response('forbidden', { status: 403 })
        : new Response(JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: { context: { slot: 1 }, value: 0 }
          }), { status: 200 });
    };
    const network = {
      ...MULTICHAIN_NETWORK_BY_ID['solana'],
      rpcUrl: 'https://primary.invalid',
      rpcFallbackUrls: ['https://fallback.invalid']
    };
    const adapter = new SolanaRpcAdapter(request);

    await expect(adapter.getNativeBalance(
      network,
      '11111111111111111111111111111111'
    )).resolves.toBe('0.0');
    expect(requestedUrls).toEqual([
      'https://primary.invalid',
      'https://primary.invalid',
      'https://fallback.invalid'
    ]);
  });

  it('retries one transient HTTP 403 before accepting the primary provider response', async () => {
    let attempts = 0;
    const request: typeof fetch = async () => {
      attempts += 1;
      return attempts === 1
        ? new Response('temporarily forbidden', { status: 403 })
        : new Response(JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: { context: { slot: 1 }, value: 0 }
          }), { status: 200 });
    };
    const adapter = new SolanaRpcAdapter(request);

    await expect(adapter.getNativeBalance(
      MULTICHAIN_NETWORK_BY_ID['solana'],
      '11111111111111111111111111111111'
    )).resolves.toBe('0.0');
    expect(attempts).toBe(2);
  });

  it('uses the verified SPL program when mint-index lookup is unsupported and sums matching accounts', async () => {
    const requestedUrls: string[] = [];
    const requestedMethods: string[] = [];
    const request: typeof fetch = async (input, init) => {
      requestedUrls.push(String(input));
      const requestBody = JSON.parse(String(init?.body)) as {
        method: string;
        params: unknown[];
      };
      requestedMethods.push(requestBody.method);
      if (requestBody.method === 'getAccountInfo') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { value: { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' } }
        }), { status: 200 });
      }
      if (requestBody.method === 'getTokenAccountsByOwner' &&
        typeof requestBody.params[1] === 'object' &&
        requestBody.params[1] !== null &&
        'mint' in requestBody.params[1]) {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          error: {
            code: -32010,
            message: 'Tokenkeg excluded from account secondary indexes'
          }
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              value: [{
                account: {
                  data: {
                    parsed: {
                      info: {
                        mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
                        tokenAmount: { amount: '1000000', decimals: 6 }
                      }
                    }
                  }
                }
              }, {
                account: {
                  data: {
                    parsed: {
                      info: {
                        mint: 'So11111111111111111111111111111111111111112',
                        tokenAmount: { amount: '9000000', decimals: 9 }
                      }
                    }
                  }
                }
              }]
            }
          }), { status: 200 });
    };
    const adapter = new SolanaRpcAdapter(request);

    await expect(adapter.getTokenBalance(
      MULTICHAIN_NETWORK_BY_ID['solana'],
      '11111111111111111111111111111111',
      {
        id: 'usdc-solana',
        name: 'USD Coin',
        symbol: 'USDC',
        address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        decimals: 6,
        standard: 'spl',
        logoText: 'USDC'
      }
    )).resolves.toBe('1.0');
    expect(requestedUrls).toEqual([
      MULTICHAIN_NETWORK_BY_ID['solana'].rpcUrl,
      MULTICHAIN_NETWORK_BY_ID['solana'].rpcUrl,
      MULTICHAIN_NETWORK_BY_ID['solana'].rpcFallbackUrls![0],
      MULTICHAIN_NETWORK_BY_ID['solana'].rpcFallbackUrls![0],
      MULTICHAIN_NETWORK_BY_ID['solana'].rpcUrl,
      MULTICHAIN_NETWORK_BY_ID['solana'].rpcUrl
    ]);
    expect(requestedMethods).toEqual([
      'getTokenAccountsByOwner',
      'getTokenAccountsByOwner',
      'getTokenAccountsByOwner',
      'getTokenAccountsByOwner',
      'getAccountInfo',
      'getTokenAccountsByOwner'
    ]);
  });

  it('limits concurrent Mainnet RPC requests to the configured provider-safe cap', async () => {
    let active = 0;
    let maximumActive = 0;
    const request: typeof fetch = async () => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: { context: { slot: 1 }, value: 0 }
      }), { status: 200 });
    };
    const adapter = new SolanaRpcAdapter(request);

    await Promise.all(Array.from({ length: 5 }, () =>
      adapter.getNativeBalance(
        MULTICHAIN_NETWORK_BY_ID['solana'],
        '11111111111111111111111111111111'
      )
    ));

    expect(maximumActive).toBeLessThanOrEqual(2);
  });

  it('sums SPL token account balances using the configured mint decimals', async () => {
    const request: typeof fetch = vi.fn(async () => new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        value: [{
          account: {
            data: {
              parsed: {
                info: {
                  mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
                  tokenAmount: { amount: '2500000', decimals: 6 }
                }
              }
            }
          }
        }]
      }
    }), { status: 200 }));
    const adapter = new SolanaRpcAdapter(request);

    await expect(adapter.getTokenBalance(
      MULTICHAIN_NETWORK_BY_ID['solana'],
      '11111111111111111111111111111111',
      {
        id: 'usdc-solana',
        name: 'USD Coin',
        symbol: 'USDC',
        address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        decimals: 6,
        standard: 'spl',
        logoText: 'USDC'
      }
    )).resolves.toBe('2.5');
  });

  it('reports RPC failure without converting it into a zero balance', async () => {
    const request: typeof fetch = vi.fn(async () => new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32005, message: 'rate limited' }
    }), { status: 200 }));
    const adapter = new SolanaRpcAdapter(request);

    await expect(adapter.getNativeBalance(
      MULTICHAIN_NETWORK_BY_ID['solana'],
      '11111111111111111111111111111111'
    )).rejects.toThrow('Erreur RPC Solana : rate limited');
  });
});
