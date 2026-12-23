'use strict';
// Hosted mode: OpenQueue running on a server (Render, a VPS, Docker) instead of on your own PC.
// It is OFF unless OQ_HOSTED=1. Everything here is driven by environment variables, so the app on
// your PC behaves exactly as before.
//
//   OQ_HOSTED=1           turn hosted mode on
//   OQ_PASSWORD           the login password (at least 12 characters). Required.
//   OQ_PUBLIC_URL         the https address of this server. Render sets RENDER_EXTERNAL_URL for you.
//   OQ_SESSION_SECRET     optional extra secret mixed into the login cookie
//   HOST / PORT           where to listen (defaults to 0.0.0.0 and the host's PORT)
const crypto = require('crypto');

const env = process.env;
const enabled = env.OQ_HOSTED === '1' || String(env.OQ_HOSTED).toLowerCase() === 'true';
const password = env.OQ_PASSWORD || '';
const publicUrl = (env.OQ_PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
const host = env.HOST || (enabled ? '0.0.0.0' : '127.0.0.1');

const COOKIE = 'oq_session';
const SESSION_MS = 30 * 24 * 3600 * 1000;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const key = sha(`openqueue-session:${password}:${env.OQ_SESSION_SECRET || ''}`);
const sign = (exp) => crypto.createHmac('sha256', key).update(String(exp)).digest('hex');

// Anything that stops hosted mode from starting safely. Empty when all is well.
function startupProblems() {
  if (!enabled) return [];
  const out = [];
  if (password.length < 12) out.push('Hosted mode needs a password of at least 12 characters. Set the OQ_PASSWORD setting.');
  return out;
}

// Same time whether the first or the last letter is wrong.
function checkPassword(input) {
  return crypto.timingSafeEqual(sha(input), sha(password));
}

function newSession(now = Date.now()) {
  const exp = now + SESSION_MS;
  return `${exp}.${sign(exp)}`;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function validSession(cookieHeader, now = Date.now()) {
  if (!enabled) return false;
  const v = parseCookies(cookieHeader)[COOKIE];
  if (!v) return false;
  const [exp, sig] = v.split('.');
  if (!/^\d+$/.test(exp || '') || Number(exp) < now || !/^[a-f0-9]{64}$/.test(sig || '')) return false;
  return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(sign(exp), 'hex'));
}

const attrs = (secure) => `Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
const sessionCookie = (secure) => `${COOKIE}=${newSession()}; Max-Age=${SESSION_MS / 1000}; ${attrs(secure)}`;
const clearCookie = (secure) => `${COOKIE}=; Max-Age=0; ${attrs(secure)}`;

// The server sits behind the host's proxy, which adds the real visitor address at the end.
function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return xff.length ? xff[xff.length - 1] : (req.socket.remoteAddress || 'unknown');
}

/* ------------------------------------------------------- wrong-password lockout */
const fails = new Map(); // ip -> { n, lockedUntil, last }

function lockedFor(ip, now = Date.now()) {
  const f = fails.get(ip);
  if (!f) return 0;
  if (f.lockedUntil > now) return f.lockedUntil - now;
  if (now - f.last > LOCK_MS) fails.delete(ip);
  return 0;
}
function recordFail(ip, now = Date.now()) {
  const f = fails.get(ip) || { n: 0, lockedUntil: 0, last: now };
  if (f.lockedUntil && f.lockedUntil <= now) { f.n = 0; f.lockedUntil = 0; }
  f.n += 1;
  f.last = now;
  if (f.n >= MAX_FAILS) f.lockedUntil = now + LOCK_MS;
  fails.set(ip, f);
  if (fails.size > 500) for (const [k, v] of fails) if (now - v.last > LOCK_MS) fails.delete(k);
}
const clearFails = (ip) => fails.delete(ip);

/* ------------------------------------------------------------------ login page */
const LOGIN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>OpenQueue sign in</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #121416; color: #ebe9e4; font: 16px system-ui, sans-serif; }
  form { width: min(22rem, 90vw); }
  h1 { font-size: 1.4rem; margin: 0 0 1.25rem; }
  label { display: block; color: #a0a6af; font-size: .9rem; margin-bottom: .35rem; }
  input { width: 100%; box-sizing: border-box; padding: .7rem .8rem; border-radius: 8px; border: 1px solid #343a41; background: #191c1f; color: inherit; font: inherit; }
  input:focus { outline: 2px solid #ebe9e4; outline-offset: 1px; }
  button { margin-top: 1rem; width: 100%; padding: .7rem; border-radius: 8px; border: 0; background: #ebe9e4; color: #121416; font: inherit; font-weight: 600; cursor: pointer; }
  button:disabled { opacity: .6; cursor: wait; }
  p { color: #f18a59; min-height: 1.4em; margin: .75rem 0 0; }
</style></head>
<body><form id="f">
  <h1>OpenQueue</h1>
  <label for="pw">Password</label>
  <input id="pw" type="password" autocomplete="current-password" autofocus required>
  <button id="go" type="submit">Sign in</button>
  <p id="err" role="alert"></p>
</form>
<script>
  document.getElementById('f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const go = document.getElementById('go'), err = document.getElementById('err');
    go.disabled = true; err.textContent = '';
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-OpenQueue': '1' }, body: JSON.stringify({ password: document.getElementById('pw').value }) });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { location.href = '/'; return; }
      err.textContent = d.error || 'Could not sign in.';
    } catch { err.textContent = 'Could not reach the server.'; }
    go.disabled = false;
  });
</script></body></html>`;

module.exports = {
  enabled, publicUrl, host, startupProblems, checkPassword, validSession, sessionCookie, clearCookie,
  clientIp, lockedFor, recordFail, clearFails, LOGIN_PAGE,
};
