import { describe, expect, it } from 'vitest';
import { CRYPTO_ASSETS } from '../config/assets';
import { TransactionEngineService } from './transaction-engine.service';

describe('TransactionEngineService', () => {
  it('requires RPC-backed preparation before reporting an EVM transfer as ready', () => {
    const service = new TransactionEngineService();
    const ethereum = CRYPTO_ASSETS.find((asset) => asset.id === 'eth-ethereum');

    if (!ethereum) throw new Error('Ethereum asset is not configured.');
    expect(service.prepare(
      ethereum,
      '0x2222222222222222222222222222222222222222',
      '0.1'
    )).toMatchObject({
      state: 'blocked',
      reason: expect.stringContaining('préparation RPC réelle')
    });
  });

  it('allows opening the send form but rejects invalid amounts at preparation', () => {
    const service = new TransactionEngineService();
    const bitcoin = CRYPTO_ASSETS.find((asset) => asset.id === 'btc-bitcoin');

    if (!bitcoin) throw new Error('Bitcoin asset is not configured.');
    expect(service.prepare(bitcoin, 'bc1qexample', '0')).toMatchObject({
      state: 'blocked',
      reason: 'Saisissez un montant supérieur à zéro.'
    });
  });
});
