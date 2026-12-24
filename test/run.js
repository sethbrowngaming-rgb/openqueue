'use strict';
// End-to-end test: starts a mock of every platform and the real app, then drives the app over HTTP.
//   node test/run.js
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createMock } = require('./mock');

const MOCK = 4710;
const APP = 4711;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'oq-test-'));
const base = `http://127.0.0.1:${MOCK}`;
let child;
let passed = 0;
const failures = [];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function check(name, cond, extra) {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failures.push(name); console.log(`  FAIL ${name}${extra ? `  -> ${extra}` : ''}`); }
}

function startApp() {
  child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(APP), OQ_DATA: DATA, OQ_TICK_MS: '300', OQ_POLL_MS: '40', OQ_BACKOFF_MS: '700',
      OQ_BASE_GRAPH: `${base}/graph`, OQ_BASE_GRAPH_VIDEO: `${base}/graphvideo`, OQ_BASE_THREADS: `${base}/threads`, OQ_BASE_THREADS_OAUTH: `${base}/threadsauth`,
      OQ_BASE_GOOGLE_API: `${base}/gapi`, OQ_BASE_GOOGLE_OAUTH: `${base}/gtoken`, OQ_BASE_TIKTOK: `${base}/tt`,
      OQ_BASE_COPYLEAKS_ID: `${base}/cl-id`, OQ_BASE_COPYLEAKS: `${base}/cl-api`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (d) => process.stderr.write(`[app] ${d}`));
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { if (String(d).includes('running at')) resolve(); });
    child.on('exit', (c) => reject(new Error(`app exited early (${c})`)));
  });
}
const stopApp = () => new Promise((r) => { child.removeAllListeners('exit'); child.on('exit', r); child.kill('SIGTERM'); });

async function api(method, url, body, headers = {}) {
  const res = await fetch(`http://localhost:${APP}${url}`, {
    method, headers: { 'X-OpenQueue': '1', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
const mockLog = async () => (await fetch(`${base}/_log`)).json();
const mockPost = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

async function waitFor(fn, label, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await sleep(100);
  }
}
const getPost = async (id) => (await api('GET', '/api/posts')).data.posts.find((p) => p.id === id);
const waitStatus = (id, statuses) => waitFor(async () => { const p = await getPost(id); return statuses.includes(p.status) ? p : null; }, `post ${id} to become ${statuses}`);

// A request with a custom Host header, like a tunnel would send.
function rawGet(pathname, host) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: APP, path: pathname, headers: { Host: host } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

const targets = (enabled, extra = {}) => {
  const t = {};
  for (const n of ['youtube', 'instagram', 'tiktok', 'facebook', 'threads']) t[n] = { enabled: enabled.includes(n), ...(extra[n] || {}) };
  return t;
};

async function main() {
  const { server } = await createMock(MOCK);
  await startApp();
  console.log(`App on :${APP}, mock on :${MOCK}, data in ${DATA}\n`);

  /* ---------------------------------------------------------- security */
  console.log('Security');
  check('state answers on localhost', (await api('GET', '/api/state')).status === 200);
  check('state refused through a tunnel host', (await rawGet('/api/state', 'abc.trycloudflare.com')).status === 403);
  check('page refused through a tunnel host', (await rawGet('/', 'abc.trycloudflare.com')).status === 403);
  check('writes need the page header', (await api('PUT', '/api/settings', { dryRun: true }, { 'X-OpenQueue': '' })).status === 403);
  check('unknown public file is a 404', (await rawGet('/pub/abcdef/none.mp4', 'abc.trycloudflare.com')).status === 404);

  /* ----------------------------------------------------------- setup */
  console.log('\nSettings');
  let r = await api('PUT', '/api/settings', {
    publicBaseUrl: 'https://tunnel.example.test',
    networks: {
      youtube: { clientId: 'cid', clientSecret: 'csecret', refreshToken: 'rtoken' },
      instagram: { igUserId: 'IGUSER', token: 'igtok' },
      facebook: { pageId: 'PAGE', token: 'fbtok' },
      threads: { userId: 'TUSER', token: 'thtok' },
      tiktok: { clientKey: 'ck', clientSecret: 'cs', accessToken: 'ttat', refreshToken: 'ttrt', expiresAt: Date.now() + 3600000 },
    },
    copyleaks: { enabled: true, email: 'a@b.c', apiKey: 'clkey' },
  });
  check('settings saved', r.status === 200);
  check('every network reports connected', ['youtube', 'instagram', 'facebook', 'threads', 'tiktok'].every((n) => r.data.connected[n]));
  check('secrets are masked in responses', r.data.settings.networks.youtube.clientSecret !== 'csecret' && r.data.settings.networks.instagram.token !== 'igtok');
  r = await api('PUT', '/api/settings', { networks: { instagram: { token: r.data.settings.networks.instagram.token } } });
  check('sending the mask back does not overwrite a secret', JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8')).settings.networks.instagram.token === 'igtok');
  for (const [n, label] of [['youtube', 'Channel: Test Channel'], ['instagram', 'Account: @testgram'], ['facebook', 'Page: Test Page'], ['threads', 'Account: @testthreads'], ['tiktok', 'Account: Test Tok']]) {
    const c = await api('POST', `/api/networks/${n}/check`);
    check(`test connection: ${n}`, c.status === 200 && c.data.label === label, JSON.stringify(c.data));
  }

  /* ----------------------------------------------------------- upload */
  console.log('\nUpload');
  const mp4 = path.join(DATA, 'sample.mp4');
  try {
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=540x960:rate=24', '-t', '2', '-pix_fmt', 'yuv420p', mp4]);
  } catch { fs.writeFileSync(mp4, Buffer.alloc(200000, 7)); }
  const bytes = fs.readFileSync(mp4);
  const up = await fetch(`http://localhost:${APP}/api/upload?name=${encodeURIComponent('My Clip (final).mp4')}`, { method: 'POST', headers: { 'X-OpenQueue': '1' }, body: bytes });
  const media = (await up.json()).media;
  check('video uploaded', up.status === 200 && media && media.size === bytes.length, JSON.stringify(media));
  check('file name is made safe', media && !/[()]/.test(media.name));
  const bad = await fetch(`http://localhost:${APP}/api/upload?name=evil.exe`, { method: 'POST', headers: { 'X-OpenQueue': '1' }, body: 'x' });
  check('other file types are refused', bad.status === 400);
  const range = await fetch(`http://localhost:${APP}/media/${media.file}`, { headers: { Range: 'bytes=0-9' } });
  check('video preview supports range requests', range.status === 206 && (await range.arrayBuffer()).byteLength === 10);

  /* ------------------------------------------------------- validation */
  console.log('\nValidation');
  let v = await api('POST', '/api/validate', { text: 'hi', media: [], targets: targets(['youtube', 'tiktok']) });
  check('YouTube and TikTok need a video', v.data.errors.some((e) => /YouTube needs a video/.test(e)) && v.data.errors.some((e) => /TikTok needs a video/.test(e)));
  v = await api('POST', '/api/validate', { text: 'x'.repeat(501), media: [], targets: targets(['threads']) });
  check('Threads 500 character limit', v.data.errors.some((e) => /500/.test(e)));
  v = await api('POST', '/api/validate', { text: 'hi', media: [{ id: media.id }], targets: targets(['youtube'], { youtube: { title: '' } }) });
  check('YouTube title is required', v.data.errors.some((e) => /title/.test(e)));
  if (media.width) {
    const wide = await api('POST', '/api/validate', { text: 'hi', media: [{ id: media.id }], targets: targets(['instagram']) });
    check('vertical video has no aspect warning', !wide.data.warnings.some((w) => /vertical/.test(w)));
  }

  /* ------------------------------------------------ happy path, all five */
  console.log('\nPublish to all five networks');
  await mockPost('/_reset');
  let c = await api('POST', '/api/posts', {
    text: 'Tidebreak Courier trailer is up. Trim the sail, read the tide.',
    media: [{ id: media.id }],
    targets: targets(['youtube', 'instagram', 'tiktok', 'facebook', 'threads'], {
      youtube: { title: 'Tidebreak Courier - Official Trailer', tags: ['godot', 'indiedev'], synthetic: true },
      tiktok: { aigc: true, privacy: 'PUBLIC_TO_EVERYONE' },
      threads: { text: 'Tidebreak Courier trailer is up.' },
    }),
  });
  const id1 = c.data.post.id;
  r = await api('POST', `/api/posts/${id1}/schedule`, { scheduledAt: new Date(Date.now() + 1200).toISOString() });
  check('scheduled', r.status === 200 && r.data.post.status === 'scheduled', JSON.stringify(r.data));
  let p1 = await waitStatus(id1, ['published', 'failed', 'partial']);
  check('post published everywhere', p1.status === 'published', JSON.stringify(Object.fromEntries(Object.entries(p1.results).map(([k, x]) => [k, x.error || x.status]))));
  check('YouTube id and Shorts link', p1.results.youtube.remoteId === 'yt123' && /shorts\/yt123/.test(p1.results.youtube.url || ''));
  check('Instagram permalink', /instagram\.com\/reel\/media1/.test(p1.results.instagram.url || ''));
  check('Facebook reel id', p1.results.facebook.remoteId === 'vreel1');
  check('Threads permalink', /threads\.net/.test(p1.results.threads.url || ''));
  check('TikTok video id from status check', p1.results.tiktok.remoteId === '7000000000000000001');
  let log = await mockLog();
  const yInit = log.find((l) => l.path === '/gapi/upload/youtube/v3/videos');
  check('YouTube snippet and status sent', yInit && yInit.body.snippet.title === 'Tidebreak Courier - Official Trailer' && yInit.body.snippet.tags.join() === 'godot,indiedev' && yInit.body.status.containsSyntheticMedia === true && yInit.body.status.selfDeclaredMadeForKids === false);
  check('YouTube description gets #Shorts', !media.duration || /#Shorts/.test(yInit.body.snippet.description));
  check('YouTube sends the whole file', log.find((l) => l.path === '/gupload/1').bytes === bytes.length);
  const igUp = log.find((l) => l.path === '/upload/ig');
  check('Instagram resumable upload headers', igUp && /^OAuth /.test(igUp.headers.authorization) && igUp.headers.offset === '0' && Number(igUp.headers.file_size) === bytes.length && igUp.bytes === bytes.length);
  check('Instagram asks for a Reel', log.find((l) => l.path === '/graph/v23.0/IGUSER/media').body.media_type === 'REELS');
  const th = log.find((l) => l.path === '/threads/TUSER/threads');
  check('Threads pulls the file from the public link', th && th.body.video_url.startsWith('https://tunnel.example.test/pub/') && th.body.text === 'Tidebreak Courier trailer is up.');
  check('Threads gets its own caption, others the main one', log.find((l) => l.path === '/graph/v23.0/IGUSER/media').body.caption === 'Tidebreak Courier trailer is up. Trim the sail, read the tide.');
  const ttInit = log.find((l) => l.path === '/tt/v2/post/publish/video/init/');
  check('TikTok init declares size and AI flag', ttInit && ttInit.body.source_info.video_size === bytes.length && ttInit.body.post_info.is_aigc === true);
  check('TikTok falls back to an allowed audience', ttInit.body.post_info.privacy_level === 'SELF_ONLY');
  check('TikTok upload used a valid Content-Range', log.some((l) => l.path === '/ttupload' && l.headers['content-range'] === `bytes 0-${bytes.length - 1}/${bytes.length}`));
  check('Facebook reel uploaded with OAuth header', log.some((l) => l.path === '/upload/fbreel' && /^OAuth /.test(l.headers.authorization)));

  const token = JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8')).posts.find((p) => p.id === id1).pubToken;
  const pub = await rawGet(`/pub/${token}/${media.file}`, 'tunnel.example.test');
  check('public link serves the file to a tunnel host', pub.status === 200 && pub.body.length === bytes.length);

  /* ----------------------------------------------------- retry (transient) */
  console.log('\nRetries');
  await mockPost('/_reset');
  await mockPost('/_rule', { match: '/threads/TUSER/threads', method: 'POST', status: 500, body: { error: { message: 'Service unavailable', code: 2, is_transient: true } }, times: 1 });
  c = await api('POST', '/api/posts', { text: 'Retry me', media: [], targets: targets(['threads', 'facebook']) });
  const id2 = c.data.post.id;
  await api('POST', `/api/posts/${id2}/publish`);
  let p2 = await waitFor(async () => { const p = await getPost(id2); return p.results.facebook && p.results.facebook.status === 'published' && p.results.threads && p.results.threads.status === 'failed' ? p : null; }, 'threads first failure');
  check('transient failure is scheduled for retry', p2.status === 'scheduled' && !!p2.results.threads.nextAttemptAt && p2.results.threads.fatal === false);
  check('the other network is not affected', p2.results.facebook.status === 'published');
  p2 = await waitStatus(id2, ['published', 'failed', 'partial']);
  check('retry succeeds on its own', p2.status === 'published' && p2.results.threads.attempts === 2, JSON.stringify(p2.results.threads));
  log = await mockLog();
  check('Facebook was not posted twice', log.filter((l) => l.path === '/graph/v23.0/PAGE/feed').length === 1);

  /* ------------------------------------------ Threads ID typed as a username */
  console.log('\nThreads account ID');
  await mockPost('/_reset');
  await api('PUT', '/api/settings', { networks: { threads: { userId: 'sethb16o8' } } });
  c = await api('POST', '/api/posts', { text: 'Username in the ID box', media: [], targets: targets(['threads']) });
  const idU = c.data.post.id;
  await api('POST', `/api/posts/${idU}/publish`);
  const pU = await waitStatus(idU, ['published', 'failed', 'partial']);
  check('a username in the Threads ID box is replaced by the real ID from the token', pU.status === 'published', JSON.stringify(pU.results.threads));
  log = await mockLog();
  check('the post went to the real account ID, not the username', log.some((l) => l.path === '/threads/TUSER/threads') && !log.some((l) => /sethb16o8/.test(l.path)));
  check('the real ID was saved', JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8')).settings.networks.threads.userId === 'TUSER');
  r = await api('PUT', '/api/settings', { networks: { threads: { userId: '' } } });
  check('Threads counts as connected with just a token', r.data.connected.threads === true);

  /* ------------------------------------------------------ setup guide */
  console.log('\nSetup guide');
  const guideRes = await fetch(`http://localhost:${APP}/guide`);
  const guideHtml = await guideRes.text();
  check('the guide opens inside the app', guideRes.status === 200 && /text\/html/.test(guideRes.headers.get('content-type')) && /Connect your accounts to OpenQueue/.test(guideHtml));
  const anchors = ['basics', 'tunnel', 'youtube', 'tiktok', 'facebook', 'threads', 'problems'];
  check('every network has its own section', anchors.every((a) => guideHtml.includes(`id="${a}"`)));
  const linked = [...guideHtml.matchAll(/href="#([a-z]+)"/g)].map((m) => m[1]);
  check('every link inside the guide points at a real section', linked.length > 8 && linked.every((a) => guideHtml.includes(`id="${a}"`)), linked.filter((a) => !guideHtml.includes(`id="${a}"`)).join(','));
  check('the guide holds no keys or secrets', !/(AIza|GOCSPX|EAA[A-Za-z0-9]{20}|sbaw[a-z0-9]{10})/.test(guideHtml));
  check('the guide is not served through a tunnel host', (await rawGet('/guide', 'abc.trycloudflare.com')).status === 403);
  check('the Settings page links to the guide', /How to get these/.test(fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8')) && /Open the setup guide/.test(fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8')));
  const recRes = await fetch(`http://localhost:${APP}/reconnect`);
  const recHtml = await recRes.text();
  check('the re-enter page opens inside the app', recRes.status === 200 && /text\/html/.test(recRes.headers.get('content-type')) && /Already set up\? Re-enter your info/.test(recHtml));
  check('/reconnect.html opens the same page', (await (await fetch(`http://localhost:${APP}/reconnect.html`)).text()) === recHtml);
  const recAnchors = ['which', 'reconnect', 'newpc', 'tunnel', 'newsecret', 'hosted', 'done'];
  check('the re-enter page has every case it lists', recAnchors.every((a) => recHtml.includes(`id="${a}"`)));
  const recLinks = [...recHtml.matchAll(/href="#([a-z]+)"/g)].map((m) => m[1]);
  check('every link inside the re-enter page points at a real section', recLinks.length > 5 && recLinks.every((a) => recHtml.includes(`id="${a}"`)), recLinks.filter((a) => !recHtml.includes(`id="${a}"`)).join(','));
  const toGuide = [...recHtml.matchAll(/href="setup\.html#([a-z]+)"/g)].map((m) => m[1]);
  check('links from the re-enter page into the guide hit real sections', toGuide.length >= 3 && toGuide.every((a) => guideHtml.includes(`id="${a}"`)), toGuide.filter((a) => !guideHtml.includes(`id="${a}"`)).join(','));
  check('the guide links to the re-enter page', /href="reconnect\.html"/.test(guideHtml));
  check('the re-enter page holds no keys or secrets', !/(AIza|GOCSPX|EAA[A-Za-z0-9]{20}|sbaw[a-z0-9]{10})/.test(recHtml));
  check('the re-enter page is not served through a tunnel host', (await rawGet('/reconnect', 'abc.trycloudflare.com')).status === 403);
  check('the Settings page links to the re-enter page', /Re-enter your info/.test(fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8')));
  // The guide pages link to each other by file name, so every such link must open inside the app.
  const wfRes = await fetch(`http://localhost:${APP}/workflow`);
  const wfHtml = await wfRes.text();
  check('the article-to-video page opens inside the app', wfRes.status === 200 && /Post a video for every article/.test(wfHtml));
  const tmplRes = await fetch(`http://localhost:${APP}/article-to-video-template.md`);
  const tmplText = await tmplRes.text();
  check('the template opens as plain text', tmplRes.status === 200 && /text\/markdown/.test(tmplRes.headers.get('content-type')) && /Article to video to post/.test(tmplText));
  const unesc = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const embedded = unesc((/<pre class="tmpl"><code>([\s\S]*?)<\/code><\/pre>/.exec(wfHtml) || [])[1] || '');
  check('the template on the page is the same as the template file', embedded.trim() === tmplText.trim());
  const wfAnchors = ['flow', 'need', 'setup', 'run', 'rules', 'template', 'custom', 'problems'];
  check('the article-to-video page has every section it lists', wfAnchors.every((a) => wfHtml.includes(`id="${a}"`)));
  const wfLinks = [...wfHtml.matchAll(/href="#([a-z]+)"/g)].map((m) => m[1]);
  check('every link inside the article-to-video page points at a real section', wfLinks.length > 6 && wfLinks.every((a) => wfHtml.includes(`id="${a}"`)));
  let badLinks = [];
  for (const [name, html] of [['guide', guideHtml], ['reconnect', recHtml], ['workflow', wfHtml]]) {
    for (const m of html.matchAll(/href="([a-z-]+\.(?:html|md))(#[a-z]+)?"/g)) {
      const r = await fetch(`http://localhost:${APP}/${m[1]}`);
      const body = await r.text();
      if (r.status !== 200 || (m[2] && m[1].endsWith('.html') && !body.includes(`id="${m[2].slice(1)}"`))) badLinks.push(`${name} -> ${m[1]}${m[2] || ''}`);
    }
  }
  check('every link between the guide pages opens inside the app', badLinks.length === 0, badLinks.join(', '));
  check('the guide and the article-to-video page link to each other', /href="workflow\.html"/.test(guideHtml) && /href="setup\.html"/.test(wfHtml));
  check('the article-to-video page holds no keys or secrets', !/(AIza|GOCSPX|EAA[A-Za-z0-9]{20}|sbaw[a-z0-9]{10})/.test(wfHtml));
  check('the article-to-video page is not served through a tunnel host', (await rawGet('/workflow', 'abc.trycloudflare.com')).status === 403);
  // Every button the page tells people to press must exist somewhere in the app.
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const named = ['Reconnect', 'Test connection', 'Save settings', 'Retry failed networks', 'Connect Facebook + Instagram', 'Connect Threads', 'Public link'];
  check('the buttons the re-enter page names exist in the app', named.every((n) => appJs.includes(n.replace('Connect Facebook + Instagram', 'Facebook + Instagram').replace('Connect Threads', 'Threads'))), named.filter((n) => !appJs.includes(n)).join(','));

  /* --------------------------------------------------- sign-in buttons */
  console.log('\nSign-in buttons (Facebook, Instagram, Threads)');
  const dbNets = () => JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8')).settings.networks;
  const hop = (p) => fetch(`http://localhost:${APP}${p}`, { redirect: 'manual' });
  const startFb = async (via) => {
    const res = await hop(`/oauth/facebook/start${via ? `?via=${via}` : ''}`);
    return { res, loc: res.headers.get('location') ? new URL(res.headers.get('location')) : null };
  };

  let s0 = await hop('/oauth/facebook/start');
  check('Facebook asks for the app keys before signing in', s0.status === 200 && /App ID/.test(await s0.text()));
  await api('PUT', '/api/settings', { networks: { facebook: { appId: 'APPID', appSecret: 'APPSECRET' }, threads: { appId: 'TAPP', appSecret: 'TSECRET' } } });

  let { res: fr, loc } = await startFb();
  const scopes = (loc && loc.searchParams.get('scope') || '').split(',');
  check('Facebook opens its own sign-in window', fr.status === 302 && loc.hostname === 'www.facebook.com' && loc.searchParams.get('client_id') === 'APPID');
  check('it asks for every permission posting needs', ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'instagram_content_publish'].every((x) => scopes.includes(x)));
  check('it comes back to this PC by default', loc.searchParams.get('redirect_uri') === `http://localhost:${APP}/oauth/facebook/callback`);
  check('it can come back through the tunnel instead', (await startFb('tunnel')).loc.searchParams.get('redirect_uri') === 'https://tunnel.example.test/oauth/facebook/callback');
  check('the state shows both addresses to add in the Meta app', (await api('GET', '/api/state')).data.altRedirects.facebook.url === 'https://tunnel.example.test/oauth/facebook/callback');

  // Signing in as someone who may not create content on the Page: connects, but warns.
  await mockPost('/_reset');
  await mockPost('/_rule', { match: '/me/accounts', status: 200, body: { data: [{ id: 'PAGE', name: 'Test Page', access_token: 'fbtok', tasks: ['ANALYZE'], instagram_business_account: { id: 'IGUSER', username: 'testgram' } }] } });
  ({ loc } = await startFb());
  let html = await (await hop(`/oauth/facebook/callback?code=abc&state=${loc.searchParams.get('state')}`)).text();
  check('a login that cannot post is warned about', /not allowed to create content/.test(html), html.slice(0, 300));

  // Several Pages: the person chooses.
  await mockPost('/_reset');
  await mockPost('/_rule', { match: '/me/accounts', status: 200, body: { data: [
    { id: 'PAGE', name: 'Test Page', access_token: 'fbtok', tasks: ['CREATE_CONTENT'], instagram_business_account: { id: 'IGUSER', username: 'testgram' } },
    { id: 'OTHER', name: 'Other Page', access_token: 'othertok', tasks: ['CREATE_CONTENT'] },
  ] } });
  ({ loc } = await startFb());
  html = await (await hop(`/oauth/facebook/callback?code=abc&state=${loc.searchParams.get('state')}`)).text();
  const pickLink = /pick\?id=([a-f0-9]+)&n=1/.exec(html);
  check('with two Pages the person is asked which one', /Other Page/.test(html) && /Test Page/.test(html) && !!pickLink);
  html = await (await hop(`/oauth/facebook/pick?id=${pickLink[1]}&n=1`)).text();
  check('the chosen Page is saved', dbNets().facebook.pageId === 'OTHER' && dbNets().facebook.token === 'othertok' && /Other Page/.test(html));
  check('an Instagram account set up before keeps working through the new Page token', dbNets().instagram.igUserId === 'IGUSER' && dbNets().instagram.token === 'othertok');
  check('a choice link works only once', /expired/.test(await (await hop(`/oauth/facebook/pick?id=${pickLink[1]}&n=1`)).text()));

  // The normal case: one Page with an Instagram account.
  await mockPost('/_reset');
  ({ loc } = await startFb());
  const fbState = loc.searchParams.get('state');
  fr = await hop(`/oauth/facebook/callback?code=abc&state=${fbState}`);
  html = await fr.text();
  check('Facebook sign-in finishes', fr.status === 200 && /Test Page/.test(html) && /@testgram/.test(html), html.slice(0, 300));
  check('Page ID, Page token and Instagram account were all filled in', dbNets().facebook.pageId === 'PAGE' && dbNets().facebook.pageName === 'Test Page' && dbNets().facebook.token === 'fbtok' && dbNets().instagram.igUserId === 'IGUSER' && dbNets().instagram.username === 'testgram' && dbNets().instagram.token === 'fbtok');
  log = await mockLog();
  check('the short sign-in was swapped for a long-lived one first', log.some((l) => l.query.grant_type === 'fb_exchange_token' && l.query.fb_exchange_token === 'SHORTUSER'));
  check('the same sign-in link cannot be used twice', /expired/.test(await (await hop(`/oauth/facebook/callback?code=abc&state=${fbState}`)).text()));
  check('a made-up link is refused', /expired/.test(await (await hop('/oauth/facebook/callback?code=abc&state=nope')).text()));
  check('cancelling is handled', /cancelled/i.test(await (await hop('/oauth/facebook/callback?error=access_denied&error_description=No')).text()));
  r = await api('POST', '/api/networks/facebook/check');
  check('Facebook Test connection passes with what sign-in saved', r.status === 200 && /Test Page/.test(r.data.label), JSON.stringify(r.data));
  r = await api('POST', '/api/networks/instagram/check');
  check('Instagram Test connection passes too', r.status === 200 && /testgram/.test(r.data.label), JSON.stringify(r.data));
  check('the app secret is never sent back to the page', (await api('GET', '/api/state')).data.settings.networks.facebook.appSecret !== 'APPSECRET');

  // Threads: https address by default (it wants one), this PC on request.
  const thStart = await hop('/oauth/threads/start');
  const tl = new URL(thStart.headers.get('location'));
  check('Threads opens its own sign-in window', thStart.status === 302 && /threads\.(com|net)$/.test(tl.hostname) && tl.searchParams.get('client_id') === 'TAPP');
  check('Threads asks to post and read numbers', ['threads_basic', 'threads_content_publish', 'threads_manage_insights'].every((x) => tl.searchParams.get('scope').split(',').includes(x)));
  check('Threads comes back through the tunnel when one is set', tl.searchParams.get('redirect_uri') === 'https://tunnel.example.test/oauth/threads/callback');
  check('and through this PC on request', new URL((await hop('/oauth/threads/start?via=local')).headers.get('location')).searchParams.get('redirect_uri') === `http://localhost:${APP}/oauth/threads/callback`);
  await mockPost('/_reset');
  html = await (await hop(`/oauth/threads/callback?code=tcode&state=${tl.searchParams.get('state')}`)).text();
  check('Threads sign-in finishes', /Threads connected/.test(html) && /@testthreads/.test(html), html.slice(0, 300));
  check('the long-lived token, numeric ID and name were saved', dbNets().threads.token === 'thtok' && dbNets().threads.userId === 'TUSER' && dbNets().threads.username === 'testthreads' && !!dbNets().threads.tokenRefreshedAt);
  r = await api('POST', '/api/networks/threads/check');
  check('Threads Test connection passes', r.status === 200 && /testthreads/.test(r.data.label), JSON.stringify(r.data));
  check('Threads refuses a bad code with a readable message', /Could not finish/.test(await (await hop(`/oauth/threads/callback?code=bad&state=${(await (async () => { const t = await hop('/oauth/threads/start'); return new URL(t.headers.get('location')).searchParams.get('state'); })())}`)).text()));

  /* ------------------------------------------------ fatal error + manual retry */
  await mockPost('/_reset');
  await mockPost('/_rule', { match: '/graph/v23.0/PAGE/feed', method: 'POST', status: 400, body: { error: { message: 'Invalid OAuth access token.', code: 190 } }, times: 1 });
  c = await api('POST', '/api/posts', { text: 'Needs a better token', media: [], targets: targets(['facebook']) });
  const id3 = c.data.post.id;
  await api('POST', `/api/posts/${id3}/publish`);
  let p3 = await waitStatus(id3, ['failed', 'partial', 'published']);
  check('bad token fails without retrying', p3.status === 'failed' && p3.results.facebook.fatal === true && p3.results.facebook.attempts === 1 && /OAuth/.test(p3.results.facebook.error));
  await sleep(1500);
  check('and stays failed', (await getPost(id3)).results.facebook.attempts === 1);
  await api('POST', `/api/posts/${id3}/retry`);
  p3 = await waitStatus(id3, ['published', 'failed']);
  check('manual retry works', p3.status === 'published');

  /* ------------------------------------------------------- scheduling rules */
  console.log('\nScheduling rules');
  c = await api('POST', '/api/posts', { text: 'Past', media: [], targets: targets(['threads']) });
  const id4 = c.data.post.id;
  r = await api('POST', `/api/posts/${id4}/schedule`, { scheduledAt: new Date(Date.now() - 3 * 86400000).toISOString() });
  check('a time in the past means post now', r.status === 200 && Date.parse(r.data.post.scheduledAt) > Date.now() - 5000);
  await waitStatus(id4, ['published', 'failed']);
  r = await api('PUT', `/api/posts/${id4}`, { text: 'Edited after posting' });
  check('published posts cannot be edited', r.status === 409);
  c = await api('POST', '/api/posts', { text: 'No network', media: [], targets: targets([]) });
  r = await api('POST', `/api/posts/${c.data.post.id}/schedule`, { scheduledAt: new Date(Date.now() + 60000).toISOString() });
  check('scheduling without a network is refused', r.status === 400 && /network/i.test(r.data.error));
  const dup = await api('POST', `/api/posts/${id4}/duplicate`);
  check('duplicate makes a clean draft', dup.data.post.status === 'draft' && Object.keys(dup.data.post.results).length === 0);

  /* --------------------------------------------------------- analytics */
  console.log('\nAnalytics');
  r = await api('POST', '/api/analytics/refresh');
  check('refresh pulled numbers', r.data.count >= 4, JSON.stringify(r.data.errors));
  const a = (await api('GET', '/api/analytics')).data;
  check('YouTube numbers', a.byNetwork.youtube.views === 5000 && a.byNetwork.youtube.likes === 250);
  check('Instagram numbers', a.byNetwork.instagram.views === 1200 && a.byNetwork.instagram.likes === 40);
  check('TikTok numbers', a.byNetwork.tiktok.views === 777 && a.byNetwork.tiktok.shares === 4);
  check('Threads numbers add reposts and quotes', a.byNetwork.threads.views >= 300 && a.byNetwork.threads.shares >= 2);
  check('Facebook numbers', a.byNetwork.facebook.views === 900 && a.byNetwork.facebook.likes === 7);
  check('totals add up', a.totals.views === Object.values(a.byNetwork).reduce((s, x) => s + x.views, 0));
  check('follower counts', a.accounts.youtube && a.accounts.youtube.followers === 1234 && a.accounts.instagram.followers === 654);
  check('a trend series exists', a.series.youtube && a.series.youtube.length >= 1);

  /* ---------------------------------------------------------- copyleaks */
  console.log('\nCopyleaks');
  r = await api('POST', '/api/copyleaks/check', { text: 'short' });
  check('short text is skipped with a reason', r.data.skipped && /255/.test(r.data.skipped));
  r = await api('POST', '/api/copyleaks/check', { text: 'word '.repeat(80) });
  check('long text is scored', r.data.ai === 75 && r.data.human === 25, JSON.stringify(r.data));

  /* ---------------------------------------------------- restart recovery */
  console.log('\nRestart safety');
  c = await api('POST', '/api/posts', { text: 'Overdue while closed', media: [], targets: targets(['threads']) });
  const id5 = c.data.post.id;
  c = await api('POST', '/api/posts', { text: 'Interrupted upload', media: [], targets: targets(['threads']) });
  const id6 = c.data.post.id;
  await api('POST', `/api/posts/${id5}/schedule`, { scheduledAt: new Date(Date.now() + 3600000).toISOString() });
  await api('POST', `/api/posts/${id6}/schedule`, { scheduledAt: new Date(Date.now() + 3600000).toISOString() });
  await stopApp();
  const dbFile = path.join(DATA, 'db.json');
  const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  db.posts.find((p) => p.id === id5).scheduledAt = new Date(Date.now() - 30 * 3600000).toISOString();
  const p6 = db.posts.find((p) => p.id === id6);
  p6.status = 'publishing';
  p6.scheduledAt = new Date(Date.now() - 60000).toISOString();
  p6.results = { threads: { status: 'publishing', attempts: 1, log: [] } };
  fs.writeFileSync(dbFile, JSON.stringify(db));
  await mockPost('/_reset');
  await startApp();
  await sleep(1200);
  const p5 = await getPost(id5);
  check('a post 30 hours late is held as missed, not sent', p5.status === 'missed');
  const p6b = await getPost(id6);
  check('an interrupted upload is not silently repeated', p6b.status === 'failed' && /closed while this was uploading/.test(p6b.results.threads.error));
  check('nothing was sent to Threads on startup', !(await mockLog()).some((l) => l.path === '/threads/TUSER/threads'));
  r = await api('POST', `/api/posts/${id5}/publish`);
  const p5b = await waitStatus(id5, ['published', 'failed']);
  check('a missed post can be sent on request', p5b.status === 'published');

  /* ------------------------------------------------------------ test mode */
  console.log('\nTest mode');
  await api('PUT', '/api/settings', { dryRun: true });
  await mockPost('/_reset');
  c = await api('POST', '/api/posts', { text: 'Dry run', media: [{ id: media.id }], targets: targets(['youtube', 'instagram', 'tiktok', 'facebook', 'threads'], { youtube: { title: 'Dry' } }) });
  await api('POST', `/api/posts/${c.data.post.id}/publish`);
  const p7 = await waitStatus(c.data.post.id, ['published', 'failed']);
  check('test mode completes the schedule', p7.status === 'published' && Object.values(p7.results).every((x) => x.remoteId.startsWith('dry-')));
  check('test mode sends nothing out', (await mockLog()).filter((l) => !l.path.startsWith('/_')).length === 0);

  /* ------------------------------------------------------------- delete */
  const before = fs.readdirSync(path.join(DATA, 'media')).length;
  const dc = await api('POST', `/api/posts/${dup.data.post.id}/duplicate`);
  void dc;
  const delAll = (await api('GET', '/api/posts')).data.posts.filter((p) => p.media.length);
  for (const p of delAll) await api('DELETE', `/api/posts/${p.id}`);
  check('deleting every post that uses a file removes it', fs.readdirSync(path.join(DATA, 'media')).length < before);

  await stopApp();
  server.close();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) { console.log(`Failed: ${failures.join('; ')}`); process.exitCode = 1; }
  fs.rmSync(DATA, { recursive: true, force: true });
}

main().catch(async (e) => {
  console.error('\nTest run crashed:', e);
  try { if (child) child.kill('SIGKILL'); } catch { /* gone */ }
  process.exit(1);
});
