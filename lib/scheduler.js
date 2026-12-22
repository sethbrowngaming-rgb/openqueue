'use strict';
const store = require('./store');
const urls = require('./config');
const posts = require('./posts');
const networks = require('./networks');
const copyleaks = require('./copyleaks');

const iso = (ms) => new Date(ms).toISOString();
const backoffMs = (attempts) => urls.backoffMs || (attempts <= 1 ? 2 : 10) * 60 * 1000;

function createScheduler({ onEvent = () => {} } = {}) {
  let timer = null;
  let busy = false;
  let lastTick = null;
  const db = () => store.get();
  const maxAttempts = () => db().settings.maxAttempts || 3;

  function eligible(post, n, t) {
    const r = post.results[n];
    if (!r) return true;
    if (r.status === 'published') return false;
    if (r.status === 'publishing') return false;
    if (r.status === 'failed' && (r.fatal || r.attempts >= maxAttempts())) return false;
    if (r.nextAttemptAt && Date.parse(r.nextAttemptAt) > t) return false;
    return true;
  }

  function recompute(post) {
    const rs = posts.enabledNetworks(post).map((n) => post.results[n]);
    if (rs.length && rs.every((r) => r && r.status === 'published')) {
      post.status = 'published';
      post.publishedAt = iso(Date.now());
      return;
    }
    const waiting = rs.some((r) => !r || r.status === 'pending' ||
      (r.status === 'failed' && !r.fatal && r.attempts < maxAttempts()));
    if (waiting) post.status = 'scheduled';
    else if (rs.some((r) => r && r.status === 'published')) post.status = 'partial';
    else post.status = 'failed';
  }

  // Anything that was mid-upload when the app closed may or may not have gone out.
  // Mark it failed instead of guessing, so the same video is never posted twice by accident.
  function recover() {
    let changed = false;
    for (const p of db().posts) {
      for (const n of Object.keys(p.results || {})) {
        const r = p.results[n];
        if (r && r.status === 'publishing') {
          r.status = 'failed';
          r.fatal = true;
          r.error = 'OpenQueue closed while this was uploading. Check the network to see if it posted, then press Retry.';
          changed = true;
        }
      }
      if (p.status === 'publishing') { recompute(p); changed = true; }
    }
    if (changed) store.save();
  }

  async function runPost(post) {
    const s = db().settings;
    const t = Date.now();
    const targets = posts.enabledNetworks(post).filter((n) => eligible(post, n, t));
    if (!targets.length) {
      const before = post.status;
      recompute(post);
      if (post.status !== before) { store.save(); onEvent('post', post.id); }
      return;
    }

    post.status = 'publishing';
    for (const n of targets) {
      const prev = post.results[n] || {};
      post.results[n] = { ...prev, status: 'publishing', startedAt: iso(t), log: prev.log || [] };
    }
    store.save();
    onEvent('post', post.id);

    // Optional gate: block captions that Copyleaks scores as mostly AI-written.
    let blocked = null;
    const cl = s.copyleaks;
    if (cl.enabled && cl.mode === 'block' && !networks.isDry(s) && post.text.length >= copyleaks.MIN_CHARS) {
      try {
        const out = await copyleaks.checkText(s, post.text);
        if (out.ai != null && out.ai > cl.maxAiPercent) {
          blocked = `Copyleaks scored this caption ${out.ai}% AI, above your ${cl.maxAiPercent}% limit. Edit it and schedule again.`;
        }
      } catch { /* fail open */ }
    }

    await Promise.allSettled(targets.map(async (n) => {
      const r = post.results[n];
      const log = (msg) => { r.log.push(`${new Date().toLocaleTimeString()} ${msg}`); r.log = r.log.slice(-30); };
      r.attempts = (r.attempts || 0) + 1;
      try {
        if (blocked) { const e = new Error(blocked); e.fatal = true; throw e; }
        const out = await networks.publish(s, n, post, log);
        r.status = 'published';
        r.remoteId = String(out.id);
        r.url = out.url || null;
        r.publishedAt = iso(Date.now());
        r.error = null;
        r.fatal = false;
        r.nextAttemptAt = null;
        log('Published');
      } catch (e) {
        r.status = 'failed';
        r.error = e.message || String(e);
        r.fatal = !!e.fatal;
        r.nextAttemptAt = !e.fatal && r.attempts < maxAttempts() ? iso(Date.now() + backoffMs(r.attempts)) : null;
        log(`Failed: ${r.error}${r.nextAttemptAt ? ' (will retry)' : ''}`);
      }
    }));

    recompute(post);
    post.updatedAt = iso(Date.now());
    store.save();
    onEvent('post', post.id);
  }

  async function tick() {
    if (busy) return;
    busy = true;
    lastTick = Date.now();
    try {
      const s = db().settings;
      const t = Date.now();
      const due = db().posts
        .filter((p) => p.status === 'scheduled' && p.scheduledAt && Date.parse(p.scheduledAt) <= t)
        .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
      for (const post of due) {
        const neverTried = posts.enabledNetworks(post).every((n) => !(post.results[n] && post.results[n].attempts));
        const lateMs = t - Date.parse(post.scheduledAt);
        if (neverTried && lateMs > (s.catchUpHours || 12) * 3600 * 1000) {
          post.status = 'missed';
          store.save();
          onEvent('post', post.id);
          continue;
        }
        await runPost(post);
      }
      await maintenance();
    } catch (e) {
      console.error('Scheduler error:', e);
    } finally {
      busy = false;
    }
  }

  let lastMaint = 0;
  async function maintenance() {
    if (Date.now() - lastMaint < 6 * 3600 * 1000) return;
    lastMaint = Date.now();
    const s = db().settings;
    if (networks.isDry(s)) return;
    const d = networks.drivers.threads;
    if (posts.isConnected(s, 'threads') && d.maintenance) {
      try { await d.maintenance(networks.makeCtx(s, 'threads'), () => store.save()); } catch (e) { console.error('Threads token refresh failed:', e.message); }
    }
  }

  function start() {
    recover();
    timer = setInterval(tick, urls.tickMs);
    setTimeout(tick, 500);
  }
  function stop() { clearInterval(timer); }
  function status() { return { lastTick, busy }; }

  return { start, stop, tick, status, recompute };
}

module.exports = { createScheduler };
