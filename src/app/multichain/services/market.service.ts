import { Injectable, isDevMode } from '@angular/core';
import type { MarketSnapshot } from '../models/asset';

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 2;
const PERSISTED_CACHE_KEY = 'digevra_market_snapshots_v1';
const PERSISTED_CACHE_MAX_AGE_MS = 24 * 60 * 60_000;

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
        const cached = this.getLastKnownSnapshot(id);
        if (cached) stale[id] = cached;
      }
      if (Object.keys(stale).length) {
        return Object.fromEntries(ids.map((id) => [
          id,
          stale[id] ?? { usd: null, change24h: null }
        ]));
      }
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
    const updatedAt = Date.now();
    for (const id of ids) {
      const item = record[id];
      if (!item || typeof item !== 'object') {
        result[id] = this.getLastKnownSnapshot(id) ?? {
          usd: null,
          change24h: null
        };
        continue;
      }
      const value = item as Record<string, unknown>;
      result[id] = {
        usd: typeof value['usd'] === 'number' ? value['usd'] : null,
        change24h: typeof value['usd_24h_change'] === 'number'
          ? value['usd_24h_change']
          : null,
        updatedAt,
        stale: false
      };
    }
    this.persistSnapshots(result);
    return result;
  }

  private getCachedSnapshot(id: string): MarketSnapshot | undefined {
    const cached = this.snapshotCache.get(id);
    return cached && cached.expiresAt > Date.now() ? cached.value : undefined;
  }

  private getLastKnownSnapshot(id: string): MarketSnapshot | undefined {
    try {
      const raw = localStorage.getItem(PERSISTED_CACHE_KEY);
      if (!raw) return undefined;
      const cache = JSON.parse(raw) as Record<string, unknown>;
      const entry = cache[id];
      if (!entry || typeof entry !== 'object') return undefined;
      const saved = entry as Record<string, unknown>;
      const usd = saved['usd'];
      const change24h = saved['change24h'];
      const updatedAt = saved['updatedAt'];
      if (
        typeof usd !== 'number' || !Number.isFinite(usd) ||
        typeof updatedAt !== 'number' ||
        Date.now() - updatedAt > PERSISTED_CACHE_MAX_AGE_MS
      ) return undefined;
      return {
        usd,
        change24h: typeof change24h === 'number' ? change24h : null,
        updatedAt,
        stale: true
      };
    } catch {
      return undefined;
    }
  }

  private persistSnapshots(snapshots: Readonly<Record<string, MarketSnapshot>>): void {
    try {
      const raw = localStorage.getItem(PERSISTED_CACHE_KEY);
      const saved = raw ? JSON.parse(raw) as Record<string, unknown> : {};
      for (const [id, snapshot] of Object.entries(snapshots)) {
        if (snapshot.usd === null || snapshot.updatedAt === undefined) continue;
        saved[id] = {
          usd: snapshot.usd,
          change24h: snapshot.change24h,
          updatedAt: snapshot.updatedAt
        };
      }
      localStorage.setItem(PERSISTED_CACHE_KEY, JSON.stringify(saved));
    } catch {
      // Price persistence is optional; the live response remains usable.
    }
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
