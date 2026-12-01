import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarketService } from './market.service';

describe('MarketService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('maps verified CoinGecko snapshots without converting unavailable data to zero', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      bitcoin: { usd: 60179, usd_24h_change: -1.787 }
    }), { status: 200 })));
    const service = new MarketService();
    await expect(service.getSnapshots(['bitcoin'])).resolves.toEqual({
      bitcoin: { usd: 60179, change24h: -1.787 }
    });
  });

  it('returns unavailable snapshots for missing market fields instead of fabricating values', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ bitcoin: {} }), { status: 200 })));
    const service = new MarketService();
    await expect(service.getSnapshots(['bitcoin'])).resolves.toEqual({
      bitcoin: { usd: null, change24h: null }
    });
  });

  it('throws on HTTP failure instead of presenting stale or zero market data', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 503 })));
    const service = new MarketService();
    await expect(service.getSnapshots(['bitcoin'])).rejects.toThrow('Service de marché indisponible');
  });

  it('reuses a batched market result for later single-asset requests', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      bitcoin: { usd: 60_000, usd_24h_change: 2 },
      ethereum: { usd: 3_000, usd_24h_change: -1 }
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const service = new MarketService();

    await service.getSnapshots(['bitcoin', 'ethereum']);
    await expect(service.getSnapshots(['ethereum'])).resolves.toEqual({
      ethereum: { usd: 3_000, change24h: -1 }
    });

    expect(fetch).toHaveBeenCalledOnce();
  });

  it('retries one temporary HTTP failure and then caches the verified result', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        bitcoin: { usd: 60_000, usd_24h_change: 0 }
      }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const service = new MarketService();

    await expect(service.getSnapshots(['bitcoin'])).resolves.toEqual({
      bitcoin: { usd: 60_000, change24h: 0 }
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
