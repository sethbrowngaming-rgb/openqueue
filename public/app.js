(() => {
  'use strict';

  /* ------------------------------------------------------------ basics */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NETS = ['youtube', 'instagram', 'tiktok', 'facebook', 'threads'];
  const NAME = { youtube: 'YouTube', instagram: 'Instagram', tiktok: 'TikTok', facebook: 'Facebook', threads: 'Threads' };
  const SHORT = { youtube: 'YT', instagram: 'IG', tiktok: 'TT', facebook: 'FB', threads: 'TH' };
  const STATUS = {
    draft: ['\u270E', 'Draft'], scheduled: ['\u25F7', 'Scheduled'], publishing: ['\u21E1', 'Posting'],
    published: ['\u2713', 'Posted'], partial: ['\u25D0', 'Partly posted'], failed: ['\u26A0', 'Failed'], missed: ['\u21B7', 'Missed'],
  };
  const pad = (n) => String(n).padStart(2, '0');
  const dkey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const tfmt = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const toInput = (iso) => { const d = new Date(iso); return `${dkey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());
  const fmtN = (n) => window.Charts.fmt(n);

  function whenLabel(d) {
    const t0 = startOfDay(new Date());
    const diff = Math.round((startOfDay(d) - t0) / 86400000);
    const day = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday'
      : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    return `${day} ${tfmt(d)}`;
  }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: { 'X-OpenQueue': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.login) { location.href = '/login'; throw new Error('Signing you out. Sign in again.'); }
    if (!res.ok) { const e = new Error(data.error || `Request failed (${res.status})`); e.data = data; throw e; }
    return data;
  }

  let toastTimer;
  function toast(msg, bad) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = `show${bad ? ' bad' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = ''; }, bad ? 6000 : 2600);
  }

  const S = { state: null, posts: [], analytics: null, cal: { mode: 'month', cursor: new Date() }, c: null };

  const pips = (p) => `<span class="pips">${NETS.filter((n) => p.targets[n] && p.targets[n].enabled)
    .map((n) => `<span class="pip ${n}" title="${NAME[n]}">${SHORT[n]}</span>`).join('')}</span>`;
  const stMark = (s) => `<span class="st ${s}"><i aria-hidden="true">${STATUS[s][0]}</i>${STATUS[s][1]}</span>`;
  function titleOf(p) {
    const yt = p.targets.youtube;
    if (yt && yt.enabled && yt.title) return yt.title;
    return (p.text || '').split('\n')[0].trim() || (p.media[0] ? p.media[0].name : '(empty post)');
  }

  /* ------------------------------------------------------------ loading */
  async function loadPosts() { S.posts = (await api('GET', '/api/posts')).posts; }
  async function loadState() { S.state = await api('GET', '/api/state'); }

  function renderChrome() {
    const route = currentRoute().name;
    $$('.top nav a').forEach((a) => a.classList.toggle('on', a.dataset.nav === route || (route === 'post' && a.dataset.nav === 'calendar')));

    const st = S.state;
    $('#signout').hidden = !(st && st.hosted);
    const banner = [];
    if (st && st.dry) banner.push('<div class="banner test"><b>Test mode is on.</b> Nothing is sent to any network. <a href="#/settings">Turn it off in Settings</a> when you are ready to post for real.</div>');
    else if (st && !NETS.some((n) => st.connected[n])) banner.push('<div class="banner">No networks are connected yet. <a href="#/settings">Add your keys in Settings</a> to start posting.</div>');
    $('#banner').innerHTML = banner.join('');

    const now = Date.now();
    const next = S.posts.filter((p) => p.status === 'scheduled' && p.scheduledAt && Date.parse(p.scheduledAt) >= now - 60000)
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0];
    const bad = S.posts.filter((p) => ['failed', 'partial', 'missed'].includes(p.status)).length;
    const live = S.posts.some((p) => p.status === 'publishing');
    $('#nextup').innerHTML = [
      live ? '<span><b>Posting now\u2026</b></span>' : next ? `<span>Next up <b>${esc(whenLabel(new Date(next.scheduledAt)))}</b> ${pips(next)}</span>` : '<span>Nothing scheduled</span>',
      bad ? `<a class="attention" href="#/calendar">${bad} need${bad === 1 ? 's' : ''} attention</a>` : '',
    ].join('');
  }

  /* ------------------------------------------------------------- routing */
  function currentRoute() {
    const h = location.hash.replace(/^#/, '') || '/calendar';
    const [path, qs] = h.split('?');
    const parts = path.split('/').filter(Boolean);
    return { name: parts[0] || 'calendar', arg: parts[1], q: new URLSearchParams(qs || '') };
  }

  async function render() {
    const r = currentRoute();
    if (!S.state) await Promise.all([loadState(), loadPosts()]);
    renderChrome();
    window.scrollTo(0, 0);
    if (r.name === 'calendar') viewCalendar();
    else if (r.name === 'post') await viewComposer(r.arg, r.q);
    else if (r.name === 'analytics') await viewAnalytics();
    else if (r.name === 'settings') viewSettings();
    else location.hash = '#/calendar';
  }

  /* ------------------------------------------------------------- calendar */
  function viewCalendar() {
    const { mode, cursor } = S.cal;
    const cur = startOfDay(cursor);
    let start;
    let weeks;
    let title;
    if (mode === 'month') {
      const first = new Date(cur.getFullYear(), cur.getMonth(), 1);
      const dim = new Date(cur.getFullYear(), cur.getMonth() + 1, 0).getDate();
      weeks = Math.ceil((first.getDay() + dim) / 7);
      start = addDays(first, -first.getDay());
      title = first.toLocaleDateString([], { month: 'long', year: 'numeric' });
    } else {
      start = addDays(cur, -cur.getDay());
      weeks = 1;
      const end = addDays(start, 6);
      title = `${start.toLocaleDateString([], { month: 'short', day: 'numeric' })} \u2013 ${end.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}`;
    }
    const byDay = {};
    for (const p of S.posts) if (p.scheduledAt) (byDay[dkey(new Date(p.scheduledAt))] ||= []).push(p);
    for (const k of Object.keys(byDay)) byDay[k].sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));

    const todayKey = dkey(new Date());
    const limit = mode === 'month' ? 3 : 12;
    let cells = '';
    for (let i = 0; i < weeks * 7; i++) {
      const d = addDays(start, i);
      const k = dkey(d);
      const list = byDay[k] || [];
      const out = mode === 'month' && d.getMonth() !== cur.getMonth();
      cells += `<div class="day${out ? ' out' : ''}${k === todayKey ? ' today' : ''}" data-day="${k}">
        <div class="dnum"><span>${d.getDate()}<small class="dow"> ${d.toLocaleDateString([], { weekday: 'long' })}</small></span>${list.length > limit ? `<span class="faint">${list.length}</span>` : ''}</div>
        ${list.slice(0, limit).map((p) => {
    const drag = p.status === 'scheduled' || p.status === 'draft';
    return `<a class="chip ${p.status}" href="#/post/${p.id}" ${drag ? 'draggable="true"' : ''} data-id="${p.id}">
            <div class="t"><span class="tm">${tfmt(new Date(p.scheduledAt))}</span><span title="${STATUS[p.status][1]}" aria-label="${STATUS[p.status][1]}">${STATUS[p.status][0]}<span class="sl"> ${STATUS[p.status][1]}</span></span></div>
            <div class="x">${esc(titleOf(p))}</div>${pips(p)}</a>`;
  }).join('')}
        ${list.length > limit ? `<a class="more" href="#/calendar" data-week="${k}">+${list.length - limit} more</a>` : ''}
      </div>`;
    }

    const now = Date.now();
    const upcoming = S.posts.filter((p) => p.status === 'scheduled' && p.scheduledAt).sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt)).slice(0, 6);
    const attention = S.posts.filter((p) => ['failed', 'partial', 'missed'].includes(p.status)).sort((a, b) => Date.parse(b.scheduledAt || 0) - Date.parse(a.scheduledAt || 0)).slice(0, 6);
    const drafts = S.posts.filter((p) => p.status === 'draft').sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 5);
    const q = (p, withDate) => `<a class="qitem" href="#/post/${p.id}">
      <div class="qt"><span>${p.scheduledAt && withDate ? esc(whenLabel(new Date(p.scheduledAt))) : stMark(p.status)}</span>${pips(p)}</div>
      <div class="qx">${esc(titleOf(p))}</div></a>`;

    $('#view').innerHTML = `
      <div class="cal-wrap">
        <div>
          <div class="cal-nav">
            <h2>${esc(title)}</h2>
            <button class="btn quiet" data-nav-step="-1" aria-label="Previous">\u2039</button>
            <button class="btn quiet" data-nav-today>Today</button>
            <button class="btn quiet" data-nav-step="1" aria-label="Next">\u203A</button>
            <span class="grow"></span>
            <div class="seg" role="group" aria-label="Calendar view">
              <button class="${mode === 'month' ? 'on' : ''}" data-mode="month">Month</button>
              <button class="${mode === 'week' ? 'on' : ''}" data-mode="week">Week</button>
            </div>
          </div>
          <div class="cal ${mode}">
            <div class="cal-head">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div>${d}</div>`).join('')}</div>
            <div class="cal-grid">${cells}</div>
          </div>
        </div>
        <aside class="side">
          <section><h3>Up next</h3>${upcoming.length ? upcoming.map((p) => q(p, true)).join('') : '<div class="empty">Nothing scheduled yet. Start a <a href="#/post/new"><u>new post</u></a>, or click any day on the calendar.</div>'}</section>
          ${attention.length ? `<section><h3>Needs attention</h3>${attention.map((p) => q(p, false)).join('')}</section>` : ''}
          ${drafts.length ? `<section><h3>Drafts</h3>${drafts.map((p) => q(p, false)).join('')}</section>` : ''}
        </aside>
      </div>`;

    const v = $('#view');
    v.onclick = (e) => {
      const step = e.target.closest('[data-nav-step]');
      if (step) {
        const n = Number(step.dataset.navStep);
        S.cal.cursor = mode === 'month' ? new Date(cur.getFullYear(), cur.getMonth() + n, 1) : addDays(cur, 7 * n);
        return viewCalendar();
      }
      if (e.target.closest('[data-nav-today]')) { S.cal.cursor = new Date(); return viewCalendar(); }
      const m = e.target.closest('[data-mode]');
      if (m) { S.cal.mode = m.dataset.mode; return viewCalendar(); }
      const more = e.target.closest('[data-week]');
      if (more) { e.preventDefault(); const [y, mo, d] = more.dataset.week.split('-').map(Number); S.cal.cursor = new Date(y, mo - 1, d); S.cal.mode = 'week'; return viewCalendar(); }
      const day = e.target.closest('.day');
      if (day && !e.target.closest('.chip')) {
        const [y, mo, d] = day.dataset.day.split('-').map(Number);
        if (new Date(y, mo - 1, d + 1) < new Date()) return;
        location.hash = `#/post/new?date=${day.dataset.day}`;
      }
      return undefined;
    };

    // Drag a chip onto another day to move it, keeping the time of day.
    v.ondragstart = (e) => { const c = e.target.closest('.chip'); if (c) e.dataTransfer.setData('text/plain', c.dataset.id); };
    v.ondragover = (e) => { const d = e.target.closest('.day'); if (d) { e.preventDefault(); $$('.day.over').forEach((x) => x.classList.remove('over')); d.classList.add('over'); } };
    v.ondragleave = (e) => { if (!e.relatedTarget || !e.relatedTarget.closest || !e.relatedTarget.closest('.day')) $$('.day.over').forEach((x) => x.classList.remove('over')); };
    v.ondrop = async (e) => {
      const d = e.target.closest('.day');
      if (!d) return;
      e.preventDefault();
      $$('.day.over').forEach((x) => x.classList.remove('over'));
      const p = S.posts.find((x) => x.id === e.dataTransfer.getData('text/plain'));
      if (!p) return;
      const old = new Date(p.scheduledAt);
      const [y, mo, dd] = d.dataset.day.split('-').map(Number);
      const nd = new Date(y, mo - 1, dd, old.getHours(), old.getMinutes());
      if (nd.getTime() < Date.now()) return toast('That time has already passed.', true);
      try {
        if (p.status === 'scheduled') await api('POST', `/api/posts/${p.id}/schedule`, { scheduledAt: nd.toISOString() });
        else await api('PUT', `/api/posts/${p.id}`, { scheduledAt: nd.toISOString() });
        await loadPosts();
        renderChrome();
        viewCalendar();
        toast(`Moved to ${whenLabel(nd)}`);
      } catch (err) { toast(err.message, true); }
      return undefined;
    };
    void now;
  }

  /* ------------------------------------------------------------- composer */
  const blankTargets = () => ({
    youtube: { enabled: false, text: null, title: '', tags: [], privacy: 'public', madeForKids: false, synthetic: false, category: '20' },
    instagram: { enabled: false, text: null, shareToFeed: true },
    tiktok: { enabled: false, text: null, privacy: null, aigc: false, disableComment: false, disableDuet: false, disableStitch: false },
    facebook: { enabled: false, text: null, kind: 'reel' },
    threads: { enabled: false, text: null },
  });

  function getPath(o, path) { return path.split('.').reduce((a, k) => (a == null ? a : a[k]), o); }
  function setPath(o, path, v) { const ks = path.split('.'); const last = ks.pop(); ks.reduce((a, k) => a[k], o)[last] = v; }

  async function viewComposer(id, q) {
    let post;
    if (id && id !== 'new') {
      await loadPosts();
      post = S.posts.find((p) => p.id === id);
      if (!post) { toast('That post no longer exists.', true); location.hash = '#/calendar'; return; }
      post = JSON.parse(JSON.stringify(post));
    } else {
      post = { id: null, status: 'draft', text: '', media: [], scheduledAt: null, targets: blankTargets(), results: {} };
      const conn = S.state.connected;
      const any = NETS.some((n) => conn[n]);
      for (const n of NETS) post.targets[n].enabled = S.state.dry && !any ? true : !!conn[n];
      const date = q && q.get('date');
      if (date) post.scheduledAt = new Date(`${date}T18:00:00`).toISOString();
    }
    S.c = { post, dirty: false, autoTitle: !post.targets.youtube.title, uploading: false };
    const locked = post.status === 'published' || post.status === 'publishing';

    const netCard = (n) => {
      const t = post.targets[n];
      const conn = S.state.connected[n] || S.state.dry;
      const over = (label) => `<label class="field"><span>${label}</span><textarea data-b="targets.${n}.text" placeholder="Leave empty to use the main caption" rows="3">${esc(t.text || '')}</textarea></label>`;
      let body = '';
      if (n === 'youtube') {
        body = `<label class="field"><span>Title</span><input type="text" data-b="targets.youtube.title" maxlength="100" value="${esc(t.title)}"><span class="count" data-count-for="targets.youtube.title" data-max="100"></span></label>
          ${over('Description')}
          <label class="field"><span>Tags</span><input type="text" data-b="targets.youtube.tags" value="${esc((t.tags || []).join(', '))}" placeholder="godot, indiedev, horror game"><span class="hint">Separate with commas.</span></label>
          <div class="sgrid">
            <label class="field"><span>Visibility</span><select data-b="targets.youtube.privacy">${['public', 'unlisted', 'private'].map((v) => `<option value="${v}"${t.privacy === v ? ' selected' : ''}>${v[0].toUpperCase() + v.slice(1)}</option>`).join('')}</select></label>
            <label class="field"><span>Category</span><select data-b="targets.youtube.category">${[['20', 'Gaming'], ['28', 'Science & Technology'], ['24', 'Entertainment'], ['27', 'Education'], ['22', 'People & Blogs']].map(([v, l]) => `<option value="${v}"${t.category === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
          </div>
          <label class="check"><input type="checkbox" data-b="targets.youtube.madeForKids"${t.madeForKids ? ' checked' : ''}> Made for kids</label>
          <label class="check" style="margin:8px 0 10px"><input type="checkbox" data-b="targets.youtube.synthetic"${t.synthetic ? ' checked' : ''}> Contains AI-generated or altered content</label>`;
      } else if (n === 'instagram') {
        body = `${over('Caption')}<label class="check" style="margin-bottom:10px"><input type="checkbox" data-b="targets.instagram.shareToFeed"${t.shareToFeed ? ' checked' : ''}> Also show the Reel on my profile grid</label>`;
      } else if (n === 'tiktok') {
        body = `${over('Caption')}
          <label class="field"><span>Who can watch</span><select data-b="targets.tiktok.privacy">${[['', 'Account default (set in Settings)'], ['PUBLIC_TO_EVERYONE', 'Everyone'], ['MUTUAL_FOLLOW_FRIENDS', 'Friends'], ['SELF_ONLY', 'Only me']].map(([v, l]) => `<option value="${v}"${(t.privacy || '') === v ? ' selected' : ''}>${l}</option>`).join('')}</select>
            <span class="hint">TikTok forces "Only me" until it approves your app.</span></label>
          <label class="check"><input type="checkbox" data-b="targets.tiktok.aigc"${t.aigc ? ' checked' : ''}> Contains AI-generated content</label>
          <div class="row wrap" style="margin:8px 0 10px">
            <label class="check"><input type="checkbox" data-b="targets.tiktok.disableComment"${t.disableComment ? ' checked' : ''}> Turn off comments</label>
            <label class="check"><input type="checkbox" data-b="targets.tiktok.disableDuet"${t.disableDuet ? ' checked' : ''}> Turn off duets</label>
            <label class="check"><input type="checkbox" data-b="targets.tiktok.disableStitch"${t.disableStitch ? ' checked' : ''}> Turn off stitches</label>
          </div>`;
      } else if (n === 'facebook') {
        body = `${over('Caption')}<label class="field"><span>Post as</span><select data-b="targets.facebook.kind"><option value="reel"${t.kind === 'reel' ? ' selected' : ''}>Reel</option><option value="video"${t.kind === 'video' ? ' selected' : ''}>Regular video</option></select></label>`;
      } else {
        body = `${over('Post text')}<span class="count" data-count-for="targets.threads.text" data-max="500" data-fallback="text"></span>`;
      }
      return `<div class="net${t.enabled ? ' on' : ''}" data-net="${n}">
        <div class="nh"><label><input type="checkbox" data-b="targets.${n}.enabled"${t.enabled ? ' checked' : ''}><span class="pip ${n}">${SHORT[n]}</span><b>${NAME[n]}</b></label>
          ${conn ? '' : '<a class="tag" href="#/settings">Not connected</a>'}</div>
        <div class="nb">${body}</div></div>`;
    };

    const m = post.media[0];
    $('#view').innerHTML = `
      <div class="pagehead"><h1>${post.id ? 'Edit post' : 'New post'}</h1>${post.id ? stMark(post.status) : ''}
        <span class="sp"><a class="btn quiet" href="#/calendar">Back to calendar</a></span></div>
      <div class="composer">
        <div>
          <div class="panel">
            <h3 style="margin-bottom:10px">Video or image</h3>
            <div id="mediaBox"></div>
          </div>
          <div class="panel">
            <label class="field" style="margin:0"><span>Main caption</span>
              <textarea id="caption" data-b="text" rows="7" placeholder="Used on every network unless you write a different one for it.">${esc(post.text)}</textarea>
              <span class="count" data-count-for="text"></span></label>
            ${S.state.settings.copyleaks.enabled ? '<div class="row" style="margin-top:8px"><button class="btn" id="clCheck" type="button">Check with Copyleaks</button><span class="hint" id="clOut"></span></div>' : ''}
          </div>
          <div class="panel">
            <h3 style="margin-bottom:10px">When</h3>
            <label class="field" style="margin-bottom:6px"><span>Date and time (this device's clock)</span>
              <input type="datetime-local" id="when" value="${post.scheduledAt ? toInput(post.scheduledAt) : ''}"></label>
            <ul class="issues" id="issues" aria-live="polite"></ul>
            <div class="actions" id="actions"></div>
          </div>
          ${Object.keys(post.results || {}).length ? `<div class="panel"><h3 style="margin-bottom:6px">Results</h3>${resultsHtml(post)}</div>` : ''}
        </div>
        <div>
          <h3 style="margin-bottom:10px">Post to</h3>
          ${NETS.map(netCard).join('')}
        </div>
      </div>`;
    void m;
    drawMedia();
    bindComposer();
    updateCounts();
    if (locked) $$('#view input, #view textarea, #view select').forEach((el) => { el.disabled = true; });
    drawActions();
    validateLive();
  }

  function resultsHtml(post) {
    const items = NETS.filter((n) => post.results[n]).map((n) => {
      const r = post.results[n];
      const map = { published: 'published', failed: 'failed', publishing: 'publishing', pending: 'scheduled' };
      const s = map[r.status] || 'scheduled';
      const label = r.status === 'pending' ? 'Waiting' : STATUS[s][1];
      return `<li><div class="row"><span class="pip ${n}">${SHORT[n]}</span><b>${NAME[n]}</b>
        <span class="st ${s}"><i aria-hidden="true">${STATUS[s][0]}</i>${label}</span>
        <span class="grow"></span>${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener"><u>Open post</u></a>` : ''}</div>
        ${r.error ? `<div class="err">${esc(r.error)}${r.nextAttemptAt ? ` Trying again at ${esc(tfmt(new Date(r.nextAttemptAt)))}.` : ''}</div>` : ''}
        ${r.log && r.log.length ? `<details><summary>Log</summary><pre>${esc(r.log.join('\n'))}</pre></details>` : ''}</li>`;
    });
    return `<ul class="results">${items.join('')}</ul>`;
  }

  function drawMedia() {
    const c = S.c;
    const box = $('#mediaBox');
    const m = c.post.media[0];
    if (m) {
      const meta = [m.kind === 'video' && m.duration ? `${Math.round(m.duration)} sec` : '', m.width ? `${m.width}\u00D7${m.height}` : '', sizeLabel(m.size)].filter(Boolean).join(' \u00B7 ');
      box.innerHTML = `<div class="preview">
        ${m.kind === 'video' ? `<video src="/media/${esc(m.file)}" muted controls preload="metadata"></video>` : `<img src="/media/${esc(m.file)}" alt="">`}
        <div><div><b>${esc(m.name)}</b></div><div class="muted">${esc(meta)}</div>
        <div class="actions"><button class="btn quiet" id="rmMedia" type="button">Remove</button></div></div></div>`;
      $('#rmMedia').onclick = () => { c.post.media = []; touch(); drawMedia(); };
    } else {
      box.innerHTML = `<label class="drop" id="drop" tabindex="0">
        <div><b>Drop a video or image here</b></div><div class="hint">or click to choose a file. MP4, MOV, WebM, JPG or PNG.</div>
        <input type="file" id="file" accept="video/mp4,video/quicktime,video/webm,image/jpeg,image/png,.mp4,.mov,.webm,.m4v,.jpg,.jpeg,.png" hidden>
        <div class="bar" id="bar" hidden><div></div></div></label>`;
      const drop = $('#drop');
      const pick = (f) => f && upload(f);
      $('#file').onchange = (e) => pick(e.target.files[0]);
      drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
      drop.ondragleave = () => drop.classList.remove('over');
      drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); pick(e.dataTransfer.files[0]); };
      drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#file').click(); } };
    }
  }

  function upload(file) {
    if (S.state && S.state.hosted) return uploadChunked(file);
    const c = S.c;
    const bar = $('#bar');
    bar.hidden = false;
    c.uploading = true;
    drawActions();
    const x = new XMLHttpRequest();
    x.open('POST', `/api/upload?name=${encodeURIComponent(file.name)}`);
    x.setRequestHeader('X-OpenQueue', '1');
    x.upload.onprogress = (e) => { if (e.lengthComputable) bar.firstElementChild.style.width = `${(e.loaded / e.total) * 100}%`; };
    x.onload = () => {
      c.uploading = false;
      let d = {};
      try { d = JSON.parse(x.responseText); } catch { /* handled below */ }
      if (x.status >= 300 || !d.media) { toast(d.error || 'Upload failed.', true); drawMedia(); drawActions(); return; }
      c.post.media = [d.media];
      touch();
      drawMedia();
      drawActions();
    };
    x.onerror = () => { c.uploading = false; toast('Upload failed. Is OpenQueue still running?', true); drawMedia(); drawActions(); };
    x.send(file);
  }

  // On a server the file goes up in pieces, because the host's front door refuses one huge request.
  const CHUNK = 16 * 1024 * 1024;
  function sendPiece(url, body, onProgress) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', url);
      x.setRequestHeader('X-OpenQueue', '1');
      if (onProgress) x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded); };
      x.onload = () => {
        let d = {};
        try { d = JSON.parse(x.responseText); } catch { /* not JSON */ }
        if (x.status === 401 && d.login) { location.href = '/login'; return reject(new Error('Sign in again.')); }
        if (x.status >= 300) { const e = new Error(d.error || `Upload failed (${x.status}).`); e.status = x.status; return reject(e); }
        return resolve(d);
      };
      x.onerror = () => reject(Object.assign(new Error('The connection dropped.'), { retry: true }));
      x.send(body);
    });
  }

  async function uploadChunked(file) {
    const c = S.c;
    const bar = $('#bar');
    bar.hidden = false;
    bar.firstElementChild.style.width = '0%';
    c.uploading = true;
    drawActions();
    const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
    const pieces = Math.max(1, Math.ceil(file.size / CHUNK));
    try {
      for (let i = 0; i < pieces; i += 1) {
        const blob = file.slice(i * CHUNK, (i + 1) * CHUNK);
        const url = `/api/upload/chunk?id=${id}&i=${i}${i === 0 ? `&name=${encodeURIComponent(file.name)}` : ''}`;
        for (let attempt = 1; ; attempt += 1) {
          try {
            await sendPiece(url, blob, (loaded) => { bar.firstElementChild.style.width = `${((i * CHUNK + loaded) / file.size) * 100}%`; });
            break;
          } catch (e) {
            // A dropped connection can be retried. The server cuts a half-written piece back first.
            if (!e.retry || attempt >= 3) throw e;
            await new Promise((r) => setTimeout(r, 1500 * attempt));
          }
        }
      }
      const d = await sendPiece(`/api/upload/finish?id=${id}`, null);
      if (!d.media) throw new Error('Upload failed.');
      c.post.media = [d.media];
      touch();
    } catch (e) {
      toast(e.message || 'Upload failed.', true);
    }
    c.uploading = false;
    drawMedia();
    drawActions();
  }

  function touch() { S.c.dirty = true; clearTimeout(S.c.vt); S.c.vt = setTimeout(validateLive, 350); }

  function bindComposer() {
    const c = S.c;
    const root = $('#view');
    const handler = (e) => {
      const el = e.target.closest('[data-b]');
      if (!el) return;
      const path = el.dataset.b;
      let v;
      if (el.type === 'checkbox') v = el.checked;
      else v = el.value;
      if (path.endsWith('.tags')) v = v.split(',').map((s) => s.trim().replace(/^#/, '')).filter(Boolean);
      if (path.endsWith('.text') && path !== 'text' && v === '') v = null;
      if (path === 'targets.tiktok.privacy' && v === '') v = null;
      setPath(c.post, path, v);
      if (path === 'targets.youtube.title') c.autoTitle = false;
      if (path === 'text' && c.autoTitle) {
        const t = $('[data-b="targets.youtube.title"]');
        const first = String(v).split('\n')[0].slice(0, 100);
        c.post.targets.youtube.title = first;
        if (t) t.value = first;
      }
      if (path.endsWith('.enabled')) el.closest('.net').classList.toggle('on', v);
      updateCounts();
      touch();
    };
    root.oninput = handler;
    root.onchange = handler;
    $('#when').addEventListener('input', () => { touch(); drawActions(); });
    const cl = $('#clCheck');
    if (cl) {
      cl.onclick = async () => {
        $('#clOut').textContent = 'Checking\u2026';
        try {
          const r = await api('POST', '/api/copyleaks/check', { text: c.post.text });
          $('#clOut').textContent = r.skipped ? r.skipped : `Copyleaks scores this ${r.ai}% AI and ${r.human}% human.`;
        } catch (err) { $('#clOut').textContent = err.message; }
      };
    }
  }

  function updateCounts() {
    const p = S.c.post;
    $$('[data-count-for]').forEach((el) => {
      const path = el.dataset.countFor;
      let v = getPath(p, path) || '';
      if (!v && el.dataset.fallback) v = getPath(p, el.dataset.fallback) || '';
      const max = Number(el.dataset.max) || 0;
      el.textContent = max ? `${v.length} / ${max}` : `${v.length} characters`;
      el.classList.toggle('over', !!max && v.length > max);
    });
  }

  function payload() {
    const c = S.c;
    const when = $('#when').value;
    return {
      id: c.post.id || undefined,
      text: c.post.text,
      media: c.post.media.map((m) => ({ id: m.id })),
      scheduledAt: when ? new Date(when).toISOString() : null,
      targets: c.post.targets,
    };
  }

  async function validateLive() {
    const list = $('#issues');
    if (!list || !S.c) return;
    if (['published', 'publishing', 'failed', 'partial'].includes(S.c.post.status)) { list.innerHTML = ''; return; }
    try {
      const r = await api('POST', '/api/validate', payload());
      list.innerHTML = [...r.errors.map((e) => `<li class="err">${esc(e)}</li>`), ...r.warnings.map((w) => `<li class="warn">${esc(w)}</li>`)].join('');
      S.c.errors = r.errors;
    } catch { /* offline: leave as is */ }
    drawActions();
  }

  function drawActions() {
    const c = S.c;
    const box = $('#actions');
    if (!box) return;
    const st = c.post.status;
    const has = !!$('#when').value;
    const busy = c.uploading;
    const btn = (id, label, cls = '', dis = false) => `<button class="btn ${cls}" id="${id}" type="button"${dis || busy ? ' disabled' : ''}>${label}</button>`;
    let h = '';
    if (st === 'published' || st === 'publishing') {
      h = `${btn('aDup', 'Duplicate as new post', 'primary')}${c.post.id ? btn('aDel', 'Delete', 'quiet danger') : ''}`;
    } else if (st === 'failed' || st === 'partial') {
      h = `${btn('aRetry', 'Retry failed networks', 'primary')}${btn('aDup', 'Duplicate')}${btn('aDel', 'Delete', 'quiet danger')}`;
    } else if (st === 'scheduled') {
      h = `${btn('aSave', 'Save changes', 'primary')}${btn('aNow', 'Post now')}${btn('aUn', 'Back to draft')}${btn('aDel', 'Delete', 'quiet danger')}`;
    } else {
      h = `${btn('aSched', st === 'missed' ? 'Reschedule' : 'Schedule', 'primary', !has)}${btn('aNow', 'Post now')}${btn('aDraft', 'Save draft')}${c.post.id ? btn('aDel', 'Delete', 'quiet danger') : ''}`;
    }
    box.innerHTML = h;
    const on = (id, fn) => { const b = $(`#${id}`); if (b) b.onclick = async () => { b.disabled = true; try { await fn(); } catch (e) { toast(e.message, true); if (e.data && e.data.errors) validateLive(); } finally { b.disabled = false; } }; };

    const persist = async () => {
      const body = payload();
      const r = c.post.id ? await api('PUT', `/api/posts/${c.post.id}`, body) : await api('POST', '/api/posts', body);
      c.post.id = r.post.id;
      return r;
    };
    const done = async (msg) => { await loadPosts(); await loadState(); renderChrome(); c.dirty = false; toast(msg); location.hash = '#/calendar'; };

    on('aDraft', async () => { await persist(); await done('Draft saved'); });
    on('aSave', async () => { const r = await persist(); await done(r.warnings && r.warnings[0] ? `Saved. ${r.warnings[0]}` : 'Changes saved'); });
    on('aSched', async () => {
      await persist();
      const r = await api('POST', `/api/posts/${c.post.id}/schedule`, { scheduledAt: new Date($('#when').value).toISOString() });
      await done(`Scheduled for ${whenLabel(new Date($('#when').value))}${r.warnings && r.warnings[0] ? `. ${r.warnings[0]}` : ''}`);
    });
    on('aNow', async () => { await persist(); await api('POST', `/api/posts/${c.post.id}/publish`); await done('Posting now. Watch the calendar for the result.'); });
    on('aUn', async () => { await persist(); await api('POST', `/api/posts/${c.post.id}/unschedule`); await done('Moved back to drafts'); });
    on('aRetry', async () => { await persist(); await api('POST', `/api/posts/${c.post.id}/retry`); await done('Retrying now'); });
    on('aDup', async () => { const r = await api('POST', `/api/posts/${c.post.id}/duplicate`); await loadPosts(); toast('Duplicated'); location.hash = `#/post/${r.post.id}`; });
    on('aDel', async () => {
      if (!window.confirm('Delete this post and its uploaded file? This cannot be undone.')) return;
      await api('DELETE', `/api/posts/${c.post.id}`);
      await done('Post deleted');
    });
  }

  /* ------------------------------------------------------------ analytics */
  async function viewAnalytics() {
    $('#view').innerHTML = '<div class="pagehead"><h1>Analytics</h1></div><div class="empty">Loading\u2026</div>';
    const a = await api('GET', '/api/analytics');
    S.analytics = a;
    const v = $('#view');
    const updated = a.updatedAt ? `Updated ${whenAgo(a.updatedAt)}` : 'Not refreshed yet';
    const nets = NETS.filter((n) => a.byNetwork[n].posts > 0 || S.state.connected[n]);
    const bars = nets.map((n) => ({
      key: n, label: NAME[n], value: a.byNetwork[n].views,
      tip: `<b>${NAME[n]}</b><br>${fmtN(a.byNetwork[n].views)} views from ${a.byNetwork[n].posts} post${a.byNetwork[n].posts === 1 ? '' : 's'}<br>${fmtN(a.byNetwork[n].likes)} likes \u00B7 ${fmtN(a.byNetwork[n].comments)} comments`,
    }));
    const seriesKeys = Object.keys(a.series);
    const haveTrend = seriesKeys.length && a.series[seriesKeys[0]].length >= 2;

    const chartTable = `<table class="t"><thead><tr><th>Network</th><th class="n">Posts</th><th class="n">Views</th><th class="n">Likes</th><th class="n">Comments</th><th class="n">Shares</th></tr></thead><tbody>
      ${nets.map((n) => { const b = a.byNetwork[n]; return `<tr><td><span class="pip ${n}">${SHORT[n]}</span> ${NAME[n]}</td><td class="n">${b.posts}</td><td class="n">${fmtN(b.views)}</td><td class="n">${fmtN(b.likes)}</td><td class="n">${fmtN(b.comments)}</td><td class="n">${fmtN(b.shares)}</td></tr>`; }).join('')}</tbody></table>`;

    const accounts = NETS.filter((n) => a.accounts[n]).map((n) => `<tr><td><span class="pip ${n}">${SHORT[n]}</span> ${NAME[n]}</td><td class="n">${fmtN(a.accounts[n].followers)}</td><td class="faint">${esc(whenAgo(a.accounts[n].t))}</td></tr>`).join('');

    v.innerHTML = `
      <div class="pagehead"><h1>Analytics</h1><span class="muted">${esc(updated)}</span>
        <span class="sp"><button class="btn" id="refresh">Refresh now</button></span></div>
      <div class="figs">
        ${[['views', 'Views'], ['likes', 'Likes'], ['comments', 'Comments'], ['shares', 'Shares']].map(([k, l]) => `<div class="fig"><div class="v">${fmtN(a.totals[k])}</div><div class="l">${l}, all posts</div></div>`).join('')}
      </div>
      <div class="charts">
        <div class="panel chartcard" id="c1"><div class="ch"><h3>Views by network</h3><button class="btn quiet" data-toggle="c1">Show table</button></div>
          <div data-chart>${a.rows.length ? window.Charts.bars(bars) : '<div class="empty">Numbers show up here after your first post goes out and you press Refresh now.</div>'}</div>
          <div data-table hidden class="tblwrap">${chartTable}</div></div>
        <div class="panel chartcard" id="c2"><div class="ch"><h3>Views over time</h3></div>
          <div id="lineBox">${haveTrend ? '' : '<div class="empty">The trend line needs numbers from at least two days. OpenQueue refreshes them a few times a day while it is running.</div>'}</div></div>
      </div>
      ${accounts ? `<div class="panel" style="margin-bottom:20px"><h3 style="margin-bottom:6px">Followers</h3><table class="t"><thead><tr><th>Network</th><th class="n">Followers or subscribers</th><th>Checked</th></tr></thead><tbody>${accounts}</tbody></table></div>` : ''}
      <div class="panel"><h3 style="margin-bottom:6px">Every post</h3>
        ${a.rows.length ? `<div class="tblwrap"><table class="t"><thead><tr><th>Post</th><th>Network</th><th>Posted</th><th class="n">Views</th><th class="n">Likes</th><th class="n">Comments</th><th class="n">Shares</th></tr></thead><tbody>
        ${a.rows.map((r) => `<tr><td>${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.title)}</a>` : esc(r.title)}</td>
          <td><span class="pip ${r.network}">${SHORT[r.network]}</span></td><td class="faint">${esc(whenLabel(new Date(r.publishedAt)))}</td>
          ${['views', 'likes', 'comments', 'shares'].map((k) => `<td class="n">${r.hasStats && r[k] != null ? fmtN(r[k]) : '\u2013'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    : '<div class="empty">Nothing has been posted yet.</div>'}</div>`;

    if (haveTrend) {
      const series = seriesKeys.map((k) => ({ key: k, label: NAME[k], points: a.series[k].map((p) => ({ d: p.d, v: p.views })) }));
      window.Charts.lines($('#lineBox'), series);
    }
    $('[data-toggle="c1"]').onclick = (e) => {
      const card = $('#c1');
      const showTable = card.querySelector('[data-table]').hidden;
      card.querySelector('[data-table]').hidden = !showTable;
      card.querySelector('[data-chart]').hidden = showTable;
      e.target.textContent = showTable ? 'Show chart' : 'Show table';
    };
    $('#refresh').onclick = async (e) => {
      e.target.disabled = true;
      e.target.textContent = 'Refreshing\u2026';
      try {
        const r = await api('POST', '/api/analytics/refresh');
        await viewAnalytics();
        toast(r.errors.length ? `Refreshed with ${r.errors.length} problem${r.errors.length === 1 ? '' : 's'}: ${r.errors[0]}` : `Refreshed ${r.count} post${r.count === 1 ? '' : 's'}`, r.errors.length > 0);
      } catch (err) { toast(err.message, true); e.target.disabled = false; e.target.textContent = 'Refresh now'; }
    };
  }

  function sizeLabel(b) { return b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`; }

  function whenAgo(iso) {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 90) return 'just now';
    if (s < 5400) return `${Math.round(s / 60)} min ago`;
    if (s < 129600) return `${Math.round(s / 3600)} hr ago`;
    return `${Math.round(s / 86400)} days ago`;
  }

  /* ------------------------------------------------------------- settings */
  // fields: always shown. manual: tucked away, because the Connect button fills them in.
  const SETUP = {
    youtube: { fields: [['clientId', 'Client ID'], ['clientSecret', 'Client secret', 1]], connect: '/oauth/google/start', redirect: 'google', where: 'Google Cloud app', who: (s) => s.channelTitle },
    tiktok: { fields: [['clientKey', 'Client key'], ['clientSecret', 'Client secret', 1]], connect: '/oauth/tiktok/start', redirect: 'tiktok', where: 'TikTok app', who: (s) => s.displayName },
    facebook: {
      fields: [['appId', 'Meta App ID'], ['appSecret', 'Meta App secret', 1]],
      manual: [['pageId', 'Page ID'], ['token', 'Page access token', 1], ['extraScopes', 'Extra permissions to ask for (comma separated)']],
      connect: '/oauth/facebook/start', connectLabel: 'Facebook + Instagram', redirect: 'facebook', where: 'Meta app, under Facebook Login settings, in Valid OAuth Redirect URIs',
      who: (s) => s.pageName,
    },
    instagram: {
      fields: [],
      manual: [['igUserId', 'Instagram account ID'], ['token', 'Access token', 1]],
      connect: '/oauth/facebook/start', connectLabel: 'Instagram with Facebook',
      note: 'Instagram signs in together with Facebook. Press the button here or on the Facebook card, and OpenQueue finds the Instagram account linked to your Page.',
      who: (s) => (s.username ? '@' + s.username : ''),
    },
    threads: {
      fields: [['appId', 'Threads App ID'], ['appSecret', 'Threads App secret', 1]],
      manual: [['userId', 'Threads user ID'], ['token', 'Access token', 1]],
      connect: '/oauth/threads/start', connectLabel: 'Threads', redirect: 'threads', where: 'Meta app, in the Threads use case settings, under Redirect Callback URLs',
      note: 'Use the Threads App ID and secret from Use cases, Customize, Settings. They are not the same as the main Meta app ones.',
      who: (s) => (s.username ? '@' + s.username : ''),
    },
  };

  const GUIDE_ANCHOR = { youtube: 'youtube', tiktok: 'tiktok', facebook: 'facebook', instagram: 'facebook', threads: 'threads' };

  function viewSettings() {
    const s = S.state.settings;
    const card = (n) => {
      const cfg = SETUP[n];
      const net = s.networks[n];
      const ok = S.state.connected[n];
      const signed = cfg.connect ? (n === 'youtube' ? !!net.refreshToken : n === 'tiktok' ? !!(net.accessToken || net.refreshToken) : ok) : ok;
      const alt = cfg.redirect && S.state.altRedirects ? S.state.altRedirects[cfg.redirect] : null;
      const fieldHtml = ([k, label, secret]) => `<label class="field"><span>${label}</span>
            <input type="${secret ? 'password' : 'text'}" autocomplete="off" data-s="networks.${n}.${k}" ${secret ? `placeholder="${net[k] ? 'Saved. Type to replace.' : ''}"` : `value="${esc(net[k])}"`}></label>`;
      return `<div class="panel" data-card="${n}">
        <div class="row"><span class="pip ${n}">${SHORT[n]}</span><h3>${NAME[n]}</h3><span class="grow"></span>
          <a class="hint" style="margin-right:12px" href="/guide#${GUIDE_ANCHOR[n]}" target="_blank" rel="noopener">How to get these</a>
          <span class="${signed ? 'ok' : 'bad'}">${signed ? `\u2713 ${cfg.who && cfg.who(net) ? esc(cfg.who(net)) : 'Connected'}` : ok ? 'Keys saved, sign-in needed' : 'Not connected'}</span></div>
        ${cfg.note ? `<p class="hint" style="margin:10px 0 0">${esc(cfg.note)}</p>` : ''}
        ${cfg.fields.length ? `<div class="sgrid" style="margin-top:12px">${cfg.fields.map(fieldHtml).join('')}</div>` : ''}
        ${cfg.manual ? `<details style="margin-top:12px"><summary>Paste the keys by hand instead</summary><div class="sgrid" style="margin-top:8px">${cfg.manual.map(fieldHtml).join('')}</div></details>` : ''}
        ${n === 'tiktok' ? `<label class="field"><span>Default audience</span><select data-s="networks.tiktok.defaultPrivacy">${[['SELF_ONLY', 'Only me (required until TikTok approves your app)'], ['MUTUAL_FOLLOW_FRIENDS', 'Friends'], ['PUBLIC_TO_EVERYONE', 'Everyone']].map(([v, l]) => `<option value="${v}"${net.defaultPrivacy === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
        ${cfg.redirect ? `<div class="hint" style="margin:10px 0">Add this as an authorized redirect address in the ${cfg.where}:
          <div class="copy" style="margin-top:4px"><code>${esc(S.state.redirects[cfg.redirect])}</code></div>
          ${alt ? `<div style="margin-top:8px">If ${n === 'threads' ? 'Threads' : 'Meta'} refuses that address, add this one too and press <a href="${cfg.connect}?via=${alt.via}">${alt.via === 'tunnel' ? 'Connect through the tunnel' : 'Connect on this PC'}</a>:
            <div class="copy" style="margin-top:4px"><code>${esc(alt.url)}</code></div></div>`
            : n === 'threads' && !S.state.hosted ? '<div style="margin-top:8px">If Threads refuses a localhost address, fill in the Public address (tunnel) near the bottom of this page, save, and this turns into an https address.</div>' : ''}</div>` : ''}
        <div class="actions"><button class="btn primary" data-save="${n}" type="button">Save</button>
          ${cfg.connect ? `<a class="btn" href="${cfg.connect}">${signed ? 'Reconnect' : 'Connect'} ${cfg.connectLabel || NAME[n]}</a>` : ''}
          <button class="btn" data-test="${n}" type="button"${ok ? '' : ' disabled'}>Test connection</button>
          <button class="btn quiet danger" data-off="${n}" type="button"${ok ? '' : ' disabled'}>Disconnect</button>
          <span class="hint" data-msg="${n}"></span></div>
      </div>`;
    };
    $('#view').innerHTML = `
      <div class="pagehead"><h1>Settings</h1><span class="muted">Everything stays on this PC.</span></div>
      <div class="settings">
      <div class="panel"><div class="row"><div class="grow"><h3>Setting up a network?</h3>
        <p class="muted" style="margin:4px 0 0">The setup guide has every click for each network: where to find the keys, what to paste where, and fixes for the errors people hit.</p></div>
        <a class="btn primary" href="/guide" target="_blank" rel="noopener">Open the setup guide</a></div>
        <p class="muted" style="margin:10px 0 0">Already set up, but a sign-in expired or you need to put your keys back in? <a href="/reconnect" target="_blank" rel="noopener">Re-enter your info</a>. Using Claude Code? <a href="/workflow" target="_blank" rel="noopener">Post a video for every article, hands-free</a>.</p></div>
        <div class="panel">
          <h3>Test mode</h3>
          <p class="muted" style="margin:4px 0 10px">While on, posts run through the whole schedule but nothing is sent to any network. Good for a first dry run.</p>
          <label class="check"><input type="checkbox" data-s="dryRun" ${s.dryRun ? 'checked' : ''}> Test mode (send nothing)</label>
        </div>
        ${NETS.map(card).join('')}
        ${S.state.hosted ? `<div class="panel">
          <h3>Public link</h3>
          <p class="muted" style="margin:4px 0 0">This server is online at <b>${esc(S.state.hostedAddress || S.state.localUrl)}</b>, so Threads, Instagram images and TikTok sign-in use it automatically. You do not need a tunnel.</p>
        </div>` : `<div class="panel">
          <h3>Public link</h3>
          <p class="muted" style="margin:4px 0 10px">Threads, and Instagram images, download the file from a web address instead of taking an upload. To allow that, run a free tunnel and paste its https address here. TikTok sign-in also needs one.</p>
          <label class="field"><span>Public address</span><input type="text" data-s="publicBaseUrl" value="${esc(s.publicBaseUrl)}" placeholder="https://something.trycloudflare.com"></label>
          <details><summary>How to get one</summary><div class="hint">Install cloudflared, then run <code>cloudflared tunnel --url http://localhost:${esc(new URL(S.state.localUrl).port)}</code>. It prints an address ending in trycloudflare.com. It changes each time you start the tunnel, so update it here. Only the files for scheduled posts are reachable through it. This app's pages are not.</div></details>
        </div>`}
        <div class="panel">
          <h3>Posting</h3>
          <div class="sgrid" style="margin-top:8px">
            <label class="field"><span>If this app was closed at post time, still post when it is less than this many hours late</span><input type="number" min="0" max="168" data-s="catchUpHours" value="${esc(s.catchUpHours)}"></label>
            <label class="field"><span>Tries per network before giving up</span><input type="number" min="1" max="6" data-s="maxAttempts" value="${esc(s.maxAttempts)}"></label>
          </div>
          <label class="check"><input type="checkbox" data-s="autoShorts" ${s.autoShorts ? 'checked' : ''}> Add #Shorts to short vertical YouTube videos</label>
        </div>
        <div class="panel">
          <h3>Copyleaks (optional)</h3>
          <p class="muted" style="margin:4px 0 10px">Scores captions as AI-written or human-written before they post. Needs a Copyleaks account and API key. It only reads captions of 255 characters or more.</p>
          <label class="check" style="margin-bottom:12px"><input type="checkbox" data-s="copyleaks.enabled" ${s.copyleaks.enabled ? 'checked' : ''}> Turn on the Check button in the composer</label>
          <div class="sgrid">
            <label class="field"><span>Account email</span><input type="text" data-s="copyleaks.email" value="${esc(s.copyleaks.email)}"></label>
            <label class="field"><span>API key</span><input type="password" autocomplete="off" data-s="copyleaks.apiKey" placeholder="${s.copyleaks.apiKey ? 'Saved. Type to replace.' : ''}"></label>
            <label class="field"><span>When a caption scores high</span><select data-s="copyleaks.mode"><option value="warn"${s.copyleaks.mode === 'warn' ? ' selected' : ''}>Only show me the score</option><option value="block"${s.copyleaks.mode === 'block' ? ' selected' : ''}>Hold the post</option></select></label>
            <label class="field"><span>Hold above this % AI</span><input type="number" min="1" max="100" data-s="copyleaks.maxAiPercent" value="${esc(s.copyleaks.maxAiPercent)}"></label>
          </div>
        </div>
        <div class="actions"><button class="btn primary" id="saveGeneral" type="button">Save settings</button><span class="hint" id="genMsg"></span></div>
      </div>`;

    const gather = (scope) => {
      const out = {};
      $$('[data-s]', scope).forEach((el) => {
        let v = el.type === 'checkbox' ? el.checked : el.value;
        if (el.type === 'number') v = Number(v);
        if (el.type === 'password' && v === '') return;
        const ks = el.dataset.s.split('.');
        let o = out;
        ks.slice(0, -1).forEach((k) => { o = (o[k] ||= {}); });
        o[ks[ks.length - 1]] = v;
      });
      return out;
    };
    const save = async (scope, msgEl) => {
      try {
        await api('PUT', '/api/settings', gather(scope));
        await loadState();
        renderChrome();
        viewSettings();
        toast('Saved');
      } catch (err) { msgEl.textContent = err.message; }
    };
    $$('[data-save]').forEach((b) => { b.onclick = () => save($(`[data-card="${b.dataset.save}"]`), $(`[data-msg="${b.dataset.save}"]`)); });
    $('#saveGeneral').onclick = () => save($('.settings'), $('#genMsg'));
    $$('[data-test]').forEach((b) => {
      b.onclick = async () => {
        const msg = $(`[data-msg="${b.dataset.test}"]`);
        msg.textContent = 'Testing\u2026';
        msg.className = 'hint';
        try { const r = await api('POST', `/api/networks/${b.dataset.test}/check`); msg.textContent = `\u2713 ${r.label}`; msg.className = 'ok'; } catch (err) { msg.textContent = err.message; msg.className = 'bad'; }
      };
    });
    $$('[data-off]').forEach((b) => {
      b.onclick = async () => {
        const n = b.dataset.off;
        if (!window.confirm(`Remove the saved ${NAME[n]} keys from this PC? Scheduled posts for it will fail until you reconnect.`)) return;
        const wipe = { networks: { [n]: {} } };
        for (const [k, , secret] of SETUP[n].fields) wipe.networks[n][k] = secret ? null : '';
        if (n === 'youtube') wipe.networks.youtube.refreshToken = null;
        if (n === 'tiktok') { wipe.networks.tiktok.accessToken = null; wipe.networks.tiktok.refreshToken = null; }
        await api('PUT', '/api/settings', wipe);
        await loadState();
        renderChrome();
        viewSettings();
      };
    });
  }

  /* ----------------------------------------------------------------- boot */
  $('#signout').addEventListener('click', async (e) => {
    e.preventDefault();
    try { await fetch('/api/logout', { method: 'POST', headers: { 'X-OpenQueue': '1' } }); } catch { /* the login page still opens */ }
    location.href = '/login';
  });
  window.addEventListener('hashchange', () => { render().catch((e) => toast(e.message, true)); });
  window.addEventListener('beforeunload', (e) => { if (S.c && S.c.dirty && currentRoute().name === 'post') { e.preventDefault(); e.returnValue = ''; } });

  // Keep the calendar and the "Next up" strip fresh while posts go out.
  setInterval(async () => {
    if (document.hidden) return;
    try {
      const before = JSON.stringify(S.posts.map((p) => [p.id, p.status, p.updatedAt]));
      await loadPosts();
      await loadState();
      if (JSON.stringify(S.posts.map((p) => [p.id, p.status, p.updatedAt])) === before) return;
      renderChrome();
      const r = currentRoute();
      if (r.name === 'calendar') viewCalendar();
      else if (r.name === 'post' && r.arg !== 'new' && S.c && !S.c.dirty) viewComposer(r.arg);
    } catch { /* server restarting */ }
  }, 8000);

  render().catch((e) => { $('#view').innerHTML = `<div class="empty">Could not load OpenQueue: ${esc(e.message)}</div>`; });
})();
