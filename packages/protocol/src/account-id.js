import { encodeAccountId } from './bech32m.js';
import { identityKeyVersion } from './identity-profile.js';

// Shared by the browser and the signaling server so the fingerprint cannot drift.
const domain = new TextEncoder().encode('MeshAutonomy/account/v1\0P-256\0');

/** @param {Uint8Array} publicKey @param {SubtleCrypto} subtle */
export async function accountIdFromPublicKey(publicKey, subtle = crypto.subtle) {
  const version = identityKeyVersion(publicKey);
  if (version === null) throw new Error('invalid_public_key');
  const context = version === 1 ? domain : new TextEncoder().encode('MeshAutonomy/account/v2\0P256+MLDSA65\0');
  const input = new Uint8Array(context.length + publicKey.length);
  input.set(context);
  input.set(publicKey, context.length);
  const hash = await subtle.digest('SHA-256', input);
  return encodeAccountId(new Uint8Array(hash).slice(0, version === 1 ? 20 : 32), version);
}
