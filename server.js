'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const { spawn } = require('child_process');

const hosted = require('./lib/hosted');
const store = require('./lib/store');
const posts = require('./lib/posts');
const networks = require('./lib/networks');
const oauth = require('./lib/oauth');
const analytics = require('./lib/analytics');
const copyleaks = require('./lib/copyleaks');
const { probe } = require('./lib/probe');
const { createScheduler } = require('./lib/scheduler');

const db = store.get();
const PORT = Number(process.env.PORT) || db.settings.port || 3939;

// Hosted mode: the public address is the server's own address, so it is set for you and can't be edited.
function forceHostedSettings() {
  if (hosted.enabled && hosted.publicUrl) db.settings.publicBaseUrl = hosted.publicUrl;
}
forceHostedSettings();
// The address this app answers on: its public https address when hosted, localhost on your PC.
const selfBase = () => (hosted.enabled && hosted.publicUrl ? hosted.publicUrl : `http://localhost:${PORT}`);
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_UPLOAD = 2 * 1024 * 1024 * 1024;

const VIDEO = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.m4v': 'video/mp4' };
const IMAGE = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
const STATIC = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};

// Public path -> [file in docs/, content type]
const HTML = STATIC['.html'];
const DOC_PAGES = {
  '/guide': ['setup.html', HTML], '/guide.html': ['setup.html', HTML], '/setup': ['setup.html', HTML], '/setup.html': ['setup.html', HTML],
  '/reconnect': ['reconnect.html', HTML], '/reconnect.html': ['reconnect.html', HTML],
  '/workflow': ['workflow.html', HTML], '/workflow.html': ['workflow.html', HTML],
  '/article-to-video-template.md': ['article-to-video-template.md', 'text/markdown; charset=utf-8'],
};

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

/* ------------------------------------------------------------------ helpers */

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

async function readJson(req, limit = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'That request is too large.');
    chunks.push(c);
  }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'The request was not valid JSON.'); }
}

function isLoopback(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}
function hostName(req) { return (req.headers.host || '').replace(/:\d+$/, '').toLowerCase(); }
// The app's own pages and API answer only to the PC they run on. A tunnel forwards a different Host
// header, so public links can't reach them.
function isLocal(req) { return isLoopback(req) && ['localhost', '127.0.0.1', '[::1]'].includes(hostName(req)); }

function view(post) { const { pubToken, ...rest } = post; return rest; }

function serveFile(req, res, full, mime) {
  let st;
  try { st = fs.statSync(full); } catch { return send(res, 404, { error: 'Not found.' }); }
  if (!st.isFile()) return send(res, 404, { error: 'Not found.' });
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
    let end = range[1] && range[2] ? Number(range[2]) : st.size - 1;
    end = Math.min(end, st.size - 1);
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, {
      'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${st.size}`,
    });
    return fs.createReadStream(full, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': mime, 'Content-Length': st.size, 'Accept-Ranges': 'bytes' });
  return fs.createReadStream(full).pipe(res);
}

function mimeOfMedia(file) {
  const ext = path.extname(file).toLowerCase();
  return VIDEO[ext] || IMAGE[ext] || 'application/octet-stream';
}

function findPost(id) {
  const p = db.posts.find((x) => x.id === id);
  if (!p) throw new HttpError(404, 'That post no longer exists.');
  return p;
}

function resetUnpublished(post) {
  for (const n of Object.keys(post.results)) {
    if (!post.targets[n] || !post.targets[n].enabled || post.results[n].status !== 'published') delete post.results[n];
  }
}

function activate(post, whenIso) {
  const { errors, warnings } = posts.validate({ ...post, scheduledAt: whenIso }, db.settings);
  if (errors.length) throw new HttpError(400, errors[0], { errors, warnings });
  resetUnpublished(post);
  // A time that has already passed means "now": the person asked for it, so it must not count as missed.
  post.scheduledAt = Date.parse(whenIso) < Date.now() ? new Date().toISOString() : whenIso;
  post.status = 'scheduled';
  post.updatedAt = new Date().toISOString();
  store.save();
  setTimeout(() => scheduler.tick(), 100);
  return warnings;
}

function state() {
  const s = db.settings;
  const connected = {};
  for (const n of store.NETWORKS) connected[n] = posts.isConnected(s, n);
  return {
    settings: store.maskSettings(s),
    connected,
    dry: networks.isDry(s),
    scheduler: scheduler.status(),
    now: new Date().toISOString(),
    localUrl: selfBase(),
    hosted: hosted.enabled,
    hostedAddress: hosted.enabled ? hosted.publicUrl : '',
    redirects: {
      google: oauth.redirectUri(s, 'google', PORT),
      tiktok: oauth.redirectUri(s, 'tiktok', PORT),
      facebook: oauth.redirectUri(s, 'facebook', PORT),
      threads: oauth.redirectUri(s, 'threads', PORT),
    },
    altRedirects: {
      facebook: oauth.altRedirect(s, 'facebook', PORT),
      threads: oauth.altRedirect(s, 'threads', PORT),
    },
    labels: posts.LABELS,
  };
}

/* ------------------------------------------------------------------- routes */

const routes = [];
const route = (method, pattern, fn, opts = {}) => {
  routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), fn, ...opts });
};

route('GET', '/api/state', async () => state());

route('PUT', '/api/settings', async (ctx) => {
  store.mergeSettings(db.settings, ctx.body);
  forceHostedSettings();
  store.save();
  return state();
});

route('POST', '/api/networks/:n/check', async (ctx) => {
  const n = ctx.params.n;
  if (!store.NETWORKS.includes(n)) throw new HttpError(404, 'Unknown network.');
  if (!posts.isConnected(db.settings, n)) throw new HttpError(400, 'Save this network\'s keys first.');
  try {
    const label = await networks.drivers[n].check(networks.makeCtx(db.settings, n));
    store.save();
    return { ok: true, label };
  } catch (e) {
    throw new HttpError(400, e.message);
  }
});

route('GET', '/api/posts', async () => ({ posts: db.posts.map(view) }));

route('POST', '/api/posts', async (ctx) => {
  const p = posts.newPost();
  posts.applyInput(p, ctx.body, db.media);
  db.posts.push(p);
  store.save();
  return { post: view(p) };
});

route('PUT', '/api/posts/:id', async (ctx) => {
  const p = findPost(ctx.params.id);
  if (p.status === 'published' || p.status === 'publishing') throw new HttpError(409, 'This post already went out. Duplicate it to make changes.');
  posts.applyInput(p, ctx.body, db.media);
  let warnings = [];
  if (p.status === 'scheduled') {
    const v = posts.validate(p, db.settings);
    if (v.errors.length) throw new HttpError(400, v.errors[0], v);
    warnings = v.warnings;
  }
  store.save();
  return { post: view(p), warnings };
});

route('POST', '/api/validate', async (ctx) => {
  const existing = ctx.body.id && db.posts.find((x) => x.id === ctx.body.id);
  const p = existing ? JSON.parse(JSON.stringify(existing)) : posts.newPost();
  posts.applyInput(p, ctx.body, db.media);
  return posts.validate(p, db.settings);
});

route('POST', '/api/posts/:id/schedule', async (ctx) => {
  const p = findPost(ctx.params.id);
  if (p.status === 'published' || p.status === 'publishing') throw new HttpError(409, 'This post already went out.');
  if (!ctx.body.scheduledAt) throw new HttpError(400, 'Pick a date and time.');
  const when = new Date(ctx.body.scheduledAt);
  if (Number.isNaN(when.getTime())) throw new HttpError(400, 'That date and time is not valid.');
  const warnings = activate(p, when.toISOString());
  return { post: view(p), warnings };
});

route('POST', '/api/posts/:id/publish', async (ctx) => {
  const p = findPost(ctx.params.id);
  if (p.status === 'published' || p.status === 'publishing') throw new HttpError(409, 'This post already went out.');
  const warnings = activate(p, new Date().toISOString());
  return { post: view(p), warnings };
});

route('POST', '/api/posts/:id/unschedule', async (ctx) => {
  const p = findPost(ctx.params.id);
  if (p.status === 'published' || p.status === 'publishing') throw new HttpError(409, 'This post already went out.');
  resetUnpublished(p);
  p.status = 'draft';
  p.updatedAt = new Date().toISOString();
  store.save();
  return { post: view(p) };
});

route('POST', '/api/posts/:id/retry', async (ctx) => {
  const p = findPost(ctx.params.id);
  if (p.status !== 'failed' && p.status !== 'partial') throw new HttpError(409, 'Only failed posts can be retried.');
  for (const n of Object.keys(p.results)) {
    const r = p.results[n];
    if (r.status === 'failed') { r.status = 'pending'; r.attempts = 0; r.fatal = false; r.error = null; r.nextAttemptAt = null; }
  }
  p.status = 'scheduled';
  p.scheduledAt = new Date().toISOString();
  store.save();
  setTimeout(() => scheduler.tick(), 100);
  return { post: view(p) };
});

route('POST', '/api/posts/:id/duplicate', async (ctx) => {
  const src = findPost(ctx.params.id);
  const p = posts.newPost();
  p.text = src.text;
  p.media = JSON.parse(JSON.stringify(src.media));
  p.targets = JSON.parse(JSON.stringify(src.targets));
  db.posts.push(p);
  store.save();
  return { post: view(p) };
});

route('DELETE', '/api/posts/:id', async (ctx) => {
  const p = findPost(ctx.params.id);
  if (p.status === 'publishing') throw new HttpError(409, 'This post is uploading right now.');
  db.posts = db.posts.filter((x) => x.id !== p.id);
  for (const m of p.media) {
    if (!db.posts.some((x) => x.media.some((y) => y.id === m.id))) {
      delete db.media[m.id];
      try { fs.unlinkSync(path.join(store.MEDIA_DIR, m.file)); } catch { /* already gone */ }
    }
  }
  store.save();
  return { ok: true };
});

function mediaKind(name) {
  const ext = path.extname(name).toLowerCase();
  return { ext, kind: VIDEO[ext] ? 'video' : IMAGE[ext] ? 'image' : null };
}
const safeName = (raw) => path.basename(String(raw || 'upload')).replace(/[^\w.\- ]+/g, '_').slice(0, 120);
const BAD_TYPE = 'Use an MP4, MOV or WebM video, or a JPG or PNG image.';

// Turns a finished file on disk into a media record.
async function registerMedia({ id, file, full, name, ext, kind, size }) {
  const info = kind === 'video' ? await probe(full) : null;
  const media = {
    id, file, name, kind, size, mime: VIDEO[ext] || IMAGE[ext], createdAt: new Date().toISOString(),
    duration: info && info.duration, width: info && info.width, height: info && info.height,
  };
  db.media[id] = media;
  store.save();
  return { media };
}

route('POST', '/api/upload', async (ctx) => {
  const name = safeName(ctx.query.get('name'));
  const { ext, kind } = mediaKind(name);
  if (!kind) throw new HttpError(400, BAD_TYPE);
  const id = store.uid(6);
  const file = `${id}${ext}`;
  const full = path.join(store.MEDIA_DIR, file);
  let size = 0;
  const limiter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > MAX_UPLOAD) return cb(new HttpError(413, 'Files over 2 GB are not supported.'));
      return cb(null, chunk);
    },
  });
  try {
    await pipeline(ctx.req, limiter, fs.createWriteStream(full));
  } catch (e) {
    try { fs.unlinkSync(full); } catch { /* nothing written */ }
    throw e instanceof HttpError ? e : new HttpError(500, `Upload failed: ${e.message}`);
  }
  return registerMedia({ id, file, full, name, ext, kind, size });
});

// Chunked upload. A hosting provider's proxy can refuse one huge request, so on a server the page sends
// the file in pieces. Pieces must arrive in order; the finish call puts them together.
const CHUNK_MAX = 32 * 1024 * 1024;
const partial = new Map(); // upload id -> { name, ext, kind, next, size, file, touched }
const partFile = (id) => path.join(store.MEDIA_DIR, `.part-${id}`);

function dropPartial(id) {
  partial.delete(id);
  try { fs.unlinkSync(partFile(id)); } catch { /* already gone */ }
}
function sweepPartials() {
  for (const [id, u] of partial) if (Date.now() - u.touched > 3600 * 1000) dropPartial(id);
  try {
    for (const f of fs.readdirSync(store.MEDIA_DIR)) {
      if (!f.startsWith('.part-')) continue;
      const id = f.slice(6);
      if (!partial.has(id)) { try { fs.unlinkSync(path.join(store.MEDIA_DIR, f)); } catch { /* in use */ } }
    }
  } catch { /* folder missing */ }
}

route('POST', '/api/upload/chunk', async (ctx) => {
  const id = ctx.query.get('id') || '';
  const i = Number(ctx.query.get('i'));
  if (!/^[a-f0-9]{12,32}$/.test(id) || !Number.isInteger(i) || i < 0) throw new HttpError(400, 'That upload piece was not valid.');
  let u = partial.get(id);
  if (i === 0) {
    const name = safeName(ctx.query.get('name'));
    const { ext, kind } = mediaKind(name);
    if (!kind) throw new HttpError(400, BAD_TYPE);
    if (partial.size >= 8) sweepPartials();
    if (partial.size >= 8) throw new HttpError(429, 'Too many uploads are in progress. Wait a moment and try again.');
    if (u) dropPartial(id);
    fs.writeFileSync(partFile(id), '');
    u = { name, ext, kind, next: 0, size: 0, touched: Date.now() };
    partial.set(id, u);
  }
  if (!u) throw new HttpError(400, 'That upload expired. Start it again.');
  if (i !== u.next) throw new HttpError(409, 'An upload piece arrived out of order.', { next: u.next });
  const startSize = u.size;
  let got = 0;
  const limiter = new Transform({
    transform(chunk, _enc, cb) {
      got += chunk.length;
      if (got > CHUNK_MAX || startSize + got > MAX_UPLOAD) return cb(new HttpError(413, got > CHUNK_MAX ? 'That upload piece was too large.' : 'Files over 2 GB are not supported.'));
      return cb(null, chunk);
    },
  });
  try {
    await pipeline(ctx.req, limiter, fs.createWriteStream(partFile(id), { flags: 'a' }));
  } catch (e) {
    // Cut the file back to the last good piece so the same piece can be sent again.
    try { fs.truncateSync(partFile(id), startSize); } catch { /* nothing to cut */ }
    if (e instanceof HttpError && e.status === 413) dropPartial(id);
    throw e instanceof HttpError ? e : new HttpError(500, `Upload failed: ${e.message}`);
  }
  u.size = startSize + got;
  u.next = i + 1;
  u.touched = Date.now();
  return { ok: true, next: u.next, size: u.size };
});

route('POST', '/api/upload/finish', async (ctx) => {
  const id = ctx.query.get('id') || '';
  const u = partial.get(id);
  if (!u) throw new HttpError(400, 'That upload expired. Start it again.');
  if (!u.size) { dropPartial(id); throw new HttpError(400, 'That file was empty.'); }
  const mid = store.uid(6);
  const file = `${mid}${u.ext}`;
  const full = path.join(store.MEDIA_DIR, file);
  try { fs.renameSync(partFile(id), full); } catch (e) { dropPartial(id); throw new HttpError(500, `Upload failed: ${e.message}`); }
  partial.delete(id);
  return registerMedia({ id: mid, file, full, name: u.name, ext: u.ext, kind: u.kind, size: u.size });
});

route('GET', '/api/analytics', async () => analytics.summary());

route('POST', '/api/analytics/refresh', async () => {
  const out = await analytics.refresh();
  return { ...out, summary: analytics.summary() };
});

route('POST', '/api/copyleaks/check', async (ctx) => {
  try { return await copyleaks.checkText(db.settings, String(ctx.body.text || '')); } catch (e) { throw new HttpError(400, e.message); }
});

/* ----------------------------------------------------------------- dispatch */

function page(res, title, message, ok) {
  const back = `${selfBase()}/#/settings`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font:16px system-ui;background:#121416;color:#ebe9e4;display:grid;place-items:center;height:100vh;margin:0">
<div style="max-width:30rem;padding:2rem"><h1 style="font-size:1.4rem;margin:0 0 .75rem">${title}</h1>
<p style="color:#a0a6af;line-height:1.5">${message}</p>
<p><a style="color:${ok ? '#ebe9e4' : '#f18a59'}" href="${back}">Back to OpenQueue settings</a></p></div>`);
}

const PROVIDER_NAME = { google: 'YouTube', tiktok: 'TikTok', facebook: 'Facebook', threads: 'Threads' };
const clean = (v) => String(v).replace(/[<>&"]/g, '');
const BACK = 'You can close this tab and go back to OpenQueue.';

function pickerPage(res, id, pages) {
  const links = pages.map((p, i) => `<p><a style="color:#ebe9e4;font-size:1.05rem" href="${selfBase()}/oauth/facebook/pick?id=${id}&n=${i}">${clean(p.name)}</a></p>`).join('');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8"><title>Choose a Page</title>
<body style="font:16px system-ui;background:#121416;color:#ebe9e4;display:grid;place-items:center;height:100vh;margin:0">
<div style="max-width:30rem;padding:2rem"><h1 style="font-size:1.4rem;margin:0 0 .75rem">Which Page should OpenQueue post to?</h1>
<p style="color:#a0a6af;line-height:1.5">Facebook shared more than one. Pick one. You can come back and change it any time.</p>${links}</div>`);
}

function facebookMessage(r) {
  const out = [`Page "${clean(r.page)}" is connected.`];
  out.push(r.instagram
    ? `Instagram @${clean(r.instagram)} is connected too.`
    : 'No Instagram account is linked to that Page, so Instagram was left as it was.');
  if (!r.canPost) out.push('Heads up: this Facebook login is not allowed to create content on that Page, so posts will fail. Ask a Page admin to give you full control, then connect again.');
  out.push(BACK);
  return out.join(' ');
}

async function oauthCallback(req, res, url, provider) {
  const code = url.searchParams.get('code');
  const stateParam = url.searchParams.get('state');
  const err = url.searchParams.get('error_description') || url.searchParams.get('error_message') || url.searchParams.get('error');
  if (err) return page(res, 'Sign-in was cancelled', clean(err), false);
  const rec = code ? oauth.takeState(stateParam, provider) : null;
  if (!rec) return page(res, 'That sign-in link expired', 'Start again from Settings in OpenQueue.', false);
  try {
    let message = BACK;
    if (provider === 'google') {
      await oauth.googleCallback(db.settings, PORT, code, rec.redirect);
      store.save();
      try { db.settings.networks.youtube.channelTitle = (await networks.drivers.youtube.check(networks.makeCtx(db.settings, 'youtube'))).replace(/^Channel: /, ''); } catch { /* shown on next check */ }
    } else if (provider === 'tiktok') {
      await oauth.tiktokCallback(db.settings, PORT, code, rec.redirect);
    } else if (provider === 'facebook') {
      const r = await oauth.facebookCallback(db.settings, rec, code);
      if (r.pick) return pickerPage(res, r.pick, r.pages);
      message = facebookMessage(r);
    } else {
      const r = await oauth.threadsCallback(db.settings, rec, code);
      message = `Signed in as @${clean(r.username)}. ${BACK}`;
    }
    store.save();
    return page(res, `${PROVIDER_NAME[provider]} connected`, message, true);
  } catch (e) {
    return page(res, 'Could not finish signing in', clean(e.message), false);
  }
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = decodeURIComponent(url.pathname);

  // Public routes (reachable through a tunnel).
  let m = /^\/pub\/([a-f0-9]+)\/([^/]+)$/.exec(p);
  if (m && req.method === 'GET') {
    const post = db.posts.find((x) => x.pubToken === m[1]);
    const media = post && post.media.find((x) => x.file === m[2]);
    if (!media) return send(res, 404, { error: 'Not found.' });
    return serveFile(req, res, path.join(store.MEDIA_DIR, media.file), mimeOfMedia(media.file));
  }
  m = /^\/oauth\/(google|tiktok|facebook|threads)\/callback$/.exec(p);
  if (m && req.method === 'GET') return oauthCallback(req, res, url, m[1]);

  if (hosted.enabled) {
    const secure = req.headers['x-forwarded-proto'] === 'https' || hosted.publicUrl.startsWith('https:');
    if (p === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); return res.end('ok'); }
    const signedIn = hosted.validSession(req.headers.cookie);
    if (p === '/login' && (req.method === 'GET' || req.method === 'HEAD')) {
      if (signedIn) { res.writeHead(302, { Location: '/' }); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(hosted.LOGIN_PAGE);
    }
    if (p === '/api/login' && req.method === 'POST') {
      if (req.headers['x-openqueue'] !== '1') return send(res, 403, { error: 'Blocked a request that did not come from the OpenQueue page.' });
      const ip = hosted.clientIp(req);
      const wait = hosted.lockedFor(ip);
      if (wait) return send(res, 429, { error: `Too many wrong passwords. Try again in ${Math.ceil(wait / 60000)} minutes.` });
      const body = await readJson(req, 4096);
      if (typeof body.password !== 'string' || !hosted.checkPassword(body.password)) {
        hosted.recordFail(ip);
        await new Promise((r) => setTimeout(r, 400));
        return send(res, 401, { error: 'Wrong password.' });
      }
      hosted.clearFails(ip);
      res.setHeader('Set-Cookie', hosted.sessionCookie(secure));
      return send(res, 200, { ok: true });
    }
    if (!signedIn) {
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (!p.startsWith('/api/')) { res.writeHead(302, { Location: '/login' }); return res.end(); }
      }
      return send(res, 401, { error: 'Sign in first.', login: true });
    }
    if (p === '/api/logout' && req.method === 'POST' && req.headers['x-openqueue'] === '1') {
      res.setHeader('Set-Cookie', hosted.clearCookie(secure));
      return send(res, 200, { ok: true });
    }
  } else if (!isLocal(req)) {
    return send(res, 403, { error: 'OpenQueue only answers on the PC it runs on.' });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-openqueue'] !== '1') {
    return send(res, 403, { error: 'Blocked a request that did not come from the OpenQueue page.' });
  }

  m = /^\/oauth\/(google|tiktok|facebook|threads)\/start$/.exec(p);
  if (m && req.method === 'GET') {
    try {
      const via = url.searchParams.get('via') || '';
      const starters = {
        google: () => oauth.googleStart(db.settings, PORT),
        tiktok: () => oauth.tiktokStart(db.settings, PORT),
        facebook: () => oauth.facebookStart(db.settings, PORT, via),
        threads: () => oauth.threadsStart(db.settings, PORT, via),
      };
      res.writeHead(302, { Location: starters[m[1]]() });
      return res.end();
    } catch (e) { return page(res, 'Not ready to connect', clean(e.message), false); }
  }

  if (p === '/oauth/facebook/pick' && req.method === 'GET') {
    try {
      const r = oauth.facebookPick(db.settings, url.searchParams.get('id') || '', Number(url.searchParams.get('n')));
      store.save();
      return page(res, 'Facebook connected', facebookMessage(r), true);
    } catch (e) { return page(res, 'Could not finish signing in', clean(e.message), false); }
  }

  m = /^\/media\/([^/]+)$/.exec(p);
  if (m && req.method === 'GET') {
    const file = path.basename(m[1]);
    return serveFile(req, res, path.join(store.MEDIA_DIR, file), mimeOfMedia(file));
  }

  if (p.startsWith('/api/')) {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const mm = r.re.exec(p);
      if (!mm) continue;
      const ctx = { req, res, url, query: url.searchParams, params: mm.groups || {}, body: {} };
      if (r.method !== 'GET' && r.method !== 'DELETE' && p !== '/api/upload' && p !== '/api/upload/chunk') ctx.body = await readJson(req);
      return send(res, 200, await r.fn(ctx));
    }
    throw new HttpError(404, 'Unknown request.');
  }

  // The guide pages. They are the same files GitHub Pages publishes from the docs folder, and they
  // link to each other with plain file names, so each file answers at its own name too.
  if ((req.method === 'GET' || req.method === 'HEAD') && DOC_PAGES[p]) {
    return serveFile(req, res, path.join(__dirname, 'docs', DOC_PAGES[p][0]), DOC_PAGES[p][1]);
  }

  // Static files
  const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
  const full = path.join(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: 'Not allowed.' });
  return serveFile(req, res, full, STATIC[path.extname(full)] || 'application/octet-stream');
}

const server = http.createServer((req, res) => {
  if (hosted.enabled) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    if (hosted.publicUrl.startsWith('https:')) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  }
  handle(req, res).catch((e) => {
    if (res.headersSent) return res.end();
    // A refused oversize upload leaves the connection half-read, so tell the client not to reuse it.
    if (e instanceof HttpError && e.status === 413) res.setHeader('Connection', 'close');
    if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...(e.extra || {}) });
    console.error(e);
    return send(res, 500, { error: 'Something went wrong inside OpenQueue. Check the console window for details.' });
  });
});

const scheduler = createScheduler();

function cleanOrphans() {
  const used = new Set(db.posts.flatMap((p) => p.media.map((m) => m.id)));
  let changed = false;
  for (const m of Object.values(db.media)) {
    if (!used.has(m.id) && Date.now() - Date.parse(m.createdAt || 0) > 2 * 86400000) {
      delete db.media[m.id];
      try { fs.unlinkSync(path.join(store.MEDIA_DIR, m.file)); } catch { /* already gone */ }
      changed = true;
    }
  }
  if (changed) store.save();
}

// Refresh stats a few times a day without anyone pressing a button.
function scheduleStatsRefresh() {
  const run = () => analytics.refresh().catch((e) => console.error('Stats refresh failed:', e.message));
  setInterval(run, 6 * 3600 * 1000);
  setTimeout(() => {
    const last = db.statsUpdatedAt ? Date.parse(db.statsUpdatedAt) : 0;
    if (Date.now() - last > 3 * 3600 * 1000) run();
  }, 20000);
}

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref(); } catch { /* user can open it by hand */ }
}

const problems = hosted.startupProblems();
if (problems.length) {
  for (const t of problems) console.error(`\n  ${t}`);
  console.error('');
  process.exit(1);
}

server.listen(PORT, hosted.host, () => {
  const url = selfBase();
  console.log(`\n  OpenQueue is running at ${url}`);
  if (hosted.enabled) {
    console.log('  Hosted mode: sign in with your password.\n');
    if (!hosted.publicUrl) console.warn('  Warning: no public address is set (OQ_PUBLIC_URL). Sign-in buttons and media links will not work until it is.');
    if (!process.env.OQ_DATA) console.warn('  Warning: OQ_DATA is not set, so your posts and keys are lost whenever this server restarts. Point it at a persistent disk.');
  } else {
    console.log('  Keep this window open. Posts go out only while it is running.\n');
  }
  cleanOrphans();
  sweepPartials();
  setInterval(sweepPartials, 15 * 60 * 1000).unref();
  scheduler.start();
  scheduleStatsRefresh();
  if (process.argv.includes('--open')) openBrowser(url);
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`\n  Port ${PORT} is already in use. Is OpenQueue already running? Close it, or set a different port with PORT=4000.\n`);
  else console.error(e);
  process.exit(1);
});

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
