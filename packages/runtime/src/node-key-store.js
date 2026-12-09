import { readFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';
import { createPqNodeIdentity } from './pq-identity.js';
import { COURIER_PURPOSE, openSecret, sealSecret } from './secrets.js';
import { writeAtomic } from './files.js';
import { NODE_KEY_TRANSITION,nodeKeyTransitionBytes,verifyNodeKeyTransition } from '../../protocol/src/node-key-transition.js';
const hex=bytes=>Buffer.from(bytes).toString('hex');
export async function readKeyRecord(directory,name) {
  try {const file=join(directory,name),s=await lstat(file);if(!s.isFile()||s.isSymbolicLink()||s.size>65536)throw Error('corrupt_courier_key');return JSON.parse(await readFile(file,'utf8'));}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
}
export async function recoverNodeKey(directory,saved,protector,nodeId) {
  const pin=await readKeyRecord(directory,'courier-v2-anchor.json');
  if(!pin)return saved;
  if(pin.version!==2||pin.nodeId!==nodeId||typeof pin.publicKey!=='string')throw Error('node_key_rollback');
  if(saved.version===2&&saved.publicKey===pin.publicKey)return saved;
  const recovery=await readKeyRecord(directory,'courier-v2-recovery.json');
  if(!recovery?.protection)throw Error('node_key_rollback');
  const next=await openSecret(recovery,COURIER_PURPOSE,protector);
  const transition=await readKeyRecord(directory,'courier-key-transition.json');
  await verifyNodeKeyTransition(transition,{nodeId,oldPublicKey:saved.publicKey,newPublicKey:pin.publicKey},webcrypto.subtle);
  if(next.version!==2||next.publicKey!==pin.publicKey)throw Error('node_key_rollback');
  await writeAtomic(directory,'courier-key.json',recovery);return {...next,transition};
}
export async function upgradeNodeKey(directory,saved,protector,nodeId,signOld) {
  const seed=webcrypto.getRandomValues(new Uint8Array(32));let identity;
  try {
    identity=await createPqNodeIdentity(seed);
    const transition={protocol:NODE_KEY_TRANSITION,nodeId,oldPublicKey:saved.publicKey,newPublicKey:hex(identity.publicKey),createdAt:Date.now(),oldSignature:'',newSignature:''};
    const bytes=nodeKeyTransitionBytes(transition);
    transition.oldSignature=hex(await signOld(bytes));transition.newSignature=hex(await identity.sign(bytes));
    await verifyNodeKeyTransition(transition,{nodeId,oldPublicKey:saved.publicKey,newPublicKey:transition.newPublicKey},webcrypto.subtle);
    const next={version:2,seed:Buffer.from(seed).toString('base64url'),publicKey:transition.newPublicKey};
    const protectedKey=await sealSecret(next,COURIER_PURPOSE,protector);
    const check=await openSecret(protectedKey,COURIER_PURPOSE,protector);if(check.publicKey!==next.publicKey)throw Error('corrupt_courier_key');
    // Archive is encrypted with the existing OS/server protector. Recovery is
    // committed before the monotonic anchor, then the active key. A crash at
    // any boundary either leaves V1 or deterministically finishes V2.
    await writeAtomic(directory,'courier-v1-backup.json',await sealSecret(saved,COURIER_PURPOSE,protector));
    await writeAtomic(directory,'courier-v2-recovery.json',protectedKey);
    await writeAtomic(directory,'courier-key-transition.json',transition);
    await writeAtomic(directory,'courier-v2-anchor.json',{version:2,nodeId,publicKey:next.publicKey,previousPublicKey:saved.publicKey});
    await writeAtomic(directory,'courier-key.json',protectedKey);
    return {saved:{...next,transition},identity};
  } catch(e){identity?.close();throw e;}finally{seed.fill(0);}
}
