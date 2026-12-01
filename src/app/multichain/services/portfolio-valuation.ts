import type { CryptoAssetVariant } from '../models/asset';

export interface PortfolioValuationEntry {
  asset: CryptoAssetVariant;
  balance: string | null | undefined;
  priceUsd: number | null;
}

export interface PortfolioValuation {
  totalUsd: number;
  isPartial: boolean;
}

export function calculatePortfolioValuation(
  entries: readonly PortfolioValuationEntry[]
): PortfolioValuation {
  const seenAssets = new Set<string>();
  let totalUsd = 0;
  let isPartial = false;

  for (const entry of entries) {
    const { asset, balance, priceUsd } = entry;
    if (asset.id === 'dgv-digevra') continue;

    const identity = `${asset.networkId}:${asset.contractAddress?.toLowerCase() ??
      `native:${asset.symbol}`}`;
    if (seenAssets.has(identity)) continue;
    seenAssets.add(identity);

    const amount = typeof balance !== 'string' || balance.trim() === ''
      ? Number.NaN
      : Number(balance);
    if (!Number.isFinite(amount) || amount < 0) {
      isPartial = true;
      continue;
    }
    if (amount === 0) continue;

    if (priceUsd === null || !Number.isFinite(priceUsd) || priceUsd <= 0) {
      isPartial = true;
      continue;
    }
    totalUsd += amount * priceUsd;
  }

  return { totalUsd, isPartial };
}
