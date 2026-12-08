import { isIdentityPublicKeyHex, isIdentitySignatureHex, PQ_PUBLIC_KEY_BYTES, PQ_SIGNATURE_BYTES } from './identity-profile.js';
import { isValidAccountId } from './bech32m.js';
/** @param {Uint8Array} b */
const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
/** @param {string} s */
const raw = s => Uint8Array.from(s.match(/../g) ?? [], p => parseInt(p, 16));
/** @param {Uint8Array} b */
const base64 = b => btoa(String.fromCharCode(...b)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
/** Fixed-width binary v2 avoids hex-in-JSON-in-Base64 inflation (>14 KiB).
 * A composite HTTP proof remains below common proxies' 8 KiB field limit.
 * @param {{ address:string; publicKey:string; signature:string; challenge:string }} proof */
export function encodeNodeProofHeader(proof) {
  if (!isValidAccountId(proof.address) || !isIdentityPublicKeyHex(proof.publicKey) || !isIdentitySignatureHex(proof.signature) ||
    !/^[a-f0-9]{64}$/.test(proof.challenge)) throw Error('unauthorized');
  if (proof.publicKey.length === 130) {
    if (proof.signature.length !== 128) throw Error('unauthorized');
    return base64(new TextEncoder().encode(JSON.stringify(proof)));
  }
  if (proof.address.length !== 64 || proof.signature.length !== PQ_SIGNATURE_BYTES * 2) throw Error('unauthorized');
  const bytes = new Uint8Array(PQ_PUBLIC_KEY_BYTES + PQ_SIGNATURE_BYTES + 32 + 64);
  bytes.set(raw(proof.publicKey)); bytes.set(raw(proof.signature), PQ_PUBLIC_KEY_BYTES);
  bytes.set(raw(proof.challenge), PQ_PUBLIC_KEY_BYTES + PQ_SIGNATURE_BYTES);
  bytes.set(new TextEncoder().encode(proof.address), PQ_PUBLIC_KEY_BYTES + PQ_SIGNATURE_BYTES + 32);
  return 'v2.' + base64(bytes);
}
/** Decode framing only. The caller MUST authenticate the proof, request digest,
 * challenge freshness and key/address binding with NodeAuth.
 * @param {string} header */
export function decodeNodeProofHeader(header) {
  if (typeof header !== 'string' || header.length > 16384) throw Error('unauthorized');
  if (!header.startsWith('v2.')) {
    const bytes = Uint8Array.from(atob(header.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  }
  if (header.length !== 7331 || !/^[A-Za-z0-9_-]+$/.test(header.slice(3))) throw Error('unauthorized');
  const bytes = Uint8Array.from(atob(header.slice(3).replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
  if (base64(bytes) !== header.slice(3)) throw Error('unauthorized');
  const keyEnd = PQ_PUBLIC_KEY_BYTES, sigEnd = keyEnd + PQ_SIGNATURE_BYTES;
  return { publicKey: hex(bytes.subarray(0, keyEnd)), signature: hex(bytes.subarray(keyEnd, sigEnd)),
    challenge: hex(bytes.subarray(sigEnd, sigEnd + 32)), address: new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(sigEnd + 32)) };
}
