import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { IndexerService } from '../../indexer.service';
import { NetworkService } from '../../network.service';
import { CryptoAssetPageComponent } from './crypto-asset-page.component';
import { MultiChainService } from '../services/multichain.service';
import { MarketService } from '../services/market.service';
import { ActiveWalletStateService } from '../services/active-wallet-state.service';
import { tronAddressFromPrivateKey } from '../tron-address';
import { saveExternalTransaction } from '../../external-transaction-tracking';
import { DIGEVRA_GENESIS_HASH, SnapshotService } from '../../snapshot.service';

describe('CryptoAssetPageComponent', () => {
  it('shows the public DGV balance and history snapshot when live services are offline', async () => {
    localStorage.clear();
    const address = '0x35b4336eF00eD099e030D29f925f2C69FD86b912';
    const transactionHash = `0x${'c'.repeat(64)}`;
    const snapshot = {
      schemaVersion: 1 as const,
      chainId: 20261019 as const,
      genesisHash: DIGEVRA_GENESIS_HASH,
      lastBlockNumber: 69572,
      lastBlockHash: `0x${'d'.repeat(64)}`,
      syncedAt: '2026-12-02T08:06:03.000Z',
      address,
      balanceWei: '4992999999999895000000',
      balanceDgv: '4992.999999999895',
      balanceSource: 'indexed-transfer-reconstruction' as const,
      historyComplete: true,
      transactions: [{
        hash: transactionHash,
        from: address,
        to: '0x72ea0ed8b02a30877e5d5591344534c46d266dc6',
        chainId: 20261019,
        blockNumber: 56634,
        transactionIndex: 0,
        direction: 'outgoing' as const,
        valueWei: '2000000000000000000',
        valueDgv: '2.0',
        gasUsed: '21000',
        effectiveGasPriceWei: '1000',
        feeWei: '21000000',
        feeDgv: '0.000000000021',
        status: 1 as const,
        timestamp: 1795011072
      }]
    };

    await TestBed.configureTestingModule({
      imports: [CryptoAssetPageComponent],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: of(convertToParamMap({
              network: 'digevra',
              assetId: 'dgv-digevra'
            }))
          }
        },
        {
          provide: MultiChainService,
          useValue: { hasBalanceEndpoint: vi.fn().mockReturnValue(true) }
        },
        {
          provide: NetworkService,
          useValue: {
            connect: vi.fn().mockRejectedValue(new Error('RPC offline')),
            getNativeBalance: vi.fn(),
            destroy: vi.fn()
          }
        },
        {
          provide: ActiveWalletStateService,
          useValue: {
            selectedWalletId: 'wallet-a',
            ensurePrimarySelectionRestored: vi.fn().mockReturnValue('wallet-a'),
            resolveAddress: vi.fn().mockReturnValue(address),
            canSign: vi.fn().mockReturnValue(true)
          }
        },
        {
          provide: MarketService,
          useValue: { getSnapshots: vi.fn().mockResolvedValue({}) }
        },
        {
          provide: IndexerService,
          useValue: { getAddressTransactions: vi.fn().mockRejectedValue(new Error('Indexer offline')) }
        },
        {
          provide: SnapshotService,
          useValue: { load: vi.fn().mockResolvedValue({ snapshot, warning: '' }) }
        }
      ]
    }).compileComponents();

    const fixture = TestBed.createComponent(CryptoAssetPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => {
      expect(fixture.componentInstance.balanceState).toBe('available');
    }, { timeout: 3000 });
    fixture.detectChanges();

    expect(fixture.componentInstance.balanceDisplay).toBe('4 993,00');
    expect(fixture.nativeElement.textContent).toContain(transactionHash);
    expect(fixture.nativeElement.textContent).toContain('non revérifié par le RPC');
    expect(fixture.nativeElement.textContent).toContain('données non actualisées');
    expect(fixture.componentInstance.balanceState).toBe('available');
    fixture.destroy();
    localStorage.clear();
  });

  it('shows the confirmed zero balance, market value, and locally tracked EVM history', async () => {
    localStorage.clear();
    const hash = `0x${'a'.repeat(64)}`;
    saveExternalTransaction(localStorage, {
      schemaVersion: 1,
      networkId: 'ethereum',
      chainId: 1,
      sender: '0x1111111111111111111111111111111111111111',
      recipient: '0x2222222222222222222222222222222222222222',
      assetId: 'eth-ethereum',
      symbol: 'ETH',
      amount: '0.0001',
      hash,
      status: 'confirmed',
      updatedAt: new Date().toISOString(),
      blockNumber: 145
    });
    await TestBed.configureTestingModule({
      imports: [CryptoAssetPageComponent],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: of(convertToParamMap({
              network: 'ethereum',
              assetId: 'eth-ethereum'
            }))
          }
        },
        {
          provide: MultiChainService,
          useValue: {
            hasBalanceEndpoint: vi.fn().mockReturnValue(true),
            getNativeBalance: vi.fn().mockResolvedValue('0')
          }
        },
        {
          provide: NetworkService,
          useValue: { connect: vi.fn(), getNativeBalance: vi.fn(), destroy: vi.fn() }
        },
        {
          provide: ActiveWalletStateService,
          useValue: {
            selectedWalletId: 'wallet-a',
            ensurePrimarySelectionRestored: vi.fn().mockReturnValue('wallet-a'),
            resolveAddress: vi.fn().mockReturnValue('0x1111111111111111111111111111111111111111'),
            canSign: vi.fn().mockReturnValue(true)
          }
        },
        {
          provide: MarketService,
          useValue: {
            getSnapshots: vi.fn().mockResolvedValue({})
          }
        },
        {
          provide: IndexerService,
          useValue: { getAddressTransactions: vi.fn().mockResolvedValue({ items: [] }) }
        }
      ]
    }).compileComponents();

    const fixture = TestBed.createComponent(CryptoAssetPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Ethereum ETH');
    expect(fixture.nativeElement.textContent).toContain('0,00 ETH');
    expect(fixture.nativeElement.textContent).toContain('≈ $0.00');
    expect(fixture.componentInstance.canSend).toBe(true);
    expect(fixture.nativeElement.textContent).not.toContain('Chargement…');
    expect(fixture.nativeElement.querySelector('.asset-chart')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('Historique du prix');
    expect(fixture.nativeElement.textContent).toContain(hash);
    expect(fixture.nativeElement.textContent).toContain('0.0001 ETH');
    expect(fixture.nativeElement.querySelector('.asset-transaction a')?.getAttribute('href'))
      .toBe(`https://etherscan.io/tx/${hash}`);
    localStorage.clear();
    fixture.destroy();
  });

  it('shows the active TRON address, QR code, and network warning on receive', async () => {
    const tronAddress = tronAddressFromPrivateKey(`0x${'11'.repeat(32)}`);
    await TestBed.configureTestingModule({
      imports: [CryptoAssetPageComponent],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: of(convertToParamMap({
              network: 'tron',
              assetId: 'trx-tron'
            }))
          }
        },
        {
          provide: MultiChainService,
          useValue: {
            hasBalanceEndpoint: vi.fn().mockReturnValue(true),
            getNativeBalance: vi.fn().mockResolvedValue('0'),
            getTransactions: vi.fn().mockResolvedValue([])
          }
        },
        {
          provide: NetworkService,
          useValue: { connect: vi.fn(), getNativeBalance: vi.fn(), destroy: vi.fn() }
        },
        {
          provide: ActiveWalletStateService,
          useValue: {
            selectedWalletId: 'wallet-a',
            ensurePrimarySelectionRestored: vi.fn().mockReturnValue('wallet-a'),
            resolveAddress: vi.fn().mockReturnValue(tronAddress),
            canSign: vi.fn().mockReturnValue(false)
          }
        },
        {
          provide: MarketService,
          useValue: {
            getSnapshots: vi.fn().mockResolvedValue({ tron: { usd: 0.3, change24h: 1 } })
          }
        },
        {
          provide: IndexerService,
          useValue: { getAddressTransactions: vi.fn().mockResolvedValue({ items: [] }) }
        }
      ]
    }).compileComponents();

    const fixture = TestBed.createComponent(CryptoAssetPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    await fixture.componentInstance.showReceiveAddress();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Adresse de réception · Tron Mainnet');
    expect(fixture.nativeElement.textContent).toContain(
      'Un transfert effectué sur un autre réseau peut être perdu.'
    );
    expect(fixture.nativeElement.textContent).toContain(tronAddress);
    expect(fixture.nativeElement.querySelector('.asset-receive-qr')?.getAttribute('src'))
      .toMatch(/^data:image\/png;base64,/);
    fixture.destroy();
  });
});
