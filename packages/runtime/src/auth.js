import { isIdentityPublicKeyHex, isIdentitySignatureHex } from "../../protocol/src/identity-profile.js";
import { verifyIdentitySignature } from '../../protocol/src/identity-signature.js';
import { randomBytes, createHash, createHmac, timingSafeEqual, webcrypto } from 'node:crypto';
import { accountIdFromPublicKey } from '../../protocol/src/account-id.js';
import { isValidAccountId } from '../../protocol/src/bech32m.js';
import { nodeProofBytes } from '../../protocol/src/protocol.js';
import { DEVICE_PATHS } from '../../protocol/src/devices.js';
import {COURIER_PREKEY_PATHS} from '../../protocol/src/courier-prekeys.js';
import {RECIPIENT_INBOX_PATHS} from '../../protocol/src/recipient-inbox.js';
import {GROUP_QUEUE_PATHS} from '../../protocol/src/group-queue.js';

export class NodeAuth {
  constructor(nodeId, now = Date.now, extraPaths = []) {
    this.nodeId = nodeId; this.now = now; this.extraPaths = extraPaths;
    // Issuance allocates no per-request state. Only verified proofs occupy the
    // bounded replay cache; unsigned requests cannot evict useful challenges.
    this.secret = randomBytes(32); this.spent = new Map(); this.verifying = new Set();
  }
  challengeTag(prefix, address, method, path, digest) {
    return createHmac('sha256', this.secret).update(JSON.stringify([
      'automesh-http-challenge-v2', this.nodeId, prefix.toString('hex'), address, method, path, digest,
    ])).digest().subarray(0, 16);
  }
  issue(value) {
    if (!value || !isValidAccountId(value.address) || value.method !== 'POST' ||
        !['/node/pair', '/node/join', '/mailbox/put', '/mailbox/list', '/mailbox/receipts', '/mailbox/ack', '/mailbox/grant', '/mailbox/revoke', '/mailbox/status',
          '/outbox/put', '/outbox/status', '/outbox/list', '/outbox/receipts', '/outbox/outcomes', '/outbox/cancel', '/outbox/route', '/outbox/file/start', '/outbox/file/part', '/outbox/file/cancel',
          '/inbox/list', '/inbox/ack', '/inbox/file/parts', ...GROUP_QUEUE_PATHS, ...RECIPIENT_INBOX_PATHS, ...COURIER_PREKEY_PATHS, ...DEVICE_PATHS, ...this.extraPaths].includes(value.path) ||
        typeof value.digest !== 'string' || !/^[a-f0-9]{64}$/.test(value.digest)) throw new Error('invalid_challenge');
    const expiresAt = this.now() + 30_000, prefix = randomBytes(16);
    prefix.writeBigUInt64BE(BigInt(expiresAt), 0);
    // Preserve the existing 64-hex-character wire format and proof encoding.
    const challenge = Buffer.concat([prefix, this.challengeTag(prefix, value.address, value.method, value.path, value.digest)]).toString('hex');
    return { nodeId: this.nodeId, challenge, expiresAt };
  }
  async verify(proof, method, path, body) {
    if (!proof || typeof proof.challenge !== 'string' || !/^[a-f0-9]{64}$/.test(proof.challenge) ||
        !isValidAccountId(proof.address) ||
        typeof proof.publicKey !== 'string' || typeof proof.signature !== 'string' ||
        !isIdentityPublicKeyHex(proof.publicKey) || !isIdentitySignatureHex(proof.signature)) throw new Error('unauthorized');
    const token = Buffer.from(proof.challenge, 'hex'), expiresAt = Number(token.readBigUInt64BE(0));
    const digest = createHash('sha256').update(body).digest('hex');
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= this.now() || expiresAt > this.now() + 30_000 ||
        !timingSafeEqual(token.subarray(16), this.challengeTag(token.subarray(0, 16), proof.address, method, path, digest))) throw new Error('unauthorized');
    for (const [challenge, expiry] of this.spent) if (expiry <= this.now()) this.spent.delete(challenge);
    if (this.spent.has(proof.challenge) || this.verifying.has(proof.challenge)) throw new Error('unauthorized');
    if (this.verifying.size >= 64) throw new Error('rate_limit');
    this.verifying.add(proof.challenge); // reserve BEFORE asynchronous crypto
    try {
      const publicBytes = new Uint8Array(Buffer.from(proof.publicKey, 'hex'));
      if (await accountIdFromPublicKey(publicBytes, webcrypto.subtle) !== proof.address) throw new Error('unauthorized');
      if (!await verifyIdentitySignature(publicBytes, nodeProofBytes(this.nodeId, proof.address, proof.challenge, method, path, digest),
        new Uint8Array(Buffer.from(proof.signature, 'hex')), webcrypto.subtle)) throw new Error('unauthorized');
      if (expiresAt <= this.now()) throw new Error('unauthorized');
      // Never evict an unexpired replay marker, even under authenticated load.
      // Capacity failure is temporary and fails closed, not a replay bypass.
      if (this.spent.size >= 4096) throw new Error('rate_limit');
      this.spent.set(proof.challenge, expiresAt);
      return { address: proof.address, publicKey: proof.publicKey };
    } catch (error) {
      if (error instanceof Error && error.message === 'rate_limit') throw error;
      throw new Error('unauthorized');
    } finally { this.verifying.delete(proof.challenge); }
  }
}
export function equalToken(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(actual); const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
