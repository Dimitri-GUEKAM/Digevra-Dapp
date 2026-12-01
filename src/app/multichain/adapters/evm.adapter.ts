import { Contract, formatUnits, getAddress, isAddress, JsonRpcProvider } from 'ethers';
import { ChainAdapter } from './chain-adapter';
import {
  MultiChainNetworkConfig,
  TokenConfig
} from '../models/network';

const ERC20_ABI = [
  'function balanceOf(address account) view returns (uint256)'
];
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 2;

export class EvmChainAdapter implements ChainAdapter {
  constructor(
    private readonly createProvider: (url: string) => JsonRpcProvider =
      (url) => new JsonRpcProvider(url)
  ) {}

  isValidAddress(address: string): boolean {
    return isAddress(address.trim());
  }

  async getNativeBalance(
    network: MultiChainNetworkConfig,
    address: string
  ): Promise<string> {
    this.assertAddress(address);
    this.assertRpc(network);

    return this.withProvider(network, async (provider) => {
      await this.assertExpectedNetwork(provider, network);
      if (network.genesisHash) {
        const genesis = await provider.getBlock(0);
        if (
          !genesis?.hash ||
          genesis.hash.toLowerCase() !== network.genesisHash.toLowerCase()
        ) {
          throw new Error('Hash genesis DIGEVRA inattendu.');
        }
      }

      const balance = await provider.getBalance(address.trim());
      return formatUnits(balance, network.nativeAsset.decimals);
    });
  }

  async getTokenBalance(
    network: MultiChainNetworkConfig,
    address: string,
    token: TokenConfig
  ): Promise<string> {
    this.assertAddress(address);
    let contractAddress: string;
    try {
      contractAddress = getAddress(token.address.trim().toLowerCase());
    } catch {
      throw new Error(`Adresse du contrat ${token.symbol} invalide.`);
    }
    this.assertRpc(network);

    return this.withProvider(network, async (provider) => {
      await this.assertExpectedNetwork(provider, network);
      const contract = new Contract(contractAddress, ERC20_ABI, provider);
      const amount = await contract['balanceOf'](address.trim()) as bigint;
      return formatUnits(amount, token.decimals);
    });
  }

  private async withProvider<T>(
    network: MultiChainNetworkConfig,
    operation: (provider: JsonRpcProvider) => Promise<T>
  ): Promise<T> {
    const endpoints = [...new Set(
      [network.rpcUrl, ...(network.rpcFallbackUrls ?? [])]
        .map((url) => url.trim())
        .filter(Boolean)
    )];
    let lastError: unknown;
    for (const endpoint of endpoints) {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const provider = this.createProvider(endpoint);
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            operation(provider),
            new Promise<never>((_, reject) => {
              timeout = setTimeout(
                () => reject(new Error(`Délai dépassé pour le RPC ${network.name}.`)),
                REQUEST_TIMEOUT_MS
              );
            })
          ]);
        } catch (error) {
          lastError = error;
          if (!isTransientRpcError(error)) throw error;
        }
        finally {
          if (timeout) clearTimeout(timeout);
          provider.destroy();
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(`RPC indisponible pour ${network.name}.`);
  }

  private async assertExpectedNetwork(
    provider: JsonRpcProvider,
    network: MultiChainNetworkConfig
  ): Promise<void> {
    const actualNetwork = await provider.getNetwork();
    if (actualNetwork.chainId !== BigInt(network.chainId ?? -1)) {
      throw new Error(
        `Chain ID inattendu : reçu ${actualNetwork.chainId}, attendu ${network.chainId}.`
      );
    }
  }

  private assertAddress(address: string): void {
    if (!isAddress(address.trim())) {
      throw new Error('Adresse EVM invalide.');
    }
  }

  private assertRpc(network: MultiChainNetworkConfig): void {
    if (!network.rpcUrl.trim()) {
      throw new Error(`RPC non configuré pour ${network.name}.`);
    }
  }
}

function isTransientRpcError(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  return /délai|timeout|timed out|network|fetch|socket|server response|temporar|429|502|503|504/.test(message);
}
