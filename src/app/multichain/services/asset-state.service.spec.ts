import { describe, expect, it } from 'vitest';
import { AssetStateService } from './asset-state.service';

describe('AssetStateService', () => {
  it('shares confirmed balances with observers scoped to the selected wallet', () => {
    const service = new AssetStateService();
    const updates: Array<string | undefined> = [];
    const subscription = service.watchBalance('wallet-a', 'eth-ethereum')
      .subscribe((state) => updates.push(state?.balance));

    service.setBalance({
      assetId: 'eth-ethereum',
      walletId: 'wallet-a',
      networkId: 'ethereum',
      balance: '0',
      state: 'confirmed',
      updatedAt: 1
    });
    service.setBalance({
      assetId: 'eth-ethereum',
      walletId: 'wallet-b',
      networkId: 'ethereum',
      balance: '3',
      state: 'confirmed',
      updatedAt: 2
    });

    expect(updates).toEqual([undefined, '0']);
    expect(service.getBalance('wallet-b', 'eth-ethereum')?.balance).toBe('3');
    subscription.unsubscribe();
  });

  it('clears only the requested wallet without changing another wallet state', () => {
    const service = new AssetStateService();
    const record = {
      assetId: 'btc-bitcoin',
      networkId: 'bitcoin',
      balance: '0',
      state: 'confirmed' as const,
      updatedAt: 1
    };
    service.setBalance({ ...record, walletId: 'wallet-a' });
    service.setBalance({ ...record, walletId: 'wallet-b', balance: '1' });

    service.clearWallet('wallet-a');

    expect(service.getBalance('wallet-a', 'btc-bitcoin')).toBeUndefined();
    expect(service.getBalance('wallet-b', 'btc-bitcoin')?.balance).toBe('1');
  });
});
