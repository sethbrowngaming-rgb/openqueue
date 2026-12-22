'use strict';
// A pretend version of Meta, Google, TikTok and Copyleaks, so the whole publish path can be tested
// without real accounts. It checks the shape of each request the way the real services would.
const http = require('http');

function createMock(port) {
  const log = [];
  const rules = []; // { match, status, body, times }
  const state = { igPolls: 0, threadPolls: 0, ttPolls: 0 };

  const json = (res, status, obj, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(obj));
  };

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const p = url.pathname;
    const ct = req.headers['content-type'] || '';
    let body = {};
    if (ct.includes('json')) { try { body = JSON.parse(raw.toString()); } catch { /* ignore */ } }
    else if (ct.includes('urlencoded')) body = Object.fromEntries(new URLSearchParams(raw.toString()));
    const entry = { method: req.method, path: p, query: Object.fromEntries(url.searchParams), headers: req.headers, body, bytes: raw.length };
    log.push(entry);

    if (p === '/_log') return json(res, 200, log);
    if (p === '/_reset') { log.length = 0; rules.length = 0; return json(res, 200, {}); }
    if (p === '/_rule') { rules.push({ ...body, times: body.times || 1 }); return json(res, 200, {}); }

    const rule = rules.find((r) => r.times > 0 && p.includes(r.match) && (!r.method || r.method === req.method));
    if (rule) { rule.times--; return json(res, rule.status, rule.body); }

    // ---- Meta Graph (Facebook + Instagram)
    let m;
    // Facebook sign-in: code -> short token -> long token -> the Pages this person manages.
    if (/^\/graph\/v[\d.]+\/oauth\/access_token$/.test(p)) {
      const q = url.searchParams;
      if (q.get('client_id') !== 'APPID' || q.get('client_secret') !== 'APPSECRET') return json(res, 400, { error: { message: 'Invalid app credentials', code: 101 } });
      if (q.get('grant_type') === 'fb_exchange_token') {
        return q.get('fb_exchange_token') === 'SHORTUSER' ? json(res, 200, { access_token: 'LONGUSER', token_type: 'bearer' }) : json(res, 400, { error: { message: 'Bad short token', code: 190 } });
      }
      return q.get('code') === 'abc' && q.get('redirect_uri') ? json(res, 200, { access_token: 'SHORTUSER', token_type: 'bearer' }) : json(res, 400, { error: { message: 'Bad code', code: 100 } });
    }
    if (/^\/graph\/v[\d.]+\/me\/accounts$/.test(p)) {
      if (url.searchParams.get('access_token') !== 'LONGUSER') return json(res, 401, { error: { message: 'Expected the long-lived token', code: 190 } });
      return json(res, 200, { data: [{ id: 'PAGE', name: 'Test Page', access_token: 'fbtok', tasks: ['CREATE_CONTENT', 'MANAGE'], instagram_business_account: { id: 'IGUSER', username: 'testgram' } }] });
    }
    // Threads sign-in.
    if (p === '/threadsauth/oauth/access_token' && req.method === 'POST') {
      return body.code === 'tcode' && body.client_id === 'TAPP' && body.client_secret === 'TSECRET' && body.redirect_uri
        ? json(res, 200, { access_token: 'shortth', user_id: 98765 }) : json(res, 400, { error_message: 'Bad Threads code' });
    }
    if (p === '/threadsauth/access_token') {
      return url.searchParams.get('grant_type') === 'th_exchange_token' && url.searchParams.get('access_token') === 'shortth'
        ? json(res, 200, { access_token: 'thtok', token_type: 'bearer', expires_in: 5183944 }) : json(res, 400, { error: { message: 'Bad exchange' } });
    }
    if ((m = /^\/graph\/v[\d.]+\/(\w+)$/.exec(p)) && req.method === 'GET') {
      const id = m[1];
      if (id === 'PAGE') return json(res, 200, { name: 'Test Page', followers_count: 321 });
      if (id === 'IGUSER') return json(res, 200, { username: 'testgram', followers_count: 654 });
      if (id === 'vreel1') return json(res, 200, { status: { video_status: 'ready' }, likes: { summary: { total_count: 7 } }, comments: { summary: { total_count: 2 } } });
      if (id === 'cont1') { state.igPolls++; return json(res, 200, { status_code: state.igPolls < 2 ? 'IN_PROGRESS' : 'FINISHED' }); }
      if (id === 'media1') return json(res, 200, { permalink: 'https://www.instagram.com/reel/media1/', like_count: 40, comments_count: 5 });
      return json(res, 404, { error: { message: `unknown graph id ${id}`, code: 100 } });
    }
    if (p === '/graph/v23.0/PAGE/video_reels' && req.method === 'POST') {
      if (body.upload_phase === 'start') return json(res, 200, { video_id: 'vreel1', upload_url: `http://127.0.0.1:${port}/upload/fbreel` });
      if (body.upload_phase === 'finish') return json(res, 200, { success: true });
    }
    if (p === '/graph/v23.0/PAGE/feed' && req.method === 'POST') return json(res, 200, { id: 'PAGE_post1' });
    if (p === '/upload/fbreel') return json(res, 200, { success: true });
    if (p === '/graph/v23.0/IGUSER/media' && req.method === 'POST') return json(res, 200, { id: 'cont1', uri: `http://127.0.0.1:${port}/upload/ig` });
    if (p === '/upload/ig') return json(res, 200, { success: true });
    if (p === '/graph/v23.0/IGUSER/media_publish') return json(res, 200, { id: 'media1' });
    if (p === '/graph/v23.0/vreel1/video_insights') return json(res, 200, { data: [{ name: 'total_video_views', values: [{ value: 900 }] }] });
    if (p === '/graph/v23.0/media1/insights') return json(res, 200, { data: [{ name: 'views', values: [{ value: 1200 }] }, { name: 'shares', values: [{ value: 9 }] }] });

    // ---- Threads
    if (p === '/threads/TUSER/threads' && req.method === 'POST') return json(res, 200, { id: 'tcont1' });
    if (p === '/threads/tcont1') { state.threadPolls++; return json(res, 200, { status: state.threadPolls < 2 ? 'IN_PROGRESS' : 'FINISHED' }); }
    if (p === '/threads/TUSER/threads_publish') return json(res, 200, { id: 'tpost1' });
    if (p === '/threads/tpost1') return json(res, 200, { permalink: 'https://www.threads.net/@test/post/tpost1' });
    if (p === '/threads/tpost1/insights') return json(res, 200, { data: [{ name: 'views', values: [{ value: 300 }] }, { name: 'likes', values: [{ value: 20 }] }, { name: 'replies', values: [{ value: 3 }] }, { name: 'reposts', values: [{ value: 1 }] }, { name: 'quotes', values: [{ value: 1 }] }] });
    if (p === '/threads/me') return json(res, 200, { id: 'TUSER', username: 'testthreads' });
    if (p === '/threads/TUSER') return json(res, 200, { username: 'testthreads' });
    if (p === '/threads/refresh_access_token') return json(res, 200, { access_token: 'newthreadstoken', expires_in: 5184000 });

    // ---- Google
    if (p === '/gtoken/token') return json(res, 200, { access_token: 'goog-at', expires_in: 3600 });
    if (p === '/gapi/upload/youtube/v3/videos' && req.method === 'POST') {
      if (req.headers.authorization !== 'Bearer goog-at') return json(res, 401, { error: { message: 'bad token' } });
      return json(res, 200, {}, { Location: `http://127.0.0.1:${port}/gupload/1` });
    }
    if (p === '/gupload/1' && req.method === 'PUT') return json(res, 200, { id: 'yt123', status: { privacyStatus: 'public' } });
    if (p === '/gapi/youtube/v3/videos') return json(res, 200, { items: [{ statistics: { viewCount: '5000', likeCount: '250', commentCount: '12' } }] });
    if (p === '/gapi/youtube/v3/channels') {
      if (url.searchParams.get('part') === 'statistics') return json(res, 200, { items: [{ statistics: { subscriberCount: '1234', viewCount: '99999' } }] });
      return json(res, 200, { items: [{ snippet: { title: 'Test Channel' } }] });
    }

    // ---- TikTok
    if (p === '/tt/v2/post/publish/creator_info/query/') return json(res, 200, { data: { privacy_level_options: ['SELF_ONLY'] }, error: { code: 'ok' } });
    if (p === '/tt/v2/post/publish/video/init/') {
      const sz = body.source_info && body.source_info.video_size;
      if (!sz || body.source_info.total_chunk_count < 1) return json(res, 200, { error: { code: 'invalid_param', message: 'bad source_info' } });
      return json(res, 200, { data: { publish_id: 'pub1', upload_url: `http://127.0.0.1:${port}/ttupload` }, error: { code: 'ok' } });
    }
    if (p === '/ttupload' && req.method === 'PUT') {
      const cr = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(req.headers['content-range'] || '');
      if (!cr || Number(cr[2]) - Number(cr[1]) + 1 !== raw.length) return json(res, 400, { error: { message: 'bad content-range' } });
      return json(res, 201, {});
    }
    if (p === '/tt/v2/post/publish/status/fetch/') {
      state.ttPolls++;
      if (state.ttPolls < 2) return json(res, 200, { data: { status: 'PROCESSING_UPLOAD' }, error: { code: 'ok' } });
      // Written by hand: JSON.stringify would round a 19-digit id, which is exactly what TikTok sends.
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[7000000000000000001]},"error":{"code":"ok"}}');
    }
    if (p === '/tt/v2/video/query/') return json(res, 200, { data: { videos: [{ id: '7000000000000000001', view_count: 777, like_count: 66, comment_count: 5, share_count: 4 }] }, error: { code: 'ok' } });
    if (p === '/tt/v2/user/info/') return json(res, 200, { data: { user: { display_name: 'Test Tok' } }, error: { code: 'ok' } });

    // ---- Copyleaks
    if (p === '/cl-id/v3/account/login/api') return json(res, 200, { access_token: 'cl-token', '.expires': new Date(Date.now() + 3600000).toISOString() });
    if (p.startsWith('/cl-api/v2/writer-detector/')) return json(res, 200, { summary: { human: 0.25, ai: 0.75 } });

    return json(res, 404, { error: { message: `mock: no route for ${req.method} ${p}` } });
  });

  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, log })));
}

module.exports = { createMock };
