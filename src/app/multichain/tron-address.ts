import { base58 } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { computeAddress, getBytes } from 'ethers';

const TRON_PREFIX = 0x41;

export function tronAddressFromPrivateKey(privateKey: string): string {
  return tronAddressFromEvmAddress(computeAddress(privateKey));
}

export function tronAddressFromEvmAddress(address: string): string {
  if (!/^0x[0-9a-f]{40}$/i.test(address)) {
    throw new Error('Adresse EVM invalide pour créer un compte TRON en lecture seule.');
  }
  return encodeAddress(`41${address.slice(2)}`);
}

export function tronAddressFromHex(value: string): string {
  const hex = value.replace(/^0x/i, '');
  if (!/^41[0-9a-f]{40}$/i.test(hex)) {
    throw new Error('Adresse hexadécimale TRON invalide.');
  }
  return encodeAddress(hex);
}

export function tronAddressToHex(address: string): string {
  const decoded = base58.decode(address);
  if (decoded.length !== 25 || decoded[0] !== TRON_PREFIX) {
    throw new Error('Adresse TRON invalide.');
  }
  const payload = decoded.slice(0, 21);
  if (!equalBytes(decoded.slice(21), checksum(payload))) {
    throw new Error('Checksum de l’adresse TRON invalide.');
  }
  return [...payload]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export function isTronAddress(address: string): boolean {
  try {
    tronAddressToHex(address);
    return true;
  } catch {
    return false;
  }
}

function encodeAddress(hex: string): string {
  const payload = getBytes(`0x${hex}`);
  const bytes = new Uint8Array(payload.length + 4);
  bytes.set(payload);
  bytes.set(checksum(payload), payload.length);
  return base58.encode(bytes);
}

function checksum(payload: Uint8Array): Uint8Array {
  return sha256(sha256(Uint8Array.from(payload))).slice(0, 4);
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length &&
    left.every((byte, index) => byte === right[index]);
}
