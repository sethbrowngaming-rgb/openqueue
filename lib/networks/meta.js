'use strict';
// Facebook Pages, Instagram and Threads, all through Meta's Graph APIs.
const urls = require('../config');
const { request, ApiError } = require('../http');
const { enc, readBuf, needPublicUrl, poll } = require('./util');

const ver = (ctx) => ctx.settings.graphVersion || 'v23.0';
const gp = (ctx, p) => `${urls.graph}/${ver(ctx)}/${p}`;
const num = (v) => (typeof v === 'number' ? v : undefined);

function insightValue(entry) {
  if (!entry) return undefined;
  if (entry.total_value && typeof entry.total_value.value === 'number') return entry.total_value.value;
  if (entry.values && entry.values[0] && typeof entry.values[0].value === 'number') return entry.values[0].value;
  return undefined;
}

async function tryGet(fn) { try { return await fn(); } catch { return undefined; } }

/* ------------------------------------------------------------------ Facebook */

const facebook = {
  async check(ctx) {
    const { data } = await request(`${gp(ctx, ctx.net.pageId)}?fields=name&access_token=${enc(ctx.net.token)}`);
    return `Page: ${data.name}`;
  },

  async publish(ctx) {
    const { pageId, token } = ctx.net;
    const m = ctx.media[0];
    const text = ctx.text;

    if (!m) {
      const r = await request(gp(ctx, `${pageId}/feed`), { method: 'POST', form: { message: text, access_token: token } });
      return { id: r.data.id, url: `https://www.facebook.com/${r.data.id}` };
    }

    if (m.kind === 'image') {
      const buf = await readBuf(m);
      const fd = new FormData();
      fd.append('source', new Blob([buf], { type: m.mime }), m.name);
      fd.append('message', text);
      fd.append('access_token', token);
      const r = await request(gp(ctx, `${pageId}/photos`), { method: 'POST', body: fd, timeout: 600000 });
      const id = r.data.post_id || r.data.id;
      return { id, url: `https://www.facebook.com/${id}` };
    }

    const buf = await readBuf(m);
    if (ctx.target.kind === 'video') {
      const fd = new FormData();
      fd.append('source', new Blob([buf], { type: m.mime }), m.name);
      fd.append('description', text);
      fd.append('access_token', token);
      const r = await request(`${urls.graphVideo}/${ver(ctx)}/${pageId}/videos`, { method: 'POST', body: fd, timeout: 900000 });
      return { id: r.data.id, url: `https://www.facebook.com/watch/?v=${r.data.id}` };
    }

    // Reel: start, upload bytes, finish.
    ctx.log('Starting Reel upload');
    const start = await request(gp(ctx, `${pageId}/video_reels`), { method: 'POST', form: { upload_phase: 'start', access_token: token } });
    const { video_id: videoId, upload_url: uploadUrl } = start.data;
    if (!videoId || !uploadUrl) throw new ApiError('Facebook did not return an upload address.', { fatal: false });
    await request(uploadUrl, {
      method: 'POST',
      headers: { Authorization: `OAuth ${token}`, offset: '0', file_size: String(buf.length), 'Content-Type': 'application/octet-stream' },
      body: buf, timeout: 900000,
    });
    ctx.log('Upload sent, publishing');
    await request(gp(ctx, `${pageId}/video_reels`), {
      method: 'POST',
      form: { upload_phase: 'finish', video_id: videoId, video_state: 'PUBLISHED', description: text, access_token: token },
    });
    // Processing continues on Facebook's side. Give it a short window to report a failure.
    for (let i = 0; i < 6; i++) {
      const s = await tryGet(() => request(`${gp(ctx, videoId)}?fields=status&access_token=${enc(token)}`));
      const st = s && s.data && s.data.status && s.data.status.video_status;
      if (st === 'error') throw new ApiError('Facebook rejected the Reel while processing it.', { fatal: true });
      if (st === 'ready' || st === 'published') break;
      await new Promise((r) => setTimeout(r, urls.pollMs));
    }
    return { id: videoId, url: `https://www.facebook.com/reel/${videoId}` };
  },

  async stats(ctx, id) {
    const { token } = ctx.net;
    const out = {};
    const a = await tryGet(() => request(`${gp(ctx, id)}?fields=likes.summary(true).limit(0),comments.summary(true).limit(0)&access_token=${enc(token)}`));
    if (a) {
      out.likes = num(a.data.likes && a.data.likes.summary && a.data.likes.summary.total_count);
      out.comments = num(a.data.comments && a.data.comments.summary && a.data.comments.summary.total_count);
    }
    const v = await tryGet(() => request(`${gp(ctx, id)}/video_insights?metric=total_video_views&access_token=${enc(token)}`));
    if (v && v.data.data) out.views = insightValue(v.data.data.find((d) => d.name === 'total_video_views'));
    return out;
  },

  async account(ctx) {
    const r = await tryGet(() => request(`${gp(ctx, ctx.net.pageId)}?fields=followers_count&access_token=${enc(ctx.net.token)}`));
    return r ? { followers: num(r.data.followers_count) } : {};
  },
};

/* ----------------------------------------------------------------- Instagram */

async function waitContainer(ctx, container) {
  const { token } = ctx.net;
  await poll(async () => {
    const r = await request(`${gp(ctx, container)}?fields=status_code,status&access_token=${enc(token)}`);
    const code = r.data.status_code;
    if (code === 'FINISHED') return true;
    if (code === 'ERROR' || code === 'EXPIRED') {
      throw new ApiError(`Instagram could not process the file: ${r.data.status || code}`, { fatal: true });
    }
    return undefined;
  }, { label: 'Instagram' });
}

const instagram = {
  async check(ctx) {
    const { data } = await request(`${gp(ctx, ctx.net.igUserId)}?fields=username&access_token=${enc(ctx.net.token)}`);
    return `Account: @${data.username}`;
  },

  async publish(ctx) {
    const { igUserId, token } = ctx.net;
    const m = ctx.media[0];
    let container;

    if (m.kind === 'image') {
      const imageUrl = needPublicUrl(ctx, m, 'Instagram');
      const c = await request(gp(ctx, `${igUserId}/media`), { method: 'POST', form: { image_url: imageUrl, caption: ctx.text, access_token: token } });
      container = c.data.id;
    } else {
      const buf = await readBuf(m);
      const c = await request(gp(ctx, `${igUserId}/media`), {
        method: 'POST',
        form: {
          media_type: 'REELS', upload_type: 'resumable', caption: ctx.text,
          share_to_feed: String(ctx.target.shareToFeed !== false), access_token: token,
        },
      });
      container = c.data.id;
      const uri = c.data.uri || `${urls.rupload}/ig-api-upload/${ver(ctx)}/${container}`;
      ctx.log('Uploading video');
      await request(uri, {
        method: 'POST',
        headers: { Authorization: `OAuth ${token}`, offset: '0', file_size: String(buf.length) },
        body: buf, timeout: 900000,
      });
    }

    ctx.log('Waiting for Instagram to process');
    await waitContainer(ctx, container);
    const pub = await request(gp(ctx, `${igUserId}/media_publish`), { method: 'POST', form: { creation_id: container, access_token: token } });
    const id = pub.data.id;
    const link = await tryGet(() => request(`${gp(ctx, id)}?fields=permalink&access_token=${enc(token)}`));
    return { id, url: link && link.data.permalink };
  },

  async stats(ctx, id) {
    const { token } = ctx.net;
    const out = {};
    const a = await tryGet(() => request(`${gp(ctx, id)}?fields=like_count,comments_count&access_token=${enc(token)}`));
    if (a) { out.likes = num(a.data.like_count); out.comments = num(a.data.comments_count); }
    const i = await tryGet(() => request(`${gp(ctx, id)}/insights?metric=views,shares&access_token=${enc(token)}`));
    if (i && i.data.data) {
      out.views = insightValue(i.data.data.find((d) => d.name === 'views'));
      out.shares = insightValue(i.data.data.find((d) => d.name === 'shares'));
    }
    return out;
  },

  async account(ctx) {
    const r = await tryGet(() => request(`${gp(ctx, ctx.net.igUserId)}?fields=followers_count&access_token=${enc(ctx.net.token)}`));
    return r ? { followers: num(r.data.followers_count) } : {};
  },
};

/* ------------------------------------------------------------------- Threads */

const th = (p) => `${urls.threads}/${p}`;

// Threads wants the numeric account ID, but the box often ends up holding the @username instead.
// The token already says whose account it is, so when what is stored isn't a number, ask Threads
// for the real ID and keep it.
async function threadsUserId(ctx) {
  const typed = String(ctx.net.userId || '').trim();
  if (/^\d+$/.test(typed)) return typed;
  const { data } = await request(`${th('me')}?fields=id,username&access_token=${enc(ctx.net.token)}`);
  if (!data.id) throw new ApiError('Threads did not say which account this token belongs to. Generate the token again.', { fatal: true });
  ctx.net.userId = String(data.id);
  ctx.persist();
  return ctx.net.userId;
}

const threads = {
  async check(ctx) {
    const id = await threadsUserId(ctx);
    const { data } = await request(`${th(id)}?fields=username&access_token=${enc(ctx.net.token)}`);
    return `Account: @${data.username}`;
  },

  async publish(ctx) {
    const { token } = ctx.net;
    const userId = await threadsUserId(ctx);
    const m = ctx.media[0];
    const form = { media_type: 'TEXT', access_token: token };
    if (ctx.text) form.text = ctx.text;
    if (m) {
      const u = needPublicUrl(ctx, m, 'Threads');
      if (m.kind === 'video') { form.media_type = 'VIDEO'; form.video_url = u; } else { form.media_type = 'IMAGE'; form.image_url = u; }
    }
    const c = await request(th(`${userId}/threads`), { method: 'POST', form });
    const container = c.data.id;
    await poll(async () => {
      const r = await request(`${th(container)}?fields=status,error_message&access_token=${enc(token)}`);
      if (r.data.status === 'FINISHED') return true;
      if (r.data.status === 'ERROR' || r.data.status === 'EXPIRED') {
        throw new ApiError(`Threads could not process the post: ${r.data.error_message || r.data.status}`, { fatal: true });
      }
      return undefined;
    }, { label: 'Threads' });
    const pub = await request(th(`${userId}/threads_publish`), { method: 'POST', form: { creation_id: container, access_token: token } });
    const id = pub.data.id;
    const link = await tryGet(() => request(`${th(id)}?fields=permalink&access_token=${enc(token)}`));
    return { id, url: link && link.data.permalink };
  },

  async stats(ctx, id) {
    const r = await tryGet(() => request(`${th(id)}/insights?metric=views,likes,replies,reposts,quotes&access_token=${enc(ctx.net.token)}`));
    if (!r || !r.data.data) return {};
    const get = (n) => insightValue(r.data.data.find((d) => d.name === n));
    const reposts = (get('reposts') || 0) + (get('quotes') || 0);
    return { views: get('views'), likes: get('likes'), comments: get('replies'), shares: reposts };
  },

  async account() { return {}; },

  // Long-lived Threads tokens last 60 days. Refresh monthly so the token never lapses.
  async maintenance(ctx, persist) {
    const last = ctx.net.tokenRefreshedAt ? Date.parse(ctx.net.tokenRefreshedAt) : 0;
    if (Date.now() - last < 30 * 86400000) return;
    const r = await request(`${urls.threads}/refresh_access_token?grant_type=th_refresh_token&access_token=${enc(ctx.net.token)}`);
    if (r.data.access_token) {
      ctx.net.token = r.data.access_token;
      ctx.net.tokenRefreshedAt = new Date().toISOString();
      persist();
    }
  },
};

module.exports = { facebook, instagram, threads };
