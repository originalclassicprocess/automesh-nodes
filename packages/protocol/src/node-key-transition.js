import { identityKeyVersion, identityPublicKeyFromHex } from './identity-profile.js';
import { verifyIdentitySignature } from './identity-signature.js';
import { accountIdFromPublicKey } from './account-id.js';
export const NODE_KEY_TRANSITION = 'automesh-node-key-transition-v1';
/** @typedef {{protocol:string,nodeId:string,oldPublicKey:string,newPublicKey:string,createdAt:number,oldSignature:string,newSignature:string}} NodeKeyTransition */
const fields = ['protocol','nodeId','oldPublicKey','newPublicKey','createdAt','oldSignature','newSignature'];
/** @param {unknown} value */
const raw = value => typeof value === 'string' && /^[a-f0-9]+$/.test(value) && value.length <= 6756 && value.length % 2 === 0
  ? Uint8Array.from(value.match(/../g)??[], p => parseInt(p,16)) : new Uint8Array();
/** @param {any} value */
export function nodeKeyTransitionBytes(value) {
  return new TextEncoder().encode(JSON.stringify([NODE_KEY_TRANSITION,value.nodeId,value.oldPublicKey,value.newPublicKey,value.createdAt]));
}
/** @param {any} value @returns {NodeKeyTransition} */
export function validateNodeKeyTransition(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== fields.length || fields.some(k=>!Object.hasOwn(value,k)) ||
      value.protocol !== NODE_KEY_TRANSITION || typeof value.nodeId!=='string' || !/^[a-f0-9]{32}$/.test(value.nodeId) || !Number.isSafeInteger(value.createdAt) || value.createdAt < 0 ||
      identityKeyVersion(identityPublicKeyFromHex(value.oldPublicKey)) !== 1 || identityKeyVersion(identityPublicKeyFromHex(value.newPublicKey)) !== 2 ||
      raw(value.oldSignature).length !== 64 || raw(value.newSignature).length !== 3378) throw Error('node_key_transition_invalid');
  return {protocol:value.protocol,nodeId:value.nodeId,oldPublicKey:value.oldPublicKey,newPublicKey:value.newPublicKey,createdAt:value.createdAt,oldSignature:value.oldSignature,newSignature:value.newSignature};
}
// Only a one-way V1 -> V2 change, bound to this installation and both full keys.
// This proves continuity from an existing classical pin; it cannot strengthen
// that historical pin retroactively against a quantum attacker.
/** @param {any} value
 * @param {{nodeId?:string,oldAddress?:string,oldPublicKey?:string,newPublicKey?:string,now?:number}} options
 * @param {SubtleCrypto} subtle */
export async function verifyNodeKeyTransition(value, {nodeId,oldAddress,oldPublicKey,newPublicKey,now=Date.now()}={}, subtle=crypto.subtle) {
  value=validateNodeKeyTransition(value);
  if (value.nodeId !== nodeId || value.createdAt > now + 300000 || oldPublicKey !== undefined && value.oldPublicKey !== oldPublicKey ||
      newPublicKey !== undefined && value.newPublicKey !== newPublicKey) throw Error('node_key_transition_invalid');
  const oldKey=identityPublicKeyFromHex(value.oldPublicKey),newKey=identityPublicKeyFromHex(value.newPublicKey),bytes=nodeKeyTransitionBytes(value);
  if(!oldKey||!newKey)throw Error('node_key_transition_invalid');
  if (oldAddress !== undefined && await accountIdFromPublicKey(oldKey,subtle) !== oldAddress ||
      !await verifyIdentitySignature(oldKey,bytes,raw(value.oldSignature),subtle) ||
      !await verifyIdentitySignature(newKey,bytes,raw(value.newSignature),subtle)) throw Error('node_key_transition_invalid');
  return {oldAddress:await accountIdFromPublicKey(oldKey,subtle),address:await accountIdFromPublicKey(newKey,subtle),publicKey:value.newPublicKey};
}
