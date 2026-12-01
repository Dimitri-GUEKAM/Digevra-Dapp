import { Injectable } from '@angular/core';
import type { CryptoAssetVariant } from '../models/asset';
import type {
  EvmBroadcastResult,
  EvmReconfirmationRequired,
  PreparedEvmTransfer
} from '../adapters/evm-transaction.adapter';
import type { Wallet, HDNodeWallet } from 'ethers';

export type TransactionPreparation =
  | {
      state: 'ready';
      network: string;
      symbol: string;
      recipient: string;
      amount: string;
      feeEstimate: string;
      nativeFeeSymbol: string;
      broadcastEnabled: boolean;
    }
  | {
      state: 'blocked';
      network: string;
      symbol: string;
      reason: string;
    };

@Injectable({ providedIn: 'root' })
export class TransactionEngineService {
  private evmTransactions:
    Promise<import('../adapters/evm-transaction.adapter').EvmTransactionAdapter> | null = null;

  prepare(asset: CryptoAssetVariant, recipient: string, amount: string): TransactionPreparation {
    const network = asset.networkName;
    const symbol = asset.symbol;
    if (!recipient.trim()) {
      return { state: 'blocked', network, symbol, reason: 'Saisissez une adresse destinataire valide.' };
    }
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      return { state: 'blocked', network, symbol, reason: 'Saisissez un montant supérieur à zéro.' };
    }

    return {
      state: 'blocked',
      network,
      symbol,
      reason: asset.networkId === 'bitcoin'
        ? 'Envoi BTC indisponible : la signature locale, la sélection des UTXO et le calcul des frais ne sont pas encore intégrés.'
        : asset.networkId === 'solana'
          ? 'Envoi SOL/SPL indisponible : la signature Ed25519 et le calcul des frais ne sont pas encore intégrés.'
          : asset.networkId === 'tron'
            ? 'Envoi TRX/TRC-20 indisponible : la préparation, le calcul des frais et la signature locale TRON ne sont pas encore intégrés.'
            : 'Le moteur transactionnel EVM nécessite une préparation RPC réelle avant toute signature.'
    };
  }

  prepareEvm(
    asset: CryptoAssetVariant,
    sender: string,
    recipient: string,
    amount: string
  ): Promise<PreparedEvmTransfer> {
    if (!['ethereum', 'bnb-smart-chain', 'arbitrum', 'base', 'optimism', 'polygon', 'digevra']
      .includes(asset.networkId)) {
      throw new Error(`Le réseau ${asset.networkName} ne relève pas de l’adaptateur EVM.`);
    }
    return this.loadEvmAdapter().then((adapter) =>
      adapter.prepare(asset, sender, recipient, amount)
    );
  }

  signAndBroadcastEvm(
    prepared: PreparedEvmTransfer,
    asset: CryptoAssetVariant,
    signer: Wallet | HDNodeWallet,
    beforeBroadcast?: (hash: string) => void,
    onBroadcast?: (hash: string) => void
  ): Promise<EvmBroadcastResult | EvmReconfirmationRequired> {
    return this.loadEvmAdapter().then((adapter) => adapter.signAndBroadcast(
      prepared,
      asset,
      signer,
      beforeBroadcast,
      onBroadcast
    ));
  }

  getEvmConfirmation(
    prepared: Pick<PreparedEvmTransfer, 'networkId' | 'chainId'>,
    hash: string
  ): Promise<EvmBroadcastResult> {
    return this.loadEvmAdapter().then((adapter) =>
      adapter.getConfirmation(prepared, hash)
    );
  }

  private loadEvmAdapter():
    Promise<import('../adapters/evm-transaction.adapter').EvmTransactionAdapter> {
    if (!this.evmTransactions) {
      this.evmTransactions = import('../adapters/evm-transaction.adapter')
        .then(({ EvmTransactionAdapter }) => new EvmTransactionAdapter());
    }
    return this.evmTransactions;
  }
}
