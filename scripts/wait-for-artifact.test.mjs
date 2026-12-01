// scripts/wait-for-artifact.test.mjs
//
// Unit tests for scripts/wait-for-artifact.mjs plus a workflow consistency
// check pinning every SignPath signing step in .github/workflows/ behind a
// GitHub REST API visibility wait for its uploaded artifact ID.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkArtifactPublished, parseNextLink, waitForArtifact } from './wait-for-artifact.mjs';

const ROOT = join(__dirname, '..');

function jsonResponse(status, body, headers = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => map.get(k.toLowerCase()) ?? null },
    json: async () => body,
  };
}

describe('parseNextLink', () => {
  it('extracts rel="next" from a GitHub Link header', () => {
    const header =
      '<https://api.github.com/repos/a/b/actions/runs/1/artifacts?per_page=100&page=2>; rel="next", ' +
      '<https://api.github.com/repos/a/b/actions/runs/1/artifacts?per_page=100&page=3>; rel="last"';
    expect(parseNextLink(header)).toBe(
      'https://api.github.com/repos/a/b/actions/runs/1/artifacts?per_page=100&page=2'
    );
  });

  it('returns null when there is no next link', () => {
    expect(parseNextLink(null)).toBeNull();
    expect(parseNextLink('<https://api.github.com/p?page=1>; rel="prev"')).toBeNull();
  });
});

describe('checkArtifactPublished', () => {
  const base = {
    repository: 'kizuna-ai-lab/sokuji',
    runId: '46727071855',
    artifactId: '15531799041',
    token: 'test-token',
  };

  it('returns ready=true when direct lookup and paginated run listing both contain the non-expired artifact', async () => {
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(url);
      if (url.endsWith('/actions/artifacts/15531799041')) {
        return jsonResponse(200, { id: 15531799041, expired: false, workflow_run: { id: 46727071855 } });
      }
      if (url.endsWith('/actions/runs/46727071855/artifacts?per_page=100')) {
        return jsonResponse(
          200,
          { artifacts: [{ id: 111, expired: false }] },
          { link: '<https://api.github.com/repos/kizuna-ai-lab/sokuji/actions/runs/46727071855/artifacts?per_page=100&page=2>; rel="next"' }
        );
      }
      if (url.endsWith('page=2')) {
        return jsonResponse(200, { artifacts: [{ id: 15531799041, expired: false }] });
      }
      throw new Error(`unexpected url: ${url}`);
    };

    const res = await checkArtifactPublished({ ...base, fetchImpl });
    expect(res).toEqual({ ready: true, reason: 'published' });
    expect(calls).toHaveLength(3);
  });

  it('returns ready=false when direct lookup succeeds but run listing has not indexed the artifact yet', async () => {
    const fetchImpl = async (url) => {
      if (url.endsWith('/actions/artifacts/15531799041')) {
        return jsonResponse(200, { id: 15531799041, expired: false, workflow_run: { id: 46727071855 } });
      }
      return jsonResponse(200, { artifacts: [] });
    };

    const res = await checkArtifactPublished({ ...base, fetchImpl });
    expect(res.ready).toBe(false);
    expect(res.reason).toContain('not yet in run 46727071855 listing');
  });

  it('throws immediately on HTTP 403 permission error (not rate-limited)', async () => {
    const fetchImpl = async () => jsonResponse(403, { message: 'Resource not accessible by integration' });
    await expect(checkArtifactPublished({ ...base, fetchImpl })).rejects.toThrow(/HTTP 403/);
  });
});

describe('waitForArtifact', () => {
  const base = {
    repository: 'kizuna-ai-lab/sokuji',
    runId: '46727071855',
    artifactId: '15531799041',
    token: 'test-token',
    timeoutMs: 30_000,
    intervalMs: 2_000,
    consecutiveHits: 2,
    log: () => {},
  };

  it('retries through initial 404s and replica flakiness until two consecutive checks pass', async () => {
    // Sequence of probe outcomes: 404, ready, 404 (replica lag resets streak), ready, ready -> done!
    const directStatuses = [404, 200, 404, 200, 200];
    let probeIndex = 0;
    let clock = 0;

    const fetchImpl = async (url) => {
      if (url.endsWith('/actions/artifacts/15531799041')) {
        const status = directStatuses[probeIndex++];
        if (status !== 200) return jsonResponse(status, { message: 'Not Found' });
        return jsonResponse(200, { id: 15531799041, expired: false, workflow_run: { id: 46727071855 } });
      }
      return jsonResponse(200, { artifacts: [{ id: 15531799041, expired: false }] });
    };

    const res = await waitForArtifact({
      ...base,
      fetchImpl,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
    });

    expect(res).toEqual({ attempts: 5, hits: 2 });
  });

  it('fails fast on 401/403 without waiting for timeout', async () => {
    let sleeps = 0;
    await expect(
      waitForArtifact({
        ...base,
        fetchImpl: async () => jsonResponse(401, { message: 'Bad credentials' }),
        sleep: async () => { sleeps += 1; },
      })
    ).rejects.toThrow(/HTTP 401/);
    expect(sleeps).toBe(0);
  });

  it('rejects non-numeric or empty artifact IDs immediately', async () => {
    await expect(waitForArtifact({ ...base, artifactId: '' })).rejects.toThrow(/Invalid ARTIFACT_ID/);
    await expect(waitForArtifact({ ...base, artifactId: 'abc' })).rejects.toThrow(/Invalid ARTIFACT_ID/);
  });

  it('times out cleanly if the artifact never appears', async () => {
    let clock = 0;
    await expect(
      waitForArtifact({
        ...base,
        timeoutMs: 6_000,
        fetchImpl: async () => jsonResponse(404, { message: 'Not Found' }),
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
      })
    ).rejects.toThrow(/Timed out after 6s/);
  });

  it('bounds every in-flight fetch (including listing pages) with an AbortSignal tied to the remaining deadline', async () => {
    const signals = [];
    let clock = 0;
    const fetchImpl = async (url, init) => {
      signals.push(init?.signal);
      if (url.endsWith('/actions/artifacts/15531799041')) {
        return jsonResponse(200, { id: 15531799041, expired: false, workflow_run: { id: 46727071855 } });
      }
      return jsonResponse(200, { artifacts: [{ id: 15531799041, expired: false }] });
    };

    const res = await waitForArtifact({
      ...base,
      fetchImpl,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
    });
    expect(res).toEqual({ attempts: 2, hits: 2 });
    expect(signals).toHaveLength(4);
    for (const sig of signals) expect(sig).toBeInstanceOf(AbortSignal);

    // A request aborted by the deadline signal is treated as a transient error and triggers timeout.
    await expect(
      waitForArtifact({
        ...base,
        timeoutMs: 40,
        intervalMs: 10,
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
          }),
      })
    ).rejects.toThrow(/Timed out after 0s/);
  });
});

describe('workflow SignPath artifact visibility guards', () => {
  /** Splits a workflow file into individual `- name:` step blocks in source order. */
  function stepsOf(relPath) {
    const content = readFileSync(join(ROOT, relPath), 'utf8');
    const matches = [...content.matchAll(/^[ \t]+- name: .+$/gm)];
    return matches.map((m, i) => content.slice(m.index, matches[i + 1]?.index ?? content.length));
  }

  for (const [workflowPath, expectedSignSteps] of [
    ['.github/workflows/build.yml', 2],
    ['.github/workflows/native-build.yml', 1],
  ]) {
    it(`${workflowPath} waits for the uploaded artifact to be published before every SignPath step`, () => {
      const content = readFileSync(join(ROOT, workflowPath), 'utf8');
      expect(content).toMatch(/^\s+actions:\s*read\b/m);

      const steps = stepsOf(workflowPath);
      const signIndices = steps
        .map((body, idx) => (body.includes('signpath/github-action-submit-signing-request') ? idx : -1))
        .filter((idx) => idx >= 0);

      expect(signIndices).toHaveLength(expectedSignSteps);

      for (const idx of signIndices) {
        const signStep = steps[idx];
        const waitStep = steps[idx - 1];
        const artifactExpr = signStep.match(/github-artifact-id:\s*(\$\{\{[^}]+\}\})/)?.[1];
        expect(artifactExpr, `missing github-artifact-id in step ${idx}`).toBeTruthy();
        expect(waitStep).toContain('node scripts/wait-for-artifact.mjs');
        expect(waitStep).toContain('GITHUB_TOKEN: ${{ github.token }}');
        expect(waitStep).toContain(`ARTIFACT_ID: ${artifactExpr}`);
      }
    });
  }
});
