import { beforeEach, describe, expect, it } from 'vitest';
import {
  externalTransactionKey,
  readExternalTransaction,
  saveExternalTransaction,
  type TrackedExternalTransaction
} from './external-transaction-tracking';

const sender = '0x1111111111111111111111111111111111111111';
const recipient = '0x2222222222222222222222222222222222222222';
const transaction: TrackedExternalTransaction = {
  schemaVersion: 1,
  networkId: 'ethereum',
  chainId: 1,
  sender,
  recipient,
  assetId: 'eth-ethereum',
  symbol: 'ETH',
  amount: '0.0001',
  hash: `0x${'a'.repeat(64)}`,
  status: 'pending',
  updatedAt: '2026-01-01T00:00:00.000Z'
};

function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, String(value))
  };
}

describe('external transaction tracking', () => {
  let storage: Storage;

  beforeEach(() => {
    storage = createMemoryStorage();
  });

  it('persists and restores a validated pending transaction by network and sender', () => {
    saveExternalTransaction(storage, transaction);

    expect(readExternalTransaction(storage, 'ethereum', 1, sender))
      .toMatchObject({ ...transaction, hash: transaction.hash });
    expect(readExternalTransaction(storage, 'bnb-smart-chain', 56, sender))
      .toBeNull();
  });

  it('rejects tampered tracking data instead of treating it as a valid transaction', () => {
    storage.setItem(
      externalTransactionKey('ethereum', 1, sender),
      JSON.stringify({ ...transaction, chainId: 56 })
    );

    expect(() => readExternalTransaction(storage, 'ethereum', 1, sender))
      .toThrow('suivi local de la transaction externe est invalide');
  });
});
