'use strict';
const { createPublicKey, verify } = require('crypto');
const { performance } = require('perf_hooks');
const PUBLIC_KEY = 'I73M/RXqL3Qd9B9/sCScFrDsouUAfLX5wQYsrHC5nEQ=';
function createVerifier({ publicKey = PUBLIC_KEY, wall = Date.now, monotonic = () => performance.now() } = {}) {
  const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicKey, 'base64')]), format: 'der', type: 'spki' });
  // The proof's iat/exp are the SERVER's clock. A PC clock that is off must not reject a fresh proof (sign-in loop fixed in 1.3.2):
  // the 15 minutes run on the monotonic clock, and the wall clock is only compared after correcting it by the offset to the server.
  let lease = null, deadline = 0, offset = 0;
  function clear() { lease = null; deadline = 0; offset = 0; }
  function accept(token, app, device) {
    try {
      if (typeof token !== 'string' || token.length > 4000) return false;
      const parts = token.split('.');
      if (parts.length !== 2 || !parts.every(p => /^[\w-]+$/.test(p))) return false;
      if (!verify(null, Buffer.from(parts[0]), key, Buffer.from(parts[1], 'base64url'))) return false;
      const c = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
      if (c.typ !== 'woof-session-v1' || c.app !== app || c.device !== device || !Number.isSafeInteger(c.sub) || c.sub <= 0 ||
          !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) || c.exp - c.iat !== 900) return false;
      // In-memory only: restarting the app requires a fresh online check. Changing the system clock cannot extend a running session.
      lease = c; offset = c.iat * 1000 - wall(); deadline = monotonic() + 900000; return true;
    } catch { return false; }
  }
  function claims() { if (!lease || monotonic() >= deadline || wall() + offset >= lease.exp * 1000) { clear(); return null; } return lease; }
  return { accept, claims, clear, remaining: () => claims() ? Math.max(0, Math.min(deadline - monotonic(), lease.exp * 1000 - (wall() + offset))) : 0 };
}
module.exports = { createVerifier };
