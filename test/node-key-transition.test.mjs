import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {webcrypto,createHash} from 'node:crypto';
import {identity as memberIdentity,job as memberJob} from './fixtures.mjs';
import {courierBytes} from '../packages/protocol/src/courier-protocol.js';
import {windowsSecretProtector} from '../adapters/windows/secrets.js';
import {createNodeService} from '../packages/runtime/src/index.js';
import {once} from 'node:events';
import {nodeProofBytes} from '../packages/protocol/src/protocol.js';
import {Courier} from '../packages/runtime/src/courier.js';
import {COURIER_PURPOSE,sealSecret,openSecret} from '../packages/runtime/src/secrets.js';
import {verifyNodeKeyTransition} from '../packages/protocol/src/node-key-transition.js';
import {accountIdFromPublicKey} from '../packages/protocol/src/account-id.js';
const protector={protection:'test-only',protect:async b=>b.toString('base64'),unprotect:async s=>Buffer.from(s,'base64')};
const nodeId='c'.repeat(32);
async function fixture(work,{legacy=false}={}){
  const dir=await mkdtemp(join(tmpdir(),'automesh-key-upgrade-'));
  const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const old={publicKey:Buffer.from(await webcrypto.subtle.exportKey('raw',pair.publicKey)).toString('hex'),privateKey:Buffer.from(await webcrypto.subtle.exportKey('pkcs8',pair.privateKey)).toString('base64')};
  const encrypted=await sealSecret(old,COURIER_PURPOSE,protector);await writeFile(join(dir,'courier-key.json'),JSON.stringify(encrypted));
  const options={...(legacy?{}:{nodeId}),secretProtector:protector,maxBytes:64*1024*1024,lanEnabled:true};
  let courier;
  try{courier=await new Courier(dir,options).initialize();await work({dir,old,encrypted,options,courier});}
  finally{await courier?.close();await rm(dir,{recursive:true,force:true});}
}
test('legacy node upgrades once, binds both keys/node ID, preserves encrypted backup and survives restart',()=>fixture(async({dir,old,options,courier})=>{
  assert.equal(courier.address.length,64);assert.ok(courier.pqIdentity);
  const address=courier.address,proof=courier.identityTransition;
  const oldAddress=await accountIdFromPublicKey(Buffer.from(old.publicKey,'hex'));
  assert.equal((await verifyNodeKeyTransition(proof,{nodeId,oldAddress})).address,address);
  for(const changed of [{nodeId:'d'.repeat(32)},{newSignature:proof.newSignature.slice(0,-2)+(parseInt(proof.newSignature.slice(-2),16)^1).toString(16).padStart(2,'0')},{oldSignature:'00'.repeat(64)},{createdAt:proof.createdAt+1}])
    await assert.rejects(verifyNodeKeyTransition({...proof,...changed},{nodeId,oldAddress}));
  await assert.rejects(verifyNodeKeyTransition(proof,{nodeId,oldAddress:address}));
  await assert.rejects(verifyNodeKeyTransition({...proof,extra:true},{nodeId}));
  assert.equal((await openSecret(JSON.parse(await readFile(join(dir,'courier-v1-backup.json'),'utf8')),COURIER_PURPOSE,protector)).publicKey,old.publicKey);
  await courier.close();const next=await new Courier(dir,options).initialize();try{assert.equal(next.address,address);assert.deepEqual(next.identityTransition,proof);}finally{await next.close();}
}));
test('interrupted key commit/old active key is recovered to anchored V2, never silently downgraded',()=>fixture(async({dir,encrypted,options,courier})=>{
  const address=courier.address;await courier.close();
  await writeFile(join(dir,'courier-key.json'),JSON.stringify(encrypted));
  const next=await new Courier(dir,options).initialize();try{assert.equal(next.address,address);}finally{await next.close();}
  await writeFile(join(dir,'courier-key.json'),JSON.stringify(encrypted));
  await writeFile(join(dir,'courier-v2-recovery.json'),'{}');
  await assert.rejects(new Courier(dir,options).initialize(),/node_key_rollback/);
}));
test('key rotation waits for every pending personal/group payload and staged attachment',()=>fixture(async({old,dir,options,courier})=>{
  await courier.close();
  // Isolate the idle decision: no data writes occur while any payload exists.
  const c=new Courier(dir,options);c.savedIdentity=old;c.privateKey={};
  c.box={records:new Map([['one',{status:'stored'}]])};c.groups={records:new Map()};c.attachments={records:new Map()};
  assert.equal(await c.upgradeIdentityIfIdle(),false);
  c.box.records.clear();c.groups.records.set('one',{status:'uploading'});assert.equal(await c.upgradeIdentityIfIdle(),false);
  c.groups.records.clear();c.attachments.records.set('one',{});assert.equal(await c.upgradeIdentityIfIdle(),false);
}));
test('a queued signed member job survives restart and finishes before an automatic V2 upgrade',()=>fixture(async({dir,options,courier})=>{
  const sender=await memberIdentity(),recipient=await memberIdentity(),job=await memberJob(courier.address,sender,recipient);
  await courier.put(sender.address,job);await courier.chain;await courier.close();
  const next=await new Courier(dir,{...options,nodeId}).initialize();
  try{
    assert.equal(next.pqIdentity,undefined);assert.equal(next.box.stats().messages,1);
    assert.equal(JSON.stringify(next.decode([...next.box.records.values()][0])),JSON.stringify(job));
    await assert.rejects(next.put(sender.address,await memberJob(next.address,sender,recipient)),/node_key_upgrade_pending/);
    const body={protocol:'automesh-courier-v1',from:recipient.address,to:sender.address,id:job.body.id,digest:createHash('sha256').update(job.body.packet).digest('hex')};
    const receipt={body,publicKey:recipient.publicKey,signature:Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},recipient.keys.privateKey,courierBytes('receipt',body))).toString('hex')};
    await next.acceptReceipt({from:recipient.address,id:job.body.id.replaceAll('-',''),receipt:JSON.stringify(receipt)});
    assert.ok(next.pqIdentity);assert.equal(next.address.length,64);assert.equal(next.box.stats().messages,0);
    assert.equal((await next.box.receipts(sender.address,[job.body.id.replaceAll('-','')]))[0].receipt,JSON.stringify(receipt));
  }finally{await next.close();}
},{legacy:true}));
test('the full transition record fits and round-trips through real Windows DPAPI',{skip:process.platform!=='win32'},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'automesh-key-dpapi-')),protection=windowsSecretProtector();let courier;
  try{
    const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
    const old={publicKey:Buffer.from(await webcrypto.subtle.exportKey('raw',pair.publicKey)).toString('hex'),privateKey:Buffer.from(await webcrypto.subtle.exportKey('pkcs8',pair.privateKey)).toString('base64')};
    await writeFile(join(dir,'courier-key.json'),JSON.stringify(await sealSecret(old,COURIER_PURPOSE,protection)));
    courier=await new Courier(dir,{nodeId,secretProtector:protection,maxBytes:64*1024*1024}).initialize();
    const encrypted=JSON.parse(await readFile(join(dir,'courier-key.json'),'utf8'));
    assert.ok(encrypted.ciphertext.length<=24000);
    const restored=await openSecret(encrypted,COURIER_PURPOSE,protection);assert.equal(restored.version,2);assert.equal(restored.publicKey,courier.publicKey);
  }finally{await courier?.close();await rm(dir,{recursive:true,force:true});}
});
test('a recipient with a pre-upgrade owner grant can pull a new V2-node job, but not another recipient or node',()=>fixture(async({dir,old,courier})=>{
  await courier.close();
  await writeFile(join(dir,'state.json'),JSON.stringify({version:1,nodeId,owner:null,members:[],senders:[]}));
  const hosts=['127.0.0.1:0'],service=await createNodeService({directory:dir,hosts,origins:['http://localhost:5173'],adminToken:'a'.repeat(64),secretProtector:protector,testHttp:true,localRouteScope:'internet'});
  try{
    const server=service.createPublicServer();server.listen(0,'127.0.0.1');await once(server,'listening');hosts.push('127.0.0.1:'+server.address().port);const url='http://'+hosts[1];
    const sender=await memberIdentity(),recipient=await memberIdentity(),outsider=await memberIdentity();
    await service.state.change(s=>{s.owner={address:sender.address,publicKey:sender.publicKey};s.primaryAddress=sender.address;s.members=[{...s.owner,senders:[]}];});
    const job=await memberJob(service.courier.address,sender,recipient);await service.courier.put(sender.address,job);
    const sign=async(who,purpose,body)=>({body,publicKey:who.publicKey,signature:Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},who.keys.privateKey,courierBytes(purpose,body))).toString('hex')});
    const oldAddress=await accountIdFromPublicKey(Buffer.from(old.publicKey,'hex'));
    const grant=await sign(sender,'recipient-inbox',{protocol:'automesh-recipient-inbox-v1',from:sender.address,to:recipient.address,courier:oldAddress,nodeId,issuedAt:service.courier.identityTransition.createdAt-1,expiresAt:Date.now()+60000});
    const api=async(who,cap)=>{
      const path='/receive/list',body=JSON.stringify({grant:cap}),digest=createHash('sha256').update(body).digest('hex');
      const c=await(await fetch(url+'/node/challenge',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({address:who.address,method:'POST',path,digest})})).json();
      const proof={address:who.address,publicKey:who.publicKey,challenge:c.challenge,signature:Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},who.keys.privateKey,nodeProofBytes(nodeId,who.address,c.challenge,'POST',path,digest))).toString('hex')};
      const r=await fetch(url+path,{method:'POST',headers:{'Content-Type':'application/json','X-Automesh-Proof':Buffer.from(JSON.stringify(proof)).toString('base64url')},body});return {status:r.status,value:await r.json()};
    };
    const result=await api(recipient,grant);assert.equal(result.status,200);assert.equal(result.value.deliveries[0].job.body.id,job.body.id);assert.equal(result.value.address,service.courier.address);
    await verifyNodeKeyTransition(result.value.identityTransition,{nodeId,oldAddress});
    assert.notEqual((await api(outsider,grant)).status,200);
    assert.notEqual((await api(recipient,await sign(sender,'recipient-inbox',{...grant.body,nodeId:'d'.repeat(32)}))).status,200);
    assert.notEqual((await api(recipient,await sign(sender,'recipient-inbox',{...grant.body,issuedAt:service.courier.identityTransition.createdAt+300001,expiresAt:Date.now()+600000}))).status,200);
  }finally{await service.close();}
}));
