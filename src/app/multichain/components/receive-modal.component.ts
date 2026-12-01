import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, OnInit, Output, SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { CryptoAssetVariant } from '../models/asset';
import type { MultiChainNetworkConfig, MultiChainNetworkId } from '../models/network';

@Component({
  selector: 'app-receive-modal',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './receive-modal.component.html'
})
export class ReceiveModalComponent implements OnInit, OnChanges {
  @Input() isOpen = false;
  @Input() assets: readonly CryptoAssetVariant[] = [];
  @Input() networks: readonly MultiChainNetworkConfig[] = [];
  @Input() selectedAsset: CryptoAssetVariant | null = null;
  @Input() addressResolver: ((asset: CryptoAssetVariant) => string | null) | null = null;
  @Output() selectedAssetChange = new EventEmitter<CryptoAssetVariant>();
  @Output() unlockRequested = new EventEmitter<void>();
  @Output() closed = new EventEmitter<void>();

  networkId: MultiChainNetworkId = 'digevra';
  assetId = 'dgv-digevra';
  qrCodeDataUrl = '';
  qrLoading = false;
  qrError = '';
  copyMessage = '';
  private initialized = false;
  private qrRequestSequence = 0;

  constructor(private readonly cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.initialized = true;
    this.setAsset(this.preferredAsset(), false);
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!this.initialized) return;
    if (changes['isOpen']?.currentValue === true) void this.generateQr();
    if (changes['selectedAsset'] && this.selectedAsset?.id !== this.assetId) {
      this.setAsset(this.selectedAsset, false);
    }
  }

  get networkOptions(): readonly MultiChainNetworkConfig[] {
    return this.networks.filter((network) => this.assets.some((asset) =>
      asset.enabled && asset.networkId === network.id
    ));
  }

  get networkAssets(): readonly CryptoAssetVariant[] {
    return this.assets.filter((asset) =>
      asset.enabled && asset.networkId === this.networkId
    );
  }

  get currentAsset(): CryptoAssetVariant | null {
    return this.networkAssets.find((asset) => asset.id === this.assetId) ?? null;
  }

  get address(): string | null {
    return this.currentAsset && this.addressResolver
      ? this.addressResolver(this.currentAsset)
      : null;
  }

  onNetworkChange(networkId: MultiChainNetworkId): void {
    if (!this.networkOptions.some((network) => network.id === networkId)) return;
    this.networkId = networkId;
    const asset = this.networkAssets[0];
    this.setAsset(asset ?? null, true);
  }

  onAssetChange(assetId: string): void {
    this.setAsset(this.networkAssets.find((asset) => asset.id === assetId) ?? null, true);
  }

  requestUnlock(): void {
    this.closed.emit();
    this.unlockRequested.emit();
  }

  async copyAddress(): Promise<void> {
    if (!this.address) return;
    try {
      await navigator.clipboard.writeText(this.address);
      this.copyMessage = 'Adresse copiée.';
    } catch (error) {
      console.error('Erreur copie adresse de réception DIGEVRA :', error);
      this.copyMessage = 'Impossible de copier l’adresse sur cet appareil.';
    }
  }

  async shareAddress(): Promise<void> {
    const asset = this.currentAsset;
    const address = this.address;
    if (!asset || !address) return;
    if (typeof navigator.share !== 'function') {
      await this.copyAddress();
      if (this.copyMessage) this.copyMessage = 'Partage indisponible ici : adresse copiée.';
      return;
    }
    try {
      await navigator.share({
        title: `Recevoir ${asset.symbol} · ${asset.networkName}`,
        text: `Adresse de réception ${asset.symbol} (${asset.networkName}) : ${address}`
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Erreur partage adresse DIGEVRA :', error);
      this.copyMessage = 'Le partage n’a pas abouti. Vous pouvez copier l’adresse.';
    }
  }

  private preferredAsset(): CryptoAssetVariant | null {
    if (this.selectedAsset?.enabled) return this.selectedAsset;
    return this.assets.find((asset) => asset.id === 'dgv-digevra' && asset.enabled) ??
      this.assets.find((asset) => asset.enabled) ??
      null;
  }

  private setAsset(asset: CryptoAssetVariant | null, emit: boolean): void {
    if (!asset) {
      this.assetId = '';
      this.qrCodeDataUrl = '';
      this.qrError = 'Aucun actif de réception n’est disponible sur ce réseau.';
      return;
    }
    this.networkId = asset.networkId;
    this.assetId = asset.id;
    this.copyMessage = '';
    if (emit) this.selectedAssetChange.emit(asset);
    void this.generateQr();
  }

  async generateQr(): Promise<void> {
    const requestId = ++this.qrRequestSequence;
    const address = this.address;
    this.qrCodeDataUrl = '';
    this.qrError = '';
    this.qrLoading = false;
    this.copyMessage = '';
    if (!address) {
      this.qrError = 'Aucune adresse publique enregistrée pour ce réseau et ce portefeuille.';
      return;
    }

    this.qrLoading = true;
    try {
      const qrModule = await import('qrcode');
      const toDataURL = qrModule.toDataURL ?? qrModule.default?.toDataURL;
      if (!toDataURL) throw new Error('Le module QR ne fournit pas toDataURL.');
      const dataUrl = await toDataURL(address, { width: 240, margin: 2 });
      if (requestId === this.qrRequestSequence) this.qrCodeDataUrl = dataUrl;
    } catch (error) {
      console.error('Erreur génération QR DIGEVRA :', error);
      if (requestId === this.qrRequestSequence) {
        this.qrError = 'Le QR code n’a pas pu être généré. Vous pouvez toujours copier l’adresse.';
      }
    } finally {
      if (requestId === this.qrRequestSequence) {
        this.qrLoading = false;
        this.cdr.detectChanges();
      }
    }
  }
}
