# DIGEVRA NFT contracts (local foundation)

This package contains a permissioned ten-token DIGEVRA GENESIS ERC-721,
a separate permissionless community ERC-721, and an approval-based marketplace.
The marketplace accepts native DGV (`msg.value`), reads ERC-2981 royalties, and
settles royalty, seller proceeds, and NFT ownership in one revertible
transaction. Listings are not custodial; each purchase rechecks current
ownership and approval. The contracts have no marketplace administrator or
withdrawal function.

Contract source only accepts `ipfs://` token URIs. The official collection can
only be minted by its owner, has a fixed supply of ten, and cannot be changed
to include user mints. Community NFTs are deployed by a distinct contract, so
their creators cannot mint into or claim official collection token IDs.
Official collection royalties go to the receiver fixed at deployment;
community royalties go to the original creator. Both are fixed at 5%.

## Local checks

```powershell
cd .\contracts
npm ci --omit=optional
npm test
npm run compile
```

Tests use a temporary in-memory Ganache chain configured with Chain ID
`20261019`; they do not connect to, or modify, DIGEVRA.
Omitting optional packages avoids platform-specific Ganache dependencies;
Ganache uses its JavaScript implementation when a native binding is unavailable.

## Deploy gate (not executed automatically)

Never put the deployment key in source, Angular, or a committed environment
file. Obtain explicit authorization before deployment. After authorization and
once a stable DIGEVRA RPC is available, set these values in a protected local
shell or CI secret store:

- `CONFIRM_DIGEVRA_DEPLOYMENT=YES`
- `DIGEVRA_RPC_URL`
- `DIGEVRA_DEPLOYER_PRIVATE_KEY`
- `DIGEVRA_ROYALTY_RECEIVER`

Then run `npm run deploy:digevra`. The script refuses to run without the
explicit confirmation value, validates Chain ID `20261019`, waits for each
deployment receipt, and verifies deployed bytecode. This does not mint the
official collection. Minting awaits published IPFS metadata and a separate
explicit on-chain authorization.

## Remaining production integration

No IPFS credentials, public upload service, permanent Besu endpoint, deployed
contract addresses, or official collection artwork were available during this
local foundation phase. The Angular wallet, Pinata upload service, indexer, and
Explorer now have local integration points, but the marketplace must not be
treated as live until the services and verified contract addresses are
configured. Keep Pinata credentials on a server, upload and pin the final
PNG/JSON assets, and configure the indexer with the deployed NFT and marketplace
addresses. No CID, address, or transaction is fabricated here.
