import {
  Contract,
  formatUnits,
  getAddress,
  isAddress,
  JsonRpcProvider,
  keccak256,
  parseUnits,
  type HDNodeWallet,
  type TransactionRequest,
  type Wallet
} from 'ethers';
import type { CryptoAssetVariant } from '../models/asset';
import type { MultiChainNetworkConfig, MultiChainNetworkId } from '../models/network';
import { MULTICHAIN_NETWORK_BY_ID } from '../config/networks';

const ERC20_TRANSFER_ABI = [
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function transfer(address to, uint256 amount) returns (bool)'
];
const GAS_BUFFER_NUMERATOR = 120n;
const GAS_BUFFER_DENOMINATOR = 100n;

export interface PreparedEvmTransfer {
  assetId: string;
  networkId: MultiChainNetworkId;
  networkName: string;
  chainId: number;
  sender: string;
  recipient: string;
  symbol: string;
  nativeSymbol: string;
  nativeDecimals: number;
  decimals: number;
  amountText: string;
  amountBaseUnits: bigint;
  nativeBalance: bigint;
  assetBalance: bigint;
  gasLimit: bigint;
  feePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  eip1559: boolean;
  estimatedFee: bigint;
  nonce: number;
  transaction: TransactionRequest;
}

export interface EvmBroadcastResult {
  state: 'broadcast';
  hash: string;
  status: 'pending' | 'confirmed' | 'failed';
  blockNumber?: number;
}

export interface EvmReconfirmationRequired {
  state: 'reconfirmation-required';
  prepared: PreparedEvmTransfer;
  reason: string;
}

interface ApprovedEvmFees {
  feePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  eip1559: boolean;
  gasLimit: bigint;
}

export type EvmProviderFactory = (
  endpoint: string,
  chainId: number,
  networkName: string
) => JsonRpcProvider;

export class EvmTransactionAdapter {
  constructor(
    private readonly providerFactory: EvmProviderFactory =
      (endpoint, chainId, networkName) => new JsonRpcProvider(
        endpoint,
        { chainId, name: networkName },
        { staticNetwork: true }
      )
  ) {}

  async prepare(
    asset: CryptoAssetVariant,
    senderInput: string,
    recipientInput: string,
    amountInput: string
  ): Promise<PreparedEvmTransfer> {
    return this.prepareWithApproval(asset, senderInput, recipientInput, amountInput);
  }

  private async prepareWithApproval(
    asset: CryptoAssetVariant,
    senderInput: string,
    recipientInput: string,
    amountInput: string,
    approval?: ApprovedEvmFees
  ): Promise<PreparedEvmTransfer> {
    const network = this.networkFor(asset.networkId);
    if (network.adapter !== 'evm-rpc' || !network.chainId || !network.rpcUrl.trim()) {
      throw new Error(`Réseau EVM non configuré pour ${asset.networkName}.`);
    }
    if (network.id === 'base' || network.id === 'optimism') {
      throw new Error(
        `Préparation bloquée sur ${network.networkName} : les frais de données L1 ne sont pas estimés par ce moteur.`
      );
    }

    const sender = this.normalizeAddress(senderInput, 'Adresse source EVM invalide.');
    const recipient = this.normalizeAddress(recipientInput, 'Adresse destinataire EVM invalide.');
    if (sender.toLowerCase() === recipient.toLowerCase()) {
      throw new Error('Le destinataire doit être différent de l’expéditeur.');
    }
    if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(amountInput.trim())) {
      throw new Error('Saisissez un montant décimal positif valide.');
    }

    let amount: bigint;
    try {
      amount = parseUnits(amountInput.trim(), asset.decimals);
    } catch {
      throw new Error(`Le montant dépasse les ${asset.decimals} décimales de ${asset.symbol}.`);
    }
    if (amount <= 0n) throw new Error('Le montant doit être supérieur à zéro.');

    const provider = this.providerFactory(network.rpcUrl, network.chainId, network.networkName);
    try {
      const actual = await provider.getNetwork();
      if (actual.chainId !== BigInt(network.chainId)) {
        throw new Error(
          `Chain ID inattendu pour ${network.networkName} : reçu ${actual.chainId}, attendu ${network.chainId}.`
        );
      }

      const senderCode = await provider.getCode(sender);
      if (senderCode !== '0x') {
        throw new Error(
          'Cette adresse est un Smart Contract Wallet; son protocole d’exécution n’est pas encore pris en charge.'
        );
      }

      const [nativeBalance, feeData, nonce] = await Promise.all([
        provider.getBalance(sender),
        provider.getFeeData(),
        provider.getTransactionCount(sender, 'pending')
      ]);
      if (!Number.isSafeInteger(nonce) || nonce < 0) {
        throw new Error('Le RPC ne fournit pas un nonce pending valide.');
      }
      const currentFees = this.resolveFees(feeData);
      let approvedFeesAreValid = false;
      if (approval && approval.eip1559 === currentFees.eip1559) {
        if (approval.eip1559) {
          const latestBlock = await provider.getBlock('latest');
          approvedFeesAreValid = latestBlock?.baseFeePerGas !== null &&
            latestBlock?.baseFeePerGas !== undefined &&
            approval.maxPriorityFeePerGas > 0n &&
            approval.maxPriorityFeePerGas <= approval.feePerGas &&
            approval.feePerGas >= latestBlock.baseFeePerGas + approval.maxPriorityFeePerGas;
        } else {
          approvedFeesAreValid = approval.feePerGas >= currentFees.feePerGas;
        }
      }
      const selectedFees = approvedFeesAreValid && approval
        ? {
            feePerGas: approval.feePerGas,
            maxPriorityFeePerGas: approval.maxPriorityFeePerGas,
            eip1559: approval.eip1559
          }
        : currentFees;

      let transaction: TransactionRequest;
      let assetBalance: bigint;
      let estimatedGas: bigint;
      const contractAddress = asset.contractAddress;
      if (asset.standard === 'native') {
        assetBalance = nativeBalance;
        transaction = { from: sender, to: recipient, value: amount };
        estimatedGas = await provider.estimateGas(transaction);
      } else {
        if (!contractAddress ||
          !['erc20', 'bep20'].includes(asset.standard) ||
          !isAddress(contractAddress)) {
          throw new Error(`Contrat EVM invalide ou non pris en charge pour ${asset.symbol}.`);
        }
        const normalizedContract = getAddress(contractAddress.toLowerCase());
        const code = await provider.getCode(normalizedContract);
        if (code === '0x') {
          throw new Error(`Aucun contrat n’est déployé à l’adresse configurée pour ${asset.symbol}.`);
        }
        const contract = new Contract(normalizedContract, ERC20_TRANSFER_ABI, provider);
        const [chainDecimals, tokenBalance] = await Promise.all([
          contract['decimals']() as Promise<bigint>,
          contract['balanceOf'](sender) as Promise<bigint>
        ]);
        if (Number(chainDecimals) !== asset.decimals) {
          throw new Error(
            `Décimales du contrat ${asset.symbol} (${chainDecimals}) différentes du catalogue (${asset.decimals}).`
          );
        }
        if (tokenBalance < amount) {
          throw new Error(
            `Solde ${asset.symbol} insuffisant : ${formatUnits(tokenBalance, asset.decimals)} disponible.`
          );
        }
        const transfer = contract.getFunction('transfer');
        transaction = await transfer.populateTransaction(recipient, amount);
        transaction.from = sender;
        estimatedGas = await transfer.estimateGas(recipient, amount, { from: sender });
        assetBalance = tokenBalance;
      }

      if (estimatedGas <= 0n) throw new Error('Limite de gas estimée invalide.');
      if (nativeBalance <= 0n) {
        throw new Error(`Aucun ${network.nativeAsset.symbol} disponible pour payer le gas.`);
      }
      const estimatedGasWithBuffer = (estimatedGas * GAS_BUFFER_NUMERATOR +
        GAS_BUFFER_DENOMINATOR - 1n) / GAS_BUFFER_DENOMINATOR;
      const gasLimit = approval && approvedFeesAreValid &&
        estimatedGasWithBuffer <= approval.gasLimit
        ? approval.gasLimit
        : estimatedGasWithBuffer;
      const estimatedFee = gasLimit * selectedFees.feePerGas;
      const nativeAmount = asset.standard === 'native' ? amount : 0n;
      if (nativeBalance < nativeAmount + estimatedFee) {
        throw new Error(
          `Solde ${network.nativeAsset.symbol} insuffisant pour le montant et les frais estimés.`
        );
      }

      transaction = {
        ...transaction,
        from: sender,
        nonce,
        chainId: network.chainId,
        gasLimit,
        ...(selectedFees.eip1559
          ? {
              type: 2,
              maxFeePerGas: selectedFees.feePerGas,
              maxPriorityFeePerGas: selectedFees.maxPriorityFeePerGas
            }
          : { type: 0, gasPrice: selectedFees.feePerGas })
      };

      return {
        assetId: asset.id,
        networkId: asset.networkId,
        networkName: network.networkName,
        chainId: network.chainId,
        sender,
        recipient,
        symbol: asset.symbol,
        nativeSymbol: network.nativeAsset.symbol,
        nativeDecimals: network.nativeAsset.decimals,
        decimals: asset.decimals,
        amountText: formatUnits(amount, asset.decimals),
        amountBaseUnits: amount,
        nativeBalance,
        assetBalance,
        gasLimit,
        feePerGas: selectedFees.feePerGas,
        maxPriorityFeePerGas: selectedFees.maxPriorityFeePerGas,
        eip1559: selectedFees.eip1559,
        estimatedFee,
        nonce,
        transaction
      };
    } finally {
      provider.destroy();
    }
  }

  async signAndBroadcast(
    prepared: PreparedEvmTransfer,
    asset: CryptoAssetVariant,
    signer: Wallet | HDNodeWallet,
    beforeBroadcast?: (hash: string) => void,
    onBroadcast?: (hash: string) => void
  ): Promise<EvmBroadcastResult | EvmReconfirmationRequired> {
    if (signer.address.toLowerCase() !== prepared.sender.toLowerCase()) {
      throw new Error('La clé déverrouillée ne correspond pas au compte source.');
    }
    const network = this.networkFor(prepared.networkId);
    if (network.chainId !== prepared.chainId) {
      throw new Error('Le Chain ID préparé ne correspond plus au réseau configuré.');
    }

    const refreshed = await this.prepareWithApproval(
      asset,
      prepared.sender,
      prepared.recipient,
      prepared.amountText,
      {
        feePerGas: prepared.feePerGas,
        maxPriorityFeePerGas: prepared.maxPriorityFeePerGas,
        eip1559: prepared.eip1559,
        gasLimit: prepared.gasLimit
      }
    );
    const changes = changedApprovedParameters(prepared, refreshed);
    if (changes.length > 0) {
      return {
        state: 'reconfirmation-required',
        prepared: refreshed,
        reason: changes.join(', ')
      };
    }

    const provider = this.providerFactory(network.rpcUrl, prepared.chainId, network.networkName);
    try {
      const actual = await provider.getNetwork();
      if (actual.chainId !== BigInt(prepared.chainId)) {
        throw new Error('Le Chain ID a changé avant signature.');
      }
      const signed = await signer.connect(provider).signTransaction(prepared.transaction);
      const expectedHash = keccak256(signed);
      beforeBroadcast?.(expectedHash);
      const response = await provider.broadcastTransaction(signed);
      if (response.hash.toLowerCase() !== expectedHash.toLowerCase()) {
        throw new Error('Le hash de diffusion ne correspond pas à la transaction signée.');
      }
      onBroadcast?.(response.hash);
      let receipt;
      try {
        receipt = await response.wait(1);
      } catch {
        receipt = await provider.getTransactionReceipt(response.hash);
      }
      if (!receipt) return { state: 'broadcast', hash: response.hash, status: 'pending' };
      if (receipt.hash.toLowerCase() !== response.hash.toLowerCase()) {
        throw new Error('Le reçu RPC ne correspond pas au hash diffusé.');
      }
      return {
        state: 'broadcast',
        hash: response.hash,
        status: receipt.status === 1 ? 'confirmed' : 'failed',
        blockNumber: receipt.blockNumber
      };
    } finally {
      provider.destroy();
    }
  }

  async getConfirmation(
    prepared: Pick<PreparedEvmTransfer, 'networkId' | 'chainId'>,
    hash: string
  ): Promise<EvmBroadcastResult> {
    if (!/^0x[a-fA-F0-9]{64}$/.test(hash)) {
      throw new Error('Hash EVM invalide.');
    }
    const network = this.networkFor(prepared.networkId);
    if (network.chainId !== prepared.chainId) throw new Error('Chain ID de suivi invalide.');
    const provider = this.providerFactory(network.rpcUrl, prepared.chainId, network.networkName);
    try {
      const actual = await provider.getNetwork();
      if (actual.chainId !== BigInt(prepared.chainId)) {
        throw new Error('Le RPC de suivi ne correspond pas au réseau de la transaction.');
      }
      const receipt = await provider.getTransactionReceipt(hash);
      if (!receipt) return { state: 'broadcast', hash: hash.toLowerCase(), status: 'pending' };
      const block = await provider.getBlock(receipt.blockNumber);
      if (block?.hash?.toLowerCase() !== receipt.blockHash.toLowerCase()) {
        return { state: 'broadcast', hash: hash.toLowerCase(), status: 'pending' };
      }
      const head = await provider.getBlockNumber();
      if (head < receipt.blockNumber) {
        return { state: 'broadcast', hash: hash.toLowerCase(), status: 'pending' };
      }
      return {
        state: 'broadcast',
        hash: hash.toLowerCase(),
        status: receipt.status === 1 ? 'confirmed' : 'failed',
        blockNumber: receipt.blockNumber
      };
    } finally {
      provider.destroy();
    }
  }

  private resolveFees(feeData: {
    gasPrice: bigint | null;
    maxFeePerGas: bigint | null;
    maxPriorityFeePerGas: bigint | null;
  }): { feePerGas: bigint; maxPriorityFeePerGas: bigint; eip1559: boolean } {
    if (feeData.maxFeePerGas !== null &&
      feeData.maxPriorityFeePerGas !== null &&
      feeData.maxFeePerGas > 0n &&
      feeData.maxPriorityFeePerGas > 0n) {
      return {
        feePerGas: feeData.maxFeePerGas,
        maxPriorityFeePerGas: feeData.maxPriorityFeePerGas,
        eip1559: true
      };
    }
    if (feeData.gasPrice !== null && feeData.gasPrice > 0n) {
      return {
        feePerGas: feeData.gasPrice,
        maxPriorityFeePerGas: 0n,
        eip1559: false
      };
    }
    throw new Error('Le RPC ne fournit pas de frais EVM estimables.');
  }

  private networkFor(networkId: MultiChainNetworkId): MultiChainNetworkConfig {
    return MULTICHAIN_NETWORK_BY_ID[networkId];
  }

  private normalizeAddress(value: string, message: string): string {
    if (!isAddress(value.trim())) throw new Error(message);
    return getAddress(value.trim());
  }
}

function changedApprovedParameters(
  first: PreparedEvmTransfer,
  second: PreparedEvmTransfer
): string[] {
  const changes: string[] = [];
  if (first.assetId !== second.assetId ||
    first.networkId !== second.networkId ||
    first.chainId !== second.chainId ||
    first.sender.toLowerCase() !== second.sender.toLowerCase() ||
    first.recipient.toLowerCase() !== second.recipient.toLowerCase() ||
    first.amountBaseUnits !== second.amountBaseUnits) {
    changes.push('actif, réseau, compte, destinataire ou montant');
  }
  if (first.nonce !== second.nonce) changes.push('nonce');
  if (first.gasLimit !== second.gasLimit) changes.push('limite de gas');
  if (first.feePerGas !== second.feePerGas ||
    first.maxPriorityFeePerGas !== second.maxPriorityFeePerGas ||
    first.eip1559 !== second.eip1559) {
    changes.push('frais maximum');
  }
  return changes;
}
