import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { createPqNodeIdentity } from '../packages/runtime/src/pq-identity.js';
import { NodeAuth } from '../packages/runtime/src/auth.js';
import { accountIdFromPublicKey, verifyIdentitySignature, encodeNodeProofHeader, decodeNodeProofHeader, nodeProofBytes } from '../packages/protocol/src/index.js';

test('standalone node identity matches the browser vector and authenticates a compact PQ HTTP proof without fallback', async () => {
  const identity = await createPqNodeIdentity(new Uint8Array(32).fill(1));
  try {
    assert.equal(createHash('sha256').update(identity.publicKey).digest('hex'), '9b337822e91b987dab201af3b7f1221c49cf96f8b40294b4003e93cfb9de2986');
    const address = await accountIdFromPublicKey(identity.publicKey);
    assert.equal(address, 'mesh1qfwdgfuvfge2xt3wxw2pa86sr9msd04mymjgcnzj9fnn7pdy6uje6hp9w9r');
    const nodeId = 'c'.repeat(32), auth = new NodeAuth(nodeId), path = '/mailbox/list', body = Buffer.from('{}');
    const digest = createHash('sha256').update(body).digest('hex');
    const challenge = auth.issue({ address, method: 'POST', path, digest }).challenge;
    const data = nodeProofBytes(nodeId, address, challenge, 'POST', path, digest), signature = await identity.sign(data);
    const proof = { address, publicKey: Buffer.from(identity.publicKey).toString('hex'), signature: Buffer.from(signature).toString('hex'), challenge };
    const header = encodeNodeProofHeader(proof);
    assert.ok(header.length < 8192); assert.equal(header.length, 7331);
    assert.deepEqual(decodeNodeProofHeader(header), proof);
    assert.equal((await auth.verify(decodeNodeProofHeader(header), 'POST', path, body)).address, address);
    await assert.rejects(auth.verify(proof, 'POST', path, body));
    const damaged = signature.slice(); damaged[damaged.length - 1] ^= 1;
    assert.equal(await verifyIdentitySignature(identity.publicKey, data, damaged, webcrypto.subtle), false);
    assert.equal(await verifyIdentitySignature(identity.publicKey, data, signature.subarray(5, 69), webcrypto.subtle), false);
    assert.throws(() => decodeNodeProofHeader(header + 'A'));
  } finally { identity.close(); }
});
