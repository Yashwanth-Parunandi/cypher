import { ethers } from 'ethers';

export interface EncryptedEnvelope {
  encrypted: true;
  alg: 'AES-256-GCM';
  iv: string;
  ciphertext: string;
  plaintextSha256: string;
  version: 1;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLength));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Compute a lowercase hex SHA-256 digest using the browser Web Crypto API.
 */
export async function sha256Hex(input: ArrayBuffer | Uint8Array | string): Promise<string> {
  const bytes =
    typeof input === 'string'
      ? new TextEncoder().encode(input)
      : input instanceof Uint8Array
        ? input
        : new Uint8Array(input);

  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Compute SHA-256 hex digest of a File or Blob (e.g., certificate PDF).
 */
export async function computeBlobSha256(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  return sha256Hex(buffer);
}

/**
 * Check whether a fetched IPFS payload is an AES-256-GCM encrypted envelope.
 */
export function isEncryptedEnvelope(payload: unknown): payload is EncryptedEnvelope {
  if (!payload || typeof payload !== 'object') return false;
  const candidate = payload as Record<string, unknown>;
  return (
    candidate.encrypted === true &&
    candidate.alg === 'AES-256-GCM' &&
    typeof candidate.iv === 'string' &&
    typeof candidate.ciphertext === 'string' &&
    typeof candidate.plaintextSha256 === 'string'
  );
}

/**
 * Encrypt JSON metadata with AES-256-GCM and record its plaintext SHA-256 digest
 * for post-decryption integrity verification.
 */
export async function encryptJsonAES256GCM(data: unknown): Promise<{
  envelope: EncryptedEnvelope;
  keyBase64Url: string;
}> {
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  const plaintextSha256 = await sha256Hex(plaintext);

  const cryptoKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertextBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    plaintext
  );
  const rawKey = await crypto.subtle.exportKey('raw', cryptoKey);

  return {
    envelope: {
      encrypted: true,
      alg: 'AES-256-GCM',
      iv: bytesToBase64Url(iv),
      ciphertext: bytesToBase64Url(new Uint8Array(ciphertextBuffer)),
      plaintextSha256,
      version: 1,
    },
    keyBase64Url: bytesToBase64Url(new Uint8Array(rawKey)),
  };
}

/**
 * Decrypt an AES-256-GCM envelope and verify that the decrypted plaintext matches
 * the embedded SHA-256 digest.
 */
export async function decryptJsonAES256GCM<T = Record<string, unknown>>(
  envelope: EncryptedEnvelope,
  keyBase64Url: string
): Promise<{ data: T; verifiedSha256: string }> {
  if (!keyBase64Url || !keyBase64Url.trim()) {
    throw new Error('Decryption key is required to read this encrypted certificate.');
  }

  const keyBytes = base64UrlToBytes(keyBase64Url.trim());
  if (keyBytes.length !== 32) {
    throw new Error('Invalid AES-256 decryption key length.');
  }

  const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  let decryptedBuffer: ArrayBuffer;
  try {
    decryptedBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64UrlToBytes(envelope.iv) },
      cryptoKey,
      base64UrlToBytes(envelope.ciphertext)
    );
  } catch {
    throw new Error('Decryption failed. The provided key may be incorrect or the payload was tampered with.');
  }

  const computedSha256 = await sha256Hex(decryptedBuffer);
  if (computedSha256 !== envelope.plaintextSha256) {
    throw new Error('SHA-256 integrity check failed: decrypted payload does not match recorded digest.');
  }

  const decoded = new TextDecoder().decode(decryptedBuffer);
  return {
    data: JSON.parse(decoded) as T,
    verifiedSha256: computedSha256,
  };
}

/**
 * Compute the composite duplicate-issuance key matching CertVault.sol:
 * keccak256(abi.encodePacked(recipientName, courseName, universityOrderNumber))
 */
export function computeCompositeDuplicateKey(
  recipientName: string,
  courseName: string,
  universityOrderNumber = ''
): string {
  return ethers.utils.solidityKeccak256(
    ['string', 'string', 'string'],
    [recipientName.trim(), courseName.trim(), universityOrderNumber.trim()]
  );
}
