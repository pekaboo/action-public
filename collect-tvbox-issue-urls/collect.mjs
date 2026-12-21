import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkReachability, probeUrl } from './reachability.mjs';
import { request } from '../aggregate-app-sources/aggregate.mjs';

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

function rememberUrl(urls, url) {
  const parsed = new URL(url);
  if (isExcludedUrl(parsed)) return;
  const key = parsed.href;
  const existing = urls.get(key);
  // Keep an original spelling; prefer the shortest one for a stable result.
  if (existing === undefined || url.length < existing.length || (url.length === existing.length && url < existing)) {
    urls.set(key, url);
  }
}

export async function collect(get, previous, startedAt) {
  const urls = new Map();
  const remember = url => rememberUrl(urls, url);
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

export async function readDefinedSources(sources, send = request) {
  const items = [];
  for (const source of sources) {
    const url = new URL(source);
    if (url.origin !== 'https://raw.githubusercontent.com' || url.username || url.password) {
      throw new Error('Defined source lists must use raw.githubusercontent.com over HTTPS.');
    }
    const { status, body } = await send(url.href, { redirects: 0, signal: AbortSignal.timeout(15_000) });
    if (status !== 200) throw new Error(`Defined source list fetch failed: HTTP ${status}.`);
    if (url.pathname.toLowerCase().endsWith('.txt')) {
      const before = items.length;
      for (const line of body.split(/\r?\n/)) {
        const links = extractUrls(line);
        if (!links.length) continue;
        const name = line.slice(0, line.search(/https?:\/\//i)).trim().replace(/[:：]\s*$/, '');
        for (const link of links) items.push({ url: link, name });
      }
      if (items.length === before) throw new Error('A defined text source contains no eligible URLs.');
      continue;
    }
    const urls = JSON.parse(body)?.urls;
    if (!Array.isArray(urls) || urls.some(item => typeof item?.url !== 'string' || typeof item.name !== 'string')) {
      throw new Error('A defined source list must contain urls with url and name fields.');
    }
    for (const item of urls) items.push(item);
  }
  return items;
}

export async function updateDirectory(directory, get, startedAt, probe, definedItems = []) {
  const state = await readJson(join(directory, stateName));
  const output = await readJson(join(directory, outputName));
  if ((state !== undefined && (output === undefined || typeof state?.lastSuccessfulStart !== 'string')) ||
      (output !== undefined && (!Array.isArray(output?.urls) || output.urls.some(item =>
        typeof item !== 'string' && (typeof item?.url !== 'string' || typeof item.name !== 'string'))))) {
    throw new Error('Invalid collector state or URL list.');
  }
  const retry = state?.retryUrls ?? [];
  const previousDefined = state?.definedOnlyUrls ?? [];
  for (const list of [retry, previousDefined]) {
    if (!Array.isArray(list) || list.some(url => typeof url !== 'string')) throw new Error('Invalid checkpoint URL list.');
  }
  const definedOnly = new Set(previousDefined);
  const storedIssueUrls = (output?.urls ?? []).map(item => typeof item === 'string' ? item : item.url)
    .filter(url => !definedOnly.has(new URL(url).href));
  const result = await collect(get, { urls: [...storedIssueUrls, ...retry], lastSuccessfulStart: state?.lastSuccessfulStart }, startedAt);
  const merged = new Map(result.urls.map(url => [new URL(url).href, url]));
  const issueKeys = new Set(merged.keys());
  const names = new Map();
  for (const item of definedItems) {
    let parsed;
    try { parsed = new URL(item.url); } catch { continue; }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || isExcludedUrl(parsed)) continue;
    rememberUrl(merged, item.url);
    if (item.name.trim() && !names.has(parsed.href)) names.set(parsed.href, item.name.trim());
  }
  const candidates = [...merged.values()].sort();
  const { reachable, retryUrls } = probe
    ? await checkReachability(candidates, probe)
    : { reachable: candidates, retryUrls: [] };
  if (!reachable.length && retryUrls.length) throw new Error('No reachable URLs and some checks need retry; preserving previous output and checkpoint.');
  const pendingIssues = retryUrls.filter(url => issueKeys.has(new URL(url).href));
  const publishedDefined = reachable.map(url => new URL(url).href).filter(key => !issueKeys.has(key));
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, outputName), JSON.stringify({ urls: reachable.map(url => {
    const name = names.get(new URL(url).href);
    return name ? { url, name } : formatItem(url);
  }) }, null, 2) + '\n');
  await writeFile(join(directory, stateName), JSON.stringify({
    lastSuccessfulStart: result.lastSuccessfulStart,
    ...(pendingIssues.length ? { retryUrls: pendingIssues } : {}),
    ...(publishedDefined.length ? { definedOnlyUrls: publishedDefined } : {}),
  }, null, 2) + '\n');
  return reachable.length;
}

async function main() {
  const directory = process.argv[2];
  const token = process.env.GITHUB_TOKEN;
  if (!directory || !token) throw new Error('An output directory and GITHUB_TOKEN are required.');
  const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
  if (!Array.isArray(sources) || sources.some(source => typeof source !== 'string')) throw new Error('Invalid defined source list configuration.');
  const definedItems = await readDefinedSources(sources);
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
  }, new Date().toISOString(), probeUrl, definedItems);
  console.log(`Collected ${count} reachable unique URLs.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
