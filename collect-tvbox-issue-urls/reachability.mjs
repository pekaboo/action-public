import { request, validateURL } from '../aggregate-app-sources/aggregate.mjs';

export async function probeUrl(url, send = request) {
  try {
    validateURL(url);
  } catch {
    return 'unreachable';
  }

  const signal = AbortSignal.timeout(8000);
  const options = { body: false, redirects: 3, signal };
  try {
    let { status } = await send(url, { ...options, method: 'HEAD' });
    if ([400, 403, 405, 501].includes(status)) {
      ({ status } = await send(url, { ...options, method: 'GET', headers: { Range: 'bytes=0-0' } }));
    }
    if (status >= 200 && status < 300) return 'reachable';
    return status === 408 || status === 429 || status >= 500 ? 'retry' : 'unreachable';
  } catch (error) {
    if (/Only public HTTP|Non-public destination|Too many redirects/.test(error.message)) return 'unreachable';
    return 'retry';
  }
}

export async function checkReachability(urls, probe) {
  const results = [];
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(8, urls.length) }, async () => {
    while (index < urls.length) {
      const current = index++;
      results[current] = await probe(urls[current]);
    }
  }));
  return {
    reachable: urls.filter((_, i) => results[i] === 'reachable'),
    retryUrls: urls.filter((_, i) => results[i] === 'retry'),
  };
}
