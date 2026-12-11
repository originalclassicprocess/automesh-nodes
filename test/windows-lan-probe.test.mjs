import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer, request} from 'node:http';
import {once} from 'node:events';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {webcrypto} from 'node:crypto';
import {createHomeNode} from '../packages/runtime/src/application.js';
import {sealSecret,COURIER_PURPOSE} from '../packages/runtime/src/secrets.js';
import {protector} from './fixtures.mjs';
import {probeNodeInfo,MAX_NODE_INFO_BYTES} from '../adapters/windows/lan-check.js';
const origin='https://automesh.online';
// Only the isolated test transport changes to loopback HTTP. Production uses
// https.request with the exact node CA and normal certificate verification.
const loopbackRequest=(url,options,callback)=>{assert.equal(new URL(url).hostname,'127.0.0.1');assert.ok(options.ca);return request(url.replace('https:','http:'),options,callback);};
test('LAN readiness accepts a real V2 node and its dual-signed key transition',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'automesh-lan-pq-')),secretProtector=protector();let node;
 try{
  const keys=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  await writeFile(join(dir,'courier-key.json'),JSON.stringify(await sealSecret({publicKey:Buffer.from(await webcrypto.subtle.exportKey('raw',keys.publicKey)).toString('hex'),privateKey:Buffer.from(await webcrypto.subtle.exportKey('pkcs8',keys.privateKey)).toString('base64')},COURIER_PURPOSE,secretProtector)));
  const hosts=['127.0.0.1:0'];node=await createHomeNode({directory:dir,hosts,origins:[origin],adminToken:'a'.repeat(64),testHttp:true,secretProtector});
  const server=node.createPublicServer();server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;hosts.push('127.0.0.1:'+port);
  const body=await(await fetch(`http://127.0.0.1:${port}/node/info`,{headers:{Origin:origin}})).text();assert.ok(Buffer.byteLength(body)>4096);assert.ok(Buffer.byteLength(body)<MAX_NODE_INFO_BYTES);assert.equal(JSON.parse(body).identityVersion,2);assert.ok(JSON.parse(body).identityTransition);
  assert.equal(await probeNodeInfo('127.0.0.1',{port,allowedOrigins:[origin]},'fixture-ca',{request:loopbackRequest}),true);
 }finally{await node?.close();await rm(dir,{recursive:true,force:true});}
});
test('oversized, truncated, stalled, denied and malformed readiness responses fail promptly',async()=>{
 const server=createServer((req,res)=>{
  const kind=req.headers['x-fixture'];res.setHeader('Access-Control-Allow-Origin',origin);
  if(kind==='large'){res.end(JSON.stringify({protocol:'automesh-node-v1',padding:'x'.repeat(MAX_NODE_INFO_BYTES)}));return;}
  if(kind==='truncated'){res.writeHead(200,{'Content-Length':500});res.write('{"protocol":');setImmediate(()=>res.destroy());return;}
  if(kind==='stalled'){res.writeHead(200);res.write('{');return;}
  if(kind==='denied')res.statusCode=403;
  if(kind==='origin')res.setHeader('Access-Control-Allow-Origin','https://other.invalid');
  res.end(kind==='malformed'?'{':JSON.stringify({protocol:kind==='protocol'?'wrong':'automesh-node-v1'}));
 });server.listen(0,'127.0.0.1');await once(server,'listening');
 try{for(const kind of ['large','truncated','stalled','denied','origin','malformed','protocol']){
  const started=Date.now();assert.equal(await probeNodeInfo('127.0.0.1',{port:server.address().port,allowedOrigins:[origin]},'fixture-ca',{timeoutMs:250,request:(url,options,cb)=>loopbackRequest(url,{...options,headers:{...options.headers,'x-fixture':kind}},cb)}),false,kind);assert.ok(Date.now()-started<1500,kind+' did not settle');
 }}finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
