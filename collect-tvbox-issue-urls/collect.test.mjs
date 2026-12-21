import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collect, extractUrls, readDefinedSources, updateDirectory } from './collect.mjs';
import { probeUrl } from './reachability.mjs';

const start = '2026-11-24T03:37:00.000Z';
const next = '2026-11-25T03:37:00.000Z';
const comment = (number, body) => ({ issue_url: `https://api.github.com/repos/jo32/tvbox-silicon/issues/${number}`, body });

test('extracts Markdown and plain URLs while preserving query strings and balanced path parentheses', () => {
  assert.deepEqual(extractUrls([
    '链接：[source](https://a.example/f(v)?key=x%2Fy&z=2)。',
    '<http://b.example/list#live> `https://c.example/a` https://d.example/end.',
    'https://user:pass@private.example/ https:///invalid javascript:alert(1)',
  ].join('\n')), ['https://a.example/f(v)?key=x%2Fy&z=2', 'http://b.example/list#live', 'https://c.example/a', 'https://d.example/end']);
});

test('backfills both lists across pages, includes closed issues, and excludes PRs and their comments', async () => {
  const calls = [];
  const firstPage = Array.from({ length: 100 }, (_, index) => ({ number: index + 1 }));
  firstPage[0] = { number: 1, title: 'https://a.example', state: 'closed' };
  firstPage[1] = { number: 2, body: 'https://pr.example', pull_request: {} };
  const result = await collect(async (path, params) => {
    calls.push([path, params]);
    if (path === 'issues') return params.page === '1' ? firstPage : [{ number: 101, body: 'https://b.example' }];
    if (path === 'issues/comments') return params.page === '1'
      ? Array.from({ length: 100 }, () => comment(1, 'https://a.example'))
      : [comment(101, 'https://c.example'), comment(2, 'https://pr-comment.example')];
    throw new Error(`Unexpected request: ${path}`);
  }, undefined, start);
  assert.deepEqual(result, { urls: ['https://a.example', 'https://b.example', 'https://c.example'], lastSuccessfulStart: start });
  assert.deepEqual(calls.map(([path, params]) => [path, params.page]), [['issues', '1'], ['issues', '2'], ['issues/comments', '1'], ['issues/comments', '2']]);
  assert.equal(calls[0][1].state, 'all');
  assert.ok(calls.every(([, params]) => !('since' in params)));
});

test('incrementally reads comments on old issues and filters old PR comments with cached parent lookups', async () => {
  const calls = [];
  const result = await collect(async (path, params) => {
    calls.push(path);
    if (params) assert.equal(params.since, '2026-11-24T03:32:00.000Z');
    if (path === 'issues') return [];
    if (path === 'issues/comments') return [comment(3, 'https://new.example'), comment(3, 'https://new.example'), comment(4, 'https://pr.example')];
    if (path === 'issues/3') return { number: 3 };
    if (path === 'issues/4') return { number: 4, pull_request: {} };
    throw new Error(`Unexpected request: ${path}`);
  }, { urls: ['https://old.example'], lastSuccessfulStart: start }, next);
  assert.deepEqual(calls, ['issues', 'issues/comments', 'issues/3', 'issues/4']);
  assert.deepEqual(result, { urls: ['https://new.example', 'https://old.example'], lastSuccessfulStart: next });
});

test('deduplicates equivalent URLs across stored results and fresh issues without changing query or fragment semantics', async () => {
  const result = await collect(async path => path === 'issues' ? [{ number: 1, body: [
    'https://example.com/', 'https://example.com/feed?token=2',
    'https://example.com/feed#alt', 'http://example.com/', 'https://example.com/feed/',
  ].join(' ') }] : [], {
    urls: ['https://EXAMPLE.com:443', 'https://example.com', 'https://example.com/feed?token=1', 'https://example.com/feed#other'],
    lastSuccessfulStart: start,
  }, next);
  assert.deepEqual(result.urls, [
    'http://example.com/', 'https://example.com', 'https://example.com/feed#alt',
    'https://example.com/feed#other', 'https://example.com/feed/',
    'https://example.com/feed?token=1', 'https://example.com/feed?token=2',
  ]);
});

test('filters PR URLs from both existing results and new issue text, but keeps other GitHub URLs', async () => {
  const result = await collect(async path => path === 'issues' ? [{ number: 1, body: [
    'https://github.com/owner/repo/pull/3/files#diff-example',
    'https://github.com/owner/repo/pull/4.patch',
    'https://api.github.com/repos/owner/repo/pulls/5',
    'https://github.com/owner/repo/issues/3',
    'https://github.com/owner/repo/blob/main/pull/3.json',
    'https://example.com/pull/3',
  ].join(' ') }] : [], {
    urls: ['https://github.com/owner/repo/pull/2', 'https://github.com/owner/repo'],
    lastSuccessfulStart: start,
  }, next);
  assert.deepEqual(result.urls, [
    'https://example.com/pull/3', 'https://github.com/owner/repo',
    'https://github.com/owner/repo/blob/main/pull/3.json', 'https://github.com/owner/repo/issues/3',
  ]);
});

test('filters new and previously collected media without dropping subscription links', async () => {
  const result = await collect(async path => path === 'issues' ? [{ number: 1, body: [
    '![screenshot](https://example.com/extensionless)',
    'https://example.com/poster%2EWEBP?size=200#preview',
    'https://example.com/clip.MOV?download=1',
    'https://example.com/stream.m3u8',
    'https://example.com/feed.json?thumbnail=poster.jpg',
    'https://example.com/channels.m3u',
    'https://example.com/list.txt',
  ].join('\n') }] : [comment(1, 'https://github.com/user-attachments/assets/example https://example.com/another.mp4')], {
    urls: ['https://example.com/old.jpg', 'https://example.com/old.mp4', 'https://example.com/old.json'],
    lastSuccessfulStart: start,
  }, next);
  assert.deepEqual(result.urls, [
    'https://example.com/channels.m3u',
    'https://example.com/feed.json?thumbnail=poster.jpg',
    'https://example.com/list.txt',
    'https://example.com/old.json',
  ]);
});

test('migrates the legacy list and reuses the new object list without resetting the cursor', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tvbox-migration-'));
  try {
    const output = join(directory, 'issue-urls.json');
    await writeFile(output, JSON.stringify({ urls: ['https://example.com/%E6%BA%90.json?key=2', 'https://example.net/api'] }));
    await writeFile(join(directory, 'state.json'), JSON.stringify({ lastSuccessfulStart: start }));
    await updateDirectory(directory, async (_, params) => {
      assert.equal(params.since, '2026-11-24T03:32:00.000Z');
      return [];
    }, next);
    const expected = { urls: [
      { url: 'https://example.com/%E6%BA%90.json?key=2', name: '源.json' },
      { url: 'https://example.net/api', name: 'example.net' },
    ] };
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), expected);
    await updateDirectory(directory, async () => [], '2026-11-26T03:37:00.000Z');
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), expected);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('probes only public URLs and falls back to a bounded GET without credentials', async () => {
  const calls = [];
  const send = async (url, options) => {
    calls.push(options);
    return { status: options.method === 'HEAD' ? 405 : 206 };
  };
  assert.equal(await probeUrl('http://127.0.0.1/config.json', send), 'unreachable');
  assert.equal(await probeUrl('https://example.com:8080/config.json', send), 'unreachable');
  assert.equal(calls.length, 0);
  assert.equal(await probeUrl('https://example.com/config.json', send), 'reachable');
  assert.deepEqual(calls.map(({ method, headers, body }) => ({ method, headers, body })), [
    { method: 'HEAD', headers: undefined, body: false },
    { method: 'GET', headers: { Range: 'bytes=0-0' }, body: false },
  ]);
  assert.equal(await probeUrl('https://example.com/gone.json', async () => ({ status: 404 })), 'unreachable');
  assert.equal(await probeUrl('https://example.com/retry.json', async () => ({ status: 429 })), 'retry');
});

test('publishes only reachable URLs and retries transient failures after advancing the issue cursor', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tvbox-reachability-'));
  try {
    const get = async path => path === 'issues' ? [{ number: 1,
      body: 'https://alive.example https://retry.example https://gone.example' }] : [];
    const probe = async url => url.includes('retry') ? 'retry' : url.includes('gone') ? 'unreachable' : 'reachable';
    await updateDirectory(directory, get, start, probe);
    const json = async name => JSON.parse(await readFile(join(directory, name), 'utf8'));
    assert.deepEqual((await json('issue-urls.json')).urls.map(item => item.url), ['https://alive.example']);
    assert.deepEqual(await json('state.json'), { lastSuccessfulStart: start, retryUrls: ['https://retry.example'] });
    await updateDirectory(directory, async () => [], next, async () => 'reachable');
    assert.deepEqual((await json('issue-urls.json')).urls.map(item => item.url), ['https://alive.example', 'https://retry.example']);
    assert.deepEqual(await json('state.json'), { lastSuccessfulStart: next });
    await assert.rejects(updateDirectory(directory, async () => [], '2026-11-26T03:37:00.000Z', async () => 'retry'), /preserving/);
    assert.deepEqual(await json('state.json'), { lastSuccessfulStart: next });
    assert.equal((await json('issue-urls.json')).urls.length, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('merges a defined list with issue links, preserves custom names and checks duplicates only once', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tvbox-defined-sources-'));
  try {
    const checked = [];
    const get = async path => path === 'issues' ? [{ number: 1,
      body: 'https://same.example https://issue.example/list.json' }] : [];
    const probe = async url => { checked.push(url); return url.includes('down.example') ? 'unreachable' : 'reachable'; };
    await updateDirectory(directory, get, start, probe, [
      { url: 'https://same.example/', name: 'Defined name' },
      { url: 'https://defined.example/feed', name: 'Defined only' },
      { url: 'https://down.example/feed', name: 'Unreachable' },
      { url: 'https://defined.example/photo.jpg', name: 'Excluded image' },
    ]);
    const output = JSON.parse(await readFile(join(directory, 'issue-urls.json'), 'utf8'));
    assert.deepEqual(output.urls, [
      { url: 'https://defined.example/feed', name: 'Defined only' },
      { url: 'https://issue.example/list.json', name: 'list.json' },
      { url: 'https://same.example', name: 'Defined name' },
    ]);
    assert.equal(checked.length, 4);
    assert.equal(checked.filter(url => url.includes('same.example')).length, 1);
    assert.equal(checked.some(url => url.endsWith('.jpg')), false);
    await updateDirectory(directory, async () => [], next, probe, []);
    const updated = JSON.parse(await readFile(join(directory, 'issue-urls.json'), 'utf8'));
    assert.deepEqual(updated.urls, [
      { url: 'https://issue.example/list.json', name: 'list.json' },
      { url: 'https://same.example', name: 'same.example' },
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('reads configured raw GitHub lists without redirects or credentials and rejects incomplete sources', async () => {
  const raw = 'https://raw.githubusercontent.com/owner/repo/ref/list.json';
  const urls = [{ url: 'https://example.com/feed', name: 'Custom name' }];
  assert.deepEqual(await readDefinedSources([raw], async (url, options) => {
    assert.equal(url, raw);
    assert.equal(options.redirects, 0);
    assert.equal(options.headers, undefined);
    return { status: 200, body: JSON.stringify({ urls }) };
  }), urls);
  await assert.rejects(readDefinedSources([raw], async () => ({ status: 503 })), /HTTP 503/);
  await assert.rejects(readDefinedSources([raw], async () => ({ status: 200, body: '{"urls":[{}]}' })), /url and name/);
  await assert.rejects(readDefinedSources(['https://example.com/list.json'], () => assert.fail('Unexpected fetch')), /raw.githubusercontent.com/);
});

test('reads URL lines from a configured text source, with optional inline names', async () => {
  const raw = 'https://raw.githubusercontent.com/owner/repo/main/list.txt';
  const send = async () => ({ status: 200, body: 'Header\r\nPrimary： https://example.com/feed.json\r\nhttps://example.org/list\n' });
  assert.deepEqual(await readDefinedSources([raw], send), [
    { url: 'https://example.com/feed.json', name: 'Primary' },
    { url: 'https://example.org/list', name: '' },
  ]);
  await assert.rejects(readDefinedSources([raw], async () => ({ status: 200, body: 'File unavailable' })), /no eligible URLs/);
});

test('a failed comment fetch leaves both the published list and checkpoint unchanged', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tvbox-collector-'));
  try {
    await updateDirectory(directory, async path => path === 'issues' ? [{ number: 1, body: 'https://old.example' }] : [], start);
    const files = ['issue-urls.json', 'state.json'];
    const snapshot = () => Promise.all(files.map(file => readFile(join(directory, file), 'utf8')));
    const before = await snapshot();
    await assert.rejects(updateDirectory(directory, async path => {
      if (path === 'issues') return [{ number: 1, body: 'https://new.example' }];
      throw new Error('GitHub unavailable');
    }, next), /GitHub unavailable/);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(JSON.parse(before[0]), { urls: [{ url: 'https://old.example', name: 'old.example' }] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
