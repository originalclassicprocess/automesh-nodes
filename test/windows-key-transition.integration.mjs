import{test}from'node:test';import assert from'node:assert/strict';
import{mkdtemp,readFile,writeFile,rm}from'node:fs/promises';import{tmpdir}from'node:os';import{join}from'node:path';import{webcrypto}from'node:crypto';
import{windowsSecretProtector}from'../adapters/windows/secrets.js';
import{Courier}from'../packages/runtime/src/courier.js';
import{sealSecret,openSecret,COURIER_PURPOSE}from'../packages/runtime/src/secrets.js';
// Run after the parallel suite, not concurrently with archive/PowerShell tests.
// Keep the real production helper and its existing 15-second deadline intact.
test('full node transition fits and round-trips through real Windows DPAPI',{skip:process.platform!=='win32'},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'automesh-key-dpapi-')),protection=windowsSecretProtector();let courier;
  try{
    const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
    const old={publicKey:Buffer.from(await webcrypto.subtle.exportKey('raw',pair.publicKey)).toString('hex'),privateKey:Buffer.from(await webcrypto.subtle.exportKey('pkcs8',pair.privateKey)).toString('base64')};
    await writeFile(join(dir,'courier-key.json'),JSON.stringify(await sealSecret(old,COURIER_PURPOSE,protection)));
    courier=await new Courier(dir,{nodeId:'c'.repeat(32),secretProtector:protection,maxBytes:64*1024*1024}).initialize();
    const text=await readFile(join(dir,'courier-key.json'),'utf8'),encrypted=JSON.parse(text);
    assert.ok(Buffer.byteLength(text)<16384);assert.ok(encrypted.ciphertext.length<=24000);
    const restored=await openSecret(encrypted,COURIER_PURPOSE,protection);assert.equal(restored.version,2);assert.equal(restored.publicKey,courier.publicKey);
    await courier.close();const address=courier.address;
    courier=await new Courier(dir,{nodeId:'c'.repeat(32),secretProtector:protection,maxBytes:64*1024*1024}).initialize();assert.equal(courier.address,address);
  }finally{await courier?.close();await rm(dir,{recursive:true,force:true});}
});
