import { Injectable, isDevMode } from '@angular/core';
import type { MarketSnapshot } from '../models/asset';

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 2;

@Injectable({ providedIn: 'root' })
export class MarketService {
  private readonly baseUrl = isDevMode()
    ? '/coingecko/api/v3'
    : 'https://api.coingecko.com/api/v3';
  private readonly snapshotCache = new Map<string, {
    expiresAt: number;
    value: MarketSnapshot;
  }>();
  private readonly snapshotRequests = new Map<
    string,
    Promise<MarketSnapshot>
  >();
  private readonly cacheMs = 60_000;
  private readonly staleCacheMs = 15 * 60_000;

  async getSnapshots(ids: readonly string[]): Promise<Record<string, MarketSnapshot>> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return {};

    const newIds = unique.filter((id) =>
      !this.getCachedSnapshot(id) && !this.snapshotRequests.has(id)
    );
    if (newIds.length) this.startSnapshotRequest(newIds);

    const entries = await Promise.all(unique.map(async (id) => {
      const cached = this.getCachedSnapshot(id);
      if (cached) return [id, cached] as const;
      const pending = this.snapshotRequests.get(id);
      if (!pending) throw new Error(`Cours de marché indisponible pour ${id}.`);
      return [id, await pending] as const;
    }));
    return Object.fromEntries(entries);
  }

  private startSnapshotRequest(ids: readonly string[]): void {
    const request = this.fetchSnapshots(ids);
    for (const id of ids) {
      const pending = request.then((result) => {
        const value = result[id];
        this.snapshotCache.set(id, {
          expiresAt: Date.now() + this.cacheMs,
          value
        });
        return value;
      });
      this.snapshotRequests.set(id, pending);
      void pending.then(
        () => this.snapshotRequests.delete(id),
        () => this.snapshotRequests.delete(id)
      );
    }
  }

  private async fetchSnapshots(
    ids: readonly string[]
  ): Promise<Record<string, MarketSnapshot>> {
    const query = `ids=${encodeURIComponent(ids.join(','))}&vs_currencies=usd&include_24hr_change=true`;
    const { response, body } = await this.fetchJsonWithRetry(
      `${this.baseUrl}/simple/price?${query}`,
      'Service de marché'
    );
    if (!response.ok) {
      const stale: Record<string, MarketSnapshot> = {};
      for (const id of ids) {
        const cached = this.snapshotCache.get(id);
        if (cached && cached.expiresAt + this.staleCacheMs > Date.now()) {
          stale[id] = cached.value;
        }
      }
      if (Object.keys(stale).length === ids.length) return stale;
      if (response.status === 429) {
        throw new Error('Limite temporaire du fournisseur de marché (HTTP 429). Réessayez bientôt.');
      }
      throw new Error(`Service de marché indisponible (HTTP ${response.status}).`);
    }

    if (!body || typeof body !== 'object') {
      throw new Error('Réponse du service de marché invalide.');
    }
    const record = body as Record<string, unknown>;
    const result: Record<string, MarketSnapshot> = {};
    for (const id of ids) {
      const item = record[id];
      if (!item || typeof item !== 'object') {
        result[id] = { usd: null, change24h: null };
        continue;
      }
      const value = item as Record<string, unknown>;
      result[id] = {
        usd: typeof value['usd'] === 'number' ? value['usd'] : null,
        change24h: typeof value['usd_24h_change'] === 'number'
          ? value['usd_24h_change']
          : null
      };
    }
    return result;
  }

  private getCachedSnapshot(id: string): MarketSnapshot | undefined {
    const cached = this.snapshotCache.get(id);
    return cached && cached.expiresAt > Date.now() ? cached.value : undefined;
  }

  private async fetchJsonWithRetry(
    url: string,
    label: string
  ): Promise<{ response: Response; body: unknown }> {
    let lastError: unknown;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(url, {
          headers: { accept: 'application/json' },
          signal: controller.signal
        });
        if (!response.ok) {
          const canRetry = response.status === 429 || response.status >= 500;
          if (!canRetry || attempt === MAX_ATTEMPTS - 1) {
            return { response, body: null };
          }
          continue;
        }
        return { response, body: await response.json() as unknown };
      } catch (error) {
        lastError = error;
        if (attempt === MAX_ATTEMPTS - 1) break;
      } finally {
        clearTimeout(timeout);
      }
    }
    if (lastError instanceof Error && lastError.name === 'AbortError') {
      throw new Error(`Délai dépassé pour ${label.toLowerCase()}.`);
    }
    throw new Error(`${label} inaccessible après plusieurs tentatives.`);
  }
}
