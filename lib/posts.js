'use strict';
const store = require('./store');
const { NETWORKS } = store;

const LABELS = {
  youtube: 'YouTube', instagram: 'Instagram', tiktok: 'TikTok', facebook: 'Facebook', threads: 'Threads',
};

function defaultTargets() {
  return {
    youtube: { enabled: false, text: null, title: '', tags: [], privacy: 'public', madeForKids: false, synthetic: false, category: '20' },
    instagram: { enabled: false, text: null, shareToFeed: true },
    tiktok: { enabled: false, text: null, privacy: null, aigc: false, disableComment: false, disableDuet: false, disableStitch: false },
    facebook: { enabled: false, text: null, kind: 'reel' },
    threads: { enabled: false, text: null },
  };
}

function newPost() {
  const now = new Date().toISOString();
  return {
    id: store.uid(6),
    pubToken: store.uid(16),
    createdAt: now,
    updatedAt: now,
    status: 'draft',
    scheduledAt: null,
    text: '',
    media: [],
    targets: defaultTargets(),
    results: {},
  };
}

function textFor(post, net) {
  const t = post.targets[net] || {};
  return (t.text != null && t.text !== '' ? t.text : post.text) || '';
}

// Copies only the fields the editor is allowed to change.
function applyInput(post, input, mediaRegistry) {
  if (typeof input.text === 'string') post.text = input.text;
  if (Array.isArray(input.media)) {
    post.media = input.media.map((m) => mediaRegistry[m.id]).filter(Boolean).slice(0, 1);
  }
  if (input.scheduledAt !== undefined) {
    post.scheduledAt = input.scheduledAt ? new Date(input.scheduledAt).toISOString() : null;
  }
  const base = defaultTargets();
  for (const n of NETWORKS) {
    const src = input.targets && input.targets[n];
    if (!src) continue;
    const dst = post.targets[n] || base[n];
    for (const k of Object.keys(base[n])) {
      if (src[k] === undefined) continue;
      if (k === 'tags') {
        const arr = Array.isArray(src.tags) ? src.tags : String(src.tags).split(',');
        dst.tags = arr.map((s) => String(s).trim().replace(/^#/, '')).filter(Boolean).slice(0, 30);
      } else if (typeof base[n][k] === 'boolean') {
        dst[k] = !!src[k];
      } else if (k === 'text') {
        dst.text = src.text === '' || src.text == null ? null : String(src.text);
      } else {
        dst[k] = src[k];
      }
    }
    post.targets[n] = dst;
  }
  post.updatedAt = new Date().toISOString();
}

function isConnected(settings, n) {
  const c = settings.networks[n];
  switch (n) {
    case 'youtube': return !!(c.clientId && c.clientSecret && c.refreshToken);
    case 'instagram': return !!(c.igUserId && c.token);
    case 'tiktok': return !!(c.clientKey && c.clientSecret && (c.accessToken || c.refreshToken));
    case 'facebook': return !!(c.pageId && c.token);
    case 'threads': return !!(c.userId && c.token);
    default: return false;
  }
}

function validate(post, settings) {
  const errors = [];
  const warnings = [];
  const enabled = NETWORKS.filter((n) => post.targets[n] && post.targets[n].enabled);
  if (!enabled.length) errors.push('Pick at least one network.');
  const media = post.media[0];
  const dry = settings.dryRun || process.env.OQ_DRYRUN === '1';

  for (const n of enabled) {
    const label = LABELS[n];
    const text = textFor(post, n);
    const t = post.targets[n];
    if (!dry && !isConnected(settings, n)) errors.push(`${label} isn't connected yet. Add its keys in Settings.`);
    if ((n === 'youtube' || n === 'tiktok') && (!media || media.kind !== 'video')) errors.push(`${label} needs a video.`);
    if (n === 'instagram' && !media) errors.push('Instagram needs a video or an image.');
    if (n === 'threads' && !media && !text.trim()) errors.push('Threads needs text or media.');
    if (n === 'facebook' && !media && !text.trim()) errors.push('Facebook needs text or media.');
    if (n === 'youtube') {
      if (!String(t.title || '').trim()) errors.push('YouTube needs a title.');
      if (String(t.title || '').length > 100) errors.push('YouTube titles are limited to 100 characters.');
      if (text.length > 5000) errors.push('YouTube descriptions are limited to 5,000 characters.');
    }
    if (n === 'instagram' && text.length > 2200) errors.push('Instagram captions are limited to 2,200 characters.');
    if (n === 'tiktok' && text.length > 2200) errors.push('TikTok captions are limited to 2,200 characters.');
    if (n === 'threads' && text.length > 500) errors.push('Threads posts are limited to 500 characters.');
    if (!dry && media && (n === 'threads' || (n === 'instagram' && media.kind === 'image')) && !settings.publicBaseUrl) {
      errors.push(`${label} pulls files from a public link. Set one up under Settings > Public link.`);
    }
    if (media && media.kind === 'video' && media.width && media.height && media.width > media.height &&
        (n === 'instagram' || n === 'tiktok')) {
      warnings.push(`${label} expects vertical video. This one is wider than it is tall.`);
    }
    if (n === 'youtube' && media && media.duration && media.duration > 180) {
      warnings.push('Longer than 3 minutes, so YouTube will treat it as a regular video, not a Short.');
    }
  }
  if (post.scheduledAt && Date.parse(post.scheduledAt) < Date.now() - 60000) {
    warnings.push('That time has passed, so this will go out right away.');
  }
  return { errors, warnings };
}

function enabledNetworks(post) {
  return NETWORKS.filter((n) => post.targets[n] && post.targets[n].enabled);
}

module.exports = { LABELS, defaultTargets, newPost, textFor, applyInput, validate, isConnected, enabledNetworks };
