import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { request as httpsRequest } from 'node:https';
import WebSocket from 'ws';
import { validateNodeConfig } from './runner.js';

// V2 includes the hybrid public key and, after rotation, both transition proofs.
// Keep a byte limit and a total deadline; do not truncate valid PQ identities.
export const MAX_NODE_INFO_BYTES = 64 * 1024;
export function probeNodeInfo(host, config, ca, { request = httpsRequest, timeoutMs = 3500 } = {}) {
  return new Promise(resolve => {
    let settled = false, size = 0, chunks = [], req;
    const finish = value => {
      if (settled) return;
      settled = true; clearTimeout(timer); chunks = [];
      if (!value) req?.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      req = request(`https://${host}:${config.port}/node/info`, { ca, headers: { Origin: config.allowedOrigins[0] }, timeout: timeoutMs }, response => {
        response.on('aborted', () => finish(false)); response.on('error', () => finish(false));
        if (response.statusCode !== 200 || response.headers['access-control-allow-origin'] !== config.allowedOrigins[0]) { finish(false); return; }
        response.on('data', chunk => {
          if (settled) return;
          const bytes = Buffer.from(chunk); size += bytes.length;
          if (size > MAX_NODE_INFO_BYTES) { finish(false); return; }
          chunks.push(bytes);
        });
        response.on('end', () => {
          if (settled) return;
          try { finish(JSON.parse(Buffer.concat(chunks).toString('utf8')).protocol === 'automesh-node-v1'); }
          catch { finish(false); }
        });
        response.on('close', () => { if (!response.complete) finish(false); });
      });
      req.on('timeout', () => finish(false)); req.on('error', () => finish(false)); req.end();
    } catch { finish(false); }
  });
}

// Diagnostics trust only this node's exported CA, not an arbitrary certificate
// and never rejectUnauthorized:false. No secrets, pairing codes or IDs in output.
export async function checkLan(config, configFile, { localOnly = false } = {}) {
  try { validateNodeConfig(localOnly ? { ...config, networkMode: 'automatic', lanAddress: '', lanAddresses: [] } : config); }
  catch { return { error: 'address_or_config_changed' }; }
  let ca;
  try {
    const bytes = await readFile(config.caFile || join(dirname(configFile), 'node-ca.cer'));
    ca = `-----BEGIN CERTIFICATE-----\n${bytes.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  } catch { return { error: 'certificate_missing' }; }
  const origin = config.allowedOrigins[0];
  const result = { loopback: false, lanHttps: false, signaling: config.signalingEnabled === false ? 'disabled' : localOnly ? 'not_checked' : false };
  const addresses = localOnly ? [] : config.lanAddresses ?? [config.lanAddress];
  const checks = await Promise.all(['127.0.0.1', ...addresses].map(host => probeNodeInfo(host, config, ca)));
  result.loopback = checks[0];
  result.addresses = addresses.map((address, i) => ({ address, https: checks[i + 1] }));
  result.lanHttps = addresses.length > 0 && checks.slice(1).every(Boolean);
  if (!localOnly && result.signaling !== 'disabled') result.signaling = await new Promise(resolve => {
    const socket = new WebSocket(`wss://${config.lanAddress || '127.0.0.1'}:${config.port}/signal`, { ca, origin, handshakeTimeout: 3000 });
    const finish = value => { clearTimeout(timer); socket.terminate(); resolve(value); };
    const timer = setTimeout(() => finish(false), 3500);
    socket.on('error', () => finish(false));
    socket.on('open', () => socket.send(JSON.stringify({ type: 'probe' })));
    socket.on('message', data => {
      try { const message = JSON.parse(data); finish(message.type === 'probe_result' && message.protocol === 'mesh-signaling-v1'); }
      catch { finish(false); }
    });
  });
  return result;
}
