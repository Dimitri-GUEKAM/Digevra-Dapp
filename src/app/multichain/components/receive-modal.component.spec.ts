import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { CRYPTO_ASSETS } from '../config/assets';
import { MULTICHAIN_NETWORKS } from '../config/networks';
import { ReceiveModalComponent } from './receive-modal.component';

describe('ReceiveModalComponent', () => {
  it('creates a QR for the active network address and warns about network mismatch', async () => {
    const bitcoin = CRYPTO_ASSETS.find((asset) => asset.id === 'btc-bitcoin');
    if (!bitcoin) throw new Error('Bitcoin asset must be present in the receive catalog.');
    await TestBed.configureTestingModule({
      imports: [ReceiveModalComponent]
    }).compileComponents();

    const fixture = TestBed.createComponent(ReceiveModalComponent);
    const component = fixture.componentInstance;
    component.isOpen = true;
    component.assets = CRYPTO_ASSETS;
    component.networks = MULTICHAIN_NETWORKS;
    component.selectedAsset = bitcoin;
    component.addressResolver = vi.fn().mockReturnValue(
      'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh'
    );
    fixture.detectChanges();
    await component.generateQr();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.currentAsset?.id).toBe('btc-bitcoin');
    expect(fixture.nativeElement.textContent).toContain('Bitcoin Mainnet');
    expect(fixture.nativeElement.textContent).toContain(
      'Un transfert sur un autre réseau peut être perdu.'
    );
    expect(fixture.nativeElement.querySelector('.receive-qr')?.getAttribute('src'))
      .toBe(component.qrCodeDataUrl);
    fixture.destroy();
  });

  it('does not make a QR or invent an address when the selected network has none', async () => {
    await TestBed.configureTestingModule({
      imports: [ReceiveModalComponent]
    }).compileComponents();

    const fixture = TestBed.createComponent(ReceiveModalComponent);
    const component = fixture.componentInstance;
    component.isOpen = true;
    component.assets = CRYPTO_ASSETS;
    component.networks = MULTICHAIN_NETWORKS;
    component.selectedAsset = CRYPTO_ASSETS.find((asset) => asset.id === 'trx-tron') ?? null;
    component.addressResolver = vi.fn().mockReturnValue(null);
    fixture.detectChanges();

    component.onNetworkChange('solana');
    expect(component.networkAssets.map((asset) => asset.symbol)).toEqual(
      expect.arrayContaining(['SOL', 'TRUMP', 'USDT', 'USDC'])
    );
    expect(component.networkAssets.some((asset) => ['JUP', 'BONK'].includes(asset.symbol))).toBe(false);
    component.onNetworkChange('tron');
    expect(component.qrCodeDataUrl).toBe('');
    expect(component.qrError).toContain('Aucune adresse publique');
    expect(fixture.nativeElement.textContent).toContain('Adresse indisponible');
    fixture.destroy();
  });
});
