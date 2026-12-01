import { formatUnits } from 'ethers';
import { ChainAdapter } from './chain-adapter';
import {
  MultiChainNetworkConfig,
  TokenConfig
} from '../models/network';

const SOLANA_BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS_PER_RPC = 2;
const MAX_CONCURRENT_RPC_REQUESTS = 2;
const SPL_TOKEN_PROGRAMS = new Set([
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFqQvaqf3ikJ1ZLz'
]);

export function isSolanaPublicKey(address: string): boolean {
  const value = address.trim();
  if (value.length < 32 || value.length > 44) return false;
  let decoded = 0n;
  for (const character of value) {
    const digit = SOLANA_BASE58.indexOf(character);
    if (digit < 0) return false;
    decoded = decoded * 58n + BigInt(digit);
  }
  let byteLength = 0;
  while (decoded > 0n) {
    byteLength += 1;
    decoded >>= 8n;
  }
  const leadingZeroBytes = [...value].findIndex((character) => character !== '1');
  return byteLength + (leadingZeroBytes < 0 ? value.length : leadingZeroBytes) === 32;
}

export class SolanaRpcAdapter implements ChainAdapter {
  private activeRpcRequests = 0;
  private readonly rpcWaiters: Array<() => void> = [];

  constructor(
    private readonly request: typeof fetch = globalThis.fetch.bind(globalThis)
  ) {}

  isValidAddress(address: string): boolean {
    return isSolanaPublicKey(address);
  }

  async getNativeBalance(
    network: MultiChainNetworkConfig,
    address: string
  ): Promise<string> {
    this.assertAddress(address);
    const result = await this.callRpc(network, 'getBalance', [
      address.trim(),
      { commitment: 'confirmed' }
    ]);
    if (!result || typeof result !== 'object' ||
      !isLamportValue((result as Record<string, unknown>)['value'])) {
      throw new Error('Réponse de solde Solana invalide.');
    }
    return formatUnits(
      BigInt((result as Record<string, unknown>)['value'] as string | number),
      network.nativeAsset.decimals
    );
  }

  async getTokenBalance(
    network: MultiChainNetworkConfig,
    address: string,
    token: TokenConfig
  ): Promise<string> {
    this.assertAddress(address);
    if (token.standard !== 'spl' || !isSolanaPublicKey(token.address)) {
      throw new Error(`Mint SPL invalide pour ${token.symbol}.`);
    }
    let result: unknown;
    let programFallbackUsed = false;
    try {
      result = await this.callRpc(network, 'getTokenAccountsByOwner', [
        address.trim(),
        { mint: token.address },
        { encoding: 'jsonParsed', commitment: 'confirmed' }
      ]);
    } catch (error) {
      if (!isSecondaryIndexFailure(error)) throw error;
      const mintAccount = await this.callRpc(network, 'getAccountInfo', [
        token.address,
        { encoding: 'base64', commitment: 'confirmed' }
      ]);
      const programId = getMintProgramId(mintAccount);
      if (!SPL_TOKEN_PROGRAMS.has(programId)) {
        throw new Error(`Le programme du mint ${token.symbol} n’est pas un programme SPL pris en charge.`);
      }
      result = await this.callRpc(network, 'getTokenAccountsByOwner', [
        address.trim(),
        { programId },
        { encoding: 'jsonParsed', commitment: 'confirmed' }
      ]);
      programFallbackUsed = true;
    }
    if (!isTokenAccountResult(
      result,
      token.address,
      token.decimals,
      programFallbackUsed
    )) {
      throw new Error(`Réponse de solde SPL invalide pour ${token.symbol}.`);
    }
    let total = 0n;
    for (const account of result.value) {
      if (account.account.data.parsed.info.mint === token.address) {
        total += BigInt(account.account.data.parsed.info.tokenAmount.amount);
      }
    }
    return formatUnits(total, token.decimals);
  }

  private assertAddress(address: string): void {
    if (!this.isValidAddress(address)) {
      throw new Error('Adresse Solana Mainnet-beta invalide.');
    }
  }

  private async callRpc(
    network: MultiChainNetworkConfig,
    method: string,
    params: unknown[]
  ): Promise<unknown> {
    await this.acquireRpcSlot();
    try {
      return await this.executeRpc(network, method, params);
    } finally {
      this.releaseRpcSlot();
    }
  }

  private async executeRpc(
    network: MultiChainNetworkConfig,
    method: string,
    params: unknown[]
  ): Promise<unknown> {
    const endpoints = [...new Set(
      [network.rpcUrl, ...(network.rpcFallbackUrls ?? [])]
        .map((url) => url.trim())
        .filter(Boolean)
    )];
    if (!endpoints.length) {
      throw new Error(`RPC non configuré pour ${network.name}.`);
    }
    let lastError: unknown;
    for (const endpoint of endpoints) {
      for (let attempt = 0; attempt < MAX_ATTEMPTS_PER_RPC; attempt += 1) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        let response: Response;
        let responseText: string;
        try {
          response = await this.request(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method,
              params
            }),
            signal: controller.signal
          });
          if (!response.ok) {
            lastError = new Error(`RPC Solana indisponible (HTTP ${response.status}).`);
            if (attempt === 0 && isRetryableHttpStatus(response.status)) {
              await waitBeforeRetry();
              continue;
            }
            break;
          }
          responseText = await response.text();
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

        let body: unknown;
        try {
          body = JSON.parse(responseText) as unknown;
        } catch {
          lastError = new Error('Réponse JSON-RPC Solana invalide.');
          break;
        }
        if (!isRpcResponse(body)) {
          lastError = new Error('Réponse JSON-RPC Solana invalide.');
          break;
        }
        if (body.error) {
          const error = new Error(`Erreur RPC Solana : ${body.error.message}`);
          if (isProviderFailure(body.error)) {
            lastError = error;
            if (attempt === 0) {
              await waitBeforeRetry();
              continue;
            }
            break;
          }
          throw error;
        }
        if (
          method === 'getBalance' &&
          body.result &&
          typeof body.result === 'object'
        ) {
          const rawLamports = responseText.match(/"value"\s*:\s*(\d+)/)?.[1];
          if (rawLamports) {
            return {
              ...(body.result as Record<string, unknown>),
              value: rawLamports
            };
          }
        }
        return body.result;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error('RPC Solana indisponible auprès des fournisseurs configurés.');
  }

  private async acquireRpcSlot(): Promise<void> {
    if (this.activeRpcRequests >= MAX_CONCURRENT_RPC_REQUESTS) {
      await new Promise<void>((resolve) => this.rpcWaiters.push(resolve));
    }
    this.activeRpcRequests += 1;
  }

  private releaseRpcSlot(): void {
    this.activeRpcRequests -= 1;
    this.rpcWaiters.shift()?.();
  }
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 400 || status === 403 || status === 429 || status >= 500;
}

function isRetryableNetworkError(error: unknown): boolean {
  return error instanceof Error &&
    (error.name === 'AbortError' || /fetch|network|socket/i.test(error.message));
}

function waitBeforeRetry(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 150));
}

function isProviderFailure(error: { code?: number; message: string }): boolean {
  return error.code === -32005 ||
    error.code === -32029 ||
    /personal token|rate limit|too many requests|temporarily unavailable|method not found|excluded from account secondary indexes/i
      .test(error.message);
}

function isSecondaryIndexFailure(error: unknown): boolean {
  return error instanceof Error &&
    /excluded from account secondary indexes/i.test(error.message);
}

function getMintProgramId(value: unknown): string {
  if (!value || typeof value !== 'object') {
    throw new Error('Réponse de compte mint Solana invalide.');
  }
  const accountInfo = (value as Record<string, unknown>)['value'];
  if (!accountInfo || typeof accountInfo !== 'object') {
    throw new Error('Le mint demandé est introuvable sur Solana Mainnet.');
  }
  const owner = (accountInfo as Record<string, unknown>)['owner'];
  if (typeof owner !== 'string') {
    throw new Error('Le programme propriétaire du mint est absent de la réponse RPC.');
  }
  return owner;
}

function isRpcResponse(value: unknown): value is {
  result?: unknown;
  error?: { code?: number; message: string };
} {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (!candidate['error'] ||
    (typeof candidate['error'] === 'object' &&
      typeof (candidate['error'] as Record<string, unknown>)['message'] === 'string' &&
      (typeof (candidate['error'] as Record<string, unknown>)['code'] === 'number' ||
        !('code' in (candidate['error'] as Record<string, unknown>))))) &&
    ('result' in candidate || 'error' in candidate);
}

function isLamportValue(value: unknown): value is string | number {
  return typeof value === 'string'
    ? /^\d+$/.test(value)
    : Number.isSafeInteger(value) && Number(value) >= 0;
}

function isTokenAccountResult(
  value: unknown,
  expectedMint: string,
  expectedDecimals: number,
  allowOtherMints: boolean
): value is {
  value: Array<{
    account: {
      data: {
        parsed: {
          info: {
            mint: string;
            tokenAmount: {
              amount: string;
              decimals: number;
            };
          };
        };
      };
    };
  }>;
} {
  if (!value || typeof value !== 'object' || !Array.isArray((value as Record<string, unknown>)['value'])) {
    return false;
  }
  return ((value as { value: unknown[] }).value).every((item) => {
    if (!item || typeof item !== 'object') return false;
    const account = (item as Record<string, unknown>)['account'];
    if (!account || typeof account !== 'object') return false;
    const data = (account as Record<string, unknown>)['data'];
    if (!data || typeof data !== 'object') return false;
    const parsed = (data as Record<string, unknown>)['parsed'];
    if (!parsed || typeof parsed !== 'object') return false;
    const info = (parsed as Record<string, unknown>)['info'];
    if (!info || typeof info !== 'object') return false;
    const mint = (info as Record<string, unknown>)['mint'];
    if (typeof mint !== 'string' ||
      (!allowOtherMints && mint !== expectedMint)) return false;
    const tokenAmount = (info as Record<string, unknown>)['tokenAmount'];
    const decimals = tokenAmount && typeof tokenAmount === 'object'
      ? (tokenAmount as Record<string, unknown>)['decimals']
      : null;
    return !!tokenAmount &&
      typeof tokenAmount === 'object' &&
      /^\d+$/.test(String((tokenAmount as Record<string, unknown>)['amount'])) &&
      Number.isInteger(decimals) &&
      Number(decimals) >= 0 &&
      (mint !== expectedMint || Number(decimals) === expectedDecimals);
  });
}
