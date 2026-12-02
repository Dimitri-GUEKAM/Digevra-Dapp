import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, isDevMode, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { IndexerService, IndexedTransaction } from '../../indexer.service';
import { NETWORKS } from '../../network-config';
import { NetworkService } from '../../network.service';
import {
  MultiChainNetworkId,
  TokenConfig
} from '../models/network';
import type { CryptoAssetVariant, MarketSnapshot } from '../models/asset';
import { CRYPTO_ASSETS } from '../config/assets';
import { MultiChainService } from '../services/multichain.service';
import { MarketService } from '../services/market.service';
import { CryptoAssetActionsService } from '../services/crypto-asset-actions.service';
import { TransactionEngineService } from '../services/transaction-engine.service';
import { AssetStateService } from '../services/asset-state.service';
import { ActiveWalletStateService } from '../services/active-wallet-state.service';
import { MULTICHAIN_NETWORK_BY_ID } from '../config/networks';
import {
  readExternalTransaction,
  type TrackedExternalTransaction
} from '../../external-transaction-tracking';
import {
  SnapshotService,
  toIndexedTransactions
} from '../../snapshot.service';
import type { DigevraSnapshot } from '../../snapshot.service';

interface BitcoinTransactionSummary {
  txid: string;
  status: {
    confirmed: boolean;
    block_height?: number;
    block_time?: number;
  };
  vin: Array<{ prevout?: { scriptpubkey_address?: string; value?: number } }>;
  vout: Array<{ scriptpubkey_address?: string; value: number }>;
}

interface PublicAccountRecord {
  walletId: string;
  networkId: string;
  address: string;
  canSign?: boolean;
}

const NETWORK_IDS: readonly MultiChainNetworkId[] = [
  'bitcoin',
  'ethereum',
  'solana',
  'bnb-smart-chain',
  'digevra',
  'polygon',
  'arbitrum',
  'base',
  'optimism',
  'tron'
];

@Component({
  selector: 'app-crypto-asset-page',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './crypto-asset-page.component.html',
  styleUrl: './crypto-asset-page.component.css'
})
export class CryptoAssetPageComponent implements OnInit, OnDestroy {
  asset: CryptoAssetVariant | null = null;
  address: string | null = null;
  balance: string | null = null;
  balanceState: 'loading' | 'available' | 'unavailable' | 'error' = 'loading';
  balanceMessage = '';
  market: MarketSnapshot | null = null;
  marketError = '';
  transactions: IndexedTransaction[] = [];
  trackedEvmTransaction: TrackedExternalTransaction | null = null;
  transactionsMessage = '';
  receiveAddressVisible = false;
  receiveQrDataUrl = '';
  message = '';
  private routeSubscription: Subscription | null = null;
  private balanceSubscription: Subscription | null = null;
  private requestSequence = 0;
  private digevraSnapshotRequest: Promise<DigevraSnapshot | null> | null = null;
  private digevraSnapshotAddress: string | null = null;
  selectedWalletCanSign = false;

  constructor(
    private readonly cdr: ChangeDetectorRef,
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly multiChain: MultiChainService,
    private readonly networkService: NetworkService,
    private readonly activeWallet: ActiveWalletStateService,
    private readonly marketService: MarketService,
    private readonly indexer: IndexerService,
    private readonly actions: CryptoAssetActionsService,
    private readonly transactionEngine: TransactionEngineService,
    private readonly assetState: AssetStateService,
    private readonly snapshots: SnapshotService
  ) {}

  ngOnInit(): void {
    this.routeSubscription = this.route.paramMap.subscribe((params) => {
      const networkId = params.get('network');
      const assetId = params.get('assetId');
      this.asset = CRYPTO_ASSETS.find((item) =>
        item.networkId === networkId && item.id === assetId
      ) ?? null;
      this.requestSequence += 1;
      this.balanceSubscription?.unsubscribe();
      this.balance = null;
      this.balanceState = 'loading';
      this.balanceMessage = '';
      this.market = null;
      this.marketError = '';
      this.transactions = [];
      this.trackedEvmTransaction = null;
      this.transactionsMessage = '';
      this.receiveAddressVisible = false;
      if (!this.asset) {
        this.balanceState = 'unavailable';
        this.balanceMessage = 'Actif introuvable.';
        return;
      }
      const requestId = this.requestSequence;
      const walletId = this.currentWalletId();
      this.balanceSubscription = this.assetState
        .watchBalance(walletId, this.asset.id)
        .subscribe((cached) => {
          if (requestId !== this.requestSequence || !cached) return;
          if (cached.state === 'confirmed') {
            this.balance = cached.balance;
            this.balanceState = 'available';
            this.balanceMessage = '';
          } else if (cached.state === 'stale') {
            this.balance = cached.balance;
            this.balanceState = 'available';
            this.balanceMessage = cached.message ??
              'Dernier solde vérifié affiché; actualisation réseau indisponible.';
          } else if (cached.state === 'unavailable' && this.balance === null) {
            this.balanceState = 'unavailable';
            this.balanceMessage = 'Les données du solde sont temporairement indisponibles.';
            if (cached.message) this.logNetworkError(`Solde ${this.asset?.symbol ?? 'actif'}`, cached.message);
          }
          this.cdr.detectChanges();
        });
      void this.loadAsset(this.asset, this.requestSequence);
    });
  }

  ngOnDestroy(): void {
    this.requestSequence += 1;
    this.routeSubscription?.unsubscribe();
    this.balanceSubscription?.unsubscribe();
  }

  get priceLabel(): string {
    if (this.asset?.id === 'dgv-digevra') {
      return `≈ $${this.formatUsd(this.digevraRate)} · taux indicatif, pas un prix de marché`;
    }
    return this.market?.usd === null || this.market?.usd === undefined
      ? 'Cours en attente'
      : `${this.market.stale ? 'Dernier cours enregistré : ≈ ' : 'Prix actuel : '}$${this.formatUsd(this.market.usd)}`;
  }

  get changeLabel(): string {
    const change = this.market?.change24h;
    if (change === null || change === undefined || !Number.isFinite(change)) {
      return 'Variation 24 h indisponible';
    }
    const value = new Intl.NumberFormat('fr-FR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
      signDisplay: change > 0 ? 'always' : 'auto'
    }).format(change);
    return `${value} % sur 24 h`;
  }

  get changeTone(): 'positive' | 'negative' | 'neutral' {
    const change = this.market?.change24h;
    if (change === null || change === undefined || !Number.isFinite(change) || change === 0) {
      return 'neutral';
    }
    return change > 0 ? 'positive' : 'negative';
  }

  get balanceDisplay(): string {
    if (this.balance === null) return this.balanceState === 'loading'
      ? 'Vérification en cours…'
      : this.balanceState === 'available'
        ? '0'
        : 'Position non suivie';
    const amount = Number(this.balance);
    return Number.isFinite(amount)
      ? new Intl.NumberFormat('fr-FR', {
          minimumFractionDigits: amount === 0 || this.asset?.id === 'dgv-digevra' ? 2 : 0,
          maximumFractionDigits: 6
        }).format(amount)
      : 'Position non vérifiée';
  }

  get usdBalance(): string | null {
    if (this.balance === null) {
      return this.balanceState === 'available' ? '≈ $0.00' : null;
    }
    const amount = Number(this.balance);
    if (Number.isFinite(amount) && amount === 0) return '≈ $0.00';
    const price = this.asset?.id === 'dgv-digevra'
      ? globalThis.DIGEVRA_CONFIG?.dgvUsdIndicativeRate
      : this.market?.usd;
    if (typeof price !== 'number' || !Number.isFinite(price) || !Number.isFinite(amount)) {
      return null;
    }
    return `≈ $${this.formatUsd(amount * price)}`;
  }

  get canSend(): boolean {
    if (!this.asset) return false;
    if (this.asset.id === 'dgv-digevra') return this.selectedWalletCanSign;
    return this.selectedWalletCanSign &&
      ['ethereum', 'bnb-smart-chain', 'arbitrum', 'polygon'].includes(this.asset.networkId) &&
      ['native', 'erc20', 'bep20'].includes(this.asset.standard);
  }

  async refreshBalance(): Promise<void> {
    if (!this.asset) return;
    await this.loadBalance(this.asset, this.requestSequence);
  }

  async showReceiveAddress(): Promise<void> {
    if (!this.address) {
      this.message = 'Adresse de réception indisponible pour ce réseau.';
      this.cdr.detectChanges();
      return;
    }
    this.receiveAddressVisible = !this.receiveAddressVisible;
    if (!this.receiveAddressVisible) {
      this.cdr.detectChanges();
      return;
    }
    this.cdr.detectChanges();
    try {
      const QRCode = await import('qrcode');
      this.receiveQrDataUrl = await QRCode.default.toDataURL(this.address, {
        width: 220,
        margin: 2
      });
    } catch {
      this.receiveQrDataUrl = '';
      this.message = 'Impossible de générer le QR code pour cette adresse.';
    } finally {
      this.cdr.detectChanges();
    }
  }

  async copyReceiveAddress(): Promise<void> {
    if (!this.address) {
      this.message = 'Adresse de réception indisponible pour ce réseau.';
      return;
    }
    try {
      await navigator.clipboard.writeText(this.address);
      this.message = 'Adresse de réception copiée.';
    } catch {
      this.message = 'Impossible de copier l’adresse sur cet appareil.';
    }
  }

  async send(): Promise<void> {
    if (!this.asset) {
      this.message = 'Sélectionnez un actif avant d’ouvrir l’envoi.';
      return;
    }
    const asset = this.asset;
    await this.router.navigateByUrl('/');
    this.actions.requestSend(asset);
  }

  private async loadAsset(asset: CryptoAssetVariant, requestId: number): Promise<void> {
    try {
      this.address = this.resolveAddress(asset);
      this.selectedWalletCanSign = this.resolveCanSign(asset);
    } catch (error) {
      this.balanceState = 'error';
      this.balanceMessage = this.networkError(
        'Chargement des comptes publics',
        error,
        'Impossible de charger les comptes publics enregistrés.'
      );
      return;
    }
    const requests: Promise<void>[] = [this.loadBalance(asset, requestId)];
    if (asset.coingeckoId) {
      requests.push(this.loadMarket(asset, requestId));
    } else {
      this.market = null;
      const rate = globalThis.DIGEVRA_CONFIG?.dgvUsdIndicativeRate;
      this.market = {
        usd: typeof rate === 'number' && Number.isFinite(rate) && rate > 0
          ? rate
          : 0.25,
        change24h: null
      };
    }
    if (asset.id === 'dgv-digevra') {
      requests.push(this.loadDigevraTransactions(asset, requestId));
    } else if (asset.id === 'btc-bitcoin') {
      requests.push(this.loadBitcoinTransactions(asset, requestId));
    } else if (asset.networkId === 'tron') {
      requests.push(this.loadTronTransactions(asset, requestId));
    } else if (MULTICHAIN_NETWORK_BY_ID[asset.networkId].adapter === 'evm-rpc') {
      requests.push(this.loadTrackedEvmTransaction(asset, requestId));
    } else {
      this.transactionsMessage = 'L’historique de transactions n’est pas encore intégré pour cet actif.';
    }
    await Promise.all(requests);
  }

  private async loadTrackedEvmTransaction(
    asset: CryptoAssetVariant,
    requestId: number
  ): Promise<void> {
    const network = MULTICHAIN_NETWORK_BY_ID[asset.networkId];
    if (!this.address || !network.chainId) {
      this.transactionsMessage = 'Adresse ou réseau EVM indisponible pour le suivi local.';
      return;
    }
    try {
      const tracked = readExternalTransaction(
        localStorage,
        asset.networkId,
        network.chainId,
        this.address
      );
      if (requestId !== this.requestSequence) return;
      this.trackedEvmTransaction = tracked?.assetId === asset.id ? tracked : null;
      this.transactionsMessage = tracked?.assetId === asset.id
        ? 'Dernière transaction envoyée depuis ce portefeuille; l’historique EVM complet n’est pas intégré.'
        : 'Aucune transaction locale suivie pour cet actif; l’historique EVM complet n’est pas intégré.';
    } catch (error) {
      if (requestId !== this.requestSequence) return;
      this.transactionsMessage = this.networkError(
        `Suivi local ${asset.networkName}`,
        error,
        'Le suivi local de cette transaction est temporairement illisible.'
      );
    }
    this.cdr.detectChanges();
  }

  trackedEvmExplorerUrl(transaction: TrackedExternalTransaction): string | null {
    const explorerUrls: Partial<Record<MultiChainNetworkId, string>> = {
      ethereum: 'https://etherscan.io/tx/',
      'bnb-smart-chain': 'https://bscscan.com/tx/',
      arbitrum: 'https://arbiscan.io/tx/',
      base: 'https://basescan.org/tx/',
      optimism: 'https://optimistic.etherscan.io/tx/',
      polygon: 'https://polygonscan.com/tx/',
      digevra: `${NETWORKS['digevra-local'].explorerUrl ?? ''}#/transaction/`
    };
    const base = explorerUrls[transaction.networkId];
    return base ? `${base}${transaction.hash}` : null;
  }

  private async loadMarket(asset: CryptoAssetVariant, requestId: number): Promise<void> {
    if (!asset.coingeckoId) return;
    this.marketError = '';
    try {
      const result = await this.marketService.getSnapshots([asset.coingeckoId]);
      if (requestId === this.requestSequence) {
        this.market = result[asset.coingeckoId] ?? null;
        this.cdr.detectChanges();
      }
    } catch (error) {
      if (requestId === this.requestSequence) {
        this.marketError = this.networkError(
          `Cours de marché ${asset.symbol}`,
          error,
          'Cours de marché temporairement indisponible.'
        );
        this.market = null;
        this.cdr.detectChanges();
      }
    }
  }

  private async loadBalance(asset: CryptoAssetVariant, requestId: number): Promise<void> {
    this.balanceState = 'loading';
    const selectedWalletId = this.currentWalletId();
    const cached = this.assetState.getBalance(selectedWalletId, asset.id);
    this.balanceMessage = '';
    if (cached?.state === 'confirmed') {
      this.balance = cached.balance;
      this.balanceState = 'available';
    } else if (cached?.state === 'unavailable' && this.balance === null) {
      this.balanceState = 'unavailable';
      this.balanceMessage = cached.message?.replace(
        /^Solde indisponible\b/i,
        'Position non suivie'
      ) ?? 'Position non suivie.';
    }
    this.assetState.setBalance({
      assetId: asset.id,
      walletId: selectedWalletId,
      networkId: asset.networkId,
      balance: cached?.balance ?? '',
      state: 'loading',
      updatedAt: Date.now()
    });
    const networkId = this.supportedNetworkId(asset.networkId);
    if (!networkId) {
      this.balanceState = 'unavailable';
      this.balanceMessage = 'Aucun fournisseur de solde n’est configuré pour ce réseau.';
      this.storeUnavailableBalance(asset, selectedWalletId, this.balanceMessage, requestId);
      this.cdr.detectChanges();
      return;
    }
    const address = this.address ?? this.resolveAddress(asset);
    this.address = address;
    if (!address) {
      this.balanceState = 'unavailable';
      this.balanceMessage = 'Aucune adresse compatible n’est enregistrée pour ce réseau.';
      this.storeUnavailableBalance(asset, selectedWalletId, this.balanceMessage, requestId);
      this.cdr.detectChanges();
      return;
    }
    if (!this.multiChain.hasBalanceEndpoint(networkId)) {
      if (await this.applyPublicDigevraBalance(asset, address, selectedWalletId, requestId)) {
        return;
      }
      this.balanceState = 'unavailable';
      this.balanceMessage = 'Le fournisseur de données de ce réseau est indisponible.';
      this.storeUnavailableBalance(asset, selectedWalletId, this.balanceMessage, requestId);
      this.cdr.detectChanges();
      return;
    }
    try {
      let value: string;
      if (asset.id === 'dgv-digevra') {
        const connection = await this.networkService.connect(NETWORKS['digevra-local']);
        try {
          if (requestId !== this.requestSequence) return;
          value = await this.networkService.getNativeBalance(
            connection.provider,
            address
          );
        } finally {
          this.networkService.destroy(connection.provider);
        }
      } else {
        value = asset.standard === 'native'
          ? await this.multiChain.getNativeBalance(networkId, address)
          : await this.multiChain.getTokenBalance(networkId, address, this.tokenConfig(asset));
      }
      if (requestId !== this.requestSequence) return;
      this.balance = value;
      this.balanceState = 'available';
      this.balanceMessage = '';
      this.assetState.setBalance({
        assetId: asset.id,
        walletId: selectedWalletId,
        networkId: asset.networkId,
        balance: value,
        state: 'confirmed',
        updatedAt: Date.now()
      });
      this.cdr.detectChanges();
    } catch (error) {
      if (requestId !== this.requestSequence) return;
      if (await this.applyPublicDigevraBalance(asset, address, selectedWalletId, requestId)) {
        return;
      }
      const cachedBalance = this.assetState.getBalance(selectedWalletId, asset.id);
      this.balance = cachedBalance?.balance || null;
      this.balanceState = cachedBalance?.balance ? 'available' : 'error';
      this.balanceMessage = cachedBalance?.balance
        ? 'Dernier solde vérifié affiché; actualisation réseau indisponible.'
        : this.networkError(
        `Lecture du solde ${asset.symbol}`,
        error,
        'Impossible de lire le solde depuis le réseau.'
      );
      this.storeUnavailableBalance(asset, selectedWalletId, this.balanceMessage, requestId);
      this.cdr.detectChanges();
    }
  }

  private async applyPublicDigevraBalance(
    asset: CryptoAssetVariant,
    address: string,
    walletId: string,
    requestId: number
  ): Promise<boolean> {
    if (asset.id !== 'dgv-digevra') return false;
    const snapshot = await this.loadPublicDigevraSnapshot(address);
    if (
      requestId !== this.requestSequence ||
      !snapshot ||
      snapshot.address.toLowerCase() !== address.toLowerCase()
    ) {
      return false;
    }

    const message = snapshot.balanceSource === 'indexed-transfer-reconstruction'
      ? `Solde reconstruit depuis les transferts indexés au bloc ${snapshot.lastBlockNumber} (${new Date(snapshot.syncedAt).toLocaleString('fr-FR')}); non revérifié par le RPC.`
      : `Dernier solde vérifié au bloc ${snapshot.lastBlockNumber} (${new Date(snapshot.syncedAt).toLocaleString('fr-FR')}); le réseau est hors ligne.`;
    this.balance = snapshot.balanceDgv;
    this.balanceState = 'available';
    this.balanceMessage = message;
    this.assetState.setBalance({
      assetId: asset.id,
      walletId,
      networkId: asset.networkId,
      balance: snapshot.balanceDgv,
      state: 'stale',
      updatedAt: Date.parse(snapshot.syncedAt),
      message
    });
    this.cdr.detectChanges();
    return true;
  }

  private async loadPublicDigevraSnapshot(address: string): Promise<DigevraSnapshot | null> {
    const normalizedAddress = address.toLowerCase();
    if (
      !this.digevraSnapshotRequest ||
      this.digevraSnapshotAddress !== normalizedAddress
    ) {
      this.digevraSnapshotAddress = normalizedAddress;
      this.digevraSnapshotRequest = this.snapshots.load(address)
        .then((result) => result.snapshot)
        .catch((error: unknown) => {
          this.logNetworkError('Snapshot public DIGEVRA', error);
          return null;
        });
    }
    return this.digevraSnapshotRequest;
  }

  private storeUnavailableBalance(
    asset: CryptoAssetVariant,
    walletId: string,
    message: string,
    requestId: number
  ): void {
    if (requestId !== this.requestSequence) return;
    const cached = this.assetState.getBalance(walletId, asset.id);
    const hasVerifiedCache = !!cached?.balance && cached.state === 'loading';
    this.assetState.setBalance({
      assetId: asset.id,
      walletId,
      networkId: asset.networkId,
      balance: hasVerifiedCache && cached ? cached.balance : '',
      state: hasVerifiedCache ? 'stale' : 'unavailable',
      updatedAt: Date.now(),
      message
    });
  }

  private currentWalletId(): string {
    return this.activeWallet.ensurePrimarySelectionRestored() ||
      this.activeWallet.selectedWalletId ||
      'digevra-primary';
  }

  private async loadBitcoinTransactions(asset: CryptoAssetVariant, requestId: number): Promise<void> {
    if (asset.id !== 'btc-bitcoin' || !this.address) {
      this.transactionsMessage = 'Adresse Bitcoin indisponible.';
      return;
    }
    for (const baseUrl of ['https://mempool.space/api', 'https://blockstream.info/api']) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        const response = await fetch(
          `${baseUrl}/address/${encodeURIComponent(this.address)}/txs`,
          { signal: controller.signal, headers: { accept: 'application/json' } }
        );
        if (!response.ok) {
          this.logNetworkError(
            'Historique Bitcoin',
            new Error(`HTTP ${response.status} depuis ${baseUrl}.`)
          );
          continue;
        }
        const payload = await response.json() as unknown;
        if (!Array.isArray(payload)) {
          this.logNetworkError('Historique Bitcoin', new Error('Réponse invalide.'));
          continue;
        }
        if (requestId !== this.requestSequence) return;
        const items = payload as BitcoinTransactionSummary[];
        this.transactionsMessage = items.length
          ? ''
          : 'Aucune transaction Bitcoin trouvée pour cette adresse.';
        this.transactions = items.slice(0, 10).map((transaction) => {
          const incoming = transaction.vout.some((output) =>
            output.scriptpubkey_address?.toLowerCase() === this.address?.toLowerCase()
          );
          const outgoing = transaction.vin.some((input) =>
            input.prevout?.scriptpubkey_address?.toLowerCase() === this.address?.toLowerCase()
          );
          const ownOutputValue = transaction.vout
            .filter((output) => output.scriptpubkey_address?.toLowerCase() === this.address?.toLowerCase())
            .reduce((sum, output) => sum + output.value, 0);
          const ownInputValue = transaction.vin
            .filter((input) => input.prevout?.scriptpubkey_address?.toLowerCase() === this.address?.toLowerCase())
            .reduce((sum, input) => sum + (input.prevout?.value ?? 0), 0);
          const netSats = incoming && outgoing
            ? ownOutputValue - ownInputValue
            : incoming
              ? ownOutputValue
              : -ownInputValue;
          return {
            hash: transaction.txid,
            blockNumber: transaction.status.block_height ?? 0,
            transactionIndex: 0,
            from: incoming && !outgoing ? null : this.address,
            to: incoming ? this.address : null,
            valueWei: String(Math.abs(netSats)),
            valueDgv: (Math.abs(netSats) / 100_000_000).toFixed(8),
            gasUsed: '0',
            effectiveGasPriceWei: '0',
            feeWei: '0',
            feeDgv: '0',
            status: transaction.status.confirmed ? 1 : 0,
            timestamp: transaction.status.block_time ?? 0
          };
        });
        this.cdr.detectChanges();
        return;
      } catch (error) {
        this.logNetworkError('Historique Bitcoin', error);
      } finally {
        clearTimeout(timeout);
      }
    }
    if (requestId === this.requestSequence) {
      this.transactionsMessage = 'Historique Bitcoin temporairement indisponible.';
      this.cdr.detectChanges();
    }
  }

  private async loadDigevraTransactions(asset: CryptoAssetVariant, requestId: number): Promise<void> {
    if (asset.id !== 'dgv-digevra' || !this.address) {
      this.transactionsMessage = 'Adresse DIGEVRA indisponible.';
      return;
    }
    try {
      const result = await this.indexer.getAddressTransactions(this.address, 10, 0);
      if (requestId !== this.requestSequence) return;
      this.transactions = result.items;
      this.transactionsMessage = result.items.length
        ? ''
        : 'Aucune transaction trouvée dans l’historique indexé.';
      this.cdr.detectChanges();
    } catch (error) {
      if (requestId === this.requestSequence) {
        this.logNetworkError('Historique DIGEVRA', error);
        const snapshot = await this.loadPublicDigevraSnapshot(this.address);
        if (
          requestId === this.requestSequence &&
          snapshot?.historyComplete &&
          snapshot.address.toLowerCase() === this.address.toLowerCase()
        ) {
          this.transactions = toIndexedTransactions(snapshot);
          this.transactionsMessage = `Dernier historique indexé au bloc ${snapshot.lastBlockNumber} (${new Date(snapshot.syncedAt).toLocaleString('fr-FR')}); données non actualisées.`;
        } else if (requestId === this.requestSequence) {
          this.transactionsMessage = 'Historique DIGEVRA temporairement indisponible.';
        }
        this.cdr.detectChanges();
      }
    }
  }

  private resolveAddress(asset: CryptoAssetVariant): string | null {
    const networkId = this.supportedNetworkId(asset.networkId);
    if (!networkId) return null;
    return this.activeWallet.resolveAddress(networkId);
  }

  private resolveCanSign(asset: CryptoAssetVariant): boolean {
    const networkId = this.supportedNetworkId(asset.networkId);
    if (!networkId) return false;
    return this.activeWallet.canSign(networkId);
  }

  private supportedNetworkId(networkId: string): MultiChainNetworkId | null {
    return NETWORK_IDS.includes(networkId as MultiChainNetworkId)
      ? networkId as MultiChainNetworkId
      : null;
  }

  private tokenConfig(asset: CryptoAssetVariant): TokenConfig {
    if (
      !asset.contractAddress ||
      (asset.standard !== 'erc20' && asset.standard !== 'bep20' &&
        asset.standard !== 'trc20' && asset.standard !== 'spl')
    ) {
      throw new Error('Contrat ou mint vérifié absent pour cet actif.');
    }
    return {
      id: asset.id,
      name: asset.name,
      symbol: asset.symbol,
      address: asset.contractAddress,
      decimals: asset.decimals,
      standard: asset.standard,
      logoText: asset.symbol
    };
  }

  private async loadTronTransactions(
    asset: CryptoAssetVariant,
    requestId: number
  ): Promise<void> {
    if (!this.address) {
      this.transactionsMessage = 'Adresse TRON indisponible.';
      return;
    }
    try {
      const token = asset.standard === 'trc20'
        ? this.tokenConfig(asset)
        : undefined;
      const transactions = await this.multiChain.getTransactions(
        'tron',
        this.address,
        token
      );
      if (requestId !== this.requestSequence) return;
      this.transactions = transactions;
      this.transactionsMessage = transactions.length
        ? ''
        : 'Aucune transaction TRON trouvée pour cette adresse.';
      this.cdr.detectChanges();
    } catch (error) {
      if (requestId !== this.requestSequence) return;
      this.transactionsMessage = this.networkError(
        `Historique ${asset.networkName}`,
        error,
        'Historique TRON temporairement indisponible.'
      );
      this.cdr.detectChanges();
    }
  }

  private formatUsd(value: number): string {
    return new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(value);
  }

  private networkError(scope: string, error: unknown, message: string): string {
    this.logNetworkError(scope, error);
    return message;
  }

  private logNetworkError(scope: string, error: unknown): void {
    if (isDevMode()) console.warn(`[DIGEVRA] ${scope}`, error);
  }

  private get digevraRate(): number {
    const configured = globalThis.DIGEVRA_CONFIG?.dgvUsdIndicativeRate;
    return typeof configured === 'number' && Number.isFinite(configured) && configured > 0
      ? configured
      : 0.25;
  }
}
