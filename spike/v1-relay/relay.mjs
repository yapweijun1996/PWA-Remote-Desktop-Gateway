import { randomBytes } from 'node:crypto';

export const HEARTBEAT_STALE_MS = 30_000;
export const MAX_FRAME_BYTES = 256 * 1024;

/**
 * Central relay: one authenticated Agent connection per device, controllers routed by Device ID only.
 * Agents authenticate by signing a server nonce; the browser side authenticates by subject (from a verified Access JWT, supplied by the caller).
 * Frames are opaque to the relay except for a size cap; nothing is logged or stored.
 */
export class Relay {
  constructor({ registry, clock = Date.now, maxControllersPerDevice = 1 }) {
    this.registry = registry; this.clock = clock; this.maxControllers = maxControllersPerDevice;
    this.agents = new Map();       // deviceId -> { channel }
    this.sessions = new Map();     // deviceId -> Set<controllerChannel>
  }
  /** Agent-initiated channel. Handshake: hello{deviceId} -> challenge{nonce} -> proof{signature}. */
  attachAgent(channel) {
    let state = 'HELLO', deviceId = null, nonce = null;
    const timer = setTimeout(() => { if (state !== 'READY') channel.close(); }, 5000); timer.unref?.();
    channel.onMessage(msg => {
      if (state === 'HELLO' && msg?.type === 'hello' && typeof msg.deviceId === 'string') {
        deviceId = msg.deviceId; nonce = randomBytes(24).toString('base64'); state = 'PROOF';
        channel.send({ type: 'challenge', nonce }); return;
      }
      if (state === 'PROOF' && msg?.type === 'proof') {
        if (!this.registry.verifySignature(deviceId, nonce, String(msg.signature ?? ''))) { channel.close(); return; }
        const previous = this.agents.get(deviceId);
        if (previous) previous.channel.close();   // a newer verified connection replaces the old one; queued input is never replayed
        this.agents.set(deviceId, { channel }); state = 'READY'; clearTimeout(timer);
        this.registry.get(deviceId).lastHeartbeatAt = this.clock();
        channel.send({ type: 'ready' }); return;
      }
      if (state !== 'READY') { channel.close(); return; }
      if (msg?.type === 'heartbeat') { const d = this.registry.get(deviceId); if (d && !d.revokedAt) d.lastHeartbeatAt = this.clock(); return; }
      this.#fromAgent(deviceId, msg);
    });
    channel.onClose(() => {
      clearTimeout(timer);
      if (deviceId && this.agents.get(deviceId)?.channel === channel) { this.agents.delete(deviceId); this.#closeControllers(deviceId); }
    });
  }
  /** Status derived server-side. Never ONLINE without a live verified channel and a fresh heartbeat. */
  status(deviceId) {
    const d = this.registry.get(deviceId);
    if (!d || d.revokedAt) return 'UNKNOWN';
    if (!this.agents.has(deviceId) || d.lastHeartbeatAt === null) return d.lastHeartbeatAt === null ? 'UNKNOWN' : 'OFFLINE';
    return this.clock() - d.lastHeartbeatAt <= HEARTBEAT_STALE_MS ? 'ONLINE' : 'OFFLINE';
  }
  /** Controller side. `subject` must come from a verified Access JWT; the Device ID is only a locator. Returns a fixed error code or 'OK'. */
  attachController({ subject, deviceId, channel }) {
    if (!subject) { channel.close(); return 'UNAUTHENTICATED'; }
    if (!this.registry.mayUse(subject, deviceId)) { channel.close(); return 'DEVICE_NOT_FOUND'; }   // same code for foreign and missing
    if (this.status(deviceId) !== 'ONLINE') { channel.close(); return 'DEVICE_UNAVAILABLE'; }
    const set = this.sessions.get(deviceId) ?? new Set();
    if (set.size >= this.maxControllers) { channel.close(); return 'DEVICE_BUSY'; }
    set.add(channel); this.sessions.set(deviceId, set);
    channel.onMessage(msg => {
      if (JSON.stringify(msg).length > MAX_FRAME_BYTES) { channel.close(); return; }
      const agent = this.agents.get(deviceId);
      if (!agent || !this.registry.mayUse(subject, deviceId)) { channel.close(); return; }   // re-check on every frame; no queueing
      agent.channel.send({ type: 'input', payload: msg });
    });
    channel.onClose(() => { set.delete(channel); });
    return 'OK';
  }
  #fromAgent(deviceId, msg) {
    if (msg?.type !== 'frame') return;
    for (const c of this.sessions.get(deviceId) ?? []) { try { c.send({ type: 'frame', payload: msg.payload }); } catch { /* controller gone */ } }
  }
  #closeControllers(deviceId) {
    for (const c of [...(this.sessions.get(deviceId) ?? [])]) c.close();
    this.sessions.delete(deviceId);
  }
  /** Revoke: close the agent and every live session at once, refuse reconnects. */
  revoke(subject, deviceId) {
    this.registry.revoke(subject, deviceId);
    this.agents.get(deviceId)?.channel.close();
    this.#closeControllers(deviceId);
  }
}
