import { formatUnits } from 'ethers';
import { ChainAdapter } from './chain-adapter';
import {
  MultiChainNetworkConfig,
  TokenConfig
} from '../models/network';

const BASE58_ADDRESS = /^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/;
const BECH32_ADDRESS = /^bc1[ac-hj-np-z02-9]{11,71}$/i;
const REQUEST_TIMEOUT_MS = 10_000;

export function isBitcoinMainnetAddress(address: string): boolean {
  const value = address.trim();
  if (!value) return false;
  if (BASE58_ADDRESS.test(value)) return true;
  if (
    value !== value.toLowerCase() &&
    value !== value.toUpperCase()
  ) {
    return false;
  }
  return BECH32_ADDRESS.test(value);
}

export class BitcoinApiAdapter implements ChainAdapter {
  constructor(
    private readonly request: typeof fetch = globalThis.fetch.bind(globalThis)
  ) {}

  isValidAddress(address: string): boolean {
    return isBitcoinMainnetAddress(address);
  }

  async getNativeBalance(
    network: MultiChainNetworkConfig,
    address: string
  ): Promise<string> {
    if (!this.isValidAddress(address)) {
      throw new Error('Adresse Bitcoin Mainnet invalide.');
    }
    if (!network.apiUrl) {
      throw new Error('API Bitcoin non configurée.');
    }

    const urls = [
      `${network.apiUrl.replace(/\/$/, '')}/address/${encodeURIComponent(address.trim())}`,
      `https://blockstream.info/api/address/${encodeURIComponent(address.trim())}`
    ];
    let lastError = 'Fournisseur Bitcoin inaccessible.';
    for (const url of [...new Set(urls)]) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const candidate = await this.request(url, { signal: controller.signal });
        if (!candidate.ok) {
          lastError = `API Bitcoin indisponible (HTTP ${candidate.status}).`;
          continue;
        }
        const body: unknown = await candidate.json();
        if (!isAddressSummary(body)) {
          throw new Error('Réponse de solde Bitcoin invalide.');
        }
        const confirmed =
          BigInt(body.chain_stats.funded_txo_sum) -
          BigInt(body.chain_stats.spent_txo_sum);
        const pending =
          BigInt(body.mempool_stats.funded_txo_sum) -
          BigInt(body.mempool_stats.spent_txo_sum);
        return formatUnits(confirmed + pending, network.nativeAsset.decimals);
      } catch (error) {
        lastError = error instanceof Error && error.name === 'AbortError'
          ? 'Délai dépassé pour le fournisseur Bitcoin.'
          : error instanceof Error
            ? error.message
            : 'Fournisseur Bitcoin inaccessible.';
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new Error(lastError);
  }

  async getTokenBalance(
    _network: MultiChainNetworkConfig,
    _address: string,
    token: TokenConfig
  ): Promise<string> {
    throw new Error(
      `Le solde de l’actif ${token.symbol} n’est pas pris en charge par l’API Bitcoin configurée.`
    );
  }
}

function isAddressSummary(value: unknown): value is {
  chain_stats: {
    funded_txo_sum: number;
    spent_txo_sum: number;
  };
  mempool_stats: {
    funded_txo_sum: number;
    spent_txo_sum: number;
  };
} {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return hasStats(candidate['chain_stats']) && hasStats(candidate['mempool_stats']);
}

function hasStats(value: unknown): value is {
  funded_txo_sum: number;
  spent_txo_sum: number;
} {
  if (!value || typeof value !== 'object') return false;
  const stats = value as Record<string, unknown>;
  return Number.isSafeInteger(stats['funded_txo_sum']) &&
    Number.isSafeInteger(stats['spent_txo_sum']);
}
