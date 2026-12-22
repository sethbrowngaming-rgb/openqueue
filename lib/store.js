'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.resolve(process.env.OQ_DATA || path.join(__dirname, '..', 'data'));
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const DB_FILE = path.join(DATA_DIR, 'db.json');
fs.mkdirSync(MEDIA_DIR, { recursive: true });

const NETWORKS = ['youtube', 'instagram', 'tiktok', 'facebook', 'threads'];
const SECRET_KEYS = new Set(['token', 'clientSecret', 'refreshToken', 'accessToken', 'apiKey', 'appSecret']);
const MASK = '\u2022\u2022\u2022\u2022 saved';

function defaults() {
  return {
    version: 1,
    settings: {
      port: 3939,
      dryRun: false,
      publicBaseUrl: '',
      graphVersion: 'v23.0',
      catchUpHours: 12,
      maxAttempts: 3,
      autoShorts: true,
      copyleaks: { enabled: false, mode: 'warn', email: '', apiKey: '', maxAiPercent: 50 },
      networks: {
        youtube: { clientId: '', clientSecret: '', refreshToken: '', channelTitle: '' },
        instagram: { igUserId: '', username: '', token: '' },
        tiktok: {
          clientKey: '', clientSecret: '', accessToken: '', refreshToken: '', openId: '',
          expiresAt: 0, displayName: '', defaultPrivacy: 'SELF_ONLY',
        },
        facebook: { appId: '', appSecret: '', pageId: '', pageName: '', token: '', extraScopes: '' },
        threads: { appId: '', appSecret: '', userId: '', username: '', token: '', tokenRefreshedAt: null },
      },
    },
    media: {},
    posts: [],
    stats: [],
    accountStats: [],
    statsUpdatedAt: null,
  };
}

function merge(base, over) {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return base;
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const k of Object.keys(over)) {
    if (base && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) &&
        over[k] && typeof over[k] === 'object' && !Array.isArray(over[k])) {
      out[k] = merge(base[k], over[k]);
    } else {
      out[k] = over[k];
    }
  }
  return out;
}

let db = null;

function load() {
  if (db) return db;
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') {
      // Unreadable file: keep a copy instead of overwriting it.
      try { fs.copyFileSync(DB_FILE, `${DB_FILE}.unreadable-${Date.now()}`); } catch { /* ignore */ }
    }
  }
  db = merge(defaults(), raw || {});
  return db;
}

function backupIfDue() {
  const day = new Date().toISOString().slice(0, 10);
  const file = path.join(DATA_DIR, `backup-${day}.json`);
  if (fs.existsSync(file) || !fs.existsSync(DB_FILE)) return;
  try {
    fs.copyFileSync(DB_FILE, file);
    const old = fs.readdirSync(DATA_DIR).filter((f) => /^backup-.*\.json$/.test(f)).sort().slice(0, -7);
    for (const f of old) fs.unlinkSync(path.join(DATA_DIR, f));
  } catch { /* backups are best effort */ }
}

function save() {
  const tmp = `${DB_FILE}.tmp`;
  backupIfDue();
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function uid(bytes = 8) { return crypto.randomBytes(bytes).toString('hex'); }

function maskSettings(s) {
  const walk = (o) => {
    const out = Array.isArray(o) ? [] : {};
    for (const k of Object.keys(o)) {
      const v = o[k];
      if (SECRET_KEYS.has(k)) out[k] = v ? MASK : '';
      else if (v && typeof v === 'object') out[k] = walk(v);
      else out[k] = v;
    }
    return out;
  };
  return walk(s);
}

// Applies settings edits from the UI. Secret fields that come back masked or undefined are left alone;
// null clears a secret.
function mergeSettings(cur, incoming) {
  const walk = (c, inc) => {
    for (const k of Object.keys(inc || {})) {
      const v = inc[k];
      if (SECRET_KEYS.has(k)) {
        if (v === null) c[k] = '';
        else if (typeof v === 'string' && v !== '' && v !== MASK) c[k] = v.trim();
      } else if (v && typeof v === 'object' && !Array.isArray(v) && c[k] && typeof c[k] === 'object') {
        walk(c[k], v);
      } else if (k in c) {
        c[k] = typeof v === 'string' ? v.trim() : v;
      }
    }
  };
  walk(cur, incoming);
}

module.exports = {
  DATA_DIR, MEDIA_DIR, DB_FILE, NETWORKS, MASK,
  get: load, save, uid, maskSettings, mergeSettings,
};
