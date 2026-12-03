import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function readInteger(name, fallback, minimum = 0) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    return fallback;
  }

  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new Error(`${name} must be a safe integer >= ${minimum}.`);
  }

  return parsed;
}

function readAddresses(name) {
  const raw = process.env[name] ?? '';
  const addresses = raw.split(',').map((address) => address.trim()).filter(Boolean);
  if (addresses.some((address) => !/^0x[a-fA-F0-9]{40}$/.test(address))) {
    throw new Error(`${name} must contain comma-separated EVM addresses.`);
  }
  return [...new Set(addresses.map((address) => address.toLowerCase()))];
}

const marketplaceAddresses = readAddresses('DIGEVRA_MARKETPLACE_ADDRESS');
if (marketplaceAddresses.length > 1) {
  throw new Error('DIGEVRA_MARKETPLACE_ADDRESS must contain only one address.');
}

export const config = Object.freeze({
  rpcUrl: process.env.DIGEVRA_RPC_URL ?? 'http://127.0.0.1:9545',
  chainId: 20261019,
  nftContractAddresses: readAddresses('DIGEVRA_NFT_CONTRACT_ADDRESSES'),
  marketplaceAddress: marketplaceAddresses[0] ?? '',
  startBlock: readInteger('INDEXER_START_BLOCK', 0),
  pollIntervalMs: readInteger('INDEXER_POLL_INTERVAL_MS', 3000, 250),
  apiHost: process.env.INDEXER_API_HOST ?? '127.0.0.1',
  apiPort: readInteger('INDEXER_API_PORT', 3001, 1),
  databasePath: resolve(
    process.env.INDEXER_DB_PATH ??
      fileURLToPath(new URL('./data/digevra.sqlite', import.meta.url))
  )
});
