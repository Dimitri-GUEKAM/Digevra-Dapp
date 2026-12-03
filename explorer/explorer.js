import { explorerHash, explorerRoutePath } from './routes.js';

const content = document.querySelector('#content');
const message = document.querySelector('#global-message');
const searchForm = document.querySelector('#search-form');
const searchInput = document.querySelector('#search-input');
const walletLink = document.querySelector('#wallet-link');
const PAGE_SIZE = 10;
const runtimeConfig = globalThis.DIGEVRA_CONFIG ?? {};
const localDevelopment = location.port === '4201';
const configuredIndexerUrl = runtimeConfig.indexerApiUrl?.trim().replace(/\/+$/, '');
const indexerBaseUrl = localDevelopment ? '/api' : configuredIndexerUrl || '';
const rpcEndpoint = localDevelopment ? '/rpc' : runtimeConfig.rpcUrl?.trim() || '';
const ARCHIVE_URL = new URL('../snapshots/explorer/index.json', document.baseURI);
if (/^[a-f0-9]{12}$/i.test(globalThis.DIGEVRA_ARCHIVE_VERSION ?? '')) {
  ARCHIVE_URL.searchParams.set('v', globalThis.DIGEVRA_ARCHIVE_VERSION);
}
const PUBLIC_SNAPSHOT_BASE = new URL('../snapshots/digevra/', document.baseURI);
const DIGEVRA_GENESIS_HASH =
  '0xb6448c0fac400f410a13813a9757faec163bb41d9a75e454466ba2c3116ed04e';
let archiveRequest = null;
let offlineArchive = null;
let offlineSnapshotUsed = false;

if (walletLink) {
  const configuredWalletUrl = runtimeConfig.walletUrl?.trim();
  if (configuredWalletUrl) {
    walletLink.href = configuredWalletUrl;
  } else if (localDevelopment) {
    const localWalletUrl = new URL(location.href);
    localWalletUrl.port = '4200';
    localWalletUrl.pathname = '/';
    localWalletUrl.search = '';
    localWalletUrl.hash = '';
    walletLink.href = localWalletUrl.toString();
  } else {
    walletLink.hidden = true;
  }
}

const api = async (path) => {
  if (!indexerBaseUrl) {
    return archivedApi(path);
  }
  let response;
  try {
    response = await fetch(`${indexerBaseUrl}${path}`, {
      headers: { accept: 'application/json' }
    });
  } catch (error) {
    return archivedApi(path);
  }
  const payload = await response.json().catch(() => null);
  if (response.ok) {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Réponse JSON invalide de l’indexeur.');
    }
    return payload;
  }
  if (response.status < 500) {
    throw new Error(payload?.error ?? `API indisponible (HTTP ${response.status}).`);
  }
  return archivedApi(path);
};

const rpc = async (method, params = []) => {
  if (!rpcEndpoint) {
    return archivedRpc(method, params);
  }
  try {
    const response = await fetch(rpcEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 })
    });
    const payload = await response.json().catch(() => null);
    if (response.ok && !payload?.error && Object.hasOwn(payload ?? {}, 'result')) {
      return payload.result;
    }
    if (response.status >= 400 && response.status < 500) {
      throw new Error(payload?.error?.message ?? payload?.error ?? `RPC indisponible (${response.status}).`);
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('RPC indisponible (4')) {
      throw error;
    }
  }
  return archivedRpc(method, params);
};

function loadArchive() {
  if (!archiveRequest) {
    archiveRequest = fetch(ARCHIVE_URL, {
      headers: { accept: 'application/json' },
      cache: 'no-cache'
    }).then(async (response) => {
      if (!response.ok) {
        throw new Error(`Archive Explorer indisponible (HTTP ${response.status}).`);
      }
      const archive = await response.json();
      if (
        archive?.schemaVersion !== 1 ||
        archive.chainId !== 20261019 ||
        archive.genesisHash?.toLowerCase() !== DIGEVRA_GENESIS_HASH ||
        !Number.isSafeInteger(archive.lastIndexedBlock) ||
        !Array.isArray(archive.blocks) ||
        !Array.isArray(archive.transactions) ||
        typeof archive.dataAsOf !== 'string'
      ) {
        throw new Error('Archive Explorer invalide ou incompatible avec DIGEVRA.');
      }
      offlineArchive = archive;
      return archive;
    }).catch((error) => {
      archiveRequest = null;
      throw error;
    });
  }
  return archiveRequest;
}

function archiveIndexerStatus(archive) {
  return {
    state: 'degraded',
    startBlock: archive.indexedFrom,
    lastIndexedBlock: archive.lastIndexedBlock,
    chainHead: archive.lastIndexedBlock,
    historyComplete: archive.historyComplete
  };
}

function paginateArchived(items, limit, offset, archive) {
  const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 25;
  const safeOffset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
  return {
    items: items.slice(safeOffset, safeOffset + safeLimit),
    pagination: {
      limit: safeLimit,
      offset: safeOffset,
      total: items.length,
      hasMore: safeOffset + safeLimit < items.length
    },
    indexer: archiveIndexerStatus(archive)
  };
}

async function archivedApi(path) {
  const archive = await loadArchive();
  const request = new URL(path, 'https://archive.invalid');
  const parts = request.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const query = request.searchParams;
  let payload;

  if (request.pathname === '/stats') {
    payload = {
      chainId: archive.chainId,
      state: 'degraded',
      rpcConnected: false,
      indexedFrom: archive.indexedFrom,
      indexedBlocks: archive.indexedBlocks,
      indexedTransactions: archive.indexedTransactions,
      lastIndexedBlock: archive.lastIndexedBlock,
      chainHead: archive.lastIndexedBlock,
      historyComplete: archive.historyComplete
    };
  } else if (parts[0] === 'blocks' && parts.length === 1) {
    payload = paginateArchived(
      archive.blocks,
      Number(query.get('limit')),
      Number(query.get('offset')),
      archive
    );
  } else if (parts[0] === 'blocks' && parts[1] === 'hash') {
    const block = archive.blocks.find((item) =>
      item.hash.toLowerCase() === parts[2]?.toLowerCase()
    );
    if (!block) throw new Error('Ce bloc n’est pas inclus dans l’archive statique.');
    payload = {
      ...block,
      transactions: archive.transactions.filter((item) => item.blockNumber === block.number)
    };
  } else if (parts[0] === 'blocks' && parts.length === 2) {
    const blockNumber = Number(parts[1]);
    const block = archive.blocks.find((item) => item.number === blockNumber);
    if (!block) throw new Error('Ce bloc n’est pas inclus dans l’archive statique.');
    payload = {
      ...block,
      transactions: archive.transactions.filter((item) => item.blockNumber === block.number)
    };
  } else if (parts[0] === 'transactions' && parts.length === 1) {
    const address = query.get('address')?.toLowerCase();
    const blockNumber = query.has('blockNumber') ? Number(query.get('blockNumber')) : null;
    const items = archive.transactions.filter((item) =>
      (!address || item.from.toLowerCase() === address || item.to.toLowerCase() === address) &&
      (blockNumber === null || item.blockNumber === blockNumber)
    );
    payload = paginateArchived(
      items,
      Number(query.get('limit')),
      Number(query.get('offset')),
      archive
    );
  } else if (parts[0] === 'transactions' && parts.length === 2) {
    payload = archive.transactions.find((item) =>
      item.hash.toLowerCase() === parts[1].toLowerCase()
    );
    if (!payload) throw new Error('Cette transaction n’est pas incluse dans l’archive statique.');
  } else if (parts[0] === 'address' && parts[1] && parts.length === 2) {
    const address = parts[1].toLowerCase();
    payload = {
      address: parts[1],
      incomingTransactions: archive.transactions.filter((item) =>
        item.to.toLowerCase() === address
      ).length,
      outgoingTransactions: archive.transactions.filter((item) =>
        item.from.toLowerCase() === address
      ).length
    };
  } else if (parts[0] === 'address' && parts[1] && parts[2] === 'transactions') {
    const address = parts[1].toLowerCase();
    const items = archive.transactions.filter((item) =>
      item.from.toLowerCase() === address || item.to.toLowerCase() === address
    );
    payload = paginateArchived(
      items,
      Number(query.get('limit')),
      Number(query.get('offset')),
      archive
    );
  } else {
    throw new Error('Cette route n’est pas incluse dans l’archive statique.');
  }

  offlineSnapshotUsed = true;
  return payload;
}

async function publicAddressSnapshot(address) {
  if (!/^0x[a-fA-F0-9]{40}$/.test(address)) return null;
  const manifestResponse = await fetch(new URL('manifest.json', PUBLIC_SNAPSHOT_BASE), {
    headers: { accept: 'application/json' },
    cache: 'no-cache'
  });
  if (!manifestResponse.ok) return null;
  const manifest = await manifestResponse.json();
  if (
    manifest?.schemaVersion !== 1 ||
    manifest.chainId !== 20261019 ||
    manifest.genesisHash?.toLowerCase() !== DIGEVRA_GENESIS_HASH ||
    !Array.isArray(manifest.addresses) ||
    manifest.addresses.some((item) => typeof item !== 'string' || !/^0x[a-fA-F0-9]{40}$/.test(item))
  ) {
    throw new Error('Manifeste des adresses publiques DIGEVRA invalide.');
  }
  if (!manifest.addresses.some((item) => item.toLowerCase() === address.toLowerCase())) {
    return null;
  }
  const snapshotResponse = await fetch(
    new URL(`${address.toLowerCase()}.json`, PUBLIC_SNAPSHOT_BASE),
    { headers: { accept: 'application/json' }, cache: 'no-cache' }
  );
  if (!snapshotResponse.ok) return null;
  const snapshot = await snapshotResponse.json();
  if (
    snapshot?.schemaVersion !== 1 ||
    snapshot.chainId !== 20261019 ||
    snapshot.genesisHash?.toLowerCase() !== DIGEVRA_GENESIS_HASH ||
    snapshot.address?.toLowerCase() !== address.toLowerCase() ||
    !/^\d+$/.test(snapshot.balanceWei) ||
    !Number.isSafeInteger(snapshot.lastBlockNumber)
  ) {
    throw new Error('Snapshot public d’adresse DIGEVRA invalide.');
  }
  return snapshot;
}

async function archivedRpc(method, params) {
  const archive = await loadArchive();
  offlineSnapshotUsed = true;
  if (method === 'eth_chainId') return `0x${archive.chainId.toString(16)}`;
  if (method === 'eth_blockNumber') return `0x${archive.lastIndexedBlock.toString(16)}`;
  if (method === 'eth_getBalance') {
    const snapshot = await publicAddressSnapshot(params[0]);
    return snapshot ? `0x${BigInt(snapshot.balanceWei).toString(16)}` : null;
  }
  throw new Error(`La méthode RPC ${method} n’est pas disponible dans l’archive statique.`);
}

function archiveNotice() {
  if (!offlineSnapshotUsed) return '';
  const archivedAt = offlineArchive
    ? new Date(offlineArchive.dataAsOf).toLocaleString('fr-FR')
    : 'date inconnue';
  return `<p class="archive-notice" role="status">Mode archive · données figées au ${escapeHtml(archivedAt)} · bloc ${number(offlineArchive?.lastIndexedBlock)}. Le RPC et l’indexeur ne sont pas connectés.</p>`;
}

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
const short = (value, left = 12, right = 8) =>
  value && value.length > left + right + 3 ? `${value.slice(0, left)}…${value.slice(-right)}` : value ?? '—';
const date = (seconds) => Number.isFinite(Number(seconds))
  ? new Date(Number(seconds) * 1000).toLocaleString()
  : '—';
const number = (value) => Number(value ?? 0).toLocaleString();
const link = (href, label, title = label) =>
  `<a class="hash-link mono" href="#${escapeHtml(href)}" title="${escapeHtml(title)}">${escapeHtml(label)}</a>`;
const status = (value) => `<span class="status ${value === 1 ? '' : 'failed'}">${value === 1 ? 'Confirmée' : 'Échouée'}</span>`;
const txHashLink = (hash) => link(explorerRoutePath('transaction', hash), short(hash), hash);
const blockLink = (block) => link(explorerRoutePath('block', block), number(block));
const addressLink = (address) => link(explorerRoutePath('address', address), short(address), address);
const wei = (value) => {
  try {
    const amount = BigInt(value);
    const whole = amount / 10n ** 18n;
    const fraction = (amount % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
    return fraction ? `${whole}.${fraction}` : whole.toString();
  } catch {
    return '—';
  }
};

function showLoading(title = 'Chargement des données vérifiées…') {
  message.hidden = true;
  content.innerHTML = `<div class="panel loading">${escapeHtml(title)}</div>`;
}

function showError(error) {
  content.innerHTML = '';
  message.textContent = error instanceof Error ? error.message : 'Une erreur inattendue est survenue.';
  message.hidden = false;
}

function statsCards(data) {
  return `<div class="stats-grid">
    <article class="stat-card"><span class="stat-label">${offlineSnapshotUsed ? 'Dernier bloc archivé' : 'Dernier bloc RPC'}</span><strong class="stat-value">${number(data.chainHead)}</strong><small class="stat-hint">${offlineSnapshotUsed ? 'Dernière hauteur connue' : 'Hauteur lue depuis Besu'}</small></article>
    <article class="stat-card"><span class="stat-label">Blocs indexés</span><strong class="stat-value">${number(data.indexedBlocks)}</strong><small class="stat-hint">Depuis le bloc ${number(data.indexedFrom)}</small></article>
    <article class="stat-card"><span class="stat-label">Transactions natives indexées</span><strong class="stat-value">${number(data.indexedTransactions)}</strong><small class="stat-hint">Transferts à valeur positive</small></article>
    <article class="stat-card"><span class="stat-label">Indexeur</span><strong class="stat-value">${data.rpcConnected ? 'Connecté' : 'Déconnecté'}</strong><small class="stat-hint">${escapeHtml(data.state)} · ${data.historyComplete ? 'historique exhaustif' : 'historique partiel'}</small></article>
  </div>`;
}

function blockRows(blocks) {
  if (!blocks.length) return '<tr><td colspan="4" class="empty">Aucun bloc indexé disponible.</td></tr>';
  return blocks.map((block) => `<tr>
    <td>${blockLink(block.number)}</td><td>${link(explorerRoutePath('block', block.number), short(block.hash), block.hash)}</td>
    <td>${number(block.transactionCount)}</td><td>${date(block.timestamp)}</td>
  </tr>`).join('');
}

function txRows(transactions) {
  if (!transactions.length) return '<tr><td colspan="6" class="empty">Aucune transaction native indexée.</td></tr>';
  return transactions.map((tx) => `<tr>
    <td>${txHashLink(tx.hash)}</td><td>${addressLink(tx.from)}</td><td>${addressLink(tx.to)}</td>
    <td class="amount">${escapeHtml(tx.valueDgv)} DGV</td><td>${blockLink(tx.blockNumber)}</td><td>${status(tx.status)}</td>
  </tr>`).join('');
}

function tablePanel(title, route, headers, rows) {
  return `<section class="panel"><div class="panel-head"><h2>${title}</h2><a class="text-link" href="${explorerHash(route)}">Voir tout →</a></div>
    <div class="table-wrap"><table><thead><tr>${headers.map((header) => `<th>${header}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

async function renderDashboard() {
  showLoading();
  const [stats, blocks, transactions, chainId, head] = await Promise.all([
    api('/stats'), api(`/blocks?limit=5&offset=0`), api(`/transactions?limit=5&offset=0`),
    rpc('eth_chainId'), rpc('eth_blockNumber')
  ]);
  const actualChain = Number(BigInt(chainId));
  const actualHead = Number(BigInt(head));
  content.innerHTML = `
    <div class="page-heading"><div><h2 class="page-title">Vue d’ensemble</h2><p class="subtle">${offlineSnapshotUsed ? 'Archive statique issue du dernier index local disponible.' : 'Données de l’indexeur local et du RPC Besu.'}</p></div><div class="network-badge"><span class="live-dot ${actualChain === 20261019 && !offlineSnapshotUsed ? '' : 'offline'}"></span><span><strong>${offlineSnapshotUsed ? 'Données archivées' : (actualChain === 20261019 ? 'RPC vérifié' : 'Chain ID inattendu')}</strong><small>Chain ID ${offlineSnapshotUsed ? 'du réseau' : 'réel'} ${actualChain}</small></span></div></div>
    ${archiveNotice()}
    <section class="dashboard-section" aria-label="État du réseau">
      <div class="section-heading"><h2>${offlineSnapshotUsed ? 'Dernier état archivé' : 'Réseau en direct'}</h2><p class="subtle">${offlineSnapshotUsed ? 'Indicateurs figés à la date affichée ci-dessus.' : 'Indicateurs vérifiés auprès du RPC et de l’indexeur.'}</p></div>
      ${statsCards({ ...stats, chainHead: actualHead })}
    </section>
    <section class="dashboard-section" aria-label="Activité récente">
    <div class="section-heading"><h2>Activité récente</h2><p class="subtle">Parcourez les données sans quitter cette vue.</p></div>
    <div class="columns">
      ${tablePanel('Blocs récents', 'blocks', ['Bloc', 'Hash', 'Transactions', 'Horodatage'], blockRows(blocks.items))}
      ${tablePanel('Transactions récentes', 'transactions', ['Hash', 'Expéditeur', 'Destinataire', 'Montant', 'Bloc', 'Statut'], txRows(transactions.items))}
    </div>
    </section>
    ${!stats.historyComplete ? '<p class="message">L’indexeur n’a pas encore confirmé un historique complet depuis le bloc genesis.</p>' : ''}
  `;
}

function pagination(page, total, kind, query = '') {
  const current = Math.floor(page / PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return `<nav class="pager" aria-label="Pagination">
    <button data-page="${Math.max(0, current - 1)}" ${current === 0 ? 'disabled' : ''}>Précédent</button>
    <span>Page ${current + 1} / ${pages} · ${number(total)} résultats</span>
    <button data-page="${current + 1}" ${current + 1 >= pages ? 'disabled' : ''}>Suivant</button>
  </nav>`;
}

async function renderBlocks(page = 0) {
  showLoading('Chargement des blocs indexés…');
  const data = await api(`/blocks?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`);
  content.innerHTML = `${archiveNotice()}<div class="page-heading"><div><h2 class="page-title">Blocs</h2><p class="subtle">${offlineSnapshotUsed ? `Fenêtre archivée : ${number(data.pagination.total)} blocs récents et blocs associés aux transferts indexés.` : 'Blocs canoniques enregistrés dans l’indexeur.'}</p></div></div>
    <section class="panel"><div class="table-wrap"><table><thead><tr><th>Numéro</th><th>Hash</th><th>Hash parent</th><th>Transactions</th><th>Horodatage</th></tr></thead><tbody>${data.items.length ? data.items.map((block) => `<tr><td>${blockLink(block.number)}</td><td>${link(explorerRoutePath('block', block.number), short(block.hash), block.hash)}</td><td class="mono">${escapeHtml(short(block.parentHash))}</td><td>${number(block.transactionCount)}</td><td>${date(block.timestamp)}</td></tr>`).join('') : '<tr><td colspan="5" class="empty">Aucun bloc indexé.</td></tr>'}</tbody></table></div>${pagination(data.pagination.offset, data.pagination.total, 'blocks')}</section>`;
  content.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', () => {
    location.hash = explorerRoutePath('blocks', button.dataset.page);
  }));
}

async function renderTransactions(page = 0) {
  showLoading('Chargement des transactions indexées…');
  const data = await api(`/transactions?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`);
  content.innerHTML = `${archiveNotice()}<div class="page-heading"><div><h2 class="page-title">Transactions natives</h2><p class="subtle">${offlineSnapshotUsed ? 'Transferts natifs connus dans l’archive indexée.' : 'Transferts natifs issus des blocs et reçus Besu.'}</p></div></div>
    <section class="panel"><div class="table-wrap"><table><thead><tr><th>Hash</th><th>Expéditeur</th><th>Destinataire</th><th>Montant</th><th>Frais</th><th>Bloc</th><th>Horodatage</th><th>Statut</th></tr></thead><tbody>${data.items.length ? data.items.map((tx) => `<tr><td>${txHashLink(tx.hash)}</td><td>${addressLink(tx.from)}</td><td>${addressLink(tx.to)}</td><td class="amount">${escapeHtml(tx.valueDgv)} DGV</td><td>${escapeHtml(tx.feeDgv)} DGV</td><td>${blockLink(tx.blockNumber)}</td><td>${date(tx.timestamp)}</td><td>${status(tx.status)}</td></tr>`).join('') : '<tr><td colspan="8" class="empty">Aucune transaction native indexée.</td></tr>'}</tbody></table></div>${pagination(data.pagination.offset, data.pagination.total, 'transactions')}</section>`;
  content.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', () => {
    location.hash = explorerRoutePath('transactions', button.dataset.page);
  }));
}

function nftEventRows(events) {
  if (!events.length) {
    return '<tr><td colspan="7" class="empty">Aucun événement NFT indexé par un RPC configuré.</td></tr>';
  }
  return events.map((event) => {
    const participants = [event.seller, event.buyer, event.from, event.to]
      .filter(Boolean)
      .map((address) => addressLink(address))
      .join(' → ');
    const price = event.priceWei === null
      ? '—'
      : `${escapeHtml(wei(event.priceWei))} DGV`;
    const previousPrice = event.previousPriceWei === null
      ? ''
      : `<small>Précédent : ${escapeHtml(wei(event.previousPriceWei))} DGV</small>`;
    return `<tr>
      <td class="nft-event">${escapeHtml(event.eventName)}</td>
      <td>${addressLink(event.nftAddress)}</td>
      <td>${escapeHtml(event.tokenId ?? '—')}</td>
      <td>${participants || '—'}</td>
      <td class="amount">${price}${previousPrice}</td>
      <td>${txHashLink(event.transactionHash)}</td>
      <td>${blockLink(event.blockNumber)} · ${date(event.timestamp)}</td>
    </tr>`;
  }).join('');
}

async function renderNfts(page = 0) {
  showLoading('Chargement des événements NFT indexés…');
  if (!indexerBaseUrl) {
    content.innerHTML = `${archiveNotice()}<section class="panel demo-state">
      <h2>Événements NFT indisponibles dans cette archive</h2>
      <p>L’archive statique ne contient aucun événement ERC‑721. Configurez un RPC Besu et un indexeur avec les adresses vérifiées des contrats NFT pour afficher les créations, transferts et ventes réels.</p>
    </section>`;
    return;
  }
  const data = await api(`/nft-events?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`);
  content.innerHTML = `${archiveNotice()}<div class="page-heading"><div><h2 class="page-title">Activité NFT</h2><p class="subtle">Événements Transfer ERC‑721 et événements du marketplace lus depuis les contrats configurés.</p></div></div>
    <section class="panel"><div class="table-wrap"><table><thead><tr><th>Événement</th><th>Contrat NFT</th><th>Token ID</th><th>Participants</th><th>Montant DGV</th><th>Transaction</th><th>Bloc · date</th></tr></thead><tbody>${nftEventRows(data.items)}</tbody></table></div>${pagination(data.pagination.offset, data.pagination.total, 'nfts')}</section>`;
  content.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', () => {
    location.hash = explorerRoutePath('nfts', button.dataset.page);
  }));
}

function detailRows(pairs) {
  return `<div class="details-grid">${pairs.map(([label, value]) => `<div class="detail-row"><div class="detail-label">${escapeHtml(label)}</div><div class="detail-value">${value}</div></div>`).join('')}</div>`;
}

async function renderTransaction(hash) {
  showLoading('Chargement de la transaction indexée…');
  let tx;
  try {
    tx = await api(`/transactions/${encodeURIComponent(hash)}`);
  } catch (transactionError) {
    const events = await api(`/nft-events?transactionHash=${encodeURIComponent(hash)}&limit=100&offset=0`);
    if (!events.items.length) throw transactionError;
    content.innerHTML = `${archiveNotice()}<div class="page-heading"><div><h2 class="page-title">Transaction NFT</h2><p class="subtle mono">${escapeHtml(hash)}</p></div><span class="status">Confirmée</span></div>
      <section class="panel"><div class="panel-head"><h2>Événements vérifiés dans la transaction</h2></div><div class="table-wrap"><table><thead><tr><th>Événement</th><th>Contrat NFT</th><th>Token ID</th><th>Participants</th><th>Montant</th><th>Bloc</th><th>Date</th></tr></thead><tbody>${nftEventRows(events.items)}</tbody></table></div></section>`;
    return;
  }
  content.innerHTML = `${archiveNotice()}<div class="page-heading"><div><h2 class="page-title">Détails de la transaction</h2><p class="subtle mono">${escapeHtml(tx.hash)}</p></div>${status(tx.status)}</div>
    <section class="panel address-card">${detailRows([
      ['Hash', `<span class="mono">${escapeHtml(tx.hash)}</span>`],
      ['Statut du reçu', status(tx.status)],
      ['Bloc', blockLink(tx.blockNumber)],
      ['Index dans le bloc', escapeHtml(tx.transactionIndex)],
      ['Expéditeur', addressLink(tx.from)],
      ['Destinataire', addressLink(tx.to)],
      ['Montant', `<strong>${escapeHtml(tx.valueDgv)} DGV</strong>`],
      ['Frais réellement consommés', `${escapeHtml(tx.feeDgv)} DGV`],
      ['Gas utilisé', escapeHtml(tx.gasUsed)],
      ['Prix effectif du gas', `${escapeHtml(wei(tx.effectiveGasPriceWei))} DGV/gas`],
      ['Horodatage du bloc', escapeHtml(date(tx.timestamp))]
    ])}</section>`;
}

async function renderBlock(numberOrHash) {
  showLoading('Chargement du bloc indexé…');
  const block = await api(`/blocks/${encodeURIComponent(numberOrHash)}`);
  content.innerHTML = `${archiveNotice()}<div class="page-heading"><div><h2 class="page-title">Bloc ${number(block.number)}</h2><p class="subtle">${offlineSnapshotUsed ? 'Données du dernier instantané indexé.' : 'Données canoniques de l’indexeur.'}</p></div></div>
    <section class="panel address-card">${detailRows([
      ['Numéro', escapeHtml(block.number)],
      ['Hash', `<span class="mono">${escapeHtml(block.hash)}</span>`],
      ['Hash parent', `<span class="mono">${escapeHtml(block.parentHash)}</span>`],
      ['Horodatage', escapeHtml(date(block.timestamp))],
      ['Transactions dans le bloc', escapeHtml(block.transactionCount)]
    ])}</section>
    ${tablePanel('Transferts natifs indexés', 'transactions', ['Hash', 'Expéditeur', 'Destinataire', 'Montant', 'Statut'], txRows(block.transactions ?? []))}`;
}

async function renderAddress(address, page = 0) {
  if (!/^0x[a-fA-F0-9]{40}$/.test(address)) throw new Error('Adresse EVM invalide.');
  showLoading('Lecture du solde sur Besu et chargement de l’historique…');
  const [transactions, summary, balanceHex] = await Promise.all([
    api(`/address/${encodeURIComponent(address)}/transactions?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`),
    api(`/address/${encodeURIComponent(address)}`),
    rpc('eth_getBalance', [address, 'latest'])
  ]);
  const balance = balanceHex === null ? null : wei(BigInt(balanceHex).toString());
  const publicSnapshot = offlineSnapshotUsed
    ? await publicAddressSnapshot(address)
    : null;
  const incomingRows = transactions.items;
  const balanceLabel = offlineSnapshotUsed
    ? 'Dernier solde public archivé'
    : 'Solde natif actuel (Besu RPC)';
  const balanceNote = publicSnapshot
    ? `${publicSnapshot.balanceSource === 'indexed-transfer-reconstruction' ? 'Reconstruit depuis les transferts indexés; non revérifié par RPC' : 'Dernier solde vérifié'} · bloc ${number(publicSnapshot.lastBlockNumber)} · ${escapeHtml(new Date(publicSnapshot.syncedAt).toLocaleString('fr-FR'))}`
    : (balance === null ? 'Aucun solde public archivé pour cette adresse.' : '');
  content.innerHTML = `${archiveNotice()}<div class="page-heading"><div><h2 class="page-title">Adresse</h2><p class="subtle mono">${escapeHtml(address)}</p></div></div>
    <section class="panel address-card"><div class="stat-label">${balanceLabel}</div><div class="balance">${balance === null ? 'Indisponible' : `${escapeHtml(balance)} DGV`}</div><div class="subtle">${balanceNote}</div><div class="subtle">Entrantes : ${number(summary.incomingTransactions)} · Sortantes : ${number(summary.outgoingTransactions)}</div></section>
    <section class="panel" style="margin-top:18px"><div class="panel-head"><h2>Historique de l’adresse</h2></div><div class="table-wrap"><table><thead><tr><th>Hash</th><th>Expéditeur</th><th>Destinataire</th><th>Montant</th><th>Frais</th><th>Bloc</th><th>Statut</th></tr></thead><tbody>${txRows(incomingRows)}</tbody></table></div>${pagination(transactions.pagination.offset, transactions.pagination.total, 'address')}</section>`;
  content.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', () => {
    location.hash = `${explorerRoutePath('address', address)}/${encodeURIComponent(button.dataset.page)}`;
  }));
}

async function universalSearch(value) {
  const query = value.trim();
  if (/^0x[a-fA-F0-9]{40}$/.test(query)) {
    location.hash = explorerRoutePath('address', query);
    return;
  }
  if (/^\d+$/.test(query)) {
    location.hash = explorerRoutePath('block', query);
    return;
  }
  if (/^0x[a-fA-F0-9]{64}$/.test(query)) {
    try {
      await api(`/transactions/${query}`);
      location.hash = explorerRoutePath('transaction', query);
      return;
    } catch (transactionError) {
      try {
        const events = await api(`/nft-events?transactionHash=${query}&limit=1&offset=0`);
        if (events.pagination.total > 0) {
          location.hash = explorerRoutePath('transaction', query);
          return;
        }
      } catch {
        const block = await api(`/blocks/hash/${query}`);
        location.hash = explorerRoutePath('block', block.number);
        return;
      }
      const block = await api(`/blocks/hash/${query}`).catch(() => null);
      if (block) {
        location.hash = explorerRoutePath('block', block.number);
        return;
      }
      throw transactionError;
    }
  }
  throw new Error('Entrez une adresse EVM, un hash 0x de 32 octets ou un numéro de bloc.');
}

async function renderRoute() {
  const parts = decodeURIComponent(location.hash.replace(/^#\/?/, '')).split('/').filter(Boolean);
  const route = parts[0] ?? '';
  const page = Number(parts[1] ?? 0);
  try {
    message.hidden = true;
    if (!route) await renderDashboard();
    else if (route === 'blocks' && Number.isSafeInteger(page) && page >= 0) await renderBlocks(page);
    else if (route === 'transactions' && Number.isSafeInteger(page) && page >= 0) await renderTransactions(page);
    else if (route === 'nfts' && Number.isSafeInteger(page) && page >= 0) await renderNfts(page);
    else if (route === 'block' && parts[1]) await renderBlock(parts[1]);
    else if (route === 'transaction' && parts[1]) await renderTransaction(parts[1]);
    else if (route === 'address' && parts[1]) await renderAddress(parts[1], Number(parts[2] ?? 0));
    else throw new Error('Page Explorer introuvable.');
  } catch (error) {
    showError(error);
  }
}

searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  universalSearch(searchInput.value).catch(showError);
});
window.addEventListener('hashchange', () => void renderRoute());
void renderRoute();
