// electron/moss-proxy.js
//
// MOSS (api.moss.cn) answers no CORS preflight, so the page cannot ask it by itself. It asks the `sokuji-moss:` scheme
// instead, with plain `fetch`, and the main process passes the request on: `sokuji-moss://api/<endpoint>` to MOSS's API
// and `sokuji-moss://sample/<path>` to the host its voice samples are on. The answer streams, so speech plays while it
// is being made.
//
// A request the page lets go is let go at MOSS too, where an open one counts towards the account's few at a time.
// Electron does not tell a scheme's handler that the page aborted (`request.signal` never fires), so the page names its
// request in a header and asks `sokuji-moss://cancel/<name>` to end it; a page that is gone cancels the answer's body.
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
/** The name the page gave its request, for `sokuji-moss://cancel/<name>`. */
const REQUEST_HEADER = 'x-sokuji-request';
/** What ends each request still open, by its name. */
const open = new Map();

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

/** `body` as the page reads it: `end` once it is over, `stop` when the page lets it go. */
function handedOn(body, { stop, end }) {
  const reader = body.getReader();
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (!done) return controller.enqueue(value);
        controller.close();
      } catch (error) {
        controller.error(error);
      }
      end();
    },
    cancel() {
      stop();
      end();
    },
  });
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
    return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': `authorization, content-type, ${REQUEST_HEADER}` } });
  }
  if (request.method === 'POST' && request.url.startsWith(`${MOSS_SCHEME}://cancel/`)) {
    open.get(request.url.slice(`${MOSS_SCHEME}://cancel/`.length))?.abort();
    return new Response(null, { status: 204, headers: cors });
  }
  const target = mossTarget(request.url, request.method);
  if (!target) return new Response(null, { status: 404, headers: cors });

  const stop = new AbortController();
  const name = request.headers.get(REQUEST_HEADER);
  if (name) open.set(name, stop);
  const end = () => { if (name && open.get(name) === stop) open.delete(name); };

  const headers = {};
  const authorization = request.headers.get('Authorization');
  if (target.api && authorization) headers.Authorization = authorization;
  let body;
  if (request.method === 'POST') {
    body = await request.text();
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
      end();
      return new Response(null, { status: 413, headers: cors });
    }
    headers['Content-Type'] = 'application/json';
  }
  const unreachable = () => {
    end();
    return new Response(null, { status: 502, headers: { ...cors, [UNREACHABLE_HEADER]: '1' } });
  };
  let answer;
  try {
    answer = await fetch(target.url, { method: request.method, headers, ...(body === undefined ? {} : { body }), redirect: 'manual', credentials: 'omit', signal: stop.signal });
  } catch {
    // Why is not said: the page only needs to know that no answer came.
    return unreachable();
  }
  if (answer.type === 'opaqueredirect' || (answer.status >= 300 && answer.status < 400)) {
    stop.abort();
    return unreachable();
  }
  const passed = {};
  for (const name of ANSWER_HEADERS) {
    const value = answer.headers.get(name);
    if (value !== null) passed[name] = value;
  }
  if (!answer.body) end();
  const passedBody = answer.body && handedOn(answer.body, { stop: () => stop.abort(), end });
  return new Response(passedBody, { status: answer.status, headers: { ...cors, ...passed } });
}

module.exports = { MOSS_SCHEME, MOSS_PRIVILEGES, UNREACHABLE_HEADER, REQUEST_HEADER, mossTarget, mossResponse };
