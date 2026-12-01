import { TestBed } from '@angular/core/testing';
import { HashLocationStrategy, LocationStrategy } from '@angular/common';
import { provideRouter, Router, withHashLocation } from '@angular/router';
import { HDNodeWallet, keccak256, Wallet } from 'ethers';
import {
  App,
  evaluatePasswordPolicy,
  readDigevraUserProfile,
  DIGEVRA_PROFILE_STORAGE_KEY,
  formatDgvBalanceDisplay,
  formatDgvBalanceFixedDisplay,
  formatIndicativeDgvUsd,
  DIGEVRA_ACTIVE_NETWORK_STORAGE_KEY,
  DIGEVRA_ACTIVE_VIEW_STORAGE_KEY,
  DIGEVRA_BALANCE_HIDDEN_STORAGE_KEY,
  readDigevraAppPreferences
} from './app';
import { routes } from './app.routes';
import { NetworkService } from './network.service';
import { NETWORKS } from './network-config';
import { IndexerService } from './indexer.service';
import type { IndexedTransaction } from './indexer.service';
import { SnapshotService } from './snapshot.service';
import { MultiChainService } from './multichain/services/multichain.service';
import { MultiChainWalletService } from './multichain/services/multichain-wallet.service';
import { MarketService } from './multichain/services/market.service';
import { ActiveWalletStateService } from './multichain/services/active-wallet-state.service';
import { TransactionEngineService } from './multichain/services/transaction-engine.service';
import { saveExternalTransaction } from './external-transaction-tracking';
import type {
  EvmBroadcastResult,
  PreparedEvmTransfer
} from './multichain/adapters/evm-transaction.adapter';
import { afterEach, vi } from 'vitest';
import {
  PRIMARY_WALLET_ID,
  readStoredWalletAccounts,
  SELECTED_WALLET_STORAGE_KEY,
  WALLET_ACCOUNTS_STORAGE_KEY
} from './wallet-store';
import {
  readTrackedTransaction,
  saveTrackedTransaction,
  TrackedTransaction
} from './transaction-tracking';

function configureMockTransfer(
  app: App,
  options: {
    receipt?: {
      hash: string;
      blockNumber: number;
      blockHash: string;
      status: number;
    } | null;
    broadcast?: () => Promise<{ hash: string }>;
  } = {}
) {
  const signedTransaction = `0x${'12'.repeat(100)}`;
  const hash = keccak256(signedTransaction);
  const blockHash = `0x${'b'.repeat(64)}`;
  const signTransaction = vi.fn().mockResolvedValue(signedTransaction);
  const provider = {
    getNetwork: vi.fn().mockResolvedValue({ chainId: 20261019n }),
    getCode: vi.fn().mockResolvedValue('0x'),
    getBalance: vi.fn().mockResolvedValue(100n * 10n ** 18n),
    getTransactionCount: vi.fn().mockResolvedValue(2),
    broadcastTransaction: vi.fn().mockImplementation(
      options.broadcast ?? (async () => ({ hash }))
    ),
    getTransactionReceipt: vi.fn().mockImplementation(
      async () => options.receipt ?? null
    ),
    getBlock: vi.fn().mockResolvedValue({ hash: blockHash }),
    getFeeData: vi.fn().mockResolvedValue({
      gasPrice: 1_000_000_000n,
      maxFeePerGas: null,
      maxPriorityFeePerGas: null
    }),
    estimateGas: vi.fn().mockResolvedValue(21_000n),
    destroy: vi.fn()
  };
  const signer = {
    address: '0x1111111111111111111111111111111111111111',
    connect: vi.fn(() => ({
      signTransaction
    }))
  };
  (app as any).rpcProvider = provider;
  (app as any).unlockedWallet = signer;
  app.rpcConnected = true;
  app.walletConnecte = true;
  app.adresseWallet = signer.address;
  app.adresseDestinataire = '0x2222222222222222222222222222222222222222';
  app.montantEnvoi = 1.25;
  vi.spyOn(TestBed.inject(NetworkService), 'getNativeBalance')
    .mockResolvedValue('98.7499748');
  return { provider, signer, signedTransaction, signTransaction, hash, blockHash };
}

describe('App', () => {
  let runtimeConfigBeforeTest = globalThis.DIGEVRA_CONFIG;

  beforeEach(async () => {
    localStorage.clear();
    runtimeConfigBeforeTest = globalThis.DIGEVRA_CONFIG;
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter(routes, withHashLocation()), {
        provide: NetworkService,
        useValue: {
          connect: vi.fn().mockRejectedValue(new Error('RPC unavailable')),
          getNativeBalance: vi.fn(),
          getTokenBalance: vi.fn(),
          destroy: vi.fn()
        }
      }, {
        provide: IndexerService,
        useValue: {
          getStats: vi.fn().mockResolvedValue({
            state: 'ready',
            chainId: 20261019,
            rpcConnected: true,
            lastIndexedBlock: 100,
            chainHead: 100,
            historyComplete: true
          }),
          getAddressTransactions: vi.fn().mockResolvedValue({
            items: [],
            pagination: { limit: 10, offset: 0, total: 0, hasMore: false },
            indexer: {
              state: 'ready',
              startBlock: 0,
              lastIndexedBlock: 100,
              chainHead: 100,
              historyComplete: true
            }
          })
        }
      }, {
        provide: SnapshotService,
        useValue: {
          load: vi.fn().mockResolvedValue({ snapshot: null, warning: '' }),
          saveLocal: vi.fn(),
          readLocal: vi.fn().mockReturnValue(null)
        }
      }, {
        provide: MultiChainService,
        useValue: {
          networks: [],
          getNetwork: vi.fn(),
          isValidAddress: vi.fn().mockReturnValue(false),
          hasBalanceEndpoint: vi.fn().mockReturnValue(false),
          getNativeBalance: vi.fn(),
          getTokenBalance: vi.fn()
        }
      }, {
        provide: MultiChainWalletService,
        useValue: {
          deriveAccounts: vi.fn().mockReturnValue([]),
          createWatchAccount: vi.fn().mockReturnValue([])
        }
      }, {
        provide: MarketService,
        useValue: {
          getSnapshots: vi.fn().mockResolvedValue({})
        }
      }]
    })
      .compileComponents();
  });

  afterEach(() => {
    globalThis.DIGEVRA_CONFIG = runtimeConfigBeforeTest;
    localStorage.clear();
  });

  it('requires eight characters, a letter, a digit, and matching confirmation for new passwords', () => {
    expect(evaluatePasswordPolicy('Dgv12345', 'Dgv12345')).toMatchObject({
      minLength: true,
      letter: true,
      digit: true,
      confirmed: true,
      valid: true
    });
    expect(evaluatePasswordPolicy('password1', 'password1')).toMatchObject({
      letter: true,
      digit: true,
      valid: true
    });
    expect(evaluatePasswordPolicy('12345678', '12345678').letter).toBe(false);
    expect(evaluatePasswordPolicy('password', 'password').digit).toBe(false);
    expect(evaluatePasswordPolicy('Abc123', 'Abc123').minLength).toBe(false);
    expect(evaluatePasswordPolicy('Dgv12345', 'Dgv12346').confirmed).toBe(false);
  });

  it('opens password-only sign-in when a local wallet exists', () => {
    const vaultKey = 'digevra_vault_v1';
    const previousVault = localStorage.getItem(vaultKey);
    const connectedAddressKey = 'digevra_connected_address';
    const previousConnectedAddress = localStorage.getItem(connectedAddressKey);
    localStorage.removeItem(connectedAddressKey);
    localStorage.setItem(vaultKey, 'encrypted-wallet-placeholder');
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    const loginButton = fixture.nativeElement.querySelector('.auth-login-link') as HTMLButtonElement;
    loginButton.click();
    fixture.detectChanges();

    const auth = fixture.nativeElement as HTMLElement;
    expect(auth.querySelector('input[autocomplete="current-password"]')).not.toBeNull();
    expect(auth.querySelector('input[autocomplete="nickname"]')).toBeNull();
    expect(auth.querySelector('input[autocomplete="new-password"]')).toBeNull();
    expect(auth.querySelector('textarea')).toBeNull();

    fixture.destroy();
    if (previousVault === null) localStorage.removeItem(vaultKey);
    else localStorage.setItem(vaultKey, previousVault);
    if (previousConnectedAddress === null) localStorage.removeItem(connectedAddressKey);
    else localStorage.setItem(connectedAddressKey, previousConnectedAddress);
  });

  it('persists and reads a local user profile without storing secrets', () => {
    const storage = localStorage;
    storage.removeItem(DIGEVRA_PROFILE_STORAGE_KEY);
    storage.setItem(DIGEVRA_PROFILE_STORAGE_KEY, JSON.stringify({
      username: ' Dimitri ',
      selectedWalletId: 'digevra-primary',
      recoverySaved: false
    }));
    expect(readDigevraUserProfile(storage)).toEqual({
      username: 'Dimitri',
      selectedWalletId: 'digevra-primary',
      recoverySaved: false
    });
    storage.removeItem(DIGEVRA_PROFILE_STORAGE_KEY);
  });

  it('formats an indicative DGV conversion with dollars and grouped cents', () => {
    expect(formatIndicativeDgvUsd('5000', 0.25)).toBe('≈ $1,250.00');
    expect(formatIndicativeDgvUsd('1000', 0.25)).toBe('≈ $250.00');
    expect(formatIndicativeDgvUsd('0', 0.25)).toBe('≈ $0.00');
    expect(formatIndicativeDgvUsd('5000', 0.25015)).toBe('≈ $1,250.75');
    expect(formatIndicativeDgvUsd('5000', null)).toBeNull();
    expect(formatIndicativeDgvUsd('5000', 0)).toBeNull();
    expect(formatIndicativeDgvUsd('not-a-balance', 0.25)).toBeNull();
    expect(formatIndicativeDgvUsd('9007199254740993', 0.25))
      .toBe('≈ $2,251,799,813,685,248.25');
    expect(formatDgvBalanceDisplay('5000.0')).toBe('5 000');
    expect(formatDgvBalanceDisplay('1000000.250000')).toBe('1 000 000,25');
    expect(formatDgvBalanceFixedDisplay('4994.999999999916')).toBe('4 995,00');
    expect(formatDgvBalanceFixedDisplay('1000000.254')).toBe('1 000 000,25');
  });

  it('updates the indicative display with the live or matching snapshot balance only', () => {
    const config = globalThis.DIGEVRA_CONFIG;
    try {
      globalThis.DIGEVRA_CONFIG = {
        deploymentMode: 'demo',
        chainId: 20261019,
        rpcUrl: '',
        indexerApiUrl: '',
        walletUrl: null,
        explorerUrl: null,
        dgvUsdIndicativeRate: 0.25
      };
      const fixture = TestBed.createComponent(App);
      const app = fixture.componentInstance;
      app.rpcConnected = true;
      app.soldeEth = '5000';
      expect(app.dgvUsdEstimatedValue).toBe('≈ $1,250.00');

      app.soldeEth = '6000';
      expect(app.dgvUsdEstimatedValue).toBe('≈ $1,500.00');
      globalThis.DIGEVRA_CONFIG = {
        ...globalThis.DIGEVRA_CONFIG!,
        dgvUsdIndicativeRate: 0.5
      };
      expect(app.dgvUsdEstimatedValue).toBe('≈ $3,000.00');
      app.soldeEth = '0';
      expect(app.dgvUsdEstimatedValue).toBe('≈ $0.00');
      globalThis.DIGEVRA_CONFIG = {
        ...globalThis.DIGEVRA_CONFIG!,
        dgvUsdIndicativeRate: 0.25
      };

      app.rpcConnected = false;
      app.adresseWallet = '0x35b4336eF00eD099e030D29f925f2C69FD86b912';
      app.snapshot = {
        schemaVersion: 1,
        chainId: 20261019,
        genesisHash: '0xb6448c0fac400f410a13813a9757faec163bb41d9a75e454466ba2c3116ed04e',
        lastBlockNumber: 30698,
        lastBlockHash: `0x${'a'.repeat(64)}`,
        syncedAt: '2026-01-01T00:00:00.000Z',
        address: app.adresseWallet,
        balanceWei: '5000000000000000000000',
        balanceDgv: '5000.0',
        historyComplete: true,
        transactions: []
      };
      expect(app.dgvUsdEstimatedValue).toBe('≈ $1,250.00');

      app.adresseWallet = '0xEe0a8b0441A0559760eC384313fcAf8cC582Bb75';
      expect(app.dgvUsdEstimatedValue).toBeNull();
      app.activeNetworkKey = 'ethereum-sepolia';
      expect(app.dgvUsdEstimatedValue).toBeNull();
      fixture.destroy();
    } finally {
      globalThis.DIGEVRA_CONFIG = config;
    }
  });

  it('shows a market-valued multi-asset total without including indicative DGV', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.cryptoMarkets = { bitcoin: { usd: 20_000, change24h: null } };
    Object.assign(app, { cryptoBalancesByAsset: {
        'btc-bitcoin': '0.5',
        'dgv-digevra': '100000'
      } });

    expect(app.portfolioTotalPresentation).toBe('$10,000.00');
    expect(app.portfolioTotalIsPartial).toBe(true);
    fixture.destroy();
  });

  it('opens the home send flow on token selection and asks for a network for multi-network tokens', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.walletConnecte = true;
    app.recoverySaved = true;
    fixture.detectChanges();

    (fixture.nativeElement.querySelector('.v3-action') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(app.panneauTransfert).toBe('selectionner-token');
    expect(fixture.nativeElement.querySelector('#send-selector-title')?.textContent)
      .toContain('Sélectionner le token');
    expect(app.sendTokenOptions.some((asset) => asset.symbol === 'DGV')).toBe(true);

    const usdtOption = Array.from(
      fixture.nativeElement.querySelectorAll('.send-asset-option') as NodeListOf<HTMLButtonElement>
    ).find((option) => option.textContent?.includes('USDT'));
    expect(usdtOption).toBeDefined();
    usdtOption?.click();
    fixture.detectChanges();
    expect(app.panneauTransfert).toBe('selectionner-reseau');
    expect(app.sendNetworkOptions.filter((asset) => asset.symbol === 'USDT').length)
      .toBeGreaterThan(1);
    expect(fixture.nativeElement.querySelector('#send-network-title')?.textContent)
      .toContain('Sélectionner le réseau');
    expect(fixture.nativeElement.textContent).toContain('Tron TRC-20');
    fixture.destroy();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('excludes a stale DGV snapshot from the market-valued portfolio total', async () => {
    const config = globalThis.DIGEVRA_CONFIG;
    globalThis.DIGEVRA_CONFIG = {
      deploymentMode: 'demo',
      chainId: 20261019,
      rpcUrl: '',
      indexerApiUrl: '',
      walletUrl: null,
      explorerUrl: null,
      dgvUsdIndicativeRate: 0.25
    };
    localStorage.removeItem('digevra_connected_address');
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    vi.spyOn(app, 'changerReseau').mockResolvedValue(undefined);
    app.walletConnecte = true;
    app.vueActive = 'wallet';
    app.adresseWallet = '0x35b4336eF00eD099e030D29f925f2C69FD86b912';
    app.snapshot = {
      schemaVersion: 1,
      chainId: 20261019,
      genesisHash: '0xb6448c0fac400f410a13813a9757faec163bb41d9a75e454466ba2c3116ed04e',
      lastBlockNumber: 30698,
      lastBlockHash: `0x${'a'.repeat(64)}`,
      syncedAt: '2026-01-01T00:00:00.000Z',
      address: app.adresseWallet,
      balanceWei: '5000000000000000000000',
      balanceDgv: '5000.0',
      historyComplete: true,
      transactions: []
    };
    fixture.detectChanges();
    await fixture.whenStable();
    app.soldeDgvDisplay = '5000.0';
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(app.snapshotVisible).toBe(true);
    expect(app.walletConnecte).toBe(true);
    expect(compiled.querySelector('.v3-balance-number')?.textContent)
      .toContain('$0.00');
    expect(compiled.querySelector('.v3-balance-footer')?.textContent)
      .toContain('Estimation partielle');
    expect(compiled.querySelector('.v3-snapshot-stale')).toBeNull();
    expect(compiled.querySelector('.v3-action:not(.v3-coming-soon)')?.hasAttribute('disabled'))
      .toBe(false);
    expect(app.rpcConnected).toBe(false);
    fixture.destroy();
    globalThis.DIGEVRA_CONFIG = config;
  });

  it('does not expose a snapshot for a different selected address or network', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.adresseWallet = '0x35b4336eF00eD099e030D29f925f2C69FD86b912';
    app.snapshot = {
      schemaVersion: 1,
      chainId: 20261019,
      genesisHash: '0xb6448c0fac400f410a13813a9757faec163bb41d9a75e454466ba2c3116ed04e',
      lastBlockNumber: 30698,
      lastBlockHash: `0x${'a'.repeat(64)}`,
      syncedAt: '2026-01-01T00:00:00.000Z',
      address: '0xEe0a8b0441A0559760eC384313fcAf8cC582Bb75',
      balanceWei: '5000000000000000000000',
      balanceDgv: '5000.0',
      historyComplete: true,
      transactions: []
    };
    expect(app.snapshotVisible).toBe(false);
    app.snapshot.address = app.adresseWallet;
    app.activeNetworkKey = 'ethereum-sepolia';
    expect(app.snapshotVisible).toBe(false);
    fixture.destroy();
  });

  it('renders the DIGEVRA auth screen without a settings button', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.auth-card h1')?.textContent)
      .toContain('WELCOME TO DIGEVRA');
    expect(compiled.querySelector('.auth-logo')?.getAttribute('src'))
      .toBe('digevra-logo.png');
    expect(compiled.querySelector('.auth-illustration')).toBeNull();
    expect(compiled.querySelector('.auth-card .auth-intro')?.textContent)
      .toContain('Votre passerelle vers un nouvel écosystème financier décentralisé.');
    expect(compiled.querySelector('.welcome-screen')).toBeNull();
    expect(compiled.querySelectorAll('.auth-options > .auth-primary, .auth-options > .auth-secondary'))
      .toHaveLength(2);
    expect(compiled.querySelector('.auth-login-prompt')?.textContent)
      .toContain('Déjà un compte ?');
    expect(compiled.querySelector('.auth-login-link')?.textContent)
      .toContain('Se connecter');
    expect(compiled.querySelector('.auth-back')).toBeNull();
    expect(compiled.querySelector('.auth-settings-button')).toBeNull();
    expect(compiled.querySelector('#auth-settings-panel')).toBeNull();
    fixture.destroy();
  });

  it('uses the DIGEVRA mark in the wallet header and not on the total portfolio card', () => {
    const fixture = TestBed.createComponent(App);
    fixture.componentInstance.walletConnecte = true;
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.v3-brand-logo')?.getAttribute('src'))
      .toBe('digevra-mark.png');
    expect(compiled.querySelector('.v3-balance-art')).toBeNull();
    fixture.destroy();
  });

  it('opens the configured local Explorer from the Wallet', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    app.walletConnecte = true;
    fixture.detectChanges();

    const explorerButton = fixture.nativeElement.querySelector(
      '.v3-desktop-nav .v3-explorer-nav'
    ) as HTMLButtonElement | null;
    expect(explorerButton?.textContent).toContain('Explorer');
    explorerButton?.click();

    expect(open).toHaveBeenCalledWith(
      'http://localhost:4201/#/',
      '_blank',
      'noopener,noreferrer'
    );
    fixture.destroy();
  });

  it('opens transaction, block, and address links using the Explorer hash routes', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const open = vi.spyOn(window, 'open').mockReturnValue(null);

    app.ouvrirTransaction(`0x${'a'.repeat(64)}`);
    app.ouvrirBloc(27640);
    app.ouvrirAdresse('0x1111111111111111111111111111111111111111');

    expect(open).toHaveBeenNthCalledWith(
      1,
      `http://localhost:4201/#/transaction/0x${'a'.repeat(64)}`,
      '_blank',
      'noopener,noreferrer'
    );
    expect(open).toHaveBeenNthCalledWith(
      2,
      'http://localhost:4201/#/block/27640',
      '_blank',
      'noopener,noreferrer'
    );
    expect(open).toHaveBeenNthCalledWith(
      3,
      'http://localhost:4201/#/address/0x1111111111111111111111111111111111111111',
      '_blank',
      'noopener,noreferrer'
    );
    fixture.destroy();
  });

  it('preserves the legacy vault while adding watch, private-key, and selected mnemonic accounts', async () => {
    const storageKeys = [
      'digevra_vault_v1',
      WALLET_ACCOUNTS_STORAGE_KEY,
      SELECTED_WALLET_STORAGE_KEY
    ];
    const previousStorage = new Map(
      storageKeys.map((key) => [key, localStorage.getItem(key)])
    );
    const password = 'multi-wallet test password only';
    const primary = new Wallet(`0x${'2'.repeat(64)}`);
    const encryptedPrimary = await primary.encrypt(password);
    const privateKey = `0x${'1'.repeat(64)}`;
    const importedPrivateWallet = new Wallet(privateKey);
    const testPhrase = 'test test test test test test test test test test test junk';
    const phraseAccount0 = new Wallet(`0x${'3'.repeat(64)}`);
    const phraseAccount1 = new Wallet(`0x${'4'.repeat(64)}`);
    const phraseDerivation = vi.spyOn(HDNodeWallet, 'fromPhrase')
      .mockImplementation((_phrase, _password, path) =>
        (path?.endsWith('/0') ? phraseAccount0 : phraseAccount1) as unknown as HDNodeWallet
      );
    localStorage.setItem('digevra_vault_v1', encryptedPrimary);
    localStorage.removeItem(WALLET_ACCOUNTS_STORAGE_KEY);
    localStorage.removeItem(SELECTED_WALLET_STORAGE_KEY);

    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const networkService = TestBed.inject(NetworkService);
    const indexerService = TestBed.inject(IndexerService);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/settings');
    const provider = {
      getNetwork: vi.fn().mockResolvedValue({ chainId: 20261019n }),
      destroy: vi.fn()
    };
    vi.mocked(networkService.getNativeBalance).mockImplementation(
      async (_provider, address) => address.toLowerCase() ===
        importedPrivateWallet.address.toLowerCase()
        ? '2.5'
        : '1.25'
    );
    (app as unknown as { rpcProvider: typeof provider }).rpcProvider = provider;
    app.rpcConnected = true;
    try {
      app.authPassword = password;
      await app.deverrouiller();
      expect(app.vaultUnlocked).toBe(true);
      expect(router.url).toBe('/settings');
      expect(app.walletAccounts).toHaveLength(1);
      expect(app.walletAccounts[0].address).toBe(primary.address);
      expect(app.adresseWallet).toBe(primary.address);

      app.ouvrirGestionnairePortefeuilles();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.wallet-manager-panel'))
        .toBeTruthy();

      app.ouvrirAjoutPortefeuille('watch');
      app.walletNameInput = 'Lecture seule';
      app.walletAddressInput = '0x0000000000000000000000000000000000000022';
      await app.ajouterPortefeuille();
      app.rpcConnected = true;
      (app as unknown as { rpcProvider: typeof provider }).rpcProvider = provider;
      await app.chargerSoldePortefeuilles();
      const watch = app.walletAccounts.find((account) => account.kind === 'watch');
      expect(watch).toBeTruthy();
      expect(networkService.getNativeBalance).toHaveBeenCalled();
      expect(watch?.balanceDgv).toBe('1.25');
      expect(app.activeWalletReadOnly).toBe(true);
      app.ouvrirEnvoi();
      expect(app.panneauTransfert).toBe('aucun');
      expect(app.messageTransaction).toContain('lecture seule');

      app.ouvrirAjoutPortefeuille('private-key');
      app.walletNameInput = 'Clé de test';
      app.walletPrivateKeyInput = privateKey;
      app.previsualiserClePrivee();
      expect(app.walletPrivateKeyPreview).toBe(importedPrivateWallet.address);
      app.walletVaultPassword = password;
      await app.ajouterPortefeuille();
      const privateAccount = app.walletAccounts.find(
        (account) => account.kind === 'private-key'
      );
      expect(privateAccount?.address).toBe(importedPrivateWallet.address);
      expect(privateAccount?.balanceDgv).toBe('2.5');
      expect(app.adresseWallet).toBe(importedPrivateWallet.address);

      app.ouvrirAjoutPortefeuille('mnemonic');
      app.walletNameInput = 'Récupération de test';
      app.walletMnemonicInput = testPhrase;
      app.previsualiserPhrase();
      expect(app.walletMnemonicPreviews.map((entry) => entry.address))
        .toContain(phraseAccount0.address);
      expect(app.walletMnemonicPreviews.map((entry) => entry.address))
        .toContain(phraseAccount1.address);
      app.walletMnemonicPreviews.forEach((entry) => {
        entry.selected = entry.index < 2;
      });
      app.walletVaultPassword = password;
      await app.ajouterPortefeuille();
      const mnemonicAccounts = app.walletAccounts.filter(
        (account) => account.kind === 'mnemonic'
      );
      expect(mnemonicAccounts.map((account) => account.address))
        .toEqual([phraseAccount0.address, phraseAccount1.address]);
      expect(app.walletAccounts).toHaveLength(5);
      expect(app.walletAccounts.find(
        (account) => account.id === PRIMARY_WALLET_ID
      )?.address).toBe(primary.address);
      expect(app.selectedWalletId).toBe(mnemonicAccounts[0].id);
      expect(app.adresseWallet).toBe(phraseAccount0.address);

      const persisted = readStoredWalletAccounts(localStorage);
      expect(persisted).toHaveLength(5);
      expect(persisted.find((account) => account.kind === 'watch')?.encryptedJson)
        .toBeUndefined();
      expect(persisted.filter(
        (account) => account.kind === 'private-key' || account.kind === 'mnemonic'
      ).every((account) => Boolean(account.encryptedJson))).toBe(true);
      const persistedText = localStorage.getItem(WALLET_ACCOUNTS_STORAGE_KEY) ?? '';
      expect(persistedText).not.toContain(privateKey);
      expect(persistedText).not.toContain(testPhrase);
      expect(localStorage.getItem('digevra_vault_v1')).toBe(encryptedPrimary);
      expect(localStorage.getItem(SELECTED_WALLET_STORAGE_KEY))
        .toBe(mnemonicAccounts[0].id);

      await app.selectionnerPortefeuille(PRIMARY_WALLET_ID);
      expect(app.adresseWallet).toBe(primary.address);
      await app.selectionnerPortefeuille(watch!.id);
      expect(app.activeWalletReadOnly).toBe(true);
      await app.chargerHistorique(0);
      expect(indexerService.getAddressTransactions)
        .toHaveBeenLastCalledWith(watch!.address, 10, 0);

      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.wallet-manager-trigger'))
        .toBeTruthy();
      expect(fixture.nativeElement.textContent).toContain('Lecture seule');
      app.verrouiller();
      expect(app.vaultUnlocked).toBe(false);
      expect(app.walletAccounts).toHaveLength(0);
      expect(app.walletPrivateKeyInput).toBe('');
      expect(app.walletMnemonicInput).toBe('');
      expect(localStorage.getItem('digevra_vault_v1')).toBe(encryptedPrimary);

      app.authPassword = password;
      await app.deverrouiller();
      expect(app.vaultUnlocked).toBe(true);
      expect(app.selectedWalletId).toBe(watch!.id);
      await app.selectionnerPortefeuille(privateAccount!.id);
      expect(app.adresseWallet).toBe(importedPrivateWallet.address);
      await app.selectionnerPortefeuille(mnemonicAccounts[1].id);
      expect(app.adresseWallet).toBe(phraseAccount1.address);
    } finally {
      fixture.destroy();
      phraseDerivation.mockRestore();
      for (const [key, value] of previousStorage) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    }
  }, 180000);

  it('renders a compact wallet home with actions, one asset list, and Explorer navigation', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.walletConnecte = true;
    app.adresseWallet = '0x1111111111111111111111111111111111111111';

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    const orderedSections = [
      compiled.querySelector('.v3-topbar'),
      compiled.querySelector('.v3-balance'),
      compiled.querySelector('.v3-actions'),
      compiled.querySelector('.crypto-list'),
      compiled.querySelector('.v3-mobile-nav')
    ];
    expect(orderedSections.every((section) => section !== null)).toBe(true);
    for (let index = 0; index < orderedSections.length - 1; index += 1) {
      expect(
        orderedSections[index]!.compareDocumentPosition(orderedSections[index + 1]!)
          & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    }
    expect(compiled.querySelector('.v3-network')).toBeNull();
    expect(compiled.querySelector('.v3-recent')).toBeNull();
    expect(compiled.querySelector('.v3-explorer-banner')).toBeNull();
    expect(compiled.querySelector('app-multichain-assets')).toBeNull();
    expect(compiled.querySelector('.v3-mobile-nav .v3-explorer-nav')).toBeTruthy();
    expect(compiled.textContent).not.toMatch(/\{\{|\}\}/);
    expect(compiled.querySelector('.v3-greeting')?.textContent)
      .toContain(`Bonjour ${app.welcomeName}`);
    expect(compiled.querySelector('.v3-balance-toggle')).toBeTruthy();
    expect(compiled.querySelector('.network-pill')).toBeNull();
    expect(compiled.querySelector('.v3-content')?.textContent)
      .not.toContain(app.adresseWallet);

    expect(compiled.querySelectorAll('.v3-actions .v3-action')).toHaveLength(4);
    expect(compiled.querySelector('.v3-coming-soon[aria-label="Swapper, bientôt disponible"]'))
      .toBeTruthy();
    expect(compiled.querySelector('.v3-coming-soon[aria-label="Acheter, bientôt disponible"]'))
      .toBeTruthy();
    expect(Array.from(compiled.querySelectorAll('.v3-mobile-nav button'))
      .map((button) => button.textContent?.trim()))
      .toEqual(['⌂Accueil', 'Activité', '◇NFT', 'Explorer', '•••Plus']);
    expect(compiled.querySelector('.v3-desktop-nav button:nth-child(2)')?.textContent)
      .toContain('Activité');
    expect(compiled.querySelector('.v3-desktop-nav button:nth-child(2) svg'))
      .not.toBeNull();
    fixture.destroy();
  });

  it('opens an asset as a dedicated router page and returns to the wallet home', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.walletConnecte = true;
    fixture.detectChanges();
    const asset = app.cryptoAssets.find((item) => item.id === 'btc-bitcoin')!;

    app.ouvrirCryptoAsset(asset);
    await TestBed.inject(Router).navigateByUrl(`/asset/${asset.networkId}/${asset.id}`);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(app.assetRouteActive).toBe(true);
    expect(fixture.nativeElement.querySelector('.app')).toBeNull();
    expect(fixture.nativeElement.querySelector('.asset-page h1')?.textContent)
      .toContain('Bitcoin');
    expect(fixture.nativeElement.textContent).not.toMatch(/\{\{|\}\}/);

    await TestBed.inject(Router).navigateByUrl('/');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(app.assetRouteActive).toBe(false);
    expect(fixture.nativeElement.querySelector('.app')).not.toBeNull();
    fixture.destroy();
  });

  it('shows an accessible coming-soon message for the NFT navigation item', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;

    app.afficherBientotDisponible('NFT');

    expect(app.messageNavigation).toBe('NFT — bientôt disponible.');
    fixture.destroy();
  });

  it('uses the URL as the source of truth for activity, settings, and NFT navigation', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const router = TestBed.inject(Router);
    app.walletConnecte = true;
    fixture.detectChanges();

    await router.navigateByUrl('/activity');
    fixture.detectChanges();
    expect(app.vueActive).toBe('activite');
    expect(router.url).toBe('/activity');

    await router.navigateByUrl('/settings');
    fixture.detectChanges();
    expect(app.vueActive).toBe('parametres');
    expect(router.url).toBe('/settings');

    app.ouvrirNft();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(app.vueActive).toBe('nft');
    expect(router.url).toBe('/nft');
    expect(fixture.nativeElement.textContent).toContain(
      'Cette fonctionnalité sera bientôt disponible.'
    );

    await router.navigateByUrl('/');
    fixture.destroy();
  });

  it('uses hash URLs so GitHub Pages can reload internal routes without path 404s', () => {
    const locationStrategy = TestBed.inject(LocationStrategy);

    expect(locationStrategy).toBeInstanceOf(HashLocationStrategy);
    expect(locationStrategy.prepareExternalUrl('/activity')).toContain('#/activity');
    expect(locationStrategy.prepareExternalUrl('/settings')).toContain('#/settings');
  });

  it('shows an accessible notification status from the header action', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;

    app.afficherNotifications();

    expect(app.messageNavigation).toBe('Aucune nouvelle notification.');
    fixture.destroy();
  });

  it('loads the active wallet history page and exposes indexer completeness', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const address = '0x1111111111111111111111111111111111111111';
    const getAddressTransactions = vi.mocked(
      TestBed.inject(IndexerService).getAddressTransactions
    );
    getAddressTransactions.mockResolvedValue({
      items: [],
      pagination: { limit: 10, offset: 20, total: 25, hasMore: true },
      indexer: {
        state: 'ready',
        startBlock: 0,
        lastIndexedBlock: 125,
        chainHead: 125,
        historyComplete: true
      }
    });
    app.adresseWallet = address;

    await app.chargerHistorique(2);

    expect(getAddressTransactions).toHaveBeenCalledWith(address, 10, 20);
    expect(app.transactionsPage).toBe(2);
    expect(app.transactionsTotal).toBe(25);
    expect(app.transactionsState).toBe('ready');
    expect(app.transactionsIndexedThrough).toBe(125);
    expect(app.transactionsHistoryComplete).toBe(true);
    expect(app.transactionsLoading).toBe(false);
    fixture.destroy();
  });

  it('loads the next history page when pagination is requested', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const address = '0x1111111111111111111111111111111111111111';
    const getAddressTransactions = vi.mocked(
      TestBed.inject(IndexerService).getAddressTransactions
    );
    getAddressTransactions.mockResolvedValue({
      items: [],
      pagination: { limit: 10, offset: 10, total: 25, hasMore: true },
      indexer: {
        state: 'ready',
        startBlock: 0,
        lastIndexedBlock: 125,
        chainHead: 125,
        historyComplete: true
      }
    });
    app.adresseWallet = address;
    app.transactionsTotal = 25;

    app.pageHistorique(1);
    await Promise.resolve();
    await Promise.resolve();

    expect(getAddressTransactions).toHaveBeenCalledWith(address, 10, 10);
    expect(app.transactionsPage).toBe(1);
    fixture.destroy();
  });

  it('renders indexed wallet transactions on the activity page', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.walletConnecte = true;
    app.adresseWallet = '0x1111111111111111111111111111111111111111';
    const transaction = {
      hash: `0x${'a'.repeat(64)}`,
      blockNumber: 123,
      transactionIndex: 0,
      from: app.adresseWallet,
      to: '0x2222222222222222222222222222222222222222',
      valueWei: '10000000000000000',
      valueDgv: '0.01',
      gasUsed: '21000',
      effectiveGasPriceWei: '1000',
      feeWei: '21000000',
      feeDgv: '0.000000000021',
      status: 1,
      timestamp: 1_700_000_000
    } satisfies IndexedTransaction;
    const receivedTransaction = {
      ...transaction,
      hash: `0x${'b'.repeat(64)}`,
      from: '0x3333333333333333333333333333333333333333',
      to: app.adresseWallet,
      valueDgv: '1.2'
    } satisfies IndexedTransaction;
    app.transactions = [transaction, receivedTransaction];

    fixture.detectChanges();
    await TestBed.inject(Router).navigateByUrl('/activity');
    await fixture.whenStable();
    fixture.detectChanges();

    const activity = fixture.nativeElement.querySelector('.activity-full') as HTMLElement;
    expect(activity.querySelectorAll('.activity-row')).toHaveLength(2);
    expect(activity.textContent).toContain('Envoi');
    expect(activity.textContent).toContain('Réception');
    expect(activity.textContent).toContain('Bloc 123');
    expect(activity.textContent).toContain('Frais : 0.000000000021 DGV');
    expect(activity.textContent).toContain('Voir transaction');
    const endpoints = activity.querySelectorAll('.activity-addresses code');
    expect(endpoints).toHaveLength(4);
    expect(endpoints[0].textContent).toContain('0x111111');
    expect(endpoints[1].textContent).toContain('0x222222');
    expect(endpoints[2].textContent).toContain('0x333333');
    expect(endpoints[3].textContent).toContain('0x111111');

    vi.mocked(TestBed.inject(IndexerService).getAddressTransactions)
      .mockResolvedValue({
        items: [transaction],
        pagination: { limit: 10, offset: 0, total: 1, hasMore: false },
        indexer: {
          state: 'ready',
          startBlock: 0,
          lastIndexedBlock: 123,
          chainHead: 123,
          historyComplete: true
        }
      });

    app.vueActive = 'activite';
    await app.chargerHistorique();
    fixture.detectChanges();
    const historyEndpoints = fixture.nativeElement.querySelectorAll(
      '.activity-addresses code'
    );
    expect(historyEndpoints).toHaveLength(2);
    expect(historyEndpoints[0].textContent).toContain('0x111111');
    expect(historyEndpoints[1].textContent).toContain('0x222222');
    fixture.destroy();
  });

  it('masks the balance display without changing its source value', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.walletConnecte = true;
    fixture.detectChanges();
    await fixture.whenStable();

    const toggle = fixture.nativeElement.querySelector(
      '.v3-balance-toggle:not(.v3-balance-currency-toggle)'
    ) as HTMLButtonElement;
    const sourceBalance = app.soldeDgvDisplay;
    toggle.click();
    fixture.detectChanges();
    expect(app.soldeMasque).toBe(true);
    expect(toggle.getAttribute('aria-label')).toBe('Afficher le solde');
    expect(fixture.nativeElement.querySelector('.v3-balance-number')
      ?.textContent).toContain('••••••');

    toggle.click();
    fixture.detectChanges();
    expect(app.soldeMasque).toBe(false);
    expect(toggle.getAttribute('aria-label')).toBe('Masquer le solde');
    expect(app.soldeDgvDisplay).toBe(sourceBalance);
    fixture.destroy();
  });

  it('reports an indexer failure instead of presenting it as an empty history', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    vi.mocked(TestBed.inject(IndexerService).getAddressTransactions)
      .mockRejectedValue(new Error('Indexer unavailable.'));
    app.adresseWallet = '0x1111111111111111111111111111111111111111';
    app.transactionsHistoryComplete = true;

    await app.chargerHistorique();

    expect(app.transactionsError).toBe('Indexer unavailable.');
    expect(app.transactionsState).toBe('degraded');
    expect(app.transactionsHistoryComplete).toBe(false);
    expect(app.transactions).toEqual([]);
    expect(app.transactionsLoading).toBe(false);
    fixture.destroy();
  });

  it('uses only the matching cached snapshot when the indexer is unavailable', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const address = '0x1111111111111111111111111111111111111111';
    const snapshot = {
      schemaVersion: 1 as const,
      chainId: 20261019 as const,
      genesisHash: '0xb6448c0fac400f410a13813a9757faec163bb41d9a75e454466ba2c3116ed04e',
      lastBlockNumber: 145,
      lastBlockHash: `0x${'a'.repeat(64)}`,
      syncedAt: '2026-11-19T10:00:00.000Z',
      address,
      balanceWei: '1000000000000000000',
      balanceDgv: '1.0',
      historyComplete: true,
      transactions: [{
        hash: `0x${'b'.repeat(64)}`,
        from: address,
        to: '0x2222222222222222222222222222222222222222',
        blockNumber: 145,
        transactionIndex: 0,
        direction: 'outgoing' as const,
        valueWei: '1000000000000000000',
        valueDgv: '1.0',
        gasUsed: '21000',
        effectiveGasPriceWei: '1',
        feeWei: '21000',
        feeDgv: '0.000000000000021',
        status: 1 as const,
        timestamp: 1_763_555_200
      }]
    };
    vi.mocked(TestBed.inject(IndexerService).getAddressTransactions)
      .mockRejectedValue(new Error('Indexer unavailable.'));
    app.adresseWallet = address;
    app.snapshot = snapshot;

    await app.chargerHistorique();

    expect(app.transactions).toHaveLength(1);
    expect(app.transactions[0].hash).toBe(snapshot.transactions[0].hash);
    expect(app.transactionsStale).toBe(true);
    expect(app.transactionsSyncedAt).toBe(snapshot.syncedAt);
    expect(app.transactionsIndexedThrough).toBe(145);
    expect(app.transactionsHistoryComplete).toBe(true);
    expect(app.transactionsError).toContain('données non actualisées');
    fixture.destroy();
  });

  it('blocks send preparation for non-DGV selected assets before signature or broadcast', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.selectedSendAsset = {
      id: 'btc-bitcoin',
      networkId: 'bitcoin',
      symbol: 'BTC',
      name: 'Bitcoin',
      networkName: 'Bitcoin Mainnet',
      coingeckoId: 'bitcoin',
      contractAddress: null,
      decimals: 8,
      standard: 'native',
      logoUrl: 'bitcoin.png',
      enabled: true
    };
    app.transactionEnCours = false;
    app.adresseDestinataire = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
    app.montantEnvoi = 0.001;

    void app.preparerEnvoi();

    expect(app.messageTransaction).toContain('Envoi BTC indisponible');
    expect(app.messageTransaction).toContain('UTXO');
    expect(app.preparedTransfer).toBeNull();
    fixture.destroy();
  });

  it('routes auth options to create, import, and password-only sign-in', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    const authButtons = () =>
      fixture.nativeElement.querySelectorAll(
        '.auth-options button'
      ) as NodeListOf<HTMLButtonElement>;

    authButtons()[0].click();
    expect(app.authMode).toBe('create');

    app.choisirAuth('welcome');
    fixture.detectChanges();
    authButtons()[1].click();
    expect(app.authMode).toBe('import');

    app.choisirAuth('welcome');
    fixture.detectChanges();
    app.vaultExists = false;
    fixture.detectChanges();
    authButtons()[2].click();
    expect(app.authMode).toBe('unlock');
    fixture.detectChanges();
    const importButton = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button')
    ).find((button) => button.textContent?.includes('Importer mon portefeuille')) as HTMLButtonElement;
    expect(importButton).toBeTruthy();
    importButton.click();
    expect(app.authMode).toBe('import');

    fixture.destroy();
  });

  it('routes connect to unlock when a local vault exists', () => {
    const previousVault = localStorage.getItem('digevra_vault_v1');
    localStorage.setItem('digevra_vault_v1', 'encrypted-vault-placeholder');
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const app = fixture.componentInstance;
    const connectButton = fixture.nativeElement.querySelectorAll(
      '.auth-options button'
    )[2] as HTMLButtonElement;

    connectButton.click();

    expect(app.vaultExists).toBe(true);
    expect(app.authMode).toBe('unlock');
    fixture.destroy();
    if (previousVault === null) {
      localStorage.removeItem('digevra_vault_v1');
    } else {
      localStorage.setItem('digevra_vault_v1', previousVault);
    }
  });

  it('accepts a public address only from the opened Wallet window', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const address = '0xEe0a8b0441A0559760eC384313fcAf8cC582Bb75';
    const generatedWallet = {
      address: '0x1234567890123456789012345678901234567890'
    } as ReturnType<typeof Wallet.createRandom>;
    vi.spyOn(Wallet, 'createRandom').mockReturnValue(generatedWallet);
    const postMessage = vi.spyOn(window, 'postMessage');
    const chargerWallet = vi
      .spyOn(app, 'chargerWallet')
      .mockResolvedValue();
    vi.spyOn(window, 'open').mockReturnValue(window);
    app.ouvrirWallet();

    app.recevoirMessageWallet(
      new MessageEvent('message', {
        origin: 'http://localhost:4200',
        source: window,
        data: {
        type: 'DIGEVRA_WALLET_CONNECTED',
        address
        }
      })
    );

    expect(app.walletConnecte).toBe(true);
    expect(app.adresseWallet).toBe(address);
    expect(app.sessionWallet).not.toBeNull();
    expect(app.sessionAddress).toBe(app.sessionWallet?.address);
    expect(app.sessionAddress).toMatch(/^0x[a-fA-F0-9]{40}$/);
    expect(app.sessionAutorisee).toBe(false);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'DIGEVRA_AUTHORIZE_SESSION_REQUEST',
        owner: address,
        sessionAddress: app.sessionAddress
      }),
      'http://localhost:4200'
    );
    expect(chargerWallet).toHaveBeenCalledOnce();
    expect(
      localStorage.getItem('digevra_connected_address')
    ).toBe(address);
  });

  it('ignores messages from other origins, windows, or malformed addresses', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const address = '0xEe0a8b0441A0559760eC384313fcAf8cC582Bb75';
    vi.spyOn(window, 'open').mockReturnValue(window);
    app.ouvrirWallet();
    localStorage.removeItem('digevra_connected_address');

    const message = (
      origin: string,
      source: MessageEventSource | null,
      data: unknown
    ) => app.recevoirMessageWallet(
      new MessageEvent('message', {
        origin,
        source,
        data
      })
    );

    message('http://evil.example', window, {
      type: 'DIGEVRA_WALLET_CONNECTED',
      address
    });
    message('http://localhost:4200', null, {
      type: 'DIGEVRA_WALLET_CONNECTED',
      address
    });
    message('http://localhost:4200', window, {
      type: 'DIGEVRA_WALLET_CONNECTED',
      address: 'invalid'
    });

    expect(app.walletConnecte).toBe(false);
    expect(
      localStorage.getItem('digevra_connected_address')
    ).toBeNull();
  });

  it('marks the active session authorized only for a matching Wallet result', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const sessionAddress =
      '0x1234567890123456789012345678901234567890';
    const sessionWallet = {
      address: sessionAddress
    } as ReturnType<typeof Wallet.createRandom>;
    app.sessionWallet = sessionWallet;
    app.sessionAddress = sessionAddress;
    app.demandeAutorisationSessionId = 'session-request-123';
    vi.spyOn(window, 'open').mockReturnValue(window);
    app.ouvrirWallet();

    app.recevoirMessageWallet(
      new MessageEvent('message', {
        origin: 'http://localhost:4200',
        source: window,
        data: {
          type: 'DIGEVRA_AUTHORIZE_SESSION_RESULT',
          requestId: 'session-request-123',
          authorized: true,
          sessionAddress
        }
      })
    );

    expect(app.sessionAutorisee).toBe(true);
    expect(app.demandeAutorisationSessionId).toBe('');
    expect(app.messageTransaction).toContain('Session autorisée');
    fixture.destroy();
  });

  it('focuses an already-open Wallet when opening it for a connection', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const walletWindow = {
      closed: false,
      focus: vi.fn(),
      postMessage: vi.fn()
    } as unknown as Window;
    const open = vi.spyOn(window, 'open').mockReturnValue(walletWindow);

    app.ouvrirWallet();
    app.ouvrirWallet();

    expect(open).toHaveBeenCalledOnce();
    expect(walletWindow.focus).toHaveBeenCalledOnce();
    fixture.destroy();
  });

  it('does not send when no wallet is unlocked and session is not authorized', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const open = vi.spyOn(window, 'open');
    const request = vi.spyOn(app, 'demanderSignatureWallet');

    app.walletConnecte = true;
    app.adresseWallet = '0x1111111111111111111111111111111111111111';
    app.sessionWallet = {
      address: '0x3333333333333333333333333333333333333333'
    } as ReturnType<typeof Wallet.createRandom>;
    app.sessionAddress = app.sessionWallet.address;
    app.sessionAutorisee = false;
    app.soldeDgv = 5;
    app.adresseDestinataire =
      '0x2222222222222222222222222222222222222222';
    app.montantEnvoi = 1.25;
    await app.preparerEnvoi();

    expect(app.messageTransaction).toContain(
      'Déverrouillez localement le portefeuille qui détient les DGV'
    );
    expect(request).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(app.transactionEnCours).toBe(false);
    fixture.destroy();
  });

  it('validates recipient and amount before contacting the RPC', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.sessionWallet = {
      address: '0x3333333333333333333333333333333333333333'
    } as ReturnType<typeof Wallet.createRandom>;
    app.sessionAddress = app.sessionWallet.address;
    app.sessionAutorisee = true;

    app.adresseDestinataire = 'invalid';
    app.montantEnvoi = 1;
    await app.preparerEnvoi();
    expect(app.messageTransaction).toBe('Adresse destinataire invalide.');

    app.adresseDestinataire =
      '0x2222222222222222222222222222222222222222';
    app.montantEnvoi = 0;
    await app.preparerEnvoi();
    expect(app.messageTransaction).toBe('Montant invalide.');

    app.montantEnvoi = 10.1;
    await app.preparerEnvoi();
    expect(app.messageTransaction).toBe(
      'Maximum autorisé : 10 DGV par transaction.'
    );

    expect(app.transactionEnCours).toBe(false);
    fixture.destroy();
  });

  it('does not send when local wallet is unlocked but balance is insufficient for gas', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const networkService = TestBed.inject(NetworkService);

    const mockProvider = {
      getNetwork: vi.fn().mockResolvedValue({ chainId: BigInt(20261019) }),
      getBalance: vi.fn().mockResolvedValue(BigInt(1000000000000)),
      getFeeData: vi.fn().mockResolvedValue({
        gasPrice: BigInt(1000000000),
        maxFeePerGas: null,
        maxPriorityFeePerGas: null
      }),
      getCode: vi.fn().mockResolvedValue('0x'),
      estimateGas: vi.fn().mockResolvedValue(21_000n),
      getTransactionCount: vi.fn().mockResolvedValue(1),
      destroy: vi.fn()
    };
    (app as any).rpcProvider = mockProvider;
    app.rpcConnected = true;

    Object.defineProperty(app, 'activeNetwork', {
      value: {
        ...NETWORKS['digevra-local'],
        dgvTokenAddress: null,
        nativeCurrency: { ...NETWORKS['digevra-local'].nativeCurrency }
      },
      configurable: true
    });

    app.walletConnecte = true;
    app.adresseWallet = '0x1111111111111111111111111111111111111111';
    (app as any).unlockedWallet = {
      address: '0x1111111111111111111111111111111111111111'
    } as any;
    app.sessionAutorisee = false;
    app.adresseDestinataire =
      '0x2222222222222222222222222222222222222222';
    app.montantEnvoi = 1.25;

    vi.spyOn(networkService, 'getTokenBalance').mockResolvedValue({
      amount: '100',
      symbol: 'DGV'
    });

    await app.preparerEnvoi();

    expect(app.messageTransaction).toContain(
      'Solde DGV insuffisant'
    );
    expect(app.transactionEnCours).toBe(false);
    fixture.destroy();
  });

  it('does not send when local wallet is unlocked and balance is sufficient', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;

    const mockProvider = {
      getNetwork: vi.fn().mockResolvedValue({ chainId: BigInt(20261019) }),
      getBalance: vi.fn().mockResolvedValue(BigInt(10000000000000000000)),
      getFeeData: vi.fn().mockResolvedValue({
        gasPrice: BigInt(1000000000),
        maxFeePerGas: null,
        maxPriorityFeePerGas: null
      }),
      getCode: vi.fn().mockResolvedValue('0x'),
      estimateGas: vi.fn().mockResolvedValue(21_000n),
      getTransactionCount: vi.fn().mockResolvedValue(1),
      destroy: vi.fn()
    };
    (app as any).rpcProvider = mockProvider;
    app.rpcConnected = true;

    Object.defineProperty(app, 'activeNetwork', {
      value: {
        ...NETWORKS['digevra-local'],
        dgvTokenAddress: null,
        nativeCurrency: { ...NETWORKS['digevra-local'].nativeCurrency }
      },
      configurable: true
    });

    app.walletConnecte = true;
    app.adresseWallet = '0x1111111111111111111111111111111111111111';
    (app as any).unlockedWallet = {
      address: '0x1111111111111111111111111111111111111111'
    } as any;
    app.sessionAutorisee = false;
    app.adresseDestinataire =
      '0x2222222222222222222222222222222222222222';
    app.montantEnvoi = 1.25;

    vi.spyOn(TestBed.inject(NetworkService), 'getTokenBalance').mockResolvedValue({
      amount: '100',
      symbol: 'DGV'
    });

    await app.preparerEnvoi();

    expect(app.messageTransaction).toContain(
      'Transfert vérifié'
    );
    expect(app.transactionEnCours).toBe(false);
    expect(app.preparedTransfer?.amountDgv).toBe('1.25');
    fixture.destroy();
  });

  it('does not send when external session is not authorized', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const open = vi.spyOn(window, 'open');
    const request = vi.spyOn(app, 'demanderSignatureWallet');

    app.walletConnecte = true;
    app.adresseWallet = '0x1111111111111111111111111111111111111111';
    app.sessionWallet = {
      address: '0x3333333333333333333333333333333333333333'
    } as ReturnType<typeof Wallet.createRandom>;
    app.sessionAddress = app.sessionWallet.address;
    app.sessionAutorisee = false;
    (app as any).unlockedWallet = null;
    app.adresseDestinataire =
      '0x2222222222222222222222222222222222222222';
    app.montantEnvoi = 1.25;
    await app.preparerEnvoi();

    expect(app.messageTransaction).toContain(
      'Déverrouillez localement le portefeuille qui détient les DGV'
    );
    expect(request).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(app.transactionEnCours).toBe(false);
    fixture.destroy();
  });

  it('does not let an authorized session sign for the EOA holding DGV', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;

    const mockProvider = {
      getNetwork: vi.fn().mockResolvedValue({ chainId: BigInt(20261019) }),
      getBalance: vi.fn().mockResolvedValue(BigInt(10000000000000000000)),
      getFeeData: vi.fn().mockResolvedValue({
        gasPrice: BigInt(1000000000),
        maxFeePerGas: null,
        maxPriorityFeePerGas: null
      }),
      getCode: vi.fn().mockResolvedValue('0x'),
      estimateGas: vi.fn().mockResolvedValue(21_000n),
      getTransactionCount: vi.fn().mockResolvedValue(1),
      destroy: vi.fn()
    };
    (app as any).rpcProvider = mockProvider;
    app.rpcConnected = true;

    Object.defineProperty(app, 'activeNetwork', {
      value: {
        ...NETWORKS['digevra-local'],
        dgvTokenAddress: null,
        nativeCurrency: { ...NETWORKS['digevra-local'].nativeCurrency }
      },
      configurable: true
    });

    app.walletConnecte = true;
    app.adresseWallet = '0x1111111111111111111111111111111111111111';
    app.sessionWallet = {
      address: '0x3333333333333333333333333333333333333333'
    } as ReturnType<typeof Wallet.createRandom>;
    app.sessionAddress = app.sessionWallet.address;
    app.sessionAutorisee = true;
    (app as any).unlockedWallet = null;
    app.adresseDestinataire =
      '0x2222222222222222222222222222222222222222';
    app.montantEnvoi = 1.25;

    vi.spyOn(TestBed.inject(NetworkService), 'getTokenBalance').mockResolvedValue({
      amount: '100',
      symbol: 'DGV'
    });

    await app.preparerEnvoi();

    expect(app.messageTransaction).toContain('Déverrouillez localement');
    expect(app.transactionEnCours).toBe(false);
    fixture.destroy();
  });

  it('does not send when external session is authorized but balance is insufficient', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;

    const mockProvider = {
      getNetwork: vi.fn().mockResolvedValue({ chainId: BigInt(20261019) }),
      getBalance: vi.fn().mockResolvedValue(BigInt(1000000000000)),
      getFeeData: vi.fn().mockResolvedValue({
        gasPrice: BigInt(1000000000),
        maxFeePerGas: null,
        maxPriorityFeePerGas: null
      }),
      getCode: vi.fn().mockResolvedValue('0x'),
      estimateGas: vi.fn().mockResolvedValue(21_000n),
      getTransactionCount: vi.fn().mockResolvedValue(1),
      destroy: vi.fn()
    };
    (app as any).rpcProvider = mockProvider;
    app.rpcConnected = true;

    Object.defineProperty(app, 'activeNetwork', {
      value: {
        ...NETWORKS['digevra-local'],
        dgvTokenAddress: null,
        nativeCurrency: { ...NETWORKS['digevra-local'].nativeCurrency }
      },
      configurable: true
    });

    app.walletConnecte = true;
    app.adresseWallet = '0x1111111111111111111111111111111111111111';
    app.sessionWallet = {
      address: '0x3333333333333333333333333333333333333333'
    } as ReturnType<typeof Wallet.createRandom>;
    app.sessionAddress = app.sessionWallet.address;
    app.sessionAutorisee = true;
    (app as any).unlockedWallet = null;
    app.adresseDestinataire =
      '0x2222222222222222222222222222222222222222';
    app.montantEnvoi = 1.25;

    vi.spyOn(TestBed.inject(NetworkService), 'getTokenBalance').mockResolvedValue({
      amount: '100',
      symbol: 'DGV'
    });

    await app.preparerEnvoi();

    expect(app.messageTransaction).toContain('Déverrouillez localement');
    expect(app.transactionEnCours).toBe(false);
    fixture.destroy();
  });

  it('does not send when RPC is unavailable', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;

    app.walletConnecte = true;
    app.adresseWallet = '0x1111111111111111111111111111111111111111';
    (app as any).unlockedWallet = {
      address: '0x1111111111111111111111111111111111111111'
    } as any;
    (app as any).rpcProvider = null;
    app.rpcConnected = false;
    app.adresseDestinataire =
      '0x2222222222222222222222222222222222222222';
    app.montantEnvoi = 1.25;
    await app.preparerEnvoi();

    expect(app.messageTransaction).toBe(
      'La connexion RPC du réseau actif n’est pas vérifiée.'
    );
    expect(app.transactionEnCours).toBe(false);
    fixture.destroy();
  });

  it('does not send when Chain ID is incorrect', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;

    const mockProvider = {
      getNetwork: vi.fn().mockResolvedValue({ chainId: BigInt(999999) }),
      getBalance: vi.fn(),
      getFeeData: vi.fn(),
      getCode: vi.fn().mockResolvedValue('0x'),
      destroy: vi.fn()
    };
    (app as any).rpcProvider = mockProvider;
    app.rpcConnected = true;

    Object.defineProperty(app, 'activeNetwork', {
      value: {
        ...NETWORKS['digevra-local'],
        dgvTokenAddress: null,
        nativeCurrency: { ...NETWORKS['digevra-local'].nativeCurrency }
      },
      configurable: true
    });

    app.walletConnecte = true;
    app.adresseWallet = '0x1111111111111111111111111111111111111111';
    (app as any).unlockedWallet = {
      address: '0x1111111111111111111111111111111111111111'
    } as any;
    app.adresseDestinataire =
      '0x2222222222222222222222222222222222222222';
    app.montantEnvoi = 1.25;
    await app.preparerEnvoi();

    expect(app.messageTransaction).toBe(
      'Le Chain ID RPC ne correspond pas au réseau sélectionné.'
    );
    expect(app.rpcConnected).toBe(false);
    expect(app.transactionEnCours).toBe(false);
    fixture.destroy();
  });

  it('refuses a classic native transfer from a Smart Contract Wallet', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const provider = {
      getNetwork: vi.fn().mockResolvedValue({ chainId: 20261019n }),
      getCode: vi.fn().mockResolvedValue('0x60006000'),
      getBalance: vi.fn(),
      getFeeData: vi.fn(),
      estimateGas: vi.fn(),
      destroy: vi.fn()
    };
    (app as any).rpcProvider = provider;
    app.rpcConnected = true;
    app.walletConnecte = true;
    app.adresseWallet = '0x1111111111111111111111111111111111111111';
    (app as any).unlockedWallet = {
      address: app.adresseWallet
    } as any;
    app.adresseDestinataire = '0x2222222222222222222222222222222222222222';
    app.montantEnvoi = 1;

    await app.preparerEnvoi();

    expect(app.messageTransaction).toContain('Cette adresse est un Smart Contract Wallet');
    expect(provider.getBalance).not.toHaveBeenCalled();
    expect(app.preparedTransfer).toBeNull();
    fixture.destroy();
  });

  it('requires explicit confirmation, sends a native value transaction, and refreshes the balance', async () => {
    localStorage.clear();
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const signedTransaction = `0x${'11'.repeat(100)}`;
    const txHash = keccak256(signedTransaction);
    const blockHash = `0x${'b'.repeat(64)}`;
    const signTransaction = vi.fn().mockResolvedValue(signedTransaction);
    const provider = {
      getNetwork: vi.fn().mockResolvedValue({ chainId: 20261019n }),
      getCode: vi.fn().mockResolvedValue('0x'),
      getBalance: vi.fn().mockResolvedValue(100n * 10n ** 18n),
      getTransactionCount: vi.fn().mockResolvedValue(7),
      broadcastTransaction: vi.fn().mockResolvedValue({ hash: txHash }),
      getTransactionReceipt: vi.fn().mockResolvedValue({
        hash: txHash,
        blockNumber: 145,
        blockHash,
        status: 1
      }),
      getBlock: vi.fn().mockResolvedValue({ hash: blockHash }),
      getFeeData: vi.fn().mockResolvedValue({
        gasPrice: 1_000_000_000n,
        maxFeePerGas: null,
        maxPriorityFeePerGas: null
      }),
      estimateGas: vi.fn().mockResolvedValue(21_000n),
      destroy: vi.fn()
    };
    const signer = {
      address: '0x1111111111111111111111111111111111111111',
      connect: vi.fn(() => ({ signTransaction }))
    };
    (app as any).rpcProvider = provider;
    (app as any).unlockedWallet = signer;
    app.rpcConnected = true;
    app.walletConnecte = true;
    app.adresseWallet = signer.address;
    app.adresseDestinataire = '0x2222222222222222222222222222222222222222';
    app.montantEnvoi = 1.25;
    vi.spyOn(TestBed.inject(NetworkService), 'getNativeBalance')
      .mockResolvedValue('98.7499748');

    await app.preparerEnvoi();

    expect(app.preparedTransfer?.amountDgv).toBe('1.25');
    expect(app.preparedTransfer?.estimatedFeeDgv).toBe('0.0000252');
    expect(signTransaction).not.toHaveBeenCalled();

    await app.confirmerEtEnvoyer();

    expect(signTransaction).toHaveBeenCalledOnce();
    expect(signTransaction).toHaveBeenCalledWith(expect.objectContaining({
      to: '0x2222222222222222222222222222222222222222',
      value: 1_250_000_000_000_000_000n,
      nonce: 7,
      chainId: 20261019n
    }));
    expect(provider.broadcastTransaction).toHaveBeenCalledWith(signedTransaction);
    expect(app.dernierHashTransaction).toBe(txHash);
    expect(app.transactionStatus).toBe('confirmed');
    expect(app.messageTransaction).toBe('Transaction confirmée avec succès !');
    expect(readTrackedTransaction(
      localStorage,
      20261019,
      signer.address
    )).toMatchObject({ hash: txHash, status: 'confirmed', blockNumber: 145 });
    expect(app.soldeDgvDisplay).toBe('98.7499748');
    expect(app.preparedTransfer).toBeNull();
    app.panneauTransfert = 'envoyer';
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.transaction-success')?.textContent)
      .toContain('Transaction confirmée avec succès !');
    expect(fixture.nativeElement.querySelector('.tx-hash-link')?.textContent)
      .toContain('Consulter la transaction confirmée dans DIGEVRA Explorer');
    (fixture.nativeElement.querySelector('.tx-hash-link') as HTMLButtonElement).click();
    expect(open).toHaveBeenCalledWith(
      `http://localhost:4201/#/transaction/${txHash}`,
      '_blank',
      'noopener,noreferrer'
    );
    app.panneauTransfert = 'envoyer';
    app.ouvrirEnvoiDepuisAccueil();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.transaction-success')).toBeNull();
    expect(fixture.nativeElement.querySelector('.tx-hash-link')).toBeNull();
    expect(app.dernierHashTransaction).toBe('');
    expect(app.transactionStatus).toBe('idle');
    app.choisirReseauEnvoi(app.cryptoAssets.find((asset) =>
      asset.id === 'dgv-digevra'
    )!);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.transaction-success')).toBeNull();
    expect(fixture.nativeElement.querySelector('.tx-hash-link')?.textContent)
      .toBeUndefined();
    fixture.destroy();
  }, 15_000);

  it('keeps the signed hash pending after a broadcast timeout and confirms it on a later receipt', async () => {
    localStorage.clear();
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const { provider, signer, hash } = configureMockTransfer(app, {
      broadcast: async () => {
        throw new Error('RPC response timed out after broadcast');
      }
    });
    const receipt = {
      hash,
      blockNumber: 201,
      blockHash: `0x${'b'.repeat(64)}`,
      status: 1
    };
    await app.preparerEnvoi();

    await app.confirmerEtEnvoyer();

    expect(app.dernierHashTransaction).toBe(hash);
    expect(app.transactionStatus).toBe('unknown');
    expect(app.messageTransaction).toContain('Ne renvoyez pas cette transaction');
    expect(readTrackedTransaction(localStorage, 20261019, signer.address))
      .toMatchObject({ hash, status: 'pending' });
    expect(provider.broadcastTransaction).toHaveBeenCalledOnce();

    vi.mocked(provider.getTransactionReceipt).mockResolvedValue(receipt as never);
    await (app as any).verifierTransactionConfirmee(hash);

    expect(app.transactionStatus).toBe('confirmed');
    expect(app.messageTransaction).toBe('Transaction confirmée avec succès !');
    expect(provider.broadcastTransaction).toHaveBeenCalledOnce();
    fixture.destroy();
  });

  it('does not report success when the verified receipt has failed status', async () => {
    localStorage.clear();
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const { provider, signer, hash } = configureMockTransfer(app);
    vi.mocked(provider.getTransactionReceipt).mockResolvedValue({
      hash,
      blockNumber: 202,
      blockHash: `0x${'b'.repeat(64)}`,
      status: 0
    } as never);
    await app.preparerEnvoi();

    await app.confirmerEtEnvoyer();

    expect(app.transactionStatus).toBe('failed');
    expect(app.messageTransaction).toContain('exécution a échoué');
    expect(app.messageTransaction).not.toContain('Transaction envoyée avec succès !');
    expect(readTrackedTransaction(localStorage, 20261019, signer.address))
      .toMatchObject({ hash, status: 'failed', blockNumber: 202 });
    fixture.destroy();
  });

  it('resets the send form instead of replaying an old confirmed success', () => {
    localStorage.clear();
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const sender = '0x1111111111111111111111111111111111111111';
    app.adresseWallet = sender;
    app.adresseDestinataire = '0x2222222222222222222222222222222222222222';
    app.montantEnvoi = 5;
    saveTrackedTransaction(localStorage, {
      schemaVersion: 1,
      chainId: 20261019,
      sender,
      recipient: '0x2222222222222222222222222222222222222222',
      amountDgv: '5',
      hash: `0x${'d'.repeat(64)}`,
      status: 'confirmed',
      updatedAt: new Date().toISOString()
    });

    app.choisirReseauEnvoi(app.cryptoAssets.find((asset) =>
      asset.id === 'dgv-digevra'
    )!);

    expect(app.panneauTransfert).toBe('envoyer');
    expect(app.adresseDestinataire).toBe('');
    expect(app.montantEnvoi).toBe(0);
    expect(app.dernierHashTransaction).toBe('');
    expect(app.transactionStatus).toBe('idle');
    expect(app.messageTransaction).not.toContain('Transaction envoyée avec succès');
    fixture.destroy();
  });

  it('starts a new send form without success, a previous hash, or an explorer link', () => {
    localStorage.clear();
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;

    app.choisirReseauEnvoi(app.cryptoAssets.find((asset) =>
      asset.id === 'dgv-digevra'
    )!);
    fixture.detectChanges();

    expect(app.transactionStatus).toBe('idle');
    expect(app.dernierHashTransaction).toBe('');
    expect(app.messageTransaction).toBe('');
    expect(fixture.nativeElement.querySelector('.transaction-success')).toBeNull();
    expect(fixture.nativeElement.querySelector('.tx-hash-link')).toBeNull();
    fixture.destroy();
  });

  it('prevents a double click from signing or broadcasting twice', async () => {
    localStorage.clear();
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const { provider, signedTransaction, signTransaction } = configureMockTransfer(app);
    const signingGate: { resolve?: (value: string) => void } = {};
    signTransaction.mockImplementation(() => new Promise((resolve) => {
      signingGate.resolve = resolve;
    }));
    await app.preparerEnvoi();

    const first = app.confirmerEtEnvoyer();
    const second = app.confirmerEtEnvoyer();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(signTransaction).toHaveBeenCalledOnce();
    expect(provider.broadcastTransaction).not.toHaveBeenCalled();
    if (!signingGate.resolve) throw new Error('Local signing did not start.');
    signingGate.resolve(signedTransaction);
    await Promise.all([first, second]);

    expect(provider.broadcastTransaction).toHaveBeenCalledOnce();
    fixture.destroy();
  });

  it('marks a locally rejected signature as cancelled without broadcasting', async () => {
    localStorage.clear();
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const { provider, signTransaction } = configureMockTransfer(app);
    signTransaction.mockRejectedValue(Object.assign(new Error('User rejected'), {
      code: 'ACTION_REJECTED'
    }));
    await app.preparerEnvoi();

    await app.confirmerEtEnvoyer();

    expect(app.transactionStatus).toBe('cancelled');
    expect(app.messageTransaction).toContain('Signature refusée');
    expect(provider.broadcastTransaction).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('marks a rejected Ethereum signature as cancelled and never broadcasts', async () => {
    localStorage.clear();
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const asset = app.cryptoAssets.find((item) => item.id === 'eth-ethereum');
    if (!asset) throw new Error('Ethereum asset is missing.');
    const sender = '0x1111111111111111111111111111111111111111';
    const recipient = '0x2222222222222222222222222222222222222222';
    const prepared: PreparedEvmTransfer = {
      assetId: asset.id,
      networkId: 'ethereum',
      networkName: asset.networkName,
      chainId: 1,
      sender,
      recipient,
      symbol: 'ETH',
      nativeSymbol: 'ETH',
      nativeDecimals: 18,
      decimals: 18,
      amountText: '0.0001',
      amountBaseUnits: 100_000_000_000_000n,
      nativeBalance: 576_541_851_762_000n,
      assetBalance: 576_541_851_762_000n,
      gasLimit: 25_200n,
      feePerGas: 717_049_841n,
      maxPriorityFeePerGas: 100_000_000n,
      eip1559: true,
      estimatedFee: 18_069_655_993_200n,
      nonce: 1,
      transaction: {
        from: sender,
        to: recipient,
        value: 100_000_000_000_000n,
        nonce: 1,
        chainId: 1,
        gasLimit: 25_200n,
        type: 2,
        maxFeePerGas: 717_049_841n,
        maxPriorityFeePerGas: 100_000_000n
      }
    };
    vi.spyOn(TestBed.inject(ActiveWalletStateService), 'resolveAddress')
      .mockReturnValue(sender);
    vi.spyOn(TestBed.inject(TransactionEngineService), 'signAndBroadcastEvm')
      .mockRejectedValue(Object.assign(new Error('User rejected'), {
        code: 'ACTION_REJECTED'
      }));
    app.selectedSendAsset = asset;
    app.preparedEvmTransfer = prepared;
    app.adresseDestinataire = recipient;
    app.montantEnvoiTexte = prepared.amountText;
    app.adresseWallet = sender;
    app.walletConnecte = true;
    (app as any).unlockedWallet = { address: sender };

    await app.confirmerEtEnvoyer();

    expect(app.transactionStatus).toBe('cancelled');
    expect(app.messageTransaction).toContain('Signature refusée');
    expect(app.dernierHashTransaction).toBe('');
    fixture.destroy();
  });

  it('ignores a tracked EVM confirmation that resolves after the send form changes', async () => {
    localStorage.clear();
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const sender = '0x1111111111111111111111111111111111111111';
    const recipient = '0x2222222222222222222222222222222222222222';
    const hash = `0x${'a'.repeat(64)}`;
    const ethereum = app.cryptoAssets.find((asset) => asset.id === 'eth-ethereum');
    const bnb = app.cryptoAssets.find((asset) => asset.id === 'bnb-bsc');
    if (!ethereum || !bnb) throw new Error('Ethereum or BNB asset is missing.');

    saveExternalTransaction(localStorage, {
      schemaVersion: 1,
      networkId: 'ethereum',
      chainId: 1,
      sender,
      recipient,
      assetId: ethereum.id,
      symbol: ethereum.symbol,
      amount: '0.1',
      hash,
      status: 'pending',
      updatedAt: new Date().toISOString()
    });
    vi.spyOn(TestBed.inject(ActiveWalletStateService), 'resolveAddress')
      .mockReturnValue(sender);
    const confirmationGate: { resolve?: (result: EvmBroadcastResult) => void } = {};
    vi.spyOn(TestBed.inject(TransactionEngineService), 'getEvmConfirmation')
      .mockImplementation(() => new Promise<EvmBroadcastResult>((resolve) => {
        confirmationGate.resolve = resolve;
      }));
    app.selectedSendAsset = ethereum;
    app.panneauTransfert = 'envoyer';
    app.transactionStatus = 'pending';
    app.dernierHashTransaction = hash;

    const tracking = (app as any).verifierTransactionExterneSuivie() as Promise<void>;
    app.choisirReseauEnvoi(bnb);
    if (!confirmationGate.resolve) throw new Error('Transaction tracking did not start.');
    confirmationGate.resolve({ state: 'broadcast', hash, status: 'confirmed', blockNumber: 10 });
    await tracking;

    expect(app.selectedSendAsset?.id).toBe(bnb.id);
    expect(app.transactionStatus).toBe('idle');
    expect(app.dernierHashTransaction).toBe('');
    expect(app.messageTransaction).toBe('');
    fixture.destroy();
  });

  it('restores a pending hash after refresh and blocks a duplicate broadcast', async () => {
    localStorage.clear();
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const sender = '0x1111111111111111111111111111111111111111';
    const hash = `0x${'c'.repeat(64)}`;
    const pending: TrackedTransaction = {
      schemaVersion: 1,
      chainId: 20261019,
      sender,
      recipient: '0x2222222222222222222222222222222222222222',
      amountDgv: '1.25',
      hash,
      status: 'pending',
      updatedAt: '2026-11-20T09:00:00.000Z'
    };
    saveTrackedTransaction(localStorage, pending);
    app.adresseWallet = sender;
    app.preparedTransfer = {} as never;
    app.panneauTransfert = 'envoyer';
    (app as any).unlockedWallet = { address: sender };
    const provider = {
      getTransactionReceipt: vi.fn().mockResolvedValue(null),
      broadcastTransaction: vi.fn(),
      destroy: vi.fn()
    };
    (app as any).rpcProvider = provider;
    app.rpcConnected = false;

    (app as any).restaurerTransactionSuivie(sender);
    await app.confirmerEtEnvoyer();

    expect(app.dernierHashTransaction).toBe(hash);
    expect(app.transactionStatus).toBe('pending');
    expect(app.messageTransaction).toContain('Aucun nouvel envoi ne sera lancé');
    expect(provider.broadcastTransaction).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('keeps confirmation pending when the RPC drops during receipt verification', async () => {
    localStorage.clear();
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const { provider, signer, hash } = configureMockTransfer(app);
    vi.mocked(provider.getTransactionReceipt).mockRejectedValue(
      new Error('connection lost')
    );
    await app.preparerEnvoi();

    await app.confirmerEtEnvoyer();

    expect(app.transactionStatus).toBe('pending');
    expect(app.messageTransaction).toContain(`Le hash ${hash} est conservé`);
    expect(readTrackedTransaction(localStorage, 20261019, signer.address))
      .toMatchObject({ hash, status: 'pending' });
    fixture.destroy();
  });

  it('switches the active network only after its configured chain is verified', async () => {
    const networkService = TestBed.inject(NetworkService);
    const provider = {
      getNetwork: vi.fn(),
      getBlockNumber: vi.fn(),
      getCode: vi.fn(),
      destroy: vi.fn()
    };
    vi.spyOn(networkService, 'connect').mockImplementation(async (config) => ({
      provider: provider as never,
      chainId: config.chainId,
      blockNumber: 52,
      genesisHash: config.genesisHash ?? null,
      smartWalletDeployed: false
    }));

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const app = fixture.componentInstance;

    await app.changerReseau('ethereum-sepolia');

    expect(app.activeNetworkKey).toBe('ethereum-sepolia');
    expect(app.rpcConnected).toBe(true);
    expect(app.actualChainId).toBe(NETWORKS['ethereum-sepolia'].chainId);
    expect(app.dernierBloc).toBe(52);
    fixture.destroy();
  });

  it('refreshes real native balances and displays zero exactly as 0 DGV', async () => {
    localStorage.removeItem('digevra_connected_address');
    const networkService = TestBed.inject(NetworkService);
    const provider = {
      getNetwork: vi.fn().mockResolvedValue({ chainId: 20261019n }),
      getBlockNumber: vi.fn().mockResolvedValue(128),
      getBlock: vi.fn().mockResolvedValue({
        hash: NETWORKS['digevra-local'].genesisHash
      }),
      getCode: vi.fn().mockResolvedValue('0x'),
      destroy: vi.fn()
    };
    vi.spyOn(networkService, 'connect').mockResolvedValue({
      provider: provider as never,
      chainId: 20261019,
      blockNumber: 127,
      genesisHash: NETWORKS['digevra-local'].genesisHash ?? null,
      smartWalletDeployed: false
    });
    vi.spyOn(networkService, 'getNativeBalance')
      .mockResolvedValueOnce('1.234567890123456789')
      .mockResolvedValueOnce('0');

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const app = fixture.componentInstance;
    app.walletConnecte = true;
    app.adresseWallet = '0x1111111111111111111111111111111111111111';

    await app.actualiserSolde();
    expect(app.soldeDgvDisplay).toBe('1.234567890123456789');
    expect(app.soldeDgvSymbol).toBe('DGV');

    await app.actualiserSolde();
    fixture.detectChanges();
    expect(app.soldeDgvDisplay).toBe('0');
    expect(fixture.nativeElement.textContent).toContain('0 DGV');
    expect(app.rpcConnected).toBe(true);
    fixture.destroy();
  });

  it('rejects transaction signature message from unauthorized origin', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;

    app.walletConnecte = true;
    app.adresseWallet = '0x1111111111111111111111111111111111111111';
    app.demandeAutorisationSessionId = 'test-request-id';

    app.recevoirMessageWallet(
      new MessageEvent('message', {
        origin: 'http://malicious-site.com',
        source: window,
        data: {
          type: 'DIGEVRA_AUTHORIZE_SESSION_RESULT',
          requestId: 'test-request-id',
          authorized: true,
          sessionAddress: '0x3333333333333333333333333333333333333333'
        }
      })
    );

    expect(app.sessionAutorisee).toBe(false);
    fixture.destroy();
  });

  it('restores a saved public address without marking Wallet connected', () => {
    const address = '0xEe0a8b0441A0559760eC384313fcAf8cC582Bb75';
    localStorage.setItem('digevra_connected_address', address);
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const chargerWallet = vi
      .spyOn(app, 'chargerWallet')
      .mockResolvedValue();

    fixture.detectChanges();

    expect(app.adresseWallet).toBe(address);
    expect(app.walletConnecte).toBe(false);
    expect(app.sessionAutorisee).toBe(false);
    expect(app.sessionWallet).toBeNull();
    expect(app.sessionAddress).toBe('');
    expect(chargerWallet).toHaveBeenCalledOnce();
    fixture.destroy();
    localStorage.removeItem('digevra_connected_address');
  });

  it('resolves the selected wallet public address when multichain accounts are not in memory', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const activeWallet = TestBed.inject(ActiveWalletStateService);
    const address = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
    const bitcoin = app.cryptoAssets.find((asset) => asset.id === 'btc-bitcoin');
    if (!bitcoin) throw new Error('Bitcoin asset must be present in the receive catalog.');
    vi.spyOn(activeWallet, 'ensurePrimarySelectionRestored').mockReturnValue('wallet-a');
    vi.spyOn(activeWallet, 'resolveAddress').mockReturnValue(address);
    expect(app.cryptoReceiveAddress(bitcoin)).toBe(address);
    fixture.destroy();
  });

  it('persists the selected view and balance privacy preference without wallet secrets', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;

    app.ouvrirParametres();
    app.toggleBalanceVisibility();

    expect(localStorage.getItem(DIGEVRA_ACTIVE_VIEW_STORAGE_KEY)).toBe('parametres');
    expect(localStorage.getItem(DIGEVRA_BALANCE_HIDDEN_STORAGE_KEY)).toBe('true');
    expect(localStorage.getItem('digevra_password')).toBeNull();
    expect(localStorage.getItem('digevra_private_key')).toBeNull();
    expect(localStorage.getItem('digevra_recovery_phrase')).toBeNull();
    fixture.destroy();
  });

  it('restores a saved network before starting the initial connection', async () => {
    localStorage.setItem(DIGEVRA_ACTIVE_NETWORK_STORAGE_KEY, 'ethereum-sepolia');
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const changerReseau = vi.spyOn(app, 'changerReseau').mockResolvedValue();

    fixture.detectChanges();
    await fixture.whenStable();

    expect(app.activeNetworkKey).toBe('ethereum-sepolia');
    expect(changerReseau).toHaveBeenCalledWith('ethereum-sepolia');
    fixture.destroy();
  });
});

describe('readDigevraAppPreferences', () => {
  it('restores valid view, network, and display preferences', () => {
    localStorage.setItem(DIGEVRA_ACTIVE_VIEW_STORAGE_KEY, 'activite');
    localStorage.setItem(DIGEVRA_ACTIVE_NETWORK_STORAGE_KEY, 'ethereum-sepolia');
    localStorage.setItem(DIGEVRA_BALANCE_HIDDEN_STORAGE_KEY, 'true');

    expect(readDigevraAppPreferences(localStorage)).toEqual({
      view: 'activite',
      networkKey: 'ethereum-sepolia',
      balanceHidden: true
    });
  });

  it('uses safe defaults for invalid persisted values', () => {
    localStorage.setItem(DIGEVRA_ACTIVE_VIEW_STORAGE_KEY, 'recovery');
    localStorage.setItem(DIGEVRA_ACTIVE_NETWORK_STORAGE_KEY, 'mainnet');
    localStorage.setItem(DIGEVRA_BALANCE_HIDDEN_STORAGE_KEY, 'yes');

    expect(readDigevraAppPreferences(localStorage)).toEqual({
      view: 'wallet',
      networkKey: 'digevra-local',
      balanceHidden: false
    });
  });
});
