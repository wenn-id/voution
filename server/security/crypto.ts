const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function randomToken(prefix = '', byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  const hex = bytesToHex(bytes);
  return prefix ? `${prefix}_${hex}` : hex;
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

export async function sha512Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-512', data);
  return bytesToHex(new Uint8Array(digest));
}

export async function sha256Base64Url(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data));
  let binary = '';
  for (let i = 0; i < digest.length; i += 1) {
    binary += String.fromCharCode(digest[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return bytesToHex(new Uint8Array(sig));
}

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;
export const LEGACY_PBKDF2_ITERATIONS = 100_000;
// Cloudflare Workers WebCrypto caps PBKDF2 at 100,000 iterations; versioned marker enables future bumps.
export const DEFAULT_PBKDF2_ITERATIONS = 100_000;
const PASSWORD_HASH_PREFIX = 'pbkdf2_sha256$';
const DUMMY_SALT_HEX = '0123456789abcdef0123456789abcdef';

export function validatePasswordPolicy(password: string): { ok: true } | { ok: false; error: string } {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, error: `Password must contain at least ${MIN_PASSWORD_LENGTH} characters.` };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, error: `Password must not exceed ${MAX_PASSWORD_LENGTH} characters.` };
  }
  return { ok: true };
}

export function needsPasswordRehash(storedHash: string): boolean {
  if (!storedHash.startsWith(PASSWORD_HASH_PREFIX)) return true;
  const parts = storedHash.split('$');
  const iter = Number(parts[1]);
  return !Number.isFinite(iter) || iter < DEFAULT_PBKDF2_ITERATIONS;
}

async function derivePbkdf2Hex(
  password: string,
  saltBytes: Uint8Array,
  iterations: number
): Promise<string> {
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes as BufferSource,
      iterations,
      hash: 'SHA-256'
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(derived));
}

const MIN_PBKDF2_ITERATIONS = 10_000;
const MAX_PBKDF2_ITERATIONS = 2_000_000;

export async function hashPassword(
  password: string,
  existingSaltHex?: string,
  iterations = DEFAULT_PBKDF2_ITERATIONS
): Promise<{ hashHex: string; saltHex: string }> {
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_PBKDF2_ITERATIONS ||
    iterations > MAX_PBKDF2_ITERATIONS
  ) {
    throw new RangeError(
      `PBKDF2 iterations must be an integer between ${MIN_PBKDF2_ITERATIONS} and ${MAX_PBKDF2_ITERATIONS}.`
    );
  }
  const saltBytes = existingSaltHex
    ? hexToBytes(existingSaltHex)
    : globalThis.crypto.getRandomValues(new Uint8Array(16));
  const saltHex = bytesToHex(saltBytes);
  const digestHex = await derivePbkdf2Hex(password, saltBytes, iterations);
  return {
    hashHex: `${PASSWORD_HASH_PREFIX}${iterations}$${digestHex}`,
    saltHex
  };
}

export async function verifyPassword(
  password: string,
  expectedHashHex: string,
  saltHex: string
): Promise<boolean> {
  if (!expectedHashHex || !saltHex || typeof password !== 'string') {
    return false;
  }
  const saltBytes = hexToBytes(saltHex);
  if (expectedHashHex.startsWith(PASSWORD_HASH_PREFIX)) {
    const parts = expectedHashHex.split('$');
    const iter = Number(parts[1]);
    const digest = parts[2] || '';
    if (
      !Number.isInteger(iter) ||
      iter < MIN_PBKDF2_ITERATIONS ||
      iter > MAX_PBKDF2_ITERATIONS ||
      !digest
    ) {
      return false;
    }
    const computed = await derivePbkdf2Hex(password, saltBytes, iter);
    return timingSafeEqualStr(computed, digest);
  }
  const computed = await derivePbkdf2Hex(password, saltBytes, LEGACY_PBKDF2_ITERATIONS);
  return timingSafeEqualStr(computed, expectedHashHex);
}

export async function verifyDummyPassword(password: string): Promise<void> {
  const bounded = typeof password === 'string' ? password.slice(0, MAX_PASSWORD_LENGTH) : '';
  await derivePbkdf2Hex(bounded || 'dummy-password-check', hexToBytes(DUMMY_SALT_HEX), DEFAULT_PBKDF2_ITERATIONS);
}

export function generateTotpSecret(byteLength = 20): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(byteLength));
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < bytes.length; i += 1) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function decodeBase32(base32: string): Uint8Array {
  const clean = base32.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

async function computeHotp(secretBytes: Uint8Array, counter: number): Promise<string> {
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  view.setUint32(0, high, false);
  view.setUint32(4, low, false);

  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    secretBytes as BufferSource,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );
  const hmac = new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', key, buf));
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

export async function generateCurrentTotpCode(
  secretBase32: string,
  nowMs = Date.now()
): Promise<string> {
  const counter = Math.floor(nowMs / 1000 / 30);
  return computeHotp(decodeBase32(secretBase32), counter);
}

export async function verifyTotpCodeWithStep(
  secretBase32: string,
  code: string,
  windowSteps = 1,
  nowMs = Date.now(),
  minStepExclusive?: number | null
): Promise<{ ok: boolean; step: number | null }> {
  const cleanCode = code.trim();
  if (!/^\d{6}$/.test(cleanCode) || !secretBase32) return { ok: false, step: null };
  const secretBytes = decodeBase32(secretBase32);
  const currentCounter = Math.floor(nowMs / 1000 / 30);
  for (let offset = -windowSteps; offset <= windowSteps; offset += 1) {
    const step = currentCounter + offset;
    if (typeof minStepExclusive === 'number' && Number.isFinite(minStepExclusive) && step <= minStepExclusive) {
      continue;
    }
    const candidate = await computeHotp(secretBytes, step);
    if (timingSafeEqualStr(candidate, cleanCode)) {
      return { ok: true, step };
    }
  }
  return { ok: false, step: null };
}

export async function verifyTotpCode(
  secretBase32: string,
  code: string,
  windowSteps = 1,
  nowMs = Date.now()
): Promise<boolean> {
  const res = await verifyTotpCodeWithStep(secretBase32, code, windowSteps, nowMs);
  return res.ok;
}

export function buildTotpUri(email: string, secretBase32: string): string {
  const issuer = encodeURIComponent('Voution');
  const label = encodeURIComponent(`Voution:${email}`);
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

export const ENCRYPTED_VALUE_PREFIX = 'enc:v1:';
const aesKeyCache = new Map<string, Promise<CryptoKey>>();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64u: string): Uint8Array {
  const normalized = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function deriveAesGcmKey(secretMaterial: string): Promise<CryptoKey> {
  const cached = aesKeyCache.get(secretMaterial);
  if (cached) return cached;
  const promise = (async () => {
    const raw = new TextEncoder().encode(secretMaterial);
    const keyHash = await globalThis.crypto.subtle.digest('SHA-256', raw);
    return globalThis.crypto.subtle.importKey('raw', keyHash, { name: 'AES-GCM' }, false, [
      'encrypt',
      'decrypt'
    ]);
  })();
  aesKeyCache.set(secretMaterial, promise);
  return promise;
}

export const STORED_TOKEN_HASH_PREFIX = 'sha256:';
export const UNISSUED_API_TOKEN_PREFIX = 'unissued:';
export const REVOKED_API_TOKEN_PREFIX = 'revoked:';
export const MIN_ENCRYPTION_KEY_LENGTH = 32;

export interface SqliteEncryptionStartupResolution {
  encryptionKey?: string;
  requireEncryptionKey: boolean;
  warning?: string;
}

export function resolveSqliteEncryptionStartup(
  rawEncryptionKey?: string | null,
  rawRequireFlag?: string | null
): SqliteEncryptionStartupResolution {
  const requireEncryptionKey = rawRequireFlag !== 'false';
  const trimmedKey = (rawEncryptionKey || '').trim();
  if (requireEncryptionKey && trimmedKey.length < MIN_ENCRYPTION_KEY_LENGTH) {
    throw new Error(
      `[voution-api] Refusing to start with SQLITE_DB_PATH without a valid APP_ENCRYPTION_KEY (minimum ${MIN_ENCRYPTION_KEY_LENGTH} characters). Set APP_ENCRYPTION_KEY or explicitly opt out for local dev with REQUIRE_ENCRYPTION_KEY=false.`
    );
  }
  if (!requireEncryptionKey && trimmedKey.length < MIN_ENCRYPTION_KEY_LENGTH) {
    const warning = trimmedKey
      ? `[voution-api] WARNING: REQUIRE_ENCRYPTION_KEY=false is set with a short APP_ENCRYPTION_KEY (< ${MIN_ENCRYPTION_KEY_LENGTH} characters). Credentials at rest will be encrypted with a weak key. Never use this in production.`
      : '[voution-api] WARNING: REQUIRE_ENCRYPTION_KEY=false is set without APP_ENCRYPTION_KEY. Credentials at rest will NOT be encrypted. Never use this in production.';
    return {
      encryptionKey: trimmedKey || undefined,
      requireEncryptionKey,
      warning
    };
  }
  return {
    encryptionKey: trimmedKey || undefined,
    requireEncryptionKey
  };
}

export async function hashStoredToken(rawToken: string): Promise<string> {
  const clean = rawToken.trim();
  if (!clean) return '';
  if (clean.startsWith(STORED_TOKEN_HASH_PREFIX)) return clean;
  return `${STORED_TOKEN_HASH_PREFIX}${await sha256Hex(clean)}`;
}

export function isStoredTokenHash(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(STORED_TOKEN_HASH_PREFIX);
}

export function isNonAuthenticableApiToken(value: string | null | undefined): boolean {
  if (!value) return true;
  return value.startsWith(UNISSUED_API_TOKEN_PREFIX) || value.startsWith(REVOKED_API_TOKEN_PREFIX);
}

export function formatMaskedApiTokenPrefix(rawToken: string): string {
  const clean = rawToken.trim();
  if (!clean || isNonAuthenticableApiToken(clean) || isStoredTokenHash(clean)) return '';
  if (clean.length <= 16) return `${clean.slice(0, 6)}...`;
  return `${clean.slice(0, 14)}...${clean.slice(-4)}`;
}

export function isEncryptedValue(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(ENCRYPTED_VALUE_PREFIX);
}

export async function encryptAtRest(
  plaintext: string,
  secretKey?: string | null,
  options?: { requireKey?: boolean }
): Promise<string> {
  if (!plaintext) return plaintext;
  if (isEncryptedValue(plaintext)) return plaintext;
  const trimmedKey = secretKey?.trim();
  if (!trimmedKey || (options?.requireKey && trimmedKey.length < MIN_ENCRYPTION_KEY_LENGTH)) {
    if (options?.requireKey) {
      throw new Error(
        `APP_ENCRYPTION_KEY (at least ${MIN_ENCRYPTION_KEY_LENGTH} characters) is required before storing sensitive credentials.`
      );
    }
    return plaintext;
  }

  const key = await deriveAesGcmKey(trimmedKey);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plainBytes = new TextEncoder().encode(plaintext);
  const cipherBuf = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    plainBytes as BufferSource
  );
  return `${ENCRYPTED_VALUE_PREFIX}${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(cipherBuf))}`;
}

export async function decryptAtRestWithStatus(
  stored: string,
  secretKey?: string | null,
  fallbackKeys: Array<string | null | undefined> = []
): Promise<{ plaintext: string; usedPrimaryKey: boolean }> {
  if (!stored || !isEncryptedValue(stored)) {
    return { plaintext: stored, usedPrimaryKey: false };
  }
  const candidates: Array<{ key: string; isPrimary: boolean }> = [];
  const seen = new Set<string>();
  const primary = secretKey?.trim();
  if (primary) {
    candidates.push({ key: primary, isPrimary: true });
    seen.add(primary);
  }
  for (const fk of fallbackKeys) {
    const trimmed = fk?.trim();
    if (trimmed && !seen.has(trimmed)) {
      candidates.push({ key: trimmed, isPrimary: false });
      seen.add(trimmed);
    }
  }
  if (candidates.length === 0) {
    throw new Error('APP_ENCRYPTION_KEY is required to decrypt stored credentials.');
  }

  const payload = stored.slice(ENCRYPTED_VALUE_PREFIX.length);
  const dotIdx = payload.indexOf('.');
  if (dotIdx <= 0) {
    throw new Error('Malformed encrypted credential payload.');
  }
  const iv = base64UrlToBytes(payload.slice(0, dotIdx));
  const cipherBytes = base64UrlToBytes(payload.slice(dotIdx + 1));

  let lastErr: unknown = null;
  for (const cand of candidates) {
    try {
      const key = await deriveAesGcmKey(cand.key);
      const plainBuf = await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv as BufferSource },
        key,
        cipherBytes as BufferSource
      );
      return {
        plaintext: new TextDecoder().decode(plainBuf),
        usedPrimaryKey: cand.isPrimary
      };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Unable to decrypt credential with configured encryption keys.');
}

export async function decryptAtRest(
  stored: string,
  secretKey?: string | null,
  fallbackKeys: Array<string | null | undefined> = []
): Promise<string> {
  const res = await decryptAtRestWithStatus(stored, secretKey, fallbackKeys);
  return res.plaintext;
}
