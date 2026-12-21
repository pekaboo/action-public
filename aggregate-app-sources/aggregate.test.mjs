import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aggregate, checkDownload, isPublicIP, mergeApps, selectApps, validateURL } from './aggregate.mjs';

const app = (overrides = {}) => ({ name: 'Example', version: '1.0',
  versionDate: '2026-01-01T00:00:00Z', downloadURL: 'https://example.com/app.ipa', ...overrides });

test('filters locks before checking URL and retains original metadata', () => {
  const result = selectApps({ name: 'Source', apps: [
    app({ lock: '1' }), app({ lock: 1 }), app({ lock: true }),
    app({ lock: '0', type: '4', size: '123.4' }),
    app({ downloadURL: '' }), null, app({ downloadURL: 'file:///tmp/app' }),
    app({ downloadURL: 'http://127.0.0.1/app' }),
  ] });
  assert.deepEqual(result.stats, { locked: 3, invalid: 4 });
  assert.equal(result.apps.length, 1);
  assert.equal(result.apps[0].size, '123.4');
  assert.equal(result.apps[0].type, '4');
  assert.throws(() => selectApps({ apps: [] }), /Not an app source/);
});

test('deduplicates downloads by newest date and sorts absolute dates descending', () => {
  const result = mergeApps([
    app(), app({ version: '2', versionDate: '2026-02-01T00:00:00Z' }),
    app({ name: 'New', downloadURL: 'https://example.com/new.ipa', versionDate: '2026-02-01T09:00:00+08:00' }),
    app({ name: 'Unknown', downloadURL: 'https://example.com/unknown.ipa', versionDate: 'bad' }),
    app({ name: 'Missing', downloadURL: 'https://example.com/missing.ipa', versionDate: null }),
  ]);
  assert.equal(result.length, 4);
  assert.equal(result[0].downloadURL, 'https://example.com/new.ipa');
  assert.equal(result[1].version, '2');
  assert.equal(result[2].versionDate, null);
  assert.equal(result[3].versionDate, 'bad');
});

test('deduplicates by bundle identifier, falling back to trimmed name and newest date', () => {
  const result = mergeApps([
    app({ bundleIdentifier: 'com.example.app', versionDate: '2026-01-01' }),
    app({ name: 'Renamed', bundleIdentifier: ' com.example.app ', version: '2',
      versionDate: '2026-03-01', downloadURL: 'https://example.com/v2' }),
    app({ name: ' Same ', bundleIdentifier: '', versionDate: 'bad', downloadURL: 'https://example.com/old' }),
    app({ name: 'Same', bundleIdentifier: null, versionDate: '2026-02-01', downloadURL: 'https://example.com/latest' }),
    app({ name: 'Same', bundleIdentifier: 'com.example.other', downloadURL: 'https://example.com/other' }),
  ]);
  assert.deepEqual(result.map((entry) => entry.downloadURL), [
    'https://example.com/v2', 'https://example.com/latest', 'https://example.com/other',
  ]);
});

test('blocks private, local and mapped IPs and unsafe URL forms', () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1',
    '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fc00::1', '2001:db8::1', '2002:7f00:1::']) {
    assert.equal(isPublicIP(ip), false, ip);
  }
  assert.equal(isPublicIP('8.8.8.8'), true);
  assert.equal(isPublicIP('2606:4700:4700::1111'), true);
  for (const url of ['http://127.0.0.1/a', 'https://[::1]/a', 'ftp://example.com/a',
    'https://user:pass@example.com/a', 'https://example.com:8080/a']) {
    assert.throws(() => validateURL(url), undefined, url);
  }
});

test('falls back from rejected HEAD to bounded GET and rejects HTML/empty/error responses', async () => {
  const calls = [];
  const result = await checkDownload('https://example.com/app.ipa', async (url, options) => {
    calls.push(options);
    return { status: calls.length === 1 ? 405 : 206, headers: { 'content-type': 'application/octet-stream' } };
  });
  assert.equal(result.reachable, true);
  assert.equal(calls[1].headers.Range, 'bytes=0-0');
  assert.equal(calls[1].body, false);
  for (const response of [
    { status: 200, headers: { 'content-type': 'text/html' } },
    { status: 404, headers: {} }, { status: 204, headers: {} },
  ]) assert.equal((await checkDownload('https://example.com/a', async () => response)).reachable, false);
  assert.equal((await checkDownload('https://example.com/a', async () => { throw new Error('timeout'); })).reason, 'timeout');
});

test('search to publication keeps only reachable unlocked apps in newest-first order', async () => {
  const output = await mkdtemp(join(tmpdir(), 'app-source-test-'));
  const blobURL = 'https://api.github.com/repositories/123456/git/blobs/abcdef';
  const requests = [];
  const send = async (url, options) => {
    requests.push({ url, options });
    if (url.includes('/search/code?')) return { status: 200, body: JSON.stringify({
      total_count: 1, incomplete_results: false,
      items: [{ git_url: blobURL, html_url: 'https://github.com/demo/source/blob/main/source.json', repository: { private: false } }],
    }) };
    if (url === blobURL) return { status: 200, body: JSON.stringify({ encoding: 'base64',
      content: Buffer.from(JSON.stringify({ name: 'Source', apps: [app(),
        app({ downloadURL: 'https://example.com/locked', lock: '1' }),
        app({ name: 'Dead', downloadURL: 'https://example.com/dead' }),
        app({ name: 'New', downloadURL: 'https://example.com/new', versionDate: '2026-03-01' }),
      ] })).toString('base64') }) };
    assert.equal(options.headers?.Authorization, undefined);
    return { status: url.endsWith('/dead') ? 404 : 200, headers: {} };
  };
  try {
    await aggregate({ token: 'test', repository: 'owner/repo', branch: 'main', output, send });
    const source = JSON.parse(await readFile(`${output}/merged-source.json`, 'utf8'));
    assert.equal(source.apps.length, 2);
    assert.equal(source.apps[0].versionDate, '2026-03-01');
    assert.equal(requests.filter(({ url }) => url === blobURL).length, 1);
    assert.equal(requests.some(({ url }) => url.endsWith('/locked')), false);
    assert.match(requests[0].url, /-repo%3Aowner%2Frepo/);
    await writeFile(`${output}/merged-source.json`, 'previous');
    await assert.rejects(aggregate({ token: 'test', repository: 'owner/repo', branch: 'main', output,
      send: async (url, options) => url.startsWith('https://api.github.com/') ? send(url, options) : { status: 404, headers: {} },
    }), /No reachable/);
    assert.equal(await readFile(`${output}/merged-source.json`, 'utf8'), 'previous');
    await assert.rejects(aggregate({ token: 'test', repository: 'owner/repo', branch: 'main', output,
      send: async () => ({ status: 403 }),
    }), /GitHub API HTTP 403/);
    assert.equal(await readFile(`${output}/merged-source.json`, 'utf8'), 'previous');
  } finally { await rm(output, { recursive: true, force: true }); }
});
