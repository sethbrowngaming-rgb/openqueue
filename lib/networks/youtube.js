'use strict';
const urls = require('../config');
const { request, ApiError } = require('../http');
const { enc, readBuf } = require('./util');

const tokenCache = { key: '', token: '', exp: 0 };

async function accessToken(ctx) {
  const { clientId, clientSecret, refreshToken } = ctx.net;
  const key = `${clientId}:${refreshToken}`;
  if (tokenCache.key === key && tokenCache.exp > Date.now() + 60000) return tokenCache.token;
  let r;
  try {
    r = await request(`${urls.googleOAuth}/token`, {
      method: 'POST',
      form: { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' },
    });
  } catch (e) {
    if (e.body && e.body.error === 'invalid_grant') {
      throw new ApiError('Google rejected the saved sign-in. Reconnect YouTube in Settings. If your Google Cloud app is still in Testing, the sign-in expires after 7 days; publish the app to stop that.', { fatal: true });
    }
    throw e;
  }
  tokenCache.key = key;
  tokenCache.token = r.data.access_token;
  tokenCache.exp = Date.now() + (r.data.expires_in || 3600) * 1000;
  return tokenCache.token;
}

const auth = async (ctx) => ({ Authorization: `Bearer ${await accessToken(ctx)}` });

function cleanTitle(s) { return String(s || '').replace(/[<>]/g, '').trim().slice(0, 100); }

const youtube = {
  async check(ctx) {
    const { data } = await request(`${urls.googleApi}/youtube/v3/channels?part=snippet&mine=true`, { headers: await auth(ctx) });
    const ch = data.items && data.items[0];
    if (!ch) throw new ApiError('Signed in, but this Google account has no YouTube channel.', { fatal: true });
    return `Channel: ${ch.snippet.title}`;
  },

  async publish(ctx) {
    const m = ctx.media[0];
    const buf = await readBuf(m);
    const t = ctx.target;
    let description = ctx.text || '';
    const short = ctx.settings.autoShorts !== false && m.duration && m.duration <= 180 && (!m.width || m.height >= m.width);
    if (short && !/#shorts/i.test(`${t.title} ${description}`)) description = `${description}\n\n#Shorts`.trim();

    const body = {
      snippet: {
        title: cleanTitle(t.title),
        description,
        tags: (t.tags || []).filter(Boolean).slice(0, 30),
        categoryId: String(t.category || '20'),
      },
      status: {
        privacyStatus: t.privacy || 'public',
        selfDeclaredMadeForKids: !!t.madeForKids,
        containsSyntheticMedia: !!t.synthetic,
      },
    };
    const headers = {
      ...(await auth(ctx)),
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(buf.length),
      'X-Upload-Content-Type': m.mime || 'video/mp4',
    };
    const init = await request(`${urls.googleApi}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, {
      method: 'POST', headers, json: body,
    });
    const location = init.headers.get('location');
    if (!location) throw new ApiError('YouTube did not return an upload address.', { fatal: false });
    ctx.log('Uploading video');
    const up = await request(location, {
      method: 'PUT',
      headers: { 'Content-Type': m.mime || 'video/mp4' },
      body: buf, timeout: 1800000,
    });
    const id = up.data.id;
    if (!id) throw new ApiError('YouTube finished the upload but did not return a video id.', { fatal: true });
    const privacy = up.data.status && up.data.status.privacyStatus;
    if (privacy && privacy !== (t.privacy || 'public')) {
      ctx.log(`YouTube set this video to ${privacy}. Unaudited API projects are limited to private uploads.`);
    }
    return { id, url: short ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}` };
  },

  async stats(ctx, id) {
    const { data } = await request(`${urls.googleApi}/youtube/v3/videos?part=statistics&id=${enc(id)}`, { headers: await auth(ctx) });
    const s = data.items && data.items[0] && data.items[0].statistics;
    if (!s) return {};
    return { views: Number(s.viewCount), likes: Number(s.likeCount), comments: Number(s.commentCount) };
  },

  async account(ctx) {
    const { data } = await request(`${urls.googleApi}/youtube/v3/channels?part=statistics&mine=true`, { headers: await auth(ctx) });
    const s = data.items && data.items[0] && data.items[0].statistics;
    return s ? { followers: Number(s.subscriberCount), views: Number(s.viewCount) } : {};
  },
};

module.exports = { youtube, accessToken };
