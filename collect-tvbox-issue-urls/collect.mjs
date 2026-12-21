import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkReachability, probeUrl } from './reachability.mjs';

const api = 'https://api.github.com/repos/jo32/tvbox-silicon/';
const overlapMs = 5 * 60 * 1000;
const outputName = 'issue-urls.json';
const stateName = 'state.json';
const mediaExtension = /\.(?:apng|avif|bmp|gif|heic|heif|ico|jfif|jpe?g|jxl|png|svgz?|tiff?|webp|3g2|3gp|avi|flv|m3u8|m4v|mkv|mov|mp4|mpe?g|mpd|ogv|rm|rmvb|webm|wmv)$/i;

function isExcludedUrl({ hostname, pathname }) {
  const path = pathname.replace(/%([\da-f]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
  return mediaExtension.test(path) ||
    (hostname === 'github.com' && /^\/[^/]+\/[^/]+\/pull\/\d+(?:[/.]|$)/i.test(path)) ||
    (hostname === 'api.github.com' && /^\/repos\/[^/]+\/[^/]+\/pulls\/\d+(?:\/|$)/i.test(path)) ||
    (hostname === 'github.com' && /^(?:\/user-attachments\/assets\/|\/[^/]+\/[^/]+\/assets\/\d+\/)/i.test(path)) ||
    ['user-images.githubusercontent.com', 'private-user-images.githubusercontent.com', 'media.githubusercontent.com'].includes(hostname);
}

export function extractUrls(text) {
  const urls = [];
  for (const [, image, link] of (text ?? '').matchAll(/(!\[[^\]\r\n]*\]\(\s*<?)?(https?:\/\/[^\s<>"`|\[\]，。；！？、）”’]+)/giu)) {
    if (image) continue;
    let url = link;
    let balance = 0;
    for (let index = 0; index < url.length; index += 1) {
      if (url[index] === '(') balance += 1;
      if (url[index] === ')' && --balance < 0) {
        url = url.slice(0, index);
        break;
      }
    }
    url = url.replace(/[.,;!']+$/u, '');
    if (!/^https?:\/\/[^/\\?#]/iu.test(url) || url.includes('\\')) continue;
    try {
      const parsed = new URL(url);
      if (!parsed.username && !parsed.password && !isExcludedUrl(parsed)) urls.push(url);
    } catch {
      // Ignore malformed links; never fetch their destinations.
    }
  }
  return urls;
}

function issueNumber(url) {
  const match = /^https:\/\/api\.github\.com\/repos\/jo32\/tvbox-silicon\/issues\/(\d+)$/.exec(url);
  if (!match) throw new Error('GitHub returned an unexpected comment parent URL.');
  return Number(match[1]);
}

export async function collect(get, previous, startedAt) {
  const urls = new Map();
  function remember(url) {
    const parsed = new URL(url);
    if (isExcludedUrl(parsed)) return;
    const key = parsed.href;
    const existing = urls.get(key);
    // Keep an original spelling; prefer the shortest one for a stable result.
    if (existing === undefined || url.length < existing.length || (url.length === existing.length && url < existing)) {
      urls.set(key, url);
    }
  }
  for (const url of previous?.urls ?? []) remember(url);
  const cursor = previous?.lastSuccessfulStart;
  if (cursor !== undefined && (!Number.isFinite(Date.parse(cursor)) || cursor > startedAt)) {
    throw new Error('Invalid or future collector checkpoint.');
  }
  // Recent edits move toward earlier pages instead of displacing unread older rows.
  const query = { sort: 'updated', direction: 'desc', per_page: '100' };
  if (cursor !== undefined) query.since = new Date(Date.parse(cursor) - overlapMs).toISOString();
  const parents = new Map();
  const add = text => extractUrls(text).forEach(remember);

  async function* items(path, params) {
    for (let page = 1; ; page += 1) {
      const result = await get(path, { ...params, page: String(page) });
      if (!Array.isArray(result)) throw new Error(`Unexpected GitHub list response for ${path}.`);
      yield* result;
      if (result.length < 100) break;
    }
  }

  for await (const issue of items('issues', { ...query, state: 'all' })) {
    const isIssue = !issue.pull_request;
    parents.set(issue.number, isIssue);
    if (isIssue) {
      add(issue.title);
      add(issue.body);
    }
  }

  for await (const comment of items('issues/comments', query)) {
    const number = issueNumber(comment.issue_url);
    if (!parents.has(number)) {
      const parent = await get(`issues/${number}`);
      if (parent?.number !== number) throw new Error('GitHub returned an unexpected comment parent.');
      parents.set(number, !parent.pull_request);
    }
    if (parents.get(number)) add(comment.body);
  }

  return { urls: [...urls.values()].sort(), lastSuccessfulStart: startedAt };
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

function formatItem(url) {
  const { hostname, pathname } = new URL(url);
  const file = pathname.split('/').at(-1);
  if (!file || !/\.[a-z0-9]+$/i.test(file.replace(/%2e/gi, '.'))) return { url, name: hostname };
  try {
    return { url, name: decodeURIComponent(file) };
  } catch {
    return { url, name: file };
  }
}

export async function updateDirectory(directory, get, startedAt, probe) {
  const state = await readJson(join(directory, stateName));
  const output = await readJson(join(directory, outputName));
  if ((state !== undefined && (output === undefined || typeof state?.lastSuccessfulStart !== 'string')) ||
      (output !== undefined && (!Array.isArray(output?.urls) || output.urls.some(item =>
        typeof item !== 'string' && (typeof item?.url !== 'string' || typeof item.name !== 'string'))))) {
    throw new Error('Invalid collector state or URL list.');
  }
  const urls = output?.urls.map(item => typeof item === 'string' ? item : item.url);
  const retry = state?.retryUrls ?? [];
  if (!Array.isArray(retry) || retry.some(url => typeof url !== 'string')) throw new Error('Invalid retry URL list.');
  const result = await collect(get, { urls: [...(urls ?? []), ...retry], lastSuccessfulStart: state?.lastSuccessfulStart }, startedAt);
  const { reachable, retryUrls } = probe
    ? await checkReachability(result.urls, probe)
    : { reachable: result.urls, retryUrls: [] };
  if (!reachable.length && retryUrls.length) throw new Error('No reachable URLs and some checks need retry; preserving previous output and checkpoint.');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, outputName), JSON.stringify({ urls: reachable.map(formatItem) }, null, 2) + '\n');
  await writeFile(join(directory, stateName), JSON.stringify({
    lastSuccessfulStart: result.lastSuccessfulStart,
    ...(retryUrls.length ? { retryUrls } : {}),
  }, null, 2) + '\n');
  return reachable.length;
}

async function main() {
  const directory = process.argv[2];
  const token = process.env.GITHUB_TOKEN;
  if (!directory || !token) throw new Error('An output directory and GITHUB_TOKEN are required.');
  const count = await updateDirectory(directory, async (path, params) => {
    const url = new URL(path, api);
    url.search = new URLSearchParams(params);
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetch(url, {
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` },
        redirect: 'error', signal: AbortSignal.timeout(30_000),
      });
      if (response.ok) return response.json();
      await response.body?.cancel();
      if (attempt < 2 && response.status >= 500) {
        await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
        continue;
      }
      throw new Error(`GitHub API request failed: HTTP ${response.status} (${path}).`);
    }
  }, new Date().toISOString(), probeUrl);
  console.log(`Collected ${count} reachable unique URLs.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
