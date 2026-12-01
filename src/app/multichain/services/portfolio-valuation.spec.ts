import { describe, expect, it } from 'vitest';
import { CRYPTO_ASSETS } from '../config/assets';
import { calculatePortfolioValuation } from './portfolio-valuation';

describe('calculatePortfolioValuation', () => {
  it('sums priced network balances and excludes indicative DGV', () => {
    const result = calculatePortfolioValuation([
      {
        asset: CRYPTO_ASSETS.find((asset) => asset.id === 'btc-bitcoin')!,
        balance: '0.5',
        priceUsd: 20_000
      },
      {
        asset: CRYPTO_ASSETS.find((asset) => asset.id === 'usdc-ethereum')!,
        balance: '12',
        priceUsd: 1
      },
      {
        asset: CRYPTO_ASSETS.find((asset) => asset.id === 'dgv-digevra')!,
        balance: '50000',
        priceUsd: 0.25
      }
    ]);

    expect(result).toEqual({ totalUsd: 10_012, isPartial: false });
  });

  it('keeps verified zero balances at zero and marks unknown or unpriced holdings partial', () => {
    const zero = CRYPTO_ASSETS.find((asset) => asset.id === 'usdc-solana')!;
    const missingPrice = CRYPTO_ASSETS.find((asset) => asset.id === 'eth-base')!;
    const unknownBalance = CRYPTO_ASSETS.find((asset) => asset.id === 'trx-tron')!;

    expect(calculatePortfolioValuation([
      { asset: zero, balance: '0', priceUsd: null },
      { asset: missingPrice, balance: '0.2', priceUsd: null },
      { asset: unknownBalance, balance: 'Solde indisponible', priceUsd: 0.1 }
    ])).toEqual({ totalUsd: 0, isPartial: true });
  });

  it('does not count the same contract twice on one network', () => {
    const usdc = CRYPTO_ASSETS.find((asset) => asset.id === 'usdc-ethereum')!;
    expect(calculatePortfolioValuation([
      { asset: usdc, balance: '10', priceUsd: 1 },
      { asset: { ...usdc, id: 'duplicate-usdc' }, balance: '10', priceUsd: 1 }
    ])).toEqual({ totalUsd: 10, isPartial: false });
  });
});
