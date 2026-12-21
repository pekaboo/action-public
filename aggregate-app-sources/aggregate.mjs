import https from 'node:https';
import http from 'node:http';
import dns from 'node:dns';
import net from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const API = 'https://api.github.com';
const MAX_BYTES = 5 * 1024 * 1024;
const QUERIES = [
  '"sourceURL" "downloadURL" "apps" extension:json',
  '"versionDate" "downloadURL" "lock" extension:json',
];
const blocked = new net.BlockList();
for (const [ip, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(ip, prefix, 'ipv4');

export function isPublicIP(address) {
  const family = net.isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  // Only global unicast IPv6; exclude transition mechanisms and documentation.
  if (family !== 6) return false;
  const global = new net.BlockList();
  global.addSubnet('2000::', 3, 'ipv6');
  const excluded = new net.BlockList();
  excluded.addSubnet('2001::', 23, 'ipv6');
  excluded.addSubnet('2001:db8::', 32, 'ipv6');
  excluded.addSubnet('2002::', 16, 'ipv6');
  excluded.addSubnet('3fff::', 20, 'ipv6');
  return global.check(address, 'ipv6') && !excluded.check(address, 'ipv6');
}

export function validateURL(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      (url.port && !['80', '443'].includes(url.port)) ||
      (net.isIP(url.hostname.replace(/^\[|\]$/g, '')) &&
       !isPublicIP(url.hostname.replace(/^\[|\]$/g, '')))) {
    throw new Error('Only public HTTP(S) URLs on ports 80/443 are allowed');
  }
  return url;
}

function publicLookup(host, options, callback) {
  dns.lookup(host, { all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some(({ address }) => !isPublicIP(address))) {
      return callback(new Error('Non-public destination blocked'));
    }
    callback(null, options.all ? addresses : addresses[0].address, addresses[0].family);
  });
}

// DNS is validated inside the connection lookup, including every redirect hop.
export function request(value, { method = 'GET', headers = {}, body = true, redirects = 5, signal } = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = validateURL(value);
    } catch (error) { reject(error); return; }
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(url, { method, headers, lookup: publicLookup, signal, agent: signal ? false : undefined }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.destroy();
        if (!redirects) return reject(new Error('Too many redirects'));
        let next;
        try { next = new URL(res.headers.location, url); }
        catch (error) { reject(error); return; }
        // Never forward a GitHub token to another origin.
        if (headers.Authorization && next.origin !== url.origin) {
          return reject(new Error('Authenticated cross-origin redirect blocked'));
        }
        resolve(request(next.href, { method, headers, body, redirects: redirects - 1, signal }));
        return;
      }
      const result = { status: res.statusCode, headers: res.headers, url: url.href, body: '' };
      if (!body) { res.destroy(); resolve(result); return; }
      const chunks = [];
      let bytes = 0;
      res.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > MAX_BYTES) res.destroy(new Error('Response exceeds 5 MiB'));
        else chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => resolve({ ...result, body: Buffer.concat(chunks).toString('utf8') }));
    });
    const timer = setTimeout(() => req.destroy(new Error('Request timed out')), 12000);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
    req.end();
  });
}

export function selectApps(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source) ||
      typeof source.name !== 'string' || !Array.isArray(source.apps)) {
    throw new Error('Not an app source (name and apps required)');
  }
  const stats = { locked: 0, invalid: 0 };
  const apps = [];
  for (const app of source.apps) {
    if (app && (app.lock === '1' || app.lock === 1 || app.lock === true)) {
      stats.locked++;
      continue;
    }
    try {
      if (!app || typeof app !== 'object' || Array.isArray(app) ||
          typeof app.name !== 'string' || !app.name.trim() ||
          typeof app.downloadURL !== 'string' || !app.downloadURL.trim()) {
        throw new Error('Missing application name or downloadURL');
      }
      const url = validateURL(app.downloadURL.trim());
      url.hash = '';
      apps.push({ ...app, downloadURL: url.href });
    } catch { stats.invalid++; }
  }
  return { apps, stats };
}

function dateValue(app) {
  const value = typeof app.versionDate === 'string' ? Date.parse(app.versionDate) : NaN;
  return Number.isFinite(value) ? value : -Infinity;
}

export function mergeApps(apps) {
  const downloads = new Map();
  for (const app of apps) {
    const previous = downloads.get(app.downloadURL);
    if (!previous || dateValue(app) > dateValue(previous)) downloads.set(app.downloadURL, app);
  }
  const unique = new Map();
  for (const app of downloads.values()) {
    const bundle = typeof app.bundleIdentifier === 'string' ? app.bundleIdentifier.trim() : '';
    const key = bundle ? `bundle:${bundle}` : `name:${app.name.trim()}`;
    const previous = unique.get(key);
    if (!previous || dateValue(app) > dateValue(previous)) unique.set(key, app);
  }
  return [...unique.values()].sort((a, b) => {
    const left = dateValue(a);
    const right = dateValue(b);
    return left === right ? a.downloadURL.localeCompare(b.downloadURL, 'en') : left > right ? -1 : 1;
  });
}

export async function checkDownload(url, send = request) {
  try {
    let result = await send(url, { method: 'HEAD', body: false });
    if (result.status === 405 || result.status === 501 || result.status === 403) {
      result = await send(url, { headers: { Range: 'bytes=0-0' }, body: false });
    }
    const contentType = String(result.headers['content-type'] || '').toLowerCase();
    const reachable = [200, 206].includes(result.status) &&
      !contentType.includes('text/html') && !contentType.includes('application/xhtml');
    return { reachable, status: result.status, reason: reachable ? null : 'HTTP failure or HTML landing page' };
  } catch (error) {
    return { reachable: false, status: null, reason: error.message };
  }
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index++;
      results[current] = await fn(items[current]);
    }
  }));
  return results;
}

export async function aggregate({ token, repository, branch, output = 'data/app-source', send = request }) {
  if (!token) throw new Error('DIST_PUBLISH_TOKEN is required for GitHub code search');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository || '') || !branch) {
    throw new Error('GITHUB_REPOSITORY and SOURCE_BRANCH are required');
  }
  const api = async (url) => {
    if (new URL(url).origin !== API) throw new Error('Unexpected GitHub API URL');
    const response = await send(url, { headers: {
      Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'app-source-aggregator',
    } });
    if (response.status !== 200) throw new Error(`GitHub API HTTP ${response.status} (check token permissions and rate limits)`);
    return JSON.parse(response.body);
  };
  const report = { queries: [], sources: [], downloads: [], locked: 0, invalid: 0 };
  const candidates = new Map();
  for (const query of QUERIES) {
    // Exclude our own generated source to avoid stale self-ingestion.
    const q = `${query} -repo:${repository}`;
    const result = await api(`${API}/search/code?${new URLSearchParams({ q, per_page: '100' })}`);
    if (!Array.isArray(result.items)) throw new Error('Invalid GitHub search response');
    report.queries.push({ query: q, total: result.total_count, incomplete: result.incomplete_results,
      sampled: result.items.length });
    for (const item of result.items) {
      if (!item.repository?.private && typeof item.git_url === 'string' &&
          /^https:\/\/api\.github\.com\/(?:repos\/[^/]+\/[^/]+|repositories\/\d+)\/git\/blobs\/[a-f0-9]+$/.test(item.git_url)) {
        candidates.set(item.git_url, item);
      }
    }
  }
  const apps = [];
  // Sequential blob reads avoid bursts against the GitHub API.
  for (const item of candidates.values()) {
    const entry = { url: item.html_url };
    // API/auth/rate-limit failures abort publication rather than silently publishing a partial search.
    const blob = await api(item.git_url);
    try {
      if (blob.encoding !== 'base64' || typeof blob.content !== 'string' || blob.size > MAX_BYTES) {
        throw new Error('Unsupported or oversized GitHub blob');
      }
      const source = JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8').replace(/^\uFEFF/, ''));
      const selected = selectApps(source);
      report.locked += selected.stats.locked;
      report.invalid += selected.stats.invalid;
      apps.push(...selected.apps);
      entry.apps = selected.apps.length;
    } catch (error) { entry.error = error.message; }
    report.sources.push(entry);
  }
  const merged = mergeApps(apps);
  if (merged.length > 3000) throw new Error('More than 3000 unique downloads; narrow search queries before retrying');
  report.downloads = await mapLimit(merged, 6, async (app) => ({
    url: app.downloadURL, ...await checkDownload(app.downloadURL, send),
  }));
  const accepted = merged.filter((_, index) => report.downloads[index].reachable);
  report.accepted = accepted.length;
  await mkdir(output, { recursive: true });
  await writeFile(`${output}/report.json`, `${JSON.stringify(report, null, 2)}\n`);
  if (!accepted.length) throw new Error('No reachable unlocked apps found; existing merged-source.json was not replaced');
  const sourceURL = `https://raw.githubusercontent.com/${repository}/${encodeURIComponent(branch)}/${output}/merged-source.json`;
  const source = { name: 'GitHub Aggregated App Source',
    message: 'Public app sources aggregated automatically. Reachability is not a safety or licensing guarantee.',
    identifier: 'github-aggregated-app-source', sourceURL, sourceicon: '', apps: accepted };
  await writeFile(`${output}/merged-source.json`, `${JSON.stringify(source, null, 2)}\n`);
  console.log(`Published ${accepted.length} apps; filtered ${report.locked} locked and ${report.invalid} invalid entries.`);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  aggregate({ token: process.env.DIST_PUBLISH_TOKEN, repository: process.env.SOURCE_REPOSITORY || process.env.GITHUB_REPOSITORY,
    branch: process.env.SOURCE_BRANCH, output: process.env.SOURCE_OUTPUT }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
