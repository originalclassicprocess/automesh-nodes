import { identityKeyVersion, identitySignatureVersion, IDENTITY_CONTEXT_V2 } from './identity-profile.js';
/** @param {Uint8Array} bytes */
const buffer = bytes => new Uint8Array(bytes).buffer;
/** One verifier for browser, HTTP and WSS. Both v2 signatures are required.
 * @param {Uint8Array} publicKey @param {Uint8Array} data @param {Uint8Array} signature
 * @param {SubtleCrypto} subtle
 */
export async function verifyIdentitySignature(publicKey, data, signature, subtle = crypto.subtle) {
  const version = identityKeyVersion(publicKey);
  if (version === null || identitySignatureVersion(signature) !== version) return false;
  const keyBytes = publicKey.slice(), sig = signature.slice(), message = data.slice();
  try {
    const classical = version === 1 ? keyBytes : keyBytes.subarray(5, 70);
    const key = await subtle.importKey('raw', buffer(classical), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    if (version === 1) return await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, buffer(sig), buffer(message));
    const context = new TextEncoder().encode(IDENTITY_CONTEXT_V2);
    const input = new Uint8Array(context.length + keyBytes.length + message.length);
    input.set(context); input.set(keyBytes, context.length); input.set(message, context.length + keyBytes.length);
    try {
      if (!await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, buffer(sig.subarray(5, 69)), buffer(input))) return false;
      const { ml_dsa65 } = await import('@noble/post-quantum/ml-dsa.js');
      return ml_dsa65.verify(sig.subarray(69), input, keyBytes.subarray(70), { context });
    } finally { input.fill(0); }
  } catch { return false; }
}
