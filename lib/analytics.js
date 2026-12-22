'use strict';
const store = require('./store');
const posts = require('./posts');
const networks = require('./networks');

const DAY = 86400000;
const METRICS = ['views', 'likes', 'comments', 'shares'];
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// Pulls fresh numbers for everything published in the last 90 days, plus follower counts.
async function refresh() {
  const db = store.get();
  const s = db.settings;
  const now = Date.now();
  const errors = [];
  let count = 0;
  if (networks.isDry(s)) return { count, errors: ['Test mode is on, so there is nothing real to measure.'] };

  for (const p of db.posts) {
    if (p.status !== 'published' && p.status !== 'partial') continue;
    if (now - Date.parse(p.publishedAt || p.updatedAt) > 90 * DAY) continue;
    for (const n of posts.enabledNetworks(p)) {
      const r = p.results[n];
      if (!r || r.status !== 'published' || !r.remoteId || r.remoteId.startsWith('dry-')) continue;
      if (!posts.isConnected(s, n)) continue;
      try {
        const st = await networks.drivers[n].stats(networks.makeCtx(s, n, p), r.remoteId);
        const clean = {};
        for (const m of METRICS) if (typeof st[m] === 'number' && !Number.isNaN(st[m])) clean[m] = st[m];
        if (Object.keys(clean).length) {
          r.latest = { ...clean, t: new Date(now).toISOString() };
          db.stats.push({ t: new Date(now).toISOString(), postId: p.id, network: n, ...clean });
          count++;
        }
      } catch (e) {
        errors.push(`${posts.LABELS[n]}: ${e.message}`);
      }
    }
  }

  for (const n of store.NETWORKS) {
    if (!posts.isConnected(s, n)) continue;
    try {
      const a = await networks.drivers[n].account(networks.makeCtx(s, n));
      if (a && (a.followers != null || a.views != null)) {
        db.accountStats.push({ t: new Date(now).toISOString(), network: n, ...a });
      }
    } catch (e) {
      errors.push(`${posts.LABELS[n]} account: ${e.message}`);
    }
  }

  // Keep one snapshot per post and network per 6 hours, and forget anything older than a year.
  const seen = new Set();
  db.stats = db.stats.filter((x) => now - Date.parse(x.t) < 365 * DAY).reverse().filter((x) => {
    const key = `${x.postId}|${x.network}|${Math.floor(Date.parse(x.t) / (6 * 3600 * 1000))}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).reverse();
  db.accountStats = db.accountStats.filter((x) => now - Date.parse(x.t) < 365 * DAY).slice(-2000);
  db.statsUpdatedAt = new Date(now).toISOString();
  store.save();
  return { count, errors };
}

function summary() {
  const db = store.get();
  const byNetwork = {};
  for (const n of store.NETWORKS) byNetwork[n] = { posts: 0, views: 0, likes: 0, comments: 0, shares: 0 };
  const rows = [];

  for (const p of db.posts) {
    if (p.status !== 'published' && p.status !== 'partial') continue;
    for (const n of posts.enabledNetworks(p)) {
      const r = p.results[n];
      if (!r || r.status !== 'published') continue;
      const l = r.latest || {};
      byNetwork[n].posts++;
      for (const m of METRICS) byNetwork[n][m] += l[m] || 0;
      rows.push({
        postId: p.id, network: n, publishedAt: r.publishedAt, url: r.url,
        title: (p.targets.youtube && p.targets.youtube.title) || p.text.split('\n')[0].slice(0, 90) || '(no text)',
        hasStats: !!r.latest, views: l.views, likes: l.likes, comments: l.comments, shares: l.shares,
      });
    }
  }
  rows.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));

  // Daily running totals per network from the saved snapshots (latest value per post up to each day).
  const series = {};
  const snaps = db.stats.slice().sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  if (snaps.length) {
    const first = Date.parse(snaps[0].t);
    const days = [];
    for (let t = Date.parse(day(first)); t <= Date.now(); t += DAY) days.push(day(t));
    for (const n of store.NETWORKS) {
      const mine = snaps.filter((x) => x.network === n);
      if (!mine.length) continue;
      series[n] = days.map((d) => {
        const end = Date.parse(d) + DAY;
        const latest = {};
        for (const x of mine) if (Date.parse(x.t) < end) latest[x.postId] = x.views || 0;
        return { d, views: Object.values(latest).reduce((a, b) => a + b, 0) };
      });
    }
  }

  const accounts = {};
  for (const x of db.accountStats) accounts[x.network] = x;

  const totals = { views: 0, likes: 0, comments: 0, shares: 0 };
  for (const n of Object.keys(byNetwork)) for (const m of METRICS) totals[m] += byNetwork[n][m];
  return { updatedAt: db.statsUpdatedAt, totals, byNetwork, rows, series, accounts };
}

module.exports = { refresh, summary };
