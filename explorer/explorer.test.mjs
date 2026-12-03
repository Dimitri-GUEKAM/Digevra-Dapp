import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const archive = JSON.parse(readFileSync(resolve(
  process.cwd(),
  'public',
  'snapshots',
  'explorer',
  'index.json'
), 'utf8'));
const publicManifest = JSON.parse(readFileSync(resolve(
  process.cwd(),
  'public',
  'snapshots',
  'digevra',
  'manifest.json'
), 'utf8'));
const publicSnapshot = JSON.parse(readFileSync(resolve(
  process.cwd(),
  'public',
  'snapshots',
  'digevra',
  '0x35b4336ef00ed099e030d29f925f2c69fd86b912.json'
), 'utf8'));
const PUBLIC_ADDRESS = publicManifest.addresses[0];
const ARCHIVE_VERSION = '012345abcdef';

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });
}

test('loads the archived dashboard when no live endpoints are configured', async () => {
  const dom = new JSDOM(
    '<a id="wallet-link"></a><form id="search-form"><input id="search-input"></form><div id="global-message" hidden></div><section id="content"></section>',
    { url: 'https://dimitri-guekam.github.io/Digevra-Dapp/explorer/' }
  );
  const previousGlobals = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    fetch: globalThis.fetch,
    DIGEVRA_CONFIG: globalThis.DIGEVRA_CONFIG,
    DIGEVRA_ARCHIVE_VERSION: globalThis.DIGEVRA_ARCHIVE_VERSION
  };
  const requestedUrls = [];
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  globalThis.location = dom.window.location;
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url));
    if (String(url).includes('/snapshots/explorer/index.json')) return jsonResponse(archive);
    throw new Error(`Unexpected offline Explorer request: ${String(url)}`);
  };
  globalThis.DIGEVRA_ARCHIVE_VERSION = ARCHIVE_VERSION;
  globalThis.DIGEVRA_CONFIG = {
    deploymentMode: 'demo',
    chainId: 20261019,
    rpcUrl: '',
    indexerApiUrl: '',
    walletUrl: 'https://dimitri-guekam.github.io/Digevra-Dapp/',
    explorerUrl: 'https://dimitri-guekam.github.io/Digevra-Dapp/explorer/'
  };

  try {
    await import('./explorer.js?demo-mode-regression');
    await new Promise((resolve) => setTimeout(resolve, 0));

    const content = document.querySelector('#content').textContent;
    assert.match(content, /Données archivées/);
    assert.match(content, /Mode archive/);
    assert.match(content, /bloc 69(?:,|\s)572/);
    assert.equal(requestedUrls.length, 1);
    assert.match(requestedUrls[0], new RegExp(`index\\.json\\?v=${ARCHIVE_VERSION}$`));
    assert.equal(
      document.querySelector('#wallet-link').href,
      'https://dimitri-guekam.github.io/Digevra-Dapp/'
    );
  } finally {
    dom.window.close();
    for (const [name, value] of Object.entries(previousGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

test('shows the public DGV balance and archived history only for an allowlisted address', async () => {
  const address = PUBLIC_ADDRESS;
  const dom = new JSDOM(
    '<a id="wallet-link"></a><form id="search-form"><input id="search-input"></form><div id="global-message" hidden></div><section id="content"></section>',
    { url: `https://dimitri-guekam.github.io/Digevra-Dapp/explorer/#/address/${address}` }
  );
  const previousGlobals = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    fetch: globalThis.fetch,
    DIGEVRA_CONFIG: globalThis.DIGEVRA_CONFIG,
    DIGEVRA_ARCHIVE_VERSION: globalThis.DIGEVRA_ARCHIVE_VERSION
  };
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  globalThis.location = dom.window.location;
  globalThis.DIGEVRA_ARCHIVE_VERSION = ARCHIVE_VERSION;
  globalThis.DIGEVRA_CONFIG = {
    deploymentMode: 'demo',
    chainId: 20261019,
    rpcUrl: '',
    indexerApiUrl: '',
    walletUrl: 'https://dimitri-guekam.github.io/Digevra-Dapp/',
    explorerUrl: 'https://dimitri-guekam.github.io/Digevra-Dapp/explorer/'
  };
  globalThis.fetch = async (url) => {
    const requestedUrl = String(url);
    if (requestedUrl.includes('/snapshots/explorer/index.json')) return jsonResponse(archive);
    if (requestedUrl.endsWith('/snapshots/digevra/manifest.json')) return jsonResponse(publicManifest);
    if (requestedUrl.endsWith(`/${address.toLowerCase()}.json`)) return jsonResponse(publicSnapshot);
    throw new Error(`Unexpected offline Explorer request: ${requestedUrl}`);
  };

  try {
    await import('./explorer.js?allowlisted-address-archive-regression');
    await new Promise((resolve) => setTimeout(resolve, 0));

    const content = document.querySelector('#content').textContent;
    assert.match(content, /Mode archive/);
    assert.match(content, /Dernier solde public archivé/);
    assert.match(content, /4992\.999999999895 DGV/);
    assert.match(content, /non revérifié par RPC/);
    assert.match(content, /Historique de l’adresse/);
    assert.ok(document.querySelector(
      'a[title="0x954847f6c00699f1c5231c29d3027f1583e4c97da01917591681b435b316bde3"]'
    ));
    assert.equal(document.querySelector('#global-message').hidden, true);
  } finally {
    dom.window.close();
    for (const [name, value] of Object.entries(previousGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

test('does not expose a balance snapshot for a non-allowlisted address', async () => {
  const address = '0x1111111111111111111111111111111111111111';
  const dom = new JSDOM(
    `<a id="wallet-link"></a><form id="search-form"><input id="search-input"></form><div id="global-message" hidden></div><section id="content"></section>`,
    { url: `https://dimitri-guekam.github.io/Digevra-Dapp/explorer/#/address/${address}` }
  );
  const previousGlobals = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    fetch: globalThis.fetch,
    DIGEVRA_CONFIG: globalThis.DIGEVRA_CONFIG,
    DIGEVRA_ARCHIVE_VERSION: globalThis.DIGEVRA_ARCHIVE_VERSION
  };
  const requestedUrls = [];
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  globalThis.location = dom.window.location;
  globalThis.DIGEVRA_ARCHIVE_VERSION = ARCHIVE_VERSION;
  globalThis.DIGEVRA_CONFIG = {
    deploymentMode: 'demo',
    chainId: 20261019,
    rpcUrl: '',
    indexerApiUrl: '',
    walletUrl: 'https://dimitri-guekam.github.io/Digevra-Dapp/',
    explorerUrl: 'https://dimitri-guekam.github.io/Digevra-Dapp/explorer/'
  };
  globalThis.fetch = async (url) => {
    const requestedUrl = String(url);
    requestedUrls.push(requestedUrl);
    if (requestedUrl.includes('/snapshots/explorer/index.json')) return jsonResponse(archive);
    if (requestedUrl.endsWith('/snapshots/digevra/manifest.json')) return jsonResponse(publicManifest);
    throw new Error(`Unexpected offline Explorer request: ${requestedUrl}`);
  };

  try {
    await import('./explorer.js?non-allowlisted-address-archive-regression');
    await new Promise((resolve) => setTimeout(resolve, 10));

    const content = document.querySelector('#content').textContent;
    assert.match(content, /Indisponible/, document.querySelector('#global-message').textContent);
    assert.match(content, /Aucun solde public archivé pour cette adresse/);
    assert.doesNotMatch(content, /Dernier solde public archivé[^]*?\d+(?:\.\d+)? DGV/);
    assert.equal(
      requestedUrls.some((url) => url.endsWith(`/${address}.json`)),
      false
    );
    assert.equal(document.querySelector('#global-message').hidden, true);
  } finally {
    dom.window.close();
    for (const [name, value] of Object.entries(previousGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

test('renders block details with a working transactions link', async () => {
  const dom = new JSDOM(
    '<form id="search-form"><input id="search-input"></form><div id="global-message" hidden></div><section id="content"></section>',
    { url: 'http://localhost:4201/#/block/27640' }
  );
  const previousGlobals = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    fetch: globalThis.fetch,
    DIGEVRA_CONFIG: globalThis.DIGEVRA_CONFIG
  };
  const block = {
    number: 27640,
    hash: `0x${'a'.repeat(64)}`,
    parentHash: `0x${'b'.repeat(64)}`,
    timestamp: 1794831435,
    transactionCount: 1,
    transactions: []
  };

  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  globalThis.location = dom.window.location;
  globalThis.fetch = async () => new Response(JSON.stringify(block), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });

  try {
    await import('./explorer.js?block-route-regression');
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.match(document.querySelector('#content').textContent, /Bloc 27(?:,|\s)640/);
    assert.equal(document.querySelector('#global-message').hidden, true);
    assert.equal(
      document.querySelector('#content a[href="#/transactions"]').textContent,
      'Voir tout →'
    );
  } finally {
    dom.window.close();
    for (const [name, value] of Object.entries(previousGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

test('uses local Explorer proxies instead of expired public endpoints during development', async () => {
  const dom = new JSDOM(
    '<a id="wallet-link"></a><form id="search-form"><input id="search-input"></form><div id="global-message" hidden></div><section id="content"></section>',
    { url: 'http://localhost:4201/#/' }
  );
  const previousGlobals = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    fetch: globalThis.fetch,
    DIGEVRA_CONFIG: globalThis.DIGEVRA_CONFIG
  };
  const requestedUrls = [];
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  globalThis.location = dom.window.location;
  globalThis.DIGEVRA_CONFIG = {
    deploymentMode: 'live',
    chainId: 20261019,
    rpcUrl: 'https://expired-tunnel.example.test/rpc',
    indexerApiUrl: 'https://expired-tunnel.example.test/api',
    walletUrl: 'https://dimitri-guekam.github.io/Digevra-Dapp/',
    explorerUrl: 'https://dimitri-guekam.github.io/Digevra-Dapp/explorer/'
  };
  globalThis.fetch = async (url, options = {}) => {
    requestedUrls.push(String(url));
    if (String(url) === '/rpc') {
      const { method } = JSON.parse(options.body);
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: method === 'eth_chainId' ? '0x135289b' : '0x9fde'
      }), { status: 200 });
    }
    if (String(url) === '/api/stats') {
      return new Response(JSON.stringify({
        chainHead: 40926,
        indexedBlocks: 40927,
        indexedTransactions: 14,
        historyComplete: true,
        state: 'ready'
      }), { status: 200 });
    }
    if (String(url).startsWith('/api/blocks?')) {
      return new Response(JSON.stringify({
        items: [],
        pagination: { limit: 5, offset: 0, total: 0, hasMore: false }
      }), { status: 200 });
    }
    if (String(url).startsWith('/api/transactions?')) {
      return new Response(JSON.stringify({
        items: [],
        pagination: { limit: 5, offset: 0, total: 0, hasMore: false }
      }), { status: 200 });
    }
    throw new Error(`Unexpected local Explorer request: ${String(url)}`);
  };

  try {
    await import('./explorer.js?local-proxy-priority-regression');
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(new Set(requestedUrls), new Set([
      '/api/stats',
      '/api/blocks?limit=5&offset=0',
      '/api/transactions?limit=5&offset=0',
      '/rpc'
    ]));
    assert.match(document.querySelector('#content').textContent, /RPC vérifié/);
  } finally {
    dom.window.close();
    for (const [name, value] of Object.entries(previousGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

test('shows indexed NFT events on the Explorer NFT route', async () => {
  const event = {
    eventName: 'NFTSold',
    nftAddress: '0x3333333333333333333333333333333333333333',
    tokenId: '42',
    seller: '0x1111111111111111111111111111111111111111',
    buyer: '0x2222222222222222222222222222222222222222',
    from: null,
    to: null,
    priceWei: '2500000000000000000',
    previousPriceWei: null,
    transactionHash: `0x${'c'.repeat(64)}`,
    blockNumber: 12,
    timestamp: 1_700_000_012
  };
  const dom = new JSDOM(
    '<a id="wallet-link"></a><form id="search-form"><input id="search-input"></form><div id="global-message" hidden></div><section id="content"></section>',
    { url: 'https://explorer.example/#/nfts' }
  );
  const previousGlobals = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    fetch: globalThis.fetch,
    DIGEVRA_CONFIG: globalThis.DIGEVRA_CONFIG
  };
  const requestedUrls = [];
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  globalThis.location = dom.window.location;
  globalThis.DIGEVRA_CONFIG = {
    deploymentMode: 'live',
    rpcUrl: 'https://rpc.example',
    indexerApiUrl: 'https://indexer.example/api'
  };
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url));
    return jsonResponse({
      items: [event],
      pagination: { limit: 10, offset: 0, total: 1, hasMore: false }
    });
  };

  try {
    await import('./explorer.js?nft-activity-route-regression');
    await new Promise((resolve) => setTimeout(resolve, 0));

    const content = document.querySelector('#content');
    assert.match(content.textContent, /Activité NFT/);
    assert.match(content.textContent, /NFTSold/);
    assert.match(content.textContent, /2\.5 DGV/);
    assert.ok(content.querySelector(`a[title="${event.transactionHash}"]`));
    assert.deepEqual(requestedUrls, [
      'https://indexer.example/api/nft-events?limit=10&offset=0'
    ]);
    assert.equal(document.querySelector('#global-message').hidden, true);
  } finally {
    dom.window.close();
    for (const [name, value] of Object.entries(previousGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

test('does not present NFT events when demo mode has no live indexer', async () => {
  const dom = new JSDOM(
    '<a id="wallet-link"></a><form id="search-form"><input id="search-input"></form><div id="global-message" hidden></div><section id="content"></section>',
    { url: 'https://explorer.example/#/nfts' }
  );
  const previousGlobals = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    fetch: globalThis.fetch,
    DIGEVRA_CONFIG: globalThis.DIGEVRA_CONFIG
  };
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  globalThis.location = dom.window.location;
  globalThis.DIGEVRA_CONFIG = {
    deploymentMode: 'demo',
    rpcUrl: '',
    indexerApiUrl: ''
  };
  globalThis.fetch = async (url) => {
    throw new Error(`Demo NFT route must not request live data: ${String(url)}`);
  };

  try {
    await import('./explorer.js?demo-nft-route-regression');
    await new Promise((resolve) => setTimeout(resolve, 0));

    const content = document.querySelector('#content').textContent;
    assert.match(content, /Événements NFT indisponibles dans cette archive/);
    assert.match(content, /aucun événement ERC‑721/);
    assert.doesNotMatch(content, /NFTSold|Transfer/);
    assert.equal(document.querySelector('#global-message').hidden, true);
  } finally {
    dom.window.close();
    for (const [name, value] of Object.entries(previousGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

test('opens a transaction detail page using its indexed NFT events', async () => {
  const transactionHash = `0x${'d'.repeat(64)}`;
  const event = {
    eventName: 'Transfer',
    nftAddress: '0x3333333333333333333333333333333333333333',
    tokenId: '42',
    from: '0x1111111111111111111111111111111111111111',
    to: '0x2222222222222222222222222222222222222222',
    seller: null,
    buyer: null,
    priceWei: null,
    previousPriceWei: null,
    transactionHash,
    blockNumber: 13,
    timestamp: 1_700_000_013
  };
  const dom = new JSDOM(
    '<a id="wallet-link"></a><form id="search-form"><input id="search-input"></form><div id="global-message" hidden></div><section id="content"></section>',
    { url: `https://explorer.example/#/transaction/${transactionHash}` }
  );
  const previousGlobals = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    fetch: globalThis.fetch,
    DIGEVRA_CONFIG: globalThis.DIGEVRA_CONFIG
  };
  const requestedUrls = [];
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  globalThis.location = dom.window.location;
  globalThis.DIGEVRA_CONFIG = {
    deploymentMode: 'live',
    rpcUrl: 'https://rpc.example',
    indexerApiUrl: 'https://indexer.example/api'
  };
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url));
    if (String(url).startsWith('https://indexer.example/api/transactions/')) {
      return new Response(JSON.stringify({ error: 'Transaction not indexed.' }), { status: 404 });
    }
    return jsonResponse({
      items: [event],
      pagination: { limit: 100, offset: 0, total: 1, hasMore: false }
    });
  };

  try {
    await import('./explorer.js?nft-only-transaction-regression');
    await new Promise((resolve) => setTimeout(resolve, 0));

    const content = document.querySelector('#content');
    assert.match(content.textContent, /Transaction NFT/);
    assert.match(content.textContent, /Transfer/);
    assert.match(content.textContent, /Token ID/);
    assert.deepEqual(requestedUrls, [
      `https://indexer.example/api/transactions/${transactionHash}`,
      `https://indexer.example/api/nft-events?transactionHash=${transactionHash}&limit=100&offset=0`
    ]);
    assert.equal(document.querySelector('#global-message').hidden, true);
  } finally {
    dom.window.close();
    for (const [name, value] of Object.entries(previousGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});
