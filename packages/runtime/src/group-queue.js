import { createHash } from 'node:crypto';
import { readFile, readdir, lstat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { GROUP_QUEUE_PROTOCOL, validateGroupSeal, validateGroupBatch, groupQueueRecipients, groupQueueJob, groupQueueId, groupFileReference } from '../../protocol/src/group-queue.js';
import { COURIER_PROTOCOL } from '../../protocol/src/courier-protocol.js';
import { privateDirectory, writeAtomic, removeAtomic } from './files.js';
import { queueLimit, UPLOAD_IDLE_MS } from './queue-quota.js';
import {verifyDirectReceipt,groupHasReceipt} from './group-direct-receipts.js';
const digest = value => createHash('sha256').update(value).digest('hex');
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const active = r => r.status === 'stored' || r.status === 'uploading';
const key = id => {
  if(typeof id!=='string' || !/^[a-f0-9-]{32,36}$/.test(id))throw Error('invalid_group_batch');
  return id.replaceAll('-', '');
};
export const GROUP_RECEIPT_RETENTION = 7 * 86400000;
// V2 author proofs plus both receipt types for nine recipients can exceed
// 64 KiB even after the ciphertext is removed. Keep the read/write bound equal.
export const GROUP_QUEUE_MAX_RECORD_BYTES = 512 * 1024;

// One ciphertext + small recipient signatures/receipts, never one payload per
// recipient. File parts live once in the common attachment store as well.
export class DiskGroupQueue {
  constructor(directory, { address, attachments, verify, authorize, legacy, maxMessages, maxBytes, now = Date.now }) {
    Object.assign(this, { directory, address, attachments, verify, authorize, legacy, maxMessages, maxBytes, now });
    this.records = new Map(); this.chain = Promise.resolve();
  }
  serialized(work) { const next = this.chain.then(work); this.chain = next.catch(() => {}); return next; }
  async initialize() {
    await privateDirectory(this.directory);
    for (const name of await readdir(this.directory)) {
      if (/^\.pending-[a-f0-9]{32}$/.test(name)) { await unlink(join(this.directory,name)); continue; }
      if (!/^[a-f0-9]{32}\.json$/.test(name) || this.records.size >= 3000) throw Error('corrupt_group_queue');
      const info = await lstat(join(this.directory,name));
      if (!info.isFile() || info.isSymbolicLink() || info.size > GROUP_QUEUE_MAX_RECORD_BYTES) throw Error('corrupt_group_queue');
      const r = JSON.parse(await readFile(join(this.directory,name),'utf8'));
      if (r.version !== 1 || key(r.id) !== name.slice(0,-5) || !['uploading','stored','acknowledged','expired','canceled'].includes(r.status) ||
          !Number.isSafeInteger(r.createdAt) || !Number.isSafeInteger(r.expiresAt) || !r.receipts || typeof r.receipts !== 'object' || Array.isArray(r.receipts)) throw Error('corrupt_group_queue');
      validateGroupSeal(r.seal, Math.min(this.now(),r.seal?.body?.expiresAt-1));
      await this.verify(r.seal,'group-object',r.seal.body.author);
      if (!r.seal.body.members.includes(r.owner) || r.id!==groupQueueId(r.seal) || r.expiresAt !== r.seal.body.expiresAt || !/^[a-f0-9]{64}$/.test(r.digest)) throw Error('corrupt_group_queue');
      if (active(r)) {
        await this.validate(r.batch);
        if (r.batch.from !== r.owner || r.batch.id !== r.id || r.batch.expiresAt !== r.expiresAt ||
            JSON.stringify(r.batch.seal) !== JSON.stringify(r.seal) || digest(r.batch.packet) !== r.digest) throw Error('corrupt_group_queue');
      } else if (r.batch !== undefined || !Number.isSafeInteger(r.finishedAt)) throw Error('corrupt_group_queue');
      for (const [peer,receipt] of Object.entries(r.receipts)) await this.verifyReceipt(r,peer,receipt);
      if(r.directReceipts!==undefined&&(!r.directReceipts||typeof r.directReceipts!=='object'||Array.isArray(r.directReceipts)||Object.keys(r.directReceipts).length>9))throw Error('corrupt_group_queue');
      for(const [peer,receipt] of Object.entries(r.directReceipts??{}))if(peer!==(await verifyDirectReceipt(r,receipt)).by)throw Error('corrupt_group_queue');
      this.records.set(key(r.id),r);
    }
    await this.sweep();
    if (this.stats().bytes > this.maxBytes) throw Error('mailbox_disk_limit');
    return this;
  }
  async validate(batch) {
    validateGroupBatch(batch,this.address,Math.min(this.now(),batch?.expiresAt-1));
    const raw = Buffer.from(batch.packet,'base64url');
    if (raw.toString('base64url') !== batch.packet || digest(raw) !== batch.seal.body.hash) throw Error('invalid_group_batch');
    await this.verify(batch.seal,'group-object',batch.seal.body.author);
    for (const peer of groupQueueRecipients(batch.seal)) await this.verify(groupQueueJob(batch,peer),'job',batch.from);
  }
  stats(owner) {
    const records = [...this.records.values()].filter(r => !owner || r.owner === owner), live = records.filter(active);
    return { bytes:records.reduce((n,r)=>n+bytes(r),0), messages:records.filter(r=>r.status==='stored').length,
      reservedMessages:live.length, messageBytes:live.reduce((n,r)=>n+bytes(r),0), records:records.length,
      own:live.filter(r=>r.seal.body.author===r.owner).length, relayed:live.filter(r=>r.seal.body.author!==r.owner).length,
      ownFiles:live.filter(r=>r.seal.body.attachment&&r.seal.body.author===r.owner).length,relayedFiles:live.filter(r=>r.seal.body.attachment&&r.seal.body.author!==r.owner).length };
  }
  async write(r) {
    if (bytes(r) > GROUP_QUEUE_MAX_RECORD_BYTES) throw Error('group_queue_record_limit');
    try { await writeAtomic(this.directory,`${key(r.id)}.json`,r); }
    catch (error) { this.failed=true; throw error; }
    this.records.set(key(r.id),r);
  }
  assertReady() { if(this.failed) throw Error('group_queue_restart_required'); }
  async terminal(r,status) {
    const {batch:_batch,...metadata}=r;
    const terminal={...metadata,status,finishedAt:this.now()};
    // Commit no-payload state before deleting chunks. On restart this marker
    // finishes cleanup; a crash cannot resurrect delivery to an acknowledged peer.
    await this.write(terminal);
    if(r.seal.body.attachment) await this.attachments.remove(r.seal.body.attachment.id);
    return terminal;
  }
  sweep() { return this.serialized(async()=>{
    this.assertReady();
    for(const [id,r] of this.records) {
      if(active(r) && r.expiresAt<=this.now()) await this.terminal(r,'expired');
      else if(r.status==='uploading' && (!this.attachments.records.has(r.seal.body.attachment.id) ||
          this.now()-this.attachments.records.get(r.seal.body.attachment.id).lastProgressAt>=UPLOAD_IDLE_MS)) {
        await this.attachments.remove(r.seal.body.attachment.id);
        await removeAtomic(this.directory,`${id}.json`);this.records.delete(id);
      } else if(!active(r)) {
        if(r.seal.body.attachment) await this.attachments.remove(r.seal.body.attachment.id);
        if(r.finishedAt+GROUP_RECEIPT_RETENTION<=this.now()){await removeAtomic(this.directory,`${id}.json`);this.records.delete(id);}
      }
    }
  }); }
  async capacity(r) {
    const legacy=this.legacy.quota(r.owner), own=this.stats(r.owner), total=this.stats();
    if(legacy.profileMessages+own.reservedMessages>=legacy.profileMessageLimit ||
        legacy.profileMessageBytes+own.messageBytes+bytes(r)>legacy.profileMessageByteLimit) throw queueLimit('profile_messages');
    if(legacy.nodeMessages+total.reservedMessages>=this.maxMessages) throw queueLimit('node_messages');
    // Bounded receipt metadata may be dropped first. Never evict pending data.
    const terminals=[...this.records.values()].filter(v=>!active(v)).sort((a,b)=>a.finishedAt-b.finishedAt);
    while(this.records.size+this.legacy.records.size>=2*this.maxMessages && terminals.length) {
      const expired=terminals.shift();await removeAtomic(this.directory,`${key(expired.id)}.json`);this.records.delete(key(expired.id));
    }
    if(this.records.size+this.legacy.records.size>=2*this.maxMessages) throw queueLimit('node_messages');
    const fileReserve=r.seal.body.attachment?this.attachments.cost(r.seal.body.attachment):0;
    if(this.stats().bytes+bytes(r)+fileReserve>this.maxBytes) throw queueLimit('storage');
  }
  start(owner,batch) { return this.serialized(async()=>{
    this.assertReady();validateGroupBatch(batch,this.address,this.now());
    if(owner!==batch.from || !this.authorize(owner)) throw Error('group_queue_denied');
    await this.validate(batch);
    const existing=this.records.get(key(batch.id));
    if(existing) {
      if(existing.seal.body.hash!==batch.seal.body.hash || JSON.stringify(existing.seal.body)!==JSON.stringify(batch.seal.body)) throw Error('group_queue_conflict');
      return this.result(existing);
    }
    if(this.legacy.records.has(key(batch.id))) throw Error('group_queue_conflict');
    const r={version:1,id:batch.id,owner,seal:batch.seal,batch,createdAt:this.now(),expiresAt:batch.expiresAt,
      digest:digest(batch.packet),status:batch.seal.body.attachment?'uploading':'stored',receipts:{}};
    await this.capacity(r);
    // Attachment slots and bytes are reserved before a success is returned.
    if(batch.seal.body.attachment) await this.attachments.start(groupFileReference(batch));
    try { await this.write(r); } catch(error) {
      // A write can be ambiguous; retain staged chunks for safe restart/recovery.
      throw error;
    }
    return this.result(r);
  }); }
  result(r) {
    const file=r.seal.body.attachment && this.attachments.records.get(r.seal.body.attachment.id);
    return {protocol:GROUP_QUEUE_PROTOCOL,id:r.id,status:r.status,custodian:r.owner,expiresAt:r.expiresAt,
      receivedBy:[...new Set([...Object.keys(r.receipts),...Object.keys(r.directReceipts??{})])],receipts:r.receipts,directReceipts:r.directReceipts??{},received:file?[...file.parts]:[]};
  }
  commit(owner,batch) { return this.serialized(async()=>{
    if(typeof batch==='string') {
      const record=this.records.get(key(batch));
      if(!record || record.owner!==owner)throw Error('group_queue_denied');
      batch=record.batch ?? {id:record.id,seal:record.seal};
    }
    this.assertReady();const r=this.records.get(key(batch.id));
    if(!r || r.seal.body.hash!==batch.seal.body.hash || r.owner!==owner) {
      if(r && r.seal.body.hash===batch.seal.body.hash && r.status!=='uploading') return this.result(r);
      throw Error('group_queue_denied');
    }
    if(r.status!=='uploading') return this.result(r);
    if(r.expiresAt<=this.now()) {await this.terminal(r,'expired');return this.result(this.records.get(key(r.id)));}
    await this.attachments.commit(groupFileReference(r.batch));
    const stored={...r,status:'stored'};await this.write(stored);return this.result(stored);
  }); }
  async verifyReceipt(r,peer,text) {
    if(!groupQueueRecipients(r.seal).includes(peer) || typeof text!=='string' || text.length>16384) throw Error('group_queue_denied');
    const receipt=JSON.parse(text),b=receipt?.body;
    if(b?.protocol!==COURIER_PROTOCOL || b.from!==peer || b.to!==r.owner || b.id!==r.id || b.digest!==r.digest) throw Error('invalid_courier_receipt');
    await this.verify(receipt,'receipt',peer);return receipt;
  }
  recordDirect(owner,id,receipts){return this.serialized(async()=>{
    this.assertReady();const r=this.records.get(key(id));
    if(!r||!r.seal.body.members.includes(owner)||!this.authorize(owner)||!Array.isArray(receipts)||receipts.length>9)throw Error('group_queue_denied');
    const directReceipts={...r.directReceipts};
    for(const receipt of receipts){await verifyDirectReceipt(r,receipt);directReceipts[receipt.by]=receipt;}
    if(!active(r)){await this.write({...r,directReceipts});return this.result(this.records.get(key(id)));}
    const next={...r,directReceipts};
    if(groupQueueRecipients(r.seal).every(peer=>groupHasReceipt(next,peer)))await this.terminal(next,'acknowledged');
    else await this.write(next);
    return this.result(this.records.get(key(id)));
  });}
  recordOwnDirect(peer,id,proof){return this.serialized(async()=>{
    this.assertReady();const r=this.records.get(key(id));
    if(!r||!this.authorize(r.owner)||!r.seal.body.members.includes(peer))return;
    if(proof?.by!==peer)throw Error('group_queue_denied');await verifyDirectReceipt(r,proof);
    if(r.directReceipts?.[peer])return this.result(r);
    const next={...r,directReceipts:{...r.directReceipts,[peer]:proof}};
    if(active(r)&&groupQueueRecipients(r.seal).every(p=>groupHasReceipt(next,p)))await this.terminal(next,'acknowledged');
    else await this.write(next);
    return this.result(this.records.get(key(id)));
  });}
  receiptStatus(peer,ids,scope){
    if(!Array.isArray(ids)||ids.length>8||new Set(ids.map(key)).size!==ids.length)throw Error('invalid_group_batch');
    return ids.flatMap(id=>{const r=this.records.get(key(id));return r&&this.authorize(r.owner)&&r.seal.body.members.includes(peer)&&
      (!r.seal.body.lanOnly||scope==='lan')?[this.result(r)]:[];});
  }
  acknowledge(peer,id,text) { return this.serialized(async()=>{
    this.assertReady();const r=this.records.get(key(id));
    if(!r || !this.authorize(r.owner)) throw Error('group_queue_denied');
    await this.verifyReceipt(r,peer,text);
    if(groupHasReceipt(r,peer)) return {acknowledged:true};
    if(r.status!=='stored' || r.expiresAt<=this.now()) throw Error('group_queue_denied');
    const next={...r,receipts:{...r.receipts,[peer]:text}};
    if(groupQueueRecipients(r.seal).every(p=>groupHasReceipt(next,p))) await this.terminal(next,'acknowledged');
    else await this.write(next);
    return {acknowledged:true};
  }); }
  deliveries(peer,scope,owner) {
    return [...this.records.values()].filter(r=>r.status==='stored' && r.expiresAt>this.now() && this.authorize(r.owner) &&
      (!owner || r.owner===owner) && (scope==='lan' || !r.batch.lanOnly) && !groupHasReceipt(r,peer) && groupQueueRecipients(r.seal).includes(peer))
      .map(r=>({record:r,job:groupQueueJob(r.batch,peer)}));
  }
  file(peer,id,scope,owner) {
    const r=[...this.records.values()].find(r=>r.seal.body.attachment?.id===id);
    if(!r || !this.deliveries(peer,scope,owner).some(v=>v.record===r)) throw Error('group_queue_denied');
    return r;
  }
  status(owner,ids) {
    if(!Array.isArray(ids)||ids.length>100||ids.some(id=>typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))) throw Error('invalid_group_batch');
    return ids.flatMap(id=>{const r=this.records.get(key(id));return r&&r.seal.body.members.includes(owner)?[this.result(r)]:[];});
  }
  cancel(owner,id) { return this.serialized(async()=>{
    const r=this.records.get(key(id));if(!r || r.owner!==owner) throw Error('group_queue_denied');
    if(active(r)) await this.terminal(r,'canceled');return this.result(this.records.get(key(id)));
  }); }
  async removeMember(owner) {
    for(const r of [...this.records.values()]) if(r.owner===owner) {
      if(r.seal.body.attachment) await this.attachments.remove(r.seal.body.attachment.id);
      await removeAtomic(this.directory,`${key(r.id)}.json`);this.records.delete(key(r.id));
    }
  }
}
