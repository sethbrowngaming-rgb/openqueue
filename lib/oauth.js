'use strict';
// Browser sign-in for Google (YouTube) and TikTok. Meta tokens are pasted in Settings instead.
const crypto = require('crypto');
const urls = require('./config');
const { request, ApiError } = require('./http');
const { enc } = require('./networks/util');

const states = new Map();

function newState(provider) {
  const s = crypto.randomBytes(16).toString('hex');
  states.set(s, { provider, exp: Date.now() + 10 * 60 * 1000 });
  return s;
}

function takeState(s, provider) {
  const v = states.get(s);
  states.delete(s);
  return !!(v && v.provider === provider && v.exp > Date.now());
}

function localBase(port) { return `http://localhost:${port}`; }

function redirectUri(settings, provider, port) {
  // TikTok only accepts https redirect addresses, so it uses the public link when one is set.
  const base = provider === 'tiktok' && settings.publicBaseUrl
    ? settings.publicBaseUrl.replace(/\/+$/, '') : localBase(port);
  return `${base}/oauth/${provider}/callback`;
}

function googleStart(settings, port) {
  const n = settings.networks.youtube;
  if (!n.clientId || !n.clientSecret) throw new ApiError('Enter the Google client ID and secret first, then save.', { fatal: true });
  const q = {
    client_id: n.clientId,
    redirect_uri: redirectUri(settings, 'google', port),
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
    access_type: 'offline',
    prompt: 'consent',
    state: newState('google'),
  };
  return `${urls.googleAuth}?${Object.entries(q).map(([k, v]) => `${k}=${enc(v)}`).join('&')}`;
}

async function googleCallback(settings, port, code) {
  const n = settings.networks.youtube;
  const r = await request(`${urls.googleOAuth}/token`, {
    method: 'POST',
    form: {
      code, client_id: n.clientId, client_secret: n.clientSecret, grant_type: 'authorization_code',
      redirect_uri: redirectUri(settings, 'google', port),
    },
  });
  if (!r.data.refresh_token) {
    throw new ApiError('Google did not send a long-lived sign-in. Remove OpenQueue from your Google account permissions and connect again.', { fatal: true });
  }
  n.refreshToken = r.data.refresh_token;
}

function tiktokStart(settings, port) {
  const n = settings.networks.tiktok;
  if (!n.clientKey || !n.clientSecret) throw new ApiError('Enter the TikTok client key and secret first, then save.', { fatal: true });
  const q = {
    client_key: n.clientKey,
    scope: 'user.info.basic,video.publish,video.upload,video.list',
    response_type: 'code',
    redirect_uri: redirectUri(settings, 'tiktok', port),
    state: newState('tiktok'),
  };
  return `${urls.tiktokAuth}?${Object.entries(q).map(([k, v]) => `${k}=${enc(v)}`).join('&')}`;
}

async function tiktokCallback(settings, port, code) {
  const n = settings.networks.tiktok;
  const r = await request(`${urls.tiktok}/v2/oauth/token/`, {
    method: 'POST',
    form: {
      client_key: n.clientKey, client_secret: n.clientSecret, code, grant_type: 'authorization_code',
      redirect_uri: redirectUri(settings, 'tiktok', port),
    },
  });
  if (r.data.error) throw new ApiError(`TikTok: ${r.data.error_description || r.data.error}`, { fatal: true });
  n.accessToken = r.data.access_token;
  n.refreshToken = r.data.refresh_token || '';
  n.openId = r.data.open_id || '';
  n.expiresAt = Date.now() + (r.data.expires_in || 86400) * 1000;
}

module.exports = { takeState, googleStart, googleCallback, tiktokStart, tiktokCallback, redirectUri, localBase };
