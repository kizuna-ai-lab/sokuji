// scripts/wait-for-artifact.mjs
//
// Waits until a freshly uploaded GitHub Actions artifact is visible through the
// GitHub REST API before handing its artifact ID to SignPath.
//
// actions/upload-artifact@v4+ finalizes uploads against the distributed blob
// backend before the REST API's run-artifacts index catches up. SignPath's
// GitHub Actions connector queries the REST API immediately and returns HTTP
// 400 ("There is no published artifact with id ...") when the index lags, which
// signpath/github-action-submit-signing-request treats as non-retryable.
//
// Requiring two consecutive successful checks against both the direct artifact
// endpoint and the workflow-run artifacts listing covers eventual consistency
// across read replicas without relying on an arbitrary blind sleep.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_API_URL = 'https://api.github.com';
const DEFAULT_TIMEOUT_SECONDS = 60;
const DEFAULT_INTERVAL_SECONDS = 2;
const DEFAULT_CONSECUTIVE_HITS = 2;
const MAX_PAGES = 50;

/** Extracts the `rel="next"` URL from an RFC 5988 Link header, or null. */
export function parseNextLink(linkHeader) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="([^"]+)"/);
    if (match && match[2] === 'next') return match[1];
  }
  return null;
}

function apiHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'sokuji-wait-for-artifact',
    'Cache-Control': 'no-cache',
  };
}

class FatalApiError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FatalApiError';
  }
}

async function fetchJson(url, headers, fetchImpl, signal) {
  const res = await fetchImpl(url, signal ? { headers, signal } : { headers });
  if (res.status === 401 || res.status === 403) {
    const remaining = res.headers?.get?.('x-ratelimit-remaining');
    if (remaining !== '0') {
      throw new FatalApiError(
        `GitHub API returned HTTP ${res.status} for ${url}; check GITHUB_TOKEN and actions: read permission.`
      );
    }
  }
  return res;
}

function signalForDeadline(deadline, now) {
  if (deadline == null) return undefined;
  const remaining = deadline - now();
  if (remaining <= 0) {
    throw new Error('deadline exceeded before request');
  }
  return AbortSignal.timeout(remaining);
}

/**
 * Checks once whether `artifactId` is published, non-expired, and visible in
 * both the direct artifact endpoint and the workflow run's artifacts listing.
 */
export async function checkArtifactPublished({
  apiUrl = DEFAULT_API_URL,
  repository,
  runId,
  artifactId,
  token,
  fetchImpl = globalThis.fetch,
  deadline,
  now = () => Date.now(),
}) {
  const base = apiUrl.replace(/\/+$/, '');
  const headers = apiHeaders(token);
  const expectedId = String(artifactId);
  const expectedRunId = String(runId);

  // 1. Direct artifact lookup.
  const directUrl = `${base}/repos/${repository}/actions/artifacts/${expectedId}`;
  const directRes = await fetchJson(directUrl, headers, fetchImpl, signalForDeadline(deadline, now));
  if (!directRes.ok) {
    return { ready: false, reason: `direct lookup HTTP ${directRes.status}` };
  }
  const directBody = await directRes.json();
  if (String(directBody?.id) !== expectedId) {
    return { ready: false, reason: `direct lookup returned unexpected id ${directBody?.id}` };
  }
  if (directBody?.expired === true) {
    return { ready: false, reason: 'direct lookup reported expired=true' };
  }
  if (directBody?.workflow_run?.id != null && String(directBody.workflow_run.id) !== expectedRunId) {
    return {
      ready: false,
      reason: `artifact belongs to run ${directBody.workflow_run.id}, expected ${expectedRunId}`,
    };
  }

  // 2. Workflow-run artifacts listing (the index SignPath's connector queries).
  let nextUrl = `${base}/repos/${repository}/actions/runs/${expectedRunId}/artifacts?per_page=100`;
  for (let page = 0; page < MAX_PAGES && nextUrl; page += 1) {
    const listRes = await fetchJson(nextUrl, headers, fetchImpl, signalForDeadline(deadline, now));
    if (!listRes.ok) {
      return { ready: false, reason: `run artifacts list HTTP ${listRes.status}` };
    }
    const listBody = await listRes.json();
    const artifacts = Array.isArray(listBody?.artifacts) ? listBody.artifacts : [];
    const match = artifacts.find((a) => String(a?.id) === expectedId);
    if (match) {
      if (match.expired === true) {
        return { ready: false, reason: 'run artifacts list reported expired=true' };
      }
      return { ready: true, reason: 'published' };
    }
    nextUrl = parseNextLink(listRes.headers?.get?.('link'));
  }

  return { ready: false, reason: `artifact ${expectedId} not yet in run ${expectedRunId} listing` };
}

/**
 * Polls until `artifactId` passes `consecutiveHits` consecutive visibility checks
 * or `timeoutMs` elapses.
 */
export async function waitForArtifact({
  apiUrl = DEFAULT_API_URL,
  repository,
  runId,
  artifactId,
  token,
  timeoutMs = DEFAULT_TIMEOUT_SECONDS * 1000,
  intervalMs = DEFAULT_INTERVAL_SECONDS * 1000,
  consecutiveHits = DEFAULT_CONSECUTIVE_HITS,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = () => Date.now(),
  log = (msg) => console.log(msg),
}) {
  if (!token) throw new Error('GITHUB_TOKEN is required.');
  if (!repository || !/^[^/\s]+\/[^/\s]+$/.test(repository)) {
    throw new Error(`Invalid GITHUB_REPOSITORY: ${JSON.stringify(repository)}`);
  }
  if (!runId || !/^\d+$/.test(String(runId))) {
    throw new Error(`Invalid GITHUB_RUN_ID: ${JSON.stringify(runId)}`);
  }
  if (!artifactId || !/^\d+$/.test(String(artifactId))) {
    throw new Error(`Invalid ARTIFACT_ID: ${JSON.stringify(artifactId)}`);
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Invalid timeoutMs: ${timeoutMs}`);
  }
  if (!Number.isInteger(consecutiveHits) || consecutiveHits < 1) {
    throw new Error(`Invalid consecutiveHits: ${consecutiveHits}`);
  }

  const startedAt = now();
  const deadline = startedAt + timeoutMs;
  let hits = 0;
  let attempt = 0;
  let lastReason;

  while (true) {
    attempt += 1;
    try {
      const result = await checkArtifactPublished({
        apiUrl,
        repository,
        runId,
        artifactId,
        token,
        fetchImpl,
        deadline,
        now,
      });
      if (result.ready) {
        hits += 1;
        lastReason = result.reason;
        if (hits >= consecutiveHits) {
          const elapsedSec = ((now() - startedAt) / 1000).toFixed(1);
          log(
            `Artifact ${artifactId} confirmed published in run ${runId} (${hits}/${consecutiveHits} checks, ${elapsedSec}s elapsed).`
          );
          return { attempts: attempt, hits };
        }
        log(
          `Artifact ${artifactId} visible (${hits}/${consecutiveHits}); waiting ${(intervalMs / 1000).toFixed(1)}s to confirm consistency...`
        );
      } else {
        hits = 0;
        lastReason = result.reason;
        log(`Attempt ${attempt}: artifact ${artifactId} not ready yet (${lastReason}).`);
      }
    } catch (err) {
      if (err instanceof FatalApiError) throw err;
      hits = 0;
      lastReason = err instanceof Error ? err.message : String(err);
      log(`Attempt ${attempt}: transient error checking artifact ${artifactId} (${lastReason}).`);
    }

    const remaining = deadline - now();
    if (remaining <= 0) {
      throw new Error(
        `Timed out after ${(timeoutMs / 1000).toFixed(0)}s waiting for artifact ${artifactId} in run ${runId} (last status: ${lastReason}).`
      );
    }
    await sleep(Math.min(intervalMs, remaining));
  }
}

function positiveNumberEnv(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Environment variable ${name} must be a positive number, got ${JSON.stringify(raw)}`);
  }
  return num;
}

async function main() {
  const timeoutSeconds = positiveNumberEnv('TIMEOUT_SECONDS', DEFAULT_TIMEOUT_SECONDS);
  const intervalSeconds = positiveNumberEnv('INTERVAL_SECONDS', DEFAULT_INTERVAL_SECONDS);
  const consecutiveHits = Math.floor(positiveNumberEnv('CONSECUTIVE_HITS', DEFAULT_CONSECUTIVE_HITS));

  await waitForArtifact({
    apiUrl: process.env.GITHUB_API_URL || DEFAULT_API_URL,
    repository: process.env.GITHUB_REPOSITORY,
    runId: process.env.GITHUB_RUN_ID,
    artifactId: process.env.ARTIFACT_ID,
    token: process.env.GITHUB_TOKEN,
    timeoutMs: timeoutSeconds * 1000,
    intervalMs: intervalSeconds * 1000,
    consecutiveHits,
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((err) => {
    console.error(`::error::${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
