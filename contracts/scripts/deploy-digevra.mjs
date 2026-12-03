import { ContractFactory, JsonRpcProvider, Wallet, isAddress } from 'ethers';
import { assertCompiled, getArtifact } from './compile.mjs';

const expectedChainId = 20261019n;

if (process.env.CONFIRM_DIGEVRA_DEPLOYMENT !== 'YES') {
  throw new Error(
    'Deployment blocked. Obtain explicit owner authorization, then set CONFIRM_DIGEVRA_DEPLOYMENT=YES.'
  );
}

const rpcUrl = process.env.DIGEVRA_RPC_URL?.trim();
const privateKey = process.env.DIGEVRA_DEPLOYER_PRIVATE_KEY?.trim();
const royaltyReceiver = process.env.DIGEVRA_ROYALTY_RECEIVER?.trim();
if (!rpcUrl || !privateKey || !royaltyReceiver || !isAddress(royaltyReceiver)) {
  throw new Error(
    'Set DIGEVRA_RPC_URL, DIGEVRA_DEPLOYER_PRIVATE_KEY, and a valid DIGEVRA_ROYALTY_RECEIVER.'
  );
}

assertCompiled();
const provider = new JsonRpcProvider(rpcUrl);
try {
  const network = await provider.getNetwork();
  if (network.chainId !== expectedChainId) {
    throw new Error(
      `Deployment refused: connected Chain ID ${network.chainId}; expected ${expectedChainId}.`
    );
  }

  const deployer = new Wallet(privateKey, provider);
  const balance = await provider.getBalance(deployer.address);
  if (balance === 0n) throw new Error('Deployment account has no DGV for gas.');

  const officialArtifact = getArtifact('DIGEVRANFT.sol', 'DIGEVRANFT');
  const communityArtifact = getArtifact('DIGEVRANFT.sol', 'DigevraCommunityNFT');
  const marketplaceArtifact = getArtifact('DIGEVRAMarketplace.sol', 'DIGEVRAMarketplace');
  const deploy = async (artifact, args = []) => {
    const contract = await new ContractFactory(
      artifact.abi,
      artifact.bytecode,
      deployer
    ).deploy(...args);
    await contract.waitForDeployment();
    const address = await contract.getAddress();
    if (await provider.getCode(address) === '0x') {
      throw new Error(`Deployed contract has no bytecode at ${address}.`);
    }
    return address;
  };

  const officialCollection = await deploy(officialArtifact, [royaltyReceiver]);
  const communityCollection = await deploy(communityArtifact);
  const marketplace = await deploy(marketplaceArtifact);
  console.log(JSON.stringify({
    chainId: Number(network.chainId),
    deployer: deployer.address,
    royaltyReceiver,
    officialCollection,
    communityCollection,
    marketplace
  }, null, 2));
} finally {
  provider.destroy();
}
