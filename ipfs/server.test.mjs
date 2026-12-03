import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createPinataServer } from './server.mjs';

const ORIGIN = 'https://dimitri-guekam.github.io';
const CID = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3k3r7kx5zrj73xuk7f3v6m4e4';
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
  server.closeAllConnections();
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

test('requires a server-side Pinata secret and explicit browser origins', () => {
  assert.throws(() => createPinataServer(), /PINATA_JWT/);
  assert.throws(() => createPinataServer({ jwt: 'secret', allowedOrigins: [] }), /origine autorisée/);
});

test('pins PNG and valid metadata while keeping the JWT out of browser responses', async (context) => {
  const pinataRequests = [];
  const server = createPinataServer({
    jwt: 'server-only-test-secret',
    allowedOrigins: [ORIGIN],
    fetchImpl: async (url, options) => {
      pinataRequests.push({ url: String(url), options });
      return Response.json({ IpfsHash: CID });
    }
  });
  const url = await listen(server);
  context.after(() => close(server));

  const imageResponse = await fetch(`${url}/api/ipfs/image`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'image/png' },
    body: PNG
  });
  assert.equal(imageResponse.status, 201);
  const imagePayload = await imageResponse.json();
  assert.deepEqual(imagePayload, { uri: `ipfs://${CID}` });
  assert.equal(pinataRequests[0].url, 'https://api.pinata.cloud/pinning/pinFileToIPFS');
  assert.equal(pinataRequests[0].options.headers.authorization, 'Bearer server-only-test-secret');
  assert.equal(imageResponse.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal(JSON.stringify(imagePayload).includes('secret'), false);

  const metadataResponse = await fetch(`${url}/api/ipfs/metadata`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'DIGEVRA GENESIS #001 - The Genesis Lion',
      description: 'Original artwork metadata.',
      image: `ipfs://${CID}`,
      attributes: [
        { trait_type: 'Collection', value: 'DIGEVRA GENESIS' },
        { trait_type: 'Edition', value: '001' }
      ]
    })
  });
  assert.equal(metadataResponse.status, 201);
  assert.deepEqual(await metadataResponse.json(), { uri: `ipfs://${CID}` });
  assert.equal(pinataRequests[1].url, 'https://api.pinata.cloud/pinning/pinJSONToIPFS');
  assert.equal(pinataRequests[1].options.headers.authorization, 'Bearer server-only-test-secret');
});

test('rejects invalid images, unsafe metadata, and unapproved origins before pinning', async (context) => {
  let upstreamCount = 0;
  const server = createPinataServer({
    jwt: 'server-only-test-secret',
    allowedOrigins: [ORIGIN],
    fetchImpl: async () => {
      upstreamCount++;
      return Response.json({ IpfsHash: CID });
    }
  });
  const url = await listen(server);
  context.after(() => close(server));

  const invalidImage = await fetch(`${url}/api/ipfs/image`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'image/png' },
    body: Buffer.from('not a PNG')
  });
  assert.equal(invalidImage.status, 400);

  const invalidMetadata = await fetch(`${url}/api/ipfs/metadata`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Bad image',
      description: '',
      image: 'https://example.test/placeholder.png',
      attributes: []
    })
  });
  assert.equal(invalidMetadata.status, 400);

  const deniedOrigin = await fetch(`${url}/api/ipfs/image`, {
    method: 'POST',
    headers: { origin: 'https://attacker.example', 'content-type': 'image/png' },
    body: PNG
  });
  assert.equal(deniedOrigin.status, 403);
  assert.equal(upstreamCount, 0);
});
