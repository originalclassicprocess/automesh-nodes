import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import { Courier } from '../packages/runtime/src/courier.js';
import { createNodeService } from '../packages/runtime/src/index.js';
import { GROUP_QUEUE_PROTOCOL, groupQueueId, groupQueueBody } from '../packages/protocol/src/group-queue.js';
import { courierBytes, nodeProofBytes, ATTACHMENT_PROTOCOL, ATTACHMENT_CHUNK_BYTES, COURIER_PROTOCOL } from '../packages/protocol/src/index.js';
import { identity, protector, job } from './fixtures.mjs';
import {groupWakeEvent} from '../packages/runtime/src/notification-wakes.js';
import {createPqNodeIdentity} from '../packages/runtime/src/pq-identity.js';
import {accountIdFromPublicKey} from '../packages/protocol/src/account-id.js';
import {GROUP_QUEUE_MAX_RECORD_BYTES} from '../packages/runtime/src/group-queue.js';
const roots=[], services=[];
afterEach(async()=>{for(const c of services.splice(0))await c.close();for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const signBytes=(who,data)=>who.signBytes?who.signBytes(data):webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},who.keys.privateKey,data);
const sign=async(who,purpose,body)=>({body,publicKey:who.publicKey,signature:Buffer.from(await signBytes(who,courierBytes(purpose,body))).toString('hex')});
async function directory(){const root=await mkdtemp(join(tmpdir(),'automesh-group-queue-'));roots.push(root);return root;}
async function batch(node,accounts,{file=false,owner=accounts[0],expiresAt=Date.now()+60000,group=crypto.randomUUID(),sequence=1,packetBytes=256}={}) {
  const packet=randomBytes(packetBytes).toString('base64url'),part=file?randomBytes(80):undefined;
  const attachment=part?{protocol:ATTACHMENT_PROTOCOL,id:randomBytes(16).toString('hex'),size:64,chunks:1,chunkBytes:ATTACHMENT_CHUNK_BYTES,bytes:80,digest:hash(part)}:undefined;
  const seal=await sign(accounts[0],'group-object',{protocol:GROUP_QUEUE_PROTOCOL,group,message:crypto.randomUUID(),
    author:accounts[0].address,hash:hash(Buffer.from(packet,'base64url')),epoch:1,sequence,members:accounts.map(a=>a.address),expiresAt,lanOnly:false,...attachment?{attachment}:{}});
  const value={protocol:GROUP_QUEUE_PROTOCOL,courier:node.address,from:owner.address,id:groupQueueId(seal),expiresAt,packet,lanOnly:false,seal,publicKey:owner.publicKey,signatures:{}};
  for(const peer of accounts.slice(1))value.signatures[peer.address]=(await sign(owner,'job',groupQueueBody(value,peer.address))).signature;
  return {value,part,owner};
}
async function receipt(owner,peer,b){return JSON.stringify(await sign(peer,'receipt',{protocol:COURIER_PROTOCOL,from:peer.address,to:owner.address,id:b.id,digest:hash(b.packet)}));}
async function directReceipt(peer,seal,state=seal.body.attachment?'saved':'received'){
  const body={hash:seal.body.hash,by:peer.address,state};
  const data=Buffer.from(JSON.stringify(['Automesh group receipt v1',seal.body.group,body.hash,body.by,body.state]));
  return {...body,publicKey:Buffer.from(peer.publicKey,'hex').toString('base64'),signature:Buffer.from(await signBytes(peer,data)).toString('base64')};
}
async function courier(options={}){const c=await new Courier(await directory(),{maxBytes:64*1024*1024,secretProtector:protector(),localInternetEnabled:true,...options}).initialize();services.push(c);return c;}

async function pqAccount(){
  const identity=await createPqNodeIdentity(randomBytes(32));
  return {publicKey:Buffer.from(identity.publicKey).toString('hex'),address:await accountIdFromPublicKey(identity.publicKey,webcrypto.subtle),signBytes:data=>identity.sign(data),close:()=>identity.close()};
}
test('V2 terminal records exceeding 64 KiB survive restart with both authenticated receipt types intact',async()=>{
  const protect=protector(),c=await courier({secretProtector:protect}),users=await Promise.all(Array.from({length:4},pqAccount));
  try{
    const {value}=await batch(c,users);await c.groups.start(users[0].address,value);
    for(const peer of users.slice(1))await c.groups.acknowledge(peer.address,value.id,await receipt(users[0],peer,value));
    await c.groups.recordDirect(users[0].address,value.id,await Promise.all(users.slice(1).map(peer=>directReceipt(peer,value.seal))));
    const file=join(c.groups.directory,value.id.replaceAll('-','')+'.json'),disk=await readFile(file);
    assert.ok(disk.length>64*1024);assert.ok(disk.length<GROUP_QUEUE_MAX_RECORD_BYTES);
    await c.close();services.splice(services.indexOf(c),1);
    const reopened=await new Courier(c.directory,{maxBytes:64*1024*1024,secretProtector:protect}).initialize();services.push(reopened);
    const status=await reopened.groups.start(users[0].address,value);
    assert.equal(status.status,'acknowledged');assert.equal(Object.keys(status.receipts).length,3);assert.equal(Object.keys(status.directReceipts).length,3);
    assert.equal(reopened.groups.stats().messages,0);assert.equal((await reopened.inbox(users[1].address,{},'internet')).deliveries.length,0);
    // Raising the byte bound does not weaken proof verification on disk.
    await reopened.close();services.splice(services.indexOf(reopened),1);
    const tampered=JSON.parse(disk.toString()),peer=users[1].address,proof=JSON.parse(tampered.receipts[peer]);
    proof.signature=proof.signature.slice(0,-2)+(proof.signature.endsWith('00')?'01':'00');tampered.receipts[peer]=JSON.stringify(proof);
    await writeFile(file,JSON.stringify(tampered));
    await assert.rejects(new Courier(c.directory,{maxBytes:64*1024*1024,secretProtector:protect}).initialize(),/invalid_courier_signature/);
  }finally{for(const user of users)user.close();}
});

test('a full V2 group batch remains readable after restart and oversized records are still rejected',async()=>{
  const protect=protector(),c=await courier({secretProtector:protect}),users=await Promise.all(Array.from({length:10},pqAccount));
  try{
    const {value}=await batch(c,users,{packetBytes:60*1024});await c.groups.start(users[0].address,value);
    const file=join(c.groups.directory,value.id.replaceAll('-','')+'.json');assert.ok((await readFile(file)).length>64*1024);
    await c.close();services.splice(services.indexOf(c),1);
    const reopened=await new Courier(c.directory,{maxBytes:64*1024*1024,secretProtector:protect}).initialize();services.push(reopened);
    assert.equal((await reopened.inbox(users[9].address,{},'internet')).deliveries.length,1);
    await assert.rejects(reopened.groups.write({id:value.id,padding:'x'.repeat(GROUP_QUEUE_MAX_RECORD_BYTES)}),/group_queue_record_limit/);
    assert.equal((await reopened.groups.start(users[0].address,value)).status,'stored');
    await reopened.close();services.splice(services.indexOf(reopened),1);
    await writeFile(file,' '.repeat(GROUP_QUEUE_MAX_RECORD_BYTES+1));
    await assert.rejects(new Courier(c.directory,{maxBytes:64*1024*1024,secretProtector:protect}).initialize(),/corrupt_group_queue/);
  }finally{for(const user of users)user.close();}
});

test('one disk copy and one quota slot serve nine independently authenticated recipients, survive restart and delete on the last ACK',async()=>{
  const protect=protector(),c=await courier({secretProtector:protect}),accounts=await Promise.all(Array.from({length:10},identity));
  const {value,part}=await batch(c,accounts,{file:true});
  assert.equal((await c.groups.start(accounts[0].address,value)).status,'uploading');
  await c.attachments.put(accounts[0].address,value.seal.body.attachment.id,0,part.toString('base64url'));
  await c.groups.commit(accounts[0].address,value);
  assert.equal(c.stats(accounts[0].address).messages,1);assert.equal(c.stats(accounts[0].address).attachments.files,1);
  assert.equal(c.groups.stats(accounts[0].address).own,1);
  const files=await readdir(c.groups.directory);assert.equal(files.length,1);
  const disk=await readFile(join(c.groups.directory,files[0]),'utf8');assert.equal(disk.split(value.packet).length-1,1);
  for(const peer of accounts.slice(1,9)){
    const inbox=await c.inbox(peer.address,{},'internet');assert.equal(inbox.deliveries.length,1);
    assert.equal(inbox.deliveries[0].job.body.packet,value.packet);
    await c.groups.acknowledge(peer.address,value.id,await receipt(accounts[0],peer,value));
    assert.equal(c.stats(accounts[0].address).messages,1);assert.equal(c.attachments.stats().files,1);
    assert.equal((await c.inbox(peer.address,{},'internet')).deliveries.length,0);
  }
  await c.close();services.splice(services.indexOf(c),1);
  const reopened=await new Courier(c.directory,{maxBytes:64*1024*1024,secretProtector:protect,localInternetEnabled:true}).initialize();services.push(reopened);
  assert.equal((await reopened.inbox(accounts[9].address,{},'internet')).deliveries.length,1);
  const last=await receipt(accounts[0],accounts[9],value);
  await reopened.groups.acknowledge(accounts[9].address,value.id,last);
  assert.equal(reopened.stats().messages,0);assert.equal(reopened.attachments.stats().files,0);
  assert.equal(reopened.groups.stats(accounts[0].address).reservedMessages,0);
  assert.equal((await readFile(join(c.groups.directory,files[0]),'utf8')).includes(value.packet),false);
  assert.equal((await reopened.groups.acknowledge(accounts[9].address,value.id,last)).acknowledged,true);
});

test('rejects a new member, forged roster, wrong proof, substituted ciphertext, cross-recipient ACK and file access',async()=>{
  const c=await courier(),[alice,bob,eve]=await Promise.all([identity(),identity(),identity()]);
  const {value,part}=await batch(c,[alice,bob],{file:true});
  await assert.rejects(c.groups.start(alice.address,{...value,packet:randomBytes(256).toString('base64url')}),/invalid_group_batch/);
  const tampered=structuredClone(value);tampered.seal.body.members.push(eve.address);
  await assert.rejects(c.groups.start(alice.address,tampered));
  await c.groups.start(alice.address,value);await c.attachments.put(alice.address,value.seal.body.attachment.id,0,part.toString('base64url'));await c.groups.commit(alice.address,value);
  assert.equal((await c.inbox(eve.address,{},'internet')).deliveries.length,0);
  assert.throws(()=>c.groups.file(eve.address,value.seal.body.attachment.id,'internet'),/group_queue_denied/);
  await assert.rejects(c.groups.acknowledge(eve.address,value.id,await receipt(alice,eve,value)),/group_queue_denied/);
  await assert.rejects(c.groups.acknowledge(bob.address,value.id,await receipt(alice,eve,value)),/invalid_courier_receipt/);
  await assert.rejects(c.groups.acknowledge(bob.address,value.id,JSON.stringify({...JSON.parse(await receipt(alice,bob,value)),signature:'a'.repeat(128)})),/invalid_courier_signature/);
  await assert.rejects(c.groups.cancel(eve.address,value.id),/group_queue_denied/);
  assert.equal(c.groups.stats().reservedMessages,1);
});

test('a relay shares the same physical object across profiles and charges only the first custodian',async()=>{
  const c=await courier(),accounts=await Promise.all([identity(),identity(),identity()]);
  const {value}=await batch(c,accounts,{owner:accounts[1]});
  await c.groups.start(accounts[1].address,value);
  const duplicate={...value,from:accounts[0].address,publicKey:accounts[0].publicKey,signatures:{}};
  for(const peer of accounts.slice(1))duplicate.signatures[peer.address]=(await sign(accounts[0],'job',groupQueueBody(duplicate,peer.address))).signature;
  const answer=await c.groups.start(accounts[0].address,duplicate);
  assert.equal(answer.custodian,accounts[1].address);assert.equal(c.groups.stats().reservedMessages,1);
  assert.equal(c.groups.stats(accounts[1].address).relayed,1);assert.equal(c.groups.stats(accounts[0].address).reservedMessages,0);
});

test('group objects share private-message profile quota and do not multiply it by recipient count',async()=>{
  const c=await courier(),accounts=await Promise.all([identity(),identity(),identity()]);
  const {value}=await batch(c,accounts);c.groups.maxMessages=1;
  await c.groups.start(accounts[0].address,value);
  await assert.rejects(c.groups.start(accounts[0].address,(await batch(c,accounts)).value),e=>e.limit==='node_messages');
  c.groups.maxMessages=1000;
  // A lowered operator budget cannot evict a committed group object.
  c.groups.maxBytes=1;assert.equal((await c.groups.start(accounts[0].address,value)).status,'stored');
  await assert.rejects(c.groups.start(accounts[0].address,(await batch(c,accounts)).value),e=>e.limit==='storage');
});

test('a legitimate relay cannot shorten the author deadline or substitute network scope',async()=>{
  const c=await courier(),accounts=await Promise.all([identity(),identity(),identity()]);
  const {value}=await batch(c,accounts,{owner:accounts[1]});
  for(const changes of [{expiresAt:value.expiresAt-1000},{lanOnly:true}]){
    const changed={...value,...changes,signatures:{}};
    for(const peer of accounts.slice(1))changed.signatures[peer.address]=(await sign(accounts[1],'job',groupQueueBody(changed,peer.address))).signature;
    await assert.rejects(c.groups.start(accounts[1].address,changed),/invalid_group_batch/);
  }
  assert.equal(c.groups.records.size,0);
});

test('ordered replay pages survive ACK deletion of the previous page and exclude shared file references from private inventory',async()=>{
  const c=await courier(),accounts=await Promise.all([identity(),identity()]),group=crypto.randomUUID(),batches=[];
  for(let sequence=12;sequence>=1;sequence--){const {value}=await batch(c,accounts,{group,sequence});await c.groups.start(accounts[0].address,value);batches.push(value);}
  const first=await c.inbox(accounts[1].address,{},'internet',undefined,true);
  assert.deepEqual(first.deliveries.map(d=>d.job.body.shared.body.sequence),[1,2,3,4,5,6,7,8]);assert.ok(first.cursor);
  for(const d of first.deliveries)await c.groups.acknowledge(accounts[1].address,d.job.body.id,await receipt(accounts[0],accounts[1],batches.find(b=>b.id===d.job.body.id)));
  const second=await c.inbox(accounts[1].address,{cursor:first.cursor},'internet',undefined,true);
  assert.deepEqual(second.deliveries.map(d=>d.job.body.shared.body.sequence),[9,10,11,12]);assert.equal(second.cursor,'');
  const {value}=await batch(c,accounts,{file:true});await c.groups.start(accounts[0].address,value);
  assert.deepEqual((await c.outbox(accounts[0].address,{})).jobs,[]);
});

test('shared delivery and chunk routes serve every original recipient without an author connection and reject outsiders',async()=>{
  const c=await courier(),[alice,bob,charlie,eve]=await Promise.all([identity(),identity(),identity(),identity()]);
  const {value,part}=await batch(c,[alice,bob,charlie],{file:true});
  await c.groups.start(alice.address,value);await c.attachments.put(alice.address,value.seal.body.attachment.id,0,part.toString('base64url'));await c.groups.commit(alice.address,value.id);
  c.addRoute('local-internet','wss://node.example/signal');const route=c.routes.get('local-internet');route.ready=true;
  route.online.add(bob.address);route.online.add(charlie.address);const frames=[];c.send=(_route,frame)=>{frames.push(frame);return true;};
  await c.flush();assert.deepEqual(frames.filter(f=>f.type==='courier_delivery').map(f=>f.to).sort(),[bob.address,charlie.address].sort());
  const request=async actor=>({from:actor.address,to:c.address,request:await sign(actor,'attachment-request',{protocol:ATTACHMENT_PROTOCOL,from:actor.address,to:c.address,id:value.seal.body.attachment.id,index:0,requestId:randomBytes(16).toString('hex'),expiresAt:Date.now()+30000})});
  for(const actor of [bob,charlie]){await c.sendFilePart(route,await request(actor));assert.equal(frames.at(-1).cipher,part.toString('base64url'));assert.equal(frames.at(-1).to,actor.address);}
  const before=frames.length;await c.sendFilePart(route,await request(eve));assert.equal(frames.length,before);
  await c.acceptReceipt({from:bob.address,id:value.id.replaceAll('-',''),receipt:await receipt(alice,bob,value)});assert.equal(c.attachments.stats().files,1);
  await c.acceptReceipt({from:charlie.address,id:value.id.replaceAll('-',''),receipt:await receipt(alice,charlie,value)});assert.equal(c.attachments.stats().files,0);
});

test('expiry and abandoned partial uploads free data without waiting for inactive recipients or extending the author deadline',async()=>{
  const c=await courier(),accounts=await Promise.all([identity(),identity()]);
  const {value}=await batch(c,accounts,{file:true,expiresAt:Date.now()+7*86400000});await c.groups.start(accounts[0].address,value);
  c.groups.now=()=>Date.now()+3600001;await c.groups.sweep();assert.equal(c.groups.records.size,0);assert.equal(c.attachments.stats().files,0);
  c.groups.now=Date.now;await c.groups.start(accounts[0].address,value); // never delivered, so restart may resume from zero
  c.groups.now=()=>value.expiresAt+1;await c.groups.sweep();assert.equal(c.groups.stats().reservedMessages,0);assert.equal(c.attachments.stats().files,0);
  const terminal=c.groups.records.values().next().value;assert.equal(terminal.status,'expired');assert.equal(terminal.batch,undefined);
});

test('real signed HTTP permits only snapshot recipients to list/chunk/ACK, keeps guest membership separate and reports one quota object',async()=>{
  const root=await directory(),hosts=['127.0.0.1:0'];
  const service=await createNodeService({directory:root,hosts,origins:['http://localhost:5173'],adminToken:'a'.repeat(64),secretProtector:protector(),testHttp:true,localRouteScope:'internet'});services.push(service);
  const server=service.createPublicServer();server.listen(0,'127.0.0.1');await once(server,'listening');hosts.push('127.0.0.1:'+server.address().port);const url='http://'+hosts[1];
  const [alice,bob,charlie,eve]=await Promise.all([identity(),identity(),identity(),identity()]);
  await service.state.change(s=>{s.owner={address:alice.address,publicKey:alice.publicKey};s.members=[{...s.owner,senders:[]}];});
  const api=async(who,path,body)=>{
    const raw=JSON.stringify(body),d=hash(raw),c=await(await fetch(url+'/node/challenge',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({address:who.address,method:'POST',path,digest:d})})).json();
    const proof={address:who.address,publicKey:who.publicKey,challenge:c.challenge,signature:Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},who.keys.privateKey,nodeProofBytes(c.nodeId,who.address,c.challenge,'POST',path,d))).toString('hex')};
    const response=await fetch(url+path,{method:'POST',headers:{'Content-Type':'application/json','X-Automesh-Proof':Buffer.from(JSON.stringify(proof)).toString('base64url')},body:raw});return {status:response.status,value:await response.json()};
  };
  const {value,part}=await batch(service.courier,[alice,bob,charlie],{file:true});
  assert.equal((await api(alice,'/outbox/group/start',{batch:value})).status,200);
  assert.equal((await api(alice,'/outbox/file/part',{id:value.seal.body.attachment.id,index:0,cipher:part.toString('base64url')})).status,200);
  assert.equal((await api(alice,'/outbox/group/put',{batch:value})).status,200);
  assert.equal((await api(bob,'/inbox/list',{})).status,403);
  assert.equal((await api(bob,'/outbox/status',{})).status,403);
  assert.equal((await api(eve,'/group-inbox/list',{})).value.deliveries.length,0);
  assert.equal((await api(bob,'/group-inbox/list',{})).value.deliveries.length,1);
  const request=await sign(bob,'attachment-request',{protocol:ATTACHMENT_PROTOCOL,from:bob.address,to:service.courier.address,id:value.seal.body.attachment.id,index:0,requestId:randomBytes(16).toString('hex'),expiresAt:Date.now()+30000});
  assert.equal((await api(eve,'/group-inbox/parts',{request})).status,400);
  assert.equal((await api(bob,'/group-inbox/parts',{request})).value.parts[0].cipher,part.toString('base64url'));
  const quota=(await api(alice,'/outbox/status',{})).value.quota;
  assert.equal(quota.profileMessages,1);assert.equal(quota.profileFiles,1);assert.equal(quota.groupObjects,1);assert.equal(quota.groupOwn,1);
  await api(bob,'/group-inbox/ack',{id:value.id,receipt:await receipt(alice,bob,value)});
  assert.equal(service.courier.attachments.stats().files,1);
  await api(charlie,'/group-inbox/ack',{id:value.id,receipt:await receipt(alice,charlie,value)});
  const after=(await api(alice,'/outbox/status',{})).value.quota;
  assert.equal(after.profileMessages,0);assert.equal(after.profileFiles,0);
});

test('signed P2P file receipts survive restart, reject card acknowledgements and release one shared copy on the final node ACK',async()=>{
  const protect=protector(),c=await courier({secretProtector:protect}),users=await Promise.all([identity(),identity(),identity()]);
  const {value,part}=await batch(c,users,{file:true});await c.groups.start(users[0].address,value);
  await assert.rejects(c.groups.recordDirect(users[0].address,value.id,[await directReceipt(users[1],value.seal,'received')]));
  const saved=await directReceipt(users[1],value.seal);
  await assert.rejects(c.groups.recordDirect(users[0].address,value.id,[{...saved,by:users[2].address}]));
  await assert.rejects(c.groups.recordDirect(users[0].address,value.id,[{...saved,hash:'0'.repeat(64)}]));
  assert.equal((await c.groups.recordDirect(users[0].address,value.id,[saved])).status,'uploading');
  await c.attachments.put(users[0].address,value.seal.body.attachment.id,0,part.toString('base64url'));await c.groups.commit(users[0].address,value.id);
  const root=c.directory;await c.close();services.splice(services.indexOf(c),1);
  const restarted=await new Courier(root,{maxBytes:64*1024*1024,secretProtector:protect,localInternetEnabled:true}).initialize();services.push(restarted);
  assert.equal((await restarted.inbox(users[1].address,{},'internet')).deliveries.length,0);
  assert.equal((await restarted.inbox(users[2].address,{},'internet')).deliveries.length,1);
  await restarted.groups.acknowledge(users[2].address,value.id,await receipt(users[0],users[2],value));
  assert.equal(restarted.groups.stats().messages,0);assert.equal(restarted.attachments.stats().files,0);
});

test('HTTP group wakes start only after full file commit and exclude verified P2P recipients',async()=>{
  const root=await directory(),hosts=['127.0.0.1:0'];
  const service=await createNodeService({directory:root,hosts,origins:['https://automesh.online'],adminToken:'a'.repeat(64),secretProtector:protector(),testHttp:true,localRouteScope:'internet'});services.push(service);
  const sent=[];service.notificationWakes.send=async(provider,input)=>sent.push(input);
  const server=service.createPublicServer();server.listen(0,'127.0.0.1');await once(server,'listening');hosts.push('127.0.0.1:'+server.address().port);const url='http://'+hosts[1];
  const users=await Promise.all([identity(),identity(),identity()]),[alice,bob,charlie]=users;
  await service.state.change(s=>{s.owner={address:alice.address,publicKey:alice.publicKey};s.members=[{...s.owner,senders:[]}];});
  const api=async(who,path,body)=>{
    const raw=JSON.stringify(body),d=hash(raw),c=await(await fetch(url+'/node/challenge',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({address:who.address,method:'POST',path,digest:d})})).json();
    const proof={address:who.address,publicKey:who.publicKey,challenge:c.challenge,signature:Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},who.keys.privateKey,nodeProofBytes(c.nodeId,who.address,c.challenge,'POST',path,d))).toString('hex')};
    const response=await fetch(url+path,{method:'POST',headers:{'Content-Type':'application/json','X-Automesh-Proof':Buffer.from(JSON.stringify(proof)).toString('base64url')},body:raw});return {status:response.status,value:await response.json()};
  };
  const {value,part}=await batch(service.courier,users,{file:true}),directReceipts=[await directReceipt(bob,value.seal)];
  const notifications=[];
  for(const to of [bob,charlie]){
    const provider='https://automesh.online/api/notifications',input={account:alice.address,device:randomBytes(32).toString('base64url'),at:Date.now(),nonce:randomBytes(32).toString('base64url'),
      body:{to:to.address,group:value.seal.body.group,event:groupWakeEvent(value.seal,to.address),mention:false,kind:'message'},publicKey:Buffer.from(alice.publicKey,'hex').toString('base64url'),signature:''};
    input.signature=Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},alice.keys.privateKey,Buffer.from(JSON.stringify(['automesh-notifications-v1',provider,'group-notify',input.account,input.device,input.at,input.nonce,input.body])))).toString('base64url');
    notifications.push({to:to.address,notification:{protocol:'automesh-notification-wake-v1',requests:[{provider,input}]}});
  }
  assert.equal((await api(alice,'/outbox/group/start',{batch:value,directReceipts,notifications})).status,200);await service.notificationWakes.flush();assert.equal(sent.length,0);
  assert.equal((await api(alice,'/outbox/group/put',{id:value.id,notifications})).status,400);assert.equal(sent.length,0);
  assert.equal((await api(alice,'/outbox/file/part',{id:value.seal.body.attachment.id,index:0,cipher:part.toString('base64url')})).status,200);assert.equal(sent.length,0);
  const committed=await api(alice,'/outbox/group/put',{id:value.id,directReceipts,notifications});assert.equal(committed.status,200);await service.notificationWakes.flush();
  assert.deepEqual(sent.map(input=>input.body.to),[charlie.address]);
  assert.equal((await api(bob,'/group-inbox/list',{})).value.deliveries.length,0);
  assert.equal((await api(charlie,'/group-inbox/list',{})).value.deliveries.length,1);
  assert.equal((await api(alice,'/outbox/status',{})).value.quota.profileMessages,1);
  await api(charlie,'/group-inbox/ack',{id:value.id,receipt:await receipt(alice,charlie,value)});
  assert.equal(service.courier.attachments.stats().files,0);
});

test('original recipients submit only their own full proof and reconcile two nodes without resurrecting terminal payloads',async()=>{
  const [a,b]=await Promise.all([courier(),courier()]),users=await Promise.all([identity(),identity(),identity()]),outsider=await identity();
  const {value,part}=await batch(a,users,{file:true});
  const second={...value,courier:b.address,signatures:{}};
  for(const peer of users.slice(1))second.signatures[peer.address]=(await sign(users[0],'job',groupQueueBody(second,peer.address))).signature;
  for(const [node,copy]of [[a,value],[b,second]]){
    await node.groups.start(users[0].address,copy);await node.attachments.put(users[0].address,value.seal.body.attachment.id,0,part.toString('base64url'));await node.groups.commit(users[0].address,copy);
  }
  const first=await directReceipt(users[1],value.seal),last=await directReceipt(users[2],value.seal);
  assert.equal(await a.groups.recordOwnDirect(outsider.address,value.id,first),undefined);
  await assert.rejects(a.groups.recordOwnDirect(users[1].address,value.id,last),/group_queue_denied/);
  await assert.rejects(a.groups.recordOwnDirect(users[1].address,value.id,await directReceipt(users[1],value.seal,'read')));
  await a.groups.recordOwnDirect(users[1].address,value.id,first);await b.groups.recordOwnDirect(users[2].address,value.id,last);
  assert.deepEqual(a.groups.receiptStatus(outsider.address,[value.id],'internet'),[]);
  const states=[a,b].map(node=>node.groups.receiptStatus(users[1].address,[value.id],'internet')[0]);
  const proofs=states.flatMap(s=>Object.values(s.directReceipts));assert.equal(proofs.length,2);
  for(const [node,copy]of [[a,value],[b,second]]){
    await node.groups.recordDirect(users[0].address,value.id,proofs);assert.equal(node.attachments.stats().files,0);
    const result=await node.groups.start(users[0].address,copy);assert.equal(result.status,'acknowledged');assert.equal(node.attachments.stats().files,0);
    await node.groups.recordOwnDirect(users[1].address,value.id,first);assert.equal(node.attachments.stats().files,0);
  }
});
