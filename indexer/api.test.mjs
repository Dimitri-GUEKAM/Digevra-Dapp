import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApiServer } from './api.mjs';
import { IndexStore } from './store.mjs';

const addressA = '0x1111111111111111111111111111111111111111';
const addressB = '0x2222222222222222222222222222222222222222';
const nftAddress = '0x3333333333333333333333333333333333333333';

test('serves parameterized transaction/address queries with bounded pagination', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'digevra-api-'));
  const store = new IndexStore(join(directory, 'api.sqlite'));
  const blockHash = `0x${'1'.repeat(64)}`;
  const hashes = [`0x${'a'.repeat(64)}`, `0x${'b'.repeat(64)}`];
  for (let number = 1; number <= 2; number += 1) {
    store.saveBlock({
      number,
      hash: `0x${number.toString(16).repeat(64)}`,
      parentHash: blockHash,
      timestamp: 1_700_000_000 + number,
      transactions: []
    }, [{
      hash: hashes[number - 1],
      transactionIndex: 0,
      from: addressA,
      to: addressB,
      valueWei: '10000000000000000',
      gasUsed: '21000',
      effectiveGasPriceWei: '1000',
      feeWei: '21000000',
      status: 1
    }]);
  }
  store.saveBlock({
    number: 3,
    hash: `0x${'3'.repeat(64)}`,
    parentHash: `0x${'2'.repeat(64)}`,
    timestamp: 1_700_000_003,
    transactions: []
  }, [], [{
    eventName: 'Transfer',
    contractAddress: nftAddress,
    nftAddress,
    tokenId: '7',
    listingId: null,
    fromAddress: '0x0000000000000000000000000000000000000000',
    toAddress: addressA,
    sellerAddress: null,
    buyerAddress: null,
    priceWei: null,
    previousPriceWei: null,
    royaltyReceiver: null,
    royaltyWei: null,
    transactionHash: `0x${'c'.repeat(64)}`,
    blockNumber: 3,
    transactionIndex: 0,
    logIndex: 0,
    timestamp: 1_700_000_003
  }]);

  const status = {
    state: 'ready',
    rpcConnected: true,
    indexedFrom: 0,
    lastIndexedBlock: 2,
    chainHead: 2,
    historyComplete: true
  };
  const server = createApiServer({
    store,
    chainId: 20261019,
    getStatus: () => status
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  context.after(() => {
    server.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).chainId, 20261019);

  const page = await fetch(`${baseUrl}/api/address/${addressA}/transactions?limit=1&offset=0`);
  const payload = await page.json();
  assert.equal(payload.pagination.total, 2);
  assert.equal(payload.pagination.hasMore, true);
  assert.equal(payload.items[0].hash, hashes[1]);
  assert.equal(payload.items[0].valueDgv, '0.01');

  const firstTen = await fetch(
    `${baseUrl}/api/address/${addressA}/transactions?limit=10&offset=0`
  );
  assert.equal(firstTen.status, 200);
  const firstTenPayload = await firstTen.json();
  assert.equal(firstTenPayload.pagination.limit, 10);
  assert.equal(firstTenPayload.pagination.offset, 0);
  assert.equal(firstTenPayload.items.length, 2);

  const nftsResponse = await fetch(`${baseUrl}/api/nfts?owner=${addressA}&limit=10&offset=0`);
  const nftsPayload = await nftsResponse.json();
  assert.equal(nftsResponse.status, 200);
  assert.equal(nftsPayload.pagination.total, 1);
  assert.equal(nftsPayload.items[0].contractAddress, nftAddress);
  assert.equal(nftsPayload.items[0].tokenId, '7');

  const nftEventsResponse = await fetch(
    `${baseUrl}/api/nft-events?contract=${nftAddress}&tokenId=7&limit=10&offset=0`
  );
  const nftEventsPayload = await nftEventsResponse.json();
  assert.equal(nftEventsResponse.status, 200);
  assert.equal(nftEventsPayload.items[0].eventName, 'Transfer');
  assert.equal(nftEventsPayload.items[0].transactionHash, `0x${'c'.repeat(64)}`);

  const nftTransactionEvents = await fetch(
    `${baseUrl}/api/nft-events?transactionHash=0x${'C'.repeat(64)}&limit=10&offset=0`
  );
  const nftTransactionPayload = await nftTransactionEvents.json();
  assert.equal(nftTransactionEvents.status, 200);
  assert.equal(nftTransactionPayload.pagination.total, 1);
  assert.equal(nftTransactionPayload.items[0].transactionHash, `0x${'c'.repeat(64)}`);

  const lookup = await fetch(`${baseUrl}/api/transactions/${hashes[0]}`);
  assert.equal((await lookup.json()).blockNumber, 1);

  const blockHashLookup = await fetch(
    `${baseUrl}/api/blocks/hash/0x${'2'.repeat(64)}`
  );
  const indexedBlock = await blockHashLookup.json();
  assert.equal(blockHashLookup.status, 200);
  assert.equal(indexedBlock.number, 2);
  assert.equal(indexedBlock.hash, `0x${'2'.repeat(64)}`);
  assert.equal(indexedBlock.transactions[0].hash, hashes[1]);

  const missingBlockHash = await fetch(
    `${baseUrl}/api/blocks/hash/0x${'f'.repeat(64)}`
  );
  assert.equal(missingBlockHash.status, 404);

  const badAddress = await fetch(`${baseUrl}/api/address/not-an-address/transactions`);
  assert.equal(badAddress.status, 400);
  const oversized = await fetch(`${baseUrl}/api/transactions?limit=101`);
  assert.equal(oversized.status, 400);
  const badNftHash = await fetch(`${baseUrl}/api/nft-events?transactionHash=invalid`);
  assert.equal(badNftHash.status, 400);
  const methodNotAllowed = await fetch(`${baseUrl}/api/stats`, { method: 'POST' });
  assert.equal(methodNotAllowed.status, 405);
});
