import { describe, expect, it, vi } from 'vitest';
import {
  Interface,
  JsonRpcProvider,
  keccak256,
  Wallet
} from 'ethers';
import { CRYPTO_ASSETS } from '../config/assets';
import { MULTICHAIN_NETWORK_BY_ID } from '../config/networks';
import { EvmTransactionAdapter } from './evm-transaction.adapter';

const sender = '0x1111111111111111111111111111111111111111';
const recipient = '0x2222222222222222222222222222222222222222';

function providerStub(overrides: Record<string, unknown> = {}): JsonRpcProvider {
  return {
    getNetwork: vi.fn().mockResolvedValue({ chainId: 1n }),
    getCode: vi.fn().mockResolvedValue('0x'),
    getBalance: vi.fn().mockResolvedValue(1n * 10n ** 18n),
    getFeeData: vi.fn().mockResolvedValue({
      gasPrice: 10n,
      maxFeePerGas: 20n,
      maxPriorityFeePerGas: 2n
    }),
    getTransactionCount: vi.fn().mockResolvedValue(7),
    estimateGas: vi.fn().mockResolvedValue(21_000n),
    getBlock: vi.fn().mockResolvedValue({ baseFeePerGas: 10n }),
    destroy: vi.fn(),
    ...overrides
  } as unknown as JsonRpcProvider;
}

describe('EvmTransactionAdapter', () => {
  it('prepares an Ethereum native transfer with verified chain, nonce, EIP-1559 fee and balance', async () => {
    const provider = providerStub();
    const adapter = new EvmTransactionAdapter(() => provider);
    const asset = CRYPTO_ASSETS.find((item) => item.id === 'eth-ethereum');
    if (!asset) throw new Error('ETH asset missing.');

    const prepared = await adapter.prepare(asset, sender, recipient, '0.0001');

    expect(prepared).toMatchObject({
      networkId: 'ethereum',
      chainId: 1,
      sender,
      recipient,
      symbol: 'ETH',
      amountText: '0.0001',
      amountBaseUnits: 100_000_000_000_000n,
      gasLimit: 25_200n,
      feePerGas: 20n,
      maxPriorityFeePerGas: 2n,
      eip1559: true,
      estimatedFee: 504_000n,
      nonce: 7
    });
    expect(prepared.transaction).toMatchObject({
      value: prepared.amountBaseUnits,
      chainId: 1,
      nonce: 7,
      gasLimit: 25_200n,
      maxFeePerGas: 20n,
      maxPriorityFeePerGas: 2n
    });
    expect(provider.destroy).toHaveBeenCalledOnce();
    expect(provider.getTransactionCount).toHaveBeenCalledWith(sender, 'pending');
  });

  it('rejects a wrong chain and a native balance that cannot cover amount plus gas', async () => {
    const asset = CRYPTO_ASSETS.find((item) => item.id === 'eth-ethereum');
    if (!asset) throw new Error('ETH asset missing.');
    const wrongChain = new EvmTransactionAdapter(() => providerStub({
      getNetwork: vi.fn().mockResolvedValue({ chainId: 56n })
    }));
    await expect(wrongChain.prepare(asset, sender, recipient, '0.0001'))
      .rejects.toThrow('Chain ID inattendu');

    const insufficient = new EvmTransactionAdapter(() => providerStub({
      getBalance: vi.fn().mockResolvedValue(100_000_000_000_000n)
    }));
    await expect(insufficient.prepare(asset, sender, recipient, '0.0001'))
      .rejects.toThrow('Solde ETH insuffisant');
  });

  it('blocks OP Stack transfers until L1 data fees can be estimated', async () => {
    const asset = CRYPTO_ASSETS.find((item) => item.id === 'eth-base');
    if (!asset) throw new Error('Base ETH asset missing.');
    const adapter = new EvmTransactionAdapter(() => providerStub());

    await expect(adapter.prepare(asset, sender, recipient, '0.0001'))
      .rejects.toThrow('les frais de données L1 ne sont pas estimés');
  });

  it('prepares ERC-20 transfer calldata and checks the on-chain decimals and separate gas balance', async () => {
    const asset = CRYPTO_ASSETS.find((item) => item.id === 'usdc-ethereum');
    if (!asset) throw new Error('USDC asset missing.');
    const iface = new Interface([
      'function balanceOf(address) view returns (uint256)',
      'function decimals() view returns (uint8)'
    ]);
    const provider = providerStub({
      getCode: vi.fn(async (address: string) =>
        address.toLowerCase() === sender.toLowerCase() ? '0x' : '0x6001'
      ),
      call: vi.fn(async ({ data }: { data: string }) => {
        const selector = data.slice(0, 10);
        return selector === iface.getFunction('decimals')?.selector
          ? iface.encodeFunctionResult('decimals', [6])
          : iface.encodeFunctionResult('balanceOf', [3_000_000n]);
      })
    });
    const adapter = new EvmTransactionAdapter(() => provider);

    const prepared = await adapter.prepare(asset, sender, recipient, '1.25');

    expect(prepared.amountBaseUnits).toBe(1_250_000n);
    expect(prepared.assetBalance).toBe(3_000_000n);
    expect(prepared.nativeBalance).toBe(1n * 10n ** 18n);
    expect(prepared.transaction.data).toMatch(/^0xa9059cbb/);
    expect(String(prepared.transaction.to).toLowerCase())
      .toBe(asset.contractAddress?.toLowerCase());
  });

  it('signs locally and broadcasts only after the caller invokes the explicit send method', async () => {
    const asset = CRYPTO_ASSETS.find((item) => item.id === 'eth-ethereum');
    if (!asset) throw new Error('ETH asset missing.');
    const signer = new Wallet(`0x${'11'.repeat(32)}`);
    const source = signer.address;
    let responseHash = '';
    const response = {
      hash: '',
      wait: vi.fn().mockResolvedValue({
        get hash() { return responseHash; },
        status: 1,
        blockNumber: 100,
        blockHash: `0x${'a'.repeat(64)}`
      })
    };
    const broadcastProvider = providerStub({
      getNetwork: vi.fn().mockResolvedValue({ chainId: 1n }),
      broadcastTransaction: vi.fn(async (raw: string) => {
        response.hash = keccak256(raw);
        responseHash = response.hash;
        return response;
      })
    });
    const adapter = new EvmTransactionAdapter(() => providerStub());
    const prepared = await adapter.prepare(asset, source, recipient, '0.0001');
    const sendAdapter = new EvmTransactionAdapter(() => broadcastProvider);
    const result = await sendAdapter.signAndBroadcast(prepared, asset, signer);

    expect(result).toMatchObject({
      state: 'broadcast',
      hash: response.hash,
      status: 'confirmed',
      blockNumber: 100
    });
    expect(broadcastProvider.broadcastTransaction).toHaveBeenCalledOnce();
  });

  it('keeps approved EIP-1559 fees when the recommendation changes and balance still covers the wei maximum', async () => {
    const asset = CRYPTO_ASSETS.find((item) => item.id === 'eth-ethereum');
    if (!asset) throw new Error('ETH asset missing.');
    const signer = new Wallet(`0x${'11'.repeat(32)}`);
    const response = {
      hash: '',
      wait: vi.fn().mockResolvedValue(null)
    };
    const provider = providerStub({
      getNetwork: vi.fn().mockResolvedValue({ chainId: 1n }),
      getBalance: vi.fn().mockResolvedValue(500_000_000_000_000n),
      getFeeData: vi.fn()
        .mockResolvedValueOnce({
          gasPrice: 20n,
          maxFeePerGas: 20n,
          maxPriorityFeePerGas: 2n
        })
        .mockResolvedValue({
        gasPrice: 40n,
        maxFeePerGas: 40n,
        maxPriorityFeePerGas: 4n
      }),
      getBlock: vi.fn().mockResolvedValue({ baseFeePerGas: 10n }),
      broadcastTransaction: vi.fn(async (raw: string) => {
        response.hash = keccak256(raw);
        return response;
      })
    });
    const adapter = new EvmTransactionAdapter(() => provider);
    const prepared = await adapter.prepare(asset, signer.address, recipient, '0.0001');
    const signed = vi.fn().mockResolvedValue(`0x${'11'.repeat(100)}`);
    const result = await adapter.signAndBroadcast(
      prepared,
      asset,
      {
        address: signer.address,
        connect: vi.fn(() => ({ signTransaction: signed }))
      } as unknown as Wallet
    );

    expect(result).toMatchObject({ state: 'broadcast', status: 'pending' });
    expect(signed).toHaveBeenCalledWith(expect.objectContaining({
      nonce: 7,
      maxFeePerGas: 20n,
      maxPriorityFeePerGas: 2n,
      value: 100_000_000_000_000n,
      gasLimit: 25_200n
    }));
    expect(provider.broadcastTransaction).toHaveBeenCalledOnce();
  });

  it('accepts the reported Ethereum Mainnet balance and preserves the approved maximum fee', async () => {
    const asset = CRYPTO_ASSETS.find((item) => item.id === 'eth-ethereum');
    if (!asset) throw new Error('ETH asset is missing.');
    const signer = new Wallet(`0x${'11'.repeat(32)}`);
    const signedTransaction = `0x${'22'.repeat(100)}`;
    const response = {
      hash: '',
      wait: vi.fn().mockResolvedValue(null)
    };
    const provider = providerStub({
      getNetwork: vi.fn().mockResolvedValue({ chainId: 1n }),
      getBalance: vi.fn().mockResolvedValue(576_541_851_762_000n),
      getFeeData: vi.fn()
        .mockResolvedValueOnce({
          gasPrice: 717_049_841n,
          maxFeePerGas: 717_049_841n,
          maxPriorityFeePerGas: 100_000_000n
        })
        .mockResolvedValue({
          gasPrice: 900_000_000n,
          maxFeePerGas: 900_000_000n,
          maxPriorityFeePerGas: 150_000_000n
        }),
      getBlock: vi.fn().mockResolvedValue({ baseFeePerGas: 600_000_000n }),
      broadcastTransaction: vi.fn(async (raw: string) => {
        response.hash = keccak256(raw);
        return response;
      })
    });
    const adapter = new EvmTransactionAdapter(() => provider);
    const prepared = await adapter.prepare(asset, signer.address, recipient, '0.0001');
    const signTransaction = vi.fn().mockResolvedValue(signedTransaction);

    expect(prepared.gasLimit).toBe(25_200n);
    expect(prepared.estimatedFee).toBe(18_069_655_993_200n);
    expect(prepared.nativeBalance).toBe(576_541_851_762_000n);

    const result = await adapter.signAndBroadcast(
      prepared,
      asset,
      {
        address: signer.address,
        connect: vi.fn(() => ({ signTransaction }))
      } as unknown as Wallet
    );

    expect(result).toMatchObject({ state: 'broadcast', status: 'pending' });
    expect(signTransaction).toHaveBeenCalledWith(expect.objectContaining({
      nonce: 7,
      value: 100_000_000_000_000n,
      gasLimit: 25_200n,
      maxFeePerGas: 717_049_841n,
      maxPriorityFeePerGas: 100_000_000n
    }));
    expect(provider.broadcastTransaction).toHaveBeenCalledOnce();
  });

  it('requires enough native balance for token gas independently of the token balance', async () => {
    const asset = CRYPTO_ASSETS.find((item) => item.id === 'usdc-ethereum');
    if (!asset) throw new Error('USDC asset is missing.');
    const iface = new Interface([
      'function balanceOf(address) view returns (uint256)',
      'function decimals() view returns (uint8)'
    ]);
    const provider = providerStub({
      getBalance: vi.fn().mockResolvedValue(1n),
      getCode: vi.fn(async (address: string) =>
        address.toLowerCase() === sender.toLowerCase() ? '0x' : '0x6001'
      ),
      call: vi.fn(async ({ data }: { data: string }) =>
        data.slice(0, 10) === iface.getFunction('decimals')?.selector
          ? iface.encodeFunctionResult('decimals', [6])
          : iface.encodeFunctionResult('balanceOf', [3_000_000n])
      )
    });

    await expect(new EvmTransactionAdapter(() => provider)
      .prepare(asset, sender, recipient, '1.25'))
      .rejects.toThrow('Solde ETH insuffisant');
  });

  it('does not sign if the RPC network changes before broadcast', async () => {
    const asset = CRYPTO_ASSETS.find((item) => item.id === 'eth-ethereum');
    if (!asset) throw new Error('ETH asset is missing.');
    const signer = new Wallet(`0x${'11'.repeat(32)}`);
    const provider = providerStub({
      getNetwork: vi.fn()
        .mockResolvedValueOnce({ chainId: 1n })
        .mockResolvedValueOnce({ chainId: 1n })
        .mockResolvedValueOnce({ chainId: 56n }),
      broadcastTransaction: vi.fn()
    });
    const adapter = new EvmTransactionAdapter(() => provider);
    const prepared = await adapter.prepare(asset, signer.address, recipient, '0.0001');
    const signTransaction = vi.fn();

    await expect(adapter.signAndBroadcast(
      prepared,
      asset,
      {
        address: signer.address,
        connect: vi.fn(() => ({ signTransaction }))
      } as unknown as Wallet
    )).rejects.toThrow('Chain ID a changé avant signature');

    expect(signTransaction).not.toHaveBeenCalled();
    expect(provider.broadcastTransaction).not.toHaveBeenCalled();
  });

  it('records a reverted receipt as failed when waiting rejects for execution failure', async () => {
    const asset = CRYPTO_ASSETS.find((item) => item.id === 'eth-ethereum');
    if (!asset) throw new Error('ETH asset is missing.');
    const signer = new Wallet(`0x${'11'.repeat(32)}`);
    let hash = '';
    const provider = providerStub({
      getNetwork: vi.fn().mockResolvedValue({ chainId: 1n }),
      broadcastTransaction: vi.fn(async (raw: string) => {
        hash = keccak256(raw);
        return {
          hash,
          wait: vi.fn().mockRejectedValue(new Error('execution reverted'))
        };
      }),
      getTransactionReceipt: vi.fn(async () => ({
        hash,
        status: 0,
        blockNumber: 25
      }))
    });
    const adapter = new EvmTransactionAdapter(() => provider);
    const prepared = await adapter.prepare(asset, signer.address, recipient, '0.0001');

    const result = await adapter.signAndBroadcast(prepared, asset, signer);
    expect(result).toMatchObject({
      state: 'broadcast',
      status: 'failed',
      blockNumber: 25
    });
    if (!('hash' in result)) throw new Error('Expected a broadcast result.');
    expect(result.hash).toBe(hash);
  });

  it('requires a new confirmation when the pending nonce changes and never signs the stale nonce', async () => {
    const asset = CRYPTO_ASSETS.find((item) => item.id === 'eth-ethereum');
    if (!asset) throw new Error('ETH asset missing.');
    const signer = new Wallet(`0x${'11'.repeat(32)}`);
    const provider = providerStub({
      getNetwork: vi.fn().mockResolvedValue({ chainId: 1n }),
      getTransactionCount: vi.fn()
        .mockResolvedValueOnce(7)
        .mockResolvedValue(8),
      broadcastTransaction: vi.fn()
    });
    const adapter = new EvmTransactionAdapter(() => provider);
    const prepared = await adapter.prepare(asset, signer.address, recipient, '0.0001');
    const signed = vi.fn().mockResolvedValue(`0x${'11'.repeat(100)}`);
    const result = await adapter.signAndBroadcast(
      prepared,
      asset,
      {
        address: signer.address,
        connect: vi.fn(() => ({ signTransaction: signed }))
      } as unknown as Wallet
    );

    expect(result).toMatchObject({
      state: 'reconfirmation-required',
      reason: 'nonce'
    });
    if (result.state === 'reconfirmation-required') {
      expect(result.prepared.nonce).toBe(8);
      expect(result.prepared.feePerGas).toBe(prepared.feePerGas);
    }
    expect(signed).not.toHaveBeenCalled();
    expect(provider.broadcastTransaction).not.toHaveBeenCalled();
  });

  it('uses the configured Mainnet chain IDs for all catalog EVM networks', () => {
    for (const id of ['ethereum', 'bnb-smart-chain', 'arbitrum', 'base', 'optimism', 'polygon', 'digevra'] as const) {
      expect(MULTICHAIN_NETWORK_BY_ID[id].chainId).toBeGreaterThan(0);
    }
  });
});
