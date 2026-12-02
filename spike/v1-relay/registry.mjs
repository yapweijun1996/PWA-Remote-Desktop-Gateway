import { createHash, randomBytes, randomUUID, createPublicKey, verify } from 'node:crypto';

export const PAIRING_TTL_MS = 10 * 60 * 1000;
export const PAIRING_MAX_ATTEMPTS = 5;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no look-alike characters

/** Device records and pairing codes. Server-owned: browser input never supplies host, port or protocol. */
export class Registry {
  constructor({ clock = Date.now } = {}) {
    this.clock = clock; this.devices = new Map(); this.codes = new Map(); this.attempts = new Map();
  }
  /** Add Device mints a code only; it never accepts an address. Stored hashed, bound to the signed-in subject. */
  issuePairingCode({ subject, label, targetOS }) {
    if (!subject) throw new Error('SUBJECT_REQUIRED');
    const bytes = randomBytes(10);
    const code = Array.from(bytes, b => ALPHABET[b % ALPHABET.length]).join('');
    this.codes.set(hash(code), { subject, label: String(label ?? '').slice(0, 80), targetOS, expiresAt: this.clock() + PAIRING_TTL_MS, used: false });
    return { code, expiresAt: this.clock() + PAIRING_TTL_MS };
  }
  /** The agent sends the code with a locally generated public key (PEM/SPKI). Single use. */
  redeemPairingCode({ code, publicKeyPem, source = 'unknown' }) {
    const tries = (this.attempts.get(source) ?? 0) + 1; this.attempts.set(source, tries);
    if (tries > PAIRING_MAX_ATTEMPTS) throw new Error('PAIRING_RATE_LIMITED');
    const entry = this.codes.get(hash(String(code ?? '')));
    if (!entry || entry.used || entry.expiresAt < this.clock()) throw new Error('PAIRING_INVALID');   // one fixed error for all cases
    try { createPublicKey(publicKeyPem); } catch { throw new Error('PUBLIC_KEY_INVALID'); }
    entry.used = true;
    const device = { id: 'dev_' + randomUUID(), label: entry.label, targetOS: entry.targetOS, ownerSubject: entry.subject,
      allowedUsers: new Set([entry.subject]), publicKeyPem, status: 'UNKNOWN', createdAt: this.clock(), revokedAt: null, lastHeartbeatAt: null };
    this.devices.set(device.id, device);
    return { deviceId: device.id };
  }
  get(deviceId) { return this.devices.get(deviceId) ?? null; }
  /** A user sees only devices they may use. Revoked devices are not listed. */
  listFor(subject) { return [...this.devices.values()].filter(d => !d.revokedAt && d.allowedUsers.has(subject)); }
  mayUse(subject, deviceId) { const d = this.devices.get(deviceId); return !!d && !d.revokedAt && d.allowedUsers.has(subject); }
  revoke(subject, deviceId) {
    const d = this.devices.get(deviceId);
    if (!d || d.ownerSubject !== subject) throw new Error('DEVICE_NOT_FOUND');   // same error for foreign and missing IDs
    d.revokedAt = this.clock(); d.status = 'UNKNOWN'; return true;
  }
  verifySignature(deviceId, nonce, signatureB64) {
    const d = this.devices.get(deviceId);
    if (!d || d.revokedAt) return false;
    try { return verify(null, Buffer.from(nonce), createPublicKey(d.publicKeyPem), Buffer.from(signatureB64, 'base64')); } catch { return false; }
  }
}
