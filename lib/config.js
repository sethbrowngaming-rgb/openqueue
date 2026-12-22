'use strict';
// Base URLs for every service OpenQueue talks to.
// The OQ_BASE_* variables exist so the test suite can point everything at a local mock server.
const env = process.env;

module.exports = {
  graph: env.OQ_BASE_GRAPH || 'https://graph.facebook.com',
  graphVideo: env.OQ_BASE_GRAPH_VIDEO || 'https://graph-video.facebook.com',
  rupload: env.OQ_BASE_RUPLOAD || 'https://rupload.facebook.com',
  threads: env.OQ_BASE_THREADS || 'https://graph.threads.net/v1.0',
  threadsOAuth: env.OQ_BASE_THREADS_OAUTH || 'https://graph.threads.net',
  threadsAuth: 'https://threads.com/oauth/authorize',
  facebookAuth: 'https://www.facebook.com',
  googleApi: env.OQ_BASE_GOOGLE_API || 'https://www.googleapis.com',
  googleOAuth: env.OQ_BASE_GOOGLE_OAUTH || 'https://oauth2.googleapis.com',
  googleAuth: 'https://accounts.google.com/o/oauth2/v2/auth',
  tiktok: env.OQ_BASE_TIKTOK || 'https://open.tiktokapis.com',
  tiktokAuth: 'https://www.tiktok.com/v2/auth/authorize/',
  copyleaksId: env.OQ_BASE_COPYLEAKS_ID || 'https://id.copyleaks.com',
  copyleaksApi: env.OQ_BASE_COPYLEAKS || 'https://api.copyleaks.com',
  // How often to poll a platform while it processes an upload (ms).
  pollMs: Number(env.OQ_POLL_MS) || 5000,
  // How often the scheduler looks for due posts (ms).
  tickMs: Number(env.OQ_TICK_MS) || 15000,
  // Pause before retrying a failed network. Unset in normal use (2 min, then 10 min).
  backoffMs: Number(env.OQ_BACKOFF_MS) || 0,
};
