'use strict';
// Hosted-mode test: starts the real app the way a server would run it (password login, public address)
// and checks that nothing is reachable without signing in.
//   node test/hosted.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP = 4721;
const PASSWORD = 'correct horse battery staple';
const PUBLIC = 'https://queue.example.test';
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'oq-hosted-'));
const ROOT = path.join(__dirname, '..');

let passed = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failures.push(name); console.log(`  FAIL ${name}${extra ? `  -> ${extra}` : ''}`); }
}

function env(extra = {}) {
  return { ...process.env, PORT: String(APP), OQ_DATA: DATA, OQ_HOSTED: '1', OQ_PASSWORD: PASSWORD, OQ_PUBLIC_URL: PUBLIC, ...extra };
}

let child;
function startApp() {
  child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', (d) => process.stderr.write(`[app] ${d}`));
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { if (String(d).includes('running at')) resolve(); });
    child.on('exit', (c) => reject(new Error(`app exited early (${c})`)));
  });
}
const stopApp = () => new Promise((r) => { child.removeAllListeners('exit'); child.on('exit', r); child.kill('SIGTERM'); });

const url = (p) => `http://127.0.0.1:${APP}${p}`;
// Every call can pretend to come from a different visitor, the way the host's proxy reports it.
async function call(method, p, { body, cookie, ip = '10.0.0.1', json = true, headers = {}, raw } = {}) {
  const res = await fetch(url(p), {
    method, redirect: 'manual',
    headers: {
      'X-Forwarded-For': ip,
      ...(json ? { 'X-OpenQueue': '1' } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: raw !== undefined ? raw : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, data, text, headers: res.headers, setCookie: res.headers.get('set-cookie') || '' };
}

function runOnce(extra) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: env({ PORT: '4722', OQ_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'oq-h2-')), ...extra }), stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    c.stderr.on('data', (d) => { err += d; });
    c.on('exit', (code) => resolve({ code, err }));
    setTimeout(() => { c.kill('SIGTERM'); }, 4000);
  });
}

async function main() {
  console.log('Startup');
  const weak = await runOnce({ OQ_PASSWORD: 'short' });
  check('refuses to start with a short password', weak.code === 1 && /at least 12 characters/.test(weak.err), `code ${weak.code}`);
  const none = await runOnce({ OQ_PASSWORD: '' });
  check('refuses to start with no password', none.code === 1 && /OQ_PASSWORD/.test(none.err));

  await startApp();
  console.log(`\nApp on :${APP}, data in ${DATA}\n`);

  console.log('Locked out by default');
  let r = await call('GET', '/healthz', { json: false });
  check('health check answers without signing in', r.status === 200 && r.text === 'ok');
  r = await call('GET', '/', { json: false });
  check('the page redirects to the login page', r.status === 302 && r.headers.get('location') === '/login');
  r = await call('GET', '/app.js', { json: false });
  check('the page scripts need a login too', r.status === 302);
  r = await call('GET', '/login', { json: false });
  check('the login page loads', r.status === 200 && /type="password"/.test(r.text));
  check('the login page holds nothing private', !/db\.json|token|secret/i.test(r.text.replace(/autocomplete|type="password"/g, '')));
  r = await call('GET', '/api/state');
  check('the API answers 401 without a login', r.status === 401 && r.data.login === true);
  r = await call('GET', '/api/posts');
  check('posts are locked', r.status === 401);
  r = await call('GET', '/api/state', { ip: '127.0.0.1', headers: { Host: 'localhost' } });
  check('being on the same machine is no longer a pass', r.status === 401);
  r = await call('PUT', '/api/settings', { body: { dryRun: false } });
  check('settings cannot be changed without a login', r.status === 401);
  r = await call('GET', '/media/anything.mp4', { json: false });
  check('uploaded files need a login', r.status === 302 || r.status === 401);
  r = await call('GET', '/oauth/facebook/start', { json: false });
  check('sign-in starts need a login', r.status === 302 && r.headers.get('location') === '/login');
  r = await call('GET', '/reconnect', { json: false });
  check('the re-enter page needs a login too', r.status === 302 && r.headers.get('location') === '/login');
  r = await call('GET', '/pub/abcdef/x.mp4', { json: false });
  check('a public media link that does not exist is a plain 404', r.status === 404);
  r = await call('GET', '/oauth/threads/callback?code=x&state=nope', { json: false });
  check('a sign-in callback with a bad state is refused politely', r.status === 200 && /expired/i.test(r.text));

  console.log('\nLogging in');
  r = await call('POST', '/api/login', { body: { password: 'wrong password here' }, ip: '10.1.1.1' });
  check('a wrong password is refused', r.status === 401 && !r.setCookie);
  r = await call('POST', '/api/login', { body: { password: PASSWORD }, ip: '10.1.1.1', json: false });
  check('a login without the page header is refused', r.status === 403);
  r = await call('POST', '/api/login', { body: { nope: 1 }, ip: '10.1.1.1' });
  check('a login with no password is refused', r.status === 401);
  r = await call('POST', '/api/login', { body: { password: PASSWORD }, ip: '10.1.1.1' });
  const cookie = (r.setCookie.split(';')[0] || '');
  check('the right password signs in', r.status === 200 && /^oq_session=\d+\.[a-f0-9]{64}$/.test(cookie));
  check('the cookie is HttpOnly, SameSite and Secure', /HttpOnly/.test(r.setCookie) && /SameSite=Lax/.test(r.setCookie) && /Secure/.test(r.setCookie));
  check('the cookie lasts about a month', /Max-Age=2592000/.test(r.setCookie));

  r = await call('GET', '/reconnect', { cookie, json: false });
  check('the re-enter page opens once signed in', r.status === 200 && /Re-enter your info/.test(r.text));
  r = await call('GET', '/api/state', { cookie });
  check('the API works with the cookie', r.status === 200 && r.data.hosted === true);
  check('the app reports its public address', r.data.localUrl === PUBLIC && r.data.hostedAddress === PUBLIC);
  check('settings use the public address automatically', r.data.settings.publicBaseUrl === PUBLIC);
  r = await call('GET', '/', { cookie, json: false });
  check('the page loads with the cookie', r.status === 200 && /OpenQueue/.test(r.text));
  check('security headers are set', r.headers.get('x-content-type-options') === 'nosniff' && r.headers.get('x-frame-options') === 'DENY' && !!r.headers.get('strict-transport-security'));
  r = await call('GET', '/login', { cookie, json: false });
  check('the login page sends a signed-in visitor on', r.status === 302 && r.headers.get('location') === '/');

  const [exp, sig] = cookie.replace('oq_session=', '').split('.');
  const flipped = `oq_session=${exp}.${sig.slice(0, -1)}${sig.endsWith('0') ? '1' : '0'}`;
  r = await call('GET', '/api/state', { cookie: flipped });
  check('a cookie with a changed signature is refused', r.status === 401);
  r = await call('GET', '/api/state', { cookie: `oq_session=${Number(exp) + 999999999}.${sig}` });
  check('a cookie with a changed expiry is refused', r.status === 401);
  r = await call('GET', '/api/state', { cookie: `oq_session=${Date.now() - 1000}.${'0'.repeat(64)}` });
  check('an expired cookie is refused', r.status === 401);
  r = await call('GET', '/api/state', { cookie: 'oq_session=garbage' });
  check('a garbage cookie is refused', r.status === 401);
  r = await call('POST', '/api/posts', { cookie, json: false, body: {} });
  check('a change without the page header is refused even when signed in', r.status === 403);

  console.log('\nToo many wrong passwords');
  for (let i = 0; i < 5; i += 1) await call('POST', '/api/login', { body: { password: `guess number ${i} here` }, ip: '10.2.2.2' });
  r = await call('POST', '/api/login', { body: { password: PASSWORD }, ip: '10.2.2.2' });
  check('the sixth try is locked out, even with the right password', r.status === 429 && !r.setCookie && /Try again/.test(r.data.error));
  r = await call('POST', '/api/login', { body: { password: PASSWORD }, ip: '10.3.3.3' });
  check('a different visitor can still sign in', r.status === 200);
  r = await call('POST', '/api/login', { body: { password: PASSWORD }, ip: '1.2.3.4, 10.2.2.2' });
  check('a spoofed first address does not dodge the lockout', r.status === 429);

  console.log('\nPublic address and sign-in buttons');
  r = await call('PUT', '/api/settings', { cookie, body: { publicBaseUrl: 'https://evil.example', dryRun: true } });
  check('the public address cannot be pointed somewhere else', r.status === 200 && r.data.settings.publicBaseUrl === PUBLIC);
  r = await call('PUT', '/api/settings', { cookie, body: { networks: { facebook: { appId: '111', appSecret: 'fbsecret' }, threads: { appId: '222', appSecret: 'thsecret' }, tiktok: { clientKey: 'tk', clientSecret: 'tks' }, youtube: { clientId: 'gid', clientSecret: 'gsecret' } } } });
  check('keys save', r.status === 200);
  check('every redirect address is the public https address', ['google', 'tiktok', 'facebook', 'threads'].every((k) => r.data.redirects[k] === `${PUBLIC}/oauth/${k}/callback`), JSON.stringify(r.data.redirects));
  check('no tunnel fallback is offered', !r.data.altRedirects.facebook && !r.data.altRedirects.threads);
  for (const prov of ['facebook', 'threads', 'google']) {
    const s = await call('GET', `/oauth/${prov}/start`, { cookie, json: false });
    const loc = s.headers.get('location') || '';
    const ru = loc ? new URL(loc).searchParams.get('redirect_uri') : '';
    check(`${prov} sign-in sends the public https address`, s.status === 302 && ru === `${PUBLIC}/oauth/${prov}/callback`, `${s.status} ${ru}`);
  }

  console.log('\nUploading in pieces');
  const id = 'a1b2c3d4e5f60718';
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(3000, 7)]);
  const piece = (i, name, buf) => call('POST', `/api/upload/chunk?id=${id}&i=${i}${name ? `&name=${encodeURIComponent(name)}` : ''}`, { cookie, json: true, raw: buf, headers: { 'Content-Type': 'application/octet-stream' } });
  r = await call('POST', `/api/upload/chunk?id=${id}&i=0&name=x.png`, { raw: png, headers: { 'Content-Type': 'application/octet-stream' } });
  check('uploads need a login', r.status === 401);
  r = await piece(0, 'bad.exe', png.subarray(0, 1000));
  check('a file type that is not allowed is refused', r.status === 400);
  r = await piece(1, null, png.subarray(0, 1000));
  check('a piece for an upload that never started is refused', r.status === 400);
  r = await piece(0, 'pic one.png', png.subarray(0, 1000));
  check('the first piece is accepted', r.status === 200 && r.data.next === 1 && r.data.size === 1000, JSON.stringify(r.data));
  r = await piece(2, null, png.subarray(1000, 2000));
  check('a piece out of order is refused and says where to resume', r.status === 409 && r.data.next === 1);
  r = await piece(1, null, png.subarray(1000, 2000));
  check('the next piece is accepted', r.status === 200 && r.data.size === 2000);
  r = await piece(1, null, png.subarray(1000, 2000));
  check('sending the same piece twice does not double it', r.status === 409);
  r = await piece(2, null, png.subarray(2000));
  check('the last piece is accepted', r.status === 200 && r.data.size === png.length);
  r = await call('POST', `/api/upload/finish?id=${id}`, { cookie });
  const media = r.data.media;
  check('finishing makes a media record of the full size', r.status === 200 && media && media.size === png.length && media.kind === 'image' && media.name === 'pic one.png', JSON.stringify(r.data));
  const back = await fetch(url(`/media/${media.file}`), { headers: { Cookie: cookie } });
  check('the stitched file is byte-for-byte what was sent', Buffer.compare(Buffer.from(await back.arrayBuffer()), png) === 0);
  check('no half-finished file is left behind', !fs.readdirSync(path.join(DATA, 'media')).some((f) => f.startsWith('.part-')));
  r = await call('POST', `/api/upload/finish?id=${id}`, { cookie });
  check('finishing twice is refused', r.status === 400);
  r = await call('POST', '/api/upload/chunk?id=zz&i=0&name=a.png', { cookie, raw: png });
  check('a bad upload id is refused', r.status === 400);

  const big = 'b1b2c3d4e5f60718';
  r = await call('POST', `/api/upload/chunk?id=${big}&i=0&name=huge.mp4`, { cookie, raw: Buffer.alloc(33 * 1024 * 1024, 1), headers: { 'Content-Type': 'application/octet-stream' } });
  check('one piece over 32 MB is refused', r.status === 413);
  check('and its half-written file is removed', !fs.readdirSync(path.join(DATA, 'media')).some((f) => f.startsWith('.part-')));

  const single = await call('POST', '/api/upload?name=single.png', { cookie, raw: png, headers: { 'Content-Type': 'application/octet-stream' } });
  check('the one-request upload still works too', single.status === 200 && single.data.media.size === png.length);

  console.log('\nSigning out');
  r = await call('POST', '/api/logout', { cookie });
  check('sign out clears the cookie', r.status === 200 && /Max-Age=0/.test(r.setCookie));

  console.log('\nAfter a restart');
  await stopApp();
  await startApp();
  r = await call('GET', '/api/state', { cookie });
  check('the same login still works after a restart', r.status === 200);
  check('keys saved before the restart are still there', r.data.settings.networks.facebook.appId === '111');
  await stopApp();

  // A different password means every old cookie stops working.
  child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: env({ OQ_PASSWORD: 'a completely different one' }), stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve) => { child.stdout.on('data', (d) => { if (String(d).includes('running at')) resolve(); }); });
  r = await call('GET', '/api/state', { cookie });
  check('changing the password signs everyone out', r.status === 401);
  await stopApp();

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) { console.log(failures.map((f) => ` - ${f}`).join('\n')); process.exitCode = 1; }
  fs.rmSync(DATA, { recursive: true, force: true });
}

main().catch((e) => { console.error(e); if (child) child.kill('SIGKILL'); process.exit(1); });
