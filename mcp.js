#!/usr/bin/env node
'use strict';
// OpenQueue connector for Claude (Model Context Protocol, over stdio).
//
// It lets a Claude chat on this PC schedule posts in OpenQueue. It only talks to OpenQueue's own
// local address, so your network keys and tokens never leave OpenQueue and Claude never sees them.
// No packages to install. See "Use it from Claude" in the README for setup.
const http = require('http');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const BASE = new URL(process.env.OPENQUEUE_URL || 'http://localhost:3939');
const NETWORKS = ['youtube', 'instagram', 'tiktok', 'facebook', 'threads'];
const MEDIA_EXT = ['.mp4', '.mov', '.webm', '.m4v', '.jpg', '.jpeg', '.png'];
const MAX_UPLOAD = 2 * 1024 * 1024 * 1024;
const MIN_LEAD_MS = 30 * 1000;
const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];

/* ------------------------------------------------------------ talking to OpenQueue */

function request(method, urlPath, { json, file, size } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { 'X-OpenQueue': '1' };
    let body = null;
    if (json !== undefined) {
      body = Buffer.from(JSON.stringify(json));
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = body.length;
    } else if (file) {
      headers['Content-Type'] = 'application/octet-stream';
      headers['Content-Length'] = size;
    }
    const req = http.request({ hostname: BASE.hostname, port: BASE.port || 80, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data;
        try { data = JSON.parse(text); } catch { data = { error: text.slice(0, 300) }; }
        if (res.statusCode >= 400) {
          const e = new Error(data.error || `OpenQueue answered ${res.statusCode}.`);
          e.data = data;
          return reject(e);
        }
        return resolve(data);
      });
    });
    req.setTimeout(15 * 60 * 1000, () => req.destroy(new Error('OpenQueue took too long to answer.')));
    req.on('error', (e) => {
      if (e.code === 'ECONNREFUSED') {
        return reject(new Error('OpenQueue is not running. Start it on this PC (start.bat on Windows, start.sh on Mac or Linux), then try again.'));
      }
      return reject(e);
    });
    if (file) {
      file.on('error', (e) => req.destroy(e));
      file.pipe(req);
    } else {
      req.end(body);
    }
  });
}
const get = (p) => request('GET', p);
const post = (p, json = {}) => request('POST', p, { json });
const put = (p, json = {}) => request('PUT', p, { json });

/* --------------------------------------------------------------------- helpers */

function localIso(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const a = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${off >= 0 ? '+' : '-'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

function futureTime(value) {
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(String(value || '').trim())) {
    throw new Error('scheduled_at needs a time zone offset, for example 2026-12-23T18:00:00-06:00. Call status to see the PC\'s current local time and offset.');
  }
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw new Error('scheduled_at is not a valid date and time.');
  if (t < Date.now() + MIN_LEAD_MS) {
    throw new Error('That time is in the past or less than 30 seconds away. Pick a later time. To post immediately, use publish_now, and only when the user has said to post right now.');
  }
  return new Date(t).toISOString();
}

function brief(p) {
  const text = String(p.text || '');
  const results = {};
  for (const n of NETWORKS) {
    if (!p.targets || !p.targets[n] || !p.targets[n].enabled) continue;
    const r = (p.results || {})[n];
    results[n] = r ? { status: r.status, url: r.url || undefined, error: r.error || undefined, attempts: r.attempts || undefined } : { status: 'waiting' };
  }
  return {
    id: p.id,
    status: p.status,
    scheduled_at: p.scheduledAt || null,
    text: text.length > 140 ? `${text.slice(0, 140)}...` : text,
    media: (p.media || []).map((m) => m.name),
    networks: results,
  };
}

async function testModeNote() {
  try {
    const s = await get('/api/state');
    return s.dry ? 'OpenQueue is in test mode right now, so nothing will actually be posted to any network.' : undefined;
  } catch { return undefined; }
}

function requireString(args, key) {
  if (typeof args[key] !== 'string' || !args[key].trim()) throw new Error(`${key} is required.`);
  return args[key].trim();
}

/* ----------------------------------------------------------------------- tools */

const TOOLS = [
  {
    name: 'status',
    description: 'Check OpenQueue: which networks are connected, whether it is in test mode, and the PC\'s current local time and time zone. Call this first, and before choosing a post time.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    async run() {
      const s = await get('/api/state');
      return {
        running: true,
        test_mode: !!s.dry,
        test_mode_meaning: s.dry ? 'Posts are simulated. Nothing reaches any network.' : 'Posts go out for real.',
        connected_networks: s.connected,
        public_address_set: !!(s.settings && s.settings.publicBaseUrl),
        public_address_note: 'Threads, and Instagram pictures, are pulled from the public address, which needs a running tunnel at post time. Instagram and TikTok videos upload straight from this PC.',
        pc_local_time_now: localIso(),
        pc_time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
    },
  },
  {
    name: 'list_posts',
    description: 'List posts in OpenQueue with their status and results. Use it to see what is scheduled, what went out, and what failed.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['draft', 'scheduled', 'publishing', 'published', 'partial', 'failed'], description: 'Only posts with this status.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'How many to return. Default 20.' },
      },
    },
    annotations: { readOnlyHint: true },
    async run(args) {
      let list = (await get('/api/posts')).posts;
      if (args.status) list = list.filter((p) => p.status === args.status);
      const when = (p) => Date.parse(p.scheduledAt || p.updatedAt || 0) || 0;
      list.sort(args.status === 'scheduled' ? (a, b) => when(a) - when(b) : (a, b) => when(b) - when(a));
      const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 100);
      return { total: list.length, posts: list.slice(0, limit).map(brief) };
    },
  },
  {
    name: 'upload_media',
    description: 'Add a video (MP4, MOV, WebM) or image (JPG, PNG) to OpenQueue from a file on this PC. Returns a media_id to use in create_post. The file must be on the PC where OpenQueue runs, and the path must be absolute.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Full path to the file on this PC, for example C:\\Users\\Me\\Videos\\clip.mp4' } },
      required: ['path'],
    },
    async run(args) {
      const full = path.resolve(requireString(args, 'path'));
      if (!path.isAbsolute(String(args.path))) throw new Error('Use the full path to the file, starting at the drive or the root folder.');
      const ext = path.extname(full).toLowerCase();
      if (!MEDIA_EXT.includes(ext)) throw new Error('Use an MP4, MOV or WebM video, or a JPG or PNG image.');
      let st;
      try { st = fs.statSync(full); } catch { throw new Error(`There is no file at ${full}.`); }
      if (!st.isFile()) throw new Error(`${full} is not a file.`);
      if (st.size > MAX_UPLOAD) throw new Error('Files over 2 GB are not supported.');
      const out = await request('POST', `/api/upload?name=${encodeURIComponent(path.basename(full))}`, { file: fs.createReadStream(full), size: st.size });
      const m = out.media;
      return { media_id: m.id, name: m.name, kind: m.kind, size_bytes: m.size, duration_seconds: m.duration || undefined, width: m.width || undefined, height: m.height || undefined };
    },
  },
  {
    name: 'create_post',
    description: 'Create a post for one or more networks. Without scheduled_at it is saved as a draft and nothing is posted. With scheduled_at it is scheduled and OpenQueue posts it at that time. Never post immediately here; publish_now exists for that and needs the user\'s explicit OK. Upload the video first with upload_media. YouTube needs a title. TikTok and YouTube need a video.',
    inputSchema: {
      type: 'object',
      properties: {
        networks: { type: 'array', items: { type: 'string', enum: NETWORKS }, minItems: 1, description: 'Where to post.' },
        text: { type: 'string', description: 'Caption for every network. On YouTube it is the description.' },
        text_overrides: { type: 'object', description: 'Different caption for one network, for example {"threads": "short version"}.', additionalProperties: { type: 'string' } },
        media_id: { type: 'string', description: 'From upload_media.' },
        scheduled_at: { type: 'string', description: 'When to post, as ISO 8601 with a time zone offset, for example 2026-12-23T18:00:00-06:00. Omit to save a draft.' },
        youtube: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Required for YouTube, 100 characters at most.' },
            tags: { type: 'array', items: { type: 'string' } },
            privacy: { type: 'string', enum: ['public', 'unlisted', 'private'] },
            made_for_kids: { type: 'boolean' },
            contains_ai_content: { type: 'boolean', description: 'Set true when the video has an AI voice or AI-made or altered visuals. Turns on YouTube\'s altered or synthetic content disclosure.' },
          },
        },
        tiktok: {
          type: 'object',
          properties: {
            privacy: { type: 'string', enum: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'], description: 'Leave out to use the account default from Settings. Unapproved TikTok apps can only post SELF_ONLY.' },
            contains_ai_content: { type: 'boolean', description: 'Set true when the video has an AI voice or AI-made visuals. Turns on TikTok\'s AI-generated content label.' },
          },
        },
        facebook: { type: 'object', properties: { kind: { type: 'string', enum: ['reel', 'video'] } } },
        instagram: { type: 'object', properties: { share_to_feed: { type: 'boolean' } } },
      },
      required: ['networks'],
    },
    async run(args) {
      const nets = Array.isArray(args.networks) ? [...new Set(args.networks)] : [];
      if (!nets.length || nets.some((n) => !NETWORKS.includes(n))) throw new Error(`networks must be a list from: ${NETWORKS.join(', ')}.`);
      const when = args.scheduled_at ? futureTime(args.scheduled_at) : null;
      const over = args.text_overrides || {};
      const targets = {};
      for (const n of nets) targets[n] = { enabled: true, text: typeof over[n] === 'string' ? over[n] : null };
      if (targets.youtube) {
        const y = args.youtube || {};
        if (y.title !== undefined) targets.youtube.title = String(y.title);
        if (y.tags !== undefined) targets.youtube.tags = y.tags;
        if (y.privacy) targets.youtube.privacy = y.privacy;
        if (y.made_for_kids !== undefined) targets.youtube.madeForKids = !!y.made_for_kids;
        if (y.contains_ai_content !== undefined) targets.youtube.synthetic = !!y.contains_ai_content;
      }
      if (targets.tiktok && args.tiktok && args.tiktok.privacy) targets.tiktok.privacy = args.tiktok.privacy;
      if (targets.tiktok && args.tiktok && args.tiktok.contains_ai_content !== undefined) targets.tiktok.aigc = !!args.tiktok.contains_ai_content;
      if (targets.facebook && args.facebook && args.facebook.kind) targets.facebook.kind = args.facebook.kind;
      if (targets.instagram && args.instagram && args.instagram.share_to_feed !== undefined) targets.instagram.shareToFeed = !!args.instagram.share_to_feed;
      const input = { text: typeof args.text === 'string' ? args.text : '', media: args.media_id ? [{ id: args.media_id }] : [], targets };

      if (when) {
        const v = await post('/api/validate', { ...input, scheduledAt: when });
        if (v.errors && v.errors.length) throw new Error(`Not scheduled. ${v.errors.join(' ')}`);
      }
      const created = (await post('/api/posts', input)).post;
      if (args.media_id && !created.media.length) {
        await request('DELETE', `/api/posts/${created.id}`);
        throw new Error('OpenQueue does not have that media_id. Upload the file again with upload_media.');
      }
      if (!when) return { saved: 'draft', note: 'Nothing will be posted until it is scheduled.', post: brief(created) };
      const scheduled = await post(`/api/posts/${created.id}/schedule`, { scheduledAt: when });
      return {
        saved: 'scheduled',
        will_post_at: scheduled.post.scheduledAt,
        warnings: (scheduled.warnings || []).length ? scheduled.warnings : undefined,
        note: await testModeNote(),
        reminder: 'OpenQueue only posts while it is running and the PC is awake.',
        post: brief(scheduled.post),
      };
    },
  },
  {
    name: 'schedule_post',
    description: 'Schedule an existing draft, or move a scheduled post to a new time.',
    inputSchema: {
      type: 'object',
      properties: {
        post_id: { type: 'string' },
        scheduled_at: { type: 'string', description: 'ISO 8601 with a time zone offset, for example 2026-12-23T18:00:00-06:00.' },
      },
      required: ['post_id', 'scheduled_at'],
    },
    async run(args) {
      const when = futureTime(requireString(args, 'scheduled_at'));
      const out = await post(`/api/posts/${encodeURIComponent(requireString(args, 'post_id'))}/schedule`, { scheduledAt: when });
      return { saved: 'scheduled', will_post_at: out.post.scheduledAt, warnings: (out.warnings || []).length ? out.warnings : undefined, note: await testModeNote(), post: brief(out.post) };
    },
  },
  {
    name: 'unschedule_post',
    description: 'Take a scheduled post back to a draft so it will not go out.',
    inputSchema: { type: 'object', properties: { post_id: { type: 'string' } }, required: ['post_id'] },
    async run(args) {
      const out = await post(`/api/posts/${encodeURIComponent(requireString(args, 'post_id'))}/unschedule`);
      return { saved: 'draft', post: brief(out.post) };
    },
  },
  {
    name: 'publish_now',
    description: 'Post a draft or scheduled post immediately. Only call this when the user has said, in this conversation, that they want it posted right now. Set confirm to true only then. Posting cannot be undone from here.',
    inputSchema: {
      type: 'object',
      properties: { post_id: { type: 'string' }, confirm: { type: 'boolean', description: 'Must be true. Only after the user explicitly asked to post now.' } },
      required: ['post_id', 'confirm'],
    },
    async run(args) {
      if (args.confirm !== true) throw new Error('Not posted. This needs the user to say they want it posted right now, then call again with confirm set to true.');
      const out = await post(`/api/posts/${encodeURIComponent(requireString(args, 'post_id'))}/publish`);
      return { started: true, note: (await testModeNote()) || 'OpenQueue is posting it now. Call list_posts in a minute to see the result.', post: brief(out.post) };
    },
  },
  {
    name: 'retry_post',
    description: 'Retry the networks that failed on a failed or partly posted post. Only call this when the user asked for a retry.',
    inputSchema: { type: 'object', properties: { post_id: { type: 'string' } }, required: ['post_id'] },
    async run(args) {
      const out = await post(`/api/posts/${encodeURIComponent(requireString(args, 'post_id'))}/retry`);
      return { retrying: true, post: brief(out.post) };
    },
  },
  {
    name: 'get_analytics',
    description: 'Read the stats OpenQueue has collected (views, likes and so on) across the connected networks. Set refresh to true to fetch fresh numbers first.',
    inputSchema: { type: 'object', properties: { refresh: { type: 'boolean' } } },
    annotations: { readOnlyHint: true },
    async run(args) {
      const out = args.refresh ? (await post('/api/analytics/refresh')).summary : await get('/api/analytics');
      const text = JSON.stringify(out);
      return text.length > 20000 ? { truncated: true, note: 'Output was cut at 20,000 characters.', data: text.slice(0, 20000) } : out;
    },
  },
];
const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

/* ------------------------------------------------------------------ MCP plumbing */

const out = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const ok = (id, result) => out({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => out({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(msg) {
  const { id, method, params = {} } = msg;
  const isRequest = id !== undefined && id !== null;
  try {
    switch (method) {
      case 'initialize':
        return ok(id, {
          protocolVersion: SUPPORTED.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'openqueue', version: '1.0.0' },
          instructions: 'Schedules posts in OpenQueue, a social post scheduler running on this PC. Call status first. Schedule by default; only use publish_now when the user explicitly asks to post immediately. Always include a time zone offset in times.',
        });
      case 'ping':
        return ok(id, {});
      case 'tools/list':
        return ok(id, { tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations ? { annotations } : {}) })) });
      case 'tools/call': {
        const tool = byName[params.name];
        if (!tool) return fail(id, -32602, `Unknown tool: ${params.name}`);
        try {
          const result = await tool.run(params.arguments || {});
          return ok(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
        } catch (e) {
          return ok(id, { content: [{ type: 'text', text: e.message || String(e) }], isError: true });
        }
      }
      default:
        if (isRequest) return fail(id, -32601, `Method not found: ${method}`);
        return undefined; // notifications such as notifications/initialized need no answer
    }
  } catch (e) {
    if (isRequest) return fail(id, -32603, e.message || String(e));
    return undefined;
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return fail(null, -32700, 'Parse error'); }
  handle(msg);
  return undefined;
});
rl.on('close', () => process.exit(0));
