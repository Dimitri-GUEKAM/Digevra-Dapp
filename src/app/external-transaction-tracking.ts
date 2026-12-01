import { getAddress, isAddress } from 'ethers';
import type { MultiChainNetworkId } from './multichain/models/network';

const STORAGE_PREFIX = 'digevra_external_transaction_v1';
const HASH_PATTERN = /^0x[a-fA-F0-9]{64}$/;

export type ExternalTransactionStatus = 'pending' | 'confirmed' | 'failed';

export interface TrackedExternalTransaction {
  schemaVersion: 1;
  networkId: MultiChainNetworkId;
  chainId: number;
  sender: string;
  recipient: string;
  assetId: string;
  symbol: string;
  amount: string;
  hash: string;
  status: ExternalTransactionStatus;
  updatedAt: string;
  blockNumber?: number;
}

export function externalTransactionKey(
  networkId: MultiChainNetworkId,
  chainId: number,
  sender: string
): string {
  if (!Number.isSafeInteger(chainId) || chainId < 1 || !isAddress(sender)) {
    throw new Error('Réseau ou adresse EVM invalide pour le suivi.');
  }
  return `${STORAGE_PREFIX}:${networkId}:${chainId}:${sender.toLowerCase()}`;
}

export function readExternalTransaction(
  storage: Storage,
  networkId: MultiChainNetworkId,
  chainId: number,
  sender: string
): TrackedExternalTransaction | null {
  const raw = storage.getItem(externalTransactionKey(networkId, chainId, sender));
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    throw new Error('Le suivi local de la transaction externe est illisible.');
  }
  if (!isTrackedExternalTransaction(value, networkId, chainId, sender)) {
    throw new Error('Le suivi local de la transaction externe est invalide.');
  }
  return {
    ...value,
    sender: getAddress(value.sender),
    recipient: getAddress(value.recipient),
    hash: value.hash.toLowerCase()
  };
}

export function saveExternalTransaction(
  storage: Storage,
  transaction: TrackedExternalTransaction
): void {
  if (!isTrackedExternalTransaction(
    transaction,
    transaction.networkId,
    transaction.chainId,
    transaction.sender
  )) {
    throw new Error('Refus d’enregistrer un suivi de transaction externe invalide.');
  }
  try {
    storage.setItem(
      externalTransactionKey(transaction.networkId, transaction.chainId, transaction.sender),
      JSON.stringify(transaction)
    );
  } catch (error) {
    throw new Error(
      `Impossible d’enregistrer le suivi local : ${error instanceof Error ? error.message : 'stockage indisponible'}.`
    );
  }
}

function isTrackedExternalTransaction(
  value: unknown,
  expectedNetworkId: MultiChainNetworkId,
  expectedChainId: number,
  expectedSender: string
): value is TrackedExternalTransaction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const transaction = value as Partial<TrackedExternalTransaction>;
  const allowedKeys = new Set([
    'schemaVersion', 'networkId', 'chainId', 'sender', 'recipient',
    'assetId', 'symbol', 'amount', 'hash', 'status', 'updatedAt', 'blockNumber'
  ]);
  return Object.keys(value).every((key) => allowedKeys.has(key)) &&
    transaction.schemaVersion === 1 &&
    transaction.networkId === expectedNetworkId &&
    transaction.chainId === expectedChainId &&
    typeof transaction.sender === 'string' &&
    isAddress(transaction.sender) &&
    transaction.sender.toLowerCase() === expectedSender.toLowerCase() &&
    typeof transaction.recipient === 'string' &&
    isAddress(transaction.recipient) &&
    typeof transaction.assetId === 'string' &&
    transaction.assetId.length > 0 &&
    typeof transaction.symbol === 'string' &&
    /^[A-Z0-9]{2,12}$/.test(transaction.symbol) &&
    typeof transaction.amount === 'string' &&
    /^\d+(?:\.\d{1,36})?$/.test(transaction.amount) &&
    typeof transaction.hash === 'string' &&
    HASH_PATTERN.test(transaction.hash) &&
    ['pending', 'confirmed', 'failed'].includes(transaction.status ?? '') &&
    typeof transaction.updatedAt === 'string' &&
    Number.isFinite(Date.parse(transaction.updatedAt)) &&
    (transaction.blockNumber === undefined ||
      Number.isSafeInteger(transaction.blockNumber) && transaction.blockNumber >= 0);
}
