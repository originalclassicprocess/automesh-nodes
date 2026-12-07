import { isValidAccountId } from './bech32m.js';
import { isIdentityPublicKeyHex, isIdentitySignatureHex } from './identity-profile.js';
import { COURIER_PROTOCOL, COURIER_TTL, courierId } from './courier-protocol.js';
import { validateAttachment } from './attachment-protocol.js';

export const GROUP_QUEUE_PROTOCOL = 'automesh-group-queue-v1';
export const GROUP_QUEUE_MAX_PACKET = 80 * 1024;
export const GROUP_QUEUE_MAX_MEMBERS = 10;
export const GROUP_QUEUE_PATHS = ['/outbox/group/start','/outbox/group/put','/outbox/group/status','/outbox/group/cancel','/outbox/group/receipts',
  '/group-inbox/receipts','/group-inbox/list','/group-inbox/parts','/group-inbox/ack'];
/** @param {unknown} value @param {number} size */
const hex = (value, size) => typeof value === 'string' && new RegExp(`^[a-f0-9]{${size}}$`).test(value);
/** @param {any} value */
const signed = value => value && typeof value === 'object' && isIdentityPublicKeyHex(value.publicKey) && isIdentitySignatureHex(value.signature);

// This author signature travels with the MLS ciphertext. A relay cannot change
// the original audience, file digest or deadline, or authorize a new member.
/** @param {any} value @param {number} [now] */
export function validateGroupSeal(value, now = Date.now()) {
  const b = value?.body;
  if (!signed(value) || !b || b.protocol !== GROUP_QUEUE_PROTOCOL || !courierId(b.group) || !courierId(b.message) ||
      Object.keys(value).some(k=>!['body','publicKey','signature'].includes(k)) ||
      Object.keys(b).some(k=>!['protocol','group','message','author','hash','epoch','members','expiresAt','attachment','lanOnly','sequence'].includes(k)) ||
      typeof b.lanOnly!=='boolean' ||
      !Number.isSafeInteger(b.sequence) || b.sequence<1 ||
      !isValidAccountId(b.author) || !hex(b.hash, 64) || !Number.isSafeInteger(b.epoch) || b.epoch < 1 ||
      !Array.isArray(b.members) || b.members.length < 2 || b.members.length > GROUP_QUEUE_MAX_MEMBERS ||
      new Set(b.members).size !== b.members.length || b.members.some((/** @type {string} */ id) => !isValidAccountId(id)) || !b.members.includes(b.author) ||
      !Number.isSafeInteger(b.expiresAt) || b.expiresAt <= now || b.expiresAt > now + COURIER_TTL + 300000)
    throw Error('invalid_group_seal');
  if (b.attachment !== undefined) {
    validateAttachment(b.attachment);
    if(Object.keys(b.attachment).some(k=>!['protocol','id','size','chunks','chunkBytes','bytes','digest'].includes(k)))throw Error('invalid_group_seal');
  }
  return value;
}
/** @param {any} seal @returns {string[]} */
export const groupQueueRecipients = seal => seal.body.members.filter((/** @type {string} */ peer) => peer !== seal.body.author);
/** @param {any} seal */
export function groupQueueId(seal) {
  const h = seal.body.hash;
  return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
/** @param {any} seal */
export function groupQueueOrder(seal) {
  const b=seal.body;
  return `1:${b.group}:${b.author}:${String(b.epoch).padStart(16,'0')}:${String(b.sequence).padStart(16,'0')}:${groupQueueId(seal)}`;
}
/** @param {any} batch @param {string} to */
export function groupQueueBody(batch, to) {
  return { protocol:COURIER_PROTOCOL, from:batch.from, to, courier:batch.courier, id:batch.id,
    expiresAt:batch.expiresAt, packet:batch.packet, lanOnly:batch.lanOnly, shared:batch.seal,
    ...(batch.seal.body.attachment ? { attachment:batch.seal.body.attachment } : {}) };
}
/** @param {any} batch @param {string} to */
export function groupQueueJob(batch, to) {
  if (!Object.hasOwn(batch.signatures, to)) throw Error('group_queue_denied');
  return { body:groupQueueBody(batch, to), publicKey:batch.publicKey, signature:batch.signatures[to] };
}
/** @param {any} batch @param {string} courier @param {number} [now] */
export function validateGroupBatch(batch, courier, now = Date.now()) {
  validateGroupSeal(batch?.seal, now);
  if (batch.protocol !== GROUP_QUEUE_PROTOCOL || batch.courier !== courier || !isValidAccountId(batch.from) ||
      Object.keys(batch).some(k=>!['protocol','courier','from','id','expiresAt','packet','lanOnly','seal','publicKey','signatures'].includes(k)) ||
      !batch.seal.body.members.includes(batch.from) || batch.id !== groupQueueId(batch.seal) ||
      typeof batch.packet !== 'string' || batch.packet.length > GROUP_QUEUE_MAX_PACKET || !/^[A-Za-z0-9_-]+$/.test(batch.packet) ||
      !Number.isSafeInteger(batch.expiresAt) || batch.expiresAt <= now || batch.expiresAt > now + COURIER_TTL + 300000 ||
      batch.expiresAt !== batch.seal.body.expiresAt || batch.lanOnly !== batch.seal.body.lanOnly ||
      !isIdentityPublicKeyHex(batch.publicKey) || !batch.signatures || typeof batch.signatures !== 'object' || Array.isArray(batch.signatures))
    throw Error('invalid_group_batch');
  const recipients = groupQueueRecipients(batch.seal), keys = Object.keys(batch.signatures);
  if (keys.length !== recipients.length || keys.some(peer => !recipients.includes(peer) || !isIdentitySignatureHex(batch.signatures[peer])))
    throw Error('invalid_group_batch');
  return batch;
}
/** @param {any} batch */
export function groupFileReference(batch) {
  return { groupObject:batch.id, body:{ from:batch.from, id:batch.id, expiresAt:batch.expiresAt, attachment:batch.seal.body.attachment } };
}
