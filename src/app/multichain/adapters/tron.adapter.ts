import { formatUnits } from 'ethers';
import type { IndexedTransaction } from '../../indexer.service';
import type { ChainAdapter } from './chain-adapter';
import {
  isTronAddress,
  tronAddressFromHex,
  tronAddressToHex
} from '../tron-address';
import type {
  MultiChainNetworkConfig,
  TokenConfig
} from '../models/network';

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS_PER_ENDPOINT = 2;
const TRC20_BALANCE_SELECTOR = 'balanceOf(address)';
const USDT_TRON_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';

export class TronApiAdapter implements ChainAdapter {
  constructor(
    private readonly request: typeof fetch = globalThis.fetch.bind(globalThis)
  ) {}

  isValidAddress(address: string): boolean {
    return isTronAddress(address.trim());
  }

  async getNativeBalance(
    network: MultiChainNetworkConfig,
    address: string
  ): Promise<string> {
    this.assertAddress(address);
    const body = await this.postJson(network, '/wallet/getaccount', {
      address: address.trim(),
      visible: true
    });
    if (!isRecord(body) || 'Error' in body) {
      throw new Error('Réponse de solde TRON invalide.');
    }
    const balance = body['balance'];
    if (balance === undefined) return formatUnits(0n, network.nativeAsset.decimals);
    if (!/^\d+$/.test(String(balance))) {
      throw new Error('Montant TRX invalide dans la réponse du RPC.');
    }
    return formatUnits(BigInt(String(balance)), network.nativeAsset.decimals);
  }

  async getTokenBalance(
    network: MultiChainNetworkConfig,
    address: string,
    token: TokenConfig
  ): Promise<string> {
    this.assertAddress(address);
    if (
      token.standard !== 'trc20' ||
      !isTronAddress(token.address) ||
      token.address !== USDT_TRON_CONTRACT ||
      token.symbol !== 'USDT' ||
      !Number.isInteger(token.decimals) ||
      token.decimals !== 6
    ) {
      throw new Error(`Contrat ou décimales TRC-20 invalides pour ${token.symbol}.`);
    }
    const ownerHex = tronAddressToHex(address.trim());
    const result = await this.postJson(network, '/wallet/triggerconstantcontract', {
      owner_address: address.trim(),
      contract_address: token.address,
      function_selector: TRC20_BALANCE_SELECTOR,
      parameter: ownerHex.slice(2).padStart(64, '0'),
      visible: true
    });
    if (
      !isRecord(result) ||
      !isRecord(result['result']) ||
      result['result']['result'] !== true ||
      !Array.isArray(result['constant_result']) ||
      typeof result['constant_result'][0] !== 'string' ||
      !/^[0-9a-f]+$/i.test(result['constant_result'][0])
    ) {
      throw new Error(`La lecture du solde TRC-20 ${token.symbol} a échoué.`);
    }
    return formatUnits(BigInt(`0x${result['constant_result'][0]}`), token.decimals);
  }

  async getTransactions(
    network: MultiChainNetworkConfig,
    address: string,
    token?: TokenConfig
  ): Promise<IndexedTransaction[]> {
    this.assertAddress(address);
    if (!network.historyApiUrl) {
      throw new Error('API d’historique TRON non configurée.');
    }
    if (token && (
      token.standard !== 'trc20' ||
      !isTronAddress(token.address) ||
      token.address !== USDT_TRON_CONTRACT ||
      token.symbol !== 'USDT' ||
      token.decimals !== 6
    )) {
      throw new Error(`Contrat TRC-20 invalide pour l’historique ${token.symbol}.`);
    }

    const endpoint = token
      ? `/v1/accounts/${encodeURIComponent(address.trim())}/transactions/trc20?only_confirmed=true&limit=10&order_by=block_timestamp%2Cdesc&contract_address=${encodeURIComponent(token.address)}`
      : `/v1/accounts/${encodeURIComponent(address.trim())}/transactions?only_confirmed=true&limit=10&order_by=block_timestamp%2Cdesc`;
    const body = await this.getJson(network.historyApiUrl, endpoint);
    if (!isRecord(body) || !Array.isArray(body['data'])) {
      throw new Error('Réponse d’historique TRON invalide.');
    }
    return token
      ? body['data'].flatMap((entry) => parseTrc20Transaction(entry, token))
      : body['data'].flatMap((entry) => parseNativeTransaction(entry));
  }

  private assertAddress(address: string): void {
    if (!this.isValidAddress(address)) {
      throw new Error('Adresse TRON Mainnet invalide.');
    }
  }

  private async postJson(
    network: MultiChainNetworkConfig,
    path: string,
    payload: Record<string, unknown>
  ): Promise<unknown> {
    const endpoints = uniqueEndpoints(network.rpcUrl, network.rpcFallbackUrls);
    return this.fetchFromEndpoints(endpoints, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload)
    });
  }

  private async getJson(baseUrl: string, path: string): Promise<unknown> {
    return this.fetchFromEndpoints([baseUrl], path, {
      method: 'GET',
      headers: { accept: 'application/json' }
    });
  }

  private async fetchFromEndpoints(
    endpoints: readonly string[],
    path: string,
    init: RequestInit
  ): Promise<unknown> {
    if (!endpoints.length) throw new Error('Fournisseur TRON non configuré.');
    let lastError: unknown;
    for (const endpoint of endpoints) {
      for (let attempt = 0; attempt < MAX_ATTEMPTS_PER_ENDPOINT; attempt += 1) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        try {
          const response = await this.request(
            `${endpoint.replace(/\/+$/, '')}${path}`,
            { ...init, signal: controller.signal }
          );
          if (!response.ok) {
            lastError = new Error(`Fournisseur TRON indisponible (HTTP ${response.status}).`);
            if (isRetryableStatus(response.status) && attempt === 0) {
              await waitBeforeRetry();
              continue;
            }
            break;
          }
          const payload: unknown = await response.json();
          return payload;
        } catch (error) {
          lastError = error;
          if (attempt === 0 && isRetryableNetworkError(error)) {
            await waitBeforeRetry();
            continue;
          }
          break;
        } finally {
          clearTimeout(timeout);
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error('Fournisseurs TRON indisponibles.');
  }
}

function parseNativeTransaction(
  value: unknown
): IndexedTransaction[] {
  if (!isRecord(value) || typeof value['txID'] !== 'string') return [];
  const contracts = isRecord(value['raw_data']) && Array.isArray(value['raw_data']['contract'])
    ? value['raw_data']['contract']
    : [];
  const transfer = contracts.find((contract) =>
    isRecord(contract) && contract['type'] === 'TransferContract'
  );
  if (!isRecord(transfer) || !isRecord(transfer['parameter']) ||
    !isRecord(transfer['parameter']['value'])) return [];
  const fields = transfer['parameter']['value'];
  const from = tronAddress(fields['owner_address']);
  const to = tronAddress(fields['to_address']);
  const amount = String(fields['amount'] ?? '');
  if (!from || !to || !/^\d+$/.test(amount)) return [];
  return [toIndexedTransaction(
    value,
    from,
    to,
    BigInt(amount),
    6,
    value['ret'] instanceof Array &&
      isRecord(value['ret'][0]) &&
      value['ret'][0]['contractRet'] === 'SUCCESS'
  )];
}

function parseTrc20Transaction(
  value: unknown,
  token: TokenConfig
): IndexedTransaction[] {
  if (
    !isRecord(value) ||
    typeof value['transaction_id'] !== 'string' ||
    typeof value['from'] !== 'string' ||
    typeof value['to'] !== 'string' ||
    !/^\d+$/.test(String(value['value'] ?? ''))
  ) return [];
  return [toIndexedTransaction(
    value,
    value['from'],
    value['to'],
    BigInt(String(value['value'])),
    token.decimals,
    true
  )];
}

function toIndexedTransaction(
  value: Record<string, unknown>,
  from: string,
  to: string,
  rawAmount: bigint,
  decimals: number,
  confirmed: boolean
): IndexedTransaction {
  const timestamp = Number(value['block_timestamp'] ?? 0);
  const blockNumber = Number(value['blockNumber'] ?? value['block_number'] ?? 0);
  return {
    hash: String(value['txID'] ?? value['transaction_id']),
    blockNumber: Number.isSafeInteger(blockNumber) && blockNumber >= 0 ? blockNumber : 0,
    transactionIndex: 0,
    from,
    to,
    valueWei: rawAmount.toString(),
    valueDgv: formatUnits(rawAmount, decimals),
    gasUsed: '0',
    effectiveGasPriceWei: '0',
    feeWei: '0',
    feeDgv: '0',
    status: confirmed ? 1 : 0,
    timestamp: Number.isFinite(timestamp) && timestamp > 0
      ? Math.floor(timestamp / 1000)
      : 0
  };
}

function tronAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (isTronAddress(value)) return value;
  try {
    return tronAddressFromHex(value);
  } catch {
    return null;
  }
}

function uniqueEndpoints(primary: string, fallback?: readonly string[]): string[] {
  return [...new Set([primary, ...(fallback ?? [])]
    .map((endpoint) => endpoint.trim())
    .filter(Boolean))];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isRetryableStatus(status: number): boolean {
  return status === 403 || status === 429 || status >= 500;
}

function isRetryableNetworkError(error: unknown): boolean {
  return error instanceof Error &&
    (error.name === 'AbortError' || /fetch|network|socket/i.test(error.message));
}

function waitBeforeRetry(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 200));
}
