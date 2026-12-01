import { Injectable } from '@angular/core';
import { isAddress } from 'ethers';
import {
  PRIMARY_WALLET_ID,
  readStoredWalletAccounts,
  SELECTED_WALLET_STORAGE_KEY
} from '../../wallet-store';

export interface ActiveWalletPublicAddress {
  walletId: string;
  networkId: string;
  address: string;
  canSign?: boolean;
  source?: string;
  keyAvailable?: boolean;
}

@Injectable({ providedIn: 'root' })
export class ActiveWalletStateService {
  readonly publicAddressesKey = 'digevra_multichain_public_accounts_v1';
  readonly legacyAddressesKey = 'digevra_multichain_accounts_v1';
  readonly connectedAddressKey = 'digevra_connected_address';
  readonly evmNetworks = new Set([
    'digevra', 'ethereum', 'bnb-smart-chain', 'polygon', 'arbitrum', 'base', 'optimism'
  ]);

  get selectedWalletId(): string {
    return localStorage.getItem(SELECTED_WALLET_STORAGE_KEY) ?? '';
  }

  ensurePrimarySelectionRestored(): string {
    const selectedId = this.selectedWalletId;
    if (selectedId) return selectedId;
    const primaryAddress = this.publicAddresses().find((record) =>
      record.walletId === PRIMARY_WALLET_ID
    );
    if (primaryAddress) {
      localStorage.setItem(SELECTED_WALLET_STORAGE_KEY, PRIMARY_WALLET_ID);
      return PRIMARY_WALLET_ID;
    }
    return '';
  }

  resolveAddress(networkId: string): string | null {
    const selectedId = this.selectedWalletId;
    const records = this.publicAddresses();

    if (selectedId) {
      const selected = records.find((record) =>
        record.walletId === selectedId && record.networkId === networkId
      );
      if (selected) return selected.address;

      if (this.evmNetworks.has(networkId)) {
        const evmAddress = this.selectedWalletAddress(selectedId);
        if (evmAddress) return evmAddress;
        const cachedEvmAddress = records.find((record) =>
          record.walletId === selectedId &&
          this.evmNetworks.has(record.networkId) &&
          isAddress(record.address)
        );
        if (cachedEvmAddress) return cachedEvmAddress.address;
      }
      return null;
    }

    const cachedPrimary = records.find((record) =>
      record.walletId === PRIMARY_WALLET_ID && record.networkId === networkId
    );
    if (cachedPrimary) return cachedPrimary.address;

    const legacy = this.readArray(this.legacyAddressesKey).find((record) =>
      record.networkId === networkId
    );
    if (legacy) return legacy.address;

    if (this.evmNetworks.has(networkId)) {
      const connected = localStorage.getItem(this.connectedAddressKey)?.trim() ?? '';
      if (isAddress(connected)) return connected;
    }
    return null;
  }

  canSign(networkId: string): boolean {
    const selectedId = this.selectedWalletId;
    if (!selectedId) return false;
    const record = this.publicAddresses().find((item) =>
      item.walletId === selectedId && item.networkId === networkId
    );
    if (record) return record.canSign === true;

    if (this.evmNetworks.has(networkId)) {
      try {
        const account = readStoredWalletAccounts(localStorage)
          .find((item) => item.id === selectedId);
        return !!account && account.kind !== 'watch';
      } catch {
        return false;
      }
    }
    return false;
  }

  selectedWalletAddress(selectedId: string): string | null {
    try {
      const account = readStoredWalletAccounts(localStorage)
        .find((item) => item.id === (selectedId || PRIMARY_WALLET_ID));
      return account?.address ?? null;
    } catch {
      return null;
    }
  }

  private publicAddresses(): ActiveWalletPublicAddress[] {
    return this.readArray(this.publicAddressesKey);
  }

  private readArray(key: string): ActiveWalletPublicAddress[] {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is ActiveWalletPublicAddress =>
        !!item && typeof item === 'object' &&
        typeof (item as Record<string, unknown>)['walletId'] === 'string' &&
        typeof (item as Record<string, unknown>)['networkId'] === 'string' &&
        typeof (item as Record<string, unknown>)['address'] === 'string'
      );
    } catch {
      return [];
    }
  }
}
