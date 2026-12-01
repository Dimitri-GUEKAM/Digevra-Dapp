import { isDevMode } from '@angular/core';
import { DIGEVRA_DEV_RPC_PROXY_PATH, NETWORKS } from '../../network-config';
import {
  MultiChainNetworkConfig,
  MultiChainNetworkId
} from '../models/network';

const noTokens = Object.freeze([]);

function digevraRpcUrl(): string {
  const configuredUrl = NETWORKS['digevra-local'].rpcUrl.trim();
  if (!isDevMode()) return configuredUrl;

  if (typeof window === 'undefined') return DIGEVRA_DEV_RPC_PROXY_PATH;
  return new URL(DIGEVRA_DEV_RPC_PROXY_PATH, window.location.origin).toString();
}

export const MULTICHAIN_NETWORKS: readonly MultiChainNetworkConfig[] = [
  {
    id: 'arbitrum',
    name: 'Arbitrum',
    adapter: 'evm-rpc',
    addressType: 'evm',
    chainId: 42161,
    networkName: 'Arbitrum One',
    nativeAsset: { name: 'Ether', symbol: 'ETH', decimals: 18, logoText: 'Ξ', logoColor: '#28a0f0' },
    rpcUrl: 'https://arb1.arbitrum.io/rpc',
    rpcFallbackUrls: ['https://arbitrum-one-rpc.publicnode.com'],
    explorerUrl: 'https://arbiscan.io/address/',
    tokens: noTokens
  },
  {
    id: 'base',
    name: 'Base',
    adapter: 'evm-rpc',
    addressType: 'evm',
    chainId: 8453,
    networkName: 'Base',
    nativeAsset: { name: 'Ether', symbol: 'ETH', decimals: 18, logoText: 'Ξ', logoColor: '#1652f0' },
    rpcUrl: 'https://mainnet.base.org',
    explorerUrl: 'https://basescan.org/address/',
    tokens: noTokens
  },
  {
    id: 'optimism',
    name: 'Optimism',
    adapter: 'evm-rpc',
    addressType: 'evm',
    chainId: 10,
    networkName: 'Optimism',
    nativeAsset: { name: 'Ether', symbol: 'ETH', decimals: 18, logoText: 'Ξ', logoColor: '#ff0420' },
    rpcUrl: 'https://mainnet.optimism.io',
    explorerUrl: 'https://optimistic.etherscan.io/address/',
    tokens: noTokens
  },
  {
    id: 'polygon',
    name: 'Polygon',
    adapter: 'evm-rpc',
    addressType: 'evm',
    chainId: 137,
    networkName: 'Polygon Mainnet',
    nativeAsset: {
      name: 'Polygon',
      symbol: 'POL',
      decimals: 18,
      logoText: 'POL',
      logoColor: '#8247e5'
    },
    rpcUrl: 'https://polygon-bor-rpc.publicnode.com',
    explorerUrl: 'https://polygonscan.com/address/',
    tokens: noTokens
  },
  {
    id: 'bitcoin',
    name: 'Bitcoin',
    adapter: 'bitcoin-api',
    addressType: 'bitcoin',
    networkName: 'Bitcoin Mainnet',
    nativeAsset: {
      name: 'Bitcoin',
      symbol: 'BTC',
      decimals: 8,
      logoText: '₿',
      logoColor: '#f7931a'
    },
    rpcUrl: '',
    apiUrl: 'https://mempool.space/api',
    explorerUrl: 'https://mempool.space/address/',
    tokens: noTokens
  },
  {
    id: 'ethereum',
    name: 'Ethereum',
    adapter: 'evm-rpc',
    addressType: 'evm',
    chainId: 1,
    networkName: 'Ethereum Mainnet',
    nativeAsset: {
      name: 'Ether',
      symbol: 'ETH',
      decimals: 18,
      logoText: 'Ξ',
      logoColor: '#8295f5'
    },
    rpcUrl: 'https://ethereum-rpc.publicnode.com',
    explorerUrl: 'https://etherscan.io/address/',
    tokens: noTokens
  },
  {
    id: 'solana',
    name: 'Solana',
    adapter: 'solana-rpc',
    addressType: 'solana',
    networkName: 'Solana Mainnet-beta',
    nativeAsset: {
      name: 'Solana',
      symbol: 'SOL',
      decimals: 9,
      logoText: '◎',
      logoColor: '#8b5cf6'
    },
    rpcUrl: 'https://solana.api.pocket.network',
    rpcFallbackUrls: ['https://solana-rpc.publicnode.com'],
    explorerUrl: 'https://explorer.solana.com/address/',
    tokens: noTokens
  },
  {
    id: 'tron',
    name: 'TRON',
    adapter: 'tron-api',
    addressType: 'tron',
    networkName: 'TRON Mainnet',
    nativeAsset: {
      name: 'TRON',
      symbol: 'TRX',
      decimals: 6,
      logoText: 'TRX',
      logoColor: '#eb0029'
    },
    rpcUrl: 'https://tron-rpc.publicnode.com',
    rpcFallbackUrls: ['https://api.trongrid.io'],
    apiUrl: 'https://tron-rpc.publicnode.com',
    historyApiUrl: 'https://api.trongrid.io',
    explorerUrl: 'https://tronscan.org/#/address/',
    tokens: noTokens
  },
  {
    id: 'bnb-smart-chain',
    name: 'BNB Smart Chain',
    adapter: 'evm-rpc',
    addressType: 'evm',
    chainId: 56,
    networkName: 'BNB Smart Chain Mainnet',
    nativeAsset: {
      name: 'BNB',
      symbol: 'BNB',
      decimals: 18,
      logoText: 'BNB',
      logoColor: '#f0b90b'
    },
    rpcUrl: 'https://bsc-rpc.publicnode.com',
    explorerUrl: 'https://bscscan.com/address/',
    tokens: noTokens
  },
  {
    id: 'digevra',
    name: 'DIGEVRA',
    adapter: 'evm-rpc',
    addressType: 'evm',
    chainId: 20261019,
    networkName: 'DIGEVRA Chain',
    nativeAsset: {
      name: 'DIGEVRA',
      symbol: 'DGV',
      decimals: 18,
      logoText: 'DGV',
      logoColor: '#a76bea',
      logoUrl: 'digevra-mark.png'
    },
    rpcUrl: digevraRpcUrl(),
    explorerUrl: NETWORKS['digevra-local'].explorerUrl ?? '',
    genesisHash: NETWORKS['digevra-local'].genesisHash,
    tokens: noTokens
  }
];

export const MULTICHAIN_NETWORK_BY_ID: Readonly<
  Record<MultiChainNetworkId, MultiChainNetworkConfig>
> = Object.freeze(
  Object.fromEntries(
    MULTICHAIN_NETWORKS.map((network) => [network.id, network])
  ) as Record<MultiChainNetworkId, MultiChainNetworkConfig>
);
