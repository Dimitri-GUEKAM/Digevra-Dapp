import { Component, EventEmitter, Input, OnInit, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { CryptoAssetVariant, MarketSnapshot } from '../models/asset';

@Component({
  selector: 'app-crypto-asset-list',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './crypto-asset-list.component.html',
  styleUrl: './crypto-asset-list.component.css'
})
export class CryptoAssetListComponent implements OnInit {
  @Input() assets: readonly CryptoAssetVariant[] = [];
  @Input() markets: Readonly<Record<string, MarketSnapshot>> = {};
  @Input() balances: Readonly<Record<string, string | null>> = {};
  @Input() digevraIndicativeRate: number | null = null;
  @Input() compact = false;
  @Output() selected = new EventEmitter<CryptoAssetVariant>();

  search = '';
  showAll = false;
  visibilityOpen = false;
  readonly visibleKey = 'digevra_asset_visibility_v1';
  visible = new Set<string>();

  ngOnInit(): void {
    try {
      const raw = localStorage.getItem(this.visibleKey);
      if (raw) this.visible = new Set<string>(JSON.parse(raw) as string[]);
      else this.visible = new Set(this.assets.filter((asset) => asset.enabled).map((asset) => asset.id));
    } catch {
      this.visible = new Set(this.assets.map((asset) => asset.id));
    }
  }

  get filtered(): readonly CryptoAssetVariant[] {
    const query = this.search.trim().toLowerCase();
    return this.assets.filter((asset) =>
      this.visible.has(asset.id) &&
      (!query || [asset.symbol, asset.name, asset.networkName].some((value) => value.toLowerCase().includes(query)))
    );
  }

  toggleAllAssets(): void {
    this.showAll = !this.showAll;
  }

  toggle(asset: CryptoAssetVariant): void {
    if (this.visible.has(asset.id)) this.visible.delete(asset.id);
    else this.visible.add(asset.id);
    localStorage.setItem(this.visibleKey, JSON.stringify([...this.visible]));
  }

  market(asset: CryptoAssetVariant): MarketSnapshot | undefined {
    return this.markets[asset.coingeckoId ?? ''];
  }

  price(asset: CryptoAssetVariant): number | null {
    if (asset.id === 'dgv-digevra') return this.digevraIndicativeRate;
    return this.market(asset)?.usd ?? null;
  }

  change(asset: CryptoAssetVariant): number | null {
    return this.market(asset)?.change24h ?? null;
  }

  formattedPrice(asset: CryptoAssetVariant): string {
    const price = this.price(asset);
    if (price === null || !Number.isFinite(price)) return 'Cours en attente';
    const value = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: price < 1 ? 6 : 2
    }).format(price);
    const prefix = asset.id === 'dgv-digevra' || this.market(asset)?.stale
      ? '≈ '
      : '';
    return `${prefix}$${value}`;
  }

  priceNote(asset: CryptoAssetVariant): string {
    if (asset.id === 'dgv-digevra') return 'Taux indicatif';
    const snapshot = this.market(asset);
    if (snapshot?.stale) return 'Dernier cours enregistré';
    return snapshot?.usd == null ? 'En attente du fournisseur' : 'Cours de marché';
  }

  balanceNote(asset: CryptoAssetVariant): string {
    const value = this.balances[asset.id];
    if (this.balanceState(asset) === 'loading') return 'Vérification du réseau';
    if (this.balanceState(asset) === 'confirmed') return `${this.balance(asset)} ${asset.symbol}`;
    if (!value) return 'Adresse du réseau à ajouter';
    if (/aucune adresse/i.test(value)) return 'Adresse du réseau à ajouter';
    if (/fournisseur|réseau|lecture/i.test(value)) return 'Lecture du réseau à réessayer';
    return 'Position non vérifiée';
  }

  formattedChange(asset: CryptoAssetVariant): string {
    const change = this.change(asset);
    if (change === null || !Number.isFinite(change)) return 'Variation indisponible';
    const formatted = new Intl.NumberFormat('fr-FR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
      signDisplay: change > 0 ? 'always' : 'auto'
    }).format(change);
    return `${formatted} %`;
  }

  changeTone(asset: CryptoAssetVariant): 'positive' | 'negative' | 'neutral' {
    const change = this.change(asset);
    if (change === null || !Number.isFinite(change) || change === 0) return 'neutral';
    return change > 0 ? 'positive' : 'negative';
  }

  balance(asset: CryptoAssetVariant): string {
    const value = this.balances[asset.id];
    const state = this.balanceState(asset);
    if (state === 'unavailable') return 'Position non suivie';
    if (state === 'loading') return 'Vérification en cours…';
    if (value === null || value === undefined) return 'Position non suivie';
    if (/^[\d]+(?:[.,]\d+)?$/.test(value.trim())) {
      const amount = Number(value.replace(/\s|\u00a0|\u202f/g, '').replace(',', '.'));
      if (Number.isFinite(amount) && amount >= 0) {
        return new Intl.NumberFormat('fr-FR', {
          minimumFractionDigits: asset.id === 'dgv-digevra' ? 2 : 2,
          maximumFractionDigits: asset.id === 'dgv-digevra' ? 2 : 6
        }).format(amount);
      }
    }
    return value;
  }

  balanceState(asset: CryptoAssetVariant): 'confirmed' | 'loading' | 'unavailable' {
    const value = this.balances[asset.id];
    if (value === null || value === undefined) return 'unavailable';
    if (/^(?:solde indisponible|position non suivie|solde temporairement indisponible|adresse à configurer)/i.test(value)) return 'unavailable';
    if (/^Chargement/i.test(value)) return 'loading';
    return 'confirmed';
  }

  usd(asset: CryptoAssetVariant): number | null {
    if (this.balanceState(asset) !== 'confirmed') return null;
    const price = this.price(asset);
    const rawBalance = this.balances[asset.id];
    if (typeof rawBalance !== 'string') {
      return null;
    }
    const normalizedBalance = rawBalance
      .trim()
      .replace(/[\s\u00a0\u202f]/g, '')
      .replace(',', '.');
    if (!/^\d+(?:\.\d+)?$/.test(normalizedBalance)) return null;
    const balance = Number(normalizedBalance);
    if (!Number.isFinite(balance)) return null;
    if (balance === 0) return 0;
    if (price == null) return null;
    return balance * price;
  }
}
