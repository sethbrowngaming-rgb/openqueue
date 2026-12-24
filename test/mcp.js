'use strict';
// Drives mcp.js the way Claude does (JSON-RPC over stdio) against a real OpenQueue in test mode.
//   node test/mcp.js
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const APP = 4721;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'oq-mcp-'));
let passed = 0;
const failures = [];
const check = (name, cond, extra) => {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failures.push(name); console.log(`  FAIL ${name}${extra ? `  -> ${extra}` : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startApp() {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(APP), OQ_DATA: DATA, OQ_DRYRUN: '1', OQ_TICK_MS: '300' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (d) => process.stderr.write(`[app] ${d}`));
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { if (String(d).includes('running at')) resolve(child); });
    child.on('exit', (c) => reject(new Error(`app exited early (${c})`)));
  });
}

function startMcp(url) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'mcp.js')], {
    env: { ...process.env, OPENQUEUE_URL: url }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  const stray = [];
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let m;
    try { m = JSON.parse(line); } catch { stray.push(line); return; }
    const p = pending.get(m.id);
    if (p) { pending.delete(m.id); p(m); }
  });
  let n = 0;
  const rpc = (method, params) => new Promise((resolve) => {
    const id = ++n;
    pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const notify = (method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  const call = async (name, args = {}) => {
    const r = await rpc('tools/call', { name, arguments: args });
    const text = r.result ? r.result.content[0].text : r.error.message;
    let data = null;
    try { data = JSON.parse(text); } catch { /* plain text error */ }
    return { isError: !!(r.result && r.result.isError) || !!r.error, text, data };
  };
  return { child, rpc, notify, call, stray };
}

(async () => {
  let app;
  let mcp;
  try {
    const clip = path.join(DATA, 'clip.mp4');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=540x960:rate=24', '-t', '1', '-pix_fmt', 'yuv420p', clip]);

    // OpenQueue is not running yet: the connector must say so plainly.
    mcp = startMcp(`http://localhost:${APP}`);
    const init = await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    mcp.notify('notifications/initialized');
    check('initialize answers with the requested protocol version', init.result && init.result.protocolVersion === '2025-06-18' && init.result.serverInfo.name === 'openqueue');
    const list = await mcp.rpc('tools/list');
    const names = list.result.tools.map((t) => t.name);
    check('lists the tools', ['status', 'list_posts', 'upload_media', 'create_post', 'schedule_post', 'unschedule_post', 'publish_now', 'retry_post', 'get_analytics'].every((n) => names.includes(n)), names.join(','));
    check('every tool has an object input schema', list.result.tools.every((t) => t.inputSchema && t.inputSchema.type === 'object'));
    const down = await mcp.call('status');
    check('says plainly when OpenQueue is not running', down.isError && /not running/i.test(down.text), down.text);
    check('unknown method is an error, not a crash', !!(await mcp.rpc('nope/nothing')).error);

    app = await startApp();
    const st = await mcp.call('status');
    check('status reports test mode and the PC time zone', !st.isError && st.data.test_mode === true && /[+-]\d\d:\d\d$/.test(st.data.pc_local_time_now) && !!st.data.pc_time_zone, st.text);

    const soon = new Date(Date.now() + 3600e3).toISOString();
    const bad = await mcp.call('upload_media', { path: path.join(DATA, 'missing.mp4') });
    check('upload of a missing file is refused clearly', bad.isError && /no file/.test(bad.text), bad.text);
    const evil = path.join(DATA, 'notes.txt');
    fs.writeFileSync(evil, 'hello');
    check('upload of a non-media file is refused', (await mcp.call('upload_media', { path: evil })).isError);
    check('relative upload path is refused', (await mcp.call('upload_media', { path: 'clip.mp4' })).isError);

    const up = await mcp.call('upload_media', { path: clip });
    check('uploads a video from a path', !up.isError && up.data.media_id && up.data.kind === 'video' && up.data.size_bytes === fs.statSync(clip).size, up.text);
    const mediaId = up.data.media_id;

    check('rejects a time without a zone offset', (await mcp.call('create_post', { networks: ['tiktok'], media_id: mediaId, scheduled_at: '2030-01-01T10:00:00' })).isError);
    const past = await mcp.call('create_post', { networks: ['tiktok'], media_id: mediaId, scheduled_at: '2020-01-01T10:00:00Z' });
    check('refuses a time in the past instead of posting right away', past.isError && /publish_now/.test(past.text), past.text);
    check('nothing was created by the refused calls', (await mcp.call('list_posts')).data.total === 0);

    const noTitle = await mcp.call('create_post', { networks: ['youtube'], media_id: mediaId, text: 'x', scheduled_at: soon });
    check('scheduling is refused when YouTube has no title, and no draft is left behind', noTitle.isError && /title/i.test(noTitle.text) && (await mcp.call('list_posts')).data.total === 0, noTitle.text);

    const draft = await mcp.call('create_post', { networks: ['tiktok', 'threads'], media_id: mediaId, text: 'Draft caption' });
    check('no time means a draft', !draft.isError && draft.data.saved === 'draft' && draft.data.post.status === 'draft', draft.text);

    const sched = await mcp.call('create_post', {
      networks: ['youtube', 'tiktok', 'facebook', 'instagram'], media_id: mediaId, text: 'Hello from Claude', scheduled_at: soon,
      text_overrides: { tiktok: 'Short TikTok caption' },
      youtube: { title: 'My Short', tags: ['#games', 'indie'], privacy: 'unlisted', contains_ai_content: true },
      tiktok: { privacy: 'SELF_ONLY', contains_ai_content: true }, facebook: { kind: 'video' },
    });
    check('schedules a post for several networks', !sched.isError && sched.data.saved === 'scheduled' && sched.data.post.status === 'scheduled' && Object.keys(sched.data.post.networks).length === 4, sched.text);
    check('warns that test mode posts nothing', /test mode/.test(String(sched.data && sched.data.note)));
    check('keeps the exact time asked for', Math.abs(Date.parse(sched.data.will_post_at) - Date.parse(soon)) < 1000);

    const raw = (await (await fetch(`http://localhost:${APP}/api/posts`)).json()).posts.find((p) => p.id === sched.data.post.id);
    check('per-network settings reached OpenQueue', raw.targets.youtube.title === 'My Short' && raw.targets.youtube.privacy === 'unlisted' &&
      raw.targets.youtube.tags.join() === 'games,indie' && raw.targets.tiktok.privacy === 'SELF_ONLY' && raw.targets.tiktok.text === 'Short TikTok caption' &&
      raw.targets.facebook.kind === 'video' && raw.targets.youtube.text === null);
    check('the AI-content flags reach YouTube and TikTok', raw.targets.youtube.synthetic === true && raw.targets.tiktok.aigc === true);
    const plain = (await (await fetch(`http://localhost:${APP}/api/posts`)).json()).posts.find((p) => p.id === draft.data.post.id);
    check('AI-content flags stay off unless asked', plain.targets.tiktok.aigc === false);

    const upcoming = await mcp.call('list_posts', { status: 'scheduled' });
    check('lists scheduled posts', upcoming.data.total === 1 && upcoming.data.posts[0].id === sched.data.post.id);

    const moved = await mcp.call('schedule_post', { post_id: draft.data.post.id, scheduled_at: new Date(Date.now() + 7200e3).toISOString() });
    check('schedules an existing draft', !moved.isError && moved.data.post.status === 'scheduled', moved.text);
    const back = await mcp.call('unschedule_post', { post_id: draft.data.post.id });
    check('takes a post back to draft', !back.isError && back.data.post.status === 'draft', back.text);

    const refused = await mcp.call('publish_now', { post_id: sched.data.post.id });
    check('publish_now refuses without confirm', refused.isError && /confirm/.test(refused.text));
    check('publish_now refuses confirm that is not exactly true', (await mcp.call('publish_now', { post_id: sched.data.post.id, confirm: 'yes' })).isError);
    check('the refused calls did not post anything', (await mcp.call('list_posts', { status: 'scheduled' })).data.total === 1);

    const now = await mcp.call('publish_now', { post_id: sched.data.post.id, confirm: true });
    check('publish_now with confirm starts the post', !now.isError && now.data.started === true, now.text);
    let done;
    for (let i = 0; i < 60 && !done; i++) {
      await sleep(250);
      const l = await mcp.call('list_posts', { status: 'published' });
      done = l.data.posts.find((p) => p.id === sched.data.post.id);
    }
    check('the test-mode post completes on every network', !!done && Object.values(done.networks).every((r) => r.status === 'published'), JSON.stringify(done));

    check('unknown post id is a clear error', /no longer exists/.test((await mcp.call('unschedule_post', { post_id: 'zzzz' })).text));
    check('missing media is cleaned up', (await mcp.call('create_post', { networks: ['threads'], media_id: 'nope', text: 'x' })).isError && (await mcp.call('list_posts')).data.total === 2);
    const an = await mcp.call('get_analytics');
    check('reads analytics', !an.isError, an.text);
    check('nothing but JSON-RPC was written to stdout', mcp.stray.length === 0, mcp.stray.join('|'));
  } catch (e) {
    failures.push(`crashed: ${e.stack || e}`);
    console.log(`  FAIL crashed: ${e.stack || e}`);
  } finally {
    if (mcp) mcp.child.kill();
    if (app) app.kill();
    fs.rmSync(DATA, { recursive: true, force: true });
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
