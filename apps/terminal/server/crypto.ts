// Small crypto helpers on node:crypto only: base58, ed25519 keys from raw bytes, a sealed-box
// vault (AES-256-GCM) for trading keys, and HMAC-signed tokens.
import { createCipheriv, createDecipheriv, createHmac, createPrivateKey, createPublicKey, randomBytes, sign, timingSafeEqual, verify, type KeyObject } from 'node:crypto';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const INDEX = new Map([...ALPHABET].map((c, i) => [c, i]));

export function b58encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (const byte of bytes.subarray(zeros)) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i]! << 8;
      digits[i] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  return '1'.repeat(zeros) + digits.reverse().map((d) => ALPHABET[d]).join('');
}

export function b58decode(text: string): Uint8Array {
  // Decoding is quadratic in the length: refuse anything longer than 64 bytes' worth (88 characters, a signature or
  // a secret key) before the work, so a long string from a request cannot stall the server.
  if (text.length > 88) throw new Error('not base58');
  let zeros = 0;
  while (zeros < text.length && text[zeros] === '1') zeros++;
  const bytes: number[] = [];
  for (const ch of text.slice(zeros)) {
    const v = INDEX.get(ch);
    if (v === undefined) throw new Error('not base58');
    let carry = v;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i]! * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  return Uint8Array.from([...new Array(zeros).fill(0), ...bytes.reverse()]);
}

// DER prefixes that wrap a raw 32-byte ed25519 key (RFC 8410).
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');

export const publicKeyFromRaw = (raw: Uint8Array): KeyObject => createPublicKey({ key: Buffer.concat([SPKI, raw]), format: 'der', type: 'spki' });

export function verifyEd25519(message: Uint8Array, signature: Uint8Array, publicKey: Uint8Array) {
  if (signature.length !== 64 || publicKey.length !== 32) return false;
  try {
    return verify(null, message, publicKeyFromRaw(publicKey), signature);
  } catch {
    return false;
  }
}

/** An ed25519 signer from a 32-byte seed. Exposes its 32-byte public key. */
export function keypairFromSeed(seed: Uint8Array) {
  const key = createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: 'der', type: 'pkcs8' });
  const jwk = createPublicKey(key).export({ format: 'jwk' });
  const publicKey = new Uint8Array(Buffer.from(jwk.x!, 'base64url'));
  return { publicKey, address: b58encode(publicKey), sign: (msg: Uint8Array) => new Uint8Array(sign(null, msg, key)) };
}
export type Keypair = ReturnType<typeof keypairFromSeed>;

/**
 * Read a pasted secret in any common wallet format: base58 of 32 or 64 bytes, or a JSON byte array.
 * A 64-byte secret is seed ‖ public key: the halves must match, or the key is damaged.
 */
export function parseSecret(input: string): Keypair {
  const text = input.trim();
  let bytes: Uint8Array;
  if (text.startsWith('[')) {
    const arr = JSON.parse(text) as unknown;
    if (!Array.isArray(arr) || !arr.every((n) => Number.isInteger(n) && n >= 0 && n < 256)) throw new Error('damaged');
    bytes = Uint8Array.from(arr as number[]);
  } else {
    bytes = b58decode(text);
  }
  if (bytes.length !== 32 && bytes.length !== 64) throw new Error('damaged');
  const kp = keypairFromSeed(bytes.subarray(0, 32));
  if (bytes.length === 64 && b58encode(bytes.subarray(32)) !== kp.address) throw new Error('damaged');
  return kp;
}

/** AES-256-GCM sealed box. `key` is 32 bytes. Output: base64url(iv ‖ tag ‖ ciphertext). */
export function seal(key: Uint8Array, plain: Uint8Array) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}
export function open(key: Uint8Array, sealed: string): Uint8Array {
  const raw = Buffer.from(sealed, 'base64url');
  const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return new Uint8Array(Buffer.concat([d.update(raw.subarray(28)), d.final()]));
}

/** `payload.hmac` tokens: payload is base64url JSON; tampering or a wrong secret fails. */
export function signToken(secret: Uint8Array, payload: object) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}
export function readToken<T>(secret: Uint8Array, token: string): T | null {
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const want = createHmac('sha256', secret).update(body).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

/** The vault in the spec's column layout: enc, iv, tag (AES-256-GCM, 12-byte IV, 16-byte tag). */
export function sealParts(key: Uint8Array, plain: Uint8Array) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain), c.final()]);
  return { enc, iv, tag: c.getAuthTag() };
}
export function openParts(key: Uint8Array, p: { enc: Uint8Array; iv: Uint8Array; tag: Uint8Array }): Uint8Array {
  const d = createDecipheriv('aes-256-gcm', key, p.iv);
  d.setAuthTag(p.tag);
  return new Uint8Array(Buffer.concat([d.update(p.enc), d.final()]));
}
