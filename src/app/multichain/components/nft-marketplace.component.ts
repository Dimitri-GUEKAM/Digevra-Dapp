import {
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  Contract,
  Interface,
  JsonRpcProvider,
  formatEther,
  isAddress,
  parseEther,
  ZeroAddress
} from 'ethers';
import { buildExplorerUrl, getExplorerBaseUrl } from '../../../../explorer/routes.js';
import type { DigevraRuntimeConfig } from '../../network-config';
import { IndexerService } from '../../indexer.service';
import type { IndexedNft, IndexedNftEvent } from '../../indexer.service';
import type { Signer } from 'ethers';

const CHAIN_ID = 20261019;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_METADATA_BYTES = 64 * 1024;
const NFT_ABI = [
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'function getApproved(uint256 tokenId) view returns (address)',
  'function isApprovedForAll(address owner,address operator) view returns (bool)',
  'function approve(address to,uint256 tokenId)',
  'function safeTransferFrom(address from,address to,uint256 tokenId)',
  'function royaltyInfo(uint256 tokenId,uint256 salePrice) view returns (address,uint256)',
  'function creatorOf(uint256 tokenId) view returns (address)',
  'function mint(string uri) returns (uint256)'
];
const MARKETPLACE_ABI = [
  'function getActiveListings(uint256 offset,uint256 limit) view returns (tuple(address seller,address nft,uint256 tokenId,uint256 price)[])',
  'function getListing(uint256 listingId) view returns (tuple(address seller,address nft,uint256 tokenId,uint256 price))',
  'function listNFT(address nftAddress,uint256 tokenId,uint256 price) returns (uint256 listingId)',
  'function buyNFT(uint256 listingId) payable',
  'function cancelListing(uint256 listingId)',
  'function updatePrice(uint256 listingId,uint256 newPrice)',
  'function listingForToken(address nft,uint256 tokenId) view returns (uint256)'
];
const ERC721_EVENTS = new Interface([
  'event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)'
]);
const ZERO_ADDRESS = ZeroAddress.toLowerCase();

interface NftMetadata {
  name: string;
  description: string;
  image: string;
  attributes: Array<{ trait_type: string; value: string }>;
}

interface NftItem {
  contractAddress: string;
  tokenId: string;
  owner: string;
  tokenUri: string;
  metadata: NftMetadata | null;
  metadataError?: string;
  imageUrls: string[];
  imageIndex: number;
  listingId?: string;
  priceWei?: bigint;
  seller?: string;
  lastTransactionHash?: string;
  history?: IndexedNftEvent[];
}

interface NftContracts {
  officialCollection: string;
  communityCollection: string;
  marketplace: string;
}

export function resolveIpfsGatewayUrls(
  uri: string,
  configuredGateways: string[] = []
): string[] {
  if (!uri.startsWith('ipfs://')) return [];
  const cidPath = uri.slice('ipfs://'.length);
  if (!/^(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{20,})$/.test(cidPath)) {
    return [];
  }
  const defaults = [
    'https://gateway.pinata.cloud/ipfs/',
    'https://ipfs.io/ipfs/',
    'https://dweb.link/ipfs/'
  ];
  const gateways = [...configuredGateways, ...defaults]
    .map((gateway) => {
      try {
        const url = new URL(gateway);
        if (url.protocol !== 'https:' || url.username || url.password) return null;
        return `${url.toString().replace(/\/+$/, '')}/`;
      } catch {
        return null;
      }
    })
    .filter((gateway): gateway is string => gateway !== null);
  return [...new Set(gateways)].map((gateway) => `${gateway}${cidPath}`);
}

function isNftMetadata(value: unknown): value is NftMetadata {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const metadata = value as Partial<NftMetadata>;
  return typeof metadata.name === 'string' &&
    typeof metadata.description === 'string' &&
    typeof metadata.image === 'string' &&
    metadata.image.startsWith('ipfs://') &&
    Array.isArray(metadata.attributes) &&
    metadata.attributes.every((attribute) =>
      !!attribute &&
      typeof attribute.trait_type === 'string' &&
      typeof attribute.value === 'string'
    );
}

@Component({
  selector: 'app-nft-marketplace',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <section class="nft-shell">
      <header class="nft-heading">
        <div>
          <p class="nft-eyebrow">DIGEVRA · ACTIFS NUMÉRIQUES</p>
          <h1>NFT & Marketplace</h1>
          <p>Collections ERC‑721, propriété et ventes vérifiées sur DIGEVRA.</p>
        </div>
        <button type="button" class="nft-refresh" [disabled]="loading || !provider" (click)="refresh()">
          {{ loading ? 'Actualisation…' : 'Actualiser' }}
        </button>
      </header>

      <div class="nft-network-status" [class.ready]="networkVerified && contractsConfigured">
        <span class="nft-status-dot" aria-hidden="true"></span>
        <span>
          <strong>{{ networkVerified ? 'DIGEVRA · Chain ID 20261019' : 'Réseau non vérifié' }}</strong>
          <small>{{ configurationMessage }}</small>
        </span>
      </div>

      <p *ngIf="message" class="nft-message" [class.error]="messageKind === 'error'" [class.success]="messageKind === 'success'" role="status" aria-live="polite">
        {{ message }}
      </p>
      <p *ngIf="transactionState" class="nft-transaction-state" role="status" aria-live="polite">{{ transactionState }}</p>

      <nav class="nft-tabs" aria-label="Sections NFT">
        <button type="button" [class.active]="activeTab === 'market'" (click)="setTab('market')">Marketplace <span>{{ listings.length }}</span></button>
        <button type="button" [class.active]="activeTab === 'owned'" (click)="setTab('owned')">Mes NFT <span>{{ ownedNfts.length }}</span></button>
        <button type="button" [class.active]="activeTab === 'create'" (click)="setTab('create')">Créer un NFT</button>
      </nav>

      <section *ngIf="activeTab === 'market'" class="nft-panel">
        <div class="nft-toolbar">
          <label class="nft-search">
            <span>Rechercher</span>
            <input type="search" [(ngModel)]="searchText" placeholder="Nom, collection ou propriétaire" />
          </label>
          <label>
            <span>Trier par</span>
            <select [(ngModel)]="sortMode">
              <option value="recent">Plus récents</option>
              <option value="price-low">Prix croissant</option>
              <option value="price-high">Prix décroissant</option>
              <option value="rarity">Rareté</option>
            </select>
          </label>
        </div>
        <div *ngIf="loading && listings.length === 0" class="nft-empty">Lecture des annonces réelles depuis la blockchain…</div>
        <div *ngIf="!loading && filteredListings.length === 0" class="nft-empty">
          <strong>Aucune annonce vérifiée pour le moment.</strong>
          <span>Les NFT ne s’affichent ici qu’après déploiement et indexation de contrats configurés.</span>
        </div>
        <div class="nft-grid">
          <article *ngFor="let item of filteredListings" class="nft-card">
            <div class="nft-art">
              <img *ngIf="item.imageUrls[item.imageIndex]" [src]="item.imageUrls[item.imageIndex]" [alt]="item.metadata?.name || 'Illustration NFT'" (error)="fallbackImage(item)" />
              <span *ngIf="!item.imageUrls[item.imageIndex]">Métadonnées IPFS indisponibles</span>
            </div>
            <div class="nft-card-body">
              <div class="nft-card-title">
                <div><h2>{{ item.metadata?.name || ('NFT #' + item.tokenId) }}</h2><small>{{ collectionName(item.contractAddress) }}</small></div>
                <span class="nft-rarity">{{ rarity(item) }}</span>
              </div>
              <p class="nft-description">{{ item.metadata?.description || item.metadataError || 'La description n’a pas pu être lue depuis IPFS.' }}</p>
              <dl class="nft-facts">
                <div><dt>Vendeur</dt><dd>{{ shortAddress(item.seller || item.owner) }}</dd></div>
                <div><dt>Contrat · Token ID</dt><dd>{{ shortAddress(item.contractAddress) }} · {{ item.tokenId }}</dd></div>
              </dl>
              <div class="nft-price-row">
                <strong>{{ item.priceWei === undefined ? '—' : formatDgv(item.priceWei) + ' DGV' }}</strong>
                <button type="button" [disabled]="!canSign || busyKey !== '' || isOwnListing(item)" (click)="buy(item)">
                  {{ isOwnListing(item) ? 'Votre annonce' : 'Acheter' }}
                </button>
              </div>
              <button type="button" class="nft-detail-link" (click)="loadHistory(item)">Détails et historique blockchain</button>
              <a *ngIf="item.lastTransactionHash && explorerTransactionUrl(item.lastTransactionHash)" [href]="explorerTransactionUrl(item.lastTransactionHash)" target="_blank" rel="noopener noreferrer" class="nft-explorer-link">Voir la dernière transaction dans Explorer ↗</a>
              <ol *ngIf="item.history" class="nft-history">
                <li *ngFor="let event of item.history">
                  <span>{{ event.eventName }}</span>
                  <a [href]="explorerTransactionUrl(event.transactionHash)" target="_blank" rel="noopener noreferrer">{{ shortAddress(event.transactionHash) }} · bloc {{ event.blockNumber }}</a>
                </li>
                <li *ngIf="item.history.length === 0">Aucun événement indexé pour ce portefeuille.</li>
              </ol>
            </div>
          </article>
        </div>
      </section>

      <section *ngIf="activeTab === 'owned'" class="nft-panel">
        <div *ngIf="!walletAddress" class="nft-empty">Connectez un portefeuille pour consulter ses NFT.</div>
        <div *ngIf="loading && ownedNfts.length === 0 && walletAddress" class="nft-empty">Vérification de la propriété on-chain…</div>
        <div *ngIf="!loading && ownedNfts.length === 0 && walletAddress" class="nft-empty">
          <strong>Aucun NFT indexé pour cette adresse.</strong>
          <span>La liste repose sur les événements Transfer de contrats configurés, pas sur des données de démonstration.</span>
        </div>
        <div class="nft-grid">
          <article *ngFor="let item of ownedNfts" class="nft-card">
            <div class="nft-art">
              <img *ngIf="item.imageUrls[item.imageIndex]" [src]="item.imageUrls[item.imageIndex]" [alt]="item.metadata?.name || 'Illustration NFT'" (error)="fallbackImage(item)" />
              <span *ngIf="!item.imageUrls[item.imageIndex]">Métadonnées IPFS indisponibles</span>
            </div>
            <div class="nft-card-body">
              <div class="nft-card-title">
                <div><h2>{{ item.metadata?.name || ('NFT #' + item.tokenId) }}</h2><small>{{ collectionName(item.contractAddress) }}</small></div>
                <span class="nft-rarity">{{ rarity(item) }}</span>
              </div>
              <p class="nft-description">{{ item.metadata?.description || item.metadataError || 'La description n’a pas pu être lue depuis IPFS.' }}</p>
              <p class="nft-owner-line">Propriétaire vérifié : {{ shortAddress(item.owner) }}</p>
              <div *ngIf="item.listingId" class="nft-owner-actions">
                <label>Prix en DGV
                  <input type="number" min="0.000000000000000001" step="0.000000000000000001" [(ngModel)]="priceDrafts[item.contractAddress + ':' + item.tokenId]" [disabled]="busyKey !== ''" />
                </label>
                <button type="button" [disabled]="!canSign || busyKey !== ''" (click)="updatePrice(item)">Modifier le prix</button>
                <button type="button" class="nft-secondary-action" [disabled]="!canSign || busyKey !== ''" (click)="cancelListing(item)">Annuler la vente</button>
              </div>
              <div *ngIf="!item.listingId" class="nft-owner-actions">
                <label>Prix en DGV
                  <input type="number" min="0.000000000000000001" step="0.000000000000000001" [(ngModel)]="priceDrafts[item.contractAddress + ':' + item.tokenId]" [disabled]="busyKey !== ''" />
                </label>
                <button type="button" [disabled]="!canSign || busyKey !== ''" (click)="listForSale(item)">Mettre en vente</button>
              </div>
              <div class="nft-transfer-row">
                <label>Adresse destinataire
                  <input type="text" [(ngModel)]="recipientDrafts[item.contractAddress + ':' + item.tokenId]" placeholder="0x…" autocomplete="off" [disabled]="busyKey !== ''" />
                </label>
                <button type="button" class="nft-secondary-action" [disabled]="!canSign || busyKey !== ''" (click)="transfer(item)">Envoyer</button>
              </div>
              <button type="button" class="nft-detail-link" (click)="loadHistory(item)">Détails et historique blockchain</button>
              <a *ngIf="item.lastTransactionHash && explorerTransactionUrl(item.lastTransactionHash)" [href]="explorerTransactionUrl(item.lastTransactionHash)" target="_blank" rel="noopener noreferrer" class="nft-explorer-link">Voir la dernière transaction dans Explorer ↗</a>
              <ol *ngIf="item.history" class="nft-history">
                <li *ngFor="let event of item.history">
                  <span>{{ event.eventName }}</span>
                  <a [href]="explorerTransactionUrl(event.transactionHash)" target="_blank" rel="noopener noreferrer">{{ shortAddress(event.transactionHash) }} · bloc {{ event.blockNumber }}</a>
                </li>
                <li *ngIf="item.history.length === 0">Aucun événement indexé pour cette adresse.</li>
              </ol>
            </div>
          </article>
        </div>
      </section>

      <section *ngIf="activeTab === 'create'" class="nft-panel nft-create-panel">
        <div class="nft-create-intro">
          <h2>Créer un NFT communautaire</h2>
          <p>Les fichiers sont d’abord épinglés sur IPFS. Le mint est ensuite signé par le portefeuille DIGEVRA et confirmé sur la chaîne.</p>
          <p class="nft-warning">L’upload peut être facturé par le fournisseur IPFS même si vous annulez ensuite la transaction blockchain.</p>
        </div>
        <label class="nft-upload">Illustration PNG · 15 Mo maximum
          <input type="file" accept="image/png,.png" (change)="selectImage($event)" [disabled]="busyKey !== ''" />
        </label>
        <img *ngIf="previewUrl" class="nft-preview" [src]="previewUrl" alt="Aperçu de l’illustration sélectionnée" />
        <label>Nom du NFT
          <input type="text" [(ngModel)]="newName" maxlength="160" autocomplete="off" />
        </label>
        <label>Description
          <textarea [(ngModel)]="newDescription" maxlength="4000" rows="4"></textarea>
        </label>
        <div class="nft-create-fields">
          <label>Rareté
            <select [(ngModel)]="newRarity">
              <option value="Common">Common</option><option value="Rare">Rare</option><option value="Epic">Epic</option><option value="Legendary">Legendary</option>
            </select>
          </label>
          <label>Élément
            <input type="text" [(ngModel)]="newElement" maxlength="64" />
          </label>
        </div>
        <button type="button" class="nft-primary-action" [disabled]="!canCreate || busyKey !== ''" (click)="createNft()">
          {{ busyKey === 'mint' ? 'Publication / confirmation…' : 'Épingler sur IPFS et créer' }}
        </button>
        <p *ngIf="!uploadConfigured" class="nft-inline-note">L’upload est désactivé : le service HTTPS Pinata n’est pas configuré.</p>
        <p *ngIf="!canSign" class="nft-inline-note">Déverrouillez un portefeuille DIGEVRA compatible avec le réseau vérifié pour signer.</p>
      </section>
    </section>
  `,
  styles: [`
    :host { display:block; color:#f4f1ff; }
    .nft-shell { max-width:1180px; margin:0 auto; padding:24px 0 56px; }
    .nft-heading { display:flex; align-items:flex-start; justify-content:space-between; gap:20px; margin-bottom:22px; }
    .nft-eyebrow { margin:0 0 8px; color:#b59aff; font-size:.72rem; font-weight:800; letter-spacing:.16em; }
    .nft-heading h1 { margin:0; font-size:clamp(1.7rem,4vw,2.4rem); }
    .nft-heading p:not(.nft-eyebrow) { margin:8px 0 0; color:#aaa4bd; }
    .nft-refresh,.nft-tabs button,.nft-card button,.nft-primary-action { border:1px solid #7047d8; border-radius:12px; color:#fff; background:linear-gradient(135deg,#7047d8,#5030a7); padding:11px 15px; font:inherit; font-weight:700; cursor:pointer; }
    button:disabled { opacity:.48; cursor:not-allowed; }
    .nft-network-status { display:flex; align-items:center; gap:12px; border:1px solid #533f69; border-radius:14px; padding:13px 15px; background:#171321; }
    .nft-network-status.ready { border-color:#286b61; background:#101f21; }
    .nft-status-dot { width:9px; height:9px; flex:none; border-radius:50%; background:#efad57; box-shadow:0 0 12px currentColor; }
    .ready .nft-status-dot { background:#49d5a5; }
    .nft-network-status strong,.nft-network-status small { display:block; }
    .nft-network-status small { margin-top:3px; color:#b3abba; overflow-wrap:anywhere; }
    .nft-message,.nft-transaction-state { margin:14px 0; padding:12px 14px; border-radius:11px; background:#221b31; color:#e7d9ff; overflow-wrap:anywhere; }
    .nft-message.error { background:#351c29; color:#ffc5cc; }
    .nft-message.success { background:#12302b; color:#a9f2d5; }
    .nft-tabs { display:flex; gap:8px; border-bottom:1px solid #30283b; margin:22px 0 20px; overflow-x:auto; }
    .nft-tabs button { white-space:nowrap; color:#aaa4bd; background:transparent; border-color:transparent; border-radius:10px 10px 0 0; }
    .nft-tabs button.active { color:#fff; border-color:#7047d8; background:#201a2a; }
    .nft-tabs span { display:inline-grid; place-items:center; min-width:21px; height:21px; margin-left:5px; border-radius:50%; background:#403353; font-size:.75rem; }
    .nft-toolbar { display:flex; align-items:end; justify-content:space-between; gap:12px; margin-bottom:16px; }
    .nft-toolbar label { min-width:185px; }
    .nft-toolbar .nft-search { flex:1; }
    .nft-toolbar label span,.nft-create-panel label,.nft-owner-actions label,.nft-transfer-row label,.nft-upload { display:grid; gap:7px; color:#c6bed2; font-size:.88rem; font-weight:600; }
    .nft-shell input,.nft-shell select,.nft-shell textarea { width:100%; min-width:0; border:1px solid #453b50; border-radius:10px; padding:11px 12px; color:#f6f1ff; background:#13111a; font:inherit; }
    .nft-shell input:focus,.nft-shell select:focus,.nft-shell textarea:focus { outline:2px solid #8a65ec; outline-offset:1px; }
    .nft-empty { display:grid; gap:8px; border:1px dashed #51445d; border-radius:15px; padding:26px; color:#b9b1c2; text-align:center; }
    .nft-empty strong { color:#fff; }
    .nft-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,285px),1fr)); gap:16px; }
    .nft-card { min-width:0; overflow:hidden; border:1px solid #30283c; border-radius:16px; background:linear-gradient(160deg,#1d1927,#14121a); }
    .nft-art { display:grid; place-items:center; aspect-ratio:1/1; overflow:hidden; color:#9991a6; background:radial-gradient(circle at 50% 40%,#302345,#15131b 68%); }
    .nft-art img { width:100%; height:100%; object-fit:cover; }
    .nft-card-body { padding:15px; }
    .nft-card-title { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; }
    .nft-card-title h2 { margin:0; font-size:1rem; }
    .nft-card-title small { display:block; margin-top:5px; color:#a69bac; }
    .nft-rarity { border:1px solid #644b7c; border-radius:20px; padding:4px 8px; color:#d5b9ff; font-size:.72rem; white-space:nowrap; }
    .nft-description { display:-webkit-box; min-height:2.7em; overflow:hidden; margin:12px 0; color:#aaa2b4; font-size:.86rem; line-height:1.4; -webkit-box-orient:vertical; -webkit-line-clamp:2; }
    .nft-facts { display:grid; gap:7px; margin:0 0 12px; }
    .nft-facts div { display:flex; justify-content:space-between; gap:10px; font-size:.78rem; }
    .nft-facts dt { color:#93899d; }
    .nft-facts dd { margin:0; color:#e8e1ef; text-align:right; }
    .nft-price-row { display:flex; align-items:center; justify-content:space-between; gap:10px; border-top:1px solid #332b3d; padding-top:12px; }
    .nft-price-row strong { color:#d5b2ff; }
    .nft-price-row button { padding:9px 13px; }
    .nft-detail-link,.nft-explorer-link { display:block; margin-top:12px; padding:0; border:0!important; color:#bca2ff!important; background:none!important; font-size:.8rem; text-decoration:none; cursor:pointer; }
    .nft-history { display:grid; gap:7px; margin:12px 0 0; padding:10px 0 0 18px; border-top:1px solid #332b3d; color:#a9a0b2; font-size:.76rem; }
    .nft-history li { padding-left:2px; }
    .nft-history a { display:block; color:#c2aaff; overflow-wrap:anywhere; }
    .nft-owner-line { color:#b9afc4; font-size:.82rem; overflow-wrap:anywhere; }
    .nft-owner-actions,.nft-transfer-row { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:end; gap:8px; margin-top:12px; }
    .nft-owner-actions button,.nft-transfer-row button { padding:10px 11px; }
    .nft-secondary-action { border-color:#514765!important; background:#292334!important; }
    .nft-transfer-row { grid-template-columns:minmax(0,1fr) auto; }
    .nft-create-panel { max-width:700px; display:grid; gap:15px; }
    .nft-create-intro h2 { margin:0; }
    .nft-create-intro p { color:#ada4b8; line-height:1.5; }
    .nft-warning { border-left:3px solid #dfaa61; padding:8px 12px; background:#261f1b; color:#e3c18f!important; }
    .nft-preview { width:min(100%,320px); aspect-ratio:1; object-fit:cover; border:1px solid #453b50; border-radius:12px; }
    .nft-create-fields { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
    .nft-primary-action { justify-self:start; }
    .nft-inline-note { margin:0; color:#a9a0b2; font-size:.85rem; }
    @media (max-width:640px) {
      .nft-shell { padding-top:14px; }
      .nft-heading { align-items:center; }
      .nft-heading>div>p:not(.nft-eyebrow) { max-width:260px; font-size:.85rem; }
      .nft-toolbar { align-items:stretch; flex-direction:column; }
      .nft-toolbar label { min-width:0; }
      .nft-create-fields { grid-template-columns:1fr; }
      .nft-owner-actions { grid-template-columns:1fr; }
      .nft-owner-actions button { width:100%; }
    }
  `]
})
export class NftMarketplaceComponent implements OnChanges, OnDestroy {
  @Input() provider: JsonRpcProvider | null = null;
  @Input() signer: Signer | null = null;
  @Input() walletAddress = '';
  @Input() networkVerified = false;
  @Output() transactionConfirmed = new EventEmitter<void>();

  activeTab: 'market' | 'owned' | 'create' = 'market';
  listings: NftItem[] = [];
  ownedNfts: NftItem[] = [];
  loading = false;
  message = '';
  messageKind: 'error' | 'success' = 'error';
  transactionState = '';
  configurationMessage = 'Connexion en lecture seule uniquement tant que le RPC et les contrats ne sont pas publiés.';
  searchText = '';
  sortMode: 'recent' | 'price-low' | 'price-high' | 'rarity' = 'recent';
  busyKey = '';
  newName = '';
  newDescription = '';
  newRarity = 'Rare';
  newElement = 'Digital';
  selectedImage: File | null = null;
  previewUrl = '';
  priceDrafts: Record<string, string> = {};
  recipientDrafts: Record<string, string> = {};
  private loadSequence = 0;
  private readonly runtimeConfig: DigevraRuntimeConfig | undefined =
    globalThis.DIGEVRA_CONFIG;

  constructor(private readonly indexer: IndexerService) {}

  get contractsConfigured(): boolean {
    const contracts = this.contracts();
    return !!contracts &&
      isAddress(contracts.officialCollection) &&
      isAddress(contracts.communityCollection) &&
      isAddress(contracts.marketplace);
  }

  get uploadConfigured(): boolean {
    return !!this.uploadApiUrl();
  }

  get canSign(): boolean {
    return this.networkVerified &&
      !!this.provider &&
      !!this.signer &&
      isAddress(this.walletAddress);
  }

  get canCreate(): boolean {
    return this.canSign &&
      this.uploadConfigured &&
      !!this.selectedImage &&
      !!this.newName.trim() &&
      !!this.newDescription.trim() &&
      this.contractsConfigured;
  }

  get filteredListings(): NftItem[] {
    const query = this.searchText.trim().toLowerCase();
    const items = this.listings.filter((item) => {
      if (!query) return true;
      return [
        item.metadata?.name ?? '',
        item.metadata?.description ?? '',
        item.contractAddress,
        item.seller ?? '',
        collectionName(item.contractAddress)
      ].some((value) => value.toLowerCase().includes(query));
    });
    if (this.sortMode === 'price-low') return items.sort(comparePriceAscending);
    if (this.sortMode === 'price-high') return items.sort(comparePriceDescending);
    if (this.sortMode === 'rarity') {
      return items.sort((a, b) => rarityRank(b) - rarityRank(a));
    }
    return items;
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['provider'] || changes['walletAddress'] || changes['networkVerified']) {
      void this.refresh();
    }
  }

  ngOnDestroy(): void {
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
  }

  setTab(tab: 'market' | 'owned' | 'create'): void {
    this.activeTab = tab;
  }

  async refresh(): Promise<void> {
    const sequence = ++this.loadSequence;
    this.message = '';
    this.listings = [];
    this.ownedNfts = [];
    if (!this.provider) {
      this.configurationMessage = 'Aucun RPC DIGEVRA vérifié n’est disponible.';
      return;
    }
    if (!this.contractsConfigured) {
      this.configurationMessage = 'Aucune adresse de contrat déployée et vérifiée n’est configurée.';
      return;
    }
    if (!this.networkVerified) {
      this.configurationMessage = 'Vérifiez le Chain ID 20261019 avant toute lecture ou action.';
      return;
    }

    this.loading = true;
    try {
      const { provider, contracts } = await this.verifiedContracts();
      const marketplace = new Contract(contracts.marketplace, MARKETPLACE_ABI, provider);
      const code = await provider.getCode(contracts.marketplace);
      if (code === '0x') throw new Error('Le contrat Marketplace configuré n’a pas de bytecode sur ce réseau.');

      const [rawListings, ownedPage] = await Promise.all([
        marketplace.getFunction('getActiveListings').staticCall(0, 100) as Promise<Array<{
          seller: string;
          nft: string;
          tokenId: bigint;
          price: bigint;
        }>>,
        isAddress(this.walletAddress)
          ? this.indexer.getNfts(this.walletAddress, 100, 0)
          : Promise.resolve(null)
      ]);
      if (sequence !== this.loadSequence) return;

      const listingItems = await Promise.all(rawListings.map(async (listing) => {
        const item = await this.readNft(
          listing.nft,
          listing.tokenId.toString(),
          listing.seller
        );
        item.priceWei = listing.price;
        item.seller = listing.seller;
        item.listingId = await this.readListingId(
          marketplace,
          listing.nft,
          listing.tokenId
        );
        return item;
      }));
      if (sequence !== this.loadSequence) return;
      this.listings = listingItems;

      if (ownedPage) {
        const pages = [ownedPage];
        for (let offset = ownedPage.pagination.limit;
          offset < ownedPage.pagination.total;
          offset += 100) {
          pages.push(await this.indexer.getNfts(this.walletAddress, 100, offset));
        }
        const records = pages.flatMap((page) => page.items);
        this.ownedNfts = await Promise.all(records.map((record) =>
          this.readIndexedNft(record, contracts.marketplace)
        ));
      }
      this.configurationMessage = `Contrats avec code vérifiés · Chain ID ${CHAIN_ID} · ${this.ownedNfts.length} NFT indexé(s) pour le portefeuille sélectionné.`;
      if (!ownedPage && isAddress(this.walletAddress)) {
        this.message = 'Impossible de charger la propriété NFT : l’indexeur ne répond pas ou ne couvre pas encore les contrats configurés.';
        this.messageKind = 'error';
      }
    } catch (error) {
      if (sequence !== this.loadSequence) return;
      this.message = error instanceof Error ? error.message : 'Lecture NFT impossible.';
      this.messageKind = 'error';
    } finally {
      if (sequence === this.loadSequence) this.loading = false;
    }
  }

  async selectImage(event: Event): Promise<void> {
    this.message = '';
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    if (!file) {
      this.clearImage();
      return;
    }
    if (file.type !== 'image/png' || !file.name.toLowerCase().endsWith('.png')) {
      input.value = '';
      this.clearImage();
      this.setError('Sélectionnez un fichier PNG valide.');
      return;
    }
    if (file.size < 8 || file.size > MAX_IMAGE_BYTES) {
      input.value = '';
      this.clearImage();
      this.setError('Le PNG doit peser entre 8 octets et 15 Mo.');
      return;
    }
    const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    const expected = [137, 80, 78, 71, 13, 10, 26, 10];
    if (!expected.every((byte, index) => signature[index] === byte)) {
      input.value = '';
      this.clearImage();
      this.setError('La signature du fichier n’est pas celle d’une image PNG.');
      return;
    }
    try {
      const bitmap = await createImageBitmap(file);
      const validDimensions = bitmap.width > 0 && bitmap.height > 0 &&
        bitmap.width <= 8192 && bitmap.height <= 8192;
      bitmap.close();
      if (!validDimensions) {
        throw new Error('Dimensions PNG invalides ou supérieures à 8192 × 8192.');
      }
    } catch (error) {
      input.value = '';
      this.clearImage();
      this.setError(error instanceof Error
        ? error.message
        : 'Impossible de décoder cette image PNG.');
      return;
    }
    this.clearImage();
    this.selectedImage = file;
    this.previewUrl = URL.createObjectURL(file);
  }

  async createNft(): Promise<void> {
    if (this.busyKey || !this.canCreate || !this.selectedImage) return;
    this.busyKey = 'mint';
    this.message = '';
    this.transactionState = 'Envoi des fichiers vers le service IPFS configuré…';
    try {
      const { provider, signer, contracts } = await this.verifiedContracts(true);
      if (!signer) throw new Error('Déverrouillez le portefeuille avant de créer un NFT.');
      const imageUri = await this.uploadImage(this.selectedImage);
      const metadata: NftMetadata = {
        name: this.newName.trim(),
        description: this.newDescription.trim(),
        image: imageUri,
        attributes: [
          { trait_type: 'Collection', value: 'DIGEVRA Community NFT' },
          { trait_type: 'Rarity', value: this.newRarity },
          { trait_type: 'Element', value: this.newElement.trim() || 'Digital' }
        ]
      };
      const tokenUri = await this.uploadMetadata(metadata);
      const collection = new Contract(
        contracts.communityCollection,
        NFT_ABI,
        provider
      ).connect(signer);
      const method = collection.getFunction('mint');
      const gasLimit = await method.estimateGas(tokenUri);
      const feeWei = await this.estimateFee(provider, signer, gasLimit);
      this.transactionState = `Métadonnées épinglées. Frais réseau estimés : ${formatEther(feeWei)} DGV. En attente de votre confirmation…`;
      if (!window.confirm(
        `Créer « ${metadata.name} » sur DIGEVRA ?\nFrais réseau estimés : ${formatEther(feeWei)} DGV.\nLe mint est irréversible après confirmation.`
      )) {
        this.transactionState = '';
        this.setError('Création annulée avant la signature. Les fichiers peuvent rester épinglés sur IPFS.');
        return;
      }
      const transaction = await method.send(tokenUri);
      this.transactionState = `Mint diffusé · ${transaction.hash} · attente de confirmation…`;
      const receipt = await transaction.wait();
      if (!receipt || receipt.status !== 1) throw new Error('Le mint n’a pas été confirmé avec succès.');
      const transferEvent = ERC721_EVENTS.getEvent('Transfer');
      const mintLog = receipt.logs.find((log) =>
        log.address.toLowerCase() === contracts.communityCollection.toLowerCase() &&
        log.topics[0]?.toLowerCase() === transferEvent?.topicHash.toLowerCase()
      );
      if (!mintLog) throw new Error('Mint confirmé, mais l’événement ERC-721 Transfer est absent.');
      const parsed = ERC721_EVENTS.parseLog({ topics: mintLog.topics, data: mintLog.data });
      if (!parsed || parsed.args['from'].toLowerCase() !== ZERO_ADDRESS) {
        throw new Error('Mint confirmé, mais aucun nouvel identifiant de token n’a pu être vérifié.');
      }
      const tokenId = parsed.args['tokenId'].toString();
      const currentOwner: string = await new Contract(
        contracts.communityCollection,
        NFT_ABI,
        provider
      ).getFunction('ownerOf').staticCall(tokenId);
      if (currentOwner.toLowerCase() !== this.walletAddress.toLowerCase()) {
        throw new Error(`Mint confirmé, mais ownerOf(${tokenId}) ne correspond pas au portefeuille courant.`);
      }
      this.transactionState = `NFT #${tokenId} confirmé et propriétaire vérifié on-chain.`;
      this.message = `Création confirmée · ${transaction.hash}`;
      this.messageKind = 'success';
      this.transactionConfirmed.emit();
      await this.refresh();
    } catch (error) {
      this.transactionState = '';
      this.setError(error instanceof Error ? error.message : 'La création du NFT a échoué.');
    } finally {
      this.busyKey = '';
    }
  }

  async buy(item: NftItem): Promise<void> {
    const priceWei = item.priceWei;
    if (!item.listingId || priceWei === undefined) {
      this.setError('Annonce invalide ou expirée.');
      return;
    }
    await this.runAction(`buy:${item.listingId}`, async (provider, signer, contracts) => {
      if (this.isOwnListing(item)) throw new Error('Vous ne pouvez pas acheter votre propre annonce.');
      const owner = await new Contract(item.contractAddress, NFT_ABI, provider)
        .getFunction('ownerOf').staticCall(item.tokenId) as string;
      if (owner.toLowerCase() !== item.seller?.toLowerCase()) {
        throw new Error('Cette annonce n’est plus détenue par le vendeur indiqué.');
      }
      const marketplace = new Contract(contracts.marketplace, MARKETPLACE_ABI, provider)
        .connect(signer);
      const method = marketplace.getFunction('buyNFT');
      const overrides = { value: priceWei };
      const gasLimit = await method.estimateGas(item.listingId, overrides);
      const feeWei = await this.estimateFee(provider, signer, gasLimit);
      const balance = await provider.getBalance(this.walletAddress);
      if (balance < priceWei + feeWei) {
        throw new Error(`Solde DGV insuffisant : achat et frais estimés à ${formatEther(priceWei + feeWei)} DGV.`);
      }
      if (!window.confirm(
        `Acheter ${item.metadata?.name ?? `NFT #${item.tokenId}`} pour ${formatEther(priceWei)} DGV ?\nFrais réseau estimés : ${formatEther(feeWei)} DGV.`
      )) throw new Error('Achat annulé avant la signature.');
      await this.sendAndVerify(
        method.send(item.listingId, overrides),
        `Achat de NFT #${item.tokenId}`,
        async () => {
          const newOwner = await new Contract(item.contractAddress, NFT_ABI, provider)
            .getFunction('ownerOf').staticCall(item.tokenId) as string;
          if (newOwner.toLowerCase() !== this.walletAddress.toLowerCase()) {
            throw new Error('L’achat est confirmé, mais le nouveau ownerOf ne correspond pas à votre portefeuille.');
          }
        }
      );
    });
  }

  async listForSale(item: NftItem): Promise<void> {
    const priceText = this.priceDrafts[this.itemKey(item)] ?? '';
    let price: bigint;
    try {
      price = parseEther(priceText);
      if (price <= 0n) throw new Error('Le prix doit être supérieur à zéro.');
    } catch {
      this.setError('Saisissez un prix DGV positif valide.');
      return;
    }
    await this.runAction(`list:${item.contractAddress}:${item.tokenId}`, async (provider, signer, contracts) => {
      await this.assertOwned(item, provider);
      const nft = new Contract(item.contractAddress, NFT_ABI, provider).connect(signer);
      const marketplace = new Contract(contracts.marketplace, MARKETPLACE_ABI, provider);
      const [approved, approvedForAll] = await Promise.all([
        nft.getFunction('getApproved').staticCall(item.tokenId) as Promise<string>,
        nft.getFunction('isApprovedForAll').staticCall(this.walletAddress, contracts.marketplace) as Promise<boolean>
      ]);
      if (approved.toLowerCase() !== contracts.marketplace.toLowerCase() && !approvedForAll) {
        const approval = nft.getFunction('approve');
        const approvalGas = await approval.estimateGas(contracts.marketplace, item.tokenId);
        const approvalFee = await this.estimateFee(provider, signer, approvalGas);
        if (!window.confirm(
          `Autoriser le marketplace à transférer uniquement le NFT #${item.tokenId} ?\nFrais estimés : ${formatEther(approvalFee)} DGV.`
        )) throw new Error('Autorisation annulée avant la signature.');
        await this.sendAndVerify(
          approval.send(contracts.marketplace, item.tokenId),
          `Autorisation du NFT #${item.tokenId}`,
          async () => {
            const currentApproval = await nft.getFunction('getApproved').staticCall(item.tokenId) as string;
            if (currentApproval.toLowerCase() !== contracts.marketplace.toLowerCase()) {
              throw new Error('L’autorisation n’a pas été confirmée on-chain.');
            }
          }
        );
      }
      const list = marketplace.connect(signer).getFunction('listNFT');
      const gasLimit = await list.estimateGas(item.contractAddress, item.tokenId, price);
      const feeWei = await this.estimateFee(provider, signer, gasLimit);
      if (await provider.getBalance(this.walletAddress) < feeWei) {
        throw new Error(`Solde DGV insuffisant pour les frais estimés (${formatEther(feeWei)} DGV).`);
      }
      if (!window.confirm(
        `Mettre NFT #${item.tokenId} en vente à ${formatEther(price)} DGV ?\nFrais réseau estimés : ${formatEther(feeWei)} DGV.`
      )) throw new Error('Mise en vente annulée avant la signature.');
      await this.sendAndVerify(
        list.send(item.contractAddress, item.tokenId, price),
        `Mise en vente du NFT #${item.tokenId}`,
        async () => {
          const listingId = await marketplace.getFunction('listingForToken').staticCall(
            item.contractAddress,
            item.tokenId
          ) as bigint;
          if (listingId === 0n) throw new Error('La transaction est confirmée, mais aucune annonce active n’existe.');
        }
      );
    });
  }

  async updatePrice(item: NftItem): Promise<void> {
    if (!item.listingId) return;
    let price: bigint;
    try {
      price = parseEther(this.priceDrafts[this.itemKey(item)] ?? '');
      if (price <= 0n) throw new Error();
    } catch {
      this.setError('Saisissez un nouveau prix DGV positif valide.');
      return;
    }
    await this.runAction(`price:${item.listingId}`, async (provider, signer, contracts) => {
      const marketplace = new Contract(contracts.marketplace, MARKETPLACE_ABI, provider)
        .connect(signer);
      const method = marketplace.getFunction('updatePrice');
      const gasLimit = await method.estimateGas(item.listingId, price);
      const feeWei = await this.estimateFee(provider, signer, gasLimit);
      if (!window.confirm(`Modifier le prix du NFT #${item.tokenId} à ${formatEther(price)} DGV ?\nFrais estimés : ${formatEther(feeWei)} DGV.`)) {
        throw new Error('Modification annulée avant la signature.');
      }
      await this.sendAndVerify(method.send(item.listingId, price), 'Modification du prix', async () => {
        const listingId = await marketplace.getFunction('listingForToken')
          .staticCall(item.contractAddress, item.tokenId) as bigint;
        if (listingId === 0n) throw new Error('L’annonce n’est plus active après la mise à jour.');
      });
    });
  }

  async cancelListing(item: NftItem): Promise<void> {
    if (!item.listingId) return;
    await this.runAction(`cancel:${item.listingId}`, async (provider, signer, contracts) => {
      const marketplace = new Contract(contracts.marketplace, MARKETPLACE_ABI, provider)
        .connect(signer);
      const method = marketplace.getFunction('cancelListing');
      const gasLimit = await method.estimateGas(item.listingId);
      const feeWei = await this.estimateFee(provider, signer, gasLimit);
      if (!window.confirm(`Annuler la vente du NFT #${item.tokenId} ?\nFrais estimés : ${formatEther(feeWei)} DGV.`)) {
        throw new Error('Annulation de vente abandonnée avant la signature.');
      }
      await this.sendAndVerify(method.send(item.listingId), 'Annulation de la vente', async () => {
        const listingId = await marketplace.getFunction('listingForToken')
          .staticCall(item.contractAddress, item.tokenId) as bigint;
        if (listingId !== 0n) throw new Error('L’annonce reste active après la transaction confirmée.');
      });
    });
  }

  async transfer(item: NftItem): Promise<void> {
    const recipient = (this.recipientDrafts[this.itemKey(item)] ?? '').trim();
    if (!isAddress(recipient) || recipient.toLowerCase() === ZERO_ADDRESS) {
      this.setError('Saisissez une adresse DIGEVRA valide et non nulle.');
      return;
    }
    await this.runAction(`transfer:${item.contractAddress}:${item.tokenId}`, async (provider, signer) => {
      await this.assertOwned(item, provider);
      const nft = new Contract(item.contractAddress, NFT_ABI, provider).connect(signer);
      const method = nft.getFunction('safeTransferFrom');
      const gasLimit = await method.estimateGas(this.walletAddress, recipient, item.tokenId);
      const feeWei = await this.estimateFee(provider, signer, gasLimit);
      if (!window.confirm(
        `Transférer le NFT #${item.tokenId} à ${recipient} ?\nFrais réseau estimés : ${formatEther(feeWei)} DGV.`
      )) throw new Error('Transfert annulé avant la signature.');
      await this.sendAndVerify(method.send(this.walletAddress, recipient, item.tokenId), 'Transfert du NFT', async () => {
        const owner = await nft.getFunction('ownerOf').staticCall(item.tokenId) as string;
        if (owner.toLowerCase() !== recipient.toLowerCase()) {
          throw new Error('Le transfert est confirmé, mais ownerOf ne correspond pas au destinataire.');
        }
      });
    });
  }

  async loadHistory(item: NftItem): Promise<void> {
    try {
      const page = await this.indexer.getNftEvents(
        undefined,
        item.contractAddress,
        item.tokenId
      );
      item.history = page.items;
    } catch (error) {
      this.setError(error instanceof Error
        ? `Historique NFT indisponible : ${error.message}`
        : 'Historique NFT indisponible.');
    }
  }

  fallbackImage(item: NftItem): void {
    if (item.imageIndex + 1 < item.imageUrls.length) item.imageIndex += 1;
    else item.imageUrls = [];
  }

  collectionName(address: string): string {
    const contracts = this.contracts();
    if (contracts?.officialCollection.toLowerCase() === address.toLowerCase()) {
      return 'DIGEVRA GENESIS';
    }
    if (contracts?.communityCollection.toLowerCase() === address.toLowerCase()) {
      return 'DIGEVRA Community NFT';
    }
    return 'Collection ERC‑721';
  }

  rarity(item: NftItem): string {
    return item.metadata?.attributes.find((attribute) =>
      attribute.trait_type.toLowerCase() === 'rarity'
    )?.value ?? 'Non renseignée';
  }

  formatDgv(amountWei: bigint): string {
    return new Intl.NumberFormat('fr-FR', {
      maximumFractionDigits: 6
    }).format(Number(formatEther(amountWei)));
  }

  shortAddress(value: string): string {
    return value.length > 14 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
  }

  explorerTransactionUrl(hash: string): string | null {
    const config = this.runtimeConfig;
    if (!config?.explorerUrl) return null;
    return buildExplorerUrl(
      getExplorerBaseUrl(config.explorerUrl),
      'transaction',
      hash,
      'hash'
    );
  }

  isOwnListing(item: NftItem): boolean {
    return !!this.walletAddress &&
      item.seller?.toLowerCase() === this.walletAddress.toLowerCase();
  }

  private async runAction(
    key: string,
    action: (
      provider: JsonRpcProvider,
      signer: Signer,
      contracts: NftContracts
    ) => Promise<void>
  ): Promise<void> {
    if (this.busyKey) return;
    this.busyKey = key;
    this.message = '';
    try {
      const connection = await this.verifiedContracts(true);
      if (!connection.signer) throw new Error('Déverrouillez le portefeuille avant de signer.');
      await action(connection.provider, connection.signer, connection.contracts);
      this.messageKind = 'success';
      this.message = 'Transaction confirmée et résultat vérifié sur DIGEVRA.';
      this.transactionConfirmed.emit();
      await this.refresh();
    } catch (error) {
      this.transactionState = '';
      this.setError(error instanceof Error ? error.message : 'La transaction NFT a échoué.');
    } finally {
      this.busyKey = '';
    }
  }

  private async sendAndVerify(
    transactionPromise: ReturnType<Signer['sendTransaction']>,
    description: string,
    verify: () => Promise<void>
  ): Promise<void> {
    const transaction = await transactionPromise;
    this.transactionState = `${description} diffusé · ${transaction.hash} · attente de confirmation…`;
    const receipt = await transaction.wait();
    if (!receipt || receipt.status !== 1) {
      throw new Error(`${description} n’a pas été confirmé avec succès.`);
    }
    await verify();
    this.transactionState = `${description} confirmé · ${transaction.hash}.`;
  }

  private async verifiedContracts(requireSigner = false): Promise<{
    provider: JsonRpcProvider;
    signer: Signer | null;
    contracts: NftContracts;
  }> {
    const provider = this.provider;
    const signer = this.signer;
    const contracts = this.contracts();
    if (!provider || !contracts || !this.contractsConfigured) {
      throw new Error('RPC ou adresses de contrats NFT non configurés.');
    }
    const network = await provider.getNetwork();
    if (network.chainId !== BigInt(CHAIN_ID) || !this.networkVerified) {
      throw new Error('Action refusée : Chain ID DIGEVRA 20261019 non vérifié.');
    }
    for (const address of Object.values(contracts)) {
      if (!isAddress(address) || await provider.getCode(address) === '0x') {
        throw new Error(`Contrat NFT absent ou invalide : ${address || 'adresse vide'}.`);
      }
    }
    if (!requireSigner) {
      return { provider, signer, contracts };
    }
    if (!signer || !isAddress(this.walletAddress)) {
      throw new Error('Déverrouillez un portefeuille DIGEVRA avant de signer.');
    }
    const signerAddress = await signer.getAddress();
    if (signerAddress.toLowerCase() !== this.walletAddress.toLowerCase()) {
      throw new Error('Le signataire déverrouillé ne correspond pas au portefeuille sélectionné.');
    }
    return { provider, signer: signer.connect(provider), contracts };
  }

  private async estimateFee(
    provider: JsonRpcProvider,
    signer: Signer,
    gasLimit: bigint
  ): Promise<bigint> {
    const feeData = await provider.getFeeData();
    const gasPrice = feeData.maxFeePerGas ?? feeData.gasPrice;
    if (gasPrice === null) throw new Error('Le RPC ne fournit pas de frais réseau estimables.');
    const fee = gasLimit * gasPrice;
    const balance = await provider.getBalance(await signer.getAddress());
    if (balance < fee) {
      throw new Error(`Solde DGV insuffisant pour les frais estimés (${formatEther(fee)} DGV).`);
    }
    return fee;
  }

  private async assertOwned(item: NftItem, provider: JsonRpcProvider): Promise<void> {
    const owner = await new Contract(item.contractAddress, NFT_ABI, provider)
      .getFunction('ownerOf').staticCall(item.tokenId) as string;
    if (owner.toLowerCase() !== this.walletAddress.toLowerCase()) {
      throw new Error('Le portefeuille sélectionné n’est plus propriétaire de ce NFT.');
    }
  }

  private async readIndexedNft(
    record: IndexedNft,
    marketplaceAddress: string
  ): Promise<NftItem> {
    const item = await this.readNft(
      record.contractAddress,
      record.tokenId,
      record.owner,
      record.transactionHash
    );
    if (!this.provider) return item;
    const marketplace = new Contract(marketplaceAddress, MARKETPLACE_ABI, this.provider);
    const listingId = await this.readListingId(
      marketplace,
      record.contractAddress,
      BigInt(record.tokenId)
    );
    if (listingId !== '0') {
      item.listingId = listingId;
      const listing = await marketplace.getFunction('getListing').staticCall(listingId) as
        { price: bigint; seller: string };
      item.priceWei = listing.price;
      item.seller = listing.seller;
    }
    return item;
  }

  private async readNft(
    contractAddress: string,
    tokenId: string,
    owner: string,
    transactionHash?: string
  ): Promise<NftItem> {
    const provider = this.provider;
    const contracts = this.contracts();
    const item: NftItem = {
      contractAddress,
      tokenId,
      owner,
      tokenUri: '',
      metadata: null,
      imageUrls: [],
      imageIndex: 0,
      lastTransactionHash: transactionHash
    };
    if (!provider || !contracts ||
        ![contracts.officialCollection, contracts.communityCollection]
          .some((address) => address.toLowerCase() === contractAddress.toLowerCase())) {
      return item;
    }
    try {
      const nft = new Contract(contractAddress, NFT_ABI, provider);
      const [currentOwner, tokenUri] = await Promise.all([
        nft.getFunction('ownerOf').staticCall(tokenId) as Promise<string>,
        nft.getFunction('tokenURI').staticCall(tokenId) as Promise<string>
      ]);
      item.owner = currentOwner;
      item.tokenUri = tokenUri;
      const metadata = await this.loadMetadata(tokenUri);
      if (metadata) {
        item.metadata = metadata;
        item.imageUrls = resolveIpfsGatewayUrls(
          metadata.image,
          this.runtimeConfig?.ipfsGateways
        );
      } else {
        item.metadataError = 'Métadonnées IPFS introuvables sur les passerelles configurées.';
      }
    } catch (error) {
      item.metadataError = error instanceof Error
        ? `Lecture on-chain ou IPFS impossible : ${error.message}`
        : 'Lecture on-chain ou IPFS impossible.';
    }
    return item;
  }

  private async readListingId(
    marketplace: Contract,
    nftAddress: string,
    tokenId: bigint
  ): Promise<string> {
    return (await marketplace.getFunction('listingForToken')
      .staticCall(nftAddress, tokenId) as bigint).toString();
  }

  private async loadMetadata(uri: string): Promise<NftMetadata | null> {
    const urls = resolveIpfsGatewayUrls(uri, this.runtimeConfig?.ipfsGateways);
    for (const url of urls) {
      try {
        const response = await fetch(url, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(8_000)
        });
        if (!response.ok) continue;
        const contentLength = Number(response.headers.get('content-length') ?? '0');
        if (contentLength > MAX_METADATA_BYTES) continue;
        const text = await response.text();
        if (text.length > MAX_METADATA_BYTES) continue;
        const payload: unknown = JSON.parse(text);
        if (isNftMetadata(payload) &&
            resolveIpfsGatewayUrls(payload.image, this.runtimeConfig?.ipfsGateways).length > 0) {
          return payload;
        }
      } catch {
        continue;
      }
    }
    return null;
  }

  private async uploadImage(file: File): Promise<string> {
    const url = this.uploadApiUrl();
    if (!url) throw new Error('Le service de pinning IPFS HTTPS n’est pas configuré.');
    const response = await fetch(`${url}/image`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: file,
      signal: AbortSignal.timeout(45_000)
    });
    const payload = await this.readUploadResponse(response);
    if (typeof payload.uri !== 'string' ||
        resolveIpfsGatewayUrls(payload.uri, this.runtimeConfig?.ipfsGateways).length === 0) {
      throw new Error('Le service IPFS a retourné une URI image invalide.');
    }
    return payload.uri;
  }

  private async uploadMetadata(metadata: NftMetadata): Promise<string> {
    const url = this.uploadApiUrl();
    if (!url) throw new Error('Le service de pinning IPFS HTTPS n’est pas configuré.');
    const response = await fetch(`${url}/metadata`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(metadata),
      signal: AbortSignal.timeout(45_000)
    });
    const payload = await this.readUploadResponse(response);
    if (typeof payload.uri !== 'string' ||
        resolveIpfsGatewayUrls(payload.uri, this.runtimeConfig?.ipfsGateways).length === 0) {
      throw new Error('Le service IPFS a retourné une URI de métadonnées invalide.');
    }
    return payload.uri;
  }

  private async readUploadResponse(response: Response): Promise<{ uri?: unknown }> {
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`Réponse invalide du service IPFS (HTTP ${response.status}).`);
    }
    if (!response.ok) {
      const message = payload && typeof payload === 'object' &&
        typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `Échec du service IPFS (HTTP ${response.status}).`;
      throw new Error(message);
    }
    return payload && typeof payload === 'object'
      ? payload as { uri?: unknown }
      : {};
  }

  private uploadApiUrl(): string {
    const raw = this.runtimeConfig?.ipfsUploadApiUrl?.trim();
    if (!raw) return '';
    try {
      const url = new URL(raw);
      const localDevelopment = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localDevelopment)) {
        return '';
      }
      return url.toString().replace(/\/+$/, '');
    } catch {
      return '';
    }
  }

  private contracts(): NftContracts | null {
    const value = this.runtimeConfig?.nftContracts;
    if (!value) return null;
    return {
      officialCollection: value.officialCollection?.trim() ?? '',
      communityCollection: value.communityCollection?.trim() ?? '',
      marketplace: value.marketplace?.trim() ?? ''
    };
  }

  private itemKey(item: NftItem): string {
    return `${item.contractAddress}:${item.tokenId}`;
  }

  private clearImage(): void {
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
    this.previewUrl = '';
    this.selectedImage = null;
  }

  private setError(error: string): void {
    this.message = error;
    this.messageKind = 'error';
  }
}

function collectionName(address: string): string {
  const value = globalThis.DIGEVRA_CONFIG?.nftContracts;
  if (value?.officialCollection?.toLowerCase() === address.toLowerCase()) {
    return 'DIGEVRA GENESIS';
  }
  if (value?.communityCollection?.toLowerCase() === address.toLowerCase()) {
    return 'DIGEVRA Community NFT';
  }
  return 'Collection ERC‑721';
}

function rarityRank(item: NftItem): number {
  const value = item.metadata?.attributes.find((attribute) =>
    attribute.trait_type.toLowerCase() === 'rarity'
  )?.value.toLowerCase();
  return value === 'mythic' || value === 'mythique' ? 5 :
    value === 'legendary' || value === 'légendaire' ? 4 :
    value === 'epic' || value === 'épique' ? 3 :
    value === 'rare' ? 2 : 1;
}

function comparePriceAscending(left: NftItem, right: NftItem): number {
  const leftPrice = left.priceWei ?? 0n;
  const rightPrice = right.priceWei ?? 0n;
  return leftPrice < rightPrice ? -1 : leftPrice > rightPrice ? 1 : 0;
}

function comparePriceDescending(left: NftItem, right: NftItem): number {
  return comparePriceAscending(right, left);
}
