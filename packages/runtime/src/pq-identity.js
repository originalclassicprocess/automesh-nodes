import { webcrypto } from 'node:crypto';
import { p256 } from '@noble/curves/nist.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { IDENTITY_CONTEXT_V2, PQ_PUBLIC_KEY_PREFIX, PQ_SIGNATURE_PREFIX } from '../../protocol/src/identity-profile.js';

const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; } return out; };
const context = new TextEncoder().encode(IDENTITY_CONTEXT_V2);

// Node-owned random secret, protected by the node's existing OS/server secret
// protector. No application account/seed is ever requested from a user.
export async function createPqNodeIdentity(seed) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw Error('corrupt_courier_key');
  const input = seed.slice(); let derived; let secret;
  try {
    const material = await webcrypto.subtle.importKey('raw', input, 'HKDF', false, ['deriveBits']);
    derived = new Uint8Array(await webcrypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: context }, material, 512));
    let scalar = derived.slice(0, 32);
    try {
      while (!p256.utils.isValidSecretKey(scalar)) { const next = new Uint8Array(await webcrypto.subtle.digest('SHA-256', scalar)); scalar.fill(0); scalar = next; }
      const classical = p256.getPublicKey(scalar, false);
      const key = await webcrypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256',
        d: Buffer.from(scalar).toString('base64url'), x: Buffer.from(classical.subarray(1, 33)).toString('base64url'),
        y: Buffer.from(classical.subarray(33)).toString('base64url') }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
      const pq = ml_dsa65.keygen(derived.subarray(32)); secret = pq.secretKey;
      const publicKey = join(PQ_PUBLIC_KEY_PREFIX, classical, pq.publicKey);
      let active = true;
      return { publicKey,
        async sign(data) {
          if (!active) throw Error('node_identity_closed');
          const bytes = join(context, publicKey, data);
          try {
            const signature = new Uint8Array(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, bytes));
            if (!active) throw Error('node_identity_closed');
            return join(PQ_SIGNATURE_PREFIX, signature, ml_dsa65.sign(bytes, pq.secretKey, { context }));
          } finally { bytes.fill(0); }
        },
        close() { active = false; pq.secretKey.fill(0); },
      };
    } finally { scalar.fill(0); }
  } catch (error) { secret?.fill(0); throw error; }
  finally { input.fill(0); derived?.fill(0); }
}
