'use strict';
const fs = require('fs');
const path = require('path');
const { MEDIA_DIR } = require('../store');
const { ApiError } = require('../http');
const urls = require('../config');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enc = encodeURIComponent;
const MAX_BYTES = 1.5 * 1024 * 1024 * 1024;

async function readBuf(m) {
  const p = path.join(MEDIA_DIR, m.file);
  let st;
  try { st = await fs.promises.stat(p); } catch {
    throw new ApiError(`The file "${m.name}" is missing from the media folder.`, { fatal: true });
  }
  if (st.size > MAX_BYTES) throw new ApiError('Files over 1.5 GB are not supported.', { fatal: true });
  return fs.promises.readFile(p);
}

// Address a platform can use to download the file (Threads and Instagram images need this).
function publicUrl(ctx, m) {
  const base = String(ctx.settings.publicBaseUrl || '').replace(/\/+$/, '');
  if (!base) return null;
  return `${base}/pub/${ctx.post.pubToken}/${enc(m.file)}`;
}

function needPublicUrl(ctx, m, label) {
  const u = publicUrl(ctx, m);
  if (!u) {
    throw new ApiError(`${label} downloads the file from a public link. Set one up under Settings > Public link.`, { fatal: true });
  }
  return u;
}

// Polls fn() until it returns a value that isn't undefined, or times out.
async function poll(fn, { timeoutMs = 5 * 60 * 1000, label = 'The platform' } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const out = await fn();
    if (out !== undefined) return out;
    if (Date.now() > end) throw new ApiError(`${label} is still processing the upload. It may appear later; check before retrying.`, { fatal: true });
    await sleep(urls.pollMs);
  }
}

module.exports = { sleep, enc, readBuf, publicUrl, needPublicUrl, poll };
