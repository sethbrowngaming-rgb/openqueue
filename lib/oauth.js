'use strict';
// Browser sign-in: Google (YouTube), TikTok, Facebook (which also finds the Instagram account) and Threads.
// Each one sends the person to the network's own sign-in window and gets them back here with a code.
const crypto = require('crypto');
const urls = require('./config');
const { request, ApiError } = require('./http');
const { enc } = require('./networks/util');
const hosted = require('./hosted');

const TEN_MIN = 10 * 60 * 1000;
const states = new Map();
const pendingPages = new Map();

function newState(provider, extra = {}) {
  const s = crypto.randomBytes(16).toString('hex');
  states.set(s, { provider, exp: Date.now() + TEN_MIN, ...extra });
  return s;
}

// Returns what was stored when the sign-in started (including the redirect address), or null.
function takeState(s, provider) {
  const v = states.get(s);
  states.delete(s);
  return v && v.provider === provider && v.exp > Date.now() ? v : null;
}

const qs = (q) => Object.entries(q).map(([k, v]) => `${k}=${enc(v)}`).join('&');
const publicBase = (settings) => String(settings.publicBaseUrl || '').replace(/\/+$/, '');
// On a hosted server this app's own address is its public https address, not localhost.
function localBase(port) { return hosted.enabled && hosted.publicUrl ? hosted.publicUrl : `http://localhost:${port}`; }

// TikTok and Threads want an https address, so they use the public link when one is set.
// Google and Facebook accept localhost. `via` forces one or the other ('local' or 'tunnel').
function redirectUri(settings, provider, port, via) {
  const pub = publicBase(settings);
  const tunnel = via === 'tunnel' ? !!pub : via === 'local' ? false : (provider === 'tiktok' || provider === 'threads') && !!pub;
  return `${tunnel ? pub : localBase(port)}/oauth/${provider}/callback`;
}

// The other address to try if the first one is refused.
function altRedirect(settings, provider, port) {
  const pub = publicBase(settings);
  if (!pub || hosted.enabled) return null; // hosted: the public address is the only address
  if (provider === 'facebook') return { via: 'tunnel', url: redirectUri(settings, provider, port, 'tunnel') };
  if (provider === 'threads') return { via: 'local', url: redirectUri(settings, provider, port, 'local') };
  return null;
}

function pickRedirect(settings, provider, port, via) {
  if (via === 'tunnel' && !publicBase(settings)) {
    throw new ApiError('Fill in the Public address (the tunnel) in Settings first, save, then try again.', { fatal: true });
  }
  return redirectUri(settings, provider, port, via);
}

/* ------------------------------------------------------------------ Google */

function googleStart(settings, port) {
  const n = settings.networks.youtube;
  if (!n.clientId || !n.clientSecret) throw new ApiError('Enter the Google client ID and secret first, then save.', { fatal: true });
  const redirect = redirectUri(settings, 'google', port);
  return `${urls.googleAuth}?${qs({
    client_id: n.clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
    access_type: 'offline',
    prompt: 'consent',
    state: newState('google', { redirect }),
  })}`;
}

async function googleCallback(settings, port, code, redirect) {
  const n = settings.networks.youtube;
  const r = await request(`${urls.googleOAuth}/token`, {
    method: 'POST',
    form: {
      code, client_id: n.clientId, client_secret: n.clientSecret, grant_type: 'authorization_code',
      redirect_uri: redirect || redirectUri(settings, 'google', port),
    },
  });
  if (!r.data.refresh_token) {
    throw new ApiError('Google did not send a long-lived sign-in. Remove OpenQueue from your Google account permissions and connect again.', { fatal: true });
  }
  n.refreshToken = r.data.refresh_token;
}

/* ------------------------------------------------------------------ TikTok */

function tiktokStart(settings, port) {
  const n = settings.networks.tiktok;
  if (!n.clientKey || !n.clientSecret) throw new ApiError('Enter the TikTok client key and secret first, then save.', { fatal: true });
  const redirect = redirectUri(settings, 'tiktok', port);
  return `${urls.tiktokAuth}?${qs({
    client_key: n.clientKey,
    scope: 'user.info.basic,video.publish,video.list',
    response_type: 'code',
    redirect_uri: redirect,
    state: newState('tiktok', { redirect }),
  })}`;
}

async function tiktokCallback(settings, port, code, redirect) {
  const n = settings.networks.tiktok;
  const r = await request(`${urls.tiktok}/v2/oauth/token/`, {
    method: 'POST',
    form: {
      client_key: n.clientKey, client_secret: n.clientSecret, code, grant_type: 'authorization_code',
      redirect_uri: redirect || redirectUri(settings, 'tiktok', port),
    },
  });
  if (r.data.error) throw new ApiError(`TikTok: ${r.data.error_description || r.data.error}`, { fatal: true });
  n.accessToken = r.data.access_token;
  n.refreshToken = r.data.refresh_token || '';
  n.openId = r.data.open_id || '';
  n.expiresAt = Date.now() + (r.data.expires_in || 86400) * 1000;
}

/* ---------------------------------------------------------------- Facebook */

const FB_SCOPES = [
  'pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'business_management',
  'instagram_basic', 'instagram_content_publish', 'instagram_manage_insights', 'read_insights',
];

function facebookStart(settings, port, via) {
  const n = settings.networks.facebook;
  if (!n.appId || !n.appSecret) throw new ApiError('Enter the Meta App ID and App secret first, then save.', { fatal: true });
  const redirect = pickRedirect(settings, 'facebook', port, via);
  const extra = String(n.extraScopes || '').split(/[\s,]+/).filter(Boolean);
  return `${urls.facebookAuth}/${settings.graphVersion || 'v23.0'}/dialog/oauth?${qs({
    client_id: n.appId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: [...new Set([...FB_SCOPES, ...extra])].join(','),
    auth_type: 'rerequest',
    state: newState('facebook', { redirect }),
  })}`;
}

// Puts one Page (and the Instagram account linked to it) into the settings.
function applyPage(settings, p) {
  const fb = settings.networks.facebook;
  const ig = settings.networks.instagram;
  fb.pageId = p.id;
  fb.pageName = p.name || '';
  fb.token = p.access_token;
  const link = p.instagram_business_account;
  if (link && link.id) {
    ig.igUserId = String(link.id);
    ig.username = link.username || '';
    ig.token = p.access_token;
  } else if (ig.igUserId) {
    ig.token = p.access_token; // an Instagram account set up earlier still posts through the Page token
  }
  return {
    page: p.name || p.id,
    instagram: link && link.id ? (link.username || String(link.id)) : null,
    // `tasks` lists what this person may do on the Page. Posting needs CREATE_CONTENT.
    canPost: !Array.isArray(p.tasks) || p.tasks.includes('CREATE_CONTENT'),
  };
}

async function facebookCallback(settings, rec, code) {
  const n = settings.networks.facebook;
  const g = (p) => `${urls.graph}/${settings.graphVersion || 'v23.0'}/${p}`;
  const short = await request(`${g('oauth/access_token')}?${qs({
    client_id: n.appId, client_secret: n.appSecret, redirect_uri: rec.redirect, code,
  })}`);
  // A long-lived sign-in is what makes the Page tokens below last (they do not expire).
  const long = await request(`${g('oauth/access_token')}?${qs({
    grant_type: 'fb_exchange_token', client_id: n.appId, client_secret: n.appSecret, fb_exchange_token: short.data.access_token,
  })}`);
  const userToken = long.data.access_token || short.data.access_token;
  const r = await request(`${g('me/accounts')}?${qs({
    fields: 'id,name,access_token,tasks,instagram_business_account{id,username}', limit: 100, access_token: userToken,
  })}`);
  const pages = (r.data.data || []).filter((p) => p.access_token);
  if (!pages.length) {
    throw new ApiError('Facebook did not share any Pages. Connect again and, on the Pages step, choose your Page and allow everything. If the Page belongs to a Business portfolio, tick that business as well.', { fatal: true });
  }
  if (pages.length === 1) return applyPage(settings, pages[0]);
  const id = crypto.randomBytes(12).toString('hex');
  pendingPages.set(id, { pages, exp: Date.now() + TEN_MIN });
  return { pick: id, pages: pages.map((p) => ({ name: p.name || p.id })) };
}

function facebookPick(settings, id, index) {
  const rec = pendingPages.get(id);
  pendingPages.delete(id);
  const page = rec && rec.exp > Date.now() ? rec.pages[index] : null;
  if (!page) throw new ApiError('That choice expired. Press Connect again in Settings.', { fatal: true });
  return applyPage(settings, page);
}

/* ----------------------------------------------------------------- Threads */

const THREADS_SCOPES = 'threads_basic,threads_content_publish,threads_manage_insights';

function threadsStart(settings, port, via) {
  const n = settings.networks.threads;
  if (!n.appId || !n.appSecret) throw new ApiError('Enter the Threads App ID and App secret first, then save.', { fatal: true });
  const redirect = pickRedirect(settings, 'threads', port, via);
  return `${urls.threadsAuth}?${qs({
    client_id: n.appId, redirect_uri: redirect, scope: THREADS_SCOPES, response_type: 'code',
    state: newState('threads', { redirect }),
  })}`;
}

async function threadsCallback(settings, rec, code) {
  const n = settings.networks.threads;
  const short = await request(`${urls.threadsOAuth}/oauth/access_token`, {
    method: 'POST',
    form: {
      client_id: n.appId, client_secret: n.appSecret, grant_type: 'authorization_code',
      redirect_uri: rec.redirect, code,
    },
  });
  if (!short.data.access_token) throw new ApiError('Threads did not send a sign-in token. Connect again.', { fatal: true });
  // Short tokens last an hour. The long one lasts 60 days and OpenQueue renews it monthly.
  const long = await request(`${urls.threadsOAuth}/access_token?${qs({
    grant_type: 'th_exchange_token', client_secret: n.appSecret, access_token: short.data.access_token,
  })}`);
  n.token = long.data.access_token || short.data.access_token;
  n.tokenRefreshedAt = new Date().toISOString();
  let id = short.data.user_id ? String(short.data.user_id) : '';
  let username = '';
  try {
    const me = await request(`${urls.threads}/me?${qs({ fields: 'id,username', access_token: n.token })}`);
    if (me.data.id) id = String(me.data.id);
    username = me.data.username || '';
  } catch { /* the ID from the sign-in is enough */ }
  n.userId = id;
  n.username = username;
  return { username: username || id };
}

module.exports = {
  takeState, redirectUri, altRedirect, localBase,
  googleStart, googleCallback, tiktokStart, tiktokCallback,
  facebookStart, facebookCallback, facebookPick, threadsStart, threadsCallback,
};
