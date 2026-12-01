import {
  MultiChainNetworkConfig,
  TokenConfig
} from '../models/network';
import type { IndexedTransaction } from '../../indexer.service';

export interface ChainAdapter {
  isValidAddress(address: string): boolean;
  getNativeBalance(
    network: MultiChainNetworkConfig,
    address: string
  ): Promise<string>;
  getTokenBalance?(
    network: MultiChainNetworkConfig,
    address: string,
    token: TokenConfig
  ): Promise<string>;
  getTransactions?(
    network: MultiChainNetworkConfig,
    address: string,
    token?: TokenConfig
  ): Promise<IndexedTransaction[]>;
}
