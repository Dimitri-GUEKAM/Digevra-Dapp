import { describe, expect, it } from 'vitest';
import { CryptoAssetListComponent } from './crypto-asset-list.component';
import { CRYPTO_ASSETS } from '../config/assets';

describe('CryptoAssetListComponent', () => {
  it('includes the priority Mainnet assets and verified token variants', () => {
    const ids = CRYPTO_ASSETS.map((asset) => asset.id);
    expect(ids).toContain('btc-bitcoin');
    expect(ids).toContain('eth-ethereum');
    expect(ids).toContain('bnb-bsc');
    expect(ids).toContain('sol-solana');
    expect(ids).toContain('trump-solana');
    expect(ids).toContain('usdt-ethereum');
    expect(ids).toContain('usdc-ethereum');
    expect(ids).toContain('usdc-solana');
    expect(ids).toContain('trx-tron');
    expect(ids).toContain('usdt-tron');
    expect(ids).not.toContain('bonk-solana');
    expect(ids).not.toContain('jup-solana');

    const usdcBase = CRYPTO_ASSETS.find((asset) => asset.id === 'usdc-base');
    expect(usdcBase?.contractAddress).toBe('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
    expect(usdcBase?.networkName).toBe('Base ERC-20');

    const trump = CRYPTO_ASSETS.find((asset) => asset.id === 'trump-solana');
    expect(trump?.contractAddress).toBe('6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN');

    const usdcSolana = CRYPTO_ASSETS.find((asset) => asset.id === 'usdc-solana');
    expect(usdcSolana?.contractAddress).toBe('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    expect(usdcSolana?.decimals).toBe(6);

  });

  it('formats positive, negative, zero, and unavailable daily changes safely', () => {
    const component = new CryptoAssetListComponent();
    const asset = CRYPTO_ASSETS.find((item) => item.id === 'btc-bitcoin')!;
    component.markets = {
      bitcoin: { usd: 1, change24h: 2.45 }
    };
    expect(component.formattedChange(asset)).toBe('+2,45 %');
    expect(component.changeTone(asset)).toBe('positive');

    component.markets = {
      bitcoin: { usd: 1, change24h: -1.79 }
    };
    expect(component.formattedChange(asset)).toBe('-1,79 %');
    expect(component.changeTone(asset)).toBe('negative');

    component.markets = {
      bitcoin: { usd: 1, change24h: 0 }
    };
    expect(component.formattedChange(asset)).toBe('0,00 %');
    expect(component.changeTone(asset)).toBe('neutral');

    component.markets = {};
    expect(component.formattedChange(asset)).toBe('Variation indisponible');
    expect(component.changeTone(asset)).toBe('neutral');
  });

  it('distinguishes untracked positions from loading balances', () => {
    const component = new CryptoAssetListComponent();
    const btc = CRYPTO_ASSETS.find((item) => item.id === 'btc-bitcoin')!;
    component.balances = { 'btc-bitcoin': 'Solde indisponible · Aucune adresse compatible n’est enregistrée pour ce réseau.' };
    expect(component.balanceState(btc)).toBe('unavailable');
    expect(component.balance(btc)).toBe('Position non suivie');
    expect(component.balanceNote(btc)).toBe('Adresse du réseau à ajouter');
    expect(component.usd(btc)).toBeNull();

    component.balances = { 'btc-bitcoin': 'Chargement…' };
    expect(component.balanceState(btc)).toBe('loading');
    expect(component.balanceNote(btc)).toBe('Vérification du réseau');
  });

  it('displays a confirmed zero as zero and values it at zero USD', () => {
    const component = new CryptoAssetListComponent();
    const ethereum = CRYPTO_ASSETS.find((item) => item.id === 'eth-ethereum')!;
    component.balances = { 'eth-ethereum': '0' };
    component.markets = {};

    expect(component.balanceState(ethereum)).toBe('confirmed');
    expect(component.balance(ethereum)).toBe('0,00');
    expect(component.usd(ethereum)).toBe(0);
  });

  it('uses the indicative DGV rate and calculates USD values from localized displayed balances', () => {
    const component = new CryptoAssetListComponent();
    component.digevraIndicativeRate = 0.25;
    component.balances = { 'dgv-digevra': '4 995,00' };
    const dgv = CRYPTO_ASSETS.find((item) => item.id === 'dgv-digevra')!;

    expect(component.formattedPrice(dgv)).toBe('≈ $0.25');
    expect(component.priceNote(dgv)).toBe('Taux indicatif');
    expect(component.usd(dgv)).toBe(1248.75);
  });

  it('keeps every visible asset available in the compact, scrollable list', () => {
    const component = new CryptoAssetListComponent();
    component.assets = CRYPTO_ASSETS;
    component.visible = new Set(CRYPTO_ASSETS.map((asset) => asset.id));
    component.compact = true;

    expect(component.filtered.length).toBeGreaterThan(3);
    expect(component.showAll).toBe(false);
    expect(component.filtered.length).toBe(CRYPTO_ASSETS.length);
    component.toggleAllAssets();
    expect(component.showAll).toBe(true);
    expect(component.filtered.length).toBe(CRYPTO_ASSETS.length);
    component.toggleAllAssets();
    expect(component.showAll).toBe(false);
  });
});
