'use strict';
// Account + plan. The server decides the plan (no DRM, no local unlocks). Login is a device link:
// the app gets a short code, the user approves it on woof-services.stream, the app's poll gets a token.
// The token is stored encrypted with the OS keychain (Electron safeStorage) when available.
const { createTransport } = require('./account-transport');
const { createReporter } = require('./installations');
let installationReporter = null;
const { safeStorage, net } = require('electron');
const { isPlan } = require('./core/plans');

const SITE = process.env.WOOF_SITE || 'https://woof-services.stream';
const lease = require('./session-lease').createVerifier();
let refreshTimer = null, expiryTimer = null, lastState = '';
let updateRequired = false, minimumVersion = null;
let servicesOffline = false, servicesError = null;
// Everything is free: being signed in is all that matters.
// Trusted device: once an account has been verified on this device, the app opens signed in straight away and
// checks the account in the background. Only a clear "no" from the server (token revoked, account gone) signs it
// out — a slow or blocked connection never does. A device that hasn't verified for 30 days must reconnect.
const TRUST_MS = 30 * 24 * 3600_000;
const trusted = () => { const at = store && (store.get('verifiedAt', 0) || store.get('lastOnlineAt', 0)); return !!at && Date.now() - at < TRUST_MS; };
const entitled = () => authenticated();
// A required update always comes first: an outdated version is never treated as signed in.
const authenticated = () => !!getToken() && !updateRequired && (!!lease.claims() || trusted());
function publishState() { const s = session(), key = JSON.stringify([s.signedIn, s.name, s.plan, s.updateRequired, s.minimumVersion, s.offline, s.error]); if (key !== lastState) { lastState = key; emit('auth:state', { status: 'refreshed', ...s }); } }

let store = null;
let deviceId = () => 'unknown';
let osId = () => process.platform;
let version = '0.0.0';
let emit = () => {};
let poll = null;
let loginGeneration = 0;

function init(opts) {
  store = opts.store; deviceId = opts.deviceId; osId = opts.osId; version = opts.version; emit = opts.emit || emit;
  installationReporter?.stop();
  if (refreshTimer) clearInterval(refreshTimer); if (expiryTimer) clearInterval(expiryTimer); lease.clear();
  updateRequired = false; minimumVersion = null; lastState = '';
  servicesOffline = false; servicesError = null;
  refreshTimer = setInterval(() => refresh().catch(() => {}), 60000); refreshTimer.unref();
  expiryTimer = setInterval(publishState, 1000); expiryTimer.unref();
  if (opts.isPackaged) { installationReporter = createReporter({ post, deviceId, osId, version }); installationReporter.start(); }
}

function post(pathname, body, timeout = 12_000) {
  return createTransport({ browserNet: net, version })(new URL(pathname, SITE), body, timeout);
}

// ---------- token storage ----------
function saveToken(token, name) {
  lease.clear();
  let rec;
  if (safeStorage && safeStorage.isEncryptionAvailable()) rec = { enc: safeStorage.encryptString(token).toString('base64'), name };
  else rec = { raw: token, name };
  store.set('session', rec);
}
function getToken() {
  const s = store.get('session');
  if (!s) return null;
  try {
    if (s.enc) return safeStorage.decryptString(Buffer.from(s.enc, 'base64'));
    return s.raw || null;
  } catch { return null; }
}

// ---------- plan ----------
function cachedPlan() {
  if (!authenticated()) return 'free';
  const c = lease.claims();
  return c && isPlan(c.plan) && c.plan !== 'free' ? c.plan : 'lifetime'; // every account gets everything
}

let checking = null;
async function refresh() {
  if (checking) return checking;
  checking = (async () => {
    const token = getToken();
    if (!token) { store.set('plan', 'free'); return session(); }
    try {
      const r = await post('/api/app/license', { token, deviceId: deviceId(), platform: osId(), appVersion: version });
      if (token !== getToken()) return session();
      if(r.status<500){servicesOffline=false;servicesError=null;}
      const b = r.body || {};
      if (r.status === 426) {
        lease.clear(); updateRequired = true;
        minimumVersion = /^\d+\.\d+\.\d+$/.test(b.minimumVersion || '') ? b.minimumVersion : null;
        return session();
      }
      if (r.status === 401 || r.status === 403) { clearSession(); return session(); }
      if (r.status !== 200) throw new Error(r.status >= 500 ? 'Services offline. Your account and settings are kept. Please try again shortly.' : `Account check failed (${r.status})`);
      if (b.signedIn === false) { clearSession(); emit('auth:state', { status: 'signed-out', reason: 'Your login expired. Please log in again.' }); return session(); }
      if (b.signedIn !== true || !lease.accept(b.authLease, 'tweaks', deviceId())) throw new Error('Could not verify this account. Connect to the internet and try again.');
      updateRequired = false; minimumVersion = null;
      servicesOffline = false; servicesError = null;
      if (isPlan(b.plan)) { store.set('plan', b.plan); store.set('planCheckedAt', Date.now()); }
      if (b.name) { const s = store.get('session'); if (s) store.set('session', { ...s, name: b.name }); }
      store.set('lastOnlineAt', Date.now());
      store.set('verifiedAt', Date.now());
      return session();
    } catch (e) {
      // Can't reach the account service right now. A trusted device just keeps working; the check retries every minute.
      servicesOffline = !trusted();
      servicesError = servicesOffline ? 'Can’t reach woof-services.stream to check your account. Check your internet connection — it retries automatically.' : null;
      return { ...session(), offline: servicesOffline, error: servicesError };
    }
  })();
  try { return await checking; } finally { checking = null; publishState(); }
}

function session() {
  const s = store.get('session');
  return { updateRequired, minimumVersion, offline: servicesOffline, error: servicesError, signedIn: authenticated(), entitled: entitled(), purchaseRequired: authenticated() && !entitled(), hasAccount: !!getToken(), offlineRemainingMs: lease.remaining(), name: (s && s.name) || null, plan: cachedPlan(), checkedAt: store.get('planCheckedAt', 0) || null };
}

function clearSession() {
  servicesOffline = false; servicesError = null;
  lease.clear(); updateRequired = false; minimumVersion = null;
  store.delete('session');
  store.delete('verifiedAt');
  store.set('plan', 'free');
  store.delete('planCheckedAt');
}

// ---------- device-link login ----------
async function startLogin(openUrl) {
  cancelLogin();
  const generation = loginGeneration;
  const r = await post('/api/app/link/start', { deviceId: deviceId(), platform: osId(), appVersion: version });
  if (generation !== loginGeneration) throw new Error('Sign-in cancelled.');
  const b = r.body || {};
  if (!b.ok) throw new Error(b.error || 'Could not start login');
  const until = Date.now() + (b.expiresIn || 600) * 1000;
  const interval = Math.max(2, b.interval || 3) * 1000;
  const state = { code: b.code, url: b.url, expiresAt: until };
  emit('auth:state', { status: 'pending', ...state });
  openUrl(b.url);
  const tick = async () => {
    if (!poll || generation !== loginGeneration) return;
    if (Date.now() > until) { poll = null; emit('auth:state', { status: 'expired' }); return; }
    try {
      const p = (await post('/api/app/link/poll', { pollToken: b.pollToken })).body || {};
      if (generation !== loginGeneration) { if (p.token) await post('/api/app/logout', { token: p.token }).catch(() => {}); return; }
      if (p.status === 'approved' && p.token) {
        poll = null;
        saveToken(p.token, p.name || null);
        store.set('verifiedAt', Date.now()); // the website just approved this device
        if (isPlan(p.plan)) { store.set('plan', p.plan); store.set('planCheckedAt', Date.now()); }
        await refresh();
        if (generation === loginGeneration && !authenticated() && !updateRequired) await refresh();
        if (generation !== loginGeneration) { if (getToken() === p.token) clearSession(); await post('/api/app/logout', { token: p.token }).catch(() => {}); return; }
        emit('auth:state', { status: updateRequired ? 'update-required' : authenticated() ? 'approved' : 'error', ...(!authenticated() ? { reason: 'Sign-in could not be verified. Check your connection and try again.' } : {}), ...session() });
        return;
      }
      if (p.status === 'denied' || p.status === 'expired') { poll = null; emit('auth:state', { status: p.status }); return; }
    } catch { /* network blip: keep polling */ }
    if (poll && generation === loginGeneration) poll = setTimeout(tick, interval);
  };
  poll = setTimeout(tick, interval);
  return state;
}

function cancelLogin() { loginGeneration++; if (poll) { clearTimeout(poll); poll = null; } }

async function logout() {
  cancelLogin();
  const token = getToken();
  clearSession();
  if (token) { try { await post('/api/app/logout', { token }, 6000); } catch { /* offline: token expires on its own */ } }
  return session();
}

/** For other appâ†’site calls (feedback, cloud sync). */
async function authedPost(pathname, body) {
  const token = getToken();
  if (!token || !authenticated()) throw new Error('Sign in online first');
  const r = await post(pathname, { ...body, token, deviceId: deviceId() });
  if (r.status === 401) { clearSession(); throw new Error('Your login expired. Please log in again.'); }
  return r.body;
}

/** Report button: works signed out too. A signed-in app adds its token so the Woof team sees who sent it. */
async function reportPost(body) {
  const token = getToken();
  const r = await post('/api/app/report', { ...body, deviceId: deviceId(), ...(token ? { token } : {}) });
  return r.body;
}

const stop = () => { cancelLogin(); installationReporter?.stop(); clearInterval(refreshTimer); clearInterval(expiryTimer); lease.clear(); };

module.exports = { entitled, authenticated, init, refresh, session, cachedPlan, startLogin, cancelLogin, logout, authedPost, reportPost, stop, SITE };
