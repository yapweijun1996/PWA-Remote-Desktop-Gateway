import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { Registry, PAIRING_TTL_MS, PAIRING_MAX_ATTEMPTS } from './registry.mjs';
import { Relay, HEARTBEAT_STALE_MS } from './relay.mjs';
import { channelPair } from './channel.mjs';

const tick = () => new Promise(r => setTimeout(r, 5));
function world() {
  let now = 1_000_000; const clock = () => now;
  const registry = new Registry({ clock }), relay = new Relay({ registry, clock });
  return { registry, relay, advance: ms => { now += ms; } };
}
function pair(registry, subject, label = 'Mac') {
  const keys = generateKeyPairSync('ed25519');
  const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
  const { code } = registry.issuePairingCode({ subject, label, targetOS: 'macos' });
  const { deviceId } = registry.redeemPairingCode({ code, publicKeyPem, source: label + subject });
  return { deviceId, privateKey: keys.privateKey, code };
}
async function connectAgent(relay, { deviceId, privateKey }, inbox = []) {
  const [agentSide, serverSide] = channelPair();
  relay.attachAgent(serverSide);
  agentSide.onMessage(m => {
    if (m.type === 'challenge') agentSide.send({ type: 'proof', signature: sign(null, Buffer.from(m.nonce), privateKey).toString('base64') });
    else inbox.push(m);
  });
  agentSide.send({ type: 'hello', deviceId });
  await tick(); await tick();
  return { agentSide, inbox };
}
async function controller(relay, subject, deviceId) {
  const [browser, serverSide] = channelPair(); const frames = [];
  browser.onMessage(m => frames.push(m));
  const result = relay.attachController({ subject, deviceId, channel: serverSide });
  await tick(); return { browser, frames, result };
}

test('Pairing code is single use, hashed at rest, expiring, subject-bound and rate limited', () => {
  const { registry, advance } = world();
  const keys = generateKeyPairSync('ed25519'), pem = keys.publicKey.export({ type: 'spki', format: 'pem' });
  const { code } = registry.issuePairingCode({ subject: 'a@x', label: 'Mac', targetOS: 'macos' });
  assert.ok(code.length >= 8);
  assert.ok(![...registry.codes.keys()].includes(code), 'code is stored hashed');
  registry.redeemPairingCode({ code, publicKeyPem: pem });
  assert.throws(() => registry.redeemPairingCode({ code, publicKeyPem: pem }), /PAIRING_INVALID/, 'reuse refused');
  const { code: c2 } = registry.issuePairingCode({ subject: 'a@x', label: 'Mac', targetOS: 'macos' });
  advance(PAIRING_TTL_MS + 1);
  assert.throws(() => registry.redeemPairingCode({ code: c2, publicKeyPem: pem, source: 's2' }), /PAIRING_INVALID/, 'expired refused');
  for (let i = 0; i < PAIRING_MAX_ATTEMPTS; i++) assert.throws(() => registry.redeemPairingCode({ code: 'WRONG' + i, publicKeyPem: pem, source: 'bad' }), /PAIRING_INVALID|RATE/);
  assert.throws(() => registry.redeemPairingCode({ code: 'x', publicKeyPem: pem, source: 'bad' }), /PAIRING_RATE_LIMITED/);
  assert.throws(() => registry.issuePairingCode({ subject: '', label: 'x', targetOS: 'macos' }), /SUBJECT_REQUIRED/);
});

test('Status is UNKNOWN until a verified channel and heartbeat exist, then ONLINE, then OFFLINE when stale', async () => {
  const { registry, relay, advance } = world(); const dev = pair(registry, 'a@x');
  assert.equal(relay.status(dev.deviceId), 'UNKNOWN');
  await connectAgent(relay, dev);
  assert.equal(relay.status(dev.deviceId), 'ONLINE');
  advance(HEARTBEAT_STALE_MS + 1);
  assert.equal(relay.status(dev.deviceId), 'OFFLINE');
});

test('Agent with a wrong key or unknown device is refused and never becomes ONLINE', async () => {
  const { registry, relay } = world(); const dev = pair(registry, 'a@x');
  const wrong = generateKeyPairSync('ed25519');
  const [agentSide, serverSide] = channelPair(); relay.attachAgent(serverSide);
  agentSide.onMessage(m => { if (m.type === 'challenge') agentSide.send({ type: 'proof', signature: sign(null, Buffer.from(m.nonce), wrong.privateKey).toString('base64') }); });
  agentSide.send({ type: 'hello', deviceId: dev.deviceId }); await tick(); await tick();
  assert.equal(agentSide.closed, true); assert.equal(relay.status(dev.deviceId), 'UNKNOWN');
  const other = generateKeyPairSync('ed25519');
  const [a2, s2] = channelPair(); relay.attachAgent(s2);
  a2.onMessage(m => { if (m.type === 'challenge') a2.send({ type: 'proof', signature: sign(null, Buffer.from(m.nonce), other.privateKey).toString('base64') }); });
  a2.send({ type: 'hello', deviceId: 'dev_nope' }); await tick(); await tick();
  assert.equal(a2.closed, true);
});

test('Controller authorization: no subject, foreign user and unknown ID get fixed codes; unavailable devices are refused', async () => {
  const { registry, relay } = world(); const dev = pair(registry, 'a@x');
  assert.equal((await controller(relay, '', dev.deviceId)).result, 'UNAUTHENTICATED');
  assert.equal((await controller(relay, 'b@x', dev.deviceId)).result, 'DEVICE_NOT_FOUND');
  assert.equal((await controller(relay, 'a@x', 'dev_unknown')).result, 'DEVICE_NOT_FOUND');
  assert.equal((await controller(relay, 'a@x', dev.deviceId)).result, 'DEVICE_UNAVAILABLE', 'registered but not connected');
  assert.deepEqual(registry.listFor('b@x'), [], 'enumeration shows nothing to another user');
});

test('Concurrent devices are isolated: input and frames never cross', async () => {
  const { registry, relay } = world(); const d1 = pair(registry, 'a@x', 'Mac1'), d2 = pair(registry, 'a@x', 'Mac2');
  const a1 = await connectAgent(relay, d1), a2 = await connectAgent(relay, d2);
  const c1 = await controller(relay, 'a@x', d1.deviceId), c2 = await controller(relay, 'a@x', d2.deviceId);
  assert.equal(c1.result, 'OK'); assert.equal(c2.result, 'OK');
  c1.browser.send({ k: 'one' }); c2.browser.send({ k: 'two' }); await tick();
  assert.deepEqual(a1.inbox.filter(m => m.type === 'input').map(m => m.payload.k), ['one']);
  assert.deepEqual(a2.inbox.filter(m => m.type === 'input').map(m => m.payload.k), ['two']);
  a1.agentSide.send({ type: 'frame', payload: 'f1' }); a2.agentSide.send({ type: 'frame', payload: 'f2' }); await tick();
  assert.deepEqual(c1.frames.map(m => m.payload), ['f1']); assert.deepEqual(c2.frames.map(m => m.payload), ['f2']);
});

test('Second controller on one device is refused (default one controller)', async () => {
  const { registry, relay } = world(); const d = pair(registry, 'a@x'); await connectAgent(relay, d);
  assert.equal((await controller(relay, 'a@x', d.deviceId)).result, 'OK');
  assert.equal((await controller(relay, 'a@x', d.deviceId)).result, 'DEVICE_BUSY');
});

test('Revoke closes the agent and live sessions at once and refuses reconnects; a foreign user cannot revoke', async () => {
  const { registry, relay } = world(); const d = pair(registry, 'a@x'); const a = await connectAgent(relay, d);
  const c = await controller(relay, 'a@x', d.deviceId);
  assert.throws(() => relay.revoke('b@x', d.deviceId), /DEVICE_NOT_FOUND/);
  relay.revoke('a@x', d.deviceId); await tick();
  assert.equal(a.agentSide.closed, true); assert.equal(c.browser.closed, true);
  assert.equal(relay.status(d.deviceId), 'UNKNOWN');
  const again = await connectAgent(relay, d); assert.equal(again.agentSide.closed, true);
  assert.equal((await controller(relay, 'a@x', d.deviceId)).result, 'DEVICE_NOT_FOUND');
});

test('Agent disconnect closes controllers; reconnect does not replay queued input', async () => {
  const { registry, relay } = world(); const d = pair(registry, 'a@x'); const first = await connectAgent(relay, d);
  const c = await controller(relay, 'a@x', d.deviceId);
  first.agentSide.close(); await tick();
  assert.equal(c.browser.closed, true);
  assert.throws(() => c.browser.send({ k: 'late' }), /CHANNEL_CLOSED/);
  const second = await connectAgent(relay, d); await tick();
  assert.deepEqual(second.inbox.filter(m => m.type === 'input'), [], 'nothing replayed to the new connection');
});

test('A newer verified agent connection replaces the old one (cloned-credential signal is the replaced channel closing)', async () => {
  const { registry, relay } = world(); const d = pair(registry, 'a@x');
  const first = await connectAgent(relay, d); const second = await connectAgent(relay, d);
  assert.equal(first.agentSide.closed, true); assert.equal(second.agentSide.closed, false); assert.equal(relay.status(d.deviceId), 'ONLINE');
});

test('Oversized controller frames close the session', async () => {
  const { registry, relay } = world(); const d = pair(registry, 'a@x'); await connectAgent(relay, d);
  const c = await controller(relay, 'a@x', d.deviceId);
  c.browser.send({ blob: 'x'.repeat(300 * 1024) }); await tick();
  assert.equal(c.browser.closed, true);
});
