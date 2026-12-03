# Pinata upload service

This Node.js service pins only validated PNG images and tightly constrained NFT
metadata JSON. It keeps `PINATA_JWT` on the server, applies an explicit CORS
allowlist, bounds request sizes and request rates, and validates Pinata's CID
before returning an `ipfs://` URI. It is not part of the static GitHub Pages
artifact and must be deployed to a trusted persistent HTTPS host before an
Angular upload flow can use it.

Run locally without saving secrets in the repository:

```powershell
$env:PINATA_JWT = '<server-side Pinata JWT>'
$env:DIGEVRA_IPFS_ALLOWED_ORIGINS = 'http://localhost:4200'
node .\ipfs\server.mjs
```

The upload API accepts a PNG at `POST /api/ipfs/image` and validated JSON
metadata at `POST /api/ipfs/metadata`. The response contains the real URI
returned by Pinata. No API key, image CID, or metadata CID is hardcoded.
