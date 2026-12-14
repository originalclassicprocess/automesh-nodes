import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, webcrypto, randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { NodeAuth } from '../packages/runtime/src/auth.js';
import { sourceTokenBucket } from '../packages/runtime/src/limits.js';
import { createSignalingServer } from '../packages/runtime/src/signaling.js';
import { nodeProofBytes, registrationProofBytes, accountIdFromPublicKey } from '../packages/protocol/src/index.js';
import { createPqNodeIdentity } from '../packages/runtime/src/pq-identity.js';
import { INTRODUCTION_PROTOCOL } from '../packages/protocol/src/introduction.js';
import { identity } from './fixtures.mjs';
import { protector, job } from './fixtures.mjs';
import { Courier } from '../packages/runtime/src/courier.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sockets = [], servers = [];
afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  for (const server of servers.splice(0)) await new Promise(resolve => server.close(resolve));
});
async function server(options = {}) {
  const value = createSignalingServer({ port: 0, ...options }); servers.push(value);
  await once(value, 'listening'); return value;
}
async function socket(server, localAddress = '127.0.0.1') {
  const host=localAddress==='::1'?'[::1]':'127.0.0.1';
  const ws = new WebSocket(`ws://${host}:${server.address().port}`, { localAddress });
  sockets.push(ws); ws.on('error', () => {}); await once(ws, 'open'); return ws;
}
function receive(ws, predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off('message', listener); reject(Error('response_timeout')); }, 2000);
    const listener = raw => { const msg = JSON.parse(raw); if (predicate(msg)) { clearTimeout(timer); ws.off('message', listener); resolve(msg); } };
    ws.on('message', listener);
  });
}
function call(ws, frame, predicate) { const result = receive(ws, predicate); ws.send(JSON.stringify(frame)); return result; }
async function register(ws, who) {
  const challenge = await call(ws, { type: 'register', address: who.address }, m => m.type === 'register_challenge');
  const signature = who.sign ? await who.sign(registrationProofBytes(who.address, challenge.challenge)) :
    await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, who.keys.privateKey, registrationProofBytes(who.address, challenge.challenge));
  return call(ws, { type: 'register_proof', address: who.address, publicKey: who.publicKey,
    signature: Buffer.from(signature).toString('hex') }, m => m.type === 'registered');
}
async function proof(auth, who, body = Buffer.from('{}'), path = '/mailbox/status') {
  const digest = createHash('sha256').update(body).digest('hex');
  const { challenge } = auth.issue({ address: who.address, method: 'POST', path, digest });
  const signature = await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, who.keys.privateKey,
    nodeProofBytes(auth.nodeId, who.address, challenge, 'POST', path, digest));
  return { address: who.address, publicKey: who.publicKey, challenge, signature: Buffer.from(signature).toString('hex') };
}

test('anonymous challenge issuance cannot exhaust storage or invalidate an existing valid proof', async () => {
  const auth = new NodeAuth('a'.repeat(32)), who = await identity(), body = Buffer.from('{}');
  const valid = await proof(auth, who, body);
  for (let i = 0; i < 10_000; i++) auth.issue({ address: who.address, method: 'POST', path: '/mailbox/status', digest: 'a'.repeat(64) });
  assert.equal(auth.spent.size, 0); assert.equal(auth.verifying.size, 0);
  assert.equal(valid.challenge.length, 64);
  assert.equal((await auth.verify(valid, 'POST', '/mailbox/status', body)).address, who.address);
  await assert.rejects(auth.verify(valid, 'POST', '/mailbox/status', body), /unauthorized/);
});

test('stateless proofs bind the node, body, account and path and reject expiry and concurrent replay', async () => {
  let time = Date.now(); const auth = new NodeAuth('a'.repeat(32), () => time), who = await identity(), other = await identity();
  const body = Buffer.from('{}'), valid = await proof(auth, who, body);
  for (const args of [[valid, 'POST', '/mailbox/status', Buffer.from('{"x":1}')],
    [valid, 'POST', '/mailbox/list', body], [{ ...valid, address: other.address }, 'POST', '/mailbox/status', body],
    [{ ...valid, challenge: 'f'.repeat(64) }, 'POST', '/mailbox/status', body]])
    await assert.rejects(auth.verify(...args), /unauthorized/);
  await assert.rejects(new NodeAuth(auth.nodeId).verify(valid, 'POST', '/mailbox/status', body), /unauthorized/);
  const attempts = await Promise.allSettled([auth.verify(valid, 'POST', '/mailbox/status', body), auth.verify(valid, 'POST', '/mailbox/status', body)]);
  assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1);
  const expired = await proof(auth, who); time += 30_001;
  await assert.rejects(auth.verify(expired, 'POST', '/mailbox/status', body), /unauthorized/);
});

test('invalid signatures do not occupy replay storage; valid cache markers never get evicted early', async () => {
  const auth = new NodeAuth('a'.repeat(32)), who = await identity(), body = Buffer.from('{}');
  const valid = await proof(auth, who), damaged = { ...valid, signature: '0'.repeat(valid.signature.length) };
  await assert.rejects(auth.verify(damaged, 'POST', '/mailbox/status', body), /unauthorized/);
  assert.equal(auth.spent.size, 0); assert.equal(auth.verifying.size, 0);
  for (let i = 0; i < 4096; i++) auth.spent.set(String(i), Date.now() + 30_000);
  await assert.rejects(auth.verify(valid, 'POST', '/mailbox/status', body), /rate_limit/);
  assert.equal(auth.spent.size, 4096); assert.equal(auth.verifying.size, 0);
});

test('source rate budgets isolate independent sockets and replenish without trusting forwarding headers', () => {
  let time = 0; const allow = sourceTokenBucket(10, 2, () => time, 4);
  assert.equal(allow('socket-A'), true); assert.equal(allow('socket-A'), true); assert.equal(allow('socket-A'), false);
  assert.equal(allow('socket-B'), true); time += 100; assert.equal(allow('socket-A'), true);
});

test('a private relay retries fairly beyond one batch and stops after every signed job is terminal', async t => {
  const directory = await mkdtemp(join(tmpdir(),'automesh-private-queue-'));
  const courier = await new Courier(directory,{maxBytes:64*1024*1024,secretProtector:protector(),lanEnabled:true}).initialize();
  try {
    const [sender,recipient] = await Promise.all([identity(),identity()]);
    for(let i=0;i<24;i++)await courier.put(sender.address,await job(courier.address,sender,recipient));
    const route = {name:'lan',ready:true,privatePresence:true,watched:new Set(),online:new Set(),lastSent:new Map()};
    courier.routes.set('lan',route);
    const seen = new Set(); courier.send = (_route,message) => {if(message.type==='courier_delivery')seen.add(message.job.body.id);return true;};
    let time = Date.now(); t.mock.method(Date,'now',()=>time);
    for(let i=0;i<8;i++){await courier.flush();time+=3000;}
    assert.equal(seen.size,24);
    for(const record of courier.box.records.values())record.status='acknowledged';
    seen.clear(); await courier.flush(); assert.equal(seen.size,0);
  } finally {await courier.close();await rm(directory,{recursive:true,force:true});}
});

test('idle sockets do not spend authenticated capacity and a fresh source can enter a full pending pool', async () => {
  // macOS does not provision additional 127/8 aliases. Exercise two real
  // independent socket sources using IPv4 and IPv6 loopback on every OS.
  const srv = await server({ host:'::', maxConnections: 2, maxPendingConnections: 2, maxPendingPerSource: 2 });
  const first = await socket(srv), second = await socket(srv), closed = once(first, 'close');
  const newcomer = await socket(srv, '::1'); await closed;
  const who = await identity(); await register(newcomer, who);
  assert.equal(newcomer.readyState, WebSocket.OPEN); assert.equal(second.readyState, WebSocket.OPEN);
  const another = await socket(srv); await register(another, await identity());
  assert.equal(newcomer.readyState, WebSocket.OPEN);
});

test('per-source pending quota refuses an idle flood while preserving registered sessions and other sources', async () => {
  const srv = await server({ host:'::', maxConnections: 3, maxPendingPerSource: 1 });
  const good = await socket(srv, '::1'); await register(good, await identity());
  await socket(srv);
  const blocked = new WebSocket(`ws://127.0.0.1:${srv.address().port}`, { headers: { 'X-Forwarded-For': '203.0.113.8' } });
  sockets.push(blocked); blocked.on('error', () => {}); const [, response] = await once(blocked, 'unexpected-response');
  assert.equal(response.statusCode, 401); response.destroy(); blocked.terminate();
  const next = await socket(srv, '::1'); await register(next, await identity());
  assert.equal(good.readyState, WebSocket.OPEN);
});

test('V2 presence requires owner permission; reconnect and revoke do not expose presence to a stranger', async () => {
  const srv = await server(), pq = await createPqNodeIdentity(randomBytes(32));
  try {
    const owner = { address: await accountIdFromPublicKey(pq.publicKey), publicKey: Buffer.from(pq.publicKey).toString('hex'), sign: bytes => pq.sign(bytes) };
    const visitor = await identity(), a = await socket(srv), b = await socket(srv);
    await register(a, visitor); assert.equal((await register(b, owner)).presenceProtocol, 'automesh-private-presence-v1');
    const seen = []; a.on('message', raw => seen.push(JSON.parse(raw)));
    a.send(JSON.stringify({ type: 'watch_peer', to: owner.address }));
    await call(a, { type: 'barrier' }, m => m.type === 'error');
    assert.equal(seen.some(m => m.type === 'peer_online'), false);
    const online = receive(a, m => m.type === 'peer_online'); b.send(JSON.stringify({ type: 'presence_allow', to: visitor.address })); await online;
    b.send(JSON.stringify({ type: 'presence_revoke', to: visitor.address })); await call(b, { type: 'barrier' }, m => m.type === 'error');
    seen.length = 0; const closed = once(b, 'close'); b.close(); await closed;
    await call(a, { type: 'barrier' }, m => m.type === 'error'); assert.equal(seen.some(m => m.type === 'peer_offline'), false);
    const back = await socket(srv); await register(back, owner); await call(a, { type: 'barrier' }, m => m.type === 'error');
    assert.equal(seen.some(m => m.type === 'peer_online'), false);
    const again = receive(a, m => m.type === 'peer_online'); back.send(JSON.stringify({ type: 'presence_allow', to: visitor.address })); await again;
    const offline = receive(a, m => m.type === 'peer_offline'); back.close(); await offline;
  } finally { pq.close(); }
});

test('unapproved signaling and introduction responses do not disclose target online state or forward ICE', async () => {
  const srv = await server(), alice = await identity(), bob = await identity(), missing = await identity();
  const a = await socket(srv), b = await socket(srv); await register(a, alice); await register(b, bob);
  const seen = []; b.on('message', raw => seen.push(JSON.parse(raw)));
  for (const target of [bob.address, missing.address]) {
    const offer = await call(a, { type: 'offer', to: target, attemptId: 'attempt-local', sdp: { type: 'offer', sdp: 'test' } }, m => m.type === 'peer_unavailable');
    assert.equal(offer.address, target);
    const intro = await call(a, { type: 'introduction', protocol: INTRODUCTION_PROTOCOL, kind: 'open', to: target }, m => m.type === 'introduction_accepted');
    assert.deepEqual(intro, { type: 'introduction_accepted', address: target });
  }
  await call(b, { type: 'barrier' }, m => m.type === 'error');
  assert.equal(seen.some(m => m.type === 'offer' || m.type === 'candidate'), false);
  assert.equal(seen.some(m => m.type === 'introduction'), true);
  // Merely requesting a registered address still receives a challenge, just
  // like an offline address: possession must be proven before duplicate error.
  const third = await socket(srv);
  assert.equal((await call(third, { type: 'register', address: bob.address }, m => m.type === 'register_challenge')).address, bob.address);
});
