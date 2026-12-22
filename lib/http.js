'use strict';

class ApiError extends Error {
  constructor(message, { status, body, fatal = false } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    // fatal = retrying the same request will not help (bad token, bad input, policy block)
    this.fatal = fatal;
  }
}

// Meta error codes that mean "try again later" even though they arrive as HTTP 400.
const META_RETRY_CODES = new Set([1, 2, 4, 17, 32, 341, 368, 613]);

function extractMessage(data) {
  if (!data || typeof data !== 'object') return '';
  const e = data.error;
  if (e && typeof e === 'object') {
    return [e.error_user_title, e.error_user_msg || e.message, e.code && `(code ${e.code})`]
      .filter(Boolean).join(' ');
  }
  if (typeof e === 'string') return data.error_description ? `${e}: ${data.error_description}` : e;
  return data.message || data.raw || '';
}

function isFatalHttp(status, data) {
  if (status === 408 || status === 429 || status >= 500) return false;
  const e = data && data.error;
  if (e && typeof e === 'object') {
    if (e.is_transient) return false;
    if (META_RETRY_CODES.has(e.code)) return false;
  }
  return status >= 400 && status < 500;
}

// TikTok video ids are 19-digit numbers, past what a JavaScript number can hold exactly.
// Keep any such integer as its original text so the id is not silently changed.
function keepBigInts(_key, value, context) {
  if (typeof value === 'number' && !Number.isSafeInteger(value) && context && /^-?\d+$/.test(context.source)) return context.source;
  return value;
}

async function request(url, opts = {}) {
  const { method = 'GET', headers = {}, json, form, body, timeout = 120000 } = opts;
  const h = { ...headers };
  let payload = body;
  if (json !== undefined) {
    h['Content-Type'] = h['Content-Type'] || 'application/json';
    payload = JSON.stringify(json);
  } else if (form) {
    h['Content-Type'] = 'application/x-www-form-urlencoded';
    payload = new URLSearchParams(form).toString();
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let res;
  try {
    res = await fetch(url, { method, headers: h, body: payload, signal: ctrl.signal });
  } catch (e) {
    clearTimeout(timer);
    const why = e.name === 'AbortError' ? 'timed out' : (e.cause && e.cause.code) || e.message;
    throw new ApiError(`Could not reach ${new URL(url).host}: ${why}`, { fatal: false });
  }
  clearTimeout(timer);
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text, keepBigInts) : {}; } catch { data = { raw: text.slice(0, 500) }; }
  if (!res.ok) {
    throw new ApiError(extractMessage(data) || `HTTP ${res.status} from ${new URL(url).host}`, {
      status: res.status, body: data, fatal: isFatalHttp(res.status, data),
    });
  }
  return { data, headers: res.headers, status: res.status };
}

module.exports = { request, ApiError };
