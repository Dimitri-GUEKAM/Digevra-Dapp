import { describe, expect, it, beforeEach } from 'vitest';
import { ActiveWalletStateService } from './active-wallet-state.service';
import { PRIMARY_WALLET_ID, SELECTED_WALLET_STORAGE_KEY, WALLET_ACCOUNTS_STORAGE_KEY } from '../../wallet-store';

describe('ActiveWalletStateService', () => {
  beforeEach(() => localStorage.clear());

  it('shares one EVM address across compatible Mainnet networks', () => {
    const address = '0x1111111111111111111111111111111111111111';
    localStorage.setItem(SELECTED_WALLET_STORAGE_KEY, PRIMARY_WALLET_ID);
    localStorage.setItem(WALLET_ACCOUNTS_STORAGE_KEY, JSON.stringify([{
      id: PRIMARY_WALLET_ID,
      name: 'Portefeuille principal',
      address,
      kind: 'primary'
    }]));

    const service = new ActiveWalletStateService();
    for (const networkId of ['digevra', 'ethereum', 'bnb-smart-chain', 'polygon', 'arbitrum', 'base', 'optimism']) {
      expect(service.resolveAddress(networkId)).toBe(address);
    }
  });

  it('restores the primary wallet from the existing public-address cache when no selection key exists', () => {
    const address = '0x3333333333333333333333333333333333333333';
    localStorage.setItem('digevra_multichain_public_accounts_v1', JSON.stringify([
      {
        walletId: PRIMARY_WALLET_ID,
        networkId: 'digevra',
        address,
        canSign: true
      },
      {
        walletId: PRIMARY_WALLET_ID,
        networkId: 'bnb-smart-chain',
        address,
        canSign: true
      }
    ]));

    const service = new ActiveWalletStateService();
    expect(service.resolveAddress('digevra')).toBe(address);
    expect(service.resolveAddress('bnb-smart-chain')).toBe(address);
  });

  it('reuses a cached EVM address for other EVM networks in the selected wallet', () => {
    const address = '0x4444444444444444444444444444444444444444';
    localStorage.setItem(SELECTED_WALLET_STORAGE_KEY, PRIMARY_WALLET_ID);
    localStorage.setItem('digevra_multichain_public_accounts_v1', JSON.stringify([{
      walletId: PRIMARY_WALLET_ID,
      networkId: 'ethereum',
      address,
      canSign: true
    }]));

    const service = new ActiveWalletStateService();
    expect(service.resolveAddress('arbitrum')).toBe(address);
    expect(service.resolveAddress('base')).toBe(address);
    expect(service.resolveAddress('optimism')).toBe(address);
    expect(service.resolveAddress('polygon')).toBe(address);
  });

  it('does not infer BTC or Solana addresses from an EVM private key account', () => {
    const address = '0x2222222222222222222222222222222222222222';
    localStorage.setItem(SELECTED_WALLET_STORAGE_KEY, 'evm-key');
    localStorage.setItem(WALLET_ACCOUNTS_STORAGE_KEY, JSON.stringify([{
      id: 'evm-key',
      name: 'Clé EVM',
      address,
      kind: 'private-key',
      encryptedJson: 'encrypted-placeholder'
    }]));

    const service = new ActiveWalletStateService();
    expect(service.resolveAddress('ethereum')).toBe(address);
    expect(service.resolveAddress('bitcoin')).toBeNull();
    expect(service.resolveAddress('solana')).toBeNull();
  });
});
