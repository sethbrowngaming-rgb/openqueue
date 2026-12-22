'use strict';
const urls = require('../config');
const { request, ApiError } = require('../http');
const { readBuf, poll } = require('./util');

const RETRYABLE_CODES = new Set(['rate_limit_exceeded', 'internal_error']);

// TikTok answers HTTP 200 even for failures; the real result is in error.code.
function unwrap(r) {
  const e = r.data && r.data.error;
  if (e && e.code && e.code !== 'ok') {
    throw new ApiError(`TikTok: ${e.message || e.code} (${e.code})`, { fatal: !RETRYABLE_CODES.has(e.code), body: r.data });
  }
  return r.data.data || {};
}

async function accessToken(ctx, persist) {
  const n = ctx.net;
  if (n.accessToken && n.expiresAt && Date.now() < n.expiresAt - 300000) return n.accessToken;
  if (!n.refreshToken) {
    if (n.accessToken) return n.accessToken;
    throw new ApiError('TikTok is not signed in. Use Connect TikTok in Settings.', { fatal: true });
  }
  let r;
  try {
    r = await request(`${urls.tiktok}/v2/oauth/token/`, {
      method: 'POST',
      form: { client_key: n.clientKey, client_secret: n.clientSecret, grant_type: 'refresh_token', refresh_token: n.refreshToken },
    });
  } catch (e) {
    throw new ApiError(`TikTok sign-in expired. Reconnect TikTok in Settings. (${e.message})`, { fatal: true });
  }
  if (r.data.error) throw new ApiError(`TikTok sign-in expired. Reconnect TikTok in Settings. (${r.data.error_description || r.data.error})`, { fatal: true });
  n.accessToken = r.data.access_token;
  if (r.data.refresh_token) n.refreshToken = r.data.refresh_token;
  n.expiresAt = Date.now() + (r.data.expires_in || 86400) * 1000;
  if (persist) persist();
  return n.accessToken;
}

const bearer = async (ctx) => ({ Authorization: `Bearer ${await accessToken(ctx, ctx.persist)}` });

const tiktok = {
  async check(ctx) {
    const r = await request(`${urls.tiktok}/v2/user/info/?fields=display_name,open_id`, { headers: await bearer(ctx) });
    const d = unwrap(r);
    const u = d.user || {};
    return `Account: ${u.display_name || u.open_id || 'connected'}`;
  },

  async publish(ctx) {
    const m = ctx.media[0];
    const buf = await readBuf(m);
    const headers = await bearer(ctx);
    const t = ctx.target;

    // Ask TikTok which privacy levels this account may use. Unaudited apps only get SELF_ONLY.
    let privacy = t.privacy || ctx.net.defaultPrivacy || 'SELF_ONLY';
    try {
      const ci = unwrap(await request(`${urls.tiktok}/v2/post/publish/creator_info/query/`, { method: 'POST', headers, json: {} }));
      const options = ci.privacy_level_options || [];
      if (options.length && !options.includes(privacy)) {
        ctx.log(`TikTok does not allow "${privacy}" for this account right now. Using "${options[0]}".`);
        privacy = options[0];
      }
    } catch (e) {
      if (e.fatal) throw e;
    }

    const size = buf.length;
    let chunk = size;
    let count = 1;
    if (size > 64 * 1024 * 1024) { chunk = 32 * 1024 * 1024; count = Math.floor(size / chunk); }

    const init = unwrap(await request(`${urls.tiktok}/v2/post/publish/video/init/`, {
      method: 'POST', headers,
      json: {
        post_info: {
          title: ctx.text.slice(0, 2200),
          privacy_level: privacy,
          disable_comment: !!t.disableComment,
          disable_duet: !!t.disableDuet,
          disable_stitch: !!t.disableStitch,
          is_aigc: !!t.aigc,
        },
        source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunk, total_chunk_count: count },
      },
    }));
    if (!init.upload_url || !init.publish_id) throw new ApiError('TikTok did not return an upload address.', { fatal: false });

    ctx.log('Uploading video');
    for (let i = 0; i < count; i++) {
      const start = i * chunk;
      const end = i === count - 1 ? size - 1 : start + chunk - 1;
      await request(init.upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': m.mime || 'video/mp4', 'Content-Range': `bytes ${start}-${end}/${size}` },
        body: buf.subarray(start, end + 1), timeout: 900000,
      });
    }

    ctx.log('Waiting for TikTok to finish');
    const done = await poll(async () => {
      const s = unwrap(await request(`${urls.tiktok}/v2/post/publish/status/fetch/`, { method: 'POST', headers, json: { publish_id: init.publish_id } }));
      if (s.status === 'PUBLISH_COMPLETE') return s;
      if (s.status === 'FAILED') throw new ApiError(`TikTok could not publish the video: ${s.fail_reason || 'unknown reason'}`, { fatal: true });
      return undefined;
    }, { label: 'TikTok' });

    const ids = done.publicaly_available_post_id || done.publicly_available_post_id || [];
    const videoId = ids[0] ? String(ids[0]) : init.publish_id;
    if (privacy === 'SELF_ONLY') ctx.log('Posted as private (only you can see it). TikTok keeps unaudited apps private until the app passes its audit.');
    return { id: videoId, url: ids[0] ? `https://www.tiktok.com/video/${videoId}` : null };
  },

  async stats(ctx, id) {
    if (!/^\d+$/.test(String(id))) return {};
    const r = await request(`${urls.tiktok}/v2/video/query/?fields=id,view_count,like_count,comment_count,share_count`, {
      method: 'POST', headers: await bearer(ctx), json: { filters: { video_ids: [String(id)] } },
    });
    const v = (unwrap(r).videos || [])[0];
    return v ? { views: v.view_count, likes: v.like_count, comments: v.comment_count, shares: v.share_count } : {};
  },

  async account() { return {}; },
};

module.exports = { tiktok, accessToken };
