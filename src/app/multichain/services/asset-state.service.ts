import { Injectable } from '@angular/core';
import { BehaviorSubject, distinctUntilChanged, map, Observable } from 'rxjs';

export interface PublicAssetBalanceState {
  assetId: string;
  walletId: string;
  networkId: string;
  balance: string;
  state: 'loading' | 'confirmed' | 'stale' | 'unavailable';
  updatedAt: number;
  message?: string;
}

@Injectable({ providedIn: 'root' })
export class AssetStateService {
  private readonly balances = new BehaviorSubject<
    ReadonlyMap<string, PublicAssetBalanceState>
  >(new Map());

  setBalance(value: PublicAssetBalanceState): void {
    const updated = new Map(this.balances.value);
    updated.set(this.key(value.walletId, value.assetId), value);
    this.balances.next(updated);
  }

  getBalance(walletId: string, assetId: string): PublicAssetBalanceState | undefined {
    return this.balances.value.get(this.key(walletId, assetId));
  }

  watchBalance(
    walletId: string,
    assetId: string
  ): Observable<PublicAssetBalanceState | undefined> {
    const key = this.key(walletId, assetId);
    return this.balances.pipe(
      map((values) => values.get(key)),
      distinctUntilChanged()
    );
  }

  clearWallet(walletId: string): void {
    const updated = new Map(this.balances.value);
    for (const [key, value] of updated) {
      if (value.walletId === walletId) updated.delete(key);
    }
    this.balances.next(updated);
  }

  private key(walletId: string, assetId: string): string {
    return `${walletId}:${assetId}`;
  }
}
