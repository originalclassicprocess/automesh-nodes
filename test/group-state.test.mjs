import {test,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,webcrypto} from 'node:crypto';
import {DiskGroupState,GROUP_STATE_PROTOCOL} from '../packages/runtime/src/group-state.js';
import {verifyCourierSignature} from '../packages/runtime/src/courier.js';
import {courierBytes} from '../packages/protocol/src/index.js';
import {identity} from './fixtures.mjs';
const roots=[];
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
async function record(who,members,{kind='controls',group=crypto.randomUUID(),revision=1,epoch=1,stateEpoch=epoch}={}){
  const body={protocol:GROUP_STATE_PROTOCOL,kind,group,from:who.address,epoch,members,revision,...kind==='checkpoint'?{stateEpoch}:{},
    iv:randomBytes(12).toString('base64url'),cipher:randomBytes(80).toString('base64url')};
  return {body,publicKey:who.publicKey,signature:Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},who.keys.privateKey,courierBytes('group-state',body))).toString('hex')};
}
async function fixture(){const accounts=await Promise.all([identity(),identity(),identity()]),root=await mkdtemp(join(tmpdir(),'automesh-state-'));roots.push(root);
  const allowed=new Set(accounts.slice(0,2).map(a=>a.address));
  const options={verify:verifyCourierSignature,authorize:id=>allowed.has(id),maxBytes:1024*1024};
  return {accounts,root,allowed,options,store:await new DiskGroupState(root,options).initialize()};}

test('stores one signed encrypted state per publisher/epoch, survives restart, rejects rollback and isolates recipients',async()=>{
  const f=await fixture(),[a,b,c]=f.accounts,group=crypto.randomUUID();
  const first=await record(a,[a.address,b.address],{group});await f.store.put(a.address,first);
  await f.store.put(b.address,first);assert.equal(f.store.stats().objects,1);
  const latest=await record(a,[a.address,b.address],{group,revision:2});await f.store.put(b.address,latest);
  await f.store.put(a.address,first);assert.deepEqual(f.store.list(b.address).records,[latest]);
  assert.equal(f.store.list(c.address).records.length,0);
  const restarted=await new DiskGroupState(f.root,f.options).initialize();assert.deepEqual(restarted.list(b.address).records,[latest]);
  await assert.rejects(restarted.put(c.address,latest),/group_state_denied/);
  await assert.rejects(restarted.put(b.address,{...latest,body:{...latest.body,group:crypto.randomUUID()}}),/invalid_courier_signature/);
  f.allowed.delete(a.address);assert.equal(restarted.list(b.address).records.length,0);
});

test('keeps an account checkpoint private and removes it when its custodian is removed',async()=>{
  const f=await fixture(),[a,b]=f.accounts,checkpoint=await record(a,[a.address],{kind:'checkpoint'});
  await f.store.put(a.address,checkpoint);assert.equal(f.store.list(a.address).records.length,1);
  assert.equal(f.store.list(b.address).records.length,0);await assert.rejects(f.store.put(b.address,checkpoint),/group_state_denied/);
  await f.store.removeOwner(a.address);assert.equal(f.store.stats().objects,0);assert.equal((await readdir(f.root)).length,0);
});

test('does not acknowledge or replace durable state when the separate storage budget is exhausted',async()=>{
  const f=await fixture(),[a,b]=f.accounts,first=await record(a,[a.address,b.address]);await f.store.put(a.address,first);
  f.store.maxBytes=f.store.stats().bytes;
  await assert.rejects(f.store.put(a.address,await record(a,[a.address,b.address])),/mailbox_full/);
  assert.deepEqual(f.store.list(b.address).records,[first]);assert.equal(f.store.stats().objects,1);
});

test('retains missed changes until every addressed account has a newer signed checkpoint, then prevents re-upload loops',async()=>{
  const f=await fixture(),[a,b]=f.accounts,group=crypto.randomUUID(),change=await record(a,[a.address,b.address],{group,kind:'changes'});
  await f.store.put(a.address,change);
  await f.store.put(a.address,await record(a,[a.address],{group,kind:'checkpoint',stateEpoch:2}));
  assert.equal(f.store.list(b.address).records.some(a=>a.body.kind==='changes'),true);
  await f.store.put(b.address,await record(b,[b.address],{group,kind:'checkpoint',stateEpoch:2}));
  assert.equal(f.store.list(b.address).records.some(a=>a.body.kind==='changes'),false);
  assert.equal((await f.store.put(a.address,change)).obsolete,true);assert.equal(f.store.stats().objects,2);
  const newer=await record(a,[a.address],{group,kind:'checkpoint',stateEpoch:3,revision:1});await f.store.put(a.address,newer);
  await f.store.put(a.address,await record(a,[a.address],{group,kind:'checkpoint',stateEpoch:2,revision:500}));
  assert.deepEqual(f.store.list(a.address).records,[newer]);
});

test('guests can submit only their own recovery or exit intent against an existing owner-signed roster',async()=>{
  const f=await fixture(),[owner,member,guest]=f.accounts,group=crypto.randomUUID();
  const sign=async(who,body)=>({body,publicKey:who.publicKey,signature:Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},who.keys.privateKey,courierBytes('group-state',body))).toString('hex')});
  const roster=await sign(owner,{protocol:GROUP_STATE_PROTOCOL,kind:'roster',group,from:owner.address,members:[owner.address,member.address,guest.address],epoch:1,revision:1});
  const request=await sign(guest,{protocol:GROUP_STATE_PROTOCOL,kind:'repair',group,from:guest.address,members:[guest.address,owner.address],epoch:1,revision:1,
    repair:{type:'request',to:owner.address,id:crypto.randomUUID(),epoch:1,context:'0'.repeat(64),packet:'YQ=='}});
  await assert.rejects(f.store.put(guest.address,request),/group_state_denied/);
  await f.store.put(owner.address,roster);await f.store.put(guest.address,request);
  assert.equal(f.store.list(owner.address).records.some(a=>a.signature===request.signature),true);
  assert.equal(f.store.stats(owner.address).objects,2);assert.equal(f.store.stats(guest.address).objects,0);
  await assert.rejects(f.store.put(guest.address,await record(guest,[guest.address],{group,kind:'checkpoint'})),/group_state_denied/);
  await assert.rejects(f.store.put(guest.address,await sign(guest,{...roster.body,from:guest.address})),/group_state_denied/);
  await assert.rejects(f.store.put(member.address,{...request,body:{...request.body,group:crypto.randomUUID()}}),/invalid_courier_signature/);
});
