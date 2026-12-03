import { createServer } from 'node:http';
import { isIP } from 'node:net';

const PINATA_FILE_URL = 'https://api.pinata.cloud/pinning/pinFileToIPFS';
const PINATA_JSON_URL = 'https://api.pinata.cloud/pinning/pinJSONToIPFS';
const DEFAULT_IMAGE_LIMIT = 15 * 1024 * 1024;
const METADATA_LIMIT = 64 * 1024;
const CID_PATTERN = /^(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{20,})$/;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  response.end(JSON.stringify(payload));
}

async function readBody(request, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) throw Object.assign(new Error('Upload trop volumineux.'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

function validateMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error('Métadonnées invalides.'), { status: 400 });
  }
  const allowedKeys = new Set(['name', 'description', 'image', 'attributes']);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    throw Object.assign(new Error('Champ de métadonnées non autorisé.'), { status: 400 });
  }
  if (
    typeof value.name !== 'string' ||
    value.name.trim().length === 0 ||
    value.name.length > 160 ||
    typeof value.description !== 'string' ||
    value.description.length > 4000 ||
    typeof value.image !== 'string' ||
    !value.image.startsWith('ipfs://') ||
    !CID_PATTERN.test(value.image.slice('ipfs://'.length).split('/')[0]) ||
    value.image.slice('ipfs://'.length).includes('..') ||
    !Array.isArray(value.attributes) ||
    value.attributes.length > 32 ||
    value.attributes.some((attribute) =>
      !attribute ||
      typeof attribute !== 'object' ||
      Array.isArray(attribute) ||
      Object.keys(attribute).some((key) => !['trait_type', 'value'].includes(key)) ||
      typeof attribute.trait_type !== 'string' ||
      attribute.trait_type.trim().length === 0 ||
      attribute.trait_type.length > 64 ||
      typeof attribute.value !== 'string' ||
      attribute.value.length > 256
    )
  ) {
    throw Object.assign(new Error('Format de métadonnées NFT invalide.'), { status: 400 });
  }
}

function validateCid(payload) {
  const cid = payload?.IpfsHash;
  if (typeof cid !== 'string' || !CID_PATTERN.test(cid)) {
    throw new Error('Pinata a retourné un CID invalide.');
  }
  return cid;
}

export function createPinataServer({
  jwt,
  allowedOrigins = ['https://dimitri-guekam.github.io', 'http://localhost:4200'],
  fetchImpl = fetch,
  imageLimit = DEFAULT_IMAGE_LIMIT,
  rateLimitMax = 20,
  rateLimitWindowMs = 60_000
} = {}) {
  if (typeof jwt !== 'string' || !jwt.trim()) {
    throw new Error('PINATA_JWT est requis pour activer le service de pinning.');
  }
  if (!Array.isArray(allowedOrigins) || allowedOrigins.length === 0) {
    throw new Error('Configurez au moins une origine autorisée pour le service IPFS.');
  }
  const allowed = new Set(allowedOrigins.map((origin) => new URL(origin).origin));
  const rateLimits = new Map();

  return createServer(async (request, response) => {
    const origin = request.headers.origin;
    if (typeof origin !== 'string' || !allowed.has(origin)) {
      sendJson(response, 403, { error: 'Origine non autorisée.' });
      return;
    }
    response.setHeader('access-control-allow-origin', origin);
    response.setHeader('vary', 'Origin');
    response.setHeader('access-control-allow-methods', 'POST, OPTIONS');
    response.setHeader('access-control-allow-headers', 'content-type');
    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'Seule la méthode POST est acceptée.' });
      return;
    }

    const clientIp = request.socket.remoteAddress ?? 'unknown';
    const now = Date.now();
    const limit = rateLimits.get(clientIp);
    if (limit && now - limit.startedAt < rateLimitWindowMs && limit.count >= rateLimitMax) {
      sendJson(response, 429, { error: 'Limite de téléversement atteinte; réessayez plus tard.' });
      return;
    }
    if (!limit || now - limit.startedAt >= rateLimitWindowMs) {
      rateLimits.set(clientIp, { startedAt: now, count: 1 });
    } else {
      limit.count += 1;
    }

    const path = new URL(request.url, 'http://localhost').pathname;
    try {
      if (path === '/api/ipfs/image') {
        const contentType = request.headers['content-type']?.toLowerCase();
        if (contentType !== 'image/png') {
          sendJson(response, 415, { error: 'Seules les images PNG sont acceptées.' });
          return;
        }
        const image = await readBody(request, imageLimit);
        if (image.length < PNG_SIGNATURE.length ||
            !image.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
          sendJson(response, 400, { error: 'Le fichier transmis n’est pas un PNG valide.' });
          return;
        }
        const form = new FormData();
        form.append('file', new Blob([image], { type: 'image/png' }), 'digevra-nft.png');
        const pinataResponse = await fetchImpl(PINATA_FILE_URL, {
          method: 'POST',
          headers: { authorization: `Bearer ${jwt}` },
          body: form,
          signal: AbortSignal.timeout(30_000)
        });
        if (!pinataResponse.ok) {
          sendJson(response, 502, { error: `Échec du pinning Pinata (HTTP ${pinataResponse.status}).` });
          return;
        }
        const cid = validateCid(await pinataResponse.json());
        sendJson(response, 201, { uri: `ipfs://${cid}` });
        return;
      }

      if (path === '/api/ipfs/metadata') {
        if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
          sendJson(response, 415, { error: 'Les métadonnées doivent être envoyées en JSON.' });
          return;
        }
        let metadata;
        try {
          metadata = JSON.parse((await readBody(request, METADATA_LIMIT)).toString('utf8'));
        } catch (error) {
          if (error?.status === 413) throw error;
          sendJson(response, 400, { error: 'JSON des métadonnées invalide.' });
          return;
        }
        validateMetadata(metadata);
        const pinataResponse = await fetchImpl(PINATA_JSON_URL, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${jwt}`,
            'content-type': 'application/json'
          },
          body: JSON.stringify({
            pinataContent: metadata,
            pinataMetadata: { name: metadata.name.slice(0, 80) },
            pinataOptions: { cidVersion: 1 }
          }),
          signal: AbortSignal.timeout(30_000)
        });
        if (!pinataResponse.ok) {
          sendJson(response, 502, { error: `Échec du pinning Pinata (HTTP ${pinataResponse.status}).` });
          return;
        }
        const cid = validateCid(await pinataResponse.json());
        sendJson(response, 201, { uri: `ipfs://${cid}` });
        return;
      }

      sendJson(response, 404, { error: 'Route IPFS introuvable.' });
    } catch (error) {
      sendJson(response, error?.status ?? 502, {
        error: error instanceof Error ? error.message : 'Erreur de téléversement IPFS.'
      });
    }
  });
}

if (process.argv[1] && new URL(import.meta.url).pathname.endsWith(process.argv[1].replaceAll('\\', '/'))) {
  const jwt = process.env.PINATA_JWT;
  const rawOrigins = process.env.DIGEVRA_IPFS_ALLOWED_ORIGINS;
  if (!jwt) throw new Error('Configurez PINATA_JWT dans l’environnement du serveur.');
  if (!rawOrigins) {
    throw new Error('Configurez DIGEVRA_IPFS_ALLOWED_ORIGINS avec des origines HTTPS explicites.');
  }
  const origins = rawOrigins.split(',').map((item) => item.trim()).filter(Boolean);
  if (origins.some((origin) => new URL(origin).protocol !== 'https:' &&
      !['http://localhost:4200', 'http://127.0.0.1:4200'].includes(origin))) {
    throw new Error('Les origines publiques autorisées doivent utiliser HTTPS.');
  }
  const host = process.env.IPFS_UPLOAD_HOST ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '::1' && isIP(host) === 0) {
    throw new Error('IPFS_UPLOAD_HOST doit être une adresse IP explicite.');
  }
  const port = Number(process.env.IPFS_UPLOAD_PORT ?? 4305);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('IPFS_UPLOAD_PORT doit être un port TCP valide.');
  }
  const server = createPinataServer({ jwt, allowedOrigins: origins });
  server.listen(port, host, () => {
    console.log(`DIGEVRA IPFS upload service listening on http://${host}:${port}`);
  });
  process.on('SIGINT', () => server.close(() => process.exit(0)));
}
