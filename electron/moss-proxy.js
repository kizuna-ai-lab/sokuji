// electron/moss-proxy.js
//
// MOSS (api.moss.cn) answers no CORS preflight, so the page cannot ask it by itself. It asks the `sokuji-moss:` scheme
// instead, with plain `fetch`, and the main process passes the request on: `sokuji-moss://api/<endpoint>` to MOSS's API
// and `sokuji-moss://sample/<path>` to the host its voice samples are on. The answer streams, so speech plays while it
// is being made, and a request the page lets go is let go at MOSS too.
//
// Only what the app sends is sent: the three endpoints below with their methods, the headers Authorization (to the API
// alone) and Content-Type, to those two hosts. A redirect is not followed. The key is used for the request only: no
// answer or log line here repeats it.
'use strict';

const MOSS_SCHEME = 'sokuji-moss';
/** `corsEnabled`: the packaged page is on file://, another origin than the scheme's. */
const MOSS_PRIVILEGES = Object.freeze({ standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true });

const API = 'https://api.moss.cn';
const SAMPLES = 'https://img.mosi.cn';
/** The endpoints, and the method each is asked with. */
const ENDPOINTS = Object.freeze({
  '/v1/audio/speech': 'POST',
  '/v1/audio/voices/public': 'GET',
  '/v1/audio/voices/private': 'GET',
});
/** A sentence and its options: far below this. */
const MAX_BODY_BYTES = 64 * 1024;
/** What the page may read of an answer besides its body. */
const ANSWER_HEADERS = ['content-type', 'x-sample-rate', 'x-channels'];
/** On an answer this process made itself because MOSS could not be reached: told from MOSS's own 502. */
const UNREACHABLE_HEADER = 'x-sokuji-unreachable';

/** Where a request goes, or null when it is not one the app sends. */
function mossTarget(requestUrl, method) {
  let url;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (url.protocol !== `${MOSS_SCHEME}:`) return null;
  if (url.host === 'api') {
    return Object.prototype.hasOwnProperty.call(ENDPOINTS, url.pathname) && ENDPOINTS[url.pathname] === method
      ? { url: `${API}${url.pathname}${url.search}`, api: true }
      : null;
  }
  if (url.host === 'sample' && method === 'GET') return { url: `${SAMPLES}${url.pathname}${url.search}`, api: false };
  return null;
}

/**
 * The answer to one request from the page. The app's own page names no origin (a file:// page has access to every scheme,
 * and a development window has web security off), or one of `pageOrigins`. Another site's page names its own on every
 * request that could carry a key or whose answer it could read, and is refused.
 */
async function mossResponse(request, { fetch, pageOrigins }) {
  const origin = request.headers.get('Origin');
  if (origin !== null && !pageOrigins.includes(origin)) return new Response(null, { status: 403 });
  const cors = {
    ...(origin === null ? {} : { 'Access-Control-Allow-Origin': origin }),
    'Access-Control-Expose-Headers': [...ANSWER_HEADERS, UNREACHABLE_HEADER].join(', '),
  };
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'authorization, content-type' } });
  }
  const target = mossTarget(request.url, request.method);
  if (!target) return new Response(null, { status: 404, headers: cors });

  const headers = {};
  const authorization = request.headers.get('Authorization');
  if (target.api && authorization) headers.Authorization = authorization;
  let body;
  if (request.method === 'POST') {
    body = await request.text();
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) return new Response(null, { status: 413, headers: cors });
    headers['Content-Type'] = 'application/json';
  }
  const unreachable = () => new Response(null, { status: 502, headers: { ...cors, [UNREACHABLE_HEADER]: '1' } });
  let answer;
  try {
    answer = await fetch(target.url, { method: request.method, headers, ...(body === undefined ? {} : { body }), redirect: 'manual', credentials: 'omit', signal: request.signal });
  } catch {
    // Why is not said: the page only needs to know that no answer came.
    return unreachable();
  }
  if (answer.type === 'opaqueredirect' || (answer.status >= 300 && answer.status < 400)) {
    void Promise.resolve(answer.body && answer.body.cancel()).catch(() => {});
    return unreachable();
  }
  const passed = {};
  for (const name of ANSWER_HEADERS) {
    const value = answer.headers.get(name);
    if (value !== null) passed[name] = value;
  }
  return new Response(answer.body, { status: answer.status, headers: { ...cors, ...passed } });
}

module.exports = { MOSS_SCHEME, MOSS_PRIVILEGES, UNREACHABLE_HEADER, mossTarget, mossResponse };
