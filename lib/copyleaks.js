'use strict';
// Optional AI-text check for captions, using the Copyleaks AI Detector API.
// Off by default. Fails open: if Copyleaks can't be reached the post is not blocked.
const urls = require('./config');
const { request } = require('./http');
const store = require('./store');

const cache = { key: '', token: '', exp: 0 };
const MIN_CHARS = 255;

async function login(cl) {
  const key = `${cl.email}:${cl.apiKey}`;
  if (cache.key === key && cache.exp > Date.now() + 60000) return cache.token;
  const r = await request(`${urls.copyleaksId}/v3/account/login/api`, { method: 'POST', json: { email: cl.email, key: cl.apiKey } });
  cache.key = key;
  cache.token = r.data.access_token;
  cache.exp = r.data['.expires'] ? Date.parse(r.data['.expires']) : Date.now() + 3600 * 1000;
  return cache.token;
}

async function checkText(settings, text) {
  const cl = settings.copyleaks;
  if (!cl.email || !cl.apiKey) return { skipped: 'Add your Copyleaks email and API key in Settings.' };
  if (String(text || '').length < MIN_CHARS) return { skipped: `Copyleaks needs at least ${MIN_CHARS} characters to score text.` };
  const token = await login(cl);
  const scanId = `oq-${Date.now().toString(36)}${store.uid(3)}`;
  const r = await request(`${urls.copyleaksApi}/v2/writer-detector/${scanId}/check`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, json: { text, sandbox: false },
  });
  const sum = r.data.summary || {};
  const ai = typeof sum.ai === 'number' ? Math.round(sum.ai * 100) : null;
  const human = typeof sum.human === 'number' ? Math.round(sum.human * 100) : null;
  return { ai, human };
}

module.exports = { checkText, MIN_CHARS };
