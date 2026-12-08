// Wire shapes only. Cryptographic validation belongs to the verifier, not this
// module. Keep these bounds shared by browser, signaling and independent nodes.
export const PQ_IDENTITY_VERSION = 2;
export const PQ_PUBLIC_KEY_PREFIX = Uint8Array.of(0x4d, 0x41, 0x49, 2, 1);
export const PQ_SIGNATURE_PREFIX = Uint8Array.of(0x4d, 0x41, 0x53, 2, 1);
export const CLASSICAL_PUBLIC_KEY_BYTES = 65;
export const CLASSICAL_SIGNATURE_BYTES = 64;
export const MLDSA65_PUBLIC_KEY_BYTES = 1952;
export const MLDSA65_SIGNATURE_BYTES = 3309;
export const PQ_PUBLIC_KEY_BYTES = 5 + CLASSICAL_PUBLIC_KEY_BYTES + MLDSA65_PUBLIC_KEY_BYTES;
export const PQ_SIGNATURE_BYTES = 5 + CLASSICAL_SIGNATURE_BYTES + MLDSA65_SIGNATURE_BYTES;
/** @param {Uint8Array} bytes @param {Uint8Array} expected */
const prefix = (bytes, expected) => expected.every((value, index) => bytes[index] === value);

/** @param {unknown} bytes @returns {1 | 2 | null} */
export function identityKeyVersion(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  if (bytes.length === CLASSICAL_PUBLIC_KEY_BYTES && bytes[0] === 4) return 1;
  if (bytes.length === PQ_PUBLIC_KEY_BYTES && prefix(bytes, PQ_PUBLIC_KEY_PREFIX) && bytes[5] === 4) return 2;
  return null;
}

/** @param {unknown} bytes @returns {1 | 2 | null} */
export function identitySignatureVersion(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  if (bytes.length === CLASSICAL_SIGNATURE_BYTES) return 1;
  if (bytes.length === PQ_SIGNATURE_BYTES && prefix(bytes, PQ_SIGNATURE_PREFIX)) return 2;
  return null;
}

/** Bounded hex decoding; never allocate using an unchecked caller length. @param {unknown} value */
export function identityPublicKeyFromHex(value) {
  if (typeof value !== 'string' || ![130, PQ_PUBLIC_KEY_BYTES * 2].includes(value.length) || !/^[a-f0-9]+$/i.test(value)) return null;
  const bytes = Uint8Array.from(value.match(/../g) ?? [], pair => Number.parseInt(pair, 16));
  return identityKeyVersion(bytes) === null ? null : bytes;
}

export const IP_CRYPTO_V2 = Object.freeze({
  id: 'automesh-ip-v2-xwing-aes256gcm', version: 2,
  kem: 'X-Wing', kdf: 'HKDF-SHA256', aead: 'AES-256-GCM',
  publicKeyBytes: 1216, encapsulationBytes: 1120,
});

// Old-format data is still readable. Selecting v2 never authorizes downgrade.
/** @param {unknown} value @returns {1 | 2} */
export function requireIdentityVersion(value) {
  if (value !== 1 && value !== 2) throw Error('unsupported_identity_version');
  return value;
}

/** @param {unknown} value */
export const isIdentityPublicKeyHex = value => typeof value === 'string' && value === value.toLowerCase() && identityPublicKeyFromHex(value) !== null;
/** @param {unknown} value */
export function isIdentitySignatureHex(value) {
  if (typeof value !== 'string' || ![128, PQ_SIGNATURE_BYTES * 2].includes(value.length) || !/^[a-f0-9]+$/.test(value)) return false;
  return value.length === 128 || value.startsWith('4d41530201');
}
/** Cipher keys are versioned separately from account signing keys. @param {unknown} value @returns {1 | 2 | null} */
export function kemKeyVersion(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]+$/.test(value)) return null;
  if (value.length === 130 && value.startsWith('04')) return 1;
  if (value.length === 2442 && value.startsWith('4d414b0201')) return 2;
  return null;
}
/** @param {unknown} value */
export const isKemPublicKeyHex = value => kemKeyVersion(value) !== null;
export const IDENTITY_CONTEXT_V2 = 'Automesh identity v2 P256+MLDSA65';

/** @param {unknown} publicKey @param {unknown} signature @param {boolean} urlSafe */
export function validIdentityBase64(publicKey, signature, urlSafe = false) {
  if (typeof publicKey !== 'string' || typeof signature !== 'string' ||
    ![urlSafe ? 87 : 88, 2696].includes(publicKey.length) || ![urlSafe ? 86 : 88, 4504].includes(signature.length)) return false;
  try {
    const decode = (/** @type {string} */ s) => Uint8Array.from(atob(urlSafe ? s.replaceAll('-', '+').replaceAll('_', '/') : s), c => c.charCodeAt(0));
    const key = decode(publicKey), sig = decode(signature);
    const encode = (/** @type {Uint8Array} */ b) => { const s = btoa(String.fromCharCode(...b)); return urlSafe ? s.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') : s; };
    const version = identityKeyVersion(key);
    return version !== null && identitySignatureVersion(sig) === version && encode(key) === publicKey && encode(sig) === signature;
  } catch { return false; }
}
