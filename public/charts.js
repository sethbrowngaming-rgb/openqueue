/* Small chart helpers: horizontal bars and multi-series lines, drawn as SVG with hover tooltips.
   Network colors are the dark-surface categorical slots, fixed per network so a filter never repaints them. */
(function () {
  const COLOR = { youtube: '#338ced', instagram: '#e76624', tiktok: '#00a888', facebook: '#d28e05', threads: '#e24d8b' };
  const tip = document.getElementById('tip');

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (n) => {
    if (n == null || Number.isNaN(n)) return '\u2013';
    if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
    if (Math.abs(n) >= 1e4) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}K`;
    return Math.round(n).toLocaleString();
  };

  function showTip(html, x, y) {
    tip.innerHTML = html;
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    const left = Math.min(x + 14, window.innerWidth - r.width - 8);
    const top = y + 18 + r.height > window.innerHeight ? y - r.height - 12 : y + 18;
    tip.style.left = `${Math.max(8, left)}px`;
    tip.style.top = `${Math.max(8, top)}px`;
  }
  const hideTip = () => { tip.hidden = true; };

  document.addEventListener('pointermove', (e) => {
    const t = e.target.closest && e.target.closest('[data-tip]');
    if (t) showTip(t.getAttribute('data-tip'), e.clientX, e.clientY); else if (!e.target.closest('[data-lines]')) hideTip();
  });
  document.addEventListener('focusin', (e) => {
    const t = e.target.closest && e.target.closest('[data-tip]');
    if (t) { const b = t.getBoundingClientRect(); showTip(t.getAttribute('data-tip'), b.left + b.width / 2, b.top); }
  });
  document.addEventListener('focusout', hideTip);

  /* Horizontal bars. items: [{key,label,value,tip}] */
  function bars(items, { width = 640 } = {}) {
    const rowH = 42;
    const left = 92;
    const right = 64;
    const h = items.length * rowH + 8;
    const max = Math.max(1, ...items.map((i) => i.value));
    const span = width - left - right;
    let out = `<svg viewBox="0 0 ${width} ${h}" role="img" aria-label="Bar chart of views by network">`;
    out += `<line x1="${left}" y1="0" x2="${left}" y2="${h}" stroke="#2d3138" stroke-width="1"/>`;
    items.forEach((it, i) => {
      const y = i * rowH + 8;
      const w = it.value > 0 ? Math.max(3, (it.value / max) * span) : 0;
      const c = COLOR[it.key] || '#a3a8b0';
      out += `<text x="0" y="${y + 17}" fill="#ebe9e4" font-size="13">${esc(it.label)}</text>`;
      if (w > 0) {
        const r = Math.min(4, w);
        out += `<path d="M${left},${y + 6} h${w - r} a${r},${r} 0 0 1 ${r},${r} v${10 - 2 * r} a${r},${r} 0 0 1 -${r},${r} h-${w - r} z" fill="${c}"/>`;
      }
      out += `<text x="${left + w + 8}" y="${y + 17}" fill="#a3a8b0" font-size="13" font-weight="600" style="font-variant-numeric:tabular-nums">${fmt(it.value)}</text>`;
      out += `<rect x="0" y="${y - 4}" width="${width}" height="${rowH - 4}" fill="transparent" tabindex="0" data-tip="${esc(it.tip || `<b>${it.label}</b><br>${fmt(it.value)}`)}"/>`;
    });
    return `${out}</svg>`;
  }

  /* Lines over time. series: [{key,label,points:[{d,v}]}], all sharing the same days. */
  function lines(el, series, { width = 640, height = 250 } = {}) {
    const m = { l: 44, r: 84, t: 12, b: 28 };
    const days = series[0].points.map((p) => p.d);
    const n = days.length;
    const max = Math.max(1, ...series.flatMap((s) => s.points.map((p) => p.v)));
    const top = niceMax(max);
    const x = (i) => m.l + (n === 1 ? (width - m.l - m.r) / 2 : (i / (n - 1)) * (width - m.l - m.r));
    const y = (v) => m.t + (1 - v / top) * (height - m.t - m.b);
    const dlabel = (d) => new Date(`${d}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });

    let out = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Views over time by network" data-lines>`;
    for (let i = 0; i <= 4; i++) {
      const v = (top / 4) * i;
      out += `<line x1="${m.l}" x2="${width - m.r}" y1="${y(v)}" y2="${y(v)}" stroke="#2d3138" stroke-width="1"/>`;
      out += `<text x="${m.l - 8}" y="${y(v) + 4}" fill="#7b818b" font-size="11" text-anchor="end">${fmt(v)}</text>`;
    }
    const ticks = n <= 3 ? days.map((_, i) => i) : [0, Math.round((n - 1) / 2), n - 1];
    for (const i of ticks) {
      out += `<text x="${x(i)}" y="${height - 8}" fill="#7b818b" font-size="11" text-anchor="${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}">${dlabel(days[i])}</text>`;
    }
    // End labels, nudged apart so names never overlap.
    const ends = series.map((s) => ({ s, y: y(s.points[n - 1].v) })).sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 14) ends[i].y = ends[i - 1].y + 14;
    for (const s of series) {
      const c = COLOR[s.key] || '#a3a8b0';
      const pts = s.points.map((p, i) => `${x(i)},${y(p.v)}`).join(' ');
      out += n === 1
        ? `<circle cx="${x(0)}" cy="${y(s.points[0].v)}" r="4" fill="${c}"/>`
        : `<polyline points="${pts}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
    for (const e of ends) {
      out += `<text x="${width - m.r + 8}" y="${e.y + 4}" fill="#ebe9e4" font-size="12">${esc(e.s.label)}</text>`;
    }
    out += '<g class="xh" visibility="hidden"><line y1="' + m.t + '" y2="' + (height - m.b) + '" stroke="#7b818b" stroke-width="1"/>';
    for (const s of series) out += `<circle data-k="${s.key}" r="4" fill="${COLOR[s.key] || '#a3a8b0'}" stroke="#191919" stroke-width="2"/>`;
    out += '</g>';
    out += `<rect class="hit" x="${m.l}" y="${m.t}" width="${width - m.l - m.r}" height="${height - m.t - m.b}" fill="transparent"/></svg>`;
    el.innerHTML = out;

    const svg = el.querySelector('svg');
    const g = svg.querySelector('.xh');
    const vline = g.querySelector('line');
    const hit = svg.querySelector('.hit');
    hit.addEventListener('pointermove', (e) => {
      const r = svg.getBoundingClientRect();
      const vx = ((e.clientX - r.left) * width) / r.width;
      const i = n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((vx - m.l) / (width - m.l - m.r)) * (n - 1))));
      g.setAttribute('visibility', 'visible');
      vline.setAttribute('x1', x(i)); vline.setAttribute('x2', x(i));
      for (const s of series) {
        const c = g.querySelector(`circle[data-k="${s.key}"]`);
        c.setAttribute('cx', x(i)); c.setAttribute('cy', y(s.points[i].v));
      }
      const rows = series.slice().sort((a, b) => b.points[i].v - a.points[i].v)
        .map((s) => `${esc(s.label)} <b>${fmt(s.points[i].v)}</b>`).join('<br>');
      showTip(`<b>${dlabel(days[i])}</b><br>${rows}`, e.clientX, e.clientY);
    });
    hit.addEventListener('pointerleave', () => { g.setAttribute('visibility', 'hidden'); hideTip(); });
  }

  function niceMax(v) {
    const p = 10 ** Math.floor(Math.log10(v));
    const f = v / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 4 ? 4 : f <= 5 ? 5 : 10) * p;
  }

  window.Charts = { bars, lines, fmt, COLOR };
})();
