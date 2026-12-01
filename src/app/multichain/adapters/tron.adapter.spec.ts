// @vitest-environment node

import { describe, expect, it, vi } from 'vitest';
import { MULTICHAIN_NETWORK_BY_ID } from '../config/networks';
import type { TokenConfig } from '../models/network';
import {
  isTronAddress,
  tronAddressFromPrivateKey,
  tronAddressToHex
} from '../tron-address';
import { TronApiAdapter } from './tron.adapter';

const address = tronAddressFromPrivateKey(`0x${'11'.repeat(32)}`);

const usdt: TokenConfig = {
  id: 'usdt-tron',
  name: 'Tether',
  symbol: 'USDT',
  address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  decimals: 6,
  standard: 'trc20',
  logoText: 'USDT'
};

function adapterFor(payload: unknown, status = 200): {
  adapter: TronApiAdapter;
  request: ReturnType<typeof vi.fn<typeof fetch>>;
} {
  const request = vi.fn<typeof fetch>(async () =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' }
    })
  );
  return { adapter: new TronApiAdapter(request), request };
}

describe('TronApiAdapter', () => {
  it('returns a confirmed native zero from a successful account response', async () => {
    const { adapter } = adapterFor({
      address: tronAddressToHex(address),
      balance: 0
    });

    await expect(adapter.getNativeBalance(
      MULTICHAIN_NETWORK_BY_ID.tron,
      address
    )).resolves.toBe('0.0');
  });

  it('reads TRC-20 USDT using the official contract and six decimals', async () => {
    const { adapter, request } = adapterFor({
      result: { result: true },
      constant_result: ['000000000016e360']
    });

    await expect(adapter.getTokenBalance(
      MULTICHAIN_NETWORK_BY_ID.tron,
      address,
      usdt
    )).resolves.toBe('1.5');
    expect(request).toHaveBeenCalledOnce();
    const body = JSON.parse(String(request.mock.calls[0][1]?.body)) as {
      contract_address: string;
      function_selector: string;
      parameter: string;
    };
    expect(body).toMatchObject({
      contract_address: usdt.address,
      function_selector: 'balanceOf(address)'
    });
    expect(body.parameter).toMatch(/^[0-9a-f]{64}$/i);
  });

  it('keeps provider errors distinct from a confirmed zero', async () => {
    const { adapter } = adapterFor({ Error: 'node unavailable' }, 503);

    await expect(adapter.getNativeBalance(
      MULTICHAIN_NETWORK_BY_ID.tron,
      address
    )).rejects.toThrow('HTTP 503');
  });

  it('returns confirmed TRX transfer history in the shared transaction shape', async () => {
    const { adapter } = adapterFor({
      data: [{
        txID: 'a'.repeat(64),
        block_timestamp: 1_700_000_000_000,
        blockNumber: 123,
        raw_data: {
          contract: [{
            type: 'TransferContract',
            parameter: {
              value: {
                owner_address: tronAddressToHex(address),
                to_address: tronAddressToHex(address),
                amount: 1_500_000
              }
            }
          }]
        },
        ret: [{ contractRet: 'SUCCESS' }]
      }]
    });

    await expect(adapter.getTransactions(
      MULTICHAIN_NETWORK_BY_ID.tron,
      address
    )).resolves.toMatchObject([{
      hash: 'a'.repeat(64),
      blockNumber: 123,
      valueDgv: '1.5',
      status: 1,
      timestamp: 1_700_000_000
    }]);
  });

  it('validates Base58Check addresses and rejects a modified checksum', () => {
    expect(isTronAddress(address)).toBe(true);
    expect(isTronAddress(`${address.slice(0, -1)}1`)).toBe(false);
  });
});
