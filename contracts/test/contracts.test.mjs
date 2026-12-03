import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import {
  BrowserProvider,
  ContractFactory,
  parseEther
} from 'ethers';
import ganache from 'ganache';
import { assertCompiled, getArtifact } from '../scripts/compile.mjs';

const IPFS_URI = 'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3k3r7kx5zrj73xuk7f3v6m4e4';

let chain;
let provider;
let deployer;
let seller;
let buyer;
let other;
let royaltyReceiver;
let official;
let community;
let market;

async function deploy(artifact, signer, args = []) {
  const contract = await new ContractFactory(
    artifact.abi,
    artifact.bytecode,
    signer
  ).deploy(...args);
  await contract.waitForDeployment();
  return contract;
}

async function mintAndApprove() {
  await (await official.mintOfficial(await seller.getAddress(), IPFS_URI)).wait();
  await (await official.connect(seller).approve(await market.getAddress(), 1)).wait();
  const tx = await market.connect(seller).listNFT(
    await official.getAddress(),
    1,
    parseEther('100')
  );
  await tx.wait();
  return tx;
}

beforeEach(async () => {
  assertCompiled();
  chain = ganache.provider({
    chain: { chainId: 20261019 },
    wallet: { deterministic: true, totalAccounts: 6, defaultBalance: 1000 }
  });
  provider = new BrowserProvider(chain);
  [deployer, seller, buyer, other, royaltyReceiver] = await Promise.all(
    Array.from({ length: 5 }, (_, index) => provider.getSigner(index))
  );

  official = await deploy(
    getArtifact('DIGEVRANFT.sol', 'DIGEVRANFT'),
    deployer,
    [await royaltyReceiver.getAddress()]
  );
  community = await deploy(
    getArtifact('DIGEVRANFT.sol', 'DigevraCommunityNFT'),
    deployer
  );
  market = await deploy(
    getArtifact('DIGEVRAMarketplace.sol', 'DIGEVRAMarketplace'),
    deployer
  );
});

afterEach(async () => {
  await chain?.disconnect();
});

test('reserves and caps all ten official tokens to the collection owner', async () => {
  await assert.rejects(
    official.connect(other).mintOfficial(await other.getAddress(), IPFS_URI)
  );
  await assert.rejects(
    official.mintOfficial(await seller.getAddress(), 'https://example.test/1.json')
  );

  for (let tokenId = 1; tokenId <= 10; tokenId++) {
    await (await official.mintOfficial(await seller.getAddress(), IPFS_URI)).wait();
    assert.equal(await official.ownerOf(tokenId), await seller.getAddress());
    assert.equal(await official.tokenURI(tokenId), IPFS_URI);
  }
  assert.equal(await official.officialMinted(), 10n);
  await assert.rejects(
    official.mintOfficial(await seller.getAddress(), IPFS_URI)
  );
});

test('mints community NFTs separately and fixes creator royalties at five percent', async () => {
  await (await community.connect(seller).mint(IPFS_URI)).wait();
  assert.equal(await community.ownerOf(1), await seller.getAddress());
  assert.equal(await community.creatorOf(1), await seller.getAddress());
  assert.equal(await community.tokenURI(1), IPFS_URI);
  assert.equal(await official.officialMinted(), 0n);
  assert.deepEqual(
    [...await community.royaltyInfo(1, parseEther('100'))],
    [await seller.getAddress(), parseEther('5')]
  );
});

test('requires owner authorization and a positive price before listing', async () => {
  await (await official.mintOfficial(await seller.getAddress(), IPFS_URI)).wait();
  await assert.rejects(
    market.connect(seller).listNFT(await official.getAddress(), 1, parseEther('100'))
  );
  await (await official.connect(seller).approve(await market.getAddress(), 1)).wait();
  await assert.rejects(
    market.connect(seller).listNFT(await official.getAddress(), 1, 0)
  );
  await assert.rejects(
    market.connect(other).listNFT(await official.getAddress(), 1, parseEther('100'))
  );
});

test('updates and cancels a listing only at the seller’s request', async () => {
  await mintAndApprove();
  await assert.rejects(market.connect(other).updatePrice(1, parseEther('90')));
  await (await market.connect(seller).updatePrice(1, parseEther('90'))).wait();
  assert.equal((await market.getListing(1)).price, parseEther('90'));
  await assert.rejects(market.connect(other).cancelListing(1));
  await (await market.connect(seller).cancelListing(1)).wait();
  assert.equal(await market.activeListingCount(), 0n);
  assert.equal((await market.getListing(1)).seller, '0x0000000000000000000000000000000000000000');
});

test('pays five percent royalty, seller proceeds, and transfers ownership atomically', async () => {
  const listingTx = await mintAndApprove();
  const listingReceipt = await listingTx.wait();
  const listingLog = listingReceipt.logs
    .map((log) => {
      try { return market.interface.parseLog(log); } catch { return null; }
    })
    .find((event) => event?.name === 'NFTListed');
  assert.ok(listingLog);

  const royaltyReceiverAddress = await royaltyReceiver.getAddress();
  const sellerAddress = await seller.getAddress();
  const royaltyBefore = await provider.getBalance(
    royaltyReceiverAddress,
    listingReceipt.blockNumber
  );
  const sellerBefore = await provider.getBalance(sellerAddress, listingReceipt.blockNumber);
  const saleTx = await market.connect(buyer).buyNFT(1, { value: parseEther('100') });
  const receipt = await saleTx.wait();
  const royaltyAfter = await provider.getBalance(royaltyReceiverAddress, receipt.blockNumber);
  const sellerAfter = await provider.getBalance(sellerAddress, receipt.blockNumber);

  assert.equal(royaltyAfter - royaltyBefore, parseEther('5'));
  assert.equal(sellerAfter - sellerBefore, parseEther('95'));
  assert.equal(await official.ownerOf(1), await buyer.getAddress());
  assert.equal(await market.activeListingCount(), 0n);
  const saleEvent = receipt.logs
    .map((log) => {
      try { return market.interface.parseLog(log); } catch { return null; }
    })
    .find((event) => event?.name === 'NFTSold');
  assert.equal(saleEvent?.args.royaltyAmount, parseEther('5'));
  assert.equal(saleEvent?.args.price, parseEther('100'));
});

test('rejects repeat purchases, insufficient payment, and stale listings', async () => {
  await mintAndApprove();
  await assert.rejects(
    market.connect(buyer).buyNFT(1, { value: parseEther('99') })
  );

  const underfunded = await provider.getSigner(5);
  await assert.rejects(
    market.connect(underfunded).buyNFT(1, { value: parseEther('1001') })
  );
  assert.equal(await official.ownerOf(1), await seller.getAddress());

  await (await market.connect(buyer).buyNFT(1, { value: parseEther('100') })).wait();
  await assert.rejects(
    market.connect(other).buyNFT(1, { value: parseEther('100') })
  );
  assert.equal(await official.ownerOf(1), await buyer.getAddress());

  await (await official.connect(buyer).approve(await market.getAddress(), 1)).wait();
  await (await market.connect(buyer).listNFT(
    await official.getAddress(),
    1,
    parseEther('10')
  )).wait();
  await (await official.connect(buyer).transferFrom(
    await buyer.getAddress(),
    await other.getAddress(),
    1
  )).wait();
  await assert.rejects(
    market.connect(seller).buyNFT(2, { value: parseEther('10') })
  );
  assert.equal(await official.ownerOf(1), await other.getAddress());
});

test('supports direct NFT transfers without marketplace approval', async () => {
  await (await official.mintOfficial(await seller.getAddress(), IPFS_URI)).wait();
  await (await official.connect(seller).transferFrom(
    await seller.getAddress(),
    await buyer.getAddress(),
    1
  )).wait();
  assert.equal(await official.ownerOf(1), await buyer.getAddress());
  assert.equal(await market.activeListingCount(), 0n);
});
