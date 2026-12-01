export interface CryptoAssetVariant {
  id: string;
  networkId: 'digevra' | 'bitcoin' | 'ethereum' | 'arbitrum' | 'base' | 'optimism' | 'bnb-smart-chain' | 'solana' | 'tron' | 'polygon';
  symbol: string;
  name: string;
  networkName: string;
  coingeckoId: string | null;
  contractAddress: string | null;
  decimals: number;
  standard: 'native' | 'erc20' | 'bep20' | 'trc20' | 'spl';
  logoUrl: string;
  enabled: boolean;
}

export interface MarketSnapshot {
  usd: number | null;
  change24h: number | null;
  updatedAt?: number;
  stale?: boolean;
}
