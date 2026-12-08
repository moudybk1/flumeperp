// Sign-In With Solana (05-API §A.6, 04-Security): a server-written message per nonce, an ed25519
// signature check, then an HMAC-signed session cookie. Sign-out stamps users.signed_out_at, which
// invalidates every cookie issued before it. Paper also allows a guest (no wallet) per browser.
import { randomBytes } from 'node:crypto';
import { config } from './config.ts';
import { b58decode, readToken, signToken, verifyEd25519 } from './crypto.ts';
import { event, get, run, userByWallet } from './db.ts';

const NONCE_MS = 10 * 60_000;
const MAX_PENDING = 10_000;
const SESSION_MS = 7 * 24 * 3600_000;
const nonces = new Map<string, { address: string; message: string; expires: number }>();

export class AuthError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const isAddress = (a: string) => {
  try {
    return b58decode(a).length === 32;
  } catch {
    return false;
  }
};

export function nonce(address: string, origin = config.origin) {
  if (typeof address !== 'string' || !isAddress(address)) throw new AuthError(400, 'not_solana', 'That is not a Solana address.');
  if (config.allowedWallets.length && !config.allowedWallets.includes(address)) {
    throw new AuthError(403, 'not_allowed', 'This server is private, and that wallet is not on its list.');
  }
  const now = Date.now();
  for (const [k, v] of nonces) if (v.expires < now) nonces.delete(k);
  if (nonces.size >= MAX_PENDING) throw new AuthError(429, 'rate_limited', 'Too many sign-in requests. Wait a minute.');
  const n = randomBytes(16).toString('hex'); // SIWS nonces are alphanumeric: wallets refuse base64url's - and _
  const host = new URL(origin).host;
  // No Chain ID line (optional in SIWS): wallets compare it with the network they are set to and refuse
  // the request on any mismatch, and a sign-in moves nothing on chain.
  const message =
    `${host} wants you to sign in with your Solana account:\n${address}\n\n` +
    `Sign in to Flume. This costs no fee and moves no funds.\n\n` +
    `URI: ${origin}\nVersion: 1\nNonce: ${n}\n` +
    `Issued At: ${new Date(now).toISOString()}\nExpiration Time: ${new Date(now + NONCE_MS).toISOString()}`;
  nonces.set(n, { address, message, expires: now + NONCE_MS });
  return { nonce: n, message };
}

/** Check the signature over the exact message; returns the session cookie value. */
export function verifySignIn(n: string, signature: string) {
  const pending = typeof n === 'string' ? nonces.get(n) : undefined;
  if (!pending) throw new AuthError(400, 'bad_nonce', 'That sign-in request is unknown or was already used. Try again.');
  nonces.delete(n); // single use
  if (pending.expires < Date.now()) throw new AuthError(400, 'bad_nonce', 'That sign-in request expired. Try again.');
  let sig: Uint8Array;
  try {
    // 64 bytes in base64 is always 86 characters plus "=="; base58's alphabet is a subset of base64's,
    // so the padding (not the characters) tells the two apart.
    sig = typeof signature === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(signature) ? new Uint8Array(Buffer.from(signature, 'base64')) : b58decode(signature);
  } catch {
    throw new AuthError(400, 'bad_signature', 'The signature is not readable.');
  }
  if (sig.length !== 64) throw new AuthError(400, 'bad_signature', 'The signature is not readable.');
  if (!verifyEd25519(new TextEncoder().encode(pending.message), sig, b58decode(pending.address))) {
    throw new AuthError(401, 'bad_signature', 'The signature does not match the wallet.');
  }
  const user = userByWallet(pending.address);
  event(user.id, 'signed_in', { wallet: user.wallet });
  return { user, token: issue(user.id, user.wallet) };
}

function issue(uid: number, wallet: string) {
  const iat = Date.now();
  return signToken(config.sessionSecret, { uid, wallet, iat, exp: iat + SESSION_MS });
}

export type Identity = { uid: number; wallet: string; guest: boolean };

/** The user behind a cookie, or null: expired, tampered, or issued at or before the last sign-out. */
export function identify(token: string | undefined): Identity | null {
  if (!token) return null;
  const t = readToken<{ uid: number; wallet: string; iat: number; exp: number }>(config.sessionSecret, token);
  if (!t || t.exp < Date.now()) return null;
  const u = get<{ signed_out_at: number | null }>('select signed_out_at from users where id = ? and wallet = ?', t.uid, t.wallet);
  if (!u || (u.signed_out_at !== null && t.iat <= u.signed_out_at)) return null;
  // A wallet taken off a private server's list loses its cookie now, not when it expires (paper guests are not on it).
  if (config.allowedWallets.length && !t.wallet.startsWith('guest:') && !config.allowedWallets.includes(t.wallet)) return null;
  return { uid: t.uid, wallet: t.wallet, guest: t.wallet.startsWith('guest:') };
}

/** Paper only: a guest account for this browser, so anyone can try Flume without a wallet. */
export function guest() {
  const user = userByWallet(`guest:${randomBytes(12).toString('base64url')}`);
  return { user, token: issue(user.id, user.wallet) };
}

export function signOut(uid: number) {
  // +1 so a cookie issued in this same millisecond is also refused
  run('update users set signed_out_at = ? where id = ?', Date.now() + 1, uid);
  event(uid, 'signed_out');
}

// A paper and a live server on one host (localhost:8799 and :8787) would share a cookie: cookies ignore the port.
// Live takes its own name; paper keeps the old one so its guests keep their accounts.
export const COOKIE = config.mode === 'live' ? 'flume_live_session' : 'flume_session';
export const cookie = (token: string, maxAge = SESSION_MS / 1000) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${config.secure ? '; Secure' : ''}`;
